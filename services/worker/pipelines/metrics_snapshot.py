"""Real daily metrics snapshotter replacing synthetic formula curves (M3)."""

from __future__ import annotations

from datetime import datetime, timezone
import statistics
from typing import Any

from config import DEFAULT_USER_ID, UserCognitiveProfile
from db.supabase_client import DatabaseStore, normalize_utc_dt
from pipelines.coverage_baseline import EXPLICIT_SAMPLE_THRESHOLD, estimate_article_coverage
from pipelines.sla_annotator import count_words_for_budget
from providers.storage_r2 import R2StorageBackend
from schemas import (
    ConceptHeatmapCell,
    CoreLang,
    DailyMetricsSnapshotRow,
    DashboardMetricsResponse,
    Domain,
    EscapeCurvePoint,
    KanaPhonicsMatrix,
    ReadingSessionTelemetryRequest,
    ScissorsMetricPoint,
    StudyBundle,
    TransferAuditSummary,
)


def record_reading_session(
    db: DatabaseStore,
    *,
    user_id: str,
    req: ReadingSessionTelemetryRequest,
    now: datetime | None = None,
) -> DailyMetricsSnapshotRow:
    """Persist real reading session telemetry (audio_playing excluded from WPM calculation)."""
    if db.get_user_profile(user_id) is None:
        db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    today_str = now_utc.strftime("%Y-%m-%d")
    existing = db.get_daily_metrics_snapshot(user_id, today_str)

    focus_delta_min = round(req.active_reading_sec / 60.0, 2)
    prev_focus = existing.focus_minutes if existing else 0.0
    prev_completed = existing.articles_completed if existing else 0
    prev_wpm = existing.reading_wpm if existing else None

    next_wpm = prev_wpm
    if not req.audio_playing and req.active_reading_sec >= 5.0:
        session_wpm = round((req.words_read / req.active_reading_sec) * 60.0, 1)
        # Clamp physiologically plausible silent reading WPM [30, 650]
        session_wpm = max(30.0, min(650.0, session_wpm))
        if prev_wpm is not None and prev_focus > 0.0:
            total_min = prev_focus + focus_delta_min
            next_wpm = round(
                (prev_wpm * prev_focus + session_wpm * focus_delta_min) / max(0.01, total_min),
                1,
            )
        else:
            next_wpm = session_wpm

    row = DailyMetricsSnapshotRow(
        user_id=user_id,
        snapshot_date=today_str,
        real_coverage_pct=existing.real_coverage_pct if existing else None,
        coverage_is_estimated=existing.coverage_is_estimated if existing else True,
        scaffolds_per_1k=existing.scaffolds_per_1k if existing else None,
        reading_wpm=next_wpm,
        articles_completed=prev_completed + (1 if req.completed else 0),
        focus_minutes=round(prev_focus + focus_delta_min, 2),
        ai_stats_json=existing.ai_stats_json if existing else {},
    )
    return db.upsert_daily_metrics_snapshot(row)


def refresh_daily_metrics_snapshot(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    user_id: str = DEFAULT_USER_ID,
    ai_stats: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> DailyMetricsSnapshotRow:
    """Compute real daily coverage & scaffold density from actual bundles and persist snapshot."""
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    today_str = now_utc.strftime("%Y-%m-%d")

    profile = db.get_user_profile(user_id)
    if profile is None:
        profile = db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
    lang_profile = profile.lang_profile if profile else {}
    lexical = db.list_lexical_entries(user_id)
    articles = db.list_articles(user_id, limit=50)
    existing = db.get_daily_metrics_snapshot(user_id, today_str)

    explicit_sample = sum(
        1 for r in lexical if (r.explicit_reps > 0 or r.lapses > 0 or r.scaffold_tier >= 2)
    )
    coverage_is_estimated = explicit_sample < EXPLICIT_SAMPLE_THRESHOLD

    coverages: list[float] = []
    densities: list[float] = []
    for art in articles:
        if not art.r2_bundle_key:
            continue
        try:
            raw_json = r2.get_json(art.r2_bundle_key)
            bundle = StudyBundle.model_validate(raw_json)
        except Exception:
            continue

        # Coverage from bundle.coverageSummary or real baseline calculation
        if bundle.coverageSummary is not None:
            coverages.append(float(bundle.coverageSummary.estimatedCoveragePct))
        elif bundle.paragraphs and bundle.lang in ("en", "ja", "de"):
            paras = [
                " ".join(s.rawText for s in p.sentences)
                for p in bundle.paragraphs
                if p.sentences
            ]
            stage = (lang_profile.get(bundle.lang) or {}).get("stage", "L1_SKELETON")
            cov = estimate_article_coverage(
                paras,
                lang=bundle.lang,
                stage=stage,
                lexical_entries=lexical,
            )
            coverages.append(cov.estimatedCoveragePct)

        # Real scaffold density per 1,000 words
        target_count = sum(
            len(s.targets) for p in bundle.paragraphs for s in p.sentences
        )
        all_text = " ".join(
            s.rawText for p in bundle.paragraphs for s in p.sentences
        )
        word_lang: CoreLang = bundle.lang if bundle.lang in ("en", "ja", "de") else "en"
        words = max(1, count_words_for_budget(all_text, word_lang))
        if words >= 20:
            densities.append(round((target_count / words) * 1000.0, 2))

    real_cov = round(statistics.mean(coverages), 1) if coverages else None
    real_density = round(statistics.mean(densities), 1) if densities else None
    completed_count = max(
        existing.articles_completed if existing else 0,
        sum(1 for a in articles if a.read_status == "completed"),
    )

    merged_ai_stats = dict(existing.ai_stats_json if existing else {})
    if ai_stats:
        merged_ai_stats.update(ai_stats)

    row = DailyMetricsSnapshotRow(
        user_id=user_id,
        snapshot_date=today_str,
        real_coverage_pct=real_cov,
        coverage_is_estimated=coverage_is_estimated,
        scaffolds_per_1k=real_density,
        reading_wpm=existing.reading_wpm if existing else None,
        articles_completed=completed_count,
        focus_minutes=existing.focus_minutes if existing else 0.0,
        ai_stats_json=merged_ai_stats,
    )
    return db.upsert_daily_metrics_snapshot(row)


def build_dashboard_metrics_response(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    user_id: str = DEFAULT_USER_ID,
    ai_stats: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> DashboardMetricsResponse:
    """Serve DashboardMetricsResponse strictly from real snapshots and database records."""
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    today_snap = refresh_daily_metrics_snapshot(
        db, r2, user_id=user_id, ai_stats=ai_stats, now=now_utc
    )
    snapshots = db.list_daily_metrics_snapshots(user_id, limit=30)
    if not snapshots:
        snapshots = [today_snap]

    profile = db.get_user_profile(user_id)
    lexical = db.list_lexical_entries(user_id)
    concepts = db.list_concepts(user_id)
    articles = db.list_articles(user_id, limit=200)

    total_lemmas = len(lexical)
    tier3_mastered = sum(1 for row in lexical if row.scaffold_tier == 3)
    if total_lemmas > 0:
        stabilities = [float(row.fsrs_stability) for row in lexical]
        median_half_life = round(float(statistics.median(stabilities)), 2)
        non_en = sum(1 for row in lexical if row.lang != "en")
        cross_lingual_pct = round((non_en / total_lemmas) * 100.0, 1)
    else:
        median_half_life = 0.0
        cross_lingual_pct = 0.0

    present_langs_by_domain: dict[Domain, set[CoreLang]] = {}
    for art in articles:
        if art.lang in ("en", "ja", "de"):
            present_langs_by_domain.setdefault(art.domain, set()).add(art.lang)

    heatmap_counts: dict[tuple[CoreLang, Domain, int], int] = {}
    for concept in concepts:
        active_langs: set[CoreLang] = set()
        for lg in ("en", "ja", "de"):
            if (concept.trilingual_terms.get(lg) or "").strip():
                active_langs.add(lg)  # type: ignore[arg-type]
        if not active_langs:
            active_langs = present_langs_by_domain.get(concept.domain, {"en"})
        for lg in active_langs:
            key = (lg, concept.domain, int(concept.depth_level))
            heatmap_counts[key] = heatmap_counts.get(key, 0) + 1

    concept_heatmap = [
        ConceptHeatmapCell(
            lang=lg,
            domain=dom,
            depth_level=depth,
            count=heatmap_counts.get((lg, dom, depth), 0),
        )
        for lg in ("en", "ja", "de")
        for dom in ("finance", "politics", "ai")
        for depth in (1, 2, 3)
    ]

    escape_curve: list[EscapeCurvePoint] = []
    scissors_metrics: list[ScissorsMetricPoint] = []
    for snap in snapshots:
        cov_val = snap.real_coverage_pct if snap.real_coverage_pct is not None else 0.0
        dens_val = snap.scaffolds_per_1k if snap.scaffolds_per_1k is not None else 0.0
        wpm_val = snap.reading_wpm if snap.reading_wpm is not None else 0.0
        escape_curve.append(
            EscapeCurvePoint(
                date=snap.snapshot_date,
                coverage_pct=cov_val,
                articles_sampled=snap.articles_completed,
                coverage_is_estimated=snap.coverage_is_estimated,
            )
        )
        scissors_metrics.append(
            ScissorsMetricPoint(
                date=snap.snapshot_date,
                scaffolds_per_1k=dens_val,
                reading_wpm=wpm_val,
            )
        )

    lang_prof = profile.lang_profile if profile else {}
    unlocked_kana = list((lang_prof.get("ja") or {}).get("unlocked_kana", []))
    unlocked_phonemes = list((lang_prof.get("de") or {}).get("unlocked_phonemes", []))

    return DashboardMetricsResponse(
        escape_curve=escape_curve,
        scissors_metrics=scissors_metrics,
        concept_heatmap=concept_heatmap,
        transfer_audit=TransferAuditSummary(
            total_lemmas=total_lemmas,
            tier3_mastered=tier3_mastered,
            median_half_life_days=median_half_life,
            cross_lingual_leverage_pct=cross_lingual_pct,
        ),
        kana_phonics_matrix=KanaPhonicsMatrix(
            unlocked_kana=unlocked_kana,
            unlocked_phonemes=unlocked_phonemes,
            total_kana=92,
            total_phonemes=24,
        ),
        ai_stats=today_snap.ai_stats_json,
    )


__all__ = [
    "build_dashboard_metrics_response",
    "record_reading_session",
    "refresh_daily_metrics_snapshot",
]
