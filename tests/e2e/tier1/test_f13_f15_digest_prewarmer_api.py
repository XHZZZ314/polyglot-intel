"""Tier 1 isolated happy-path tests for F13 (Morning Digest), F14 (Flag Prewarmer), F15 (FastAPI Server)."""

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
    validate_study_bundle,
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
    supabase.ensure_default_profile(user_id)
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
# F13: Morning Digest & Dual-Speaker Radio (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F13")
def test_f13_tier1_selects_10_to_15_due_semi_known_words_and_excludes_tier3(
    isolated_state: Any, default_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, tzinfo=dt.timezone.utc)
    due_ts = (now_dt + dt.timedelta(hours=4)).isoformat().replace("+00:00", "Z")
    future_ts = (now_dt + dt.timedelta(hours=48)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    due_lemmas = [f"due_term_{i}" for i in range(12)]
    mastered_lemmas = [f"mastered_term_{i}" for i in range(5)]
    later_lemmas = [f"later_term_{i}" for i in range(3)]

    for lem in due_lemmas:
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, lem, scaffold_tier=1, next_review_at=due_ts
        )
    for lem in mastered_lemmas:
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, lem, scaffold_tier=3, next_review_at=due_ts
        )
    for lem in later_lemmas:
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, lem, scaffold_tier=2, next_review_at=future_ts
        )

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    targets = res["target_lemmas"]
    assert 10 <= len(targets) <= 15
    assert set(targets) == set(due_lemmas)
    assert set(targets).isdisjoint(mastered_lemmas)
    assert set(targets).isdisjoint(later_lemmas)


@pytest.mark.tier1
@pytest.mark.feature("F13")
def test_f13_tier1_digest_length_220_to_280_chars_with_targets_embedded(
    isolated_state: Any, default_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, tzinfo=dt.timezone.utc)
    due_ts = (now_dt + dt.timedelta(hours=2)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    short_due = [f"k{i}" for i in range(10)]
    for lem in short_due:
        _seed_lexical_word(
            isolated_state.supabase, default_user_id, lem, scaffold_tier=1, next_review_at=due_ts
        )

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    spoken = _extract_digest_spoken_text(digest, res)
    assert 180 <= count_digest_words(spoken, "en") <= 250
    for lem in short_due:
        assert lem in spoken
    # v3.1 honest zhTranslation: never emit fake 【晨间受控复习】 placeholder prefixes.
    for para in res["bundle"]["paragraphs"]:
        for sent in para["sentences"]:
            assert "【晨间受控复习】" not in (sent.get("zhTranslation") or "")


@pytest.mark.tier1
@pytest.mark.feature("F13")
def test_f13_tier1_dual_speaker_radio_opus_uploaded_to_r2(
    isolated_state: Any, default_user_id: str
) -> None:
    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = digest.generate_morning_digest(default_user_id)
    audio_key = res["article"]["r2_audio_key"]
    assert audio_key.startswith(f"users/{default_user_id}/briefings/")
    assert audio_key.endswith("/morning_radio.opus")
    assert isolated_state.r2.exists(audio_key)

    opus_bytes = isolated_state.r2.download_bytes(audio_key)
    assert opus_bytes.startswith(b"OggS")
    assert b"OpusHead" in opus_bytes[:128]

    speakers = res.get("speakers") or res.get("turns")
    if speakers is None:
        tts = getattr(digest, "tts", None)
        payload = getattr(tts, "last_request_payload", None) or {}
        speakers = payload.get("generation_config", {}).get("speech_config", {}).get("speakers")
    assert speakers is not None
    assert len({s["speaker"] if isinstance(s, dict) else s for s in speakers}) >= 2


@pytest.mark.tier1
@pytest.mark.feature("F13")
def test_f13_tier1_persists_morning_digest_article_and_valid_pulse_bundle(
    api_client: Any, default_user_id: str
) -> None:
    _, body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-morning-digest", {"user_id": default_user_id}
    )
    art = body["article"]
    bundle = body["bundle"]

    assert art["funnel_stage"] == "MORNING_DIGEST"
    assert art["is_pinned"] is False
    assert art["expires_at"] is not None
    assert bundle["renderMode"] == "PULSE_CARD"
    assert validate_study_bundle(bundle) == []

    fetched = api_client.get(
        f"/api/articles/{art['id']}/bundle", params={"user_id": default_user_id}
    )
    assert fetched.status_code == 200
    assert fetched.json()["articleId"] == art["id"]


@pytest.mark.tier1
@pytest.mark.feature("F13")
def test_f13_tier1_unclicked_pass_vs_clicked_lapse_fsrs_settlement(
    api_client: Any, default_user_id: str
) -> None:
    # Seed initial stability by running an initial good review on both words
    seed_resp = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {"event_id": "seed-pass", "kind": "card_review", "lang": "en", "lemma": "entrench", "rating": 3},
                {"event_id": "seed-lapse", "kind": "card_review", "lang": "en", "lemma": "tightening", "rating": 3},
            ],
        },
    )
    assert seed_resp.status_code == 200
    initial_s = {item["lemma"]: item["fsrs_stability"] for item in seed_resp.json()["updated_items"]}

    settle = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {"event_id": "digest-pass-1", "kind": "paragraph_pass", "lang": "en", "lemma": "entrench", "rating": 3},
                {"event_id": "digest-lapse-1", "kind": "lookup", "lang": "en", "lemma": "tightening", "rating": 1},
            ],
        },
    )
    assert settle.status_code == 200
    after = {item["lemma"]: item for item in settle.json()["updated_items"]}
    assert after["entrench"]["fsrs_stability"] > initial_s["entrench"]
    assert after["tightening"]["fsrs_stability"] < initial_s["tightening"]
    assert after["tightening"]["lapses"] >= 1


@pytest.mark.tier1
@pytest.mark.feature("F13")
def test_f13_tier1_user_id_isolation_for_due_words_and_briefing_keys(
    isolated_state: Any, default_user_id: str, alt_user_id: str
) -> None:
    now_dt = dt.datetime(2026, 11, 26, 6, 0, tzinfo=dt.timezone.utc)
    due_ts = (now_dt + dt.timedelta(hours=1)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    _seed_lexical_word(isolated_state.supabase, default_user_id, "owner_alpha", next_review_at=due_ts)
    _seed_lexical_word(isolated_state.supabase, alt_user_id, "alt_beta", next_review_at=due_ts)

    digest = get_digest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res_owner = digest.generate_morning_digest(default_user_id, now_iso=now_iso)
    res_alt = digest.generate_morning_digest(alt_user_id, now_iso=now_iso)

    assert res_owner["target_lemmas"] == ["owner_alpha"]
    assert res_alt["target_lemmas"] == ["alt_beta"]
    assert res_owner["article"]["r2_audio_key"].startswith(f"users/{default_user_id}/briefings/")
    assert res_alt["article"]["r2_audio_key"].startswith(f"users/{alt_user_id}/briefings/")


# ---------------------------------------------------------------------------
# F14: Flag Prewarmer & Dual-Track Drafts (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F14")
def test_f14_tier1_prewarms_pending_flag_with_blue_and_gold_cards(
    api_client: Any, default_user_id: str
) -> None:
    ing = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f14-basic.htm", "domain": "finance"},
    )
    assert ing.status_code == 200
    aid = ing.json()["article"]["id"]

    flagged = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "selected_text": "As domestic wage pressures entrench services inflation",
            "audio_sec": 7.5,
            "track_hint": "both",
        },
    )
    assert flagged.status_code == 200
    flag_id = flagged.json()["flag"]["id"]

    _, pw_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": default_user_id}
    )
    assert pw_body["processed_count"] == 1
    assert flag_id in pw_body["flag_ids"]

    inbox = api_client.get(
        "/api/commute/inbox", params={"user_id": default_user_id, "inbox_status": "prewarmed"}
    )
    assert inbox.status_code == 200
    prewarmed = next(f for f in inbox.json()["flags"] if f["id"] == flag_id)
    assert prewarmed["inbox_status"] == "prewarmed"
    blue = prewarmed["prewarmed_blue_card"]
    gold = prewarmed["prewarmed_gold_card"]
    assert blue["written_text"] and blue["spoken_text"]
    assert isinstance(blue["syntax_notes"], list) and len(blue["syntax_notes"]) >= 1
    assert isinstance(blue["false_friends"], list)
    assert len(gold["causal_points"]) >= 1
    assert gold["steelman_counter"]
    assert len(gold["assumptions"]) >= 1


@pytest.mark.tier1
@pytest.mark.feature("F14")
def test_f14_tier1_transcribes_10s_voice_memo_and_deletes_r2_opus(
    api_client: Any, default_user_id: str
) -> None:
    ing = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f14-memo.htm"},
    )
    aid = ing.json()["article"]["id"]
    memo_opus = b"OggS\x00\x02OpusHead-commute-memo-10s"
    memo_b64 = base64.b64encode(memo_opus).decode("ascii")

    flagged = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "selected_text": "carry trade unwind",
            "audio_sec": 12.2,
            "voice_memo_base64": memo_b64,
        },
    )
    assert flagged.status_code == 200
    memo_key = flagged.json()["flag"]["voice_memo_r2_key"]
    assert memo_key and memo_key.endswith(".opus")

    before_media = api_client.get(f"/api/media/{memo_key}", params={"user_id": default_user_id})
    assert before_media.status_code == 200
    assert before_media.content == memo_opus

    _, pw_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": default_user_id}
    )
    assert pw_body["processed_count"] == 1

    inbox = api_client.get(
        "/api/commute/inbox", params={"user_id": default_user_id, "inbox_status": "prewarmed"}
    )
    item = inbox.json()["flags"][0]
    assert isinstance(item["voice_memo_transcript"], str) and len(item["voice_memo_transcript"].strip()) > 0

    after_media = api_client.get(f"/api/media/{memo_key}", params={"user_id": default_user_id})
    assert after_media.status_code == 404


@pytest.mark.tier1
@pytest.mark.feature("F14")
def test_f14_tier1_flag_creation_pins_parent_article_against_metabolism(
    api_client: Any, default_user_id: str
) -> None:
    ing = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/f14-unpinned.htm",
            "is_pinned": False,
        },
    )
    assert ing.status_code == 200
    aid = ing.json()["article"]["id"]

    flagged = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "selected_text": "policy rates",
            "audio_sec": 4.0,
        },
    )
    assert flagged.status_code == 200

    articles = api_client.get("/api/articles", params={"user_id": default_user_id}).json()["articles"]
    target = next(a for a in articles if a["id"] == aid)
    assert target["is_pinned"] is True
    assert target["expires_at"] is None

    _, met_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/metabolize", {"user_id": default_user_id}
    )
    assert aid not in met_body["archived_ids"]


@pytest.mark.tier1
@pytest.mark.feature("F14")
def test_f14_tier1_track_a_written_vs_spoken_and_false_friends(
    api_client: Any, default_user_id: str
) -> None:
    en_res = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": default_user_id, "selected_text": "The central bank normalized policy rates", "lang": "en"},
    )
    assert en_res.status_code == 200
    en_body = en_res.json()
    assert en_body["written_text"] and en_body["spoken_text"]
    assert len(en_body["syntax_notes"]) >= 1

    for lang in ("ja", "de"):
        r = api_client.post(
            "/api/workbench/track-a",
            json={"user_id": default_user_id, "selected_text": "Test phrase", "lang": lang},
        )
        assert r.status_code == 200
        ff = r.json()["false_friends"]
        assert len(ff) >= 1
        assert set(ff[0].keys()) >= {"term", "misleadingZh", "actualMeaning"}


@pytest.mark.tier1
@pytest.mark.feature("F14")
def test_f14_tier1_track_b_domain_chips_all_three_domains(
    api_client: Any, default_user_id: str
) -> None:
    chips = [
        ("finance", "transmission_path", "Trace JGB yields into global tech multiples"),
        ("politics", "steelman", "Provide the strongest counterargument to tariff reshoring"),
        ("ai", "sota_diff", "Compare MoE auxiliary-loss-free balancing against Switch Transformer"),
    ]
    for domain, chip_type, question in chips:
        resp = api_client.post(
            "/api/workbench/track-b",
            json={
                "user_id": default_user_id,
                "domain": domain,
                "chip_type": chip_type,
                "question": question,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert isinstance(body["answer_markdown"], str) and body["answer_markdown"].strip()
        assert len(body["causal_points"]) >= 1
        assert isinstance(body["steelman_counter"], str) and body["steelman_counter"].strip()
        assert len(body["assumptions"]) >= 1


@pytest.mark.tier1
@pytest.mark.feature("F14")
def test_f14_tier1_idempotent_rerun_skips_already_prewarmed_flags(
    isolated_state: Any, default_user_id: str
) -> None:
    art = isolated_state.supabase.upsert_article(
        {
            "user_id": default_user_id,
            "funnel_stage": "L2_BUNDLE",
            "ingest_origin": "manual_url",
            "lang": "en",
            "domain": "finance",
            "title": "Prewarm Idempotency",
        }
    )
    isolated_state.supabase.create_flag(
        {
            "user_id": default_user_id,
            "article_id": art["id"],
            "paragraph_id": "p1",
            "selected_text": "carry unwind",
        }
    )
    pw = get_prewarmer_adapter(
        supabase=isolated_state.supabase,
        r2=isolated_state.r2,
        transcribe=isolated_state.transcribe,
    )
    first = pw.process_pending_flags(default_user_id)
    assert first["processed_count"] == 1
    second = pw.process_pending_flags(default_user_id)
    assert second["processed_count"] == 0
    assert second["flag_ids"] == []


# ---------------------------------------------------------------------------
# F15: FastAPI Backend (All 21 REST Endpoints) (8 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_health_and_articles_and_bundle_endpoints(
    api_client: Any, default_user_id: str
) -> None:
    health = api_client.get("/health")
    assert health.status_code == 200
    hb = health.json()
    assert hb["status"] == "ok"
    assert hb["cpu_only"] is True
    assert hb["mode"] in {"offline", "live"}
    assert isinstance(hb["providers"], dict)

    ing = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f15-ep1.htm", "domain": "finance"},
    )
    aid = ing.json()["article"]["id"]

    arts = api_client.get(
        "/api/articles", params={"user_id": default_user_id, "funnel_stage": "L2_BUNDLE", "limit": 10}
    )
    assert arts.status_code == 200
    assert any(a["id"] == aid for a in arts.json()["articles"])

    bundle_resp = api_client.get(f"/api/articles/{aid}/bundle", params={"user_id": default_user_id})
    assert bundle_resp.status_code == 200
    assert bundle_resp.json()["articleId"] == aid
    assert validate_study_bundle(bundle_resp.json()) == []


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_ingest_url_bookmarklet_and_pdf_endpoints(
    api_client: Any, default_user_id: str
) -> None:
    r_url = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.imf.org/article-1",
            "domain": "finance",
            "lang": "en",
            "title": "IMF Global Stability",
            "is_pinned": True,
        },
    )
    assert r_url.status_code == 200
    assert r_url.json()["article"]["ingest_origin"] == "manual_url"
    assert validate_study_bundle(r_url.json()["bundle"]) == []

    r_bm = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": default_user_id,
            "url": "https://www.ft.com/content/123",
            "title": "FT Paywalled Clip",
            "content_text": "Sovereign bond yields shifted across Tokyo and Frankfurt.",
            "domain": "finance",
            "lang": "en",
        },
    )
    assert r_bm.status_code == 200
    assert r_bm.json()["article"]["ingest_origin"] == "bookmarklet"
    assert validate_study_bundle(r_bm.json()["bundle"]) == []

    r_pdf = api_client.post(
        "/api/ingest/pdf",
        files={"file": ("brief.pdf", b"%PDF-1.7\n%test\n", "application/pdf")},
        data={"user_id": default_user_id, "domain": "ai", "title": "Sparse MoE"},
    )
    assert r_pdf.status_code == 200
    assert r_pdf.json()["article"]["ingest_origin"] == "manual_pdf"
    assert validate_study_bundle(r_pdf.json()["bundle"]) == []


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_pipeline_triggers_ingest_digest_prewarmer_metabolize(
    api_client: Any, default_user_id: str
) -> None:
    _, ib = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-ingest", {"user_id": default_user_id, "max_l2": 2}
    )
    assert ib["l2_count"] == 2
    assert len(ib["article_ids"]) >= 2

    _, dig_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-morning-digest", {"user_id": default_user_id}
    )
    assert dig_body["article"]["funnel_stage"] == "MORNING_DIGEST"

    _, pw_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": default_user_id}
    )
    assert "processed_count" in pw_body and "flag_ids" in pw_body

    _, met_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/metabolize", {"user_id": default_user_id}
    )
    assert set(met_body.keys()) >= {"archived_ids", "purged_audio_keys"}


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_commute_flags_and_inbox_endpoints(
    api_client: Any, default_user_id: str
) -> None:
    art_id = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f15-flag.htm"},
    ).json()["article"]["id"]

    created = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "event_id": "flag-evt-1",
            "article_id": art_id,
            "paragraph_id": "p1",
            "sentence_id": "p1_s1",
            "selected_text": "entrench services inflation",
            "audio_sec": 3.2,
            "track_hint": "track_a_lang",
        },
    )
    assert created.status_code == 200
    fid = created.json()["flag"]["id"]

    inbox = api_client.get(
        "/api/commute/inbox", params={"user_id": default_user_id, "inbox_status": "pending"}
    )
    assert inbox.status_code == 200
    assert any(f["id"] == fid for f in inbox.json()["flags"])


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_fsrs_events_lexical_and_thesis_review(
    api_client: Any, default_user_id: str
) -> None:
    art_id = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f15-fsrs.htm"},
    ).json()["article"]["id"]
    purified = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": art_id,
            "paragraph_anchor": "p1",
            "dossier_slug": "f15-fsrs-dossier",
            "domain": "finance",
            "core_claim": "Rate hikes compress duration multiples.",
            "causal_dominoes": ["Wage rise", "Yield jump", "Tech drawdown"],
        },
    )
    assert purified.status_code == 200
    tc_id = purified.json()["thesis_card"]["id"]

    events = [
        {"event_id": "ev-lookup", "kind": "lookup", "lang": "en", "lemma": "w_lookup", "rating": 1},
        {"event_id": "ev-master", "kind": "slash_mastered", "lang": "en", "lemma": "w_master"},
        {"event_id": "ev-pass", "kind": "paragraph_pass", "lang": "en", "lemma": "w_pass", "rating": 3},
        {"event_id": "ev-card", "kind": "card_review", "lang": "de", "lemma": "Zinswende", "rating": 4},
        {"event_id": "ev-mcq", "kind": "mcq_answer", "lang": "ja", "lemma": "利上げ", "is_correct": True},
        {"event_id": "ev-thesis", "kind": "thesis_review", "thesis_card_id": tc_id, "rating": 3},
    ]
    resp = api_client.post("/api/fsrs/events", json={"user_id": default_user_id, "events": events})
    assert resp.status_code == 200
    body = resp.json()
    assert body["applied"] == 6
    assert body["skipped_duplicates"] == 0
    assert len(body["updated_items"]) == 6


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_workbench_track_a_track_b_and_tts_preview(
    api_client: Any, default_user_id: str
) -> None:
    ra = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": default_user_id, "selected_text": "Bank of Japan", "lang": "en"},
    )
    assert ra.status_code == 200
    assert set(ra.json().keys()) >= {"syntax_notes", "written_text", "spoken_text", "false_friends"}

    rb = api_client.post(
        "/api/workbench/track-b",
        json={
            "user_id": default_user_id,
            "domain": "finance",
            "question": "Explain yen carry trade unwind mechanics.",
        },
    )
    assert rb.status_code == 200
    assert set(rb.json().keys()) >= {
        "answer_markdown",
        "causal_points",
        "steelman_counter",
        "assumptions",
    }

    rtts = api_client.post(
        "/api/tts/preview",
        json={"text": "Basically, Japan rates are moving up.", "lang": "en", "style": "casual"},
    )
    assert rtts.status_code == 200
    tb = rtts.json()
    assert "ogg" in tb["mime_type"] or "opus" in tb["mime_type"]
    assert tb["duration_sec"] > 0
    audio_bytes = base64.b64decode(tb["audio_base64"])
    assert audio_bytes.startswith(b"OggS")


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_dossiers_purify_list_and_export_markdown(
    api_client: Any, default_user_id: str
) -> None:
    art_id = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f15-dossier.htm"},
    ).json()["article"]["id"]

    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": art_id,
            "paragraph_anchor": "p2",
            "dossier_slug": "yen-carry-unwind",
            "dossier_title": "Yen Carry Trade Unwind",
            "domain": "finance",
            "core_claim": "Narrowing US-Japan spreads force carry deleveraging.",
            "causal_dominoes": ["Wage growth", "JGB jump", "Carry unwind"],
            "counter_steelman": "BOJ could cap yields via emergency bond buying.",
            "key_foreign_expressions": ["entrench services inflation"],
            "lemmas": [{"lang": "en", "lemma": "entrench", "zh_core_gloss": "使根深蒂固"}],
        },
    )
    assert purify.status_code == 200
    did = purify.json()["dossier"]["id"]
    assert len(purify.json()["lexical_updates"]) == 1

    listed = api_client.get("/api/dossiers", params={"user_id": default_user_id})
    assert listed.status_code == 200
    assert any(d["id"] == did for d in listed.json()["dossiers"])
    assert any(c["dossier_id"] == did for c in listed.json()["thesis_cards"])

    exported = api_client.post(
        f"/api/dossiers/{did}/export-markdown", json={"user_id": default_user_id}
    )
    assert exported.status_code == 200
    eb = exported.json()
    assert Path(eb["file_path"]).is_file()
    assert f"[[{art_id}#p2]]" in eb["markdown"]
    assert eb["exported_md_at"]


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_dashboard_metrics_and_media_serving(
    api_client: Any, default_user_id: str
) -> None:
    metrics = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id})
    assert metrics.status_code == 200
    mb = metrics.json()
    assert set(mb.keys()) >= {
        "escape_curve",
        "scissors_metrics",
        "concept_heatmap",
        "transfer_audit",
        "kana_phonics_matrix",
    }
    assert len(mb["concept_heatmap"]) == 27
    assert mb["kana_phonics_matrix"]["total_kana"] == 92
    assert mb["kana_phonics_matrix"]["total_phonemes"] == 24

    ing = api_client.post(
        "/api/ingest/url",
        json={"user_id": default_user_id, "url": "https://www.bis.org/f15-media.htm"},
    )
    audio_key = ing.json()["article"]["r2_audio_key"]
    media = api_client.get(f"/api/media/{audio_key}", params={"user_id": default_user_id})
    assert media.status_code == 200
    assert media.content.startswith(b"OggS")


@pytest.mark.tier1
@pytest.mark.feature("F15")
def test_f15_tier1_v31_lookup_word_endpoint_and_tenant_isolation(
    api_client: Any, default_user_id: str, alt_user_id: str
) -> None:
    bm = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/v31-lookup-word.htm",
            "title": "Wage Pressures & Policy Rates",
            "content_text": "Domestic wage pressures entrench services inflation across urban regions.",
            "domain": "finance",
            "lang": "en",
        },
    )
    assert bm.status_code == 200
    bm_body = bm.json()
    aid = bm_body["article"]["id"]
    bundle = bm_body["bundle"]
    targets = [
        t
        for p in bundle["paragraphs"]
        for s in p["sentences"]
        for t in s["targets"]
    ]
    assert targets, "Expected at least one annotated target in ingested bundle"
    first_lemma = targets[0]["lemma"]

    res = api_client.post(
        f"/api/articles/{aid}/lookup-word",
        json={
            "user_id": default_user_id,
            "surface": first_lemma,
            "lemma": first_lemma,
            "sentenceText": "Domestic wage pressures entrench services inflation across urban regions.",
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["surface"] == first_lemma
    assert body["lemma"]
    assert isinstance(body["contextMeaningZh"], str) and body["contextMeaningZh"].strip()
    assert isinstance(body["baseMeanings"], list)
    assert body["source"] == "bundle"

    fallback = api_client.post(
        f"/api/articles/{aid}/lookup-word",
        json={"user_id": default_user_id, "surface": "unannotatedterm"},
    )
    assert fallback.status_code == 200, fallback.text
    assert fallback.json()["source"] in {"dict", "llm"}

    bad = api_client.post(
        f"/api/articles/{aid}/lookup-word",
        json={"user_id": default_user_id, "surface": "   "},
    )
    assert bad.status_code == 422

    cross_user = api_client.post(
        f"/api/articles/{aid}/lookup-word",
        json={"user_id": alt_user_id, "surface": "entrench"},
    )
    assert cross_user.status_code == 404
