"""Pytest configuration and shared opaque-box E2E fixtures."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Iterator

import pytest

from harness.fixtures import (
    ALT_USER_ID,
    DEFAULT_USER_ID,
    get_canonical_study_bundle,
    get_sample_trilingual_articles,
)
from harness.spec_double import SpecDoubleState
from harness.target_adapter import (
    TargetMode,
    get_api_client,
    get_config_adapter,
    get_llm_adapter,
    get_r2_adapter,
    get_supabase_adapter,
    get_target_mode,
    get_transcribe_adapter,
    get_tts_adapter,
)


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "tier1: Tier 1 isolated feature happy-path tests")
    config.addinivalue_line("markers", "tier2: Tier 2 boundary, edge, and negative tests")
    config.addinivalue_line("markers", "tier3: Tier 3 pairwise cross-feature combinatorial tests")
    config.addinivalue_line("markers", "tier4: Tier 4 real-world end-to-end scenario tests")
    config.addinivalue_line("markers", "feature(name): Feature ID tag (F01..F23)")


@pytest.fixture(scope="session")
def target_mode() -> TargetMode:
    return get_target_mode()


@pytest.fixture(scope="session")
def default_user_id() -> str:
    return DEFAULT_USER_ID


@pytest.fixture(scope="session")
def alt_user_id() -> str:
    return ALT_USER_ID


@pytest.fixture
def sample_study_bundle() -> dict[str, Any]:
    return get_canonical_study_bundle()


@pytest.fixture
def sample_articles_trilingual() -> list[dict[str, Any]]:
    return get_sample_trilingual_articles()


@pytest.fixture
def tmp_vault_dir(tmp_path: Path) -> Path:
    vault = tmp_path / "vault_export"
    vault.mkdir(parents=True, exist_ok=True)
    return vault


@pytest.fixture
def tmp_r2_dir(tmp_path: Path) -> Path:
    r2_dir = tmp_path / "r2_mock"
    r2_dir.mkdir(parents=True, exist_ok=True)
    return r2_dir


@pytest.fixture
def isolated_state(tmp_path: Path) -> Iterator[SpecDoubleState]:
    state = SpecDoubleState(base_dir=tmp_path / "isolated_state")
    try:
        yield state
    finally:
        state.cleanup()


@pytest.fixture
def api_client(isolated_state: SpecDoubleState, default_user_id: str) -> Any:
    return get_api_client(user_id=default_user_id, state=isolated_state)


@pytest.fixture
def config_adapter() -> Any:
    return get_config_adapter()


@pytest.fixture
def r2_adapter(tmp_r2_dir: Path) -> Any:
    return get_r2_adapter(base_dir=tmp_r2_dir)


@pytest.fixture
def supabase_adapter(tmp_path: Path) -> Iterator[Any]:
    adapter = get_supabase_adapter(db_path=tmp_path / "supabase_test.db")
    try:
        yield adapter
    finally:
        if hasattr(adapter, "close"):
            adapter.close()


@pytest.fixture
def llm_antigravity() -> Any:
    return get_llm_adapter("antigravity")


@pytest.fixture
def llm_gemini() -> Any:
    return get_llm_adapter("gemini", api_key="test-byok-key-default", offline_mock=True)


@pytest.fixture
def tts_adapter() -> Any:
    return get_tts_adapter()


@pytest.fixture
def transcribe_adapter() -> Any:
    return get_transcribe_adapter()
