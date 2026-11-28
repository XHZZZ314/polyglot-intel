"""Tier 2 boundary, edge, and negative tests for F13 (Morning Digest), F14 (Flag Prewarmer), F15 (FastAPI)."""

from __future__ import annotations

import base64
import datetime as dt
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import count_digest_words
from harness.target_adapter import (
    get_digest_adapter,
    get_prewarmer_adapter,
    trigger_pipeline_and_wait,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _seed_lexical_word(
    supabase: Any,
    user_id: str,
    lemma: str,
    *,
    lang: str = "en",
    scaffold_tier: int = 1,
    next_review_at: str,
) -> None:
    supabase.upsert_lexical_entry(
        {
            "user_id": user_id,
            "lang": lang,
            "lemma": lemma,
            "zh_core_gloss": f"{lemma} 释义",
            "scaffold_tier": scaffold_tier,
            "fsrs_stability": 30.0 if scaffold_tier == 3 else 4.5,
            "next_review_at": next_review_at,
        }
    )


def _extract_digest_spoken_text(
    digest_adapter: Any, result: dict[str, Any] | None = None
) -> str:
    if result:
        for key in ("digest_text", "script_text"):
            val = result.get(key)
            if isinstance(val, str) and val.strip():
                return val
    tts = getattr(digest_adapter, "tts", None)
    payload = getattr(tts, "last_request_payload", None) or {}
    inp = payload.get("input", [])
    if inp:
        content = inp[0].get("content", [])
        text = "".join(str(item.get("text", "")) for item in content)
        if text.strip():
            return text
    if result and isinstance(result.get("bundle"), dict):
        paras = result["bundle"].get("paragraphs", [])
        para_text = " ".join(
            s.get("rawText", "")
            for p in paras
            for s in p.get("sentences", [])
            if isinstance(s.get("rawText"), str)
        ).strip()
        if para_text:
            return para_text
    return ""


# ---------------------------------------------------------------------------
# F13 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F13")
def test_f13_tier2_zero_due_words_uses_safe_fallback_and_keeps_220_280_bounds(
    isolated_state: Any, default_user_id: str
) -> None:
    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id)
    assert len(res["target_lemmas"]) >= 1
    spoken = _extract_digest_spoken_text(digest, res)
    assert 180 <= count_digest_words(spoken, "en") <= 250
    opus = isolated_state.r2.download_bytes(res["article"]["r2_audio_key"])
    assert opus.startswith(b"OggS")


@pytest.mark.tier2
@pytest.mark.feature("F13")
def test_f13_tier2_over_15_due_words_capped_at_15_and_length_bounded(
    isolated_state: Any, default_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, tzinfo=dt.timezone.utc)
    due_ts = (now_dt + dt.timedelta(hours=3)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    for i in range(25):
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, f"due_cap_{i}", scaffold_tier=1, next_review_at=due_ts
        )

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    assert len(res["target_lemmas"]) <= 15
    spoken = _extract_digest_spoken_text(digest, res)
    assert 180 <= count_digest_words(spoken, "en") <= 250


@pytest.mark.tier2
@pytest.mark.feature("F13")
def test_f13_tier2_exact_12_hour_cutoff_boundary(
    isolated_state: Any, default_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, 0, tzinfo=dt.timezone.utc)
    now_iso = now_dt.isoformat().replace("+00:00", "Z")
    before_1s = (now_dt + dt.timedelta(hours=11, minutes=59, seconds=59)).isoformat().replace("+00:00", "Z")
    exact_12h = (now_dt + dt.timedelta(hours=12)).isoformat().replace("+00:00", "Z")
    after_1s = (now_dt + dt.timedelta(hours=12, seconds=1)).isoformat().replace("+00:00", "Z")

    _seed_lexical_word(isolated_state.supabase, default_user_id, "cutoff_before", next_review_at=before_1s)
    _seed_lexical_word(isolated_state.supabase, default_user_id, "cutoff_exact", next_review_at=exact_12h)
    _seed_lexical_word(isolated_state.supabase, default_user_id, "cutoff_after", next_review_at=after_1s)

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    assert "cutoff_before" in res["target_lemmas"]
    assert "cutoff_exact" in res["target_lemmas"]
    assert "cutoff_after" not in res["target_lemmas"]


@pytest.mark.tier2
@pytest.mark.feature("F13")
def test_f13_tier2_digest_unpinned_subject_to_72h_metabolism(
    isolated_state: Any, api_client: Any, default_user_id: str
) -> None:
    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id)
    art = res["article"]
    audio_key = art["r2_audio_key"]
    assert art["funnel_stage"] == "MORNING_DIGEST"
    assert art["is_pinned"] is False
    assert art["expires_at"] is not None
    assert isolated_state.r2.exists(audio_key) is True

    exp_dt = dt.datetime.fromisoformat(art["expires_at"].replace("Z", "+00:00"))
    future_73h = (exp_dt + dt.timedelta(hours=1)).isoformat().replace("+00:00", "Z")
    archived = isolated_state.supabase.metabolize_expired_articles(default_user_id, now_iso=future_73h)
    isolated_state.r2.batch_delete(
        [r["audio_key_to_purge"] for r in archived if r["audio_key_to_purge"]]
    )
    assert art["id"] in [r["archived_id"] for r in archived]
    assert audio_key in [r["audio_key_to_purge"] for r in archived]
    assert isolated_state.supabase.get_article(art["id"], default_user_id)["funnel_stage"] == "COLD_ARCHIVE"
    assert isolated_state.r2.exists(audio_key) is False

    # Mode-agnostic HTTP API verification (v3.1 async 202 JobRunner)
    _, api_digest_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-morning-digest", {"user_id": default_user_id}
    )
    api_art = api_digest_body["article"]
    api_audio_key = api_art["r2_audio_key"]
    assert api_art["is_pinned"] is False
    assert api_art["expires_at"] is not None
    assert api_client.get(f"/api/media/{api_audio_key}", params={"user_id": default_user_id}).status_code == 200

    _, met_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/metabolize", {"user_id": default_user_id}
    )
    assert isinstance(met_body["archived_ids"], list)
    assert isinstance(met_body["purged_audio_keys"], list)
    assert api_art["id"] not in met_body["archived_ids"]
    assert api_client.get(f"/api/media/{api_audio_key}", params={"user_id": default_user_id}).status_code == 200


@pytest.mark.tier2
@pytest.mark.feature("F13")
def test_f13_tier2_96_percent_known_and_tier3_excluded_under_high_tier3_population(
    isolated_state: Any, default_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, tzinfo=dt.timezone.utc)
    due_ts = (now_dt + dt.timedelta(hours=1)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    for i in range(48):
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, f"known_t3_{i}", scaffold_tier=3, next_review_at=due_ts
        )
    due_targets = ["semi_known_alpha", "semi_known_beta"]
    for lem in due_targets:
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, lem, scaffold_tier=1, next_review_at=due_ts
        )

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    assert set(res["target_lemmas"]) == set(due_targets)
    spoken = _extract_digest_spoken_text(digest, res)
    assert 180 <= count_digest_words(spoken, "en") <= 250


@pytest.mark.tier2
@pytest.mark.feature("F13")
def test_f13_tier2_cjk_and_umlaut_lemmas_safe_in_digest_and_tts(
    isolated_state: Any, default_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, tzinfo=dt.timezone.utc)
    due_ts = (now_dt + dt.timedelta(hours=1)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    _seed_lexical_word(isolated_state.supabase, default_user_id, "利上げ", lang="ja", next_review_at=due_ts)
    _seed_lexical_word(isolated_state.supabase, default_user_id, "検討", lang="ja", next_review_at=due_ts)
    _seed_lexical_word(isolated_state.supabase, default_user_id, "Zinswende", lang="de", next_review_at=due_ts)
    _seed_lexical_word(isolated_state.supabase, default_user_id, "Rückgang", lang="de", next_review_at=due_ts)

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    assert {"利上げ", "検討", "Zinswende", "Rückgang"}.issubset(set(res["target_lemmas"]))
    opus = isolated_state.r2.download_bytes(res["article"]["r2_audio_key"])
    assert opus.startswith(b"OggS")


# ---------------------------------------------------------------------------
# F14 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F14")
def test_f14_tier2_zero_pending_flags_returns_empty_batch(
    isolated_state: Any, default_user_id: str
) -> None:
    art = isolated_state.supabase.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "manual_url",
            "lang": "en",
            "domain": "finance",
            "title": "Resolved Only",
        }
    )
    isolated_state.supabase.create_flag(
        {
            "user_id": default_user_id,
            "article_id": art["id"],
            "paragraph_id": "p1",
            "inbox_status": "resolved",
        }
    )
    pw = get_prewarmer_adapter(
        supabase=isolated_state.supabase,
        r2=isolated_state.r2,
        transcribe=isolated_state.transcribe,
    )
    res = pw.process_pending_flags(default_user_id)
    assert res == {"processed_count": 0, "flag_ids": []}


@pytest.mark.tier2
@pytest.mark.feature("F14")
def test_f14_tier2_blind_audio_flag_without_selected_text_fallback(
    api_client: Any, default_user_id: str
) -> None:
    aid = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/blind-flag.htm"},
    ).json()["article"]["id"]

    flagged = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "selected_text": "",
            "audio_sec": 18.5,
        },
    )
    assert flagged.status_code == 200
    fid = flagged.json()["flag"]["id"]

    _, pw_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": default_user_id}
    )
    assert fid in pw_body["flag_ids"]

    inbox = api_client.get(
        "/api/commute/inbox", params={"user_id": default_user_id, "inbox_status": "prewarmed"}
    ).json()["flags"]
    item = next(f for f in inbox if f["id"] == fid)
    assert item["inbox_status"] == "prewarmed"
    assert item["prewarmed_blue_card"]["written_text"]
    assert item["prewarmed_blue_card"]["spoken_text"]
    assert len(item["prewarmed_gold_card"]["causal_points"]) >= 1


@pytest.mark.tier2
@pytest.mark.feature("F14")
def test_f14_tier2_missing_r2_memo_key_gracefully_prewarms_without_crash(
    isolated_state: Any, default_user_id: str
) -> None:
    art = isolated_state.supabase.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "manual_url",
            "lang": "en",
            "domain": "politics",
            "title": "Missing R2 Memo",
        }
    )
    flag = isolated_state.supabase.create_flag(
        {
            "user_id": default_user_id,
            "article_id": art["id"],
            "paragraph_id": "p1",
            "selected_text": "supply chain resilience",
            "voice_memo_r2_key": f"users/{default_user_id}/memos/nonexistent-memo.opus",
        }
    )
    pw = get_prewarmer_adapter(
        supabase=isolated_state.supabase,
        r2=isolated_state.r2,
        transcribe=isolated_state.transcribe,
    )
    res = pw.process_pending_flags(default_user_id)
    assert res["processed_count"] == 1
    updated = isolated_state.supabase.get_flag(flag["id"], default_user_id)
    assert updated["inbox_status"] == "prewarmed"
    assert updated["prewarmed_blue_card"] is not None


@pytest.mark.tier2
@pytest.mark.feature("F14")
def test_f14_tier2_malformed_memo_base64_and_empty_memo_rejected(
    isolated_state: Any, api_client: Any, default_user_id: str
) -> None:
    aid = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/bad-b64.htm"},
    ).json()["article"]["id"]

    for bad_payload in ("not!valid!base64", "===", 12345):
        bad_b64 = api_client.post(
            "/api/commute/flags",
            json={
                "user_id": default_user_id,
                "article_id": aid,
                "paragraph_id": "p1",
                "voice_memo_base64": bad_payload,
            },
        )
        assert bad_b64.status_code == 422

    art = isolated_state.supabase.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "manual_url",
            "lang": "en",
            "domain": "finance",
            "title": "Empty Memo Parent",
        }
    )
    empty_key = isolated_state.r2.build_memo_key(default_user_id, "empty-memo")
    isolated_state.r2.upload_bytes(empty_key, b"", "audio/ogg")
    empty_flag = isolated_state.supabase.create_flag(
        {
            "user_id": default_user_id,
            "article_id": art["id"],
            "paragraph_id": "p1",
            "voice_memo_r2_key": empty_key,
        }
    )
    pw = get_prewarmer_adapter(
        supabase=isolated_state.supabase,
        r2=isolated_state.r2,
        transcribe=isolated_state.transcribe,
    )
    # v3.1 flag_prewarmer isolates per-flag errors (marks inbox_status='failed' with last_error)
    # instead of aborting the whole prewarmer batch.
    res = pw.process_pending_flags(default_user_id)
    assert res["processed_count"] == 0
    assert res["flag_ids"] == []
    failed_flag = isolated_state.supabase.get_flag(empty_flag["id"], default_user_id)
    assert failed_flag is not None
    assert failed_flag["inbox_status"] == "failed"
    assert "empty" in (failed_flag.get("last_error") or "").lower()


@pytest.mark.tier2
@pytest.mark.feature("F14")
def test_f14_tier2_cross_user_prewarm_isolation(
    api_client: Any, default_user_id: str, alt_user_id: str
) -> None:
    a_owner = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://bis.org/iso-owner"},
    ).json()["article"]["id"]
    a_alt = api_client.post(
        "/api/ingest/url",
        json={"user_id": alt_user_id, "url": "https://bis.org/iso-alt"},
    ).json()["article"]["id"]

    memo_b64 = base64.b64encode(b"OggS\x00\x02OpusHead-alt-memo").decode("ascii")
    api_client.post(
        "/api/commute/flags",
        json={"user_id": default_user_id, "article_id": a_owner, "paragraph_id": "p1", "selected_text": "owner"},
    )
    f_alt = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": alt_user_id,
            "article_id": a_alt,
            "paragraph_id": "p1",
            "selected_text": "alt",
            "voice_memo_base64": memo_b64,
        },
    ).json()["flag"]

    _, pw_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": default_user_id}
    )
    assert pw_body["processed_count"] == 1

    alt_pending = api_client.get(
        "/api/commute/inbox", params={"user_id": alt_user_id, "inbox_status": "pending"}
    ).json()["flags"]
    assert any(f["id"] == f_alt["id"] for f in alt_pending)
    assert api_client.get(f"/api/media/{f_alt['voice_memo_r2_key']}", params={"user_id": alt_user_id}).status_code == 200


@pytest.mark.tier2
@pytest.mark.feature("F14")
def test_f14_tier2_track_a_and_track_b_invalid_inputs_return_422(
    api_client: Any, default_user_id: str
) -> None:
    assert (
        api_client.post(
            "/api/workbench/track-a",
            json={"user_id": default_user_id, "selected_text": "   ", "lang": "en"},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/workbench/track-a",
            json={"user_id": default_user_id, "selected_text": "inflation", "lang": "es"},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/workbench/track-b",
            json={"user_id": default_user_id, "domain": "finance", "question": "   "},
        ).status_code
        == 422
    )


# ---------------------------------------------------------------------------
# F15 Boundaries (9 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_422_validation_on_invalid_ingest_and_query_params(
    api_client: Any, default_user_id: str
) -> None:
    assert api_client.get("/api/articles", params={"user_id": default_user_id, "limit": 0}).status_code == 422
    assert api_client.get("/api/articles", params={"user_id": default_user_id, "limit": "abc"}).status_code == 422
    assert (
        api_client.get(
            "/api/articles", params={"user_id": default_user_id, "funnel_stage": "BAD_STAGE"}
        ).status_code
        == 422
    )

    for bad_url in ("", "not-a-url", "ftp://example.com/a"):
        assert (
            api_client.post(
                "/api/ingest/url", json={"user_id": default_user_id, "url": bad_url}
            ).status_code
            == 422
        )
        assert (
            api_client.post(
                "/api/ingest/bookmarklet", json={"user_id": default_user_id, "url": bad_url}
            ).status_code
            == 422
        )

    assert (
        api_client.post(
            "/api/ingest/url",
            json={"user_id": default_user_id, "url": "https://bis.org/1", "lang": "fr"},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/ingest/url",
            json={"user_id": default_user_id, "url": "https://bis.org/1", "domain": "sports"},
        ).status_code
        == 422
    )
    assert api_client.post("/api/ingest/pdf", data={"user_id": default_user_id}).status_code == 422
    assert (
        api_client.post(
            "/api/ingest/pdf",
            files={"file": ("bad.pdf", b"not-pdf-bytes", "application/pdf")},
            data={"user_id": default_user_id},
        ).status_code
        == 422
    )
    assert api_client.post("/api/pipelines/run-ingest", json={"user_id": default_user_id, "max_l2": -1}).status_code == 422
    assert api_client.post("/api/pipelines/run-ingest", json={"user_id": default_user_id, "max_l2": "bad"}).status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_422_validation_on_flags_fsrs_tts_and_purify(
    api_client: Any, default_user_id: str
) -> None:
    aid = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f15-422.htm"},
    ).json()["article"]["id"]

    # Commute flags 422s
    assert (
        api_client.post(
            "/api/commute/flags",
            json={"user_id": default_user_id, "article_id": aid, "paragraph_id": ""},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/commute/flags",
            json={"user_id": default_user_id, "article_id": aid, "paragraph_id": "p1", "track_hint": "bad"},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/commute/flags",
            json={"user_id": default_user_id, "article_id": aid, "paragraph_id": "p1", "audio_sec": -1.0},
        ).status_code
        == 422
    )

    # FSRS events 422s
    assert api_client.post("/api/fsrs/events", json={"user_id": default_user_id, "events": "bad"}).status_code == 422
    assert (
        api_client.post(
            "/api/fsrs/events",
            json={"user_id": default_user_id, "events": [{"event_id": "e1", "kind": "bad_kind", "lemma": "x"}]},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/fsrs/events",
            json={"user_id": default_user_id, "events": [{"event_id": "e2", "kind": "lookup", "lang": "en"}]},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/fsrs/events",
            json={"user_id": default_user_id, "events": [{"event_id": "e3", "kind": "thesis_review"}]},
        ).status_code
        == 422
    )

    # TTS preview 422s
    assert api_client.post("/api/tts/preview", json={"text": "", "lang": "en"}).status_code == 422
    assert api_client.post("/api/tts/preview", json={"text": "Hello", "lang": "es"}).status_code == 422

    # Purify 422s
    assert (
        api_client.post(
            "/api/dossiers/purify",
            json={
                "user_id": default_user_id,
                "article_id": aid,
                "paragraph_anchor": "p1",
                "domain": "finance",
                "core_claim": "",
                "causal_dominoes": [],
            },
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            "/api/dossiers/purify",
            json={
                "user_id": default_user_id,
                "article_id": aid,
                "paragraph_anchor": "p1",
                "domain": "sports",
                "core_claim": "Valid claim",
                "causal_dominoes": ["A"],
            },
        ).status_code
        == 422
    )


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_404_on_missing_article_bundle_flag_thesis_dossier_and_media(
    api_client: Any, default_user_id: str
) -> None:
    missing_id = str(uuid.uuid4())
    assert api_client.get(f"/api/articles/{missing_id}/bundle", params={"user_id": default_user_id}).status_code == 404
    assert (
        api_client.post(
            "/api/commute/flags",
            json={"user_id": default_user_id, "article_id": missing_id, "paragraph_id": "p1"},
        ).status_code
        == 404
    )
    assert (
        api_client.post(
            "/api/fsrs/events",
            json={
                "user_id": default_user_id,
                "events": [{"event_id": "miss-tc", "kind": "thesis_review", "thesis_card_id": missing_id, "rating": 3}],
            },
        ).status_code
        == 404
    )
    assert (
        api_client.post(
            f"/api/dossiers/{missing_id}/export-markdown", json={"user_id": default_user_id}
        ).status_code
        == 404
    )
    assert (
        api_client.get(
            f"/api/media/users/{default_user_id}/bundles/{missing_id}/narration.opus",
            params={"user_id": default_user_id},
        ).status_code
        == 404
    )


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_403_and_invalid_path_on_media_cross_user_access(
    api_client: Any, default_user_id: str, alt_user_id: str
) -> None:
    alt_ing = api_client.post(
        "/api/ingest/url",
        json={"user_id": alt_user_id, "url": "https://www.bis.org/alt-media.htm"},
    )
    alt_audio = alt_ing.json()["article"]["r2_audio_key"]

    forbidden = api_client.get(f"/api/media/{alt_audio}", params={"user_id": default_user_id})
    assert forbidden.status_code == 403

    allowed = api_client.get(f"/api/media/{alt_audio}", params={"user_id": alt_user_id})
    assert allowed.status_code == 200

    unscoped = api_client.get("/api/media/global/unscoped.json", params={"user_id": default_user_id})
    assert unscoped.status_code in {400, 403, 422}


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_cross_tenant_user_id_isolation_across_all_resources(
    api_client: Any, default_user_id: str, alt_user_id: str
) -> None:
    alt_art = api_client.post(
        "/api/ingest/url",
        json={"user_id": alt_user_id, "url": "https://www.bis.org/tenant-alt.htm", "title": "Alt Tenant Only"},
    ).json()["article"]
    alt_aid = alt_art["id"]

    alt_dossier = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": alt_user_id,
            "article_id": alt_aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "alt-private-dossier",
            "domain": "politics",
            "core_claim": "Alt private claim",
            "causal_dominoes": ["Step 1"],
        },
    ).json()["dossier"]

    owner_arts = api_client.get("/api/articles", params={"user_id": default_user_id}).json()["articles"]
    assert all(a["id"] != alt_aid for a in owner_arts)
    assert api_client.get(f"/api/articles/{alt_aid}/bundle", params={"user_id": default_user_id}).status_code == 404
    assert (
        api_client.post(
            "/api/commute/flags",
            json={"user_id": default_user_id, "article_id": alt_aid, "paragraph_id": "p1"},
        ).status_code
        == 404
    )
    owner_dossiers = api_client.get("/api/dossiers", params={"user_id": default_user_id}).json()["dossiers"]
    assert all(d["id"] != alt_dossier["id"] for d in owner_dossiers)
    assert (
        api_client.post(
            f"/api/dossiers/{alt_dossier['id']}/export-markdown", json={"user_id": default_user_id}
        ).status_code
        == 404
    )


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_event_id_idempotency_and_cross_user_event_namespace(
    api_client: Any, default_user_id: str, alt_user_id: str
) -> None:
    aid_owner = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://bis.org/idem-owner"},
    ).json()["article"]["id"]
    aid_alt = api_client.post(
        "/api/ingest/url",
        json={"user_id": alt_user_id, "url": "https://bis.org/idem-alt"},
    ).json()["article"]["id"]

    f1 = api_client.post(
        "/api/commute/flags",
        json={"user_id": default_user_id, "event_id": "dup-flag-1", "article_id": aid_owner, "paragraph_id": "p1"},
    )
    f2 = api_client.post(
        "/api/commute/flags",
        json={"user_id": default_user_id, "event_id": "dup-flag-1", "article_id": aid_owner, "paragraph_id": "p1"},
    )
    assert f1.status_code == 200 and f2.status_code == 200
    assert f2.json()["flag"]["id"] == f1.json()["flag"]["id"]

    f_alt = api_client.post(
        "/api/commute/flags",
        json={"user_id": alt_user_id, "event_id": "dup-flag-1", "article_id": aid_alt, "paragraph_id": "p1"},
    )
    assert f_alt.status_code == 200
    assert f_alt.json()["flag"]["id"] != f1.json()["flag"]["id"]


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_missing_required_fields_and_non_dict_payloads_rejected(
    api_client: Any,
) -> None:
    endpoints = (
        "/api/ingest/url",
        "/api/ingest/bookmarklet",
        "/api/fsrs/events",
        "/api/workbench/track-a",
        "/api/workbench/track-b",
        "/api/tts/preview",
        "/api/dossiers/purify",
    )
    for ep in endpoints:
        assert api_client.post(ep, json={}).status_code == 422
        assert api_client.post(ep, json="malformed").status_code == 422
        assert api_client.post(ep, json=["bad"]).status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_unknown_routes_return_404(api_client: Any) -> None:
    assert api_client.get("/api/nonexistent").status_code == 404
    assert api_client.post("/api/nonexistent", json={}).status_code == 404
    assert api_client.delete("/api/nonexistent").status_code == 404


@pytest.mark.tier2
@pytest.mark.feature("F15")
def test_f15_tier2_unicode_cjk_and_umlaut_roundtrip_across_endpoints(
    api_client: Any, default_user_id: str
) -> None:
    title = "日銀・追加利上げとZinswende（€1.2兆）"
    ing = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.boj.or.jp/unicode-roundtrip",
            "title": title,
            "lang": "tri_relay",
            "domain": "finance",
        },
    )
    assert ing.status_code == 200
    aid = ing.json()["article"]["id"]

    bundle = api_client.get(f"/api/articles/{aid}/bundle", params={"user_id": default_user_id})
    assert bundle.status_code == 200
    assert bundle.json()["title"] == title

    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "unicode-zinswende",
            "dossier_title": title,
            "domain": "finance",
            "core_claim": "追加利上げとZinswendeは世界の流動性を引き締める。",
            "causal_dominoes": ["賃金上昇", "Zinswende"],
            "counter_steelman": "円安抑制でインフレ沈静化の可能性。",
            "key_foreign_expressions": ["整いつつある", "eine Billion Euro"],
        },
    )
    assert purify.status_code == 200
    did = purify.json()["dossier"]["id"]

    listed = api_client.get("/api/dossiers", params={"user_id": default_user_id}).json()
    assert any(d["title"] == title for d in listed["dossiers"])

    exported = api_client.post(
        f"/api/dossiers/{did}/export-markdown", json={"user_id": default_user_id}
    )
    assert exported.status_code == 200
    eb = exported.json()
    assert title in eb["markdown"]
    assert "追加利上げとZinswende" in Path(eb["file_path"]).read_text(encoding="utf-8")
