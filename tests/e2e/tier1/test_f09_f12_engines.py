"""Tier 1 isolated happy-path tests for F09 (FSRS-6), F10 (SLA), F11 (Ingest), F12 (PDF Cleaner)."""

from __future__ import annotations

import copy
import datetime as dt
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import (
    DEFAULT_USER_ID,
    SAMPLE_DOMAIN_SEEDS,
    get_canonical_study_bundle,
    get_sample_trilingual_articles,
)
from harness.target_adapter import (
    get_compliance_scanner,
    get_fsrs_adapter,
    get_ingest_adapter,
    get_pdf_adapter,
    get_pyproject_path,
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
# F09: FSRS-6 Engine & 4-Tier Scaffolds (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F09")
def test_f09_tier1_stability_to_four_scaffold_tiers() -> None:
    fsrs = _get_fsrs()
    assert fsrs.tier_for_stability(0.5) == 0
    assert fsrs.tier_for_stability(1.99) == 0
    assert fsrs.tier_for_stability(2.0) == 1
    assert fsrs.tier_for_stability(5.0) == 1
    assert fsrs.tier_for_stability(10.0) == 2
    assert fsrs.tier_for_stability(15.0) == 2
    assert fsrs.tier_for_stability(21.0) == 3
    assert fsrs.tier_for_stability(50.0) == 3


@pytest.mark.tier1
@pytest.mark.feature("F09")
def test_f09_tier1_progressive_good_reviews_graduate_tiers() -> None:
    fsrs = _get_fsrs()
    entry: dict[str, Any] = {
        "user_id": DEFAULT_USER_ID,
        "lang": "en",
        "lemma": "entrench",
        "scaffold_tier": 0,
        "fsrs_state": 0,
        "fsrs_stability": 0.0,
        "reps": 0,
        "lapses": 0,
    }
    observed_tiers = [entry["scaffold_tier"]]
    base_dt = dt.datetime(2026, 11, 1, 9, 0, tzinfo=dt.timezone.utc)

    for step in range(4):
        now_iso = (base_dt + dt.timedelta(days=step * 4)).isoformat().replace("+00:00", "Z")
        prev_s = entry["fsrs_stability"]
        entry = fsrs.review_lexical(entry, "good" if step % 2 == 0 else "pass", now_iso=now_iso)
        assert entry["fsrs_stability"] > prev_s
        assert entry["reps"] == step + 1
        assert entry["last_review_at"] == now_iso
        assert entry["next_review_at"] > now_iso
        observed_tiers.append(entry["scaffold_tier"])

    assert observed_tiers[0] == 0
    assert 1 in observed_tiers
    assert 2 in observed_tiers
    assert observed_tiers[-1] == 3


@pytest.mark.tier1
@pytest.mark.feature("F09")
def test_f09_tier1_slash_mastered_forces_s365_and_tier3() -> None:
    fsrs = _get_fsrs()
    now_iso = "2026-11-26T08:00:00Z"
    entry = {
        "user_id": DEFAULT_USER_ID,
        "lang": "en",
        "lemma": "normalization",
        "scaffold_tier": 0,
        "fsrs_stability": 0.5,
        "reps": 0,
        "lapses": 0,
    }
    updated = fsrs.review_lexical(entry, "mastered", now_iso=now_iso)
    assert updated["fsrs_stability"] == pytest.approx(365.0)
    assert updated["scaffold_tier"] == 3
    assert updated["fsrs_state"] == 2
    next_dt = dt.datetime.fromisoformat(updated["next_review_at"].replace("Z", "+00:00"))
    now_dt = dt.datetime.fromisoformat(now_iso.replace("Z", "+00:00"))
    assert (next_dt - now_dt).days >= 364


@pytest.mark.tier1
@pytest.mark.feature("F09")
def test_f09_tier1_lookup_lapse_resets_stability_and_increments_lapses() -> None:
    fsrs = _get_fsrs()
    now_iso = "2026-11-26T08:00:00Z"
    tier2_entry = {
        "user_id": DEFAULT_USER_ID,
        "lang": "en",
        "lemma": "disinflation",
        "scaffold_tier": 2,
        "fsrs_state": 2,
        "fsrs_stability": 14.0,
        "reps": 4,
        "lapses": 0,
    }
    for action in ("lapse", "again"):
        demoted = fsrs.review_lexical(tier2_entry, action, now_iso=now_iso)
        assert demoted["fsrs_stability"] < 10.0
        assert demoted["scaffold_tier"] <= 1
        assert demoted["fsrs_state"] == 3
        assert demoted["lapses"] == 1


@pytest.mark.tier1
@pytest.mark.feature("F09")
def test_f09_tier1_retrievability_decays_over_elapsed_days() -> None:
    fsrs = _get_fsrs()
    last_rev = dt.datetime(2026, 11, 1, 0, 0, tzinfo=dt.timezone.utc)
    stability = 10.0
    entry = {
        "fsrs_stability": stability,
        "scaffold_tier": 2,
        "fsrs_state": 2,
        "last_review_at": last_rev.isoformat().replace("+00:00", "Z"),
    }

    r_immediate = fsrs.retrievability(entry, now_iso=last_rev.isoformat().replace("+00:00", "Z"))
    r_at_s = fsrs.retrievability(
        entry, now_iso=(last_rev + dt.timedelta(days=stability)).isoformat().replace("+00:00", "Z")
    )
    r_window = fsrs.retrievability(
        entry, now_iso=(last_rev + dt.timedelta(days=3.0 * stability)).isoformat().replace("+00:00", "Z")
    )

    assert r_immediate == pytest.approx(1.0, abs=1e-4)
    assert r_at_s == pytest.approx(0.90, abs=0.02)
    assert 0.70 <= r_window <= 0.89
    assert r_immediate > r_at_s > r_window


@pytest.mark.tier1
@pytest.mark.feature("F09")
def test_f09_tier1_thesis_card_long_horizon_scheduling() -> None:
    fsrs = _get_fsrs()
    now_iso = "2026-11-26T10:00:00Z"
    card = {
        "id": str(uuid.uuid4()),
        "core_claim": "BOJ normalization compresses global duration multiples.",
        "fsrs_stability": 3.0,
        "next_review_at": "2026-11-26T09:00:00Z",
        "fsrs_card_raw": {},
    }
    reviewed_str = fsrs.review_thesis_card(card, "good", now_iso=now_iso)
    reviewed_int = fsrs.review_thesis_card(card, 3, now_iso=now_iso)

    for updated in (reviewed_str, reviewed_int):
        assert updated["fsrs_stability"] > card["fsrs_stability"]
        assert updated["next_review_at"] > now_iso
        assert isinstance(updated["fsrs_card_raw"], dict) and updated["fsrs_card_raw"]


# ---------------------------------------------------------------------------
# F10: SLA Annotator (Attention Budget & 4-Tier Scaffolds) (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F10")
def test_f10_tier1_candidate_selection_r_window_and_new_words() -> None:
    sla = get_sla_adapter()
    now_dt = dt.datetime(2026, 11, 26, 12, 0, tzinfo=dt.timezone.utc)
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    tokens = [
        {"lemma": "novel_token"},
        {"lemma": "critical_semi"},
        {"lemma": "too_fresh"},
        {"lemma": "graduated_mastered"},
    ]
    ledger = {
        # At elapsed=25 days with S=10, R ~ 0.825 (inside [0.70, 0.89])
        "critical_semi": {
            "scaffold_tier": 1,
            "fsrs_stability": 10.0,
            "last_review_at": (now_dt - dt.timedelta(days=25)).isoformat().replace("+00:00", "Z"),
        },
        # At elapsed=1 day with S=10, R ~ 0.988 (> 0.90)
        "too_fresh": {
            "scaffold_tier": 1,
            "fsrs_stability": 10.0,
            "last_review_at": (now_dt - dt.timedelta(days=1)).isoformat().replace("+00:00", "Z"),
        },
        # Tier 3 mastered must be excluded regardless of R
        "graduated_mastered": {
            "scaffold_tier": 3,
            "fsrs_stability": 30.0,
            "last_review_at": (now_dt - dt.timedelta(days=60)).isoformat().replace("+00:00", "Z"),
        },
    }
    selected = sla.select_candidates(tokens, ledger, now_iso=now_iso)
    lemmas = [item["lemma"] for item in selected]
    assert "novel_token" in lemmas
    assert "critical_semi" in lemmas
    assert "too_fresh" not in lemmas
    assert "graduated_mastered" not in lemmas


@pytest.mark.tier1
@pytest.mark.feature("F10")
def test_f10_tier1_attention_budget_top_8_to_12_per_1k_words() -> None:
    sla = get_sla_adapter()
    # Build ~1,000-word article across 10 paragraphs with plenty of >=5-char candidates
    para_vocab = [
        "inflation",
        "sovereign",
        "liquidity",
        "normalization",
        "valuation",
        "treasury",
        "discount",
        "duration",
        "monetary",
        "tightening",
    ]
    paragraphs = []
    for idx in range(10):
        # 100 words per paragraph -> 1,000 words total
        sentence = (
            f"Paragraph {idx} examines {para_vocab[idx]} pressures alongside "
            "capital allocation, benchmark yields, cross-border funding, credit spreads, "
            "portfolio rebalancing, sovereign issuance, equity multiples, corporate leverage, "
            "currency hedging, macro resilience, central banking, fiscal deficits, "
            "output gaps, wage dynamics, productivity growth, semiconductor capex, "
            "inference clusters, hyperscaler demand, supply constraints, terminal values, "
            "real rates, term premia, collateral velocity, balance sheets, policy guidance, "
            "financial stability, market microstructure, systemic transmission, risk appetite, "
            "structural inflation, industrial margins, external balances, global liquidity, "
            "and institutional positioning across sovereign debt markets."
        )
        # Pad with simple filler words to reach ~100 words per paragraph
        words_needed = 100 - len(sentence.split())
        if words_needed > 0:
            sentence += " " + " ".join(["data"] * words_needed)
        paragraphs.append(sentence)

    result = sla.annotate_article(paragraphs, "en", "finance", {}, {})
    assert 8 <= result["target_count"] <= 12
    total_targets = 0
    for para in result["paragraphs"]:
        para_targets = [t for s in para["sentences"] for t in s["targets"]]
        assert len(para_targets) <= 3
        total_targets += len(para_targets)
    assert total_targets == result["target_count"]


@pytest.mark.tier1
@pytest.mark.feature("F10")
def test_f10_tier1_four_tier_scaffold_clues_progressive_fade() -> None:
    sla = get_sla_adapter()
    filler_para = " ".join(["to be or at in on by"] * 12)  # 84 short (<5 char) words
    paragraphs = [
        "Persistent tightening pressures amplify.",
        filler_para,
        filler_para,
        filler_para,
    ]
    ledger = {
        "persistent": {"scaffold_tier": 0, "fsrs_stability": 0.5},
        "tightening": {"scaffold_tier": 1, "fsrs_stability": 4.0},
        "pressures": {"scaffold_tier": 2, "fsrs_stability": 14.0},
        "amplify": {"scaffold_tier": 3, "fsrs_stability": 30.0},
    }
    res = sla.annotate_article(paragraphs, "en", "finance", ledger, {})
    targets = {t["lemma"]: t for t in res["paragraphs"][0]["sentences"][0]["targets"]}

    assert "persistent" in targets
    assert targets["persistent"]["scaffoldTier"] == 0
    assert targets["persistent"]["inlineGloss"] != ""
    assert targets["persistent"]["mcqChoices"] == []

    # v3.1: Tier 1 & Tier 2 retain inlineGloss (frontend controls visibility);
    # progressive fade is carried by scaffoldTier + mcqChoices + Tier 3 exclusion.
    assert "tightening" in targets
    assert targets["tightening"]["scaffoldTier"] == 1
    assert targets["tightening"]["inlineGloss"] != ""
    assert len(targets["tightening"]["mcqChoices"]) == 2

    assert "pressures" in targets
    assert targets["pressures"]["scaffoldTier"] == 2
    assert targets["pressures"]["inlineGloss"] != ""
    assert targets["pressures"]["mcqChoices"] == []

    assert "amplify" not in targets


@pytest.mark.tier1
@pytest.mark.feature("F10")
def test_f10_tier1_l1_known_concept_folding() -> None:
    sla = get_sla_adapter()
    paragraphs = [
        "Understanding yield_curve_inversion clarifies why front-end rates exceed long bonds.",
        "Semiconductor fabrication capacity expands across Osaka and Dresden.",
    ]
    concepts = {
        "yield_curve_inversion": {"canonical_key": "yield_curve_inversion", "depth_level": 2}
    }
    res = sla.annotate_article(paragraphs, "en", "finance", {}, concepts)
    p0, p1 = res["paragraphs"]
    # v3.1 intentionally removed automatic paragraph folding so users read full original prose.
    assert p0["isFoldedL1Concept"] is False
    assert p0["foldedSummaryZh"] is None
    assert p1["isFoldedL1Concept"] is False
    assert p1["foldedSummaryZh"] is None


@pytest.mark.tier1
@pytest.mark.feature("F10")
def test_f10_tier1_annotated_paragraphs_valid_study_bundle_v1(
    sample_study_bundle: dict[str, Any],
) -> None:
    sla = get_sla_adapter()
    paragraphs = [
        "Domestic wage pressures entrench services inflation across metropolitan corridors.",
        "Long-duration technology equities reprice when sovereign term premia climb.",
    ]
    res = sla.annotate_article(paragraphs, "en", "finance", {}, {})
    bundle = copy.deepcopy(sample_study_bundle)
    bundle["paragraphs"] = res["paragraphs"]
    assert validate_study_bundle(bundle) == []

    for para in bundle["paragraphs"]:
        for sent in para["sentences"]:
            raw = sent["rawText"]
            for tgt in sent["targets"]:
                start, end = tgt["charRange"]
                assert 0 <= start < end <= len(raw)
                surface = raw[start:end]
                assert surface == surface.strip() and len(surface) > 0
                assert isinstance(tgt["lemma"], str) and len(tgt["lemma"].strip()) > 0


@pytest.mark.tier1
@pytest.mark.feature("F10")
def test_f10_tier1_trilingual_ja_de_targets_and_atomic_false_friends(
    api_client: Any, default_user_id: str, sample_study_bundle: dict[str, Any]
) -> None:
    sla = get_sla_adapter()

    ja_res = sla.annotate_article(
        ["日銀は 賃金上昇と 追加利上げを 検討する", "市場では 円キャリー 取引の 巻き戻しと 手当て"],
        "ja",
        "finance",
        {},
        {},
    )
    assert 1 <= ja_res["target_count"] <= 3
    for p in ja_res["paragraphs"]:
        for s in p["sentences"]:
            assert len(s["targets"]) <= 3
            for t in s["targets"]:
                st, en = t["charRange"]
                assert 0 <= st < en <= len(s["rawText"])
                surface = s["rawText"][st:en]
                assert surface == surface.strip() and len(surface) > 0
                assert isinstance(t["lemma"], str) and len(t["lemma"].strip()) > 0

    de_res = sla.annotate_article(
        ["Die Notenbank hat angesichts hartnäckiger Inflation eine Zinswende signalisiert."],
        "de",
        "finance",
        {},
        {},
    )
    assert 1 <= de_res["target_count"] <= 3
    for s in de_res["paragraphs"][0]["sentences"]:
        for t in s["targets"]:
            st, en = t["charRange"]
            assert 0 <= st < en <= len(s["rawText"])
            surface = s["rawText"][st:en]
            assert surface == surface.strip() and len(surface) > 0
            assert isinstance(t["lemma"], str) and len(t["lemma"].strip()) > 0

    # Validate JA/DE atomic payload in canonical StudyBundle
    assert validate_study_bundle(sample_study_bundle) == []
    relay = sample_study_bundle["triLingualRelayAttach"]
    assert len(relay["jaAtomic"]["bunsetsuTokens"]) >= 2
    assert len(relay["jaAtomic"]["verbLego"]) >= 1
    assert len(relay["deAtomic"]["compoundSplits"]) >= 1
    assert "auxRange" in relay["deAtomic"]["satzklammerArc"]

    # Verify Track A false friends for JA & DE
    ja_track = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": default_user_id, "selected_text": "追加利上げを検討する", "lang": "ja"},
    )
    assert ja_track.status_code == 200
    ja_ff = ja_track.json()["false_friends"]
    assert {f["term"] for f in ja_ff} >= {"検討", "手当て"}
    for item in ja_ff:
        assert set(item.keys()) >= {"term", "misleadingZh", "actualMeaning"}

    de_track = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": default_user_id, "selected_text": "eine Billion Euro aktuell", "lang": "de"},
    )
    assert de_track.status_code == 200
    de_ff = de_track.json()["false_friends"]
    assert {f["term"] for f in de_ff} >= {"Billion", "aktuell"}
    for item in de_ff:
        assert set(item.keys()) >= {"term", "misleadingZh", "actualMeaning"}


# ---------------------------------------------------------------------------
# F11: Ingest Funnel (L0 -> L1 -> L2 & Clustering) (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F11")
def test_f11_tier1_source_catalog_covers_trilingual_tri_domain(
    isolated_state: Any,
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    catalog = ingest.get_source_catalog()
    pairs = {(row["lang"], row["domain"]) for row in catalog}
    expected_pairs = {
        (lang, dom)
        for lang in ("en", "ja", "de")
        for dom in ("finance", "politics", "ai")
    }
    assert pairs == expected_pairs
    source_types = {row["source_type"] for row in catalog}
    assert source_types == {"rss_full", "rss_headline_only", "arxiv_api", "podcast_rss"}


@pytest.mark.tier1
@pytest.mark.feature("F11")
def test_f11_tier1_l0_l1_l2_funnel_and_r2_persistence(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    items = [
        {
            "title": f"Macro Intelligence Brief #{idx}",
            "original_url": f"https://example.com/brief/{idx}",
            "lang": "en",
            "domain": "finance",
        }
        for idx in range(5)
    ]
    res = ingest.run_funnel(items, user_id=default_user_id, max_l2=2)
    assert res["l0_count"] == 5
    assert res["l1_count"] == 5
    assert res["l2_count"] == 2
    assert len(res["article_ids"]) == 5

    articles = isolated_state.supabase.list_articles(default_user_id)
    l2_rows = [a for a in articles if a["funnel_stage"] == "L2_BUNDLE"]
    l1_rows = [a for a in articles if a["funnel_stage"] == "L1_PULSE"]
    assert len(l2_rows) == 2
    assert len(l1_rows) == 3

    for row in l2_rows:
        assert row["r2_bundle_key"] and isolated_state.r2.exists(row["r2_bundle_key"])
        assert row["r2_audio_key"] and row["r2_audio_key"].endswith(".opus")
        audio_bytes = isolated_state.r2.download_bytes(row["r2_audio_key"])
        assert audio_bytes.startswith(b"OggS")
    for row in l1_rows:
        assert row["r2_bundle_key"] and isolated_state.r2.exists(row["r2_bundle_key"])
        assert row["r2_audio_key"] is None


@pytest.mark.tier1
@pytest.mark.feature("F11")
def test_f11_tier1_trilingual_same_event_cluster_linkage(
    isolated_state: Any, default_user_id: str, sample_articles_trilingual: list[dict[str, Any]]
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    res = ingest.run_funnel(sample_articles_trilingual, user_id=default_user_id, max_l2=3)
    assert res["l2_count"] == 3

    stored = isolated_state.supabase.list_articles(default_user_id)
    assert {a["lang"] for a in stored} == {"en", "ja", "de"}
    cluster_ids = {a["same_event_cluster_id"] for a in stored}
    assert len(cluster_ids) == 1
    assert next(iter(cluster_ids)) == sample_articles_trilingual[0]["same_event_cluster_id"]


@pytest.mark.tier1
@pytest.mark.feature("F11")
def test_f11_tier1_auto_feed_72h_expiry_vs_pinned_exempt(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    auto_item = [
        {
            "title": "Auto Feed Unpinned",
            "original_url": "https://example.com/auto/1",
            "lang": "en",
            "domain": "politics",
            "ingest_origin": "auto_feed",
        }
    ]
    pinned_item = [
        {
            "title": "Manual Pinned URL",
            "original_url": "https://example.com/manual/1",
            "lang": "en",
            "domain": "politics",
            "ingest_origin": "manual_url",
        }
    ]
    r_auto = ingest.run_funnel(auto_item, user_id=default_user_id, max_l2=1, is_pinned=False)
    r_pin = ingest.run_funnel(pinned_item, user_id=default_user_id, max_l2=1, is_pinned=True)

    art_auto = isolated_state.supabase.get_article(r_auto["article_ids"][0], default_user_id)
    art_pin = isolated_state.supabase.get_article(r_pin["article_ids"][0], default_user_id)

    assert art_auto["is_pinned"] is False
    assert art_auto["expires_at"] is not None
    exp_dt = dt.datetime.fromisoformat(art_auto["expires_at"].replace("Z", "+00:00"))
    created_dt = dt.datetime.fromisoformat(art_auto["created_at"].replace("Z", "+00:00"))
    delta_hours = (exp_dt - created_dt).total_seconds() / 3600.0
    assert 71.5 <= delta_hours <= 72.5

    assert art_pin["is_pinned"] is True
    assert art_pin["expires_at"] is None


@pytest.mark.tier1
@pytest.mark.feature("F11")
def test_f11_tier1_generated_bundles_pass_study_bundle_v1_schema(
    isolated_state: Any, default_user_id: str
) -> None:
    ingest = get_ingest_adapter(supabase=isolated_state.supabase, r2=isolated_state.r2)
    items = get_sample_trilingual_articles()
    ingest.run_funnel(items, user_id=default_user_id, max_l2=2)

    for art in isolated_state.supabase.list_articles(default_user_id):
        bundle = isolated_state.r2.download_json(art["r2_bundle_key"])
        assert bundle["articleId"] == art["id"]
        assert validate_study_bundle(bundle) == []


# ---------------------------------------------------------------------------
# F12: Pure-CPU PDF Cleaner (arXiv HTML + Docling) (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F12")
def test_f12_tier1_arxiv_html_direct_fetch_with_svg_formula(
    default_user_id: str,
) -> None:
    pdf = get_pdf_adapter()
    aid = str(uuid.uuid4())
    res = pdf.clean_arxiv("2611.01234", article_id=aid, user_id=default_user_id)
    assert res["articleId"] == aid
    assert res["source_pipeline"] == "arxiv_html"
    assert res["cpu_only"] is True
    assert len(res["paragraphs"]) >= 1
    formulas = [a for a in res["inlineAssets"] if a["kind"] == "formula"]
    assert len(formulas) >= 1
    assert "<svg" in formulas[0]["svgFormula"]
    assert isinstance(formulas[0]["audioIntuitionZh"], str) and formulas[0]["audioIntuitionZh"].strip()


@pytest.mark.tier1
@pytest.mark.feature("F12")
def test_f12_tier1_docling_cpu_pdf_fallback_with_webp_figure(
    default_user_id: str,
) -> None:
    pdf = get_pdf_adapter()
    aid = str(uuid.uuid4())
    res = pdf.clean_pdf(b"%PDF-1.7\n%Docling CPU test\n", article_id=aid, user_id=default_user_id)
    assert res["articleId"] == aid
    assert res["source_pipeline"] == "docling_cpu"
    assert res["cpu_only"] is True
    figures = [a for a in res["inlineAssets"] if a["kind"] == "figure"]
    assert len(figures) >= 1
    fig = figures[0]
    assert fig["r2ImageKey"].startswith(f"users/{default_user_id}/")
    assert fig["r2ImageKey"].endswith(".webp")
    assert isinstance(fig["audioIntuitionZh"], str) and fig["audioIntuitionZh"].strip()


@pytest.mark.tier1
@pytest.mark.feature("F12")
def test_f12_tier1_pdf_path_input_supported(tmp_path: Path, default_user_id: str) -> None:
    pdf = get_pdf_adapter()
    pdf_file = tmp_path / "bis_report.pdf"
    pdf_file.write_bytes(b"%PDF-1.5\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n")
    aid = str(uuid.uuid4())
    res = pdf.clean_pdf(pdf_file, article_id=aid, user_id=default_user_id)
    assert res["source_pipeline"] == "docling_cpu"
    assert res["cpu_only"] is True
    assert len(res["paragraphs"]) >= 1


@pytest.mark.tier1
@pytest.mark.feature("F12")
def test_f12_tier1_api_ingest_pdf_persists_pinned_bundle(
    api_client: Any, default_user_id: str
) -> None:
    resp = api_client.post(
        "/api/ingest/pdf",
        files={"file": ("moe_paper.pdf", b"%PDF-1.7\n%CPU Docling\n", "application/pdf")},
        data={"user_id": default_user_id, "domain": "ai", "title": "MoE Inference Economics"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["article"]["ingest_origin"] == "manual_pdf"
    assert body["article"]["is_pinned"] is True
    assert body["article"]["expires_at"] is None
    assert body["bundle"]["sourceMeta"]["hasLocalPdf"] is True
    assert validate_study_bundle(body["bundle"]) == []
    if "pdf_clean" in body:
        assert body["pdf_clean"]["cpu_only"] is True


@pytest.mark.tier1
@pytest.mark.feature("F12")
def test_f12_tier1_zero_cuda_dependencies_and_health_cpu_only(api_client: Any) -> None:
    scanner = get_compliance_scanner()
    violations = scanner.scan_cuda_dependencies(get_pyproject_path())
    assert violations == []

    health = api_client.get("/health")
    assert health.status_code == 200
    assert health.json()["cpu_only"] is True
