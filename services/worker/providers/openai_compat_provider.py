"""OpenAI-compatible LLMProvider (DeepSeek, OpenRouter, SiliconFlow, Ollama, OpenAI, etc.)."""

from __future__ import annotations

import base64
import json
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from providers._genai_helpers import (
    ProviderConfigError,
    ProviderError,
    StructuredOutputError,
    _needs_socks_workaround,
    resolve_http_proxy_url,
)
from providers.antigravity_provider import parse_and_validate_json
from providers.llm_base import LLMProvider
from providers.secret_store import TrustedEndpointStore

TModel = TypeVar("TModel", bound=BaseModel)

DEFAULT_STRUCTURED_MAX_TOKENS = 8192


class OpenAICompatProvider(LLMProvider):
    """Generic OpenAI-compatible Chat Completions provider with endpoint allowlist guard."""

    def __init__(
        self,
        *,
        base_url: str,
        model: str,
        api_key: str | None = None,
        trusted_endpoints: TrustedEndpointStore | None = None,
        supports_vision: bool = True,
        supports_json_object: bool = True,
        timeout_sec: float = 60.0,
        structured_max_tokens: int = DEFAULT_STRUCTURED_MAX_TOKENS,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        cleaned_url = (base_url or "").strip().rstrip("/")
        if not cleaned_url:
            raise ValueError("OpenAICompatProvider requires a non-empty base_url.")
        if not model or not model.strip():
            raise ValueError("OpenAICompatProvider requires a non-empty model.")
        if trusted_endpoints is not None:
            trusted_endpoints.assert_allowed(cleaned_url)
        self.base_url = cleaned_url
        self.model = model.strip()
        self._api_key = (api_key or "").strip()
        self._trusted_endpoints = trusted_endpoints
        self.supports_vision = supports_vision
        self.supports_json_object = supports_json_object
        self.timeout_sec = max(5.0, float(timeout_sec))
        self.structured_max_tokens = max(256, int(structured_max_tokens))
        self._external_client = http_client
        self._owned_client: httpx.AsyncClient | None = None

    @property
    def provider_name(self) -> str:
        return "openai_compat"

    def is_available(self) -> bool:
        if self._external_client is not None:
            return True
        if self._trusted_endpoints is not None and not self._trusted_endpoints.is_allowed(
            self.base_url
        ):
            return False
        # Local loopback Ollama/LM Studio does not require an API key
        low = self.base_url.lower()
        if any(h in low for h in ("127.0.0.1", "localhost", "[::1]")):
            return True
        return bool(self._api_key)

    def _get_client(self) -> httpx.AsyncClient:
        if self._external_client is not None:
            return self._external_client
        if self._owned_client is None or self._owned_client.is_closed:
            client_kwargs: dict[str, Any] = {
                "timeout": self.timeout_sec,
                "follow_redirects": False,
            }
            if _needs_socks_workaround():
                client_kwargs["proxy"] = resolve_http_proxy_url()
                client_kwargs["trust_env"] = False
            self._owned_client = httpx.AsyncClient(**client_kwargs)
        return self._owned_client

    async def aclose(self) -> None:
        if self._owned_client is not None and not self._owned_client.is_closed:
            await self._owned_client.aclose()
            self._owned_client = None

    def _headers(self) -> dict[str, str]:
        if self._trusted_endpoints is not None:
            self._trusted_endpoints.assert_allowed(self.base_url)
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        return headers

    def _chat_url(self) -> str:
        if self.base_url.endswith("/chat/completions"):
            return self.base_url
        if self.base_url.endswith("/v1"):
            return f"{self.base_url}/chat/completions"
        return f"{self.base_url}/chat/completions"

    def _models_url(self) -> str:
        base = self.base_url
        if base.endswith("/chat/completions"):
            base = base[: -len("/chat/completions")]
        return f"{base}/models"

    async def _post_chat(self, payload: dict[str, Any], *, timeout_sec: float | None = None) -> str:
        client = self._get_client()
        try:
            resp = await client.post(
                self._chat_url(),
                headers=self._headers(),
                json=payload,
                timeout=timeout_sec or self.timeout_sec,
            )
        except Exception as exc:
            raise ProviderError(f"OpenAICompatProvider network failure: {exc}") from exc

        if resp.status_code >= 400:
            err = ProviderError(
                f"OpenAICompatProvider HTTP {resp.status_code}: {resp.text[:240]}"
            )
            setattr(err, "status_code", resp.status_code)
            raise err

        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            raise ProviderError("OpenAICompatProvider returned empty choices.")
        message = choices[0].get("message") or {}
        content = message.get("content")
        if isinstance(content, list):
            parts = [str(p.get("text", "")) for p in content if isinstance(p, dict)]
            return "".join(parts).strip()
        return str(content or "").strip()

    async def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
    ) -> str:
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must not be empty.")
        messages: list[dict[str, Any]] = []
        if system_instruction and system_instruction.strip():
            messages.append({"role": "system", "content": system_instruction.strip()})
        messages.append({"role": "user", "content": prompt})
        payload: dict[str, Any] = {"model": self.model, "messages": messages}
        if temperature is not None:
            payload["temperature"] = temperature
        if max_output_tokens is not None:
            payload["max_tokens"] = max_output_tokens
        return await self._post_chat(payload)

    async def generate_structured(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        system_instruction: str | None = None,
        max_retries: int = 2,
        max_tokens: int | None = None,
        max_output_tokens: int | None = None,
    ) -> TModel:
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must not be empty.")
        schema_json = json.dumps(schema_model.model_json_schema(), ensure_ascii=False)
        sys_msg = (
            f"{system_instruction.strip()}\n\n" if system_instruction else ""
        ) + (
            "Return ONLY a single valid JSON object conforming strictly to the provided JSON Schema."
        )
        base_prompt = f"{prompt}\n\nJSON Schema:\n{schema_json}"
        current_prompt = base_prompt
        last_exc: Exception | None = None
        attempts = max(1, int(max_retries))
        resolved_max_tokens = (
            max(1, int(max_tokens))
            if max_tokens is not None
            else (
                max(1, int(max_output_tokens))
                if max_output_tokens is not None
                else self.structured_max_tokens
            )
        )

        for attempt in range(1, attempts + 1):
            payload: dict[str, Any] = {
                "model": self.model,
                "messages": [
                    {"role": "system", "content": sys_msg},
                    {"role": "user", "content": current_prompt},
                ],
                "temperature": 0.1,
                "max_tokens": resolved_max_tokens,
            }
            if self.supports_json_object:
                payload["response_format"] = {"type": "json_object"}
            raw = await self._post_chat(payload)
            try:
                return parse_and_validate_json(raw, schema_model)
            except (ValidationError, ValueError, json.JSONDecodeError) as exc:
                last_exc = exc
                if attempt >= attempts:
                    break
                current_prompt = (
                    f"{base_prompt}\n\nPrevious JSON failed validation ({exc}). "
                    "Fix it and return ONLY valid JSON."
                )
        raise StructuredOutputError(
            f"OpenAICompatProvider failed {schema_model.__name__} validation: {last_exc}"
        ) from last_exc

    async def describe_figure(
        self,
        image_bytes: bytes,
        mime_type: str,
        prompt: str,
    ) -> str:
        if not image_bytes:
            raise ValueError("image_bytes must not be empty.")
        if not mime_type or not mime_type.strip().lower().startswith("image/"):
            raise ValueError(f"Unsupported image mime_type: {mime_type!r}")
        if not prompt or not prompt.strip():
            raise ValueError("prompt must not be empty.")
        if not self.supports_vision:
            raise ProviderConfigError(
                f"OpenAICompat model {self.model!r} is marked supports_vision=False"
            )
        b64 = base64.b64encode(image_bytes).decode("ascii")
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{mime_type};base64,{b64}"},
                        },
                    ],
                }
            ],
            "max_tokens": 240,
        }
        return await self._post_chat(payload)

    async def discover_models(self, *, timeout_sec: float = 8.0) -> list[str]:
        """Query GET {base_url}/models for dynamic model dropdown discovery."""
        if not self.is_available():
            return []
        client = self._get_client()
        try:
            resp = await client.get(
                self._models_url(),
                headers=self._headers(),
                timeout=timeout_sec,
            )
            if resp.status_code != 200:
                return []
            data = resp.json()
            items = data.get("data") if isinstance(data, dict) else data
            if not isinstance(items, list):
                return []
            models = [
                str(item.get("id")).strip()
                for item in items
                if isinstance(item, dict) and item.get("id")
            ]
            return list(dict.fromkeys(models))
        except Exception:
            return []
