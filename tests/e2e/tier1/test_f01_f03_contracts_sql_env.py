"""Tier 1 isolated happy-path tests for F01 (StudyBundle), F02 (Supabase SQL), and F03 (Config/Env)."""

from __future__ import annotations

import copy
import re
import uuid
from typing import Any

import pytest

from harness.fixtures import (
    CANONICAL_USER_PROFILE_DEFAULTS,
    DEFAULT_USER_ID,
    FORBIDDEN_CUDA_PACKAGES,
    REQUIRED_ENV_KEY_ALIASES,
    REQUIRED_INDEXES,
    REQUIRED_TABLES,
    VALID_DOMAINS,
    VALID_LANGS,
    get_canonical_study_bundle_v1_1,
)
from harness.target_adapter import (
    get_config_adapter,
    get_contract_path,
    get_pyproject_path,
    inspect_sql_ddl,
    load_study_bundle_schema,
    parse_env_file,
    validate_study_bundle,
)

# ---------------------------------------------------------------------------
# F01: StudyBundle v1.0 Schema & Types (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_canonical_spec_section5_bundle_valid(
    sample_study_bundle: dict[str, Any],
) -> None:
    errors = validate_study_bundle(sample_study_bundle)
    assert errors == [], f"Canonical SPEC section 5 StudyBundle failed validation: {errors}"


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_schema_required_top_level_fields() -> None:
    schema = load_study_bundle_schema()
    required = set(schema.get("required", []))
    expected = {
        "bundleVersion",
        "articleId",
        "lang",
        "renderMode",
        "domain",
        "title",
        "sourceMeta",
        "executivePulse",
        "paragraphs",
    }
    assert expected.issubset(required)
    props = schema.get("properties", {})
    assert "audioTrack" in props
    assert props["bundleVersion"].get("const") == "1.0" or "1.0" in props["bundleVersion"].get("enum", [])

    types_ts = get_contract_path("contracts_types_ts").read_text(encoding="utf-8")
    assert "StudyBundle" in types_ts
    assert "bundleVersion" in types_ts


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_trilingual_relay_ja_de_structures(
    sample_study_bundle: dict[str, Any],
) -> None:
    relay = sample_study_bundle["triLingualRelayAttach"]
    assert relay is not None
    ja = relay["jaAtomic"]
    assert len(ja["bunsetsuTokens"]) >= 3
    assert len(ja["verbLego"]) >= 1
    assert len(ja["activatedKana"]) >= 5
    de = relay["deAtomic"]
    assert len(de["compoundSplits"]) >= 2
    assert de["satzklammerArc"]["auxRange"][1] > de["satzklammerArc"]["auxRange"][0]
    assert len(de["activatedPhonemes"]) >= 3
    assert validate_study_bundle(sample_study_bundle) == []


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_xray_and_targets_structure(
    sample_study_bundle: dict[str, Any],
) -> None:
    sent = sample_study_bundle["paragraphs"][0]["sentences"][0]
    xray = sent["xray"]
    for key in ("subjectRanges", "verbRanges", "objectRanges", "dimClauseRanges", "syntaxArcs"):
        assert isinstance(xray[key], list)
    target = sent["targets"][0]
    start, end = target["charRange"]
    assert sent["rawText"][start:end] == target["lemma"]
    assert 0 <= target["scaffoldTier"] <= 3
    assert len(target["mcqChoices"]) == 2
    assert target["etymologyOrTransfer"]
    assert validate_study_bundle(sample_study_bundle) == []


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_inline_assets_figure_and_formula(
    sample_study_bundle: dict[str, Any],
) -> None:
    bundle = copy.deepcopy(sample_study_bundle)
    bundle["paragraphs"][0]["inlineAssets"].append(
        {
            "assetId": "eq_1",
            "kind": "formula",
            "label": "Discounted Cash Flow Sensitivity",
            "r2ImageKey": None,
            "svgFormula": "<svg xmlns='http://www.w3.org/2000/svg'><text>P=CF/(r-g)</text></svg>",
            "audioIntuitionZh": "贴现率上升直接压缩高久期科技股现值。",
        }
    )
    assert validate_study_bundle(bundle) == []


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_all_supported_languages_and_domains(
    sample_study_bundle: dict[str, Any],
) -> None:
    for lang in VALID_LANGS:
        for domain in VALID_DOMAINS:
            bundle = copy.deepcopy(sample_study_bundle)
            bundle["lang"] = lang
            bundle["domain"] = domain
            assert validate_study_bundle(bundle) == [], f"Failed for ({lang}, {domain})"


@pytest.mark.tier1
@pytest.mark.feature("F01")
def test_f01_tier1_v31_study_bundle_v1_1_parity() -> None:
    schema = load_study_bundle_schema()
    version_prop = schema.get("properties", {}).get("bundleVersion", {})
    allowed_versions = set(version_prop.get("enum", []))
    assert {"1.0", "1.1"}.issubset(allowed_versions)

    bundle_v1_1 = get_canonical_study_bundle_v1_1()
    assert bundle_v1_1["bundleVersion"] == "1.1"
    errors = validate_study_bundle(bundle_v1_1)
    assert errors == [], f"StudyBundle v1.1 failed validation: {errors}"

    assert bundle_v1_1["titleZh"]
    assert bundle_v1_1["fullTranslationZh"]
    assert bundle_v1_1["articleOverview"]["summaryZh"]
    assert len(bundle_v1_1["articleOverview"]["glossary"]) >= 1
    assert "entrench" in bundle_v1_1["articleLexicon"]
    para = bundle_v1_1["paragraphs"][0]
    assert para["zhTranslation"]
    sent = para["sentences"][0]
    assert len(sent["contextualNotes"]) >= 1
    assert sent["contextualNotes"][0]["contextMeaningZh"]
    tgt = sent["targets"][0]
    assert tgt["baseMeaningZh"] and tgt["contextMeaningZh"] and tgt["nuanceBridgeZh"]


# ---------------------------------------------------------------------------
# F02: Supabase 8-Table Schema & metabolize_expired_articles (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F02")
def test_f02_tier1_eight_tables_exist_with_primary_keys() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    assert set(REQUIRED_TABLES).issubset(ddl["tables"].keys())
    for table in REQUIRED_TABLES:
        assert "PRIMARY KEY" in ddl["tables"][table].upper(), f"{table} missing PRIMARY KEY"


@pytest.mark.tier1
@pytest.mark.feature("F02")
def test_f02_tier1_user_id_default_and_cascade_fks() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    assert DEFAULT_USER_ID in ddl["tables"]["user_profiles"]
    for table in REQUIRED_TABLES:
        if table == "user_profiles":
            continue
        block = ddl["tables"][table].upper()
        assert "USER_ID UUID NOT NULL REFERENCES USER_PROFILES(USER_ID) ON DELETE CASCADE" in re.sub(
            r"\s+", " ", block
        ), f"{table} missing user_id FK ON DELETE CASCADE"


@pytest.mark.tier1
@pytest.mark.feature("F02")
def test_f02_tier1_expected_indexes_defined() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    for idx_name in REQUIRED_INDEXES:
        assert idx_name in ddl["indexes"], f"Missing index: {idx_name}"
    assert "SCAFFOLD_TIER < 3" in ddl["indexes"]["idx_lexical_due"].upper()


@pytest.mark.tier1
@pytest.mark.feature("F02")
def test_f02_tier1_metabolize_expired_articles_function_defined() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    assert ddl["has_metabolize_fn"] is True
    normalized = re.sub(r"\s+", " ", ddl["active_sql"].upper())
    assert "COLD_ARCHIVE" in normalized
    assert "IS_PINNED = FALSE" in normalized
    assert "READ_STATUS = 'UNREAD'" in normalized


@pytest.mark.tier1
@pytest.mark.feature("F02")
def test_f02_tier1_phase4_rls_comment_block_only() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    assert ddl["has_rls_in_comments"] is True
    assert ddl["has_active_rls"] is False


@pytest.mark.tier1
@pytest.mark.feature("F02")
def test_f02_tier1_unique_and_check_constraints_present() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    lex = re.sub(r"\s+", " ", ddl["tables"]["lexical_ledger"].upper())
    con = re.sub(r"\s+", " ", ddl["tables"]["concept_ledger"].upper())
    dos = re.sub(r"\s+", " ", ddl["tables"]["dossiers"].upper())
    art = re.sub(r"\s+", " ", ddl["tables"]["study_articles"].upper())
    assert "UNIQUE (USER_ID, LANG, LEMMA)" in lex
    assert "SCAFFOLD_TIER BETWEEN 0 AND 3" in lex
    assert "UNIQUE (USER_ID, CANONICAL_KEY)" in con
    assert "DEPTH_LEVEL BETWEEN 1 AND 3" in con
    assert "UNIQUE (USER_ID, SLUG)" in dos
    assert "'COLD_ARCHIVE'" in art
    assert "'FLUENCY_LOOP'" in art


# ---------------------------------------------------------------------------
# F03: .env.example & config.py Externalized Profile (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F03")
def test_f03_tier1_env_example_has_required_keys_no_secrets() -> None:
    env_path = get_contract_path("env_example")
    parsed = parse_env_file(env_path)
    missing = [group[0] for group in REQUIRED_ENV_KEY_ALIASES if not any(k in parsed for k in group)]
    assert missing == [], f"Missing keys in .env.example: {missing}"
    uid_val = parsed.get("USER_ID") or parsed.get("DEFAULT_USER_ID")
    bucket_val = parsed.get("R2_BUCKET") or parsed.get("R2_BUCKET_NAME")
    assert uid_val == DEFAULT_USER_ID
    assert parsed["WORKER_HOST"] == "127.0.0.1"
    assert parsed["WORKER_PORT"] == "8787"
    assert bucket_val == "polyglot-intel-vault"


@pytest.mark.tier1
@pytest.mark.feature("F03")
def test_f03_tier1_config_defaults_and_cpu_only() -> None:
    cfg = get_config_adapter()
    uid_val = getattr(cfg, "user_id", None) or getattr(cfg, "default_user_id")
    bucket_val = getattr(cfg, "r2_bucket", None) or getattr(cfg, "r2_bucket_name")
    assert str(uid_val) == DEFAULT_USER_ID
    assert cfg.worker_host == "127.0.0.1"
    assert int(cfg.worker_port) == 8787
    assert bucket_val == "polyglot-intel-vault"
    assert cfg.cpu_only is True


@pytest.mark.tier1
@pytest.mark.feature("F03")
def test_f03_tier1_externalized_user_profile_defaults() -> None:
    cfg = get_config_adapter()
    defaults = cfg.user_profile_defaults
    assert defaults["lang_profile"] == CANONICAL_USER_PROFILE_DEFAULTS["lang_profile"]
    assert defaults["commute_prefs"] == CANONICAL_USER_PROFILE_DEFAULTS["commute_prefs"]
    assert defaults["byok_settings"] == {}


@pytest.mark.tier1
@pytest.mark.feature("F03")
def test_f03_tier1_pyproject_python313_and_no_cuda() -> None:
    pyproject_text = get_pyproject_path().read_text(encoding="utf-8")
    assert "3.13" in pyproject_text
    lower = pyproject_text.lower()
    for pkg in FORBIDDEN_CUDA_PACKAGES:
        assert pkg not in lower, f"Forbidden CUDA package {pkg!r} found in pyproject.toml"


@pytest.mark.tier1
@pytest.mark.feature("F03")
def test_f03_tier1_env_overrides_config_values(monkeypatch: pytest.MonkeyPatch) -> None:
    custom_uid = str(uuid.uuid4())
    monkeypatch.delenv("DEFAULT_USER_ID", raising=False)
    monkeypatch.delenv("R2_BUCKET_NAME", raising=False)
    monkeypatch.setenv("USER_ID", custom_uid)
    monkeypatch.setenv("WORKER_PORT", "9898")
    monkeypatch.setenv("R2_BUCKET", "custom-vault-test")
    cfg = get_config_adapter()
    uid_val = getattr(cfg, "user_id", None) or getattr(cfg, "default_user_id")
    bucket_val = getattr(cfg, "r2_bucket", None) or getattr(cfg, "r2_bucket_name")
    assert str(uid_val) == custom_uid
    assert int(cfg.worker_port) == 9898
    assert bucket_val == "custom-vault-test"
