"""Isolated tests for M3 FastAPI server (F15): all 21 routes, security guards, and compliance."""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
from pathlib import Path
import uuid

from fastapi.testclient import TestClient

from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from providers.storage_r2 import LocalR2Store, build_bundle_json_key
from providers.transcribe_provider import TranscribeProvider
from providers.tts_provider import TTSProvider, encode_audio_segments_to_opus, generate_synthetic_wav
from schemas import (
    DashboardMetricsResponse,
    DossierPurifyResponse,
    DossierRow,
    ExportMarkdownResponse,
    StudyArticleRow,
    StudyBundle,
    ThesisCardRow,
    TrackAResponse,
    TrackBResponse,
)
from server import create_app


def _make_test_env(tmp_path: Path):
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
        vault_export_dir=str(tmp_path / "vault_export"),
    )
    db = OfflineSupabaseStore(db_path=tmp_path / "server.db")
    r2 = LocalR2Store(tmp_path / "r2")
    tts = TTSProvider(settings=cfg, backend="offline")
    transcribe = TranscribeProvider(settings=cfg)

    async def fake_feed_fetcher(sub):
        return f"""<?xml version="1.0"?>
        <rss version="2.0"><channel><title>{sub.name}</title>
        <item>
          <title>{sub.lang.upper()} Central Bank Liquidity Brief</title>
          <link>https://example.com/{sub.lang}/{sub.domain}/1</link>
          <description>Central bank liquidity and yield curve normalization shape risk premia.</description>
        </item></channel></rss>"""

    wav_path = generate_synthetic_wav(tmp_path / "sample.wav", duration_sec=0.6)
    opus_path = tmp_path / "sample.opus"
    encode_audio_segments_to_opus([wav_path], opus_path)
    opus_bytes = opus_path.read_bytes()

    async def fake_audio_fetcher(_url: str) -> bytes:
        return opus_bytes

    app = create_app(
        settings=cfg,
        db=db,
        r2=r2,
        tts=tts,
        transcribe=transcribe,
        feed_fetcher=fake_feed_fetcher,
        audio_fetcher=fake_audio_fetcher,
    )
    return cfg, db, r2, opus_bytes, app


def _poll_job_until_done(client: TestClient, job_id: str, *, timeout_sec: float = 10.0) -> dict:
    import time

    deadline = time.monotonic() + timeout_sec
    last: dict = {}
    while time.monotonic() < deadline:
        resp = client.get(f"/api/jobs/{job_id}?user_id={DEFAULT_USER_ID}")
        assert resp.status_code == 200
        last = resp.json()
        if last["status"] in ("succeeded", "failed", "aborted"):
            return last
        time.sleep(0.02)
    raise AssertionError(f"Job {job_id} did not finish within {timeout_sec}s: {last}")


def test_f15_no_forbidden_personal_phase_routes(tmp_path: Path) -> None:
    _, db, _, _, app = _make_test_env(tmp_path)
    try:
        paths = {getattr(route, "path", "") for route in app.routes}
        forbidden_fragments = ("/auth", "/login", "/signup", "/register", "/billing", "/stripe", "/plaza")
        for path in paths:
            low = path.lower()
            assert not any(frag in low for frag in forbidden_fragments), f"Forbidden route: {path}"
    finally:
        db.close()


def test_f15_all_21_endpoints_happy_paths_and_empty_metrics(tmp_path: Path) -> None:
    cfg, db, r2, opus_bytes, app = _make_test_env(tmp_path)
    try:
        with TestClient(app) as client:
            # 1. GET /health
            r = client.get("/health")
            assert r.status_code == 200
            assert r.json()["cpu_only"] is True
            assert r.json()["mode"] == "offline"

            # 20. GET /api/dashboard/metrics on empty DB
            r = client.get(f"/api/dashboard/metrics?user_id={DEFAULT_USER_ID}")
            assert r.status_code == 200
            metrics_empty = DashboardMetricsResponse.model_validate(r.json())
            assert metrics_empty.transfer_audit.total_lemmas == 0
            assert metrics_empty.kana_phonics_matrix.total_kana == 92
            assert metrics_empty.kana_phonics_matrix.total_phonemes == 24

            # 4. POST /api/ingest/url
            r = client.post(
                "/api/ingest/url",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://example.com/finance/note-1",
                    "domain": "finance",
                    "lang": "en",
                    "title": "Yield Curve Normalization Note",
                },
            )
            assert r.status_code == 200
            art_id = r.json()["article"]["id"]
            assert r.json()["article"]["is_pinned"] is True
            assert r.json()["article"]["expires_at"] is None
            StudyBundle.model_validate(r.json()["bundle"])

            # 5. POST /api/ingest/bookmarklet
            r = client.post(
                "/api/ingest/bookmarklet",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://example.com/clipped",
                    "title": "Clipped Macro Note",
                    "content_text": "Tighter overnight repo liquidity widens Treasury tail risk.",
                    "domain": "finance",
                    "lang": "en",
                },
            )
            assert r.status_code == 200
            assert r.json()["article"]["ingest_origin"] == "bookmarklet"
            assert r.json()["article"]["is_pinned"] is True

            # 6. POST /api/ingest/pdf
            pdf_bytes = (
                b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
                b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
                b"3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n"
                b"4 0 obj << /Length 44 >> stream\n"
                b"BT /F1 12 Tf 72 720 Td (Sparse KV Cache Note) Tj ET\n"
                b"endstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"
            )
            r = client.post(
                "/api/ingest/pdf",
                files={"file": ("note.pdf", pdf_bytes, "application/pdf")},
                data={"user_id": DEFAULT_USER_ID, "domain": "ai", "title": "Sparse KV Note"},
            )
            assert r.status_code == 200
            assert r.json()["article"]["ingest_origin"] == "manual_pdf"
            assert r.json()["article"]["is_pinned"] is True

            # 2. GET /api/articles
            r = client.get(f"/api/articles?user_id={DEFAULT_USER_ID}&funnel_stage=L2_BUNDLE")
            assert r.status_code == 200
            assert len(r.json()["articles"]) >= 3

            # 3. GET /api/articles/{article_id}/bundle
            r = client.get(f"/api/articles/{art_id}/bundle?user_id={DEFAULT_USER_ID}")
            assert r.status_code == 200
            bundle = StudyBundle.model_validate(r.json())
            assert bundle.articleId == art_id

            # 21. GET /api/media/{r2_key}
            audio_key = bundle.audioTrack.r2Key
            r = client.get(f"/api/media/{audio_key}")
            assert r.status_code == 200
            assert r.headers["content-type"].startswith("audio/ogg")
            assert r.content.startswith(b"OggS")

            # 7. POST /api/pipelines/run-ingest (202 Accepted + job_id via JobRunner)
            r = client.post("/api/pipelines/run-ingest", json={"user_id": DEFAULT_USER_ID, "max_l2": 2})
            assert r.status_code == 202
            ingest_job = _poll_job_until_done(client, r.json()["job_id"])
            assert ingest_job["status"] == "succeeded"
            assert ingest_job["result_json"]["l0_count"] >= 1
            assert ingest_job["result_json"]["l2_count"] <= 2

            # 8. POST /api/pipelines/run-morning-digest (202 Accepted + job_id)
            r = client.post("/api/pipelines/run-morning-digest", json={"user_id": DEFAULT_USER_ID})
            assert r.status_code == 202
            digest_job = _poll_job_until_done(client, r.json()["job_id"])
            assert digest_job["status"] == "succeeded"
            assert digest_job["result_json"]["article"]["funnel_stage"] == "MORNING_DIGEST"

            # 12. POST /api/commute/flags (with voice_memo_base64 & idempotent event_id)
            b64_memo = base64.b64encode(opus_bytes).decode("ascii")
            flag_req = {
                "user_id": DEFAULT_USER_ID,
                "event_id": "evt-flag-1",
                "article_id": art_id,
                "paragraph_id": "p1",
                "sentence_id": "p1_s1",
                "selected_text": "Yield curve normalization",
                "audio_sec": 3.5,
                "track_hint": "both",
                "voice_memo_base64": b64_memo,
            }
            r1 = client.post("/api/commute/flags", json=flag_req)
            r2_replay = client.post("/api/commute/flags", json=flag_req)
            assert r1.status_code == 200
            assert r2_replay.status_code == 200
            assert r1.json()["flag"]["id"] == r2_replay.json()["flag"]["id"]
            assert r1.json()["flag"]["voice_memo_r2_key"] is not None

            # 11. GET /api/commute/inbox (pending)
            r = client.get(f"/api/commute/inbox?user_id={DEFAULT_USER_ID}&inbox_status=pending")
            assert r.status_code == 200
            assert len(r.json()["flags"]) == 1

            # 9. POST /api/pipelines/run-flag-prewarmer (202 Accepted + job_id)
            r = client.post("/api/pipelines/run-flag-prewarmer", json={"user_id": DEFAULT_USER_ID})
            assert r.status_code == 202
            prewarm_job = _poll_job_until_done(client, r.json()["job_id"])
            assert prewarm_job["status"] == "succeeded"
            assert prewarm_job["result_json"]["processed_count"] == 1

            # 10. POST /api/pipelines/metabolize (202 Accepted + job_id)
            past_exp = datetime.now(timezone.utc) - timedelta(hours=2)
            expired_id = str(uuid.uuid4())
            expired_audio_key = f"users/{DEFAULT_USER_ID}/bundles/2026-11-24/{expired_id}.opus"
            r2.put_bytes(expired_audio_key, opus_bytes, content_type="audio/ogg")
            db.upsert_article(
                StudyArticleRow(
                    id=expired_id,
                    user_id=DEFAULT_USER_ID,
                    funnel_stage="L2_BUNDLE",
                    ingest_origin="auto_feed",
                    lang="en",
                    domain="finance",
                    title="Expired Auto Feed",
                    r2_audio_key=expired_audio_key,
                    is_pinned=False,
                    read_status="unread",
                    expires_at=past_exp,
                )
            )
            r = client.post("/api/pipelines/metabolize", json={"user_id": DEFAULT_USER_ID})
            assert r.status_code == 202
            metab_job = _poll_job_until_done(client, r.json()["job_id"])
            assert metab_job["status"] == "succeeded"
            assert expired_id in metab_job["result_json"]["archived_ids"]
            assert expired_audio_key in metab_job["result_json"]["purged_audio_keys"]
            assert not r2.exists(expired_audio_key)

            # 13. POST /api/fsrs/events (+ duplicate replay)
            fsrs_body = {
                "user_id": DEFAULT_USER_ID,
                "events": [
                    {
                        "event_id": "fsrs-evt-1",
                        "kind": "lookup",
                        "lang": "en",
                        "lemma": "entrench",
                    }
                ],
            }
            r = client.post("/api/fsrs/events", json=fsrs_body)
            assert r.status_code == 200
            assert r.json()["applied"] == 1
            r_dup = client.post("/api/fsrs/events", json=fsrs_body)
            assert r_dup.status_code == 200
            assert r_dup.json()["skipped_duplicates"] == 1

            # 14. POST /api/workbench/track-a
            r = client.post(
                "/api/workbench/track-a",
                json={"user_id": DEFAULT_USER_ID, "selected_text": "entrench inflation", "lang": "en"},
            )
            assert r.status_code == 200
            TrackAResponse.model_validate(r.json())

            # 15. POST /api/workbench/track-b
            r = client.post(
                "/api/workbench/track-b",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "domain": "finance",
                    "question": "Trace liquidity transmission",
                },
            )
            assert r.status_code == 200
            TrackBResponse.model_validate(r.json())

            # 16. POST /api/tts/preview
            r = client.post(
                "/api/tts/preview",
                json={"text": "Treasury yields climbed.", "lang": "en"},
            )
            assert r.status_code == 200
            assert r.json()["mime_type"] == "audio/ogg"
            assert base64.b64decode(r.json()["audio_base64"]).startswith(b"OggS")

            # 18. POST /api/dossiers/purify (including PurifyModal minimal lemmas=[{"lemma": ...}])
            r = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "yen-carry-unwind",
                    "dossier_title": "Yen Carry Trade Unwind",
                    "domain": "finance",
                    "core_claim": "Higher JGB yields tighten global dollar liquidity.",
                    "causal_dominoes": ["JGB yields rise", "Carry unwinds"],
                    "counter_steelman": "Fed cuts offset funding squeeze.",
                    "key_foreign_expressions": ["entrench inflation"],
                    "lemmas": [{"lemma": "tighten"}],
                },
            )
            assert r.status_code == 200
            purified = DossierPurifyResponse.model_validate(r.json())
            assert purified.lexical_updates[0].lemma == "tighten"
            assert purified.lexical_updates[0].zh_core_gloss == "(待补充)"
            dossier_id = purified.dossier.id

            # 17. GET /api/dossiers
            r = client.get(f"/api/dossiers?user_id={DEFAULT_USER_ID}")
            assert r.status_code == 200
            assert len(r.json()["dossiers"]) == 1
            assert len(r.json()["thesis_cards"]) == 1

            # 19. POST /api/dossiers/{dossier_id}/export-markdown
            r = client.post(
                f"/api/dossiers/{dossier_id}/export-markdown",
                json={"user_id": DEFAULT_USER_ID},
            )
            assert r.status_code == 200
            exp = ExportMarkdownResponse.model_validate(r.json())
            exp_path = Path(exp.file_path).resolve()
            assert exp_path.is_relative_to(cfg.resolved_vault_export_dir.resolve())
            assert exp_path.is_file()
            assert "[[yen-carry-unwind]]" in exp.markdown
            assert f"[[{art_id}#p1]]" in exp.markdown
            assert "[[entrench inflation]]" in exp.markdown

            # Updated thesis_card has exported_md_at populated
            dossiers_after = client.get(f"/api/dossiers?user_id={DEFAULT_USER_ID}").json()
            assert dossiers_after["thesis_cards"][0]["exported_md_at"] is not None

            # 20 (populated). GET /api/dashboard/metrics
            r = client.get(f"/api/dashboard/metrics?user_id={DEFAULT_USER_ID}")
            assert r.status_code == 200
            metrics_pop = DashboardMetricsResponse.model_validate(r.json())
            assert metrics_pop.transfer_audit.total_lemmas >= 2
    finally:
        db.close()


def test_f15_security_guards_path_traversal_400_404_422(tmp_path: Path) -> None:
    cfg, db, _, _, app = _make_test_env(tmp_path)
    try:
        db.ensure_default_profile()
        # Insert dossier with adversarial traversal slug directly into DB
        adv_dossier_id = str(uuid.uuid4())
        db.upsert_dossier(
            DossierRow(
                id=adv_dossier_id,
                user_id=DEFAULT_USER_ID,
                slug="../../outside_escape",
                title="Adversarial Traversal Slug",
                domain="finance",
            )
        )
        db.upsert_thesis_card(
            ThesisCardRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                dossier_id=adv_dossier_id,
                core_claim="Containment must hold",
            )
        )

        with TestClient(app) as client:
            # Invalid UUID query param -> 422
            assert client.get("/api/articles?user_id=not-a-uuid").status_code == 422
            assert client.get("/api/dashboard/metrics?user_id=123").status_code == 422

            # Missing article / dossier -> 404
            missing_id = str(uuid.uuid4())
            assert client.get(f"/api/articles/{missing_id}/bundle").status_code == 404
            assert client.post(f"/api/dossiers/{missing_id}/export-markdown").status_code == 404

            # GET /api/media traversal & bad prefixes -> 400; missing valid key -> 404
            assert client.get("/api/media/public/secret.json").status_code == 400
            assert client.get("/api/media/users/../secret.txt").status_code == 400
            assert client.get("/api/media/users/a/..%2Fsecret.txt").status_code == 400
            assert (
                client.get(
                    f"/api/media/{build_bundle_json_key(DEFAULT_USER_ID, missing_id)}"
                ).status_code
                == 404
            )

            # export-markdown adversarial slug must stay strictly inside vault_export_dir
            r_exp = client.post(f"/api/dossiers/{adv_dossier_id}/export-markdown")
            assert r_exp.status_code == 200
            exported_path = Path(r_exp.json()["file_path"]).resolve()
            vault_dir = cfg.resolved_vault_export_dir.resolve()
            assert exported_path.is_relative_to(vault_dir)
            assert ".." not in exported_path.name
            assert not (tmp_path / "outside_escape.md").exists()
    finally:
        db.close()


def test_f15_commute_flag_idempotent_replay_after_prewarm_does_not_recreate_r2_memo(
    tmp_path: Path,
) -> None:
    _, db, r2, opus_bytes, app = _make_test_env(tmp_path)
    try:
        with TestClient(app) as client:
            ingest_res = client.post(
                "/api/ingest/url",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://example.com/finance/replay-test",
                    "domain": "finance",
                    "lang": "en",
                    "title": "Idempotent Replay Test Article",
                },
            )
            assert ingest_res.status_code == 200
            art_id = ingest_res.json()["article"]["id"]

            b64_memo = base64.b64encode(opus_bytes).decode("ascii")
            flag_req = {
                "user_id": DEFAULT_USER_ID,
                "event_id": "evt-replay-after-prewarm",
                "article_id": art_id,
                "paragraph_id": "p1",
                "sentence_id": "p1_s1",
                "selected_text": "Liquidity depth",
                "audio_sec": 2.0,
                "track_hint": "both",
                "voice_memo_base64": b64_memo,
            }
            r1 = client.post("/api/commute/flags", json=flag_req)
            assert r1.status_code == 200
            memo_key = r1.json()["flag"]["voice_memo_r2_key"]
            assert memo_key is not None
            assert r2.exists(memo_key)

            # Prewarm transcribes & deletes the memo from R2 (202 Accepted -> poll job)
            prewarm_res = client.post(
                "/api/pipelines/run-flag-prewarmer",
                json={"user_id": DEFAULT_USER_ID},
            )
            assert prewarm_res.status_code == 202
            prewarm_job = _poll_job_until_done(client, prewarm_res.json()["job_id"])
            assert prewarm_job["status"] == "succeeded"
            assert prewarm_job["result_json"]["processed_count"] == 1
            assert not r2.exists(memo_key)

            # Replaying the exact same event_id + voice_memo_base64 must NOT re-write R2
            r_replay = client.post("/api/commute/flags", json=flag_req)
            assert r_replay.status_code == 200
            replayed_flag = r_replay.json()["flag"]
            assert replayed_flag["id"] == r1.json()["flag"]["id"]
            assert replayed_flag["inbox_status"] == "prewarmed"
            assert replayed_flag["voice_memo_r2_key"] is None
            assert not r2.exists(memo_key)
    finally:
        db.close()
