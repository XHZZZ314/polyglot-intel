"""Milestone M3 tests: Top-6k baseline, 5-zone scaffolding, primer.opus, unified FSRS tiering, planner & real metrics."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
import uuid

from fastapi.testclient import TestClient
from pydantic import ValidationError
import pytest

from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from pipelines.coverage_baseline import (
    estimate_article_coverage,
    load_frequency_ranks,
)
from pipelines.daily_planner import generate_daily_study_plan
from pipelines.error_profiler import (
    apply_error_profile_recommendation,
    build_error_profile_advisory,
)
from pipelines.fsrs_engine import (
    ACTIVE_REVIEW_R_MAX,
    ACTIVE_REVIEW_R_MIN,
    CROSS_LINGUAL_BRIDGE_MULTIPLIER,
    FSRS6Engine,
    KNOWN_CUTOFF_R,
    SELF_INFER_STABILITY_MULTIPLIER,
    compute_scaffold_tier,
)
from pipelines.ingest_funnel import promote_item_to_l2
from pipelines.metrics_snapshot import (
    build_dashboard_metrics_response,
    record_reading_session,
)
from pipelines.sla_annotator import (
    _LLMArticleAnnotation,
    _LLMParagraphPlan,
    _LLMSentencePlan,
    _RealtimeSentenceTranslation,
    annotate_article,
)
from providers.llm_base import FakeLLMProvider
from providers.storage_r2 import LocalR2Store
from schemas import (
    ConceptLedgerRow,
    FsrsEventItem,
    FsrsEventsRequest,
    LexicalLedgerRow,
    ReadingSessionTelemetryRequest,
    StudyArticleRow,
    StudyTarget,
)
from server import create_app


# ---------------------------------------------------------------------------
# 1. Top-6k Frequency Baseline & Honest Coverage
# ---------------------------------------------------------------------------


def test_top6k_frequency_tables_and_3_layer_coverage_baseline() -> None:
    for lang in ("en", "ja", "de"):
        ranks = load_frequency_ranks(lang)
        assert len(ranks) == 6000

    # Simple English text at L1_SKELETON (3000 cutoff) should score high without ledger entries
    easy_cov = estimate_article_coverage(
        ["The bank will make a new plan for the market and support strong growth this year."],
        lang="en",
        stage="L1_SKELETON",
        lexical_entries=[],
    )
    assert easy_cov.estimatedCoveragePct >= 95.0
    assert easy_cov.coverageIsEstimated is True
    assert easy_cov.explicitSampleSize == 0

    # Dense jargon text at L0_ICEBREAK should report lower coverage & stretch/hardcore band
    hard_cov = estimate_article_coverage(
        ["Hypothecation, rehypothecation, convexity, disintermediation, and stagflationary deleveraging intensify."],
        lang="en",
        stage="L0_ICEBREAK",
        lexical_entries=[],
    )
    assert hard_cov.estimatedCoveragePct < easy_cov.estimatedCoveragePct
    assert hard_cov.difficultyBand in ("stretch", "hardcore")

    # Once >= 30 explicit samples exist, coverageIsEstimated flips to False
    samples = [
        LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma=f"word{i}",
            zh_core_gloss="词",
            scaffold_tier=2,
            explicit_reps=2,
            next_review_at=datetime.now(timezone.utc),
        )
        for i in range(30)
    ]
    calibrated = estimate_article_coverage(
        ["The bank will make a new plan for growth."],
        lang="en",
        stage="L1_SKELETON",
        lexical_entries=samples,
    )
    assert calibrated.coverageIsEstimated is False
    assert calibrated.explicitSampleSize == 30


# ---------------------------------------------------------------------------
# 2. StudyTarget inferHint Leak Guard
# ---------------------------------------------------------------------------


def test_self_infer_hint_validator_rejects_chinese_gloss_leakage() -> None:
    # Clean L2 context hint passes
    ok = StudyTarget(
        lemma="entrench",
        charRange=(0, 8),
        scaffoldTier=0,
        inlineGloss="使根深蒂固",
        mcqChoices=[],
        triageRole="SELF_INFER",
        inferHint="Notice 'en-' + 'trench' (dig in deeply) in a policy persistence context.",
    )
    assert ok.triageRole == "SELF_INFER"

    # Leaking inlineGloss directly into inferHint -> ValidationError!
    with pytest.raises(ValidationError):
        StudyTarget(
            lemma="entrench",
            charRange=(0, 8),
            scaffoldTier=0,
            inlineGloss="使根深蒂固",
            mcqChoices=[],
            triageRole="SELF_INFER",
            inferHint="这个词就是使根深蒂固。",
        )

    # Leaking translation marker -> ValidationError!
    with pytest.raises(ValidationError):
        StudyTarget(
            lemma="entrench",
            charRange=(0, 8),
            scaffoldTier=0,
            inlineGloss="稳固",
            mcqChoices=[],
            triageRole="SELF_INFER",
            inferHint="意思是深深扎根",
        )


# ---------------------------------------------------------------------------
# 3. Unified FSRS Explicit/Implicit Isolation, Multipliers, Anti-Avalanche
# ---------------------------------------------------------------------------


def test_fsrs_explicit_rep_tier3_guard_same_day_preteach_and_multipliers() -> None:
    engine = FSRS6Engine()
    now = datetime(2026, 11, 27, 10, 0, 0, tzinfo=timezone.utc)

    # Unified tier helper: S >= 21 with explicit_reps=0 MUST cap at Tier 2!
    assert compute_scaffold_tier(25.0, explicit_reps=0) == 2
    assert compute_scaffold_tier(25.0, explicit_reps=1) == 3
    assert (ACTIVE_REVIEW_R_MIN, ACTIVE_REVIEW_R_MAX, KNOWN_CUTOFF_R) == (0.65, 0.89, 0.90)

    # Passive paragraph_pass alone increments implicit_reps, NEVER promotes to Tier 3!
    row = LexicalLedgerRow(
        id=str(uuid.uuid4()),
        user_id=DEFAULT_USER_ID,
        lang="en",
        lemma="entrench",
        zh_core_gloss="使根深蒂固",
        scaffold_tier=2,
        fsrs_state=2,
        fsrs_stability=19.5,
        fsrs_difficulty=4.0,
        reps=5,
        explicit_reps=0,
        implicit_reps=5,
        last_review_at=now - timedelta(days=10),
        next_review_at=now,
    )
    after_passive = engine.review_lexical_entry(row, kind="paragraph_pass", now=now)
    assert after_passive.explicit_reps == 0
    assert after_passive.implicit_reps == 6
    assert after_passive.fsrs_stability >= 21.0
    assert after_passive.scaffold_tier == 2  # Capped at Tier 2!

    # Same-day pre-taught word gets ZERO silent FSRS stability gain from paragraph_pass!
    no_gain = engine.review_lexical_entry(
        row, kind="paragraph_pass", same_day_pre_taught=True, now=now
    )
    assert no_gain.fsrs_stability == row.fsrs_stability
    assert no_gain.reps == row.reps

    # Explicit self_infer_correct increments explicit_reps, applies 1.5x generation multiplier, AND unlocks Tier 3!
    after_infer = engine.review_lexical_entry(row, kind="self_infer_correct", now=now)
    assert after_infer.explicit_reps == 1
    assert after_infer.scaffold_tier == 3
    assert after_infer.fsrs_stability > after_passive.fsrs_stability * 1.3

    # Cross-lingual bridge applies 1.75x multiplier on top of base stability
    de_row = LexicalLedgerRow(
        id=str(uuid.uuid4()),
        user_id=DEFAULT_USER_ID,
        lang="de",
        lemma="zinswende",
        zh_core_gloss="利率转向",
        scaffold_tier=0,
        next_review_at=now,
    )
    base_good = engine.review_lexical_entry(de_row, kind="mcq_correct", now=now)
    bridged_good = engine.review_lexical_entry(
        de_row, kind="mcq_correct", bridge_source_lang="en", now=now
    )
    assert bridged_good.fsrs_stability == pytest.approx(
        round(base_good.fsrs_stability * CROSS_LINGUAL_BRIDGE_MULTIPLIER, 4), rel=1e-3
    )

    # 4-layer anti-avalanche queue separates fresh, saveable, leech, and hard backlog cleanly
    fresh = de_row.model_copy(
        update={"id": str(uuid.uuid4()), "lemma": "fresh", "next_review_at": now - timedelta(hours=2)}
    )
    leech = de_row.model_copy(
        update={
            "id": str(uuid.uuid4()),
            "lemma": "leech_word",
            "lapses": 5,
            "next_review_at": now - timedelta(days=5),
        }
    )
    q = engine.build_anti_avalanche_queue([fresh, leech], now=now, max_daily_reviews=20)
    assert [r.lemma for r in q["fresh_due"]] == ["fresh"]
    assert [r.lemma for r in q["leech_rehab"]] == ["leech_word"]


# ---------------------------------------------------------------------------
# 4. 5-Zone SLA Annotation, No Fake Translations, Parallel Chunks, Independent primer.opus
# ---------------------------------------------------------------------------


async def test_5zone_sla_no_fake_translation_and_independent_primer_opus(tmp_path: Path) -> None:
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local"))

    try:
        cluster_id = str(uuid.uuid4())
        prior_art = db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                same_event_cluster_id=cluster_id,
                funnel_stage="L2_BUNDLE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="Prior BOJ Rate Guidance",
            )
        )
        curr_art = db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                same_event_cluster_id=cluster_id,
                funnel_stage="L1_PULSE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="BOJ Confirms Yield Curve Shift",
            )
        )
        db.upsert_concept(
            ConceptLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                canonical_key="yield_curve",
                domain="finance",
                depth_level=2,
                trilingual_terms={"en": "yield", "ja": "利回り", "de": "Anleiherendite"},
            )
        )

        # Promote to L2 offline (no LLM) -> verify honest pending translation + independent primer.opus!
        res = await promote_item_to_l2(
            article=curr_art,
            paragraphs=[
                "The BOJ policy shift may entrench higher long-end yield curves across global dealers.",
                "However, bank liquidity buffers remain resilient despite collateral repricing.",
            ],
            publisher="BIS",
            db=db,
            r2=r2,
            user_id=DEFAULT_USER_ID,
            settings=cfg,
        )
        bundle = res.bundle
        assert bundle.coverageSummary is not None
        assert bundle.preReadingPrimer is not None
        assert bundle.preReadingPrimer.primerAudioKey is not None
        assert r2.exists(bundle.preReadingPrimer.primerAudioKey)
        assert bundle.continuityDiff is not None
        assert bundle.continuityDiff.previousArticleId == prior_art.id
        assert bundle.postReadingLoop is not None
        assert bundle.audioChapters is not None and len(bundle.audioChapters) == 2
        assert bundle.audioChapters[0].kind == "primer"
        assert bundle.audioChapters[1].kind == "narration"
        assert bundle.audioChapters[1].startSec == 0.0
        # Narration sentence timings stay 0.0s-anchored (never shifted by primer!)
        assert bundle.paragraphs[0].sentences[0].audioStartSec == 0.0
        # Honest offline mode: NO fake "【要点直译】" pseudo-translation!
        for para in bundle.paragraphs:
            for sent in para.sentences:
                assert "【要点直译】" not in sent.zhTranslation
                assert sent.zhTranslation == ""
                assert sent.translationStatus == "pending"
                assert sent.rhetoricRole is not None
        assert bundle.paragraphs[0].sentences[0].hedgingNoteZh is not None

        # Verify real-time sentence translation endpoint writes back to R2 & bumps bundle_updated_at
        fake_llm = FakeLLMProvider(
            responses={
                _RealtimeSentenceTranslation: {
                    "zhTranslation": "日本央行的政策转向可能使全球长端收益率曲线维持高位。",
                    "plainL2Paraphrase": "The BOJ shift may keep long-term bond yields high globally.",
                }
            }
        )
        app = create_app(settings=cfg, db=db, r2=r2, llm=fake_llm, start_scheduler=False)
        with TestClient(app) as client:
            r_tr = client.post(
                f"/api/articles/{curr_art.id}/translate-sentence",
                json={"sentence_id": "p1_s1", "mode": "fast"},
            )
            assert r_tr.status_code == 200
            data = r_tr.json()
            assert data["translation_status"] == "ready"
            assert "日本央行" in data["zh_translation"]

            # Reload bundle via API and verify write-back persisted!
            r_bundle = client.get(f"/api/articles/{curr_art.id}/bundle")
            assert r_bundle.status_code == 200
            assert "日本央行" in r_bundle.json()["paragraphs"][0]["sentences"][0]["zhTranslation"]
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 5. Daily Planner, Real Metrics Snapshots & Error Profiler (n >= 10)
# ---------------------------------------------------------------------------


async def test_daily_planner_real_metrics_and_error_profiler(tmp_path: Path) -> None:
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local"))

    try:
        # 1. Reading telemetry excludes audio_playing from WPM, includes silent focus sessions
        art = db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="Macro Liquidity Note",
            )
        )
        snap_audio = record_reading_session(
            db,
            user_id=DEFAULT_USER_ID,
            req=ReadingSessionTelemetryRequest(
                article_id=art.id,
                lang="en",
                words_read=300,
                active_reading_sec=60.0,
                audio_playing=True,
                completed=False,
            ),
        )
        assert snap_audio.reading_wpm is None

        snap_silent = record_reading_session(
            db,
            user_id=DEFAULT_USER_ID,
            req=ReadingSessionTelemetryRequest(
                article_id=art.id,
                lang="en",
                words_read=400,
                active_reading_sec=120.0,
                audio_playing=False,
                completed=True,
            ),
        )
        assert snap_silent.reading_wpm == 200.0
        assert snap_silent.articles_completed == 1

        metrics = build_dashboard_metrics_response(db, r2, user_id=DEFAULT_USER_ID)
        assert metrics.scissors_metrics[-1].reading_wpm == 200.0
        assert metrics.escape_curve[-1].coverage_is_estimated is True

        # 2. Daily planner works across all 3 modes (default FOCUS_20M)
        plan20 = await generate_daily_study_plan(db, user_id=DEFAULT_USER_ID, mode="FOCUS_20M")
        assert plan20.mode == "FOCUS_20M"
        assert plan20.plan_json["target_minutes"] == 20
        plan10 = await generate_daily_study_plan(db, user_id=DEFAULT_USER_ID, mode="COMMUTE_10M")
        assert plan10.plan_json["target_minutes"] == 10

        # 3. Error profiler requires n >= 10, then allows reversible accept/revert
        adv_low = build_error_profile_advisory(db, user_id=DEFAULT_USER_ID)
        assert adv_low.eligible is False
        assert adv_low.sample_size == 0

        for i in range(10):
            db.upsert_lexical_entry(
                LexicalLedgerRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    lang="en",
                    lemma=f"morphword{i}",
                    zh_core_gloss="词",
                    error_category_tag="morphology",
                    next_review_at=datetime.now(timezone.utc),
                )
            )
        adv_ready = build_error_profile_advisory(db, user_id=DEFAULT_USER_ID)
        assert adv_ready.eligible is True
        assert adv_ready.dominant_category == "morphology"

        accepted = apply_error_profile_recommendation(db, user_id=DEFAULT_USER_ID, action="accept")
        assert accepted["applied"] is True
        assert accepted["lang_profile"]["en"]["target_budget_per_1k"] == 11

        reverted = apply_error_profile_recommendation(db, user_id=DEFAULT_USER_ID, action="revert")
        assert reverted["reverted"] is True
        assert reverted["lang_profile"]["en"]["target_budget_per_1k"] == 10

        # 4. API endpoints smoke
        app = create_app(settings=cfg, db=db, r2=r2, start_scheduler=False)
        with TestClient(app) as client:
            assert client.get("/api/plans/today?mode=FOCUS_20M").status_code == 200
            assert client.get("/api/error-profile").status_code == 200
            assert client.get("/api/dashboard/metrics").status_code == 200
    finally:
        db.close()
