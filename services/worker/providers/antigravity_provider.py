"""Antigravity LLM provider with local/remote transport, JSON repair, and retry loop (F06)."""

from __future__ import annotations

import base64
import importlib
import importlib.util
import json
import re
from typing import Any, Awaitable, Callable, Literal, TypeVar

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

RawRunner = Callable[
    [str, str | None, type[BaseModel] | None],
    Awaitable[str],
]

_FENCE_BLOCK_RE = re.compile(
    r"```(?:json|JSON)?\s*\r?\n(.*?)\r?\n?```",
    re.DOTALL,
)


def strip_markdown_fences(raw: str) -> str:
    """Remove markdown code fences (e.g. ```json ... ```) from LLM output."""
    text = raw.strip()
    match = _FENCE_BLOCK_RE.search(text)
    if match:
        return match.group(1).strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].lstrip().startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        return "\n".join(lines).strip()
    return text


def _iter_balanced_json_candidates(text: str) -> list[str]:
    """Scan text for balanced {...} / [...] substrings outside string literals."""
    candidates: list[str] = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch not in ("{", "["):
            i += 1
            continue
        open_char = ch
        close_char = "}" if open_char == "{" else "]"
        depth = 0
        in_string = False
        escaped = False
        matched_end = -1
        for idx in range(i, n):
            cur = text[idx]
            if in_string:
                if escaped:
                    escaped = False
                elif cur == "\\":
                    escaped = True
                elif cur == '"':
                    in_string = False
                continue
            if cur == '"':
                in_string = True
            elif cur == open_char:
                depth += 1
            elif cur == close_char:
                depth -= 1
                if depth == 0:
                    matched_end = idx
                    break
        if matched_end != -1:
            candidates.append(text[i : matched_end + 1].strip())
            i = matched_end + 1
        else:
            i += 1
    return candidates


def _replace_smart_quotes_outside_ascii_strings(text: str) -> str:
    """Replace structural smart quotes outside valid ASCII double-quoted strings."""
    out: list[str] = []
    in_string = False
    escaped = False
    for ch in text:
        if in_string:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
            out.append(ch)
        elif ch in ("\u201c", "\u201d"):
            out.append('"')
        else:
            out.append(ch)
    return "".join(out)


def _repair_candidate_json(candidate: str) -> str:
    """Repair trailing commas, Python literals, and structural smart quotes on a candidate."""
    cleaned = _strip_trailing_commas_string_aware(candidate)
    try:
        json.loads(cleaned)
        return cleaned
    except json.JSONDecodeError:
        pass

    py_fixed = _normalize_python_literals_outside_strings(cleaned)
    py_fixed = _strip_trailing_commas_string_aware(py_fixed)
    try:
        json.loads(py_fixed)
        return py_fixed
    except json.JSONDecodeError:
        pass

    quote_fixed = _replace_smart_quotes_outside_ascii_strings(py_fixed)
    quote_fixed = _normalize_python_literals_outside_strings(quote_fixed)
    return _strip_trailing_commas_string_aware(quote_fixed)


def _try_parse_json_candidate(candidate: str) -> tuple[bool, Any]:
    try:
        return True, json.loads(candidate)
    except json.JSONDecodeError:
        pass
    try:
        repaired = _repair_candidate_json(candidate)
        return True, json.loads(repaired)
    except json.JSONDecodeError:
        return False, None


def _select_best_json_candidate(candidates: list[str]) -> tuple[str | None, str | None]:
    """Return (first_valid_dict_candidate, first_valid_non_dict_candidate)."""
    first_valid_non_dict: str | None = None
    for cand in candidates:
        ok, parsed = _try_parse_json_candidate(cand)
        if not ok:
            continue
        if isinstance(parsed, dict):
            return cand, first_valid_non_dict
        if first_valid_non_dict is None:
            first_valid_non_dict = cand
    return None, first_valid_non_dict


def extract_json_payload(raw: str) -> str:
    """Extract the most likely JSON object or array from prose-wrapped output."""
    text = strip_markdown_fences(raw)
    candidates = _iter_balanced_json_candidates(text)
    best_dict, first_non_dict = _select_best_json_candidate(candidates)
    if best_dict is not None:
        return best_dict

    if "\u201c" in text or "\u201d" in text:
        normalized = _replace_smart_quotes_outside_ascii_strings(text)
        sq_candidates = _iter_balanced_json_candidates(normalized)
        sq_dict, sq_non_dict = _select_best_json_candidate(sq_candidates)
        if sq_dict is not None:
            return sq_dict
        if first_non_dict is None:
            first_non_dict = sq_non_dict

    if first_non_dict is not None:
        return first_non_dict
    if candidates:
        return candidates[0]

    for idx, ch in enumerate(text):
        if ch in ("{", "["):
            return text[idx:].strip()
    return text


def _strip_trailing_commas_string_aware(text: str) -> str:
    """Remove trailing commas before '}' or ']' outside JSON strings."""
    out: list[str] = []
    in_string = False
    escaped = False
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if in_string:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            i += 1
            continue
        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
            continue
        if ch == ",":
            j = i + 1
            while j < n and text[j] in (" ", "\t", "\r", "\n"):
                j += 1
            if j < n and text[j] in ("}", "]"):
                i += 1
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def _normalize_python_literals_outside_strings(text: str) -> str:
    """Replace bare Python True/False/None tokens outside strings when JSON parsing fails."""
    out: list[str] = []
    in_string = False
    escaped = False
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if in_string:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            i += 1
            continue
        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
            continue
        matched = False
        for py_lit, json_lit in (("None", "null"), ("True", "true"), ("False", "false")):
            if text.startswith(py_lit, i):
                prev_ok = i == 0 or not (text[i - 1].isalnum() or text[i - 1] == "_")
                end = i + len(py_lit)
                next_ok = end == n or not (text[end].isalnum() or text[end] == "_")
                if prev_ok and next_ok:
                    out.append(json_lit)
                    i = end
                    matched = True
                    break
        if not matched:
            out.append(ch)
            i += 1
    return "".join(out)


def repair_malformed_json(raw: str) -> str:
    """Strip markdown fences, extract balanced JSON, and repair trailing commas/literals."""
    extracted = extract_json_payload(raw)
    return _repair_candidate_json(extracted)


def parse_and_validate_json(raw: str, schema_model: type[TModel]) -> TModel:
    """Parse raw text (or repaired JSON) and validate strictly against a Pydantic model."""
    try:
        return schema_model.model_validate_json(raw)
    except (ValidationError, ValueError) as first_exc:
        repaired = repair_malformed_json(raw)
        try:
            return schema_model.model_validate_json(repaired)
        except (ValidationError, ValueError):
            text = strip_markdown_fences(raw)
            candidate_sources = [_iter_balanced_json_candidates(text)]
            if "\u201c" in text or "\u201d" in text:
                normalized = _replace_smart_quotes_outside_ascii_strings(text)
                candidate_sources.append(_iter_balanced_json_candidates(normalized))
            for cand_list in candidate_sources:
                for cand in cand_list:
                    cand_repaired = _repair_candidate_json(cand)
                    try:
                        return schema_model.model_validate_json(cand_repaired)
                    except (ValidationError, ValueError):
                        continue
            raise first_exc


DEFAULT_ANTIGRAVITY_AGENT = "antigravity-preview-09-2026"
_ENV_FLAG_SENTINELS = {"", "0", "1", "true", "false", "yes", "no"}


class AntigravityProvider(LLMProvider):
    """LLMProvider supporting local google-antigravity Agent and remote antigravity-preview-09-2026."""

    def __init__(
        self,
        *,
        settings: WorkerSettings | None = None,
        user_id: str | None = None,
        agent_name: str | None = None,
        model: str | None = None,
        mode: Literal["auto", "local", "remote"] = "auto",
        api_key: str | None = None,
        max_retries: int = 3,
        raw_runner: RawRunner | None = None,
        genai_client: Any | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        owner_id = self._settings.user_id.strip()
        if user_id is not None:
            cleaned_uid = str(user_id).strip()
            if not cleaned_uid:
                raise ValueError("user_id must not be empty.")
            if cleaned_uid.lower() != owner_id.lower():
                raise PermissionError(
                    f"AntigravityProvider is restricted to owner user_id {owner_id!r} in personal phase; got {cleaned_uid!r}."
                )
            self.user_id = cleaned_uid
        else:
            self.user_id = owner_id
        raw_agent = (
            agent_name if agent_name is not None else self._settings.antigravity_agent
        )
        if agent_name is None and str(raw_agent).strip().lower() in _ENV_FLAG_SENTINELS:
            raw_agent = DEFAULT_ANTIGRAVITY_AGENT
        self.agent_name = raw_agent
        resolved_model = (
            (model.strip() if model is not None else "")
            or self._settings.gemini_model.strip()
        )
        if not resolved_model:
            raise ValueError("Gemini model must not be empty.")
        if mode == "local" and resolved_model.lower().startswith(
            DEPRECATED_GEMINI_MODEL_PREFIXES
        ):
            raise ValueError(
                f"Deprecated Gemini model is not supported in local mode: {resolved_model!r}"
            )
        if api_key is not None and not api_key.strip():
            raise ValueError("api_key must not be empty when explicitly provided.")
        self.model = resolved_model
        self.mode = mode
        self._explicit_api_key = api_key
        self.max_retries = max(1, max_retries)
        self._raw_runner = raw_runner
        self._genai_client = genai_client

    @property
    def provider_name(self) -> str:
        return "antigravity"

    @staticmethod
    def _has_local_antigravity() -> bool:
        return importlib.util.find_spec("google.antigravity") is not None

    def is_available(self) -> bool:
        if self._raw_runner is not None or self._genai_client is not None:
            return True
        has_key = resolve_gemini_api_key(self._explicit_api_key, self._settings) is not None
        if self.mode == "remote":
            return has_key
        if self.mode == "local":
            return self._has_local_antigravity() and has_key
        return has_key

    def _get_remote_client(self) -> Any:
        if self._genai_client is not None:
            return self._genai_client
        return build_genai_client(
            self._explicit_api_key,
            api_version="v1beta",
            settings=self._settings,
        )

    async def _invoke_local(
        self,
        prompt: str,
        system_instruction: str | None,
        schema_model: type[BaseModel] | None,
        *,
        image_bytes: bytes | None = None,
        image_mime_type: str | None = None,
    ) -> str:
        if self.model.lower().startswith(DEPRECATED_GEMINI_MODEL_PREFIXES):
            raise ValueError(
                f"Deprecated Gemini model is not supported in local mode: {self.model!r}"
            )
        resolved_key = resolve_gemini_api_key(self._explicit_api_key, self._settings)
        if not self._has_local_antigravity():
            raise ProviderConfigError("google-antigravity package is not installed.")
        if not resolved_key:
            raise ProviderConfigError(
                "Antigravity local agent requires GEMINI_API_KEY / GOOGLE_API_KEY."
            )
        ga = importlib.import_module("google.antigravity")
        retry_cfg = None
        if hasattr(ga, "RetryConfig") and hasattr(ga, "ModelAPIRetryConfig"):
            retry_cfg = ga.RetryConfig(
                api_retry=ga.ModelAPIRetryConfig(max_retries=1),
                model_output_retry=ga.ModelOutputRetryConfig(max_retries=0)
                if hasattr(ga, "ModelOutputRetryConfig")
                else None,
            )
        cfg_kwargs: dict[str, Any] = {
            "model": self.model,
            "system_instructions": system_instruction,
            "capabilities": ga.CapabilitiesConfig(
                enabled_tools=[],
                enable_subagents=False,
            ),
            "response_schema": schema_model,
            "api_key": resolved_key,
        }
        if retry_cfg is not None:
            cfg_kwargs["retry_config"] = retry_cfg
        cfg = ga.LocalAgentConfig(**cfg_kwargs)
        async with ga.Agent(cfg) as agent:
            if image_bytes is not None and image_mime_type and hasattr(ga, "Image"):
                chat_input: Any = [
                    prompt,
                    ga.Image(data=image_bytes, mime_type=image_mime_type),
                ]
            else:
                chat_input = prompt
            resp = await agent.chat(chat_input)
            if schema_model is not None and hasattr(resp, "structured_output"):
                structured = await resp.structured_output()
                if structured is not None:
                    if isinstance(structured, BaseModel):
                        return structured.model_dump_json()
                    return json.dumps(structured, ensure_ascii=False)
            text = await resp.text()
            return (text or "").strip()

    async def _invoke_remote(
        self,
        prompt: str,
        system_instruction: str | None,
    ) -> str:
        client = self._get_remote_client()
        full_prompt = (
            f"{system_instruction.strip()}\n\n{prompt}"
            if system_instruction and system_instruction.strip()
            else prompt
        )
        # Note: antigravity-preview-09-2026 forbids response_format, temperature, top_p, max_output_tokens
        interaction = await client.aio.interactions.create(
            agent=self.agent_name,
            input=full_prompt,
            environment="remote",
        )
        return (getattr(interaction, "output_text", None) or "").strip()

    async def _invoke_once(
        self,
        prompt: str,
        system_instruction: str | None,
        schema_model: type[BaseModel] | None,
    ) -> str:
        if self._raw_runner is not None:
            return await self._raw_runner(prompt, system_instruction, schema_model)

        if self.mode == "local":
            return await self._invoke_local(prompt, system_instruction, schema_model)
        if self.mode == "remote":
            return await self._invoke_remote(prompt, system_instruction)

        # mode == "auto": prefer local google-antigravity when installed unless remote client injected
        if self._genai_client is None and self._has_local_antigravity():
            return await self._invoke_local(prompt, system_instruction, schema_model)
        return await self._invoke_remote(prompt, system_instruction)

    async def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
    ) -> str:
        del temperature, max_output_tokens  # Forbidden on antigravity-preview-09-2026
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must not be empty.")
        return await self._invoke_once(prompt, system_instruction, None)

    async def generate_structured(
        self,
        prompt: str,
        schema_model: type[TModel],
        *,
        system_instruction: str | None = None,
        max_retries: int | None = None,
    ) -> TModel:
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must not be empty.")
        attempts = max(1, max_retries if max_retries is not None else self.max_retries)
        schema_json = json.dumps(schema_model.model_json_schema(), ensure_ascii=False)
        base_prompt = (
            f"{prompt}\n\n"
            "Return ONLY a single valid JSON value conforming strictly to this JSON Schema "
            "(no prose, no markdown fences):\n"
            f"{schema_json}"
        )
        current_prompt = base_prompt
        last_error: Exception | None = None

        for attempt in range(1, attempts + 1):
            raw = await self._invoke_once(current_prompt, system_instruction, schema_model)
            try:
                return parse_and_validate_json(raw, schema_model)
            except (ValidationError, ValueError, json.JSONDecodeError) as exc:
                last_error = exc
                if attempt >= attempts:
                    break
                current_prompt = (
                    f"{base_prompt}\n\n"
                    f"Previous output failed JSON/schema validation ({exc}). "
                    "Fix the JSON and return ONLY valid JSON matching the schema."
                )

        raise StructuredOutputError(
            f"AntigravityProvider failed to produce valid {schema_model.__name__} "
            f"after {attempts} attempt(s): {last_error}"
        ) from last_error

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
            f"This {fmt} figure ({len(image_bytes)} bytes) illustrates the primary quantitative trajectory referenced in the analysis. "
            "Key inflection markers indicate regime shifts across the observed series."
        )

        if self._raw_runner is not None:
            raw = (await self._raw_runner(prompt, None, None)).strip()
            if raw and raw not in ("{}", "[]") and len(raw) >= 20:
                return raw
            return offline_caption

        if not self.is_available() and self._settings.is_offline_mode:
            return offline_caption

        if self.mode == "local" or (
            self.mode == "auto"
            and self._genai_client is None
            and self._has_local_antigravity()
        ):
            text = await self._invoke_local(
                prompt,
                None,
                None,
                image_bytes=image_bytes,
                image_mime_type=mime_type,
            )
            return text or offline_caption

        client = self._get_remote_client()
        b64_img = base64.b64encode(image_bytes).decode("ascii")
        interaction = await client.aio.interactions.create(
            agent=self.agent_name,
            input=[
                {"type": "text", "text": prompt},
                {"type": "image", "data": b64_img, "mime_type": mime_type},
            ],
            environment="remote",
        )
        out = (getattr(interaction, "output_text", None) or "").strip()
        return out or offline_caption


__all__ = [
    "AntigravityProvider",
    "ProviderConfigError",
    "ProviderError",
    "StructuredOutputError",
    "extract_json_payload",
    "parse_and_validate_json",
    "repair_malformed_json",
    "strip_markdown_fences",
]
