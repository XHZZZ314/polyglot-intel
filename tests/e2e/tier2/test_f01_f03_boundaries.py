"""Tier 2 boundary, edge, and negative tests for F01, F02, and F03."""

from __future__ import annotations

import copy
import re
from pathlib import Path
from typing import Any

import pytest

from harness import target_adapter
from harness.fixtures import ALT_USER_ID, DEFAULT_USER_ID
from harness.target_adapter import (
    get_config_adapter,
    get_contract_path,
    get_contract_paths,
    get_supabase_adapter,
    get_target_mode,
    resolve_subsystem,
    validate_study_bundle,
)

# ---------------------------------------------------------------------------
# F01 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_invalid_bundle_version(
    sample_study_bundle: dict[str, Any],
) -> None:
    bad_ver = copy.deepcopy(sample_study_bundle)
    bad_ver["bundleVersion"] = "2.0"
    assert validate_study_bundle(bad_ver) != []

    missing_ver = copy.deepcopy(sample_study_bundle)
    del missing_ver["bundleVersion"]
    assert validate_study_bundle(missing_ver) != []


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_invalid_lang_and_domain_enums(
    sample_study_bundle: dict[str, Any],
) -> None:
    bad_lang = copy.deepcopy(sample_study_bundle)
    bad_lang["lang"] = "fr"
    assert any("lang" in err for err in validate_study_bundle(bad_lang))

    bad_domain = copy.deepcopy(sample_study_bundle)
    bad_domain["domain"] = "sports"
    assert any("domain" in err for err in validate_study_bundle(bad_domain))


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_out_of_bounds_scaffold_tier(
    sample_study_bundle: dict[str, Any],
) -> None:
    for bad_tier in (-1, 4, True):
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["paragraphs"][0]["sentences"][0]["targets"][0]["scaffoldTier"] = bad_tier
        errors = validate_study_bundle(bundle)
        assert any("scaffoldTier" in err for err in errors), f"Accepted invalid tier={bad_tier!r}"


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_negative_or_inverted_audio_times(
    sample_study_bundle: dict[str, Any],
) -> None:
    neg = copy.deepcopy(sample_study_bundle)
    neg["audioTrack"]["durationSec"] = -0.1
    assert validate_study_bundle(neg) != []

    inv = copy.deepcopy(sample_study_bundle)
    inv["paragraphs"][0]["audioStartSec"] = 20.0
    inv["paragraphs"][0]["audioEndSec"] = 10.0
    assert validate_study_bundle(inv) != []


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_malformed_char_range_and_missing_required(
    sample_study_bundle: dict[str, Any],
) -> None:
    bad_range = copy.deepcopy(sample_study_bundle)
    bad_range["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [35, 27]
    assert validate_study_bundle(bad_range) != []

    short_range = copy.deepcopy(sample_study_bundle)
    short_range["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [5]
    assert validate_study_bundle(short_range) != []

    empty_title = copy.deepcopy(sample_study_bundle)
    empty_title["title"] = "   "
    assert validate_study_bundle(empty_title) != []

    missing_aid = copy.deepcopy(sample_study_bundle)
    del missing_aid["articleId"]
    assert validate_study_bundle(missing_aid) != []


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_accept_empty_targets_and_nullable_optional_fields(
    sample_study_bundle: dict[str, Any],
) -> None:
    bundle = copy.deepcopy(sample_study_bundle)
    bundle["paragraphs"][0]["sentences"][0]["targets"] = []
    bundle["paragraphs"][0]["sentences"][0]["jaDeMorphology"] = None
    bundle["paragraphs"][0]["inlineAssets"] = []
    bundle["triLingualRelayAttach"] = None
    assert validate_study_bundle(bundle) == []


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_empty_raw_text_with_nonempty_char_range(
    sample_study_bundle: dict[str, Any],
) -> None:
    bundle = copy.deepcopy(sample_study_bundle)
    sent = bundle["paragraphs"][0]["sentences"][0]
    sent["rawText"] = ""
    sent["xray"]["subjectRanges"] = []
    sent["xray"]["verbRanges"] = []
    sent["xray"]["objectRanges"] = []
    sent["xray"]["dimClauseRanges"] = []
    sent["targets"][0]["charRange"] = [0, 5]
    errors = validate_study_bundle(bundle)
    assert errors != []

    # Out-of-bounds xray ranges and syntaxArcs with empty rawText must also fail
    xray_oob = copy.deepcopy(sample_study_bundle)
    xray_sent = xray_oob["paragraphs"][0]["sentences"][0]
    xray_sent["rawText"] = ""
    xray_sent["targets"] = []
    xray_sent["xray"]["subjectRanges"] = [[0, 5]]
    assert validate_study_bundle(xray_oob) != []

    arc_oob = copy.deepcopy(sample_study_bundle)
    arc_sent = arc_oob["paragraphs"][0]["sentences"][0]
    arc_sent["rawText"] = ""
    arc_sent["targets"] = []
    arc_sent["xray"] = {
        "subjectRanges": [],
        "verbRanges": [],
        "objectRanges": [],
        "dimClauseRanges": [],
        "syntaxArcs": [{"fromRange": [0, 2], "toRange": [3, 5], "label": "arc"}],
    }
    assert validate_study_bundle(arc_oob) != []


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_missing_inline_gloss_on_target(
    sample_study_bundle: dict[str, Any],
) -> None:
    bundle = copy.deepcopy(sample_study_bundle)
    del bundle["paragraphs"][0]["sentences"][0]["targets"][0]["inlineGloss"]
    errors = validate_study_bundle(bundle)
    assert any("inlineGloss" in err for err in errors)


@pytest.mark.tier2
@pytest.mark.feature("F01")
def test_f01_tier2_reject_non_finite_audio_durations(
    sample_study_bundle: dict[str, Any],
) -> None:
    for bad_float in (float("nan"), float("inf"), float("-inf")):
        b_track = copy.deepcopy(sample_study_bundle)
        b_track["audioTrack"]["durationSec"] = bad_float
        assert validate_study_bundle(b_track) != []

        b_para = copy.deepcopy(sample_study_bundle)
        b_para["paragraphs"][0]["audioStartSec"] = bad_float
        assert validate_study_bundle(b_para) != []

        b_sent = copy.deepcopy(sample_study_bundle)
        b_sent["paragraphs"][0]["sentences"][0]["audioEndSec"] = bad_float
        assert validate_study_bundle(b_sent) != []


# ---------------------------------------------------------------------------
# F02 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F02")
def test_f02_tier2_reject_invalid_funnel_stage_and_read_status(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    with pytest.raises(Exception):
        supabase_adapter.upsert_article(
            {
                "user_id": default_user_id,
                "funnel_stage": "INVALID_STAGE",
                "ingest_origin": "auto_feed",
                "lang": "en",
                "domain": "finance",
                "title": "Bad Stage",
            }
        )
    with pytest.raises(Exception):
        supabase_adapter.upsert_article(
            {
                "user_id": default_user_id,
                "funnel_stage": "L1_PULSE",
                "ingest_origin": "auto_feed",
                "lang": "en",
                "domain": "finance",
                "title": "Bad Read Status",
                "read_status": "archived_forever",
            }
        )


@pytest.mark.tier2
@pytest.mark.feature("F02")
def test_f02_tier2_reject_out_of_bounds_tier_and_depth_checks(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    with pytest.raises(Exception):
        supabase_adapter.upsert_lexical_entry(
            {
                "user_id": default_user_id,
                "lang": "en",
                "lemma": "bad_tier",
                "zh_core_gloss": "无效档位",
                "scaffold_tier": 4,
            }
        )
    with pytest.raises(Exception):
        supabase_adapter.upsert_concept(
            {
                "user_id": default_user_id,
                "canonical_key": "bad_depth",
                "domain": "finance",
                "depth_level": 4,
            }
        )


@pytest.mark.tier2
@pytest.mark.feature("F02")
def test_f02_tier2_unique_collision_same_user_allowed_diff_user(
    supabase_adapter: Any, default_user_id: str, alt_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    supabase_adapter.ensure_default_profile(alt_user_id)

    entry = {
        "user_id": default_user_id,
        "lang": "en",
        "lemma": "entrench",
        "zh_core_gloss": "使稳固",
    }
    supabase_adapter.insert_lexical_entry_strict(entry)
    with pytest.raises(Exception):
        supabase_adapter.insert_lexical_entry_strict(entry)

    # Same (lang, lemma) under alt_user_id must succeed
    alt_saved = supabase_adapter.insert_lexical_entry_strict({**entry, "user_id": alt_user_id})
    assert alt_saved["user_id"] == alt_user_id


@pytest.mark.tier2
@pytest.mark.feature("F02")
def test_f02_tier2_metabolize_skips_l0_raw_and_null_expiry(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    l0 = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L0_RAW",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Raw Item",
            "expires_at": "2020-01-01T00:00:00Z",
        }
    )
    null_exp = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "No Expiry",
            "expires_at": None,
        }
    )
    archived = supabase_adapter.metabolize_expired_articles(default_user_id, now_iso="2026-11-26T12:00:00Z")
    assert archived == []
    assert supabase_adapter.get_article(l0["id"], default_user_id)["funnel_stage"] == "L0_RAW"
    assert supabase_adapter.get_article(null_exp["id"], default_user_id)["funnel_stage"] == "L2_BUNDLE"


@pytest.mark.tier2
@pytest.mark.feature("F02")
def test_f02_tier2_cascade_and_set_null_fk_semantics(
    supabase_adapter: Any, default_user_id: str, alt_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    supabase_adapter.ensure_default_profile(alt_user_id)

    sub = supabase_adapter.upsert_subscription(
        {
            "user_id": alt_user_id,
            "name": "BIS Feed",
            "lang": "en",
            "domain": "finance",
            "source_type": "rss_full",
            "feed_url": "https://www.bis.org/doclist/rss_all_categories.rss",
        }
    )
    art = supabase_adapter.upsert_article(
        {
            "user_id": alt_user_id,
            "source_id": sub["id"],
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Sub Article",
        }
    )
    assert supabase_adapter.delete_subscription(sub["id"], alt_user_id) is True
    after_sub_del = supabase_adapter.get_article(art["id"], alt_user_id)
    assert after_sub_del is not None
    assert after_sub_del["source_id"] is None

    # Deleting user_profile must cascade-delete articles
    assert supabase_adapter.delete_profile(alt_user_id) is True
    assert supabase_adapter.get_article(art["id"], alt_user_id) is None


# ---------------------------------------------------------------------------
# F03 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F03")
def test_f03_tier2_env_example_rejects_embedded_real_secrets() -> None:
    env_text = get_contract_path("env_example").read_text(encoding="utf-8")
    assert not re.search(r"AIza[0-9A-Za-z\-_]{20,}", env_text), "Real Gemini API key leaked"
    assert not re.search(r"eyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}", env_text), "JWT token leaked"


@pytest.mark.tier2
@pytest.mark.feature("F03")
def test_f03_tier2_invalid_worker_port_and_malformed_user_uuid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for bad_port in ("0", "70000", "not-an-int"):
        monkeypatch.setenv("WORKER_PORT", bad_port)
        with pytest.raises(ValueError):
            get_config_adapter()

    monkeypatch.setenv("WORKER_PORT", "8787")
    monkeypatch.delenv("DEFAULT_USER_ID", raising=False)
    monkeypatch.setenv("USER_ID", "not-a-valid-uuid")
    with pytest.raises(ValueError):
        get_config_adapter()


@pytest.mark.tier2
@pytest.mark.feature("F03")
def test_f03_tier2_invalid_target_mode_fails_loudly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("POLYGLOT_E2E_TARGET", "bogus_mode")
    with pytest.raises((ValueError, RuntimeError)):
        get_target_mode()


@pytest.mark.tier2
@pytest.mark.feature("F03")
def test_f03_tier2_real_mode_fails_loudly_when_targets_missing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    empty_repo = tmp_path / "empty_repo"
    empty_repo.mkdir()
    monkeypatch.setenv("POLYGLOT_E2E_TARGET", "real")
    monkeypatch.setattr(target_adapter, "repo_root", lambda: empty_repo)
    with pytest.raises(RuntimeError):
        resolve_subsystem("contracts")

    with pytest.raises(KeyError):
        get_contract_path("nonexistent_contract_key")

    # Single-key lookup must succeed when only its subsystem exists in real mode
    sql_only_repo = tmp_path / "sql_only_repo"
    sql_file = sql_only_repo / "supabase" / "migrations" / "0001_initial_schema.sql"
    sql_file.parent.mkdir(parents=True)
    sql_file.write_text("-- minimal", encoding="utf-8")
    monkeypatch.setattr(target_adapter, "repo_root", lambda: sql_only_repo)
    assert get_contract_path("initial_schema_sql") == sql_file
    with pytest.raises(RuntimeError):
        get_contract_paths()


@pytest.mark.tier2
@pytest.mark.feature("F03")
def test_f03_tier2_byok_defaults_empty_and_commute_bounds() -> None:
    cfg = get_config_adapter()
    defaults = cfg.user_profile_defaults
    assert defaults["byok_settings"] == {}
    prefs = defaults["commute_prefs"]
    assert prefs["auto_archive_hours"] == 72
    assert prefs["magazine_rolling_days"] == 3
    assert prefs["daily_l2_quota"] > 0
    assert prefs["daily_pulse_quota"] > 0
    assert prefs["one_way_minutes"] > 0
