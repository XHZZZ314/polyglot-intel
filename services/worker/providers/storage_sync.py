"""Dual-storage mirror for Supabase private bucket `polyglot-sync` (M4).

Strict write order: R2 cold/permanent vault -> `polyglot-sync` 72h active mobile cache -> `polyglot-podcast`.
Never exceeds Supabase Free 1 GB quota thanks to synchronized 72h purge in `metabolize`.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import quote

import httpx
from pydantic import BaseModel

from config import DEFAULT_USER_ID, WorkerSettings, get_settings
from db.supabase_client import DatabaseStore
from providers._genai_helpers import _needs_socks_workaround, resolve_http_proxy_url
from providers.storage_r2 import R2StorageBackend, build_bundle_json_key

logger = logging.getLogger(__name__)

SYNC_BUCKET = "polyglot-sync"
SYNC_SCHEME_PREFIX = "sync://"

MobileUploadCallback = Callable[
    [str, dict[str, Any], bytes],
    Awaitable[bool | dict[str, Any] | None],
]


def _make_socks_safe_async_client(timeout: float = 30.0) -> httpx.AsyncClient:
    kwargs: dict[str, Any] = {"timeout": timeout}
    if _needs_socks_workaround():
        kwargs["proxy"] = resolve_http_proxy_url()
        kwargs["trust_env"] = False
    return httpx.AsyncClient(**kwargs)


def _serialize_bundle_payload(
    bundle: dict[str, Any] | bytes | BaseModel,
) -> tuple[dict[str, Any] | None, bytes]:
    if isinstance(bundle, bytes):
        parsed: dict[str, Any] | None = None
        try:
            loaded = json.loads(bundle.decode("utf-8"))
            if isinstance(loaded, dict):
                parsed = loaded
        except Exception:
            parsed = None
        return parsed, bundle
    if isinstance(bundle, BaseModel):
        bundle_dict = bundle.model_dump(mode="json", by_alias=True)
    else:
        bundle_dict = dict(bundle)
    raw_bytes = json.dumps(bundle_dict, ensure_ascii=False).encode("utf-8")
    return bundle_dict, raw_bytes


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
        self.last_consumed_mobile_uploads: list[dict[str, Any]] = []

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
            client = self._http_client or _make_socks_safe_async_client(timeout=30.0)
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
            client = self._http_client or _make_socks_safe_async_client(timeout=30.0)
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
            client = self._http_client or _make_socks_safe_async_client(timeout=30.0)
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
            client = self._http_client or _make_socks_safe_async_client(timeout=20.0)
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
                        if not isinstance(item, dict):
                            continue
                        name = str(item.get("name") or "").strip()
                        if (
                            not name
                            or name.endswith("/")
                            or name in (".", "..", ".emptyFolderPlaceholder")
                        ):
                            continue
                        # Supabase Storage virtual folder entries have id=None and/or metadata=None
                        if "id" in item and item.get("id") is None:
                            continue
                        if "metadata" in item and item.get("metadata") is None:
                            continue
                        # Defensive fallback if a minimal payload omits both id & metadata
                        if "id" not in item and "metadata" not in item and "." not in name:
                            continue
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

    async def mirror_bundle_only(
        self,
        article_id: str,
        bundle_dict: dict[str, Any] | bytes | BaseModel,
        *,
        user_id: str = DEFAULT_USER_ID,
    ) -> str:
        """Mirror only `bundle.json` into `polyglot-sync/users/{uid}/active/{article_id}/bundle.json`."""
        _, bundle_bytes = _serialize_bundle_payload(bundle_dict)
        return await self.put_bytes(
            f"users/{user_id}/active/{article_id}/bundle.json",
            bundle_bytes,
            content_type="application/json",
        )

    async def write_bundle_and_mirror(
        self,
        *,
        r2: R2StorageBackend,
        article_id: str,
        bundle: dict[str, Any] | bytes | BaseModel,
        user_id: str = DEFAULT_USER_ID,
        r2_bundle_key: str | None = None,
        narration_opus_bytes: bytes | None = None,
        primer_opus_bytes: bytes | None = None,
        webp_assets: dict[str, bytes] | None = None,
        db: DatabaseStore | None = None,
        date_str: str | None = None,
    ) -> tuple[str, list[str]]:
        """Persist StudyBundle to R2 first and mirror to `polyglot-sync` in lockstep."""
        bundle_dict, bundle_bytes = _serialize_bundle_payload(bundle)
        target_r2_key = r2_bundle_key or build_bundle_json_key(
            user_id, article_id, date_str=date_str
        )
        # Strict write order: R2 cold/permanent vault FIRST
        if bundle_dict is not None:
            r2.put_json(target_r2_key, bundle_dict)
        else:
            r2.put_bytes(target_r2_key, bundle_bytes, content_type="application/json")

        # Then mirror into `polyglot-sync` active cache
        if narration_opus_bytes or primer_opus_bytes or webp_assets:
            mirrored = await self.mirror_article_active_cache(
                user_id=user_id,
                article_id=article_id,
                bundle_json_bytes=bundle_bytes,
                narration_opus_bytes=narration_opus_bytes,
                primer_opus_bytes=primer_opus_bytes,
                webp_assets=webp_assets,
            )
        else:
            mirrored = [
                await self.mirror_bundle_only(
                    article_id, bundle_bytes, user_id=user_id
                )
            ]

        if db is not None:
            art = db.get_article(article_id, user_id)
            if art is not None:
                db.update_article(
                    article_id,
                    user_id,
                    {
                        "r2_bundle_key": target_r2_key,
                        "bundle_updated_at": datetime.now(timezone.utc),
                    },
                )
        return target_r2_key, mirrored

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
        on_mobile_upload: MobileUploadCallback | None = None,
        return_payloads: bool = False,
    ) -> list[str] | list[dict[str, Any]]:
        """Consume mobile-staged bundles (`mobile_uploads/bundles/{article_id}.json`).

        When `on_mobile_upload(article_id, payload_dict, raw_bytes)` is supplied, Phase B
        can trigger real PC L2 deep computation instead of blind-copying mobile drafts.
        If the callback returns:
        - `False`: keep the staged object for later retry.
        - `dict`: write the returned upgraded bundle via `write_bundle_and_mirror()` and delete staging.
        - `True` or `None`: assume the callback persisted R2/mirror/DB itself and delete staging.
        """
        prefix = f"users/{user_id}/mobile_uploads/bundles"
        keys = await self.list_prefix(prefix)
        promoted_ids: list[str] = []
        consumed_records: list[dict[str, Any]] = []
        for obj_key in keys:
            if not obj_key.endswith(".json"):
                continue
            raw = await self.get_bytes(obj_key, expected_user_id=user_id)
            if not raw:
                continue
            article_id = Path(obj_key).stem
            try:
                parsed_payload = json.loads(raw.decode("utf-8"))
                if not isinstance(parsed_payload, dict):
                    logger.warning(
                        "Skipping non-object mobile bundle payload at %s", obj_key
                    )
                    continue
            except Exception as exc:
                logger.warning("Invalid JSON in mobile bundle %s: %s", obj_key, exc)
                continue

            try:
                if on_mobile_upload is not None:
                    cb_result = await on_mobile_upload(article_id, parsed_payload, raw)
                    if cb_result is False:
                        continue
                    if isinstance(cb_result, dict):
                        await self.write_bundle_and_mirror(
                            r2=r2,
                            user_id=user_id,
                            article_id=article_id,
                            bundle=cb_result,
                            db=db,
                        )
                        final_payload = cb_result
                    else:
                        final_payload = parsed_payload
                else:
                    await self.write_bundle_and_mirror(
                        r2=r2,
                        user_id=user_id,
                        article_id=article_id,
                        bundle=parsed_payload,
                        db=db,
                    )
                    final_payload = parsed_payload

                await self.delete_paths([obj_key])
                promoted_ids.append(article_id)
                consumed_records.append(
                    {
                        "article_id": article_id,
                        "staging_key": obj_key,
                        "payload": final_payload,
                    }
                )
            except Exception as exc:
                logger.warning("Failed promoting mobile bundle %s: %s", obj_key, exc)

        self.last_consumed_mobile_uploads = consumed_records
        return consumed_records if return_payloads else promoted_ids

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


async def write_bundle_and_mirror(
    r2: R2StorageBackend,
    *,
    article_id: str,
    bundle: dict[str, Any] | bytes | BaseModel,
    user_id: str = DEFAULT_USER_ID,
    sync_mirror: StorageSyncMirror | None = None,
    settings: WorkerSettings | None = None,
    r2_bundle_key: str | None = None,
    narration_opus_bytes: bytes | None = None,
    primer_opus_bytes: bytes | None = None,
    webp_assets: dict[str, bytes] | None = None,
    db: DatabaseStore | None = None,
    date_str: str | None = None,
) -> tuple[str, list[str]]:
    """Module-level convenience helper guaranteeing R2 -> `polyglot-sync` bundle consistency."""
    mirror = sync_mirror or StorageSyncMirror(settings=settings)
    return await mirror.write_bundle_and_mirror(
        r2=r2,
        user_id=user_id,
        article_id=article_id,
        bundle=bundle,
        r2_bundle_key=r2_bundle_key,
        narration_opus_bytes=narration_opus_bytes,
        primer_opus_bytes=primer_opus_bytes,
        webp_assets=webp_assets,
        db=db,
        date_str=date_str,
    )


__all__ = [
    "MobileUploadCallback",
    "SYNC_BUCKET",
    "SYNC_SCHEME_PREFIX",
    "StorageSyncMirror",
    "validate_sync_path",
    "write_bundle_and_mirror",
]
