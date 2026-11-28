"""Cloudflare R2 S3-compatible object storage and local filesystem fallback (F04)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import date, datetime, timezone
import json
import mimetypes
from pathlib import Path
import re
from typing import Any, Sequence

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError
from pydantic import BaseModel

from config import WorkerSettings, get_settings

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _sanitize_segment(value: str, label: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{label} must be a string")
    if _has_control_chars(value):
        raise ValueError(f"Control characters are not allowed in {label}: {value!r}")
    if not value.strip() or value != value.strip():
        raise ValueError(
            f"{label} cannot be empty or contain leading/trailing whitespace: {value!r}"
        )
    if "/" in value or "\\" in value or ".." in value or value in (".", ".."):
        raise ValueError(f"Invalid path characters in {label}: {value!r}")
    return value


def _format_date_segment(date_str: str | date | datetime | None = None) -> str:
    if date_str is None:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if isinstance(date_str, datetime):
        return date_str.astimezone(timezone.utc).strftime("%Y-%m-%d")
    if isinstance(date_str, date):
        return date_str.strftime("%Y-%m-%d")
    cleaned = date_str.strip()
    if not _DATE_RE.match(cleaned):
        raise ValueError(f"date_str must match YYYY-MM-DD, got {date_str!r}")
    return cleaned


def build_bundle_json_key(
    user_id: str,
    article_id: str,
    *,
    date_str: str | date | datetime | None = None,
) -> str:
    uid = _sanitize_segment(user_id, "user_id")
    aid = _sanitize_segment(article_id, "article_id")
    day = _format_date_segment(date_str)
    return f"users/{uid}/bundles/{day}/{aid}.json"


def build_bundle_audio_key(
    user_id: str,
    article_id: str,
    *,
    date_str: str | date | datetime | None = None,
) -> str:
    uid = _sanitize_segment(user_id, "user_id")
    aid = _sanitize_segment(article_id, "article_id")
    day = _format_date_segment(date_str)
    return f"users/{uid}/bundles/{day}/{aid}.opus"


def build_bundle_primer_audio_key(
    user_id: str,
    article_id: str,
    *,
    date_str: str | date | datetime | None = None,
) -> str:
    uid = _sanitize_segment(user_id, "user_id")
    aid = _sanitize_segment(article_id, "article_id")
    day = _format_date_segment(date_str)
    return f"users/{uid}/bundles/{day}/{aid}_primer.opus"


def build_bundle_asset_key(
    user_id: str,
    asset_id: str,
    *,
    date_str: str | date | datetime | None = None,
) -> str:
    uid = _sanitize_segment(user_id, "user_id")
    asid = _sanitize_segment(asset_id, "asset_id")
    day = _format_date_segment(date_str)
    return f"users/{uid}/bundles/{day}/assets/{asid}.webp"


def build_morning_radio_key(
    user_id: str,
    *,
    date_str: str | date | datetime | None = None,
) -> str:
    uid = _sanitize_segment(user_id, "user_id")
    day = _format_date_segment(date_str)
    return f"users/{uid}/briefings/{day}/morning_radio.opus"


def build_memo_audio_key(user_id: str, flag_id: str) -> str:
    uid = _sanitize_segment(user_id, "user_id")
    fid = _sanitize_segment(flag_id, "flag_id")
    return f"users/{uid}/memos/{fid}.opus"


def validate_r2_key(key: str) -> str:
    """Enforce strict users/... R2 key isolation and reject path traversal."""
    if not isinstance(key, str) or not key:
        raise ValueError("R2 key must be a non-empty string")
    if _has_control_chars(key):
        raise ValueError(f"Invalid R2 key (control characters): {key!r}")
    if key.startswith("/") or "\\" in key:
        raise ValueError(f"Invalid R2 key (leading slash or backslash): {key!r}")
    parts = key.split("/")
    if len(parts) < 3 or parts[0] != "users":
        raise ValueError(f"R2 key must start with 'users/{{user_id}}/...': {key!r}")
    for part in parts:
        if not part or not part.strip() or part != part.strip() or part in (".", ".."):
            raise ValueError(f"Invalid segment in R2 key: {key!r}")
    return key


def validate_r2_prefix(prefix: str) -> str:
    """Validate an R2 listing prefix under users/."""
    if not isinstance(prefix, str) or not prefix:
        raise ValueError("R2 prefix must be non-empty")
    if _has_control_chars(prefix):
        raise ValueError(f"Invalid R2 prefix (control characters): {prefix!r}")
    if prefix.startswith("/") or "\\" in prefix:
        raise ValueError(f"Invalid R2 prefix: {prefix!r}")
    stripped = prefix[:-1] if prefix.endswith("/") else prefix
    parts = stripped.split("/")
    if parts[0] != "users":
        raise ValueError(f"R2 prefix must be rooted at 'users/': {prefix!r}")
    for part in parts:
        if not part or not part.strip() or part != part.strip() or part in (".", ".."):
            raise ValueError(f"Invalid segment in R2 prefix: {prefix!r}")
    return prefix


class R2StorageBackend(ABC):
    """Abstract object storage interface for Cloudflare R2 and local fallback."""

    @abstractmethod
    def put_bytes(
        self, key: str, data: bytes, *, content_type: str = "application/octet-stream"
    ) -> str: ...

    def put_json(self, key: str, payload: dict[str, Any] | BaseModel) -> str:
        if isinstance(payload, BaseModel):
            raw = payload.model_dump_json(indent=2).encode("utf-8")
        else:
            raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        return self.put_bytes(key, raw, content_type="application/json")

    def put_file(
        self, key: str, file_path: Path, *, content_type: str | None = None
    ) -> str:
        path = Path(file_path)
        guessed, _ = mimetypes.guess_type(str(path))
        if path.suffix.lower() == ".opus":
            guessed = "audio/opus"
        elif path.suffix.lower() == ".webp":
            guessed = "image/webp"
        return self.put_bytes(
            key,
            path.read_bytes(),
            content_type=content_type or guessed or "application/octet-stream",
        )

    @abstractmethod
    def get_bytes(self, key: str) -> bytes: ...

    def get_json(self, key: str) -> dict[str, Any]:
        return json.loads(self.get_bytes(key).decode("utf-8"))

    @abstractmethod
    def exists(self, key: str) -> bool: ...

    @abstractmethod
    def delete_object(self, key: str) -> bool: ...

    @abstractmethod
    def delete_objects(self, keys: Sequence[str]) -> list[str]: ...

    @abstractmethod
    def list_keys(self, prefix: str = "users/") -> list[str]: ...

    @abstractmethod
    def get_object_url(self, key: str, *, expires_in: int = 3600) -> str: ...


class S3R2Store(R2StorageBackend):
    """Cloudflare R2 adapter backed by boto3 S3 client (s3v4, region_name='auto')."""

    def __init__(
        self,
        *,
        bucket: str | None = None,
        endpoint_url: str | None = None,
        access_key_id: str | None = None,
        secret_access_key: str | None = None,
        s3_client: Any | None = None,
        settings: WorkerSettings | None = None,
    ) -> None:
        cfg = settings or get_settings()
        self.bucket = bucket or cfg.r2_bucket
        if s3_client is not None:
            self._client = s3_client
            return
        resolved_endpoint = endpoint_url or cfg.r2_endpoint
        resolved_ak = access_key_id or cfg.r2_access_key_id
        resolved_sk = secret_access_key or cfg.r2_secret_access_key
        if not (resolved_endpoint and resolved_ak and resolved_sk and self.bucket):
            raise ValueError(
                "S3R2Store requires R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET."
            )
        self._client = boto3.client(
            "s3",
            endpoint_url=resolved_endpoint,
            aws_access_key_id=resolved_ak,
            aws_secret_access_key=resolved_sk,
            region_name="auto",
            config=BotoConfig(
                signature_version="s3v4",
                retries={"max_attempts": 3, "mode": "standard"},
            ),
        )

    @staticmethod
    def _is_not_found(exc: ClientError) -> bool:
        code = str(exc.response.get("Error", {}).get("Code", ""))
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        return code in ("NoSuchKey", "404", "NotFound") or status == 404

    def put_bytes(
        self, key: str, data: bytes, *, content_type: str = "application/octet-stream"
    ) -> str:
        valid_key = validate_r2_key(key)
        self._client.put_object(
            Bucket=self.bucket,
            Key=valid_key,
            Body=data,
            ContentType=content_type,
        )
        return valid_key

    def get_bytes(self, key: str) -> bytes:
        valid_key = validate_r2_key(key)
        try:
            resp = self._client.get_object(Bucket=self.bucket, Key=valid_key)
        except ClientError as exc:
            if self._is_not_found(exc):
                raise FileNotFoundError(f"R2 object not found: {valid_key}") from exc
            raise
        body = resp["Body"]
        return body.read() if hasattr(body, "read") else bytes(body)

    def exists(self, key: str) -> bool:
        valid_key = validate_r2_key(key)
        try:
            self._client.head_object(Bucket=self.bucket, Key=valid_key)
            return True
        except ClientError as exc:
            if self._is_not_found(exc):
                return False
            raise

    def delete_object(self, key: str) -> bool:
        valid_key = validate_r2_key(key)
        existed = self.exists(valid_key)
        self._client.delete_object(Bucket=self.bucket, Key=valid_key)
        return existed

    def delete_objects(self, keys: Sequence[str]) -> list[str]:
        valid_keys = [validate_r2_key(k) for k in keys]
        if not valid_keys:
            return []
        deleted: list[str] = []
        for idx in range(0, len(valid_keys), 1000):
            batch = valid_keys[idx : idx + 1000]
            resp = self._client.delete_objects(
                Bucket=self.bucket,
                Delete={"Objects": [{"Key": k} for k in batch], "Quiet": False},
            )
            deleted_items = resp.get("Deleted") if isinstance(resp, dict) else None
            if deleted_items:
                deleted.extend(str(item["Key"]) for item in deleted_items if "Key" in item)
            else:
                deleted.extend(batch)
        return deleted

    def list_keys(self, prefix: str = "users/") -> list[str]:
        valid_prefix = validate_r2_prefix(prefix)
        keys: list[str] = []
        continuation_token: str | None = None
        while True:
            kwargs: dict[str, Any] = {"Bucket": self.bucket, "Prefix": valid_prefix}
            if continuation_token:
                kwargs["ContinuationToken"] = continuation_token
            resp = self._client.list_objects_v2(**kwargs)
            for item in resp.get("Contents", []) or []:
                if "Key" in item:
                    keys.append(str(item["Key"]))
            if not resp.get("IsTruncated"):
                break
            continuation_token = resp.get("NextContinuationToken")
        return sorted(keys)

    def get_object_url(self, key: str, *, expires_in: int = 3600) -> str:
        valid_key = validate_r2_key(key)
        return str(
            self._client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self.bucket, "Key": valid_key},
                ExpiresIn=expires_in,
            )
        )


class LocalR2Store(R2StorageBackend):
    """Local filesystem R2 fallback under resolved_local_data_dir/r2."""

    def __init__(self, root_dir: Path | str) -> None:
        self.root_dir = Path(root_dir).resolve()
        self.root_dir.mkdir(parents=True, exist_ok=True)

    def _resolve_path(self, key: str) -> tuple[str, Path]:
        valid_key = validate_r2_key(key)
        target = (self.root_dir / valid_key).resolve()
        if not target.is_relative_to(self.root_dir):
            raise ValueError(f"Path traversal detected for R2 key: {key!r}")
        return valid_key, target

    def put_bytes(
        self, key: str, data: bytes, *, content_type: str = "application/octet-stream"
    ) -> str:
        del content_type
        valid_key, target = self._resolve_path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return valid_key

    def get_bytes(self, key: str) -> bytes:
        valid_key, target = self._resolve_path(key)
        if not target.is_file():
            raise FileNotFoundError(f"Local R2 object not found: {valid_key}")
        return target.read_bytes()

    def exists(self, key: str) -> bool:
        _, target = self._resolve_path(key)
        return target.is_file()

    def delete_object(self, key: str) -> bool:
        _, target = self._resolve_path(key)
        if not target.is_file():
            return False
        target.unlink()
        return True

    def delete_objects(self, keys: Sequence[str]) -> list[str]:
        deleted: list[str] = []
        for key in keys:
            valid_key = validate_r2_key(key)
            if self.delete_object(valid_key):
                deleted.append(valid_key)
        return deleted

    def list_keys(self, prefix: str = "users/") -> list[str]:
        valid_prefix = validate_r2_prefix(prefix)
        results: list[str] = []
        for path in self.root_dir.rglob("*"):
            if path.is_file():
                rel = path.relative_to(self.root_dir).as_posix()
                if rel.startswith(valid_prefix):
                    results.append(rel)
        return sorted(results)

    def get_object_url(self, key: str, *, expires_in: int = 3600) -> str:
        del expires_in
        valid_key = validate_r2_key(key)
        return f"/api/media/{valid_key}"


def create_r2_store(
    settings: WorkerSettings | None = None,
    *,
    force_local: bool = False,
    root_dir: Path | str | None = None,
) -> R2StorageBackend:
    """Create LocalR2Store or S3R2Store depending on configuration."""
    cfg = settings or get_settings()
    if force_local or cfg.is_offline_mode or not cfg.is_r2_configured:
        resolved_root = (
            Path(root_dir)
            if root_dir is not None
            else (cfg.resolved_local_data_dir / "r2")
        )
        return LocalR2Store(resolved_root)
    return S3R2Store(settings=cfg)
