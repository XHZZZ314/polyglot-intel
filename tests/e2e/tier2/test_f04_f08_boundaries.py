"""Tier 2 boundary, edge, and negative tests for F04, F05, F06, F07, and F08."""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import ALT_USER_ID, DEFAULT_USER_ID, DEPRECATED_GEMINI_MODELS
from harness.target_adapter import (
    get_llm_adapter,
    get_r2_adapter,
    get_transcribe_adapter,
    get_tts_adapter,
)

# ---------------------------------------------------------------------------
# F04 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F04")
def test_f04_tier2_reject_path_traversal_keys(
    r2_adapter: Any, default_user_id: str
) -> None:
    bad_keys = [
        f"users/{default_user_id}/../secret.txt",
        f"users/{default_user_id}/bundles\\evil.json",
        f"/users/{default_user_id}/bundles/abs.json",
        f"users/{default_user_id}/bundles/null\x00.json",
        "",
    ]
    for bad in bad_keys:
        with pytest.raises(ValueError):
            r2_adapter.upload_bytes(bad, b"payload")


@pytest.mark.tier2
@pytest.mark.feature("F04")
def test_f04_tier2_reject_unscoped_or_cross_user_access(
    tmp_r2_dir: Path, default_user_id: str, alt_user_id: str
) -> None:
    scoped_r2 = get_r2_adapter(base_dir=tmp_r2_dir, active_user_id=default_user_id)
    with pytest.raises(ValueError):
        scoped_r2.upload_bytes("global/shared.json", b"{}")
    with pytest.raises(PermissionError):
        scoped_r2.upload_bytes(f"users/{alt_user_id}/bundles/x/bundle.v1.json", b"{}")


@pytest.mark.tier2
@pytest.mark.feature("F04")
def test_f04_tier2_download_missing_key_raises_error(
    r2_adapter: Any, default_user_id: str
) -> None:
    missing = r2_adapter.build_audio_key(default_user_id, "does-not-exist")
    with pytest.raises((FileNotFoundError, KeyError)):
        r2_adapter.download_bytes(missing)


@pytest.mark.tier2
@pytest.mark.feature("F04")
def test_f04_tier2_delete_missing_key_is_idempotent(
    r2_adapter: Any, default_user_id: str
) -> None:
    missing = r2_adapter.build_memo_key(default_user_id, "absent-flag")
    assert r2_adapter.delete_key(missing) is False
    assert r2_adapter.exists(missing) is False


@pytest.mark.tier2
@pytest.mark.feature("F04")
def test_f04_tier2_overwrite_and_empty_vs_large_payload(
    r2_adapter: Any, default_user_id: str
) -> None:
    key = r2_adapter.build_asset_key(default_user_id, "art-ov", "fig_1")
    r2_adapter.upload_bytes(key, b"")
    assert r2_adapter.download_bytes(key) == b""

    large = b"WEBP" * 30000  # 120,000 bytes
    r2_adapter.upload_bytes(key, large)
    assert r2_adapter.download_bytes(key) == large


# ---------------------------------------------------------------------------
# F05 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F05")
def test_f05_tier2_reject_invalid_enum_or_missing_not_null(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    art = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L1_PULSE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Valid Parent",
        }
    )
    with pytest.raises(Exception):
        supabase_adapter.create_flag(
            {
                "user_id": default_user_id,
                "article_id": art["id"],
                "paragraph_id": "p1",
                "track_hint": "track_c_invalid",
            }
        )
    with pytest.raises(Exception):
        supabase_adapter.upsert_lexical_entry(
            {
                "user_id": default_user_id,
                "lang": "en",
                # Missing lemma NOT NULL
                "zh_core_gloss": "测试",
            }
        )


@pytest.mark.tier2
@pytest.mark.feature("F05")
def test_f05_tier2_reject_orphan_fk_flag_or_thesis_card(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    with pytest.raises(Exception):
        supabase_adapter.create_flag(
            {
                "user_id": default_user_id,
                "article_id": str(uuid.uuid4()),
                "paragraph_id": "p1",
            }
        )
    with pytest.raises(Exception):
        supabase_adapter.create_thesis_card(
            {
                "user_id": default_user_id,
                "dossier_id": str(uuid.uuid4()),
                "core_claim": "Orphan claim",
            }
        )


@pytest.mark.tier2
@pytest.mark.feature("F05")
def test_f05_tier2_metabolize_exact_time_boundary_and_already_archived(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    now_iso = "2026-11-26T12:00:00Z"
    just_past = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L1_PULSE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "ai",
            "title": "Expired by 1s",
            "r2_audio_key": f"users/{default_user_id}/bundles/p1/narration.opus",
            "expires_at": "2026-11-26T11:59:59Z",
        }
    )
    just_future = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L1_PULSE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "ai",
            "title": "Valid for 1s",
            "expires_at": "2026-11-26T12:00:01Z",
        }
    )
    first_run = supabase_adapter.metabolize_expired_articles(default_user_id, now_iso=now_iso)
    assert [x["archived_id"] for x in first_run] == [just_past["id"]]
    assert supabase_adapter.get_article(just_future["id"], default_user_id)["funnel_stage"] == "L1_PULSE"

    # Re-running must NOT re-return already archived article
    second_run = supabase_adapter.metabolize_expired_articles(default_user_id, now_iso=now_iso)
    assert second_run == []


@pytest.mark.tier2
@pytest.mark.feature("F05")
def test_f05_tier2_cross_user_mutation_blocked(
    supabase_adapter: Any, default_user_id: str, alt_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    supabase_adapter.ensure_default_profile(alt_user_id)
    alt_art = supabase_adapter.upsert_article(
        {
            "user_id": alt_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "manual_url",
            "lang": "ja",
            "domain": "finance",
            "title": "Alt Private Article",
        }
    )
    assert supabase_adapter.update_article(alt_art["id"], default_user_id, {"title": "Hijacked"}) is None
    assert supabase_adapter.delete_article(alt_art["id"], default_user_id) is False
    assert supabase_adapter.get_article(alt_art["id"], alt_user_id)["title"] == "Alt Private Article"


@pytest.mark.tier2
@pytest.mark.feature("F05")
def test_f05_tier2_empty_queries_and_idempotent_profile_init(
    supabase_adapter: Any, default_user_id: str
) -> None:
    assert supabase_adapter.list_articles(default_user_id) == []
    assert supabase_adapter.list_flags(default_user_id) == []
    assert supabase_adapter.list_dossiers(default_user_id) == []

    supabase_adapter.upsert_profile({"user_id": default_user_id, "display_name": "CustomName"})
    again = supabase_adapter.ensure_default_profile(default_user_id)
    assert again["display_name"] == "CustomName"


# ---------------------------------------------------------------------------
# F06 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F06")
def test_f06_tier2_antigravity_exhausted_retries_raises() -> None:
    ag = get_llm_adapter("antigravity", transport=lambda _p, _a: "not-json-at-all")
    schema = {"type": "object", "required": ["coreThesis"]}
    with pytest.raises(ValueError):
        ag.generate_structured("Extract", schema, max_retries=2)
    assert ag.last_attempts == 3


@pytest.mark.tier2
@pytest.mark.feature("F06")
def test_f06_tier2_rejects_deprecated_gemini_models() -> None:
    for bad_model in DEPRECATED_GEMINI_MODELS[:3]:
        with pytest.raises(ValueError):
            get_llm_adapter("gemini", api_key="k", model=bad_model, offline_mock=True)


@pytest.mark.tier2
@pytest.mark.feature("F06")
def test_f06_tier2_empty_prompt_rejected() -> None:
    ag = get_llm_adapter("antigravity")
    gem = get_llm_adapter("gemini", api_key="k", offline_mock=True)
    for provider in (ag, gem):
        for empty in ("", "   \n\t  "):
            with pytest.raises(ValueError):
                provider.generate_text(empty)


@pytest.mark.tier2
@pytest.mark.feature("F06")
def test_f06_tier2_nested_fences_and_trilingual_utf8_preserved() -> None:
    raw = (
        "Summary:\n"
        "```json\n"
        '{"coreThesis": "利上げ & Zinswende (€1.2兆)", "snippet": "German `hat ... angehoben` frame"}\n'
        "```\n"
    )
    ag = get_llm_adapter("antigravity", transport=lambda _p, _a: raw)
    parsed = ag.generate_structured(
        "Extract",
        {"type": "object", "required": ["coreThesis", "snippet"]},
    )
    assert parsed["coreThesis"] == "利上げ & Zinswende (€1.2兆)"
    assert "`hat ... angehoben`" in parsed["snippet"]


@pytest.mark.tier2
@pytest.mark.feature("F06")
def test_f06_tier2_missing_byok_key_in_live_mode_fails_explicitly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    with pytest.raises((ValueError, RuntimeError)):
        get_llm_adapter("gemini", api_key="", offline_mock=False)


@pytest.mark.tier2
@pytest.mark.feature("F06")
def test_f06_tier2_llm_base_abc_cannot_instantiate_directly() -> None:
    base_cls = get_llm_adapter("base")
    with pytest.raises(TypeError):
        base_cls()


# ---------------------------------------------------------------------------
# F07 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F07")
def test_f07_tier2_empty_text_or_empty_segments_rejected() -> None:
    tts = get_tts_adapter()
    with pytest.raises(ValueError):
        tts.synthesize_single("", "en")
    with pytest.raises(ValueError):
        tts.synthesize_single("   \n  ", "en")
    with pytest.raises(ValueError):
        tts.synthesize_segments([], "en")


@pytest.mark.tier2
@pytest.mark.feature("F07")
def test_f07_tier2_unsupported_language_rejected() -> None:
    tts = get_tts_adapter()
    with pytest.raises(ValueError):
        tts.synthesize_single("Hello world", lang="klingon")


@pytest.mark.tier2
@pytest.mark.feature("F07")
def test_f07_tier2_invalid_multi_speaker_config_rejected() -> None:
    tts = get_tts_adapter()
    with pytest.raises(ValueError):
        tts.synthesize_multi_speaker([])
    with pytest.raises(ValueError):
        tts.synthesize_multi_speaker([{"speaker": "OnlyOne", "text": "Hi"}])
    with pytest.raises(ValueError):
        tts.synthesize_multi_speaker(
            [
                {"speaker": "", "text": "No speaker name"},
                {"speaker": "AnchorB", "text": "Reply"},
            ]
        )


@pytest.mark.tier2
@pytest.mark.feature("F07")
def test_f07_tier2_corrupt_wav_ffmpeg_error_handled_cleanly(tmp_path: Path) -> None:
    tts = get_tts_adapter()
    out_opus = tmp_path / "should_not_exist.opus"
    with pytest.raises(RuntimeError):
        tts.wav_to_opus(b"NOT_A_VALID_WAV_STREAM", output_path=out_opus)
    assert not out_opus.exists()


@pytest.mark.tier2
@pytest.mark.feature("F07")
def test_f07_tier2_long_multi_paragraph_batch_preserves_all_timestamps() -> None:
    tts = get_tts_adapter()
    segments = [
        {"id": f"p{i}", "text": f"Paragraph {i}: global liquidity and sovereign bond yields adjust across cycles."}
        for i in range(15)
    ]
    res = tts.synthesize_segments(segments, lang="en")
    assert len(res.segment_timestamps) == 15
    ends = [s["audioEndSec"] for s in res.segment_timestamps]
    assert all(ends[i] < ends[i + 1] for i in range(len(ends) - 1))


@pytest.mark.tier2
@pytest.mark.feature("F07")
def test_f07_tier2_xml_ssml_special_chars_and_diacritics_safe() -> None:
    tts = get_tts_adapter()
    tricky = '<break time="1s"/> AT&T "Rates" äöüß 「利上げ・検討」'
    res = tts.synthesize_single(tricky, lang="de")
    assert res.opus_bytes.startswith(b"OggS")
    assert res.duration_sec > 0


# ---------------------------------------------------------------------------
# F08 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F08")
def test_f08_tier2_smart_mode_forbids_timestamps_and_diarization(tmp_path: Path) -> None:
    audio = tmp_path / "memo.opus"
    audio.write_bytes(b"OggS\x00\x02OpusHead-smart")
    tr = get_transcribe_adapter()
    with pytest.raises(ValueError):
        tr.transcribe_memo(audio, word_timestamps=True)
    with pytest.raises(ValueError):
        tr.transcribe_memo(audio, diarization=True)
    with pytest.raises(ValueError):
        tr.transcribe_podcast(audio, mode="smart", word_timestamps=True, diarization=False)


@pytest.mark.tier2
@pytest.mark.feature("F08")
def test_f08_tier2_custom_vocab_forbids_diarization_and_timestamps(tmp_path: Path) -> None:
    audio = tmp_path / "pod.opus"
    audio.write_bytes(b"OggS\x00\x02OpusHead-vocab")
    tr = get_transcribe_adapter()
    with pytest.raises(ValueError):
        tr.transcribe_podcast(
            audio,
            mode="verbatim",
            word_timestamps=False,
            diarization=True,
            custom_vocabulary=["Zinswende"],
        )
    with pytest.raises(ValueError):
        tr.transcribe_podcast(
            audio,
            mode="verbatim",
            word_timestamps=True,
            diarization=False,
            custom_vocabulary=["Zinswende"],
        )


@pytest.mark.tier2
@pytest.mark.feature("F08")
def test_f08_tier2_missing_or_empty_audio_rejected(tmp_path: Path) -> None:
    tr = get_transcribe_adapter()
    with pytest.raises(FileNotFoundError):
        tr.transcribe_memo(tmp_path / "missing.opus")

    empty = tmp_path / "empty.opus"
    empty.write_bytes(b"")
    with pytest.raises(ValueError):
        tr.transcribe_memo(empty)
    with pytest.raises(ValueError):
        tr.transcribe_memo(b"")


@pytest.mark.tier2
@pytest.mark.feature("F08")
def test_f08_tier2_unsupported_mode_rejected(tmp_path: Path) -> None:
    audio = tmp_path / "pod.opus"
    audio.write_bytes(b"OggS\x00\x02OpusHead-mode")
    tr = get_transcribe_adapter()
    with pytest.raises(ValueError):
        tr.transcribe_podcast(audio, mode="invalid_mode")


@pytest.mark.tier2
@pytest.mark.feature("F08")
def test_f08_tier2_custom_vocab_over_1000_terms_rejected(tmp_path: Path) -> None:
    audio = tmp_path / "pod.opus"
    audio.write_bytes(b"OggS\x00\x02OpusHead-1001")
    tr = get_transcribe_adapter()
    too_many = [f"term_{i}" for i in range(1001)]
    with pytest.raises(ValueError):
        tr.transcribe_podcast(
            audio,
            mode="verbatim",
            word_timestamps=False,
            diarization=False,
            custom_vocabulary=too_many,
        )


@pytest.mark.tier2
@pytest.mark.feature("F08")
def test_f08_tier2_invalid_chunk_max_sec_rejected(tmp_path: Path) -> None:
    audio = tmp_path / "pod.opus"
    audio.write_bytes(b"OggS\x00\x02OpusHead-chunk")
    tr = get_transcribe_adapter()
    for bad_chunk in (0, -10, 1801):
        with pytest.raises(ValueError):
            tr.transcribe_podcast(
                audio,
                mode="verbatim",
                word_timestamps=True,
                diarization=True,
                chunk_max_sec=bad_chunk,
            )
