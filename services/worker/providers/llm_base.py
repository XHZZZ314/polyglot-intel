"""LLMProvider abstract base class (BYOK Seam #1) and deterministic FakeLLMProvider."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any, Callable, TypeVar

from pydantic import BaseModel

from providers._genai_helpers import (
    ProviderConfigError,
    ProviderError,
    StructuredOutputError,
)

TModel = TypeVar("TModel", bound=BaseModel)


class LLMProvider(ABC):
    """BYOK Seam #1: Provider-agnostic LLM text and structured-output contract."""

    @property
    @abstractmethod
    def provider_name(self) -> str: ...

    @abstractmethod
    def is_available(self) -> bool: ...

    @abstractmethod
    async def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
    ) -> str: ...

    @abstractmethod
    async def generate_structured(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        system_instruction: str | None = None,
        max_retries: int = 3,
    ) -> TModel: ...

    @abstractmethod
    async def describe_figure(
        self,
        image_bytes: bytes,
        mime_type: str,
        prompt: str,
    ) -> str: ...


class FakeLLMProvider(LLMProvider):
    """Deterministic offline test double validating structured outputs against Pydantic schemas."""

    def __init__(
        self,
        *,
        responses: dict[type[BaseModel], Any] | None = None,
        text_responses: list[str] | Callable[[str], str] | None = None,
        default_text: str = "OK",
        available: bool = True,
    ) -> None:
        self._responses = dict(responses or {})
        self._text_responses = text_responses
        self._text_index = 0
        self._default_text = default_text
        self._available = available
        self.calls: list[dict[str, Any]] = []

    @property
    def provider_name(self) -> str:
        return "fake"

    def is_available(self) -> bool:
        return self._available

    async def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
    ) -> str:
        self.calls.append(
            {
                "kind": "text",
                "prompt": prompt,
                "system_instruction": system_instruction,
                "temperature": temperature,
                "max_output_tokens": max_output_tokens,
            }
        )
        if callable(self._text_responses):
            return self._text_responses(prompt)
        if isinstance(self._text_responses, list) and self._text_responses:
            idx = min(self._text_index, len(self._text_responses) - 1)
            self._text_index += 1
            return self._text_responses[idx]
        return self._default_text

    async def generate_structured(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        system_instruction: str | None = None,
        max_retries: int = 3,
    ) -> TModel:
        del max_retries
        self.calls.append(
            {
                "kind": "structured",
                "prompt": prompt,
                "system_instruction": system_instruction,
                "schema_model": schema_model,
            }
        )
        candidate = self._responses.get(schema_model)
        if candidate is None:
            for key_model, val in self._responses.items():
                if issubclass(schema_model, key_model):
                    candidate = val
                    break
        if candidate is None:
            raise StructuredOutputError(
                f"FakeLLMProvider has no configured response for {schema_model.__name__}"
            )
        if callable(candidate):
            candidate = candidate(prompt)
        if isinstance(candidate, schema_model):
            return candidate
        if isinstance(candidate, str):
            return schema_model.model_validate_json(candidate)
        return schema_model.model_validate(candidate)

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
        self.calls.append(
            {
                "kind": "figure",
                "mime_type": mime_type,
                "prompt": prompt,
                "byte_length": len(image_bytes),
            }
        )
        if callable(self._text_responses):
            return self._text_responses(prompt)
        if isinstance(self._text_responses, list) and self._text_responses:
            idx = min(self._text_index, len(self._text_responses) - 1)
            self._text_index += 1
            return self._text_responses[idx]
        if self._default_text and self._default_text != "OK":
            return self._default_text
        fmt = mime_type.split("/", 1)[-1].upper()
        return (
            f"This {fmt} figure ({len(image_bytes)} bytes) depicts the primary quantitative trajectory across the sample window. "
            "Key inflection points highlight structural shifts aligned with the analytical prompt."
        )


__all__ = [
    "FakeLLMProvider",
    "LLMProvider",
    "ProviderConfigError",
    "ProviderError",
    "StructuredOutputError",
]
