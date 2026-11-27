"""Shared Gemini API key, keyring, and Windows SOCKS-safe httpx2 helpers."""

from __future__ import annotations

import importlib
import importlib.util
import os
from typing import Any

import httpx2
from google import genai
from google.genai import types

from config import WorkerSettings

DEPRECATED_GEMINI_MODEL_PREFIXES = ("gemini-1.5", "gemini-2.0", "gemini-2.5")


class ProviderError(RuntimeError):
    """Base error for AI/media provider failures."""


class ProviderConfigError(ProviderError):
    """Raised when required provider credentials, binaries, or runtimes are missing."""


class StructuredOutputError(ProviderError):
    """Raised when LLM structured JSON extraction/validation fails after retries."""


def resolve_gemini_api_key(
    explicit_key: str | None = None,
    settings: WorkerSettings | None = None,
) -> str | None:
    """Resolve Gemini API key from explicit arg -> settings -> env -> optional OS keyring."""
    candidates = [
        explicit_key,
        settings.gemini_api_key if settings is not None else None,
        os.environ.get("GEMINI_API_KEY"),
        os.environ.get("GOOGLE_API_KEY"),
    ]
    for candidate in candidates:
        if candidate and candidate.strip():
            return candidate.strip()

    try:
        keyring_mod = importlib.import_module("keyring")
        for service_name in ("gemini-api", "google-genai", "polyglot-intel"):
            for account_name in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "default"):
                secret = keyring_mod.get_password(service_name, account_name)
                if secret and secret.strip():
                    return secret.strip()
    except Exception:
        # keyring is optional and absent in default pure-CPU .venv
        pass

    return None


def resolve_http_proxy_url() -> str | None:
    """Return an HTTP/HTTPS proxy URL if present (never socks:// unless socksio exists)."""
    for env_name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        val = os.environ.get(env_name)
        if val and val.strip():
            cleaned = val.strip()
            if not cleaned.lower().startswith("socks"):
                return cleaned
    return None


def _needs_socks_workaround() -> bool:
    socks_installed = importlib.util.find_spec("socksio") is not None
    if socks_installed:
        return False
    all_proxy = os.environ.get("ALL_PROXY") or os.environ.get("all_proxy") or ""
    return all_proxy.strip().lower().startswith("socks")


def build_genai_client(
    api_key: str | None = None,
    *,
    api_version: str = "v1beta",
    settings: WorkerSettings | None = None,
) -> genai.Client:
    """Build a google-genai Client safely, defending against Windows ALL_PROXY=socks5 without socksio."""
    resolved_key = resolve_gemini_api_key(api_key, settings)
    if not resolved_key:
        raise ProviderConfigError(
            "GEMINI_API_KEY / GOOGLE_API_KEY is not configured. "
            "Set it in .env, WorkerSettings, or pass api_key explicitly."
        )

    http_kwargs: dict[str, Any] = {"api_version": api_version}
    if _needs_socks_workaround():
        http_proxy = resolve_http_proxy_url()
        http_kwargs["httpx_client"] = httpx2.Client(proxy=http_proxy, trust_env=False)
        http_kwargs["httpx_async_client"] = httpx2.AsyncClient(
            proxy=http_proxy, trust_env=False
        )

    return genai.Client(
        api_key=resolved_key,
        http_options=types.HttpOptions(**http_kwargs),
    )
