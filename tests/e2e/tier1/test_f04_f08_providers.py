"""Tier 1 isolated happy-path tests for F04 (R2), F05 (Supabase), F06 (LLM), F07 (TTS), F08 (Transcribe)."""

from __future__ import annotations

import os
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import (
    ALT_USER_ID,
    CURRENT_GEMINI_MODELS,
    DEFAULT_USER_ID,
    generate_pcm_wav_bytes,
)
from harness.target_adapter import (
    get_llm_adapter,
    get_r2_adapter,
    get_transcribe_adapter,
    get_tts_adapter,
)

# ---------------------------------------------------------------------------
# F04: Cloudflare R2 Adapter (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F04")
def test_f04_tier1_upload_download_bundle_json(
    r2_adapter: Any, default_user_id: str, sample_study_bundle: dict[str, Any]
) -> None:
    key = r2_adapter.build_bundle_key(default_user_id, sample_study_bundle["articleId"])
    assert key.startswith(f"users/{default_user_id}/bundles/")
    r2_adapter.upload_json(key, sample_study_bundle)
    assert r2_adapter.exists(key) is True
    loaded = r2_adapter.download_json(key)
    assert loaded == sample_study_bundle


@pytest.mark.tier1
@pytest.mark.feature("F04")
def test_f04_tier1_upload_download_opus_and_webp(
    r2_adapter: Any, default_user_id: str
) -> None:
    aid = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
    audio_key = r2_adapter.build_audio_key(default_user_id, aid)
    briefing_key = r2_adapter.build_briefing_key(default_user_id, "2026-11-26")
    memo_key = r2_adapter.build_memo_key(default_user_id, "flag-001")
    webp_key = r2_adapter.build_asset_key(default_user_id, aid, "fig_1")

    opus_payload = b"OggS\x00\x02\x00\x00OpusHead-test-payload"
    webp_payload = b"RIFF\x10\x00\x00\x00WEBPVP8 -test-img"

    for k in (audio_key, briefing_key, memo_key):
        r2_adapter.upload_bytes(k, opus_payload, "audio/ogg")
        assert r2_adapter.download_bytes(k) == opus_payload

    r2_adapter.upload_bytes(webp_key, webp_payload, "image/webp")
    assert r2_adapter.download_bytes(webp_key) == webp_payload


@pytest.mark.tier1
@pytest.mark.feature("F04")
def test_f04_tier1_list_objects_scoped_by_user_prefix(
    tmp_r2_dir: Path, default_user_id: str, alt_user_id: str
) -> None:
    r2 = get_r2_adapter(base_dir=tmp_r2_dir)
    k_default = r2.build_bundle_key(default_user_id, "art-1")
    k_alt = r2.build_bundle_key(alt_user_id, "art-2")
    r2.upload_bytes(k_default, b"{}", "application/json")
    r2.upload_bytes(k_alt, b"{}", "application/json")

    default_keys = r2.list_keys(f"users/{default_user_id}/")
    assert default_keys == [k_default]
    alt_keys = r2.list_keys(f"users/{alt_user_id}/")
    assert alt_keys == [k_alt]


@pytest.mark.tier1
@pytest.mark.feature("F04")
def test_f04_tier1_delete_and_batch_purge_keys(
    r2_adapter: Any, default_user_id: str
) -> None:
    keys = [
        r2_adapter.build_audio_key(default_user_id, "a1"),
        r2_adapter.build_audio_key(default_user_id, "a2"),
        r2_adapter.build_memo_key(default_user_id, "m1"),
    ]
    for k in keys:
        r2_adapter.upload_bytes(k, b"OggS-audio", "audio/ogg")

    assert r2_adapter.delete_key(keys[0]) is True
    assert r2_adapter.exists(keys[0]) is False

    purged_count = r2_adapter.batch_delete(keys[1:])
    assert purged_count == 2
    assert r2_adapter.exists(keys[1]) is False
    assert r2_adapter.exists(keys[2]) is False


@pytest.mark.tier1
@pytest.mark.feature("F04")
def test_f04_tier1_local_mock_fallback_without_cloud_creds(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, default_user_id: str
) -> None:
    for var in ("R2_ENDPOINT", "R2_ENDPOINT_URL", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(var, raising=False)
    r2 = get_r2_adapter(base_dir=tmp_path / "offline_r2")
    key = r2.build_memo_key(default_user_id, "offline-flag")
    r2.upload_bytes(key, b"OggS-offline", "audio/ogg")
    assert r2.download_bytes(key) == b"OggS-offline"


# ---------------------------------------------------------------------------
# F05: Supabase Client Wrapper (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F05")
def test_f05_tier1_bootstrap_default_user_profile(
    supabase_adapter: Any, default_user_id: str
) -> None:
    profile = supabase_adapter.ensure_default_profile(default_user_id)
    assert profile["user_id"] == default_user_id
    assert profile["lang_profile"]["en"]["stage"] == "L1_SKELETON"
    assert profile["commute_prefs"]["auto_archive_hours"] == 72
    assert profile["byok_settings"] == {}


@pytest.mark.tier1
@pytest.mark.feature("F05")
def test_f05_tier1_crud_all_eight_tables(
    supabase_adapter: Any, default_user_id: str
) -> None:
    prof = supabase_adapter.ensure_default_profile(default_user_id)
    assert prof["user_id"] == default_user_id

    sub = supabase_adapter.upsert_subscription(
        {
            "user_id": default_user_id,
            "name": "BIS Quarterly",
            "lang": "en",
            "domain": "finance",
            "source_type": "rss_full",
            "feed_url": "https://www.bis.org/rss.xml",
        }
    )
    assert len(supabase_adapter.list_subscriptions(default_user_id)) == 1

    art = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "source_id": sub["id"],
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Yield Curve Shift",
            "r2_audio_key": f"users/{default_user_id}/bundles/a1/narration.opus",
        }
    )
    assert supabase_adapter.get_article(art["id"], default_user_id)["title"] == "Yield Curve Shift"

    lex = supabase_adapter.upsert_lexical_entry(
        {
            "user_id": default_user_id,
            "lang": "en",
            "lemma": "entrench",
            "zh_core_gloss": "使根深蒂固",
        }
    )
    assert lex["lemma"] == "entrench"

    con = supabase_adapter.upsert_concept(
        {
            "user_id": default_user_id,
            "canonical_key": "yield_curve_inversion",
            "domain": "finance",
            "depth_level": 2,
        }
    )
    assert con["depth_level"] == 2

    flag = supabase_adapter.create_flag(
        {
            "user_id": default_user_id,
            "article_id": art["id"],
            "paragraph_id": "p1",
            "selected_text": "entrench services inflation",
            "audio_sec": 8.4,
            "track_hint": "both",
        }
    )
    assert flag["inbox_status"] == "pending"

    dossier = supabase_adapter.upsert_dossier(
        {
            "user_id": default_user_id,
            "slug": "yen-carry-cycle",
            "title": "Yen Carry Trade Cycle",
            "domain": "finance",
        }
    )
    card = supabase_adapter.create_thesis_card(
        {
            "user_id": default_user_id,
            "dossier_id": dossier["id"],
            "source_article_id": art["id"],
            "paragraph_anchor": "p1",
            "core_claim": "BOJ normalization tightens global tech liquidity",
            "causal_dominoes": ["Wage inflation", "JGB yield jump", "Carry unwind"],
        }
    )
    assert len(supabase_adapter.list_thesis_cards(default_user_id, dossier_id=dossier["id"])) == 1
    assert card["core_claim"].startswith("BOJ")


@pytest.mark.tier1
@pytest.mark.feature("F05")
def test_f05_tier1_metabolize_archives_expired_unread_unpinned(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    audio_key = f"users/{default_user_id}/bundles/exp-1/narration.opus"
    art = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Expired Unread Item",
            "r2_audio_key": audio_key,
            "is_pinned": False,
            "read_status": "unread",
            "expires_at": "2026-11-23T00:00:00Z",
        }
    )

    archived = supabase_adapter.metabolize_expired_articles(
        default_user_id, now_iso="2026-11-26T10:00:00Z"
    )
    assert len(archived) == 1
    assert archived[0]["archived_id"] == art["id"]
    assert archived[0]["audio_key_to_purge"] == audio_key

    after = supabase_adapter.get_article(art["id"], default_user_id)
    assert after["funnel_stage"] == "COLD_ARCHIVE"
    assert after["r2_audio_key"] is None


@pytest.mark.tier1
@pytest.mark.feature("F05")
def test_f05_tier1_metabolize_preserves_pinned_completed_fluency_loop(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    pinned = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "manual_url",
            "lang": "en",
            "domain": "finance",
            "title": "Pinned",
            "is_pinned": True,
            "read_status": "unread",
            "expires_at": "2026-11-20T00:00:00Z",
        }
    )
    completed = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Completed",
            "read_status": "completed",
            "expires_at": "2026-11-20T00:00:00Z",
        }
    )
    fluency = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "en",
            "domain": "finance",
            "title": "Fluency Loop",
            "read_status": "fluency_loop",
            "expires_at": "2026-11-20T00:00:00Z",
        }
    )
    fresh = supabase_adapter.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L1_PULSE",
            "ingest_origin": "auto_feed",
            "lang": "ja",
            "domain": "finance",
            "title": "Fresh Item",
            "expires_at": "2026-11-28T00:00:00Z",
        }
    )

    archived = supabase_adapter.metabolize_expired_articles(
        default_user_id, now_iso="2026-11-26T10:00:00Z"
    )
    assert archived == []
    for row in (pinned, completed, fluency, fresh):
        assert supabase_adapter.get_article(row["id"], default_user_id)["funnel_stage"] != "COLD_ARCHIVE"


@pytest.mark.tier1
@pytest.mark.feature("F05")
def test_f05_tier1_user_id_isolation_across_queries_and_rpc(
    supabase_adapter: Any, default_user_id: str, alt_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    supabase_adapter.ensure_default_profile(alt_user_id)

    alt_art = supabase_adapter.upsert_article(
        {
            "user_id": alt_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "auto_feed",
            "lang": "de",
            "domain": "politics",
            "title": "Alt User Article",
            "r2_audio_key": f"users/{alt_user_id}/bundles/x/narration.opus",
            "expires_at": "2026-11-20T00:00:00Z",
        }
    )
    assert supabase_adapter.list_articles(default_user_id) == []
    assert supabase_adapter.get_article(alt_art["id"], default_user_id) is None

    # Metabolizing default_user_id must NOT archive alt_user_id's expired article
    archived = supabase_adapter.metabolize_expired_articles(
        default_user_id, now_iso="2026-11-26T10:00:00Z"
    )
    assert archived == []
    assert supabase_adapter.get_article(alt_art["id"], alt_user_id)["funnel_stage"] == "L2_BUNDLE"


@pytest.mark.tier1
@pytest.mark.feature("F05")
def test_f05_tier1_lexical_and_concept_upsert_semantics(
    supabase_adapter: Any, default_user_id: str
) -> None:
    supabase_adapter.ensure_default_profile(default_user_id)
    supabase_adapter.upsert_lexical_entry(
        {
            "user_id": default_user_id,
            "lang": "de",
            "lemma": "Zinswende",
            "zh_core_gloss": "利率转向",
            "scaffold_tier": 0,
        }
    )
    supabase_adapter.upsert_lexical_entry(
        {
            "user_id": default_user_id,
            "lang": "de",
            "lemma": "Zinswende",
            "zh_core_gloss": "利率周期转向",
            "scaffold_tier": 2,
        }
    )
    entries = supabase_adapter.list_lexical_entries(default_user_id, lang="de")
    assert len(entries) == 1
    assert entries[0]["scaffold_tier"] == 2
    assert entries[0]["zh_core_gloss"] == "利率周期转向"

    supabase_adapter.upsert_concept(
        {
            "user_id": default_user_id,
            "canonical_key": "carry_trade_unwind",
            "domain": "finance",
            "depth_level": 1,
        }
    )
    supabase_adapter.upsert_concept(
        {
            "user_id": default_user_id,
            "canonical_key": "carry_trade_unwind",
            "domain": "finance",
            "depth_level": 3,
        }
    )
    concepts = supabase_adapter.list_concepts(default_user_id)
    assert len(concepts) == 1
    assert concepts[0]["depth_level"] == 3


# ---------------------------------------------------------------------------
# F06: LLMProvider ABC + Antigravity + Gemini API Providers (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F06")
def test_f06_tier1_llm_provider_abc_polymorphism() -> None:
    base_cls = get_llm_adapter("base")
    ag = get_llm_adapter("antigravity")
    gem = get_llm_adapter("gemini", api_key="test-key-1", offline_mock=True)
    assert isinstance(ag, base_cls)
    assert isinstance(gem, base_cls)

    schema = {
        "type": "object",
        "required": ["coreThesis", "causalChain"],
        "properties": {"coreThesis": {"type": "string"}, "causalChain": {"type": "array"}},
    }
    res_ag = ag.generate_structured("Summarize yield curve shift", schema)
    res_gem = gem.generate_structured("Summarize yield curve shift", schema)
    assert "coreThesis" in res_ag and isinstance(res_ag["causalChain"], list)
    assert "coreThesis" in res_gem and isinstance(res_gem["causalChain"], list)


@pytest.mark.tier1
@pytest.mark.feature("F06")
def test_f06_tier1_antigravity_strips_markdown_fences() -> None:
    fenced_payload = (
        'Here is the structured analysis:\n'
        '```json\n'
        '{"coreThesis": "Rate hike", "causalChain": ["A", "B"]}\n'
        '```\n'
        'Done.'
    )
    ag = get_llm_adapter("antigravity", transport=lambda _p, _a: fenced_payload)
    schema = {
        "type": "object",
        "required": ["coreThesis", "causalChain"],
        "properties": {"coreThesis": {"type": "string"}, "causalChain": {"type": "array"}},
    }
    parsed = ag.generate_structured("Analyze BOJ policy", schema)
    assert parsed == {"coreThesis": "Rate hike", "causalChain": ["A", "B"]}


@pytest.mark.tier1
@pytest.mark.feature("F06")
def test_f06_tier1_antigravity_json_repair_retry_succeeds() -> None:
    responses = [
        "{invalid json without closing brace",
        '```json\n{"coreThesis": "Repaired thesis", "causalChain": ["Step 1"]}\n```',
    ]

    def scripted_transport(_prompt: str, attempt: int) -> str:
        return responses[attempt - 1]

    ag = get_llm_adapter("antigravity", transport=scripted_transport)
    schema = {
        "type": "object",
        "required": ["coreThesis", "causalChain"],
        "properties": {"coreThesis": {"type": "string"}, "causalChain": {"type": "array"}},
    }
    parsed = ag.generate_structured("Extract pulse", schema, max_retries=2)
    assert ag.last_attempts == 2
    assert parsed["coreThesis"] == "Repaired thesis"


@pytest.mark.tier1
@pytest.mark.feature("F06")
def test_f06_tier1_gemini_api_interactions_structured_output() -> None:
    gem = get_llm_adapter("gemini", api_key="byok-key-a", model="gemini-4-hydrogen", offline_mock=True)
    schema = {
        "type": "object",
        "required": ["coreThesis", "causalChain"],
        "properties": {"coreThesis": {"type": "string"}, "causalChain": {"type": "array"}},
    }
    parsed = gem.generate_structured("Extract finance thesis", schema)
    req = gem.last_interaction_request
    assert req is not None
    assert req["model"] in CURRENT_GEMINI_MODELS
    assert req["response_format"]["type"] == "text"
    assert req["response_format"]["mime_type"] == "application/json"
    assert req["response_format"]["schema"] == schema
    assert "coreThesis" in parsed and "causalChain" in parsed


@pytest.mark.tier1
@pytest.mark.feature("F06")
def test_f06_tier1_byok_per_user_key_isolation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "global-env-sentinel")
    gem_a = get_llm_adapter("gemini", api_key="user-a-key", offline_mock=True, user_id=DEFAULT_USER_ID)
    gem_b = get_llm_adapter("gemini", api_key="user-b-key", offline_mock=True, user_id=ALT_USER_ID)

    out_a = gem_a.generate_text("Analyze yen carry")
    out_b = gem_b.generate_text("Analyze yen carry")
    assert os.environ.get("GEMINI_API_KEY") == "global-env-sentinel"
    assert gem_a.api_key == "user-a-key"
    assert gem_b.api_key == "user-b-key"
    assert out_a != out_b


@pytest.mark.tier1
@pytest.mark.feature("F06")
def test_f06_tier1_figure_multimodal_intuition_two_sentences() -> None:
    ag = get_llm_adapter("antigravity")
    # Minimal valid PNG header bytes
    png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00"
    caption = ag.describe_figure(png_bytes, "image/png", "Explain Figure 1 trend in 2 sentences.")
    assert isinstance(caption, str) and len(caption.strip()) >= 20


# ---------------------------------------------------------------------------
# F07: TTSProvider + edge-tts + FFmpeg Opus 28kbps (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F07")
def test_f07_tier1_single_speaker_produces_valid_opus(tmp_path: Path) -> None:
    tts = get_tts_adapter()
    out_opus = tmp_path / "narration.opus"
    res = tts.synthesize_single(
        "The Bank of Japan faces mounting pressure to normalize policy rates.",
        lang="en",
        output_path=out_opus,
    )
    assert out_opus.is_file()
    data = out_opus.read_bytes()
    assert data.startswith(b"OggS")
    assert b"OpusHead" in data[:128]
    assert res.duration_sec > 0
    assert "opus" in res.mime_type.lower() or "ogg" in res.mime_type.lower()


@pytest.mark.tier1
@pytest.mark.feature("F07")
def test_f07_tier1_multi_speaker_morning_radio_synthesis(tmp_path: Path) -> None:
    tts = get_tts_adapter()
    out_opus = tmp_path / "morning_radio.opus"
    turns = [
        {"speaker": "AnchorA", "text": "Good morning, Japanese bond yields climbed again overnight.", "voice": "Kore"},
        {"speaker": "AnchorB", "text": "And tech multiples felt the immediate discount rate squeeze.", "voice": "Puck"},
    ]
    res = tts.synthesize_multi_speaker(turns, output_path=out_opus)
    assert out_opus.is_file()
    assert res.opus_bytes.startswith(b"OggS")
    assert len(res.segment_timestamps) == len(turns)
    speech_cfg = res.request_payload["generation_config"]["speech_config"]
    assert isinstance(speech_cfg, dict) and len(speech_cfg["speakers"]) == 2


@pytest.mark.tier1
@pytest.mark.feature("F07")
def test_f07_tier1_segment_timestamps_monotonic_and_contiguous() -> None:
    tts = get_tts_adapter()
    segments = [
        {"id": "p1_s1", "text": "Domestic wage pressures entrench services inflation."},
        {"id": "p1_s2", "text": "The Bank of Japan trims bond purchases."},
        {"id": "p2_s1", "text": "Yield spreads narrow across the Pacific."},
        {"id": "p2_s2", "text": "Carry trades unwind rapidly."},
    ]
    res = tts.synthesize_segments(segments, lang="en")
    assert len(res.segment_timestamps) == 4
    for i, seg in enumerate(res.segment_timestamps):
        assert seg["audioStartSec"] < seg["audioEndSec"]
        if i + 1 < len(res.segment_timestamps):
            assert seg["audioEndSec"] <= res.segment_timestamps[i + 1]["audioStartSec"]
    assert res.duration_sec == pytest.approx(res.segment_timestamps[-1]["audioEndSec"], abs=0.05)


@pytest.mark.tier1
@pytest.mark.feature("F07")
def test_f07_tier1_edge_tts_fallback_activates_seamlessly() -> None:
    tts = get_tts_adapter(prefer_fallback=True)
    res = tts.synthesize_single("Fallback synthesis preserves uninterrupted commute audio.", lang="en")
    assert res.engine == "edge-tts"
    assert res.opus_bytes.startswith(b"OggS")
    assert b"OpusHead" in res.opus_bytes[:128]
    assert len(res.segment_timestamps) == 1


@pytest.mark.tier1
@pytest.mark.feature("F07")
def test_f07_tier1_wav_to_opus_28k_ffmpeg_transcode() -> None:
    tts = get_tts_adapter()
    wav_bytes = generate_pcm_wav_bytes(duration_sec=1.0, sample_rate=16000)
    opus_bytes = tts.wav_to_opus(wav_bytes)
    assert opus_bytes.startswith(b"OggS")
    assert b"OpusHead" in opus_bytes[:128]
    assert len(opus_bytes) < len(wav_bytes) * 0.35


@pytest.mark.tier1
@pytest.mark.feature("F07")
def test_f07_tier1_trilingual_en_ja_de_track_a_previews() -> None:
    tts = get_tts_adapter()
    samples = [
        ("en", "Rate normalization"),
        ("ja", "追加利上げの環境が整いつつある"),
        ("de", "Die Notenbank hat eine Zinswende signalisiert"),
    ]
    for lang, text in samples:
        res = tts.synthesize_single(text, lang=lang)
        assert res.opus_bytes.startswith(b"OggS")
        assert res.duration_sec > 0


# ---------------------------------------------------------------------------
# F08: TranscribeProvider (gemini-3.5-transcribe) (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F08")
def test_f08_tier1_10s_memo_smart_mode_cleans_disfluencies(tmp_path: Path) -> None:
    memo_path = tmp_path / "memo_10s.opus"
    memo_path.write_bytes(b"OggS\x00\x02OpusHead-memo-10s")
    tr = get_transcribe_adapter()
    res = tr.transcribe_memo(memo_path, language_codes=["en-US"])
    assert res.mode == "smart"
    assert isinstance(res.text, str) and len(res.text.strip()) > 0
    tcfg = res.request_config["transcription_config"]
    assert tcfg["mode"] == "smart"
    assert "timestamp_granularities" not in tcfg
    assert "diarization_mode" not in tcfg


@pytest.mark.tier1
@pytest.mark.feature("F08")
def test_f08_tier1_podcast_verbatim_word_timestamps(tmp_path: Path) -> None:
    pod = tmp_path / "podcast.opus"
    pod.write_bytes(b"OggS\x00\x02OpusHead" + b"\x01" * 16000)
    tr = get_transcribe_adapter()
    res = tr.transcribe_podcast(pod, mode="verbatim", word_timestamps=True, diarization=False)
    assert res.mode == "verbatim"
    assert len(res.words) > 0
    prev_end = 0.0
    for w in res.words:
        assert w["text"].strip()
        assert w["start_sec"] <= w["end_sec"]
        assert w["start_sec"] >= prev_end - 1e-6
        prev_end = w["start_sec"]


@pytest.mark.tier1
@pytest.mark.feature("F08")
def test_f08_tier1_podcast_speaker_diarization(tmp_path: Path) -> None:
    pod = tmp_path / "podcast_2spk.opus"
    pod.write_bytes(b"OggS\x00\x02OpusHead" + b"\x02" * 20000)
    tr = get_transcribe_adapter()
    res = tr.transcribe_podcast(pod, mode="verbatim", word_timestamps=True, diarization=True)
    speakers = {seg["speaker"] for seg in res.segments}
    assert len(speakers) >= 2
    assert "spk_1" in speakers and "spk_2" in speakers


@pytest.mark.tier1
@pytest.mark.feature("F08")
def test_f08_tier1_language_codes_auto_and_bcp47(tmp_path: Path) -> None:
    audio = tmp_path / "clip.opus"
    audio.write_bytes(b"OggS\x00\x02OpusHead-bcp47")
    tr = get_transcribe_adapter()

    auto_res = tr.transcribe_memo(audio, language_codes=[])
    assert auto_res.language == "auto"

    ja_res = tr.transcribe_memo(audio, language_codes=["ja-JP"])
    assert ja_res.language == "ja-JP"

    de_res = tr.transcribe_memo(audio, language_codes=["de-DE"])
    assert de_res.language == "de-DE"


@pytest.mark.tier1
@pytest.mark.feature("F08")
def test_f08_tier1_exact_30min_boundary_single_chunk(tmp_path: Path) -> None:
    pod = tmp_path / "exact_30min.opus"
    pod.write_bytes(b"OggS\x00\x02OpusHead-30min")
    tr = get_transcribe_adapter()
    res = tr.transcribe_podcast(
        pod,
        mode="verbatim",
        word_timestamps=True,
        diarization=True,
        duration_sec_override=1800.0,
    )
    assert res.chunks_processed == 1


@pytest.mark.tier1
@pytest.mark.feature("F08")
def test_f08_tier1_over_30min_audio_chunks_and_stitches_offsets(tmp_path: Path) -> None:
    pod = tmp_path / "long_41min.opus"
    pod.write_bytes(b"OggS\x00\x02OpusHead-41min")
    tr = get_transcribe_adapter()
    res = tr.transcribe_podcast(
        pod,
        mode="verbatim",
        word_timestamps=True,
        diarization=True,
        duration_sec_override=2500.0,
    )
    assert res.chunks_processed == 2
    assert any(w["start_sec"] >= 1800.0 for w in res.words)
    # Verify monotonic progression across the 1800s seam
    starts = [w["start_sec"] for w in res.words]
    assert starts == sorted(starts)
    seg_starts = [s["start_sec"] for s in res.segments]
    assert seg_starts == sorted(seg_starts)
    assert res.segments[-1]["start_sec"] >= 1800.0
