"""Unified ModelRouter: single AI/Vision/TTS/Transcribe entrypoint with fault-domain failover & circuit breakers (M2)."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
import threading
import time
from typing import Any, Callable, Literal, TypeVar

from pydantic import BaseModel, Field

from config import WorkerSettings, get_settings
from providers._genai_helpers import ProviderConfigError, ProviderError, resolve_gemini_api_key
from providers.antigravity_provider import AntigravityProvider
from providers.gemini_api_provider import GeminiAPIProvider
from providers.llm_base import LLMProvider
from providers.openai_compat_provider import OpenAICompatProvider
from providers.secret_store import LocalSecretStore, TrustedEndpointStore, mask_secret
from providers.transcribe_provider import TranscribeProvider, TranscriptionResult
from providers.tts_provider import TTSProvider, TTSResult, TTSSegmentInput

TModel = TypeVar("TModel", bound=BaseModel)

PurposeSlot = Literal["fast", "batch", "deep", "tts", "transcribe"]
ProviderKind = Literal["antigravity", "gemini_api", "openai_compat", "edge_tts", "offline"]
FaultDomain = Literal["google", "openai_compat", "edge", "offline"]

PURPOSE_TIMEOUT_SECONDS: dict[PurposeSlot, float] = {
    "fast": 15.0,
    "batch": 45.0,
    "deep": 120.0,
    "tts": 60.0,
    "transcribe": 90.0,
}

BUILTIN_DISCOVERABLE_MODELS: dict[str, list[dict[str, Any]]] = {
    "antigravity": [
        {"id": "gemini-3.5-flash", "label": "Gemini 3.5 Flash", "supports_vision": True, "supports_json_schema": True, "slots": ["fast", "batch", "deep"]},
        {"id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen", "supports_vision": True, "supports_json_schema": True, "slots": ["deep", "batch", "fast"]},
    ],
    "gemini_api": [
        {"id": "gemini-3.5-flash", "label": "Gemini 3.5 Flash (API)", "supports_vision": True, "supports_json_schema": True, "slots": ["fast", "batch", "deep"]},
        {"id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen (API)", "supports_vision": True, "supports_json_schema": True, "slots": ["deep", "batch"]},
        {"id": "gemini-3.8-flash-tts", "label": "Gemini 3.8 Flash TTS", "supports_vision": False, "supports_json_schema": False, "slots": ["tts"]},
        {"id": "gemini-3.5-transcribe", "label": "Gemini 3.5 Transcribe", "supports_vision": False, "supports_json_schema": False, "slots": ["transcribe"]},
    ],
    "openai_compat": [
        {"id": "gpt-4o-mini", "label": "GPT-4o mini", "supports_vision": True, "supports_json_schema": True, "slots": ["fast", "batch"]},
        {"id": "gpt-4o", "label": "GPT-4o", "supports_vision": True, "supports_json_schema": True, "slots": ["deep", "batch"]},
        {"id": "deepseek-chat", "label": "DeepSeek Chat", "supports_vision": False, "supports_json_schema": True, "slots": ["fast", "batch", "deep"]},
        {"id": "deepseek-reasoner", "label": "DeepSeek Reasoner", "supports_vision": False, "supports_json_schema": False, "slots": ["deep"]},
    ],
}


class AIMeta(BaseModel):
    """Explicit provenance tag attached to every AI-generated artifact or response."""

    provider: str
    model: str
    purpose: PurposeSlot
    latency_ms: int = Field(default=0, ge=0)
    is_fallback: bool = False
    fallback_reason: str | None = None
    attempts: int = Field(default=1, ge=1)
    generated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class RouteTarget(BaseModel):
    provider: ProviderKind
    model: str = Field(min_length=1)
    base_url: str | None = None
    supports_vision: bool = True
    supports_json_schema: bool = True

    @property
    def fault_domain(self) -> FaultDomain:
        if self.provider in ("antigravity", "gemini_api"):
            return "google"
        if self.provider == "openai_compat":
            return "openai_compat"
        if self.provider == "edge_tts":
            return "edge"
        return "offline"


class RoutingConfig(BaseModel):
    """User-editable 5-slot AI routing configuration (all slots freely changeable)."""

    config_version: int = Field(default=1, ge=1)
    fast: RouteTarget = Field(
        default_factory=lambda: RouteTarget(
            provider="antigravity", model="gemini-3.5-flash"
        )
    )
    batch: RouteTarget = Field(
        default_factory=lambda: RouteTarget(
            provider="antigravity", model="gemini-3.5-flash"
        )
    )
    deep: RouteTarget = Field(
        default_factory=lambda: RouteTarget(
            provider="antigravity", model="gemini-4-hydrogen"
        )
    )
    tts: RouteTarget = Field(
        default_factory=lambda: RouteTarget(
            provider="gemini_api",
            model="gemini-3.8-flash-tts",
            supports_vision=False,
            supports_json_schema=False,
        )
    )
    transcribe: RouteTarget = Field(
        default_factory=lambda: RouteTarget(
            provider="gemini_api",
            model="gemini-3.5-transcribe",
            supports_vision=False,
            supports_json_schema=False,
        )
    )
    openai_compat_base_url: str | None = None
    openai_compat_default_model: str = "deepseek-chat"
    openai_compat_supports_vision: bool = False
    custom_models: list[str] = Field(default_factory=list)


@dataclass
class _CircuitEntry:
    consecutive_failures: int = 0
    opened_until_mono: float = 0.0
    last_error: str | None = None
    total_calls: int = 0
    total_failures: int = 0


class CircuitBreakerRegistry:
    """Real per-(provider, model) circuit breaker with auth/quota vs 429 cooldowns."""

    def __init__(
        self,
        *,
        failure_threshold: int = 2,
        default_cooldown_sec: float = 60.0,
        auth_cooldown_sec: float = 300.0,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.failure_threshold = max(1, int(failure_threshold))
        self.default_cooldown_sec = max(1.0, float(default_cooldown_sec))
        self.auth_cooldown_sec = max(5.0, float(auth_cooldown_sec))
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        self._entries: dict[tuple[str, str], _CircuitEntry] = {}

    def is_open(self, provider: str, model: str) -> bool:
        now = self._clock()
        with self._lock:
            entry = self._entries.get((provider, model))
            if entry is None:
                return False
            return entry.opened_until_mono > now

    def record_success(self, provider: str, model: str) -> None:
        with self._lock:
            entry = self._entries.setdefault((provider, model), _CircuitEntry())
            entry.total_calls += 1
            entry.consecutive_failures = 0
            entry.opened_until_mono = 0.0
            entry.last_error = None

    def record_failure(
        self,
        provider: str,
        model: str,
        error: str,
        *,
        hard_auth_or_quota: bool = False,
    ) -> None:
        now = self._clock()
        with self._lock:
            entry = self._entries.setdefault((provider, model), _CircuitEntry())
            entry.total_calls += 1
            entry.total_failures += 1
            entry.consecutive_failures += 1
            entry.last_error = error[:180]
            if hard_auth_or_quota:
                entry.opened_until_mono = now + self.auth_cooldown_sec
            elif entry.consecutive_failures >= self.failure_threshold:
                entry.opened_until_mono = now + self.default_cooldown_sec

    def snapshot(self) -> list[dict[str, Any]]:
        now = self._clock()
        with self._lock:
            out: list[dict[str, Any]] = []
            for (prov, mod), entry in sorted(self._entries.items()):
                remaining = max(0.0, entry.opened_until_mono - now)
                out.append(
                    {
                        "provider": prov,
                        "model": mod,
                        "state": "open" if remaining > 0 else "closed",
                        "cooldown_remaining_sec": round(remaining, 1),
                        "consecutive_failures": entry.consecutive_failures,
                        "total_calls": entry.total_calls,
                        "total_failures": entry.total_failures,
                        "last_error": entry.last_error,
                    }
                )
            return out


def _classify_error(exc: BaseException) -> Literal["auth_quota", "rate_limit", "transient", "other"]:
    code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    msg = str(exc).lower()
    if code in (401, 403) or any(
        tok in msg
        for tok in (
            "401",
            "403",
            "unauthorized",
            "forbidden",
            "invalid api key",
            "api key not valid",
            "quota exceeded",
            "insufficient_quota",
            "billing",
        )
    ):
        return "auth_quota"
    if code == 429 or "429" in msg or "rate limit" in msg or "resource_exhausted" in msg:
        return "rate_limit"
    if isinstance(exc, asyncio.TimeoutError) or code in (500, 502, 503, 504):
        return "transient"
    return "other"


def _is_custom_tts_mock(provider: Any) -> bool:
    """Detect injected test doubles / explicitly customized TTS instances vs default TTSProvider."""
    if provider is None:
        return False
    if type(provider) is not TTSProvider:
        return True
    if getattr(provider, "_genai_client", None) is not None:
        return True
    edge_cls = getattr(provider, "_edge_communicator_cls", None)
    if edge_cls is not None and getattr(edge_cls, "__module__", "") != "edge_tts.communicate":
        return True
    return False


def _is_custom_transcribe_mock(provider: Any) -> bool:
    """Detect injected test doubles / explicitly customized Transcribe instances vs default TranscribeProvider."""
    if provider is None:
        return False
    if type(provider) is not TranscribeProvider:
        return True
    if getattr(provider, "_genai_client", None) is not None:
        return True
    return False


class ModelRouter(LLMProvider):
    """Unified multi-provider AI/Vision/TTS/Transcribe router with pooled clients & fault-domain failover."""

    def __init__(
        self,
        *,
        settings: WorkerSettings | None = None,
        routing_config: RoutingConfig | None = None,
        secret_store: LocalSecretStore | None = None,
        trusted_endpoints: TrustedEndpointStore | None = None,
        circuit_breaker: CircuitBreakerRegistry | None = None,
        provider_overrides: dict[tuple[str, str], LLMProvider] | None = None,
        tts_provider: TTSProvider | None = None,
        transcribe_provider: TranscribeProvider | None = None,
        pin_tts_override: bool | None = None,
        pin_transcribe_override: bool | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._config = routing_config or RoutingConfig()
        self._secrets = secret_store or LocalSecretStore(
            fallback_path=self._settings.resolved_local_data_dir / "secrets.json",
            use_keyring=False if self._settings.is_offline_mode else True,
        )
        self._trusted = trusted_endpoints or TrustedEndpointStore(
            self._settings.resolved_trusted_endpoints_path
        )
        self.circuits = circuit_breaker or CircuitBreakerRegistry()
        self._overrides: dict[tuple[str, str], LLMProvider] = dict(provider_overrides or {})
        self._pool: dict[tuple[int, str, str, str, bool, bool], LLMProvider] = {}
        self._tts_override = tts_provider
        self._tts_override_pinned = (
            bool(pin_tts_override)
            if pin_tts_override is not None
            else _is_custom_tts_mock(tts_provider)
        )
        self._transcribe_override = transcribe_provider
        self._transcribe_override_pinned = (
            bool(pin_transcribe_override)
            if pin_transcribe_override is not None
            else _is_custom_transcribe_mock(transcribe_provider)
        )
        self._stats_lock = threading.Lock()
        self._daily_stats: dict[str, dict[str, Any]] = {}

    @property
    def provider_name(self) -> str:
        return "model_router"

    @property
    def config(self) -> RoutingConfig:
        return self._config

    @property
    def secrets(self) -> LocalSecretStore:
        return self._secrets

    @property
    def trusted_endpoints(self) -> TrustedEndpointStore:
        return self._trusted

    def _resolve_gemini_key(self) -> str | None:
        local = self._secrets.get_secret("gemini_api_key")
        if local:
            return local
        return resolve_gemini_api_key(None, self._settings)

    def _resolve_openai_key(self) -> str | None:
        return self._secrets.get_secret("openai_compat_api_key")

    def is_available(self) -> bool:
        """Pure in-memory synchronous availability check (never blocks event loop)."""
        if self._overrides:
            return any(p.is_available() for p in self._overrides.values())
        if self._resolve_gemini_key():
            return True
        if self._config.openai_compat_base_url:
            if self._trusted.is_allowed(self._config.openai_compat_base_url):
                low = self._config.openai_compat_base_url.lower()
                if any(h in low for h in ("127.0.0.1", "localhost", "[::1]")):
                    return True
                return bool(self._resolve_openai_key())
        return False

    def update_routing_config(
        self,
        new_config: RoutingConfig,
        *,
        gemini_api_key: str | None = None,
        openai_compat_api_key: str | None = None,
        approve_openai_base_url: bool = False,
    ) -> RoutingConfig:
        if gemini_api_key is not None:
            self._secrets.set_secret("gemini_api_key", gemini_api_key)
        if openai_compat_api_key is not None:
            self._secrets.set_secret("openai_compat_api_key", openai_compat_api_key)
        if new_config.openai_compat_base_url and approve_openai_base_url:
            self._trusted.approve_origin(new_config.openai_compat_base_url)
        for slot in ("fast", "batch", "deep"):
            target: RouteTarget = getattr(new_config, slot)
            if target.provider == "openai_compat" and target.base_url and approve_openai_base_url:
                self._trusted.approve_origin(target.base_url)

        bumped = new_config.model_copy(
            update={"config_version": max(new_config.config_version, self._config.config_version + 1)}
        )
        self._config = bumped
        self._pool.clear()
        if not self._tts_override_pinned:
            self._tts_override = None
        if not self._transcribe_override_pinned:
            self._transcribe_override = None
        return bumped

    def set_tts_override(
        self, provider: TTSProvider | None, *, pinned: bool = True
    ) -> None:
        """Explicitly inject or clear a TTS provider override (for tests or forced mocks)."""
        self._tts_override = provider
        self._tts_override_pinned = bool(pinned) if provider is not None else False

    def set_transcribe_override(
        self, provider: TranscribeProvider | None, *, pinned: bool = True
    ) -> None:
        """Explicitly inject or clear a Transcribe provider override (for tests or forced mocks)."""
        self._transcribe_override = provider
        self._transcribe_override_pinned = bool(pinned) if provider is not None else False

    def _get_or_create_provider(self, target: RouteTarget, *, timeout_sec: float) -> LLMProvider:
        override = self._overrides.get((target.provider, target.model))
        if override is not None:
            return override

        base_url_key = (target.base_url or self._config.openai_compat_base_url or "").strip()
        cache_key = (
            self._config.config_version,
            target.provider,
            target.model,
            base_url_key,
            target.supports_vision,
            target.supports_json_schema,
        )
        cached = self._pool.get(cache_key)
        if cached is not None:
            return cached

        if target.provider == "antigravity":
            prov: LLMProvider = AntigravityProvider(
                settings=self._settings,
                model=target.model,
                api_key=self._resolve_gemini_key(),
                max_retries=1,
            )
        elif target.provider == "gemini_api":
            prov = GeminiAPIProvider(
                settings=self._settings,
                model=target.model,
                api_key=self._resolve_gemini_key(),
                api_version="v1beta",
                max_retries=1,
            )
        elif target.provider == "openai_compat":
            resolved_url = target.base_url or self._config.openai_compat_base_url or ""
            if not resolved_url:
                raise ProviderConfigError("OpenAI-compatible base_url is not configured.")
            prov = OpenAICompatProvider(
                base_url=resolved_url,
                model=target.model,
                api_key=self._resolve_openai_key(),
                trusted_endpoints=self._trusted,
                supports_vision=target.supports_vision,
                supports_json_object=target.supports_json_schema,
                timeout_sec=timeout_sec,
            )
        else:
            raise ProviderConfigError(f"Unsupported LLM provider kind: {target.provider!r}")

        self._pool[cache_key] = prov
        return prov

    def _build_candidate_chain(
        self,
        purpose: PurposeSlot,
        *,
        require_vision: bool = False,
        override_target: RouteTarget | None = None,
    ) -> list[RouteTarget]:
        primary: RouteTarget = override_target or getattr(self._config, purpose)
        chain: list[RouteTarget] = [primary]

        # Same-domain alternate model bucket (helps survive single-model 429 rate limits)
        if primary.fault_domain == "google":
            alt_model = (
                "gemini-3.5-flash"
                if primary.model != "gemini-3.5-flash"
                else "gemini-4-hydrogen"
            )
            chain.append(
                RouteTarget(
                    provider="gemini_api" if primary.provider == "antigravity" else "antigravity",
                    model=alt_model,
                    supports_vision=True,
                    supports_json_schema=True,
                )
            )
            if primary.provider == "antigravity":
                chain.append(
                    RouteTarget(
                        provider="gemini_api",
                        model=primary.model,
                        supports_vision=True,
                        supports_json_schema=True,
                    )
                )

        # Independent fault-domain fallback: OpenAI-compatible channel if configured
        if self._config.openai_compat_base_url and (
            not require_vision or self._config.openai_compat_supports_vision
        ):
            default_oai_model = self._config.openai_compat_default_model
            oai_supports_json = next(
                (
                    bool(item.get("supports_json_schema", True))
                    for item in BUILTIN_DISCOVERABLE_MODELS.get("openai_compat", [])
                    if item.get("id") == default_oai_model
                ),
                True,
            )
            oai_target = RouteTarget(
                provider="openai_compat",
                model=default_oai_model,
                base_url=self._config.openai_compat_base_url,
                supports_vision=self._config.openai_compat_supports_vision,
                supports_json_schema=oai_supports_json,
            )
            if (oai_target.provider, oai_target.model) != (primary.provider, primary.model):
                chain.append(oai_target)

        # Deduplicate while preserving order and capability requirements
        deduped: list[RouteTarget] = []
        seen: set[tuple[str, str]] = set()
        for item in chain:
            if require_vision and not item.supports_vision:
                continue
            key = (item.provider, item.model)
            if key not in seen:
                seen.add(key)
                deduped.append(item)
        return deduped

    def _record_call_metric(self, meta: AIMeta) -> None:
        key = f"{meta.provider}:{meta.model}"
        with self._stats_lock:
            bucket = self._daily_stats.setdefault(
                key,
                {"calls": 0, "fallbacks": 0, "total_latency_ms": 0, "last_purpose": meta.purpose},
            )
            bucket["calls"] += 1
            if meta.is_fallback:
                bucket["fallbacks"] += 1
            bucket["total_latency_ms"] += meta.latency_ms
            bucket["last_purpose"] = meta.purpose

    def get_ai_stats_snapshot(self) -> dict[str, Any]:
        with self._stats_lock:
            out: dict[str, Any] = {}
            for key, bucket in self._daily_stats.items():
                calls = max(1, int(bucket["calls"]))
                out[key] = {
                    "calls": int(bucket["calls"]),
                    "fallbacks": int(bucket["fallbacks"]),
                    "avg_latency_ms": round(bucket["total_latency_ms"] / calls, 1),
                    "last_purpose": bucket["last_purpose"],
                }
            return out

    async def _execute_with_failover(
        self,
        *,
        purpose: PurposeSlot,
        require_vision: bool,
        call_fn: Callable[[LLMProvider], Any],
        timeout_override_sec: float | None = None,
        override_target: RouteTarget | None = None,
    ) -> tuple[Any, AIMeta]:
        timeout_sec = timeout_override_sec or PURPOSE_TIMEOUT_SECONDS[purpose]
        candidates = self._build_candidate_chain(
            purpose,
            require_vision=require_vision,
            override_target=override_target,
        )
        blocked_domains: set[FaultDomain] = set()
        attempts = 0
        last_exc: Exception | None = None
        fallback_reason: str | None = None

        for idx, target in enumerate(candidates):
            if target.fault_domain in blocked_domains:
                continue
            if self.circuits.is_open(target.provider, target.model):
                fallback_reason = f"circuit_open:{target.provider}/{target.model}"
                continue

            try:
                provider = self._get_or_create_provider(target, timeout_sec=timeout_sec)
            except Exception as exc:
                last_exc = exc
                fallback_reason = str(exc)[:120]
                continue

            if not provider.is_available():
                fallback_reason = f"unavailable:{target.provider}"
                continue

            attempts += 1
            t0 = time.monotonic()
            try:
                value = await asyncio.wait_for(call_fn(provider), timeout=timeout_sec)
                latency_ms = int(round((time.monotonic() - t0) * 1000))
                self.circuits.record_success(target.provider, target.model)
                meta = AIMeta(
                    provider=target.provider,
                    model=target.model,
                    purpose=purpose,
                    latency_ms=latency_ms,
                    is_fallback=idx > 0,
                    fallback_reason=fallback_reason if idx > 0 else None,
                    attempts=attempts,
                )
                self._record_call_metric(meta)
                return value, meta
            except Exception as exc:
                last_exc = exc
                kind = _classify_error(exc)
                hard_auth = kind == "auth_quota"
                self.circuits.record_failure(
                    target.provider,
                    target.model,
                    str(exc),
                    hard_auth_or_quota=hard_auth,
                )
                fallback_reason = f"{kind}:{target.provider}/{target.model}"
                if hard_auth:
                    # 401/403/quota -> skip remaining models in the SAME fault domain immediately!
                    blocked_domains.add(target.fault_domain)

        raise ProviderError(
            f"All AI candidates exhausted for purpose={purpose!r} after {attempts} attempt(s): {last_exc}"
        ) from last_exc

    # --- Explicit AIMeta API ---
    async def generate_text_with_meta(
        self,
        prompt: str,
        *,
        purpose: PurposeSlot = "fast",
        system_instruction: str | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
        timeout_sec: float | None = None,
        override_target: RouteTarget | None = None,
    ) -> tuple[str, AIMeta]:
        return await self._execute_with_failover(
            purpose=purpose,
            require_vision=False,
            timeout_override_sec=timeout_sec,
            override_target=override_target,
            call_fn=lambda p: p.generate_text(
                prompt,
                system_instruction=system_instruction,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
            ),
        )

    async def generate_structured_with_meta(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        purpose: PurposeSlot = "deep",
        system_instruction: str | None = None,
        max_retries: int = 2,
        timeout_sec: float | None = None,
        override_target: RouteTarget | None = None,
    ) -> tuple[TModel, AIMeta]:
        return await self._execute_with_failover(
            purpose=purpose,
            require_vision=False,
            timeout_override_sec=timeout_sec,
            override_target=override_target,
            call_fn=lambda p: p.generate_structured(
                prompt,
                schema_model,
                system_instruction=system_instruction,
                max_retries=max_retries,
            ),
        )

    async def describe_figure_with_meta(
        self,
        image_bytes: bytes,
        mime_type: str,
        prompt: str,
        *,
        purpose: PurposeSlot = "deep",
        timeout_sec: float | None = None,
    ) -> tuple[str, AIMeta]:
        return await self._execute_with_failover(
            purpose=purpose,
            require_vision=True,
            timeout_override_sec=timeout_sec,
            call_fn=lambda p: p.describe_figure(image_bytes, mime_type, prompt),
        )

    # --- LLMProvider compatibility methods ---
    async def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
    ) -> str:
        text, _ = await self.generate_text_with_meta(
            prompt,
            purpose="fast",
            system_instruction=system_instruction,
            temperature=temperature,
            max_output_tokens=max_output_tokens,
        )
        return text

    async def generate_structured(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        system_instruction: str | None = None,
        max_retries: int = 2,
    ) -> TModel:
        val, _ = await self.generate_structured_with_meta(
            prompt,
            schema_model,
            purpose="deep",
            system_instruction=system_instruction,
            max_retries=max_retries,
        )
        return val

    async def describe_figure(
        self,
        image_bytes: bytes,
        mime_type: str,
        prompt: str,
    ) -> str:
        text, _ = await self.describe_figure_with_meta(
            image_bytes,
            mime_type,
            prompt,
            purpose="deep",
        )
        return text

    # --- Unified TTS & Transcribe routing ---
    def get_tts_provider(self) -> TTSProvider:
        if self._tts_override is not None:
            return self._tts_override
        target = self._config.tts
        resolved_key = self._resolve_gemini_key()
        if target.provider == "offline":
            backend: Literal["auto", "gemini", "edge", "offline"] = "offline"
        elif target.provider == "edge_tts":
            backend = "edge"
        elif self._settings.is_offline_mode and not resolved_key:
            backend = "offline"
        else:
            backend = "auto"
        return TTSProvider(
            settings=self._settings,
            api_key=resolved_key,
            model=target.model,
            backend=backend,
        )

    def get_transcribe_provider(self) -> TranscribeProvider:
        if self._transcribe_override is not None:
            return self._transcribe_override
        return TranscribeProvider(
            settings=self._settings,
            api_key=self._resolve_gemini_key(),
            model=self._config.transcribe.model,
        )

    async def synthesize_segments(
        self, segments: list[TTSSegmentInput], **kwargs: Any
    ) -> TTSResult:
        return await asyncio.wait_for(
            self.get_tts_provider().synthesize_segments(segments, **kwargs),
            timeout=PURPOSE_TIMEOUT_SECONDS["tts"],
        )

    async def transcribe_voice_memo(self, audio_path: Any, **kwargs: Any) -> TranscriptionResult:
        return await asyncio.wait_for(
            self.get_transcribe_provider().transcribe_voice_memo(audio_path, **kwargs),
            timeout=PURPOSE_TIMEOUT_SECONDS["transcribe"],
        )

    # --- Model discovery & sanitized UI payload ---
    async def discover_models(self) -> dict[str, Any]:
        """Discover selectable models across built-in Google, configured OpenAI-compat, and custom IDs."""
        catalog: dict[str, list[dict[str, Any]]] = {
            k: [dict(item) for item in v]
            for k, v in BUILTIN_DISCOVERABLE_MODELS.items()
        }
        discovered_openai: list[str] = []
        if self._config.openai_compat_base_url and self._trusted.is_allowed(
            self._config.openai_compat_base_url
        ):
            oai = OpenAICompatProvider(
                base_url=self._config.openai_compat_base_url,
                model=self._config.openai_compat_default_model,
                api_key=self._resolve_openai_key(),
                trusted_endpoints=self._trusted,
            )
            try:
                discovered_openai = await oai.discover_models()
            finally:
                await oai.aclose()

        existing_oai_ids = {m["id"] for m in catalog["openai_compat"]}
        for mid in discovered_openai:
            if mid not in existing_oai_ids:
                catalog["openai_compat"].append(
                    {
                        "id": mid,
                        "label": mid,
                        "supports_vision": self._config.openai_compat_supports_vision,
                        "supports_json_schema": True,
                        "slots": ["fast", "batch", "deep"],
                    }
                )

        return {
            "providers": catalog,
            "custom_models": list(self._config.custom_models),
            "target_node": {
                "node_id": self._settings.node_id,
                "display_name": self._settings.node_display_name,
            },
        }

    def get_sanitized_config(self) -> dict[str, Any]:
        return {
            "target_node": {
                "node_id": self._settings.node_id,
                "display_name": self._settings.node_display_name,
                "priority": self._settings.node_priority,
            },
            "routing": self._config.model_dump(mode="json"),
            "masked_secrets": {
                "gemini_api_key": mask_secret(self._resolve_gemini_key()),
                "openai_compat_api_key": mask_secret(self._resolve_openai_key()),
            },
            "trusted_endpoints": self._trusted.list_approved_origins(),
            "circuits": self.circuits.snapshot(),
            "ai_stats": self.get_ai_stats_snapshot(),
        }
