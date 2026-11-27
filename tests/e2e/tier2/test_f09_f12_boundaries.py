"""Tier 2 boundary, edge, and negative tests for F09 (FSRS-6), F10 (SLA), F11 (Ingest), F12 (PDF)."""

from __future__ import annotations

import copy
import datetime as dt
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import DEFAULT_USER_ID
from harness.target_adapter import (
    get_compliance_scanner,
    get_fsrs_adapter,
    get_ingest_adapter,
    get_pdf_adapter,
    get_sla_adapter,
    validate_study_bundle,
)


def _get_fsrs() -> Any:
    raw = get_fsrs_adapter()
    if hasattr(raw, "tier_for_stability"):
        return raw

    from schemas import LexicalLedgerRow, ThesisCardRow

    engine = raw.FSRS6Engine()

    def _parse_dt(iso_str: str | None) -> dt.datetime | None:
        if not iso_str:
            return None
        return dt.datetime.fromisoformat(iso_str.replace("Z", "+00:00"))

    def _to_iso(val: dt.datetime | None) -> str | None:
        if val is None:
            return None
        return val.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")

    class _RealFsrsProxy:
        @staticmethod
        def tier_for_stability(stability: float, is_mastered: bool = False) -> int:
            return 3 if is_mastered else int(raw.compute_scaffold_tier(stability))

        @staticmethod
        def retrievability(entry: dict[str, Any], now_iso: str | None = None) -> float:
            return float(engine.get_retrievability(entry, now=_parse_dt(now_iso)))

        @staticmethod
        def review_lexical(
            entry: dict[str, Any], action: str | int, now_iso: str | None = None
        ) -> dict[str, Any]:
            row = LexicalLedgerRow(
                id=str(entry.get("id") or uuid.uuid4()),
                user_id=str(entry.get("user_id") or DEFAULT_USER_ID),
                lang=entry.get("lang", "en"),
                lemma=entry.get("lemma", "placeholder"),
                zh_core_gloss=entry.get("zh_core_gloss", "占位释义"),
                scaffold_tier=entry.get("scaffold_tier", 0),
                fsrs_state=entry.get("fsrs_state", 0),
                fsrs_stability=float(entry.get("fsrs_stability", 0.0)),
                fsrs_difficulty=float(entry.get("fsrs_difficulty", 5.0)),
                reps=int(entry.get("reps", 0)),
                lapses=int(entry.get("lapses", 0)),
                last_review_at=_parse_dt(entry.get("last_review_at")),
                next_review_at=_parse_dt(entry.get("next_review_at"))
                or dt.datetime.now(dt.timezone.utc),
                fsrs_card_raw=dict(entry.get("fsrs_card_raw") or {}),
            )
            rating_val: Any = None
            if isinstance(action, str):
                low = action.lower()
                str_map = {"again": 1, "hard": 2, "good": 3, "pass": 3, "easy": 4}
                if low == "mastered":
                    kind = "slash_mastered"
                elif low == "lapse":
                    kind = "lookup"
                elif low in str_map:
                    kind = "card_review"
                    rating_val = str_map[low]
                else:
                    kind = low
            else:
                kind = "card_review"
                rating_val = action

            updated = engine.review_lexical_entry(
                row, kind=kind, rating=rating_val, now=_parse_dt(now_iso)
            )
            out = updated.model_dump()
            out["last_review_at"] = _to_iso(updated.last_review_at)
            out["next_review_at"] = _to_iso(updated.next_review_at)
            return out

        @staticmethod
        def review_thesis_card(
            card: dict[str, Any], rating: str | int, now_iso: str | None = None
        ) -> dict[str, Any]:
            row = ThesisCardRow(
                id=str(card.get("id") or uuid.uuid4()),
                user_id=str(card.get("user_id") or DEFAULT_USER_ID),
                dossier_id=str(card.get("dossier_id") or uuid.uuid4()),
                core_claim=card.get("core_claim", "claim"),
                fsrs_stability=float(card.get("fsrs_stability", 3.0)),
                next_review_at=_parse_dt(card.get("next_review_at"))
                or dt.datetime.now(dt.timezone.utc),
                fsrs_card_raw=dict(card.get("fsrs_card_raw") or {}),
            )
            str_map = {"again": 1, "hard": 2, "good": 3, "pass": 3, "easy": 4}
            if isinstance(rating, str) and rating.lower() in str_map:
                r_int: Any = str_map[rating.lower()]
            else:
                r_int = rating
            updated = engine.review_thesis_card(row, rating=r_int, now=_parse_dt(now_iso))
            out = updated.model_dump()
            out["next_review_at"] = _to_iso(updated.next_review_at)
            return out

    return _RealFsrsProxy()


# ---------------------------------------------------------------------------
# F09 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F09")
def test_f09_tier2_exact_stability_tier_thresholds() -> None:
    fsrs = _get_fsrs()
    assert fsrs.tier_for_stability(0.0) == 0
    assert fsrs.tier_for_stability(1.9999) == 0
    assert fsrs.tier_for_stability(2.0) == 1
    assert fsrs.tier_for_stability(9.9999) == 1
    assert fsrs.tier_for_stability(10.0) == 2
    assert fsrs.tier_for_stability(20.9999) == 2
    assert fsrs.tier_for_stability(21.0) == 3
    assert fsrs.tier_for_stability(0.0, is_mastered=True) == 3


@pytest.mark.tier2
@pytest.mark.feature("F09")
def test_f09_tier2_rating_mapping_monotone_stability_order() -> None:
    fsrs = _get_fsrs()
    now_iso = "2026-11-26T12:00:00Z"
    base_entry = {
        "lemma": "transmission",
        "scaffold_tier": 1,
        "fsrs_state": 2,
        "fsrs_stability": 4.0,
        "reps": 2,
        "lapses": 0,
    }
    s_again = fsrs.review_lexical(base_entry, 1, now_iso=now_iso)["fsrs_stability"]
    s_hard = fsrs.review_lexical(base_entry, 2, now_iso=now_iso)["fsrs_stability"]
    s_good = fsrs.review_lexical(base_entry, 3, now_iso=now_iso)["fsrs_stability"]
    s_easy = fsrs.review_lexical(base_entry, 4, now_iso=now_iso)["fsrs_stability"]

    assert s_again < s_hard <= s_good <= s_easy


@pytest.mark.tier2
@pytest.mark.feature("F09")
def test_f09_tier2_silent_base_click_lapse_from_tier3_demotes(
    api_client: Any, default_user_id: str
) -> None:
    fsrs = _get_fsrs()
    now_iso = "2026-11-26T12:00:00Z"
    tier3_entry = {
        "lemma": "yield",
        "scaffold_tier": 3,
        "fsrs_state": 2,
        "fsrs_stability": 365.0,
        "reps": 8,
        "lapses": 0,
    }
    demoted = fsrs.review_lexical(tier3_entry, "lapse", now_iso=now_iso)
    assert demoted["fsrs_stability"] < 10.0
    assert demoted["scaffold_tier"] <= 1
    assert demoted["fsrs_state"] == 3
    assert demoted["lapses"] == 1

    # Same flow over HTTP API: master first, then silent-base lookup click
    master = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {"event_id": "t3-master", "kind": "slash_mastered", "lang": "en", "lemma": "sovereign"}
            ],
        },
    )
    assert master.status_code == 200
    assert master.json()["updated_items"][0]["scaffold_tier"] == 3

    lookup = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {"event_id": "t3-lapse", "kind": "lookup", "lang": "en", "lemma": "sovereign"}
            ],
        },
    )
    assert lookup.status_code == 200
    after = lookup.json()["updated_items"][0]
    assert after["scaffold_tier"] <= 1
    assert after["fsrs_stability"] < 10.0
    assert after["lapses"] == 1


@pytest.mark.tier2
@pytest.mark.feature("F09")
def test_f09_tier2_invalid_ratings_and_actions_rejected(
    api_client: Any, default_user_id: str
) -> None:
    fsrs = _get_fsrs()
    base = {"lemma": "spread", "fsrs_stability": 2.0}
    for bad in (0, 5, -1, 99, "unknown", "", None):
        with pytest.raises(ValueError):
            fsrs.review_lexical(base, bad)

    for bad_r in (0, 5, -1, "unknown", None):
        with pytest.raises(ValueError):
            fsrs.review_thesis_card({"id": str(uuid.uuid4()), "core_claim": "x"}, bad_r)

    bad_kind = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [{"event_id": "bad-1", "kind": "not_a_kind", "lang": "en", "lemma": "spread"}],
        },
    )
    assert bad_kind.status_code == 422

    for bad_num in (0, -1, 9):
        bad_rating = api_client.post(
            "/api/fsrs/events",
            json={
                "user_id": default_user_id,
                "events": [
                    {
                        "event_id": f"bad-r-{bad_num}",
                        "kind": "card_review",
                        "lang": "en",
                        "lemma": "spread",
                        "rating": bad_num,
                    }
                ],
            },
        )
        assert bad_rating.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F09")
def test_f09_tier2_zero_and_negative_elapsed_time_retrievability_clamped() -> None:
    fsrs = _get_fsrs()
    entry = {
        "fsrs_stability": 10.0,
        "scaffold_tier": 2,
        "fsrs_state": 2,
        "last_review_at": "2026-11-26T12:00:00Z",
    }
    r_zero = fsrs.retrievability(entry, now_iso="2026-11-26T12:00:00Z")
    r_skew = fsrs.retrievability(entry, now_iso="2026-11-25T12:00:00Z")
    assert 0.0 <= r_zero <= 1.0
    assert r_zero == pytest.approx(1.0, abs=1e-4)
    assert 0.0 <= r_skew <= 1.0


@pytest.mark.tier2
@pytest.mark.feature("F09")
def test_f09_tier2_fsrs_event_idempotency_and_user_isolation(
    api_client: Any, default_user_id: str, alt_user_id: str
) -> None:
    payload = {
        "user_id": default_user_id,
        "events": [
            {"event_id": "shared-fsrs-evt-1", "kind": "card_review", "lang": "en", "lemma": "entrench", "rating": 3}
        ],
    }
    first = api_client.post("/api/fsrs/events", json=payload)
    assert first.status_code == 200
    assert first.json()["applied"] == 1
    assert first.json()["skipped_duplicates"] == 0

    dup = api_client.post("/api/fsrs/events", json=payload)
    assert dup.status_code == 200
    assert dup.json()["applied"] == 0
    assert dup.json()["skipped_duplicates"] == 1

    alt_payload = {
        "user_id": alt_user_id,
        "events": [
            {"event_id": "shared-fsrs-evt-1", "kind": "card_review", "lang": "en", "lemma": "entrench", "rating": 3}
        ],
    }
    alt_res = api_client.post("/api/fsrs/events", json=alt_payload)
    assert alt_res.status_code == 200
    assert alt_res.json()["applied"] == 1
    assert alt_res.json()["skipped_duplicates"] == 0


# ---------------------------------------------------------------------------
# F10 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F10")
def test_f10_tier2_candidate_pool_35_item_hard_cap() -> None:
    sla = get_sla_adapter()
    tokens = [{"lemma": f"candidate_word_{i}"} for i in range(60)]
    selected = sla.select_candidates(tokens, {})
    assert len(selected) == 35


@pytest.mark.tier2
@pytest.mark.feature("F10")
def test_f10_tier2_retrievability_window_070_089_vs_above_090() -> None:
    sla = get_sla_adapter()
    now_dt = dt.datetime(2026, 11, 26, 12, 0, tzinfo=dt.timezone.utc)
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    tokens = [{"lemma": "r_095"}, {"lemma": "r_100"}, {"lemma": "r_0825"}]
    ledger = {
        "r_095": {
            "scaffold_tier": 1,
            "fsrs_stability": 10.0,
            "last_review_at": (now_dt - dt.timedelta(days=4)).isoformat().replace("+00:00", "Z"),
        },
        "r_100": {
            "scaffold_tier": 2,
            "fsrs_stability": 10.0,
            "last_review_at": now_iso,
        },
        "r_0825": {
            "scaffold_tier": 1,
            "fsrs_stability": 10.0,
            "last_review_at": (now_dt - dt.timedelta(days=25)).isoformat().replace("+00:00", "Z"),
        },
    }
    selected = sla.select_candidates(tokens, ledger, now_iso=now_iso)
    lemmas = [item["lemma"] for item in selected]
    assert "r_0825" in lemmas
    assert "r_095" not in lemmas
    assert "r_100" not in lemmas


@pytest.mark.tier2
@pytest.mark.feature("F10")
def test_f10_tier2_single_dense_paragraph_capped_at_3_targets() -> None:
    sla = get_sla_adapter()
    # 450 distinct alphabetic >=7-char words -> ceil(450/1000 * 12) == 6 > 3, so max_per_para=3 binds directly
    dense = " ".join(f"volat{chr(97 + i // 26)}{chr(97 + i % 26)}" for i in range(450))
    res = sla.annotate_article([dense], "en", "finance", {}, {})
    para_targets = [t for s in res["paragraphs"][0]["sentences"] for t in s["targets"]]
    assert 1 <= len(para_targets) <= 3
    assert res["target_count"] <= 3


@pytest.mark.tier2
@pytest.mark.feature("F10")
def test_f10_tier2_2000_word_article_enforces_per_1k_and_per_para_fuse() -> None:
    sla = get_sla_adapter()
    paragraphs = []
    for p_idx in range(20):
        words = [f"benchmark{p_idx}w{w_idx}" for w_idx in range(100)]
        paragraphs.append(" ".join(words))

    res = sla.annotate_article(paragraphs, "en", "ai", {}, {})
    assert res["target_count"] <= 24
    for para in res["paragraphs"]:
        targets = [t for s in para["sentences"] for t in s["targets"]]
        assert len(targets) <= 3


@pytest.mark.tier2
@pytest.mark.feature("F10")
def test_f10_tier2_empty_or_all_tier3_paragraphs_yield_zero_targets() -> None:
    sla = get_sla_adapter()

    empty_res = sla.annotate_article([], "en", "finance", {}, {})
    assert empty_res["target_count"] == 0
    assert empty_res["paragraphs"] == []

    short_res = sla.annotate_article(["to be or at in on by"], "en", "finance", {}, {})
    assert short_res["target_count"] == 0

    ledger = {
        "monetary": {"scaffold_tier": 3, "fsrs_stability": 40.0},
        "tightening": {"scaffold_tier": 3, "fsrs_stability": 40.0},
        "persists": {"scaffold_tier": 3, "fsrs_stability": 40.0},
    }
    tier3_res = sla.annotate_article(["Monetary tightening persists."], "en", "finance", ledger, {})
    assert tier3_res["target_count"] == 0


@pytest.mark.tier2
@pytest.mark.feature("F10")
def test_f10_tier2_ja_de_false_friends_and_unspaced_ja_safe(
    api_client: Any, default_user_id: str
) -> None:
    sla = get_sla_adapter()
    ja_unspaced = "日銀は追加利上げを検討しつつ手当てを講じた。"
    ja_res = sla.annotate_article([ja_unspaced], "ja", "finance", {}, {})
    assert 1 <= ja_res["target_count"] <= 3
    for sent in ja_res["paragraphs"][0]["sentences"]:
        raw_ja = sent["rawText"]
        for tgt in sent["targets"]:
            st, en = tgt["charRange"]
            assert 0 <= st < en <= len(raw_ja)
            surface = raw_ja[st:en]
            assert surface == surface.strip() and len(surface) > 0
            assert isinstance(tgt["lemma"], str) and len(tgt["lemma"].strip()) > 0

    de_para = "Eine Billion Euro wird aktuell für die Zinswende neu bewertet."
    de_res = sla.annotate_article([de_para], "de", "finance", {}, {})
    assert 1 <= de_res["target_count"] <= 3
    for sent in de_res["paragraphs"][0]["sentences"]:
        raw_de = sent["rawText"]
        for tgt in sent["targets"]:
            st, en = tgt["charRange"]
            assert 0 <= st < en <= len(raw_de)
            surface = raw_de[st:en]
            assert surface == surface.strip() and len(surface) > 0
            assert isinstance(tgt["lemma"], str) and len(tgt["lemma"].strip()) > 0

    ja_track = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": default_user_id, "selected_text": "検討と手当て", "lang": "ja"},
    )
    assert ja_track.status_code == 200
    assert {f["term"] for f in ja_track.json()["false_friends"]} >= {"検討", "手当て"}

    de_track = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": default_user_id, "selected_text": "Billion aktuell", "lang": "de"},
    )
    assert de_track.status_code == 200
    assert {f["term"] for f in de_track.json()["false_friends"]} >= {"Billion", "aktuell"}


# ---------------------------------------------------------------------------
# F11 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F11")
def test_f11_tier2_l0_deduplication_collapses_duplicate_urls_and_titles(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    items = [
        {"title": "BOJ Policy Shift", "original_url": "https://boj.or.jp/a1", "lang": "en", "domain": "finance"},
        {"title": "BOJ Policy Shift Duplicate URL", "original_url": "https://boj.or.jp/a1", "lang": "en", "domain": "finance"},
        {"title": "Same Title No URL", "lang": "ja", "domain": "finance"},
        {"title": "Same Title No URL", "lang": "ja", "domain": "finance"},
    ]
    res = ingest.run_funnel(items, user_id=default_user_id, max_l2=2)
    assert res["l0_count"] == 4
    assert res["l1_count"] == 2
    assert len(isolated_state.supabase.list_articles(default_user_id)) == 2


@pytest.mark.tier2
@pytest.mark.feature("F11")
def test_f11_tier2_invalid_max_l2_rejected_and_empty_input_graceful(
    isolated_state: Any, api_client: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    for bad_max in (0, -2):
        with pytest.raises(ValueError):
            ingest.run_funnel([], user_id=default_user_id, max_l2=bad_max)

    empty_res = ingest.run_funnel([], user_id=default_user_id, max_l2=3)
    assert empty_res == {"l0_count": 0, "l1_count": 0, "l2_count": 0, "article_ids": []}

    bad_api = api_client.post(
        "/api/pipelines/run-ingest", json={"user_id": default_user_id, "max_l2": -1}
    )
    assert bad_api.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F11")
def test_f11_tier2_max_l2_cap_keeps_excess_at_l1_pulse_without_audio(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    items = [
        {"title": f"Brief {i}", "original_url": f"https://example.com/{i}", "lang": "en", "domain": "ai"}
        for i in range(6)
    ]
    res = ingest.run_funnel(items, user_id=default_user_id, max_l2=2)
    assert res["l2_count"] == 2
    assert res["l1_count"] == 6

    rows = isolated_state.supabase.list_articles(default_user_id)
    l2_rows = [r for r in rows if r["funnel_stage"] == "L2_BUNDLE"]
    l1_rows = [r for r in rows if r["funnel_stage"] == "L1_PULSE"]
    assert len(l2_rows) == 2
    assert len(l1_rows) == 4
    assert all(r["r2_audio_key"] is None for r in l1_rows)
    assert all(r["r2_audio_key"] is not None for r in l2_rows)


@pytest.mark.tier2
@pytest.mark.feature("F11")
def test_f11_tier2_72h_metabolism_archives_unpinned_and_keeps_pinned(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    unpinned_res = ingest.run_funnel(
        [{"title": "Auto Ephemeral", "original_url": "https://example.com/e1", "lang": "en", "domain": "finance"}],
        user_id=default_user_id,
        max_l2=1,
        is_pinned=False,
    )
    pinned_res = ingest.run_funnel(
        [{"title": "Manual Pinned", "original_url": "https://example.com/p1", "lang": "en", "domain": "finance"}],
        user_id=default_user_id,
        max_l2=1,
        is_pinned=True,
    )
    unpinned_id = unpinned_res["article_ids"][0]
    pinned_id = pinned_res["article_ids"][0]
    audio_key = isolated_state.supabase.get_article(unpinned_id, default_user_id)["r2_audio_key"]

    future_73h = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=73)).isoformat().replace("+00:00", "Z")
    archived = isolated_state.supabase.metabolize_expired_articles(default_user_id, now_iso=future_73h)
    isolated_state.r2.batch_delete([r["audio_key_to_purge"] for r in archived if r["audio_key_to_purge"]])

    assert [r["archived_id"] for r in archived] == [unpinned_id]
    assert isolated_state.supabase.get_article(unpinned_id, default_user_id)["funnel_stage"] == "COLD_ARCHIVE"
    assert isolated_state.r2.exists(audio_key) is False
    assert isolated_state.supabase.get_article(pinned_id, default_user_id)["funnel_stage"] == "L2_BUNDLE"


@pytest.mark.tier2
@pytest.mark.feature("F11")
def test_f11_tier2_missing_optional_url_and_cluster_handled_cleanly(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    items = [
        {"title": "Headline Only Item 1", "lang": "ja", "domain": "politics"},
        {"title": "Headline Only Item 2", "lang": "de", "domain": "ai"},
    ]
    res = ingest.run_funnel(items, user_id=default_user_id, max_l2=1)
    assert res["l1_count"] == 2
    for aid in res["article_ids"]:
        row = isolated_state.supabase.get_article(aid, default_user_id)
        assert row["original_url"] is None
        assert row["same_event_cluster_id"] is None


@pytest.mark.tier2
@pytest.mark.feature("F11")
def test_f11_tier2_multi_user_isolation_across_ingest_runs(
    isolated_state: Any, default_user_id: str, alt_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    item = [{"title": "Shared URL Report", "original_url": "https://bis.org/shared", "lang": "en", "domain": "finance"}]
    r1 = ingest.run_funnel(copy.deepcopy(item), user_id=default_user_id, max_l2=1)
    r2 = ingest.run_funnel(copy.deepcopy(item), user_id=alt_user_id, max_l2=1)

    a1 = isolated_state.supabase.get_article(r1["article_ids"][0], default_user_id)
    a2 = isolated_state.supabase.get_article(r2["article_ids"][0], alt_user_id)
    assert a1["r2_bundle_key"].startswith(f"users/{default_user_id}/")
    assert a2["r2_bundle_key"].startswith(f"users/{alt_user_id}/")
    assert isolated_state.supabase.get_article(a2["id"], default_user_id) is None


# ---------------------------------------------------------------------------
# F12 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F12")
def test_f12_tier2_reject_non_pdf_bytes_and_corrupt_header(default_user_id: str) -> None:
    pdf = get_pdf_adapter()
    aid = str(uuid.uuid4())
    for bad in (b"", b"<html>404 Not Found</html>", b"plain text without pdf magic"):
        with pytest.raises(ValueError):
            pdf.clean_pdf(bad, article_id=aid, user_id=default_user_id)


@pytest.mark.tier2
@pytest.mark.feature("F12")
def test_f12_tier2_missing_pdf_path_raises_file_not_found(
    tmp_path: Path, default_user_id: str
) -> None:
    pdf = get_pdf_adapter()
    missing = tmp_path / "missing.pdf"
    with pytest.raises(FileNotFoundError):
        pdf.clean_pdf(missing, article_id=str(uuid.uuid4()), user_id=default_user_id)


@pytest.mark.tier2
@pytest.mark.feature("F12")
def test_f12_tier2_api_rejects_missing_or_invalid_pdf_upload_422(
    api_client: Any, default_user_id: str
) -> None:
    missing_file = api_client.post("/api/ingest/pdf", data={"user_id": default_user_id})
    assert missing_file.status_code == 422

    bad_magic = api_client.post(
        "/api/ingest/pdf",
        files={"file": ("fake.pdf", b"<html>not a pdf</html>", "application/pdf")},
        data={"user_id": default_user_id, "domain": "ai"},
    )
    assert bad_magic.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F12")
def test_f12_tier2_inline_asset_and_webp_figure_invariants(
    api_client: Any, default_user_id: str, sample_study_bundle: dict[str, Any]
) -> None:
    pdf = get_pdf_adapter()
    aid = str(uuid.uuid4())
    cleaned = pdf.clean_pdf(b"%PDF-1.7\n%Figure test\n", article_id=aid, user_id=default_user_id)
    assert cleaned["articleId"] == aid
    assert cleaned["source_pipeline"] == "docling_cpu"
    assert cleaned["cpu_only"] is True

    fig = next(a for a in cleaned["inlineAssets"] if a["kind"] == "figure")
    fig_key = fig["r2ImageKey"]
    assert fig_key == f"users/{default_user_id}/bundles/{aid}/figures/{fig['assetId']}.webp"
    assert fig["svgFormula"] is None
    assert isinstance(fig["audioIntuitionZh"], str) and fig["audioIntuitionZh"].strip()

    # Optional real-byte check only if real pdf_cleaner attaches raw bytes (no hardcoded fallback)
    if isinstance(fig.get("imageBytes"), (bytes, bytearray)):
        raw_webp = bytes(fig["imageBytes"])
        assert len(raw_webp) < 120 * 1024
        assert raw_webp[:4] == b"RIFF" and raw_webp[8:12] == b"WEBP"

    # Positive StudyBundle v1.0 parity with cleaned inlineAssets
    valid_bundle = copy.deepcopy(sample_study_bundle)
    valid_bundle["articleId"] = aid
    valid_bundle["sourceMeta"]["hasLocalPdf"] = True
    valid_bundle["paragraphs"][0]["inlineAssets"] = cleaned["inlineAssets"]
    assert validate_study_bundle(valid_bundle) == []

    # API /api/ingest/pdf figure key invariants & real R2 media check if materialized
    ingest_resp = api_client.post(
        "/api/ingest/pdf",
        files={"file": ("fig_test.pdf", b"%PDF-1.7\n%Figure test\n", "application/pdf")},
        data={"user_id": default_user_id, "domain": "ai", "title": "Figure Invariant PDF"},
    )
    assert ingest_resp.status_code == 200
    ingest_body = ingest_resp.json()
    assert ingest_body["bundle"]["sourceMeta"]["hasLocalPdf"] is True
    api_assets = [
        asset
        for para in ingest_body["bundle"]["paragraphs"]
        for asset in para.get("inlineAssets", [])
    ] + ingest_body.get("pdf_clean", {}).get("inlineAssets", [])
    for asset in api_assets:
        if asset.get("kind") == "figure":
            r2_fig_key = asset["r2ImageKey"]
            assert isinstance(r2_fig_key, str)
            assert r2_fig_key.startswith(f"users/{default_user_id}/")
            assert r2_fig_key.endswith(".webp")
            media_resp = api_client.get(f"/api/media/{r2_fig_key}", params={"user_id": default_user_id})
            if media_resp.status_code == 200:
                assert len(media_resp.content) < 120 * 1024
                assert media_resp.content[:4] == b"RIFF" and media_resp.content[8:12] == b"WEBP"

    # Negative bundle validation: figure missing r2ImageKey, formula missing svgFormula, bad kind, empty id
    bad_fig_bundle = copy.deepcopy(sample_study_bundle)
    bad_fig_bundle["paragraphs"][0]["inlineAssets"] = [
        {
            "assetId": "fig_bad",
            "kind": "figure",
            "label": "Bad fig",
            "r2ImageKey": None,
            "svgFormula": None,
            "audioIntuitionZh": "图说",
        }
    ]
    assert len(validate_study_bundle(bad_fig_bundle)) >= 1

    bad_eq_bundle = copy.deepcopy(sample_study_bundle)
    bad_eq_bundle["paragraphs"][0]["inlineAssets"] = [
        {
            "assetId": "eq_bad",
            "kind": "formula",
            "label": "Bad eq",
            "r2ImageKey": None,
            "svgFormula": None,
            "audioIntuitionZh": "公式直觉",
        }
    ]
    assert len(validate_study_bundle(bad_eq_bundle)) >= 1

    bad_kind_bundle = copy.deepcopy(sample_study_bundle)
    bad_kind_bundle["paragraphs"][0]["inlineAssets"] = [
        {
            "assetId": "bad_kind",
            "kind": "chart",
            "label": "Bad kind",
            "r2ImageKey": fig_key,
            "svgFormula": None,
            "audioIntuitionZh": "无效类型",
        }
    ]
    assert len(validate_study_bundle(bad_kind_bundle)) >= 1

    bad_id_bundle = copy.deepcopy(sample_study_bundle)
    bad_id_bundle["paragraphs"][0]["inlineAssets"] = [
        {
            "assetId": "",
            "kind": "figure",
            "label": "Empty id",
            "r2ImageKey": fig_key,
            "svgFormula": None,
            "audioIntuitionZh": "空编号",
        }
    ]
    assert len(validate_study_bundle(bad_id_bundle)) >= 1


@pytest.mark.tier2
@pytest.mark.feature("F12")
def test_f12_tier2_cuda_scanner_catches_mineru_and_nvidia_packages(tmp_path: Path) -> None:
    scanner = get_compliance_scanner()
    for bad_dep in ("mineru>=1.0", "nvidia-cudnn-cu12>=9.0"):
        pyproject = tmp_path / f"pyproject_{bad_dep.split('>')[0]}.toml"
        pyproject.write_text(
            f'[project]\nname = "bad-worker"\ndependencies = ["{bad_dep}"]\n',
            encoding="utf-8",
        )
        violations = scanner.scan_cuda_dependencies(pyproject)
        assert len(violations) >= 1


@pytest.mark.tier2
@pytest.mark.feature("F12")
def test_f12_tier2_arxiv_priority_over_docling_and_intuition_present(
    default_user_id: str,
) -> None:
    pdf = get_pdf_adapter()
    aid = str(uuid.uuid4())
    arxiv_res = pdf.clean_arxiv("2611.99999", article_id=aid, user_id=default_user_id)
    docling_res = pdf.clean_pdf(b"%PDF-1.7\n%fallback\n", article_id=aid, user_id=default_user_id)

    assert arxiv_res["source_pipeline"] == "arxiv_html"
    assert docling_res["source_pipeline"] == "docling_cpu"
    assert arxiv_res["cpu_only"] is True
    assert docling_res["cpu_only"] is True

    for res in (arxiv_res, docling_res):
        assert len(res["inlineAssets"]) >= 1
        for asset in res["inlineAssets"]:
            assert isinstance(asset.get("audioIntuitionZh"), str) and asset["audioIntuitionZh"].strip()
