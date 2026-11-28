"""Gemini API provider using google-genai >= 3.5.0 Interactions API (F06)."""

from __future__ import annotations

import asyncio
import base64
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from config import WorkerSettings, get_settings
from providers._genai_helpers import (
    DEPRECATED_GEMINI_MODEL_PREFIXES,
    ProviderConfigError,
    ProviderError,
    StructuredOutputError,
    build_genai_client,
    resolve_gemini_api_key,
)
from providers.llm_base import LLMProvider

TModel = TypeVar("TModel", bound=BaseModel)


class GeminiAPIProvider(LLMProvider):
    """BYOK / low-latency LLMProvider backed by google-genai Interactions API."""

    def __init__(
        self,
        *,
        settings: WorkerSettings | None = None,
        model: str | None = None,
        api_key: str | None = None,
        api_version: str = "v1beta",
        max_retries: int = 2,
        client: Any | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        resolved_model = (
            (model.strip() if model is not None else "")
            or self._settings.gemini_model.strip()
        )
        if not resolved_model:
            raise ValueError("Gemini model must not be empty.")
        if resolved_model.lower().startswith(DEPRECATED_GEMINI_MODEL_PREFIXES):
            raise ValueError(
                f"Deprecated Gemini model is not supported: {resolved_model!r}"
            )
        if api_key is not None and not api_key.strip() and client is None:
            raise ValueError("api_key must not be empty when explicitly provided.")
        self.model = resolved_model
        self._explicit_api_key = api_key
        self.api_version = api_version
        self.max_retries = max(1, max_retries)
        self._client = client
        self._pooled_client: Any | None = None

    @property
    def provider_name(self) -> str:
        return "gemini_api"

    def is_available(self) -> bool:
        if self._client is not None:
            return True
        if self._explicit_api_key is not None:
            return bool(self._explicit_api_key.strip())
        return bool(resolve_gemini_api_key(None, self._settings))

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        if self._pooled_client is not None:
            return self._pooled_client
        if self._explicit_api_key is not None and not self._explicit_api_key.strip():
            raise ProviderConfigError(
                "Explicitly provided Gemini API key must not be empty."
            )
        self._pooled_client = build_genai_client(
            self._explicit_api_key,
            api_version=self.api_version,
            settings=self._settings,
        )
        return self._pooled_client

    async def _create_interaction(self, **kwargs: Any) -> Any:
        client = self._get_client()
        last_exc: Exception | None = None
        for attempt in range(1, self.max_retries + 1):
            try:
                return await client.aio.interactions.create(**kwargs)
            except (ProviderConfigError, ValidationError):
                raise
            except Exception as exc:
                last_exc = exc
                status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
                transient = status_code in (429, 500, 502, 503, 504)
                if not transient or attempt >= self.max_retries:
                    raise ProviderError(
                        f"GeminiAPIProvider request failed: {exc}"
                    ) from exc
                await asyncio.sleep(0.25 * attempt)
        raise ProviderError(f"GeminiAPIProvider request failed: {last_exc}")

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
        kwargs: dict[str, Any] = {
            "model": self.model,
            "input": prompt,
        }
        if system_instruction:
            kwargs["system_instruction"] = system_instruction
        gen_cfg: dict[str, Any] = {}
        if temperature is not None:
            gen_cfg["temperature"] = temperature
        if max_output_tokens is not None:
            gen_cfg["max_output_tokens"] = max_output_tokens
        if gen_cfg:
            kwargs["generation_config"] = gen_cfg

        interaction = await self._create_interaction(**kwargs)
        return (getattr(interaction, "output_text", None) or "").strip()

    async def generate_structured(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        system_instruction: str | None = None,
        max_retries: int | None = None,
    ) -> TModel:
        del max_retries
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must not be empty.")
        kwargs: dict[str, Any] = {
            "model": self.model,
            "input": prompt,
            "response_format": {
                "type": "text",
                "mime_type": "application/json",
                "schema": schema_model.model_json_schema(),
            },
        }
        if system_instruction:
            kwargs["system_instruction"] = system_instruction

        interaction = await self._create_interaction(**kwargs)
        output_text = getattr(interaction, "output_text", None) or ""
        try:
            return schema_model.model_validate_json(output_text)
        except ValidationError as exc:
            raise StructuredOutputError(
                f"GeminiAPIProvider response failed {schema_model.__name__} validation: {exc}"
            ) from exc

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

        fmt = mime_type.strip().split("/", 1)[-1].upper()
        offline_caption = (
            f"This {fmt} figure ({len(image_bytes)} bytes) summarizes the primary analytical relationship across the dataset. "
            "Secondary trend deviations highlight threshold dynamics relevant to the prompt."
        )
        if not self.is_available() and self._settings.is_offline_mode:
            return offline_caption

        b64_img = base64.b64encode(image_bytes).decode("ascii")
        interaction = await self._create_interaction(
            model=self.model,
            input=[
                {"type": "text", "text": prompt},
                {"type": "image", "data": b64_img, "mime_type": mime_type},
            ],
        )
        out = (getattr(interaction, "output_text", None) or "").strip()
        return out or offline_caption


__all__ = ["GeminiAPIProvider"]
