"""Behavior-based unit tests covering M6 Tier 1 fixes across M2 providers, FSRS, M3 pipelines, and server."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import uuid

import pytest
from fastapi.testclient import TestClient

from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from pipelines.flag_prewarmer import build_offline_track_a
from pipelines.fsrs_engine import FSRS6Engine
from pipelines.ingest_funnel import run_ingest_pipeline, seed_default_subscriptions
from pipelines.morning_digest import run_morning_digest
from pipelines.pdf_cleaner import clean_pdf_document
from pipelines.sla_annotator import (
    annotate_article,
    build_deterministic_xray,
    count_words_for_budget,
    select_candidates_from_tokens,
)
from providers.antigravity_provider import AntigravityProvider
from providers.gemini_api_provider import GeminiAPIProvider
from providers.llm_base import FakeLLMProvider
from providers.storage_r2 import LocalR2Store
from providers.transcribe_provider import MAX_TIMESTAMP_CHUNK_SEC, TranscribeProvider
from providers.tts_provider import (
    TTSProvider,
    TTSSegmentInput,
    encode_audio_segments_to_opus,
    generate_synthetic_wav,
)
from schemas import LexicalLedgerRow, StudyBundle
from server import create_app


async def test_describe_figure_validation_and_offline_outputs(tmp_path: Path) -> None:
    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local")
    )
    png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"

    for provider in (
        FakeLLMProvider(),
        AntigravityProvider(settings=cfg),
        GeminiAPIProvider(settings=cfg),
    ):
        with pytest.raises(ValueError):
            await provider.describe_figure(b"", "image/png", "Explain figure.")
        with pytest.raises(ValueError):
            await provider.describe_figure(png_bytes, "text/plain", "Explain figure.")
        with pytest.raises(ValueError):
            await provider.describe_figure(png_bytes, "image/png", "   ")

        caption = await provider.describe_figure(
            png_bytes, "image/png", "Explain Figure 1 yield curve shift."
        )
        assert isinstance(caption, str) and len(caption.strip()) >= 20


async def test_tts_request_payload_and_large_segment_concat_avoids_cli_overflow(
    tmp_path: Path,
) -> None:
    # 25 segments (>16 batch size) exercises uniform WAV concatenation without WinError 206
    wav_paths = [
        generate_synthetic_wav(tmp_path / f"seg_{i:02d}.wav", duration_sec=0.12)
        for i in range(25)
    ]
    out_opus = tmp_path / "many_segments.opus"
    total_dur, ranges = encode_audio_segments_to_opus(wav_paths, out_opus)
    assert out_opus.is_file()
    assert out_opus.read_bytes().startswith(b"OggS")
    assert len(ranges) == 25
    assert total_dur > 2.0

    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "tts_local")
    )
    tts = TTSProvider(settings=cfg, backend="offline")
    res = await tts.synthesize_dialogue(
        [
            TTSSegmentInput(segment_id="t1", text="First speaker line.", speaker="HostA"),
            TTSSegmentInput(segment_id="t2", text="Second speaker line.", speaker="HostB"),
        ],
        speaker_voices={"HostA": "Kore", "HostB": "Puck"},
    )
    speakers = res.request_payload["generation_config"]["speech_config"]["speakers"]
    assert len(speakers) == 2
    assert tts.last_request_payload == res.request_payload


async def test_transcribe_validation_diarization_and_30min_boundary(tmp_path: Path) -> None:
    assert MAX_TIMESTAMP_CHUNK_SEC == 1800.0
    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "tr_local")
    )
    tr = TranscribeProvider(settings=cfg)

    with pytest.raises(FileNotFoundError):
        await tr.transcribe_voice_memo(tmp_path / "missing.opus")

    empty_file = tmp_path / "empty.opus"
    empty_file.write_bytes(b"")
    with pytest.raises(ValueError):
        await tr.transcribe_podcast(empty_file)

    stub_opus = tmp_path / "stub.opus"
    stub_opus.write_bytes(b"OggS\x00\x02OpusHead" + b"\x01" * 16000)
    res_30 = await tr.transcribe_podcast(stub_opus, duration_override_sec=1800.0)
    assert res_30.chunks_processed == 1
    assert {seg.speaker for seg in res_30.segments} == {"spk_1", "spk_2"}

    res_41 = await tr.transcribe_podcast(stub_opus, duration_override_sec=2500.0)
    assert res_41.chunks_processed == 2
    assert res_41.segments[-1].start_sec >= 1800.0
    assert res_41.request_config["transcription_config"]["mode"]["type"] == "verbatim"


def test_fsrs_same_day_learning_good_advances_stability() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    t0 = datetime(2026, 11, 26, 8, 0, 0, tzinfo=timezone.utc)
    row = LexicalLedgerRow(
        id=str(uuid.uuid4()),
        user_id=DEFAULT_USER_ID,
        lang="en",
        lemma="entrench",
        zh_core_gloss="使根深蒂固",
        next_review_at=t0,
    )
    after_first = engine.review_lexical_entry(row, kind="card_review", rating=3, now=t0)
    after_pass = engine.review_lexical_entry(
        after_first, kind="paragraph_pass", now=t0
    )
    assert after_pass.fsrs_stability > after_first.fsrs_stability


async def test_sla_short_words_token_candidates_xray_and_false_friends() -> None:
    short_text = " ".join(["to be or at in on by"] * 12)
    assert count_words_for_budget(short_text, "en") == 84

    pool = select_candidates_from_tokens(
        [{"lemma": "novel_token"}, {"lemma": "mastered_tok"}],
        lexical_entries=[
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="mastered_tok",
                zh_core_gloss="已掌握",
                scaffold_tier=3,
                fsrs_stability=30.0,
            )
        ],
    )
    assert [c.lemma for c in pool.candidates] == ["novel_token"]

    # Mechanical deterministic X-Ray is disabled (leaves spans empty unless LLM-provided)
    xray = build_deterministic_xray("Central banks monitor liquidity across global markets.")
    assert xray.subjectRanges == [] and xray.verbRanges == [] and xray.objectRanges == [] and xray.dimClauseRanges == []

    bundle = await annotate_article(
        title="Tier check",
        paragraphs=["Persistent tightening pressures amplify.", short_text, short_text],
        lang="en",
        domain="finance",
        publisher="Test",
    )
    assert bundle.paragraphs[0].sentences[0].targets

    ja_track = build_offline_track_a(selected_text="Test phrase", lang="ja")
    de_track = build_offline_track_a(selected_text="Test phrase", lang="de")
    assert {f.term for f in ja_track.false_friends} >= {"検討", "手当て"}
    assert {f.term for f in de_track.false_friends} >= {"Billion", "aktuell"}


async def test_pdf_magic_validation_offline_ingest_digest_and_server_27_heatmap(
    tmp_path: Path,
) -> None:
    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local")
    )
    db = OfflineSupabaseStore(db_path=tmp_path / "m6.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        with pytest.raises(ValueError):
            await clean_pdf_document(pdf_bytes=b"NOT A PDF", r2=r2, settings=cfg)

        cleaned, assets = await clean_pdf_document(
            pdf_bytes=b"%PDF-1.7\n%minimal synthetic\n", r2=r2, settings=cfg
        )
        assert cleaned.backend_used in ("pypdfium2_fallback", "minimal_pdf_fallback")
        assert len(assets[0]) == 1 and assets[0][0].kind == "figure"

        seed_default_subscriptions(db, DEFAULT_USER_ID)
        ingest_res = await run_ingest_pipeline(db, r2, user_id=DEFAULT_USER_ID, max_l2=2, settings=cfg)
        assert ingest_res.l0_count >= 5
        assert ingest_res.l2_count == 2
        assert len(ingest_res.article_ids) >= ingest_res.l1_count

        l1_rows = db.list_articles(DEFAULT_USER_ID, funnel_stage="L1_PULSE")
        assert l1_rows and all(r.r2_bundle_key and r2.exists(r.r2_bundle_key) for r in l1_rows)
        for row in l1_rows:
            StudyBundle.model_validate(r2.get_json(row.r2_bundle_key))

        digest_res = await run_morning_digest(db, r2, user_id=DEFAULT_USER_ID, settings=cfg)
        assert digest_res.bundle.renderMode == "PULSE_CARD"

        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            metrics = client.get("/api/dashboard/metrics", params={"user_id": DEFAULT_USER_ID})
            assert metrics.status_code == 200
            assert len(metrics.json()["concept_heatmap"]) == 27
    finally:
        db.close()
