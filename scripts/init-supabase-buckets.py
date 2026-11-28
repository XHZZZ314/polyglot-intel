"""Idempotent initializer for Supabase Storage buckets (polyglot-sync & polyglot-podcast).

Uses SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the repository .env file.
Never prints secret keys.
"""

from __future__ import annotations

import os
from pathlib import Path
import sys

import httpx
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[1]


def _ensure_bucket(
    client: httpx.Client,
    *,
    bucket_id: str,
    public: bool,
    file_size_limit: int,
    allowed_mime_types: list[str] | None,
) -> str:
    get_res = client.get(f"/storage/v1/bucket/{bucket_id}")
    if get_res.status_code == 200:
        # Ensure public flag & size limits match desired configuration
        update_payload: dict[str, object] = {
            "public": public,
            "file_size_limit": file_size_limit,
        }
        if allowed_mime_types is not None:
            update_payload["allowed_mime_types"] = allowed_mime_types
        upd = client.put(f"/storage/v1/bucket/{bucket_id}", json=update_payload)
        if upd.status_code not in (200, 204):
            raise RuntimeError(
                f"Failed to update bucket {bucket_id}: HTTP {upd.status_code} {upd.text[:200]}"
            )
        return "updated"

    create_payload: dict[str, object] = {
        "id": bucket_id,
        "name": bucket_id,
        "public": public,
        "file_size_limit": file_size_limit,
    }
    if allowed_mime_types is not None:
        create_payload["allowed_mime_types"] = allowed_mime_types
    res = client.post("/storage/v1/bucket", json=create_payload)
    if res.status_code not in (200, 201):
        raise RuntimeError(
            f"Failed to create bucket {bucket_id}: HTTP {res.status_code} {res.text[:200]}"
        )
    return "created"


def main() -> int:
    load_dotenv(REPO_ROOT / ".env")
    supabase_url = (os.environ.get("SUPABASE_URL") or "").strip().rstrip("/")
    service_key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
    if not supabase_url or not service_key:
        print("ERROR: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env", file=sys.stderr)
        return 1

    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    with httpx.Client(base_url=supabase_url, headers=headers, timeout=20.0) as client:
        # 1. Private active sync & mobile upload staging bucket (RLS in 0003)
        sync_status = _ensure_bucket(
            client,
            bucket_id="polyglot-sync",
            public=False,
            file_size_limit=25 * 1024 * 1024,  # 25MB max for audio/figures; mobile uploads capped <=2MB via 0003 RLS
            allowed_mime_types=[
                "application/json",
                "audio/ogg",
                "audio/webm",
                "audio/mpeg",
                "image/webp",
                "image/png",
                "text/markdown",
            ],
        )
        print(f"[OK] polyglot-sync (private): {sync_status}")

        # 2. Separate public podcast bucket (direct URL read by 256-bit token; NO SELECT listing RLS policy!)
        pod_status = _ensure_bucket(
            client,
            bucket_id="polyglot-podcast",
            public=True,
            file_size_limit=50 * 1024 * 1024,  # 50MB max for morning digest / episode audio
            allowed_mime_types=[
                "application/rss+xml",
                "application/xml",
                "text/xml",
                "audio/ogg",
                "audio/mpeg",
                "audio/mp4",
            ],
        )
        print(f"[OK] polyglot-podcast (public, no listing policy): {pod_status}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
