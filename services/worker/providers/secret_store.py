"""Local-only secret storage (OS keyring + user-private ACL file) and endpoint allowlist (M2).

API keys and local endpoint trust lists NEVER enter cloud Supabase tables.
"""

from __future__ import annotations

import importlib
import json
import os
from pathlib import Path
import sys
from typing import Any
from urllib.parse import urlparse

BUILTIN_TRUSTED_HTTPS_HOSTS: frozenset[str] = frozenset(
    {
        "generativelanguage.googleapis.com",
        "api.openai.com",
        "api.deepseek.com",
        "openrouter.ai",
        "api.siliconflow.cn",
        "api.groq.com",
        "api.anthropic.com",
        "dashscope.aliyuncs.com",
        "api.x.ai",
        "api.mistral.ai",
        "api.together.xyz",
    }
)

_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})


class EndpointNotTrustedError(PermissionError):
    """Raised before transmitting any API key to an unapproved remote base URL."""


def mask_secret(secret: str | None) -> str:
    raw = (secret or "").strip()
    if not raw:
        return ""
    if len(raw) <= 8:
        return "*" * len(raw)
    return f"{raw[:4]}...{raw[-4:]}"


def normalize_origin(url: str) -> str:
    parsed = urlparse((url or "").strip())
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if scheme not in ("http", "https") or not host:
        raise ValueError(f"Invalid endpoint URL: {url!r}")
    port = parsed.port
    default_port = 443 if scheme == "https" else 80
    if port and port != default_port:
        host_fmt = f"[{host}]" if ":" in host else host
        return f"{scheme}://{host_fmt}:{port}"
    host_fmt = f"[{host}]" if ":" in host else host
    return f"{scheme}://{host_fmt}"


def _default_private_secrets_path() -> Path:
    if sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            return Path(local_app) / "yudu" / "secrets.json"
    return Path.home() / ".config" / "yudu" / "secrets.json"


class LocalSecretStore:
    """Stores API keys strictly on the local machine: OS keyring first, private file fallback."""

    SERVICE_NAME = "yudu-polyglot-intel"

    def __init__(
        self,
        *,
        fallback_path: Path | str | None = None,
        use_keyring: bool = True,
    ) -> None:
        self._path = Path(fallback_path) if fallback_path is not None else _default_private_secrets_path()
        self._use_keyring = use_keyring

    def _try_keyring(self) -> Any | None:
        if not self._use_keyring:
            return None
        try:
            return importlib.import_module("keyring")
        except Exception:
            return None

    def _read_file(self) -> dict[str, str]:
        if not self._path.is_file():
            return {}
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {str(k): str(v) for k, v in data.items() if isinstance(v, str)}
        except Exception:
            pass
        return {}

    def _write_file(self, payload: dict[str, str]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        if sys.platform != "win32":
            try:
                os.chmod(tmp, 0o600)
            except Exception:
                pass
        tmp.replace(self._path)
        if sys.platform != "win32":
            try:
                os.chmod(self._path, 0o600)
            except Exception:
                pass

    def get_secret(self, name: str) -> str | None:
        key_name = name.strip()
        if not key_name:
            return None
        kr = self._try_keyring()
        if kr is not None:
            try:
                val = kr.get_password(self.SERVICE_NAME, key_name)
                if val and val.strip():
                    return val.strip()
            except Exception:
                pass
        val = self._read_file().get(key_name)
        return val.strip() if val and val.strip() else None

    def set_secret(self, name: str, value: str | None) -> None:
        key_name = name.strip()
        if not key_name:
            raise ValueError("Secret name must not be empty")
        cleaned = (value or "").strip()
        kr = self._try_keyring()
        if kr is not None:
            try:
                if cleaned:
                    kr.set_password(self.SERVICE_NAME, key_name, cleaned)
                    return
                kr.delete_password(self.SERVICE_NAME, key_name)
                return
            except Exception:
                pass

        data = self._read_file()
        if cleaned:
            data[key_name] = cleaned
        else:
            data.pop(key_name, None)
        self._write_file(data)

    def list_masked(self, names: list[str]) -> dict[str, str]:
        return {name: mask_secret(self.get_secret(name)) for name in names}


class TrustedEndpointStore:
    """Machine-local allowlist preventing API key exfiltration to untrusted base URLs."""

    def __init__(self, path: Path | str) -> None:
        self._path = Path(path)

    def list_approved_origins(self) -> list[str]:
        if not self._path.is_file():
            return []
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                return [str(x) for x in raw if isinstance(x, str)]
            if isinstance(raw, dict) and isinstance(raw.get("origins"), list):
                return [str(x) for x in raw["origins"] if isinstance(x, str)]
        except Exception:
            pass
        return []

    def approve_origin(self, url: str) -> str:
        origin = normalize_origin(url)
        parsed = urlparse(origin)
        host = (parsed.hostname or "").lower()
        if parsed.scheme != "https" and host not in _LOOPBACK_HOSTS:
            raise EndpointNotTrustedError(
                f"Non-loopback custom AI endpoints must use HTTPS (got {url!r})"
            )
        existing = self.list_approved_origins()
        if origin not in existing:
            existing.append(origin)
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._path.write_text(
                json.dumps({"origins": existing}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        return origin

    def remove_origin(self, url: str) -> None:
        try:
            origin = normalize_origin(url)
        except ValueError:
            return
        existing = [o for o in self.list_approved_origins() if o != origin]
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(
            json.dumps({"origins": existing}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def is_allowed(self, url: str) -> bool:
        try:
            origin = normalize_origin(url)
        except ValueError:
            return False
        parsed = urlparse(origin)
        host = (parsed.hostname or "").lower()
        if host in _LOOPBACK_HOSTS:
            return True
        if parsed.scheme == "https" and host in BUILTIN_TRUSTED_HTTPS_HOSTS:
            return True
        return origin in set(self.list_approved_origins())

    def assert_allowed(self, url: str) -> str:
        if not self.is_allowed(url):
            raise EndpointNotTrustedError(
                f"Refusing to transmit local API key to unapproved endpoint {url!r}. "
                "Approve this HTTPS origin locally via Settings or trusted_endpoints.json first."
            )
        return normalize_origin(url)
