"""Default-deny authentication middleware and AI rate limiter for the local Worker (M1)."""

from __future__ import annotations

import hmac
import math
import threading
import time
from typing import Callable, Iterable

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

from config import WorkerSettings

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost", "testclient"})
_PROXY_HEADERS = (
    "x-forwarded-for",
    "forwarded",
    "x-real-ip",
    "tailscale-user-login",
    "tailscale-user-name",
    "cf-connecting-ip",
)

_DEFAULT_RATE_LIMITED_PREFIXES = (
    "/api/workbench/track-a",
    "/api/workbench/track-b",
    "/api/tts/preview",
    "/api/ingest/",
    "/api/pipelines/",
)


class TokenBucketRateLimiter:
    """Thread-safe in-memory token bucket rate limiter for AI/TTS/transcribe routes."""

    def __init__(
        self,
        *,
        capacity: float = 60.0,
        refill_per_sec: float = 2.0,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.capacity = max(1.0, float(capacity))
        self.refill_per_sec = max(0.01, float(refill_per_sec))
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[float, float]] = {}

    def allow(self, key: str, cost: float = 1.0) -> tuple[bool, float]:
        now = self._clock()
        with self._lock:
            tokens, last_ts = self._buckets.get(key, (self.capacity, now))
            elapsed = max(0.0, now - last_ts)
            tokens = min(self.capacity, tokens + elapsed * self.refill_per_sec)
            if tokens >= cost:
                self._buckets[key] = (tokens - cost, now)
                return True, 0.0
            self._buckets[key] = (tokens, now)
            retry_after = math.ceil((cost - tokens) / self.refill_per_sec)
            return False, float(max(1, retry_after))


def _extract_bearer_token(request: Request) -> str | None:
    auth_header = (request.headers.get("authorization") or "").strip()
    if not auth_header:
        return None
    parts = auth_header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


def authorize_request(
    request: Request,
    settings: WorkerSettings,
) -> tuple[bool, int, str, str]:
    """Evaluate default-deny access policy for every route except GET /health.

    Returns (allowed, status_code, detail, actor_key).
    """
    path = request.url.path
    method = request.method.upper()

    # Only GET/HEAD /health and CORS preflight OPTIONS are exempt
    if method == "OPTIONS":
        return True, 200, "preflight", "preflight"
    if path == "/health" and method in ("GET", "HEAD"):
        return True, 200, "health", "health"

    client_host = (request.client.host if request.client else "") or ""
    is_loopback_peer = client_host in _LOOPBACK_HOSTS

    # 1. Personal Bearer Token (constant-time comparison, works over any transport)
    expected_token = (settings.worker_bearer_token or "").strip()
    provided_token = _extract_bearer_token(request)
    if provided_token is not None:
        if expected_token and hmac.compare_digest(provided_token, expected_token):
            return True, 200, "bearer_ok", "bearer:owner"
        return False, 403, "Invalid bearer token", "denied:bearer"

    # 2. Tailscale Serve identity header (ONLY trusted when local tailscaled proxies via loopback)
    ts_login = (request.headers.get("tailscale-user-login") or "").strip().lower()
    if ts_login:
        if not is_loopback_peer:
            return (
                False,
                403,
                "Tailscale identity headers are only accepted from loopback proxy",
                "denied:ts_non_loopback",
            )
        allowed_logins = settings.allowed_tailscale_login_set
        if allowed_logins and ts_login in allowed_logins:
            return True, 200, "tailscale_ok", f"ts:{ts_login}"
        return (
            False,
            403,
            "Tailscale-User-Login is not in ALLOWED_TAILSCALE_LOGINS",
            f"denied:ts:{ts_login}",
        )

    # 3. Direct unproxied loopback connection (zero proxy headers)
    has_proxy_headers = any(h in request.headers for h in _PROXY_HEADERS)
    if is_loopback_peer and not has_proxy_headers:
        return True, 200, "loopback_ok", f"loopback:{client_host}"

    # Default deny
    if has_proxy_headers:
        return (
            False,
            401,
            "Proxied request requires authorized Tailscale-User-Login or Bearer token",
            "denied:proxied",
        )
    return (
        False,
        401,
        "Authentication required for non-loopback Worker access",
        "denied:remote",
    )


class WorkerAuthMiddleware(BaseHTTPMiddleware):
    """Default-deny FastAPI auth + AI route token-bucket rate-limit middleware."""

    def __init__(
        self,
        app,
        *,
        settings: WorkerSettings,
        rate_limiter: TokenBucketRateLimiter | None = None,
        rate_limited_prefixes: Iterable[str] = _DEFAULT_RATE_LIMITED_PREFIXES,
    ) -> None:
        super().__init__(app)
        self._settings = settings
        self._rate_limiter = rate_limiter or TokenBucketRateLimiter()
        self._rate_limited_prefixes = tuple(rate_limited_prefixes)

    async def dispatch(self, request: Request, call_next) -> Response:
        allowed, status_code, detail, actor_key = authorize_request(
            request, self._settings
        )
        if not allowed:
            return JSONResponse(status_code=status_code, content={"detail": detail})

        path = request.url.path
        if request.method.upper() != "OPTIONS" and any(
            path.startswith(prefix) for prefix in self._rate_limited_prefixes
        ):
            ok, retry_after = self._rate_limiter.allow(f"{actor_key}:{path}")
            if not ok:
                return JSONResponse(
                    status_code=429,
                    content={"detail": "Rate limit exceeded for AI/pipeline route"},
                    headers={"Retry-After": str(int(retry_after))},
                )

        return await call_next(request)
