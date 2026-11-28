"""Behavior-based unit tests covering M6 Tier 2 fixes across providers, pipelines, schemas, db, and server."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
import uuid

from fastapi.testclient import TestClient
import pytest
from pydantic import BaseModel

from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from pipelines.ingest_funnel import run_ingest_pipeline
from pipelines.morning_digest import (
    DIGEST_MAX_CHARS,
    DIGEST_MAX_WORDS,
    DIGEST_MIN_CHARS,
    DIGEST_MIN_WORDS,
    count_digest_words,
    run_morning_digest,
)
from pipelines.pdf_cleaner import clean_pdf_document
from pipelines.sla_annotator import annotate_article
from providers._genai_helpers import ProviderError
from providers.antigravity_provider import AntigravityProvider
from providers.gemini_api_provider import GeminiAPIProvider
from providers.storage_r2 import LocalR2Store
from providers.transcribe_provider import (
    MAX_CUSTOM_VOCAB_TERMS,
    TranscribeProvider,
    validate_transcription_options,
)
from providers.tts_provider import (
    TTSProvider,
    TTSSegmentInput,
    encode_audio_segments_to_opus,
    probe_audio_duration,
)
from schemas import (
    DossierPurifyRequest,
    IngestBookmarkletRequest,
    IngestUrlRequest,
    LexicalLedgerRow,
)
from server import create_app


class _DummyOut(BaseModel):
    ok: bool


async def test_llm_providers_reject_empty_prompts_deprecated_models_and_blank_byok_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local")
    )
    ag = AntigravityProvider(settings=cfg)
    gem = GeminiAPIProvider(settings=cfg, api_key="test-key")

    for prov in (ag, gem):
        for blank in ("", "   \n\t "):
            with pytest.raises(ValueError):
                await prov.generate_text(blank)
            with pytest.raises(ValueError):
                await prov.generate_structured(blank, _DummyOut)

    for bad_model in ("gemini-1.5-pro", "gemini-2.0-flash", "gemini-2.5-pro"):
        with pytest.raises(ValueError):
            GeminiAPIProvider(settings=cfg, model=bad_model, api_key="test-key")

    monkeypatch.setenv("GEMINI_API_KEY", "global-env-key")
    with pytest.raises(ValueError):
        GeminiAPIProvider(settings=cfg, api_key="")

    none_key_gem = GeminiAPIProvider(settings=cfg, api_key=None)
    assert none_key_gem.model == cfg.gemini_model


async def test_tts_provider_validation_corrupt_wav_and_cleanup(tmp_path: Path) -> None:
    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "tts")
    )
    tts = TTSProvider(settings=cfg, backend="offline")

    with pytest.raises(ValueError):
        TTSSegmentInput(segment_id="s1", text="   \n  ")
    with pytest.raises(ValueError):
        await tts.synthesize_preview("   \t ")

    with pytest.raises(ValueError):
        await tts.synthesize_dialogue(
            [TTSSegmentInput(segment_id="t1", text="Only one turn", speaker="HostA")],
            speaker_voices={"HostA": "Kore"},
        )
    with pytest.raises(ValueError):
        await tts.synthesize_dialogue(
            [
                TTSSegmentInput(segment_id="t1", text="First", speaker="   "),
                TTSSegmentInput(segment_id="t2", text="Second", speaker="HostB"),
            ],
            speaker_voices={"HostB": "Puck"},
        )
    with pytest.raises(ValueError):
        await tts.synthesize_dialogue(
            [
                TTSSegmentInput(segment_id="t1", text="First", speaker="HostA"),
                TTSSegmentInput(segment_id="t2", text="Second", speaker="HostA"),
            ],
            speaker_voices={"HostA": "Kore"},
        )

    bad_wav = tmp_path / "corrupt.wav"
    bad_wav.write_bytes(b"NOT_A_RIFF_WAV")
    with pytest.raises(ProviderError):
        probe_audio_duration(bad_wav)

    out_opus = tmp_path / "should_not_exist.opus"
    with pytest.raises(RuntimeError):
        encode_audio_segments_to_opus([bad_wav], out_opus)
    assert not out_opus.exists()


async def test_transcribe_provider_vocab_cap_and_chunk_bounds(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        validate_transcription_options(
            "verbatim",
            diarization=False,
            word_timestamps=False,
            custom_vocabulary=[f"t{i}" for i in range(MAX_CUSTOM_VOCAB_TERMS + 1)],
        )

    for bad_chunk in (0, -5):
        with pytest.raises(ValueError):
            TranscribeProvider(max_chunk_sec=bad_chunk)
        with pytest.raises(ValueError):
            validate_transcription_options(
                "verbatim",
                diarization=True,
                word_timestamps=True,
                custom_vocabulary=None,
                chunk_max_sec=bad_chunk,
            )

    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "tr")
    )
    stub = tmp_path / "pod.opus"
    stub.write_bytes(b"OggS\x00\x02OpusHead-test")
    tr_over = TranscribeProvider(settings=cfg, max_chunk_sec=1801)
    with pytest.raises(ValueError):
        await tr_over.transcribe_podcast(stub, diarization=True, word_timestamps=True)


async def test_sla_empty_paragraphs_and_pdf_figure_article_key(tmp_path: Path) -> None:
    empty_bundle = await annotate_article(
        title="Empty Input",
        paragraphs=[],
        lang="en",
        domain="finance",
        publisher="Test",
    )
    assert empty_bundle.paragraphs == []

    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "pdf")
    )
    r2 = LocalR2Store(tmp_path / "r2")
    aid = str(uuid.uuid4())
    _, assets_with_aid = await clean_pdf_document(
        pdf_bytes=b"%PDF-1.7\n%Figure test\n",
        article_id=aid,
        r2=r2,
        user_id=DEFAULT_USER_ID,
        settings=cfg,
    )
    fig = assets_with_aid[0][0]
    assert fig.r2ImageKey == f"users/{DEFAULT_USER_ID}/bundles/{aid}/figures/{fig.assetId}.webp"
    assert r2.exists(fig.r2ImageKey)

    _, assets_no_aid = await clean_pdf_document(
        pdf_bytes=b"%PDF-1.7\n%Figure test\n",
        r2=r2,
        user_id=DEFAULT_USER_ID,
        settings=cfg,
        date_str="2026-11-26",
    )
    assert assets_no_aid[0][0].r2ImageKey.startswith(
        f"users/{DEFAULT_USER_ID}/bundles/2026-11-26/assets/"
    )


async def test_ingest_l0_raw_count_max_l2_and_digest_12h_cutoff(tmp_path: Path) -> None:
    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "pipe")
    )
    db = OfflineSupabaseStore(db_path=tmp_path / "pipe.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        with pytest.raises(ValueError):
            await run_ingest_pipeline(db, r2, user_id=DEFAULT_USER_ID, max_l2=0, settings=cfg)

        async def _dup_fetcher(sub) -> str:
            if sub.name == "BIS Speeches & Research":
                return (
                    '<?xml version="1.0" encoding="UTF-8"?>'
                    "<rss version=\"2.0\"><channel><title>EN Fin</title>"
                    "<item><title>First</title><link>https://bis.org/dup-1</link><description>Body A</description></item>"
                    "<item><title>Dup URL</title><link>https://bis.org/dup-1</link><description>Body B</description></item>"
                    "<item><title>Same Title No Link</title><link></link><description>Body C</description></item>"
                    "<item><title>Same Title No Link</title><link></link><description>Body D</description></item>"
                    "</channel></rss>"
                )
            return '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Empty</title></channel></rss>'

        res1 = await run_ingest_pipeline(
            db, r2, user_id=DEFAULT_USER_ID, max_l2=2, settings=cfg, feed_fetcher=_dup_fetcher
        )
        assert res1.l0_count == 4
        assert res1.l1_count == 2

        res2 = await run_ingest_pipeline(
            db, r2, user_id=DEFAULT_USER_ID, max_l2=2, settings=cfg, feed_fetcher=_dup_fetcher
        )
        assert res2.l0_count == 0

        # Cold-start digest emits >= 1 transient target without writing to DB
        cold_digest = await run_morning_digest(db, r2, user_id=DEFAULT_USER_ID, settings=cfg)
        cold_targets = [
            t.lemma
            for p in cold_digest.bundle.paragraphs
            for s in p.sentences
            for t in s.targets
        ]
        assert len(cold_targets) >= 1
        assert db.list_lexical_entries(DEFAULT_USER_ID) == []
        cold_text = " ".join(
            s.rawText for p in cold_digest.bundle.paragraphs for s in p.sentences
        ).strip()
        assert DIGEST_MIN_WORDS <= count_digest_words(cold_text, "en") <= DIGEST_MAX_WORDS
        assert DIGEST_MIN_CHARS == DIGEST_MIN_WORDS and DIGEST_MAX_CHARS == DIGEST_MAX_WORDS

        # Strict +12h cutoff enforcement
        now_dt = datetime(2026, 11, 26, 6, 0, 0, tzinfo=timezone.utc)
        for lemma, delta in (
            ("cutoff_exact", timedelta(hours=12)),
            ("cutoff_after", timedelta(hours=12, seconds=1)),
        ):
            db.upsert_lexical_entry(
                LexicalLedgerRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    lang="en",
                    lemma=lemma,
                    zh_core_gloss=f"{lemma}释义",
                    scaffold_tier=1,
                    fsrs_state=2,
                    fsrs_stability=4.0,
                    next_review_at=now_dt + delta,
                )
            )
        digest_res = await run_morning_digest(
            db, r2, user_id=DEFAULT_USER_ID, settings=cfg, now=now_dt
        )
        lemmas = {
            t.lemma
            for p in digest_res.bundle.paragraphs
            for s in p.sentences
            for t in s.targets
        }
        assert "cutoff_exact" in lemmas
        assert "cutoff_after" not in lemmas
    finally:
        db.close()


def test_schemas_and_server_tier2_validation_delete_and_media_acl(tmp_path: Path) -> None:
    # DTO checks
    with pytest.raises(ValueError):
        IngestUrlRequest(url="ftp://example.com/file")
    with pytest.raises(ValueError):
        IngestBookmarkletRequest(url="not-a-url")
    assert IngestUrlRequest(url="https://boj.or.jp/a", lang="tri_relay").lang == "tri_relay"
    with pytest.raises(ValueError):
        DossierPurifyRequest(
            article_id=str(uuid.uuid4()),
            paragraph_anchor="p1",
            domain="finance",
            core_claim="Valid",
            causal_dominoes=[],
            lemmas=[{"lang": "en"}],
        )
    with pytest.raises(ValueError):
        DossierPurifyRequest(
            article_id=str(uuid.uuid4()),
            paragraph_anchor="p1",
            domain="finance",
            core_claim="Valid",
            causal_dominoes=[],
            lemmas=[{"lemma": "x", "lang": "fr"}],
        )

    cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "srv")
    )
    db = OfflineSupabaseStore(db_path=tmp_path / "srv.db")
    r2 = LocalR2Store(tmp_path / "r2")
    alt_uid = "00000000-0000-0000-0000-000000000002"
    try:
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            # Empty dashboard still emits baseline series
            metrics = client.get("/api/dashboard/metrics", params={"user_id": DEFAULT_USER_ID})
            assert metrics.status_code == 200
            assert len(metrics.json()["escape_curve"]) == 1
            assert len(metrics.json()["scissors_metrics"]) == 1

            # 422s on blank inputs, non-PDF bytes, max_l2=0
            assert (
                client.post(
                    "/api/workbench/track-a",
                    json={"user_id": DEFAULT_USER_ID, "selected_text": "   "},
                ).status_code
                == 422
            )
            assert (
                client.post(
                    "/api/workbench/track-b",
                    json={"user_id": DEFAULT_USER_ID, "domain": "finance", "question": "   "},
                ).status_code
                == 422
            )
            assert (
                client.post("/api/tts/preview", json={"text": "   ", "lang": "en"}).status_code
                == 422
            )
            assert (
                client.post(
                    "/api/ingest/pdf",
                    files={"file": ("bad.pdf", b"<html>bad</html>", "application/pdf")},
                    data={"user_id": DEFAULT_USER_ID},
                ).status_code
                == 422
            )
            assert (
                client.post(
                    "/api/pipelines/run-ingest",
                    json={"user_id": DEFAULT_USER_ID, "max_l2": 0},
                ).status_code
                == 422
            )

            # Media 403 even on non-existent cross-user key
            assert (
                client.get(
                    f"/api/media/users/{alt_uid}/bundles/missing/narration.opus",
                    params={"user_id": DEFAULT_USER_ID},
                ).status_code
                == 403
            )

            # Ingest tri_relay + delete_article lifecycle
            ing = client.post(
                "/api/ingest/url",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://www.boj.or.jp/test-delete",
                    "lang": "tri_relay",
                    "domain": "finance",
                },
            )
            assert ing.status_code == 200
            aid = ing.json()["article"]["id"]

            assert (
                client.delete(
                    f"/api/articles/{aid}", params={"user_id": alt_uid}
                ).status_code
                == 404
            )
            del_ok = client.delete(
                f"/api/articles/{aid}", params={"user_id": DEFAULT_USER_ID}
            )
            assert del_ok.status_code == 200 and del_ok.json() == {"deleted": True}
            assert (
                client.delete(
                    f"/api/articles/{aid}", params={"user_id": DEFAULT_USER_ID}
                ).status_code
                == 404
            )
    finally:
        db.close()
