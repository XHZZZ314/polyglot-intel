"""Dual-storage mirror for Supabase private bucket `polyglot-sync` (M4).

Strict write order: R2 cold/permanent vault -> `polyglot-sync` 72h active mobile cache -> `polyglot-podcast`.
Never exceeds Supabase Free 1 GB quota thanks to synchronized 72h purge in `metabolize`.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from config import DEFAULT_USER_ID, WorkerSettings, get_settings
from db.supabase_client import DatabaseStore
from providers.storage_r2 import R2StorageBackend, build_bundle_json_key

logger = logging.getLogger(__name__)

SYNC_BUCKET = "polyglot-sync"
SYNC_SCHEME_PREFIX = "sync://"


def validate_sync_path(object_path: str, *, expected_user_id: str | None = None) -> str:
    cleaned = (object_path or "").strip()
    if cleaned.startswith(SYNC_SCHEME_PREFIX):
        cleaned = cleaned[len(SYNC_SCHEME_PREFIX) :]
    cleaned = cleaned.lstrip("/")
    if not cleaned or "\\" in cleaned or ".." in cleaned or any(ord(c) < 32 for c in cleaned):
        raise ValueError(f"Unsafe polyglot-sync object path: {object_path!r}")
    parts = cleaned.split("/")
    if len(parts) < 3 or parts[0] != "users":
        raise ValueError(f"polyglot-sync path must start with users/{{uid}}/: {object_path!r}")
    if expected_user_id and parts[1] != expected_user_id:
        raise PermissionError(
            f"Cross-user polyglot-sync path rejected for {expected_user_id}: {object_path!r}"
        )
    return cleaned


class StorageSyncMirror:
    """Mirrors 72h active bundles/audio/assets and mobile staging uploads via `polyglot-sync`."""

    def __init__(
        self,
        *,
        settings: WorkerSettings | None = None,
        http_client: httpx.AsyncClient | None = None,
        local_root: Path | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._http_client = http_client
        self._local_root = (
            Path(local_root)
            if local_root is not None
            else (self._settings.resolved_local_data_dir / SYNC_BUCKET)
        )
        self._local_root.mkdir(parents=True, exist_ok=True)

    @property
    def is_live_enabled(self) -> bool:
        return bool(
            not self._settings.is_offline_mode
            and self._settings.supabase_url
            and self._settings.supabase_service_role_key
        )

    def _headers(self, content_type: str | None = None) -> dict[str, str]:
        key = self._settings.supabase_service_role_key or ""
        headers = {
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "x-upsert": "true",
        }
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _local_path(self, rel_path: str) -> Path:
        valid = validate_sync_path(rel_path)
        target = (self._local_root / valid).resolve()
        if not target.is_relative_to(self._local_root.resolve()):
            raise ValueError(f"Path traversal in local sync mirror: {rel_path!r}")
        return target

    async def put_bytes(
        self,
        rel_path: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
    ) -> str:
        valid = validate_sync_path(rel_path)
        local_p = self._local_path(valid)
        local_p.parent.mkdir(parents=True, exist_ok=True)
        local_p.write_bytes(data)

        if self.is_live_enabled:
            assert self._settings.supabase_url
            encoded = "/".join(quote(seg, safe="") for seg in valid.split("/"))
            url = f"{self._settings.supabase_url.rstrip('/')}/storage/v1/object/{SYNC_BUCKET}/{encoded}"
            owns = self._http_client is None
            client = self._http_client or httpx.AsyncClient(timeout=30.0)
            try:
                resp = await client.post(
                    url, content=data, headers=self._headers(content_type)
                )
                resp.raise_for_status()
            except Exception as exc:
                logger.warning("polyglot-sync upload failed for %s: %s", valid, exc)
            finally:
                if owns:
                    await client.aclose()
        return valid

    async def get_bytes(self, rel_path: str, *, expected_user_id: str | None = None) -> bytes | None:
        valid = validate_sync_path(rel_path, expected_user_id=expected_user_id)
        if self.is_live_enabled:
            assert self._settings.supabase_url
            encoded = "/".join(quote(seg, safe="") for seg in valid.split("/"))
            url = f"{self._settings.supabase_url.rstrip('/')}/storage/v1/object/{SYNC_BUCKET}/{encoded}"
            owns = self._http_client is None
            client = self._http_client or httpx.AsyncClient(timeout=30.0)
            try:
                resp = await client.get(url, headers=self._headers())
                if resp.status_code == 200:
                    return resp.content
                if resp.status_code == 404:
                    return None
            except Exception as exc:
                logger.warning("polyglot-sync download failed for %s: %s", valid, exc)
            finally:
                if owns:
                    await client.aclose()

        local_p = self._local_path(valid)
        return local_p.read_bytes() if local_p.is_file() else None

    async def delete_paths(self, rel_paths: list[str]) -> list[str]:
        valid_paths = [validate_sync_path(p) for p in rel_paths if p]
        if not valid_paths:
            return []
        for vp in valid_paths:
            lp = self._local_path(vp)
            if lp.is_file():
                lp.unlink(missing_ok=True)

        if self.is_live_enabled:
            assert self._settings.supabase_url
            url = f"{self._settings.supabase_url.rstrip('/')}/storage/v1/object/{SYNC_BUCKET}"
            owns = self._http_client is None
            client = self._http_client or httpx.AsyncClient(timeout=30.0)
            try:
                await client.request(
                    "DELETE",
                    url,
                    json={"prefixes": valid_paths},
                    headers=self._headers("application/json"),
                )
            except Exception as exc:
                logger.warning("polyglot-sync delete failed: %s", exc)
            finally:
                if owns:
                    await client.aclose()
        return valid_paths

    async def list_prefix(self, prefix: str) -> list[str]:
        clean = prefix.strip().lstrip("/").rstrip("/")
        if self.is_live_enabled:
            assert self._settings.supabase_url
            url = f"{self._settings.supabase_url.rstrip('/')}/storage/v1/object/list/{SYNC_BUCKET}"
            owns = self._http_client is None
            client = self._http_client or httpx.AsyncClient(timeout=20.0)
            try:
                resp = await client.post(
                    url,
                    json={"prefix": clean, "limit": 200, "offset": 0},
                    headers=self._headers("application/json"),
                )
                if resp.status_code == 200:
                    items = resp.json() or []
                    out: list[str] = []
                    for item in items:
                        name = str(item.get("name") or "").strip()
                        if name and not name.endswith("/"):
                            out.append(f"{clean}/{name}")
                    return sorted(out)
            except Exception as exc:
                logger.warning("polyglot-sync list failed for %s: %s", clean, exc)
            finally:
                if owns:
                    await client.aclose()

        local_dir = (self._local_root / clean).resolve()
        if not local_dir.is_dir():
            return []
        results: list[str] = []
        root_resolved = self._local_root.resolve()
        for f in local_dir.rglob("*"):
            if f.is_file():
                results.append(f.relative_to(root_resolved).as_posix())
        return sorted(results)

    # --- High-level M4 Dual-Storage Workflows ---
    async def mirror_article_active_cache(
        self,
        *,
        user_id: str,
        article_id: str,
        bundle_json_bytes: bytes,
        narration_opus_bytes: bytes | None = None,
        primer_opus_bytes: bytes | None = None,
        webp_assets: dict[str, bytes] | None = None,
    ) -> list[str]:
        """Mirror 72h active article files to `polyglot-sync/users/{uid}/active/{article_id}/*`."""
        base = f"users/{user_id}/active/{article_id}"
        uploaded: list[str] = []
        uploaded.append(
            await self.put_bytes(
                f"{base}/bundle.json",
                bundle_json_bytes,
                content_type="application/json",
            )
        )
        if narration_opus_bytes:
            uploaded.append(
                await self.put_bytes(
                    f"{base}/narration.opus",
                    narration_opus_bytes,
                    content_type="audio/ogg",
                )
            )
        if primer_opus_bytes:
            uploaded.append(
                await self.put_bytes(
                    f"{base}/primer.opus",
                    primer_opus_bytes,
                    content_type="audio/ogg",
                )
            )
        for asset_name, data in (webp_assets or {}).items():
            safe_name = Path(asset_name).name
            if safe_name and data:
                uploaded.append(
                    await self.put_bytes(
                        f"{base}/assets/{safe_name}",
                        data,
                        content_type="image/webp",
                    )
                )
        return uploaded

    async def purge_article_active_cache(
        self, user_id: str, article_id: str
    ) -> list[str]:
        """Purge expired 72h article files from `polyglot-sync` in lockstep with R2 metabolize."""
        prefix = f"users/{user_id}/active/{article_id}"
        keys = await self.list_prefix(prefix)
        assets_keys = await self.list_prefix(f"{prefix}/assets")
        all_keys = sorted(set(keys + assets_keys))
        if not all_keys:
            all_keys = [
                f"{prefix}/bundle.json",
                f"{prefix}/narration.opus",
                f"{prefix}/primer.opus",
            ]
        return await self.delete_paths(all_keys)

    async def fetch_mobile_memo(
        self, sync_ref: str, *, user_id: str
    ) -> tuple[str, bytes | None]:
        """Download a mobile-staged 10s voice memo from `sync://users/{uid}/mobile_uploads/memos/...`."""
        valid = validate_sync_path(sync_ref, expected_user_id=user_id)
        data = await self.get_bytes(valid, expected_user_id=user_id)
        return valid, data

    async def consume_mobile_uploaded_bundles(
        self,
        db: DatabaseStore,
        r2: R2StorageBackend,
        *,
        user_id: str = DEFAULT_USER_ID,
    ) -> list[str]:
        """Promote mobile-staged bundles (`mobile_uploads/bundles/{article_id}.json`) to R2 + active cache."""
        prefix = f"users/{user_id}/mobile_uploads/bundles"
        keys = await self.list_prefix(prefix)
        promoted_ids: list[str] = []
        for obj_key in keys:
            if not obj_key.endswith(".json"):
                continue
            raw = await self.get_bytes(obj_key, expected_user_id=user_id)
            if not raw:
                continue
            article_id = Path(obj_key).stem
            try:
                r2_key = build_bundle_json_key(user_id, article_id)
                r2.put_bytes(r2_key, raw, content_type="application/json")
                await self.put_bytes(
                    f"users/{user_id}/active/{article_id}/bundle.json",
                    raw,
                    content_type="application/json",
                )
                art = db.get_article(article_id, user_id)
                if art is not None:
                    db.update_article(article_id, user_id, {"r2_bundle_key": r2_key})
                await self.delete_paths([obj_key])
                promoted_ids.append(article_id)
            except Exception as exc:
                logger.warning("Failed promoting mobile bundle %s: %s", obj_key, exc)
        return promoted_ids

    async def mirror_vault_markdown(
        self, user_id: str, slug: str, markdown: str
    ) -> str:
        """Backup exported Obsidian Markdown dossier into `polyglot-sync/users/{uid}/vault/{slug}.md`."""
        safe_name = Path(slug).name
        if not safe_name.endswith(".md"):
            safe_name = f"{safe_name}.md"
        return await self.put_bytes(
            f"users/{user_id}/vault/{safe_name}",
            markdown.encode("utf-8"),
            content_type="text/markdown; charset=utf-8",
        )


__all__ = [
    "SYNC_BUCKET",
    "SYNC_SCHEME_PREFIX",
    "StorageSyncMirror",
    "validate_sync_path",
]
