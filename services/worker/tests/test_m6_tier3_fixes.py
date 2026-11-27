"""Behavior-based unit tests covering M6 Tier 3 fixes (model whitespace normalization and validation)."""

from __future__ import annotations

from pathlib import Path

import pytest

from config import WorkerSettings
from providers.antigravity_provider import AntigravityProvider
from providers.gemini_api_provider import GeminiAPIProvider


def test_llm_providers_normalize_whitespace_model_and_reject_empty_resolved_model(
    tmp_path: Path,
) -> None:
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
    )

    for blank_model in (None, "", "   \t\n "):
        gem = GeminiAPIProvider(settings=cfg, model=blank_model, api_key="test-key")
        ag = AntigravityProvider(settings=cfg, model=blank_model)
        assert gem.model == cfg.gemini_model
        assert ag.model == cfg.gemini_model

    trimmed_gem = GeminiAPIProvider(
        settings=cfg, model="  gemini-4-hydrogen  ", api_key="test-key"
    )
    trimmed_ag = AntigravityProvider(settings=cfg, model="  gemini-4-hydrogen  ")
    assert trimmed_gem.model == "gemini-4-hydrogen"
    assert trimmed_ag.model == "gemini-4-hydrogen"

    with pytest.raises(ValueError, match="Deprecated Gemini model"):
        GeminiAPIProvider(settings=cfg, model="  gemini-2.5-flash  ", api_key="test-key")

    for empty_cfg_model in ("", "   \n "):
        empty_cfg = WorkerSettings(
            _env_file=None,
            offline_mode="true",
            local_data_dir=str(tmp_path / "local"),
            gemini_model=empty_cfg_model,
        )
        with pytest.raises(ValueError, match="must not be empty"):
            GeminiAPIProvider(settings=empty_cfg, api_key="test-key")
        with pytest.raises(ValueError, match="must not be empty"):
            GeminiAPIProvider(settings=empty_cfg, model="   ", api_key="test-key")
        with pytest.raises(ValueError, match="must not be empty"):
            AntigravityProvider(settings=empty_cfg)
        with pytest.raises(ValueError, match="must not be empty"):
            AntigravityProvider(settings=empty_cfg, model="   ")
