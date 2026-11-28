"""Database client abstraction, LiveSupabaseStore, and SQLite OfflineSupabaseStore (F05)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import secrets
import sqlite3
import threading
from typing import Any, Iterator, Sequence
import uuid

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

from config import DEFAULT_USER_ID, UserCognitiveProfile, WorkerSettings, get_settings
from schemas import (
    CommuteFlagRow,
    ConceptLedgerRow,
    DailyMetricsSnapshotRow,
    DailyStudyPlanRow,
    DossierRow,
    LexicalLedgerRow,
    PulseSummaryZh,
    SourceSubscriptionRow,
    StudyArticleRow,
    ThesisCardRow,
    UserProfileRow,
    WorkerJobRunRow,
    WorkerNodeRow,
)

try:
    from supabase import ClientOptions, create_client as create_supabase_sdk_client
except ImportError:  # pragma: no cover - optional in stripped environments
    ClientOptions = None  # type: ignore[assignment]
    create_supabase_sdk_client = None  # type: ignore[assignment]

try:
    from providers._genai_helpers import (
        _needs_socks_workaround,
        resolve_http_proxy_url,
    )
except Exception:  # pragma: no cover - defensive fallback
    def _needs_socks_workaround() -> bool:
        return False

    def resolve_http_proxy_url() -> str | None:
        return None


_UTC_FMT = "%Y-%m-%dT%H:%M:%S.%fZ"

_LEXICAL_CONTEXT_TEXT_COLS: tuple[str, ...] = (
    "context_sentence",
    "context_translation_zh",
    "context_meaning_zh",
    "base_meaning_zh",
    "nuance_bridge_zh",
    "source_article_id",
    "audio_r2_key",
)
_LEXICAL_CONTEXT_REAL_COLS: tuple[str, ...] = (
    "audio_clip_start_sec",
    "audio_clip_end_sec",
)
_LEXICAL_CONTEXT_COLS: tuple[str, ...] = (
    *_LEXICAL_CONTEXT_TEXT_COLS,
    *_LEXICAL_CONTEXT_REAL_COLS,
)


def _get_optional_row_attr(row: Any, name: str) -> Any:
    val = getattr(row, name, None)
    if val is not None:
        return val
    extra = getattr(row, "model_extra", None)
    if isinstance(extra, dict):
        return extra.get(name)
    return None


def normalize_utc_dt(value: datetime | str | None) -> datetime | None:
    """Parse or convert a datetime/ISO string into a timezone-aware UTC datetime."""
    if value is None:
        return None
    if isinstance(value, str):
        raw = value.strip()
        if raw.endswith("Z"):
            raw = f"{raw[:-1]}+00:00"
        dt = datetime.fromisoformat(raw)
    elif isinstance(value, datetime):
        dt = value
    else:
        raise TypeError(f"Expected datetime, str, or None, got {type(value)!r}")
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def normalize_utc_iso(value: datetime | str | None) -> str | None:
    """Format a datetime/ISO string as fixed-width UTC YYYY-MM-DDTHH:MM:SS.ffffffZ."""
    dt = normalize_utc_dt(value)
    if dt is None:
        return None
    return dt.strftime(_UTC_FMT)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _json_dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _json_loads(value: Any, default: Any) -> Any:
    if value is None:
        return default
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return default
        return json.loads(stripped)
    return default


def _deterministic_flag_id(user_id: str, event_id: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_OID, f"{user_id}:commute_flag:{event_id}"))


class DatabaseStore(ABC):
    """Abstract repository covering all 8 Supabase tables, metabolism RPC, and event dedup."""

    # --- 1. user_profiles ---
    @abstractmethod
    def get_user_profile(self, user_id: str) -> UserProfileRow | None: ...

    @abstractmethod
    def upsert_user_profile(self, row: UserProfileRow) -> UserProfileRow: ...

    def ensure_default_profile(
        self, profile: UserCognitiveProfile | None = None
    ) -> UserProfileRow:
        prof = profile or UserCognitiveProfile()
        existing = self.get_user_profile(prof.user_id)
        if existing is not None:
            return existing
        row = UserProfileRow(**prof.to_db_row())
        return self.upsert_user_profile(row)

    def update_lang_profile(
        self,
        user_id: str,
        *,
        unlocked_kana: Sequence[str] | None = None,
        unlocked_phonemes: Sequence[str] | None = None,
        vocab_mastered_delta: dict[str, int] | None = None,
    ) -> UserProfileRow:
        profile = self.get_user_profile(user_id)
        if profile is None:
            profile = self.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
        lang_profile = dict(profile.lang_profile)
        if unlocked_kana:
            ja = dict(lang_profile.get("ja", {}))
            merged = list(dict.fromkeys([*ja.get("unlocked_kana", []), *unlocked_kana]))
            ja["unlocked_kana"] = merged
            lang_profile["ja"] = ja
        if unlocked_phonemes:
            de = dict(lang_profile.get("de", {}))
            merged = list(
                dict.fromkeys([*de.get("unlocked_phonemes", []), *unlocked_phonemes])
            )
            de["unlocked_phonemes"] = merged
            lang_profile["de"] = de
        if vocab_mastered_delta:
            for lang, delta in vocab_mastered_delta.items():
                if lang in ("ja", "de"):
                    section = dict(lang_profile.get(lang, {}))
                    section["vocab_mastered"] = max(
                        0, int(section.get("vocab_mastered", 0)) + int(delta)
                    )
                    lang_profile[lang] = section
        updated = profile.model_copy(
            update={"lang_profile": lang_profile, "updated_at": _utc_now()}
        )
        return self.upsert_user_profile(updated)

    # --- 2. source_subscriptions ---
    @abstractmethod
    def upsert_source_subscription(
        self, row: SourceSubscriptionRow
    ) -> SourceSubscriptionRow: ...

    @abstractmethod
    def list_source_subscriptions(
        self,
        user_id: str,
        *,
        active_only: bool = True,
        lang: str | None = None,
        domain: str | None = None,
    ) -> list[SourceSubscriptionRow]: ...

    # --- 3. study_articles ---
    @abstractmethod
    def upsert_article(self, row: StudyArticleRow) -> StudyArticleRow: ...

    @abstractmethod
    def get_article(
        self, article_id: str, user_id: str, *, include_deleted: bool = False
    ) -> StudyArticleRow | None: ...

    @abstractmethod
    def find_article_by_url(
        self, user_id: str, original_url: str, *, include_deleted: bool = True
    ) -> StudyArticleRow | None: ...

    def find_articles_by_urls(
        self, user_id: str, urls: Sequence[str], *, include_deleted: bool = True
    ) -> dict[str, StudyArticleRow]:
        found: dict[str, StudyArticleRow] = {}
        for url in dict.fromkeys(u for u in urls if u):
            row = self.find_article_by_url(user_id, url, include_deleted=include_deleted)
            if row is not None and row.original_url:
                found[row.original_url] = row
        return found

    @abstractmethod
    def list_articles(
        self,
        user_id: str,
        *,
        funnel_stage: str | None = None,
        funnel_stages: Sequence[str] | None = None,
        read_status: str | None = None,
        cluster_id: str | None = None,
        include_deleted: bool = False,
        limit: int = 50,
    ) -> list[StudyArticleRow]: ...

    @abstractmethod
    def update_article(
        self, article_id: str, user_id: str, patch: dict[str, Any]
    ) -> StudyArticleRow: ...

    @abstractmethod
    def delete_article(self, article_id: str, user_id: str) -> bool: ...

    @abstractmethod
    def metabolize_expired_articles(
        self, target_user: str, *, now: datetime | None = None
    ) -> list[tuple[str, str | None]]: ...

    # --- 4. lexical_ledger ---
    @abstractmethod
    def get_lexical_entry(
        self, user_id: str, lang: str, lemma: str
    ) -> LexicalLedgerRow | None: ...

    @abstractmethod
    def upsert_lexical_entry(self, row: LexicalLedgerRow) -> LexicalLedgerRow: ...

    @abstractmethod
    def list_lexical_entries(
        self,
        user_id: str,
        *,
        lang: str | None = None,
        max_tier: int | None = None,
    ) -> list[LexicalLedgerRow]: ...

    @abstractmethod
    def list_due_lexical_entries(
        self,
        user_id: str,
        *,
        before: datetime | None = None,
        lang: str | None = None,
        limit: int = 50,
    ) -> list[LexicalLedgerRow]: ...

    # --- 5. concept_ledger ---
    @abstractmethod
    def get_concept(
        self, user_id: str, canonical_key: str
    ) -> ConceptLedgerRow | None: ...

    @abstractmethod
    def upsert_concept(self, row: ConceptLedgerRow) -> ConceptLedgerRow: ...

    @abstractmethod
    def list_concepts(
        self, user_id: str, *, domain: str | None = None
    ) -> list[ConceptLedgerRow]: ...

    # --- 6. commute_flags ---
    @abstractmethod
    def create_commute_flag(
        self, row: CommuteFlagRow, *, event_id: str | None = None
    ) -> tuple[CommuteFlagRow, bool]: ...

    @abstractmethod
    def get_commute_flag(
        self, flag_id: str, user_id: str
    ) -> CommuteFlagRow | None: ...

    @abstractmethod
    def list_commute_flags(
        self,
        user_id: str,
        *,
        inbox_status: str | None = None,
        limit: int = 100,
    ) -> list[CommuteFlagRow]: ...

    @abstractmethod
    def update_commute_flag(
        self, flag_id: str, user_id: str, patch: dict[str, Any]
    ) -> CommuteFlagRow: ...

    # --- 7. dossiers ---
    @abstractmethod
    def get_dossier(
        self, dossier_id: str, user_id: str, *, include_deleted: bool = False
    ) -> DossierRow | None: ...

    @abstractmethod
    def get_dossier_by_slug(
        self, user_id: str, slug: str, *, include_deleted: bool = False
    ) -> DossierRow | None: ...

    @abstractmethod
    def upsert_dossier(self, row: DossierRow) -> DossierRow: ...

    @abstractmethod
    def list_dossiers(
        self,
        user_id: str,
        *,
        domain: str | None = None,
        include_deleted: bool = False,
    ) -> list[DossierRow]: ...

    # --- 8. thesis_cards ---
    @abstractmethod
    def upsert_thesis_card(self, row: ThesisCardRow) -> ThesisCardRow: ...

    @abstractmethod
    def get_thesis_card(
        self, card_id: str, user_id: str, *, include_deleted: bool = False
    ) -> ThesisCardRow | None: ...

    @abstractmethod
    def list_thesis_cards(
        self,
        user_id: str,
        *,
        dossier_id: str | None = None,
        include_deleted: bool = False,
    ) -> list[ThesisCardRow]: ...

    @abstractmethod
    def update_thesis_card(
        self, card_id: str, user_id: str, patch: dict[str, Any]
    ) -> ThesisCardRow: ...

    # --- Idempotent event deduplication ---
    @abstractmethod
    def has_processed_event(self, user_id: str, event_id: str) -> bool: ...

    @abstractmethod
    def record_processed_event(
        self,
        user_id: str,
        event_id: str,
        *,
        kind: str,
        result: dict[str, Any] | None = None,
    ) -> bool: ...

    @contextmanager
    def event_guard(self, user_id: str) -> Iterator[None]:
        """Serialize per-user event check/apply/record transitions."""
        del user_id
        yield

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Provide an atomic transaction boundary when supported by the store."""
        yield

    def claim_processed_event(
        self, user_id: str, event_id: str, *, kind: str
    ) -> bool:
        """Atomically claim an event_id before applying side effects."""
        return self.record_processed_event(user_id, event_id, kind=kind, result=None)

    def finalize_processed_event(
        self,
        user_id: str,
        event_id: str,
        *,
        kind: str,
        result: dict[str, Any] | None = None,
    ) -> None:
        """Persist final event result metadata after applying side effects."""
        self.record_processed_event(user_id, event_id, kind=kind, result=result)

    def release_processed_event(self, user_id: str, event_id: str) -> None:
        """Release a claimed event_id if processing failed before persistence."""
        del user_id, event_id
        return None

    # --- v3.0 Distributed Coordination, Nodes, Job Leases & FSRS Inbox ---
    def acquire_job_lease(
        self,
        *,
        user_id: str,
        job_key: str,
        job_type: str,
        owner_run_id: str,
        lease_seconds: int = 180,
        checkpoint: dict[str, Any] | None = None,
    ) -> tuple[bool, WorkerJobRunRow]:
        raise NotImplementedError

    def renew_job_lease(
        self,
        *,
        job_id: str,
        owner_run_id: str,
        lease_seconds: int = 180,
        checkpoint: dict[str, Any] | None = None,
    ) -> bool:
        raise NotImplementedError

    def finish_job_run(
        self,
        *,
        job_id: str,
        owner_run_id: str,
        status: str,
        checkpoint: dict[str, Any] | None = None,
        result: dict[str, Any] | None = None,
        error_text: str | None = None,
    ) -> bool:
        raise NotImplementedError

    def get_job_run(self, job_id: str, user_id: str) -> WorkerJobRunRow | None:
        raise NotImplementedError

    def list_job_runs(
        self,
        user_id: str,
        *,
        job_key: str | None = None,
        statuses: Sequence[str] | None = None,
        limit: int = 20,
    ) -> list[WorkerJobRunRow]:
        raise NotImplementedError

    def claim_pending_commute_flags(
        self,
        user_id: str,
        owner_run_id: str,
        *,
        limit: int = 10,
        claim_seconds: int = 180,
        max_attempts: int = 3,
    ) -> list[CommuteFlagRow]:
        raise NotImplementedError

    def upsert_worker_node(self, row: WorkerNodeRow) -> WorkerNodeRow:
        raise NotImplementedError

    def list_worker_nodes(self, user_id: str) -> list[WorkerNodeRow]:
        raise NotImplementedError

    def enqueue_fsrs_inbox_event(
        self, user_id: str, event_id: str, payload_json: dict[str, Any]
    ) -> bool:
        raise NotImplementedError

    def list_unprocessed_fsrs_inbox(
        self, user_id: str, *, limit: int = 100
    ) -> list[dict[str, Any]]:
        raise NotImplementedError

    def mark_fsrs_inbox_processed(
        self, user_id: str, event_ids: Sequence[str]
    ) -> int:
        raise NotImplementedError

    # --- v3.0 Worker AI Routing Config & Private Podcast Feed Token ---
    def get_ai_routing_config(self, user_id: str) -> dict[str, Any]:
        raise NotImplementedError

    def upsert_ai_routing_config(
        self,
        user_id: str,
        routing_json: dict[str, Any],
        *,
        config_version: int | None = None,
        podcast_feed_token: str | None = None,
    ) -> dict[str, Any]:
        raise NotImplementedError

    def rotate_podcast_feed_token(self, user_id: str) -> str:
        raise NotImplementedError

    # --- v3.0 Daily Study Plans & Real Metrics Snapshots (M3) ---
    def get_daily_study_plan(
        self, user_id: str, plan_date: str, mode: str = "FOCUS_20M"
    ) -> DailyStudyPlanRow | None:
        raise NotImplementedError

    def upsert_daily_study_plan(self, row: DailyStudyPlanRow) -> DailyStudyPlanRow:
        raise NotImplementedError

    def get_daily_metrics_snapshot(
        self, user_id: str, snapshot_date: str
    ) -> DailyMetricsSnapshotRow | None:
        raise NotImplementedError

    def upsert_daily_metrics_snapshot(
        self, row: DailyMetricsSnapshotRow
    ) -> DailyMetricsSnapshotRow:
        raise NotImplementedError

    def list_daily_metrics_snapshots(
        self, user_id: str, *, limit: int = 30
    ) -> list[DailyMetricsSnapshotRow]:
        raise NotImplementedError

    def close(self) -> None:  # pragma: no cover - optional lifecycle hook
        return None


_OFFLINE_DDL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_profiles (
    user_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT 'Owner',
    lang_profile TEXT NOT NULL,
    commute_prefs TEXT NOT NULL,
    byok_settings TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    source_type TEXT NOT NULL CHECK (source_type IN ('rss_full', 'rss_headline_only', 'arxiv_api', 'podcast_rss')),
    feed_url TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS study_articles (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    source_id TEXT REFERENCES source_subscriptions(id) ON DELETE SET NULL,
    same_event_cluster_id TEXT,
    funnel_stage TEXT NOT NULL CHECK (funnel_stage IN ('L0_RAW', 'L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST', 'COLD_ARCHIVE')),
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('auto_feed', 'bookmarklet', 'manual_url', 'manual_pdf')),
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de', 'tri_relay')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    title TEXT NOT NULL,
    original_url TEXT,
    pulse_summary_zh TEXT,
    r2_bundle_key TEXT,
    r2_audio_key TEXT,
    audio_duration_sec REAL,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    read_status TEXT NOT NULL DEFAULT 'unread' CHECK (read_status IN ('unread', 'in_progress', 'completed', 'fluency_loop')),
    published_at TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    user_edited_at TEXT,
    deleted_at TEXT,
    bundle_updated_at TEXT,
    deep_analysis_status TEXT NOT NULL DEFAULT 'ready'
);

CREATE INDEX IF NOT EXISTS idx_articles_active_magazine
    ON study_articles (user_id, funnel_stage, expires_at);
CREATE INDEX IF NOT EXISTS idx_articles_cluster
    ON study_articles (user_id, same_event_cluster_id);

CREATE TABLE IF NOT EXISTS lexical_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    lemma TEXT NOT NULL,
    surface_forms TEXT NOT NULL DEFAULT '[]',
    pos_or_kind TEXT NOT NULL DEFAULT 'vocab' CHECK (pos_or_kind IN ('vocab', 'collocation', 'syntax_pattern')),
    zh_core_gloss TEXT NOT NULL,
    spoken_counterpart TEXT,
    false_friend_note TEXT,
    scaffold_tier INTEGER NOT NULL DEFAULT 0 CHECK (scaffold_tier BETWEEN 0 AND 3),
    fsrs_state INTEGER NOT NULL DEFAULT 0,
    fsrs_stability REAL NOT NULL DEFAULT 0.0,
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    last_review_at TEXT,
    next_review_at TEXT NOT NULL,
    fsrs_card_raw TEXT NOT NULL DEFAULT '{}',
    explicit_reps INTEGER NOT NULL DEFAULT 0,
    implicit_reps INTEGER NOT NULL DEFAULT 0,
    triage_origin TEXT NOT NULL DEFAULT 'standard',
    bridge_source_lang TEXT,
    error_category_tag TEXT,
    leech_rehab_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT,
    context_sentence TEXT,
    context_translation_zh TEXT,
    context_meaning_zh TEXT,
    base_meaning_zh TEXT,
    nuance_bridge_zh TEXT,
    source_article_id TEXT,
    audio_r2_key TEXT,
    audio_clip_start_sec REAL,
    audio_clip_end_sec REAL,
    UNIQUE (user_id, lang, lemma)
);

CREATE INDEX IF NOT EXISTS idx_lexical_due
    ON lexical_ledger (user_id, lang, next_review_at)
    WHERE scaffold_tier < 3;

CREATE TABLE IF NOT EXISTS concept_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    canonical_key TEXT NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    depth_level INTEGER NOT NULL DEFAULT 1 CHECK (depth_level BETWEEN 1 AND 3),
    trilingual_terms TEXT NOT NULL DEFAULT '{"en":"","ja":"","de":""}',
    mastery_notes TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, canonical_key)
);

CREATE TABLE IF NOT EXISTS commute_flags (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    article_id TEXT NOT NULL REFERENCES study_articles(id) ON DELETE CASCADE,
    paragraph_id TEXT NOT NULL,
    sentence_id TEXT,
    selected_text TEXT,
    audio_sec REAL,
    track_hint TEXT NOT NULL DEFAULT 'both' CHECK (track_hint IN ('track_a_lang', 'track_b_domain', 'both')),
    voice_memo_r2_key TEXT,
    voice_memo_transcript TEXT,
    prewarmed_blue_card TEXT,
    prewarmed_gold_card TEXT,
    inbox_status TEXT NOT NULL DEFAULT 'pending' CHECK (inbox_status IN ('pending', 'processing', 'prewarmed', 'resolved', 'failed')),
    created_at TEXT NOT NULL,
    claimed_by TEXT,
    claim_expires_at TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
);

CREATE TABLE IF NOT EXISTS dossiers (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    evolving_synthesis TEXT,
    updated_at TEXT NOT NULL,
    user_edited_at TEXT,
    deleted_at TEXT,
    UNIQUE (user_id, slug)
);

CREATE TABLE IF NOT EXISTS thesis_cards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    dossier_id TEXT NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    source_article_id TEXT REFERENCES study_articles(id) ON DELETE SET NULL,
    paragraph_anchor TEXT,
    core_claim TEXT NOT NULL,
    causal_dominoes TEXT NOT NULL DEFAULT '[]',
    counter_steelman TEXT,
    key_foreign_expressions TEXT DEFAULT '[]',
    fsrs_stability REAL NOT NULL DEFAULT 3.0,
    next_review_at TEXT NOT NULL,
    fsrs_card_raw TEXT NOT NULL DEFAULT '{}',
    exported_md_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    user_edited_at TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS _processed_events (
    user_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    result_json TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, event_id)
);

CREATE TABLE IF NOT EXISTS worker_nodes (
    node_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    tailscale_url TEXT,
    priority INTEGER NOT NULL DEFAULT 20,
    last_heartbeat_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'online',
    capabilities_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS worker_job_runs (
    job_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    job_key TEXT NOT NULL,
    job_type TEXT NOT NULL,
    owner_run_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'aborted')),
    lease_expires_at TEXT NOT NULL,
    checkpoint_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error_text TEXT
);

CREATE TABLE IF NOT EXISTS fsrs_event_inbox (
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    processed_at TEXT,
    PRIMARY KEY (user_id, event_id)
);

CREATE TABLE IF NOT EXISTS worker_ai_routing_config (
    user_id TEXT PRIMARY KEY REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    routing_json TEXT NOT NULL DEFAULT '{}',
    config_version INTEGER NOT NULL DEFAULT 1,
    podcast_feed_token TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_study_plans (
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    plan_date TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('COMMUTE_10M', 'FOCUS_20M', 'DEEP_45M')),
    plan_json TEXT NOT NULL DEFAULT '{}',
    ai_meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, plan_date, mode)
);

CREATE TABLE IF NOT EXISTS daily_metrics_snapshots (
    user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    snapshot_date TEXT NOT NULL,
    real_coverage_pct REAL,
    coverage_is_estimated INTEGER NOT NULL DEFAULT 1,
    scaffolds_per_1k REAL,
    reading_wpm REAL,
    articles_completed INTEGER NOT NULL DEFAULT 0,
    focus_minutes REAL NOT NULL DEFAULT 0.0,
    ai_stats_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, snapshot_date)
);
"""


class OfflineSupabaseStore(DatabaseStore):
    """SQLite-backed offline store enforcing 0001_initial_schema.sql constraints and metabolism."""

    def __init__(
        self,
        db_path: str | Path = ":memory:",
        default_profile: UserCognitiveProfile | None = None,
    ) -> None:
        self._lock = threading.RLock()
        self._tx_depth = 0
        if str(db_path) != ":memory:":
            path = Path(db_path)
            path.parent.mkdir(parents=True, exist_ok=True)
            target = str(path)
        else:
            target = ":memory:"
        self._db_path = target
        self._conn = sqlite3.connect(
            target,
            check_same_thread=False,
            isolation_level=None,
        )
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(_OFFLINE_DDL)
            self._ensure_v3_sqlite_columns()
        self.ensure_default_profile(UserCognitiveProfile(user_id=DEFAULT_USER_ID))
        if default_profile is not None and default_profile.user_id != DEFAULT_USER_ID:
            self.ensure_default_profile(default_profile)

    def _ensure_v3_sqlite_columns(self) -> None:
        migrations: dict[str, list[tuple[str, str]]] = {
            "study_articles": [
                ("updated_at", "TEXT"),
                ("user_edited_at", "TEXT"),
                ("deleted_at", "TEXT"),
                ("bundle_updated_at", "TEXT"),
                ("deep_analysis_status", "TEXT NOT NULL DEFAULT 'ready'"),
            ],
            "lexical_ledger": [
                ("explicit_reps", "INTEGER NOT NULL DEFAULT 0"),
                ("implicit_reps", "INTEGER NOT NULL DEFAULT 0"),
                ("triage_origin", "TEXT NOT NULL DEFAULT 'standard'"),
                ("bridge_source_lang", "TEXT"),
                ("error_category_tag", "TEXT"),
                ("leech_rehab_count", "INTEGER NOT NULL DEFAULT 0"),
                ("updated_at", "TEXT"),
                ("context_sentence", "TEXT"),
                ("context_translation_zh", "TEXT"),
                ("context_meaning_zh", "TEXT"),
                ("base_meaning_zh", "TEXT"),
                ("nuance_bridge_zh", "TEXT"),
                ("source_article_id", "TEXT"),
                ("audio_r2_key", "TEXT"),
                ("audio_clip_start_sec", "REAL"),
                ("audio_clip_end_sec", "REAL"),
            ],
            "commute_flags": [
                ("claimed_by", "TEXT"),
                ("claim_expires_at", "TEXT"),
                ("attempt_count", "INTEGER NOT NULL DEFAULT 0"),
                ("last_error", "TEXT"),
            ],
            "dossiers": [
                ("user_edited_at", "TEXT"),
                ("deleted_at", "TEXT"),
            ],
            "thesis_cards": [
                ("updated_at", "TEXT"),
                ("user_edited_at", "TEXT"),
                ("deleted_at", "TEXT"),
            ],
        }
        for table, cols in migrations.items():
            existing = {
                r["name"]
                for r in self._conn.execute(f"PRAGMA table_info({table})").fetchall()
            }
            for col_name, col_def in cols:
                if col_name not in existing:
                    self._conn.execute(
                        f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}"
                    )

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _assert_row_ownership(self, table: str, row_id: str, user_id: str) -> None:
        existing = self._conn.execute(
            f"SELECT user_id FROM {table} WHERE id = ?",
            (row_id,),
        ).fetchone()
        if existing is not None and existing["user_id"] != user_id:
            raise PermissionError(
                f"Cross-user id collision on {table}.id={row_id}: "
                f"owned by {existing['user_id']}, cannot write as {user_id}."
            )

    @contextmanager
    def event_guard(self, user_id: str) -> Iterator[None]:
        del user_id
        with self._lock:
            yield

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with self._lock:
            if self._tx_depth == 0:
                self._conn.execute("BEGIN IMMEDIATE")
                self._tx_depth += 1
                try:
                    yield
                    self._conn.execute("COMMIT")
                except Exception:
                    self._conn.execute("ROLLBACK")
                    raise
                finally:
                    self._tx_depth -= 1
            else:
                sp = f"sp_{self._tx_depth}"
                self._conn.execute(f"SAVEPOINT {sp}")
                self._tx_depth += 1
                try:
                    yield
                    self._conn.execute(f"RELEASE SAVEPOINT {sp}")
                except Exception:
                    self._conn.execute(f"ROLLBACK TO SAVEPOINT {sp}")
                    self._conn.execute(f"RELEASE SAVEPOINT {sp}")
                    raise
                finally:
                    self._tx_depth -= 1

    # --- Row deserializers ---
    @staticmethod
    def _row_to_user_profile(row: sqlite3.Row) -> UserProfileRow:
        return UserProfileRow(
            user_id=row["user_id"],
            display_name=row["display_name"],
            lang_profile=_json_loads(row["lang_profile"], {}),
            commute_prefs=_json_loads(row["commute_prefs"], {}),
            byok_settings=_json_loads(row["byok_settings"], {}),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _row_to_subscription(row: sqlite3.Row) -> SourceSubscriptionRow:
        return SourceSubscriptionRow(
            id=row["id"],
            user_id=row["user_id"],
            name=row["name"],
            lang=row["lang"],
            domain=row["domain"],
            source_type=row["source_type"],
            feed_url=row["feed_url"],
            is_active=bool(row["is_active"]),
            created_at=row["created_at"],
        )

    @staticmethod
    def _row_to_article(row: sqlite3.Row) -> StudyArticleRow:
        pulse = _json_loads(row["pulse_summary_zh"], None)
        return StudyArticleRow(
            id=row["id"],
            user_id=row["user_id"],
            source_id=row["source_id"],
            same_event_cluster_id=row["same_event_cluster_id"],
            funnel_stage=row["funnel_stage"],
            ingest_origin=row["ingest_origin"],
            lang=row["lang"],
            domain=row["domain"],
            title=row["title"],
            original_url=row["original_url"],
            pulse_summary_zh=pulse,
            r2_bundle_key=row["r2_bundle_key"],
            r2_audio_key=row["r2_audio_key"],
            audio_duration_sec=row["audio_duration_sec"],
            is_pinned=bool(row["is_pinned"]),
            read_status=row["read_status"],
            published_at=row["published_at"],
            expires_at=row["expires_at"],
            created_at=row["created_at"],
            updated_at=row["updated_at"] if "updated_at" in row.keys() else None,
            user_edited_at=row["user_edited_at"] if "user_edited_at" in row.keys() else None,
            deleted_at=row["deleted_at"] if "deleted_at" in row.keys() else None,
            bundle_updated_at=row["bundle_updated_at"] if "bundle_updated_at" in row.keys() else None,
            deep_analysis_status=(
                row["deep_analysis_status"]
                if "deep_analysis_status" in row.keys() and row["deep_analysis_status"]
                else "ready"
            ),
        )

    @staticmethod
    def _row_to_lexical(row: sqlite3.Row) -> LexicalLedgerRow:
        keys = set(row.keys())
        data: dict[str, Any] = {
            "id": row["id"],
            "user_id": row["user_id"],
            "lang": row["lang"],
            "lemma": row["lemma"],
            "surface_forms": _json_loads(row["surface_forms"], []),
            "pos_or_kind": row["pos_or_kind"],
            "zh_core_gloss": row["zh_core_gloss"],
            "spoken_counterpart": row["spoken_counterpart"],
            "false_friend_note": row["false_friend_note"],
            "scaffold_tier": int(row["scaffold_tier"]),
            "fsrs_state": int(row["fsrs_state"]),
            "fsrs_stability": float(row["fsrs_stability"]),
            "fsrs_difficulty": float(row["fsrs_difficulty"]),
            "reps": int(row["reps"]),
            "lapses": int(row["lapses"]),
            "last_review_at": row["last_review_at"],
            "next_review_at": row["next_review_at"],
            "fsrs_card_raw": _json_loads(row["fsrs_card_raw"], {}),
            "explicit_reps": int(row["explicit_reps"]) if "explicit_reps" in keys and row["explicit_reps"] is not None else 0,
            "implicit_reps": int(row["implicit_reps"]) if "implicit_reps" in keys and row["implicit_reps"] is not None else 0,
            "triage_origin": str(row["triage_origin"]) if "triage_origin" in keys and row["triage_origin"] else "standard",
            "bridge_source_lang": row["bridge_source_lang"] if "bridge_source_lang" in keys else None,
            "error_category_tag": row["error_category_tag"] if "error_category_tag" in keys else None,
            "leech_rehab_count": int(row["leech_rehab_count"]) if "leech_rehab_count" in keys and row["leech_rehab_count"] is not None else 0,
            "updated_at": row["updated_at"] if "updated_at" in keys else None,
        }
        declared_fields = getattr(LexicalLedgerRow, "model_fields", {})
        for col in _LEXICAL_CONTEXT_TEXT_COLS:
            if col in declared_fields and col in keys:
                data[col] = row[col]
        for col in _LEXICAL_CONTEXT_REAL_COLS:
            if col in declared_fields and col in keys:
                data[col] = float(row[col]) if row[col] is not None else None
        return LexicalLedgerRow(**data)

    @staticmethod
    def _row_to_concept(row: sqlite3.Row) -> ConceptLedgerRow:
        return ConceptLedgerRow(
            id=row["id"],
            user_id=row["user_id"],
            canonical_key=row["canonical_key"],
            domain=row["domain"],
            depth_level=int(row["depth_level"]),
            trilingual_terms=_json_loads(
                row["trilingual_terms"], {"en": "", "ja": "", "de": ""}
            ),
            mastery_notes=row["mastery_notes"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _row_to_flag(row: sqlite3.Row) -> CommuteFlagRow:
        keys = set(row.keys())
        return CommuteFlagRow(
            id=row["id"],
            user_id=row["user_id"],
            article_id=row["article_id"],
            paragraph_id=row["paragraph_id"],
            sentence_id=row["sentence_id"],
            selected_text=row["selected_text"],
            audio_sec=row["audio_sec"],
            track_hint=row["track_hint"],
            voice_memo_r2_key=row["voice_memo_r2_key"],
            voice_memo_transcript=row["voice_memo_transcript"],
            prewarmed_blue_card=_json_loads(row["prewarmed_blue_card"], None),
            prewarmed_gold_card=_json_loads(row["prewarmed_gold_card"], None),
            inbox_status=row["inbox_status"],
            created_at=row["created_at"],
            claimed_by=row["claimed_by"] if "claimed_by" in keys else None,
            claim_expires_at=row["claim_expires_at"] if "claim_expires_at" in keys else None,
            attempt_count=int(row["attempt_count"]) if "attempt_count" in keys and row["attempt_count"] is not None else 0,
            last_error=row["last_error"] if "last_error" in keys else None,
        )

    @staticmethod
    def _row_to_dossier(row: sqlite3.Row) -> DossierRow:
        keys = set(row.keys())
        return DossierRow(
            id=row["id"],
            user_id=row["user_id"],
            slug=row["slug"],
            title=row["title"],
            domain=row["domain"],
            evolving_synthesis=row["evolving_synthesis"],
            updated_at=row["updated_at"],
            user_edited_at=row["user_edited_at"] if "user_edited_at" in keys else None,
            deleted_at=row["deleted_at"] if "deleted_at" in keys else None,
        )

    @staticmethod
    def _row_to_thesis(row: sqlite3.Row) -> ThesisCardRow:
        keys = set(row.keys())
        return ThesisCardRow(
            id=row["id"],
            user_id=row["user_id"],
            dossier_id=row["dossier_id"],
            source_article_id=row["source_article_id"],
            paragraph_anchor=row["paragraph_anchor"],
            core_claim=row["core_claim"],
            causal_dominoes=_json_loads(row["causal_dominoes"], []),
            counter_steelman=row["counter_steelman"],
            key_foreign_expressions=_json_loads(row["key_foreign_expressions"], []),
            fsrs_stability=float(row["fsrs_stability"]),
            next_review_at=row["next_review_at"],
            fsrs_card_raw=_json_loads(row["fsrs_card_raw"], {}),
            exported_md_at=row["exported_md_at"],
            created_at=row["created_at"],
            updated_at=row["updated_at"] if "updated_at" in keys else None,
            user_edited_at=row["user_edited_at"] if "user_edited_at" in keys else None,
            deleted_at=row["deleted_at"] if "deleted_at" in keys else None,
        )

    @staticmethod
    def _row_to_worker_node(row: sqlite3.Row) -> WorkerNodeRow:
        return WorkerNodeRow(
            node_id=row["node_id"],
            user_id=row["user_id"],
            display_name=row["display_name"],
            tailscale_url=row["tailscale_url"],
            priority=int(row["priority"]),
            last_heartbeat_at=row["last_heartbeat_at"],
            status=row["status"],
            capabilities_json=_json_loads(row["capabilities_json"], {}),
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _row_to_job_run(row: sqlite3.Row) -> WorkerJobRunRow:
        return WorkerJobRunRow(
            job_id=row["job_id"],
            user_id=row["user_id"],
            job_key=row["job_key"],
            job_type=row["job_type"],
            owner_run_id=row["owner_run_id"],
            status=row["status"],
            lease_expires_at=row["lease_expires_at"],
            checkpoint_json=_json_loads(row["checkpoint_json"], {}),
            result_json=_json_loads(row["result_json"], None),
            started_at=row["started_at"],
            finished_at=row["finished_at"],
            error_text=row["error_text"],
        )

    # --- 1. user_profiles ---
    def get_user_profile(self, user_id: str) -> UserProfileRow | None:
        with self._lock:
            cur = self._conn.execute(
                "SELECT * FROM user_profiles WHERE user_id = ?", (user_id,)
            )
            row = cur.fetchone()
            return self._row_to_user_profile(row) if row else None

    def upsert_user_profile(self, row: UserProfileRow) -> UserProfileRow:
        now_iso = normalize_utc_iso(_utc_now())
        created_at = normalize_utc_iso(row.created_at) or now_iso
        updated_at = normalize_utc_iso(row.updated_at) or now_iso
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO user_profiles (
                    user_id, display_name, lang_profile, commute_prefs,
                    byok_settings, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    display_name = excluded.display_name,
                    lang_profile = excluded.lang_profile,
                    commute_prefs = excluded.commute_prefs,
                    byok_settings = excluded.byok_settings,
                    updated_at = excluded.updated_at
                """,
                (
                    row.user_id,
                    row.display_name,
                    _json_dumps(row.lang_profile),
                    _json_dumps(row.commute_prefs),
                    _json_dumps(row.byok_settings),
                    created_at,
                    updated_at,
                ),
            )
            fetched = self.get_user_profile(row.user_id)
            if fetched is None:
                raise RuntimeError(f"Failed to reload user_profile for {row.user_id}")
            return fetched

    # --- 2. source_subscriptions ---
    def upsert_source_subscription(
        self, row: SourceSubscriptionRow
    ) -> SourceSubscriptionRow:
        created_at = normalize_utc_iso(row.created_at) or normalize_utc_iso(_utc_now())
        with self._lock:
            self._assert_row_ownership("source_subscriptions", row.id, row.user_id)
            self._conn.execute(
                """
                INSERT INTO source_subscriptions (
                    id, user_id, name, lang, domain, source_type, feed_url, is_active, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    lang = excluded.lang,
                    domain = excluded.domain,
                    source_type = excluded.source_type,
                    feed_url = excluded.feed_url,
                    is_active = excluded.is_active
                WHERE source_subscriptions.user_id = excluded.user_id
                """,
                (
                    row.id,
                    row.user_id,
                    row.name,
                    row.lang,
                    row.domain,
                    row.source_type,
                    row.feed_url,
                    1 if row.is_active else 0,
                    created_at,
                ),
            )
            cur = self._conn.execute(
                "SELECT * FROM source_subscriptions WHERE id = ? AND user_id = ?",
                (row.id, row.user_id),
            )
            saved = cur.fetchone()
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload source_subscription {row.id} for user {row.user_id}"
                )
            return self._row_to_subscription(saved)

    def list_source_subscriptions(
        self,
        user_id: str,
        *,
        active_only: bool = True,
        lang: str | None = None,
        domain: str | None = None,
    ) -> list[SourceSubscriptionRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if active_only:
            clauses.append("is_active = 1")
        if lang is not None:
            clauses.append("lang = ?")
            params.append(lang)
        if domain is not None:
            clauses.append("domain = ?")
            params.append(domain)
        sql = f"SELECT * FROM source_subscriptions WHERE {' AND '.join(clauses)} ORDER BY created_at DESC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_subscription(r) for r in rows]

    # --- 3. study_articles ---
    def upsert_article(self, row: StudyArticleRow) -> StudyArticleRow:
        now_iso = normalize_utc_iso(_utc_now())
        created_at = normalize_utc_iso(row.created_at) or now_iso
        updated_at = normalize_utc_iso(row.updated_at) or now_iso
        user_edited_at = normalize_utc_iso(row.user_edited_at)
        deleted_at = normalize_utc_iso(row.deleted_at)
        bundle_updated_at = normalize_utc_iso(row.bundle_updated_at)
        deep_analysis_status = row.deep_analysis_status or "ready"
        published_at = normalize_utc_iso(row.published_at)
        expires_at = normalize_utc_iso(row.expires_at)
        pulse = row.pulse_summary_zh
        if isinstance(pulse, PulseSummaryZh):
            pulse_json = _json_dumps(pulse.model_dump(mode="json"))
        elif pulse is not None:
            pulse_json = _json_dumps(pulse)
        else:
            pulse_json = None
        with self._lock:
            self._assert_row_ownership("study_articles", row.id, row.user_id)
            self._conn.execute(
                """
                INSERT INTO study_articles (
                    id, user_id, source_id, same_event_cluster_id, funnel_stage,
                    ingest_origin, lang, domain, title, original_url, pulse_summary_zh,
                    r2_bundle_key, r2_audio_key, audio_duration_sec, is_pinned,
                    read_status, published_at, expires_at, created_at,
                    updated_at, user_edited_at, deleted_at, bundle_updated_at,
                    deep_analysis_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    source_id = excluded.source_id,
                    same_event_cluster_id = excluded.same_event_cluster_id,
                    funnel_stage = excluded.funnel_stage,
                    ingest_origin = excluded.ingest_origin,
                    lang = excluded.lang,
                    domain = excluded.domain,
                    title = excluded.title,
                    original_url = excluded.original_url,
                    pulse_summary_zh = excluded.pulse_summary_zh,
                    r2_bundle_key = excluded.r2_bundle_key,
                    r2_audio_key = excluded.r2_audio_key,
                    audio_duration_sec = excluded.audio_duration_sec,
                    is_pinned = excluded.is_pinned,
                    read_status = excluded.read_status,
                    published_at = excluded.published_at,
                    expires_at = excluded.expires_at,
                    updated_at = excluded.updated_at,
                    user_edited_at = COALESCE(excluded.user_edited_at, study_articles.user_edited_at),
                    deleted_at = excluded.deleted_at,
                    bundle_updated_at = COALESCE(excluded.bundle_updated_at, study_articles.bundle_updated_at),
                    deep_analysis_status = excluded.deep_analysis_status
                WHERE study_articles.user_id = excluded.user_id
                """,
                (
                    row.id,
                    row.user_id,
                    row.source_id,
                    row.same_event_cluster_id,
                    row.funnel_stage,
                    row.ingest_origin,
                    row.lang,
                    row.domain,
                    row.title,
                    row.original_url,
                    pulse_json,
                    row.r2_bundle_key,
                    row.r2_audio_key,
                    row.audio_duration_sec,
                    1 if row.is_pinned else 0,
                    row.read_status,
                    published_at,
                    expires_at,
                    created_at,
                    updated_at,
                    user_edited_at,
                    deleted_at,
                    bundle_updated_at,
                    deep_analysis_status,
                ),
            )
            saved = self.get_article(row.id, row.user_id, include_deleted=True)
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload study_article {row.id} for user {row.user_id}"
                )
            return saved

    def get_article(
        self, article_id: str, user_id: str, *, include_deleted: bool = False
    ) -> StudyArticleRow | None:
        with self._lock:
            sql = "SELECT * FROM study_articles WHERE id = ? AND user_id = ?"
            if not include_deleted:
                sql += " AND deleted_at IS NULL"
            row = self._conn.execute(sql, (article_id, user_id)).fetchone()
            return self._row_to_article(row) if row else None

    def find_article_by_url(
        self, user_id: str, original_url: str, *, include_deleted: bool = True
    ) -> StudyArticleRow | None:
        with self._lock:
            sql = "SELECT * FROM study_articles WHERE user_id = ? AND original_url = ?"
            if not include_deleted:
                sql += " AND deleted_at IS NULL"
            sql += " LIMIT 1"
            row = self._conn.execute(sql, (user_id, original_url)).fetchone()
            return self._row_to_article(row) if row else None

    def find_articles_by_urls(
        self, user_id: str, urls: Sequence[str], *, include_deleted: bool = True
    ) -> dict[str, StudyArticleRow]:
        unique_urls = list(dict.fromkeys(u for u in urls if u))
        if not unique_urls:
            return {}
        placeholders = ", ".join("?" for _ in unique_urls)
        sql = f"SELECT * FROM study_articles WHERE user_id = ? AND original_url IN ({placeholders})"
        if not include_deleted:
            sql += " AND deleted_at IS NULL"
        with self._lock:
            rows = self._conn.execute(sql, [user_id, *unique_urls]).fetchall()
            out: dict[str, StudyArticleRow] = {}
            for r in rows:
                art = self._row_to_article(r)
                if art.original_url:
                    out[art.original_url] = art
            return out

    def list_articles(
        self,
        user_id: str,
        *,
        funnel_stage: str | None = None,
        funnel_stages: Sequence[str] | None = None,
        read_status: str | None = None,
        cluster_id: str | None = None,
        include_deleted: bool = False,
        limit: int = 50,
    ) -> list[StudyArticleRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if not include_deleted:
            clauses.append("deleted_at IS NULL")
        if funnel_stage is not None:
            clauses.append("funnel_stage = ?")
            params.append(funnel_stage)
        if funnel_stages:
            placeholders = ", ".join("?" for _ in funnel_stages)
            clauses.append(f"funnel_stage IN ({placeholders})")
            params.extend(funnel_stages)
        if read_status is not None:
            clauses.append("read_status = ?")
            params.append(read_status)
        if cluster_id is not None:
            clauses.append("same_event_cluster_id = ?")
            params.append(cluster_id)
        params.append(limit)
        sql = (
            f"SELECT * FROM study_articles WHERE {' AND '.join(clauses)} "
            "ORDER BY created_at DESC LIMIT ?"
        )
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_article(r) for r in rows]

    def update_article(
        self, article_id: str, user_id: str, patch: dict[str, Any]
    ) -> StudyArticleRow:
        existing = self.get_article(article_id, user_id)
        if existing is None:
            raise KeyError(f"Article {article_id} not found for user {user_id}")
        updated = existing.model_copy(update=patch)
        return self.upsert_article(updated)

    def delete_article(self, article_id: str, user_id: str) -> bool:
        """Soft-delete article preserving URL tombstone so daily ingest never re-fetches it."""
        now_iso = normalize_utc_iso(_utc_now())
        with self.transaction():
            cur = self._conn.execute(
                """
                UPDATE study_articles
                SET deleted_at = ?, user_edited_at = ?, updated_at = ?
                WHERE id = ? AND user_id = ? AND deleted_at IS NULL
                """,
                (now_iso, now_iso, now_iso, article_id, user_id),
            )
            return cur.rowcount > 0

    def metabolize_expired_articles(
        self, target_user: str, *, now: datetime | None = None
    ) -> list[tuple[str, str | None]]:
        cutoff_iso = normalize_utc_iso(now or _utc_now())
        assert cutoff_iso is not None
        with self.transaction():
            rows = self._conn.execute(
                """
                SELECT id, r2_audio_key
                FROM study_articles
                WHERE user_id = ?
                  AND deleted_at IS NULL
                  AND is_pinned = 0
                  AND funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
                  AND read_status = 'unread'
                  AND expires_at IS NOT NULL
                  AND expires_at < ?
                """,
                (target_user, cutoff_iso),
            ).fetchall()
            results = [(r["id"], r["r2_audio_key"]) for r in rows]
            if results:
                ids = [item[0] for item in results]
                placeholders = ", ".join("?" for _ in ids)
                self._conn.execute(
                    f"""
                    UPDATE study_articles
                    SET funnel_stage = 'COLD_ARCHIVE',
                        r2_audio_key = NULL,
                        updated_at = ?
                    WHERE id IN ({placeholders}) AND user_id = ?
                    """,
                    [cutoff_iso, *ids, target_user],
                )
            return results

    # --- 4. lexical_ledger ---
    def get_lexical_entry(
        self, user_id: str, lang: str, lemma: str
    ) -> LexicalLedgerRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM lexical_ledger WHERE user_id = ? AND lang = ? AND lemma = ?",
                (user_id, lang, lemma),
            ).fetchone()
            return self._row_to_lexical(row) if row else None

    def upsert_lexical_entry(self, row: LexicalLedgerRow) -> LexicalLedgerRow:
        last_review_at = normalize_utc_iso(row.last_review_at)
        next_review_at = normalize_utc_iso(row.next_review_at) or normalize_utc_iso(
            _utc_now()
        )
        updated_at = normalize_utc_iso(row.updated_at) or normalize_utc_iso(_utc_now())
        ctx_text_vals = tuple(_get_optional_row_attr(row, col) for col in _LEXICAL_CONTEXT_TEXT_COLS)
        ctx_real_vals = tuple(
            float(val) if val is not None else None
            for val in (_get_optional_row_attr(row, col) for col in _LEXICAL_CONTEXT_REAL_COLS)
        )
        with self._lock:
            self._assert_row_ownership("lexical_ledger", row.id, row.user_id)
            self._conn.execute(
                """
                INSERT INTO lexical_ledger (
                    id, user_id, lang, lemma, surface_forms, pos_or_kind,
                    zh_core_gloss, spoken_counterpart, false_friend_note,
                    scaffold_tier, fsrs_state, fsrs_stability, fsrs_difficulty,
                    reps, lapses, last_review_at, next_review_at, fsrs_card_raw,
                    explicit_reps, implicit_reps, triage_origin, bridge_source_lang,
                    error_category_tag, leech_rehab_count, updated_at,
                    context_sentence, context_translation_zh, context_meaning_zh,
                    base_meaning_zh, nuance_bridge_zh, source_article_id,
                    audio_r2_key, audio_clip_start_sec, audio_clip_end_sec
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?
                )
                ON CONFLICT(user_id, lang, lemma) DO UPDATE SET
                    surface_forms = excluded.surface_forms,
                    pos_or_kind = excluded.pos_or_kind,
                    zh_core_gloss = excluded.zh_core_gloss,
                    spoken_counterpart = excluded.spoken_counterpart,
                    false_friend_note = excluded.false_friend_note,
                    scaffold_tier = excluded.scaffold_tier,
                    fsrs_state = excluded.fsrs_state,
                    fsrs_stability = excluded.fsrs_stability,
                    fsrs_difficulty = excluded.fsrs_difficulty,
                    reps = excluded.reps,
                    lapses = excluded.lapses,
                    last_review_at = excluded.last_review_at,
                    next_review_at = excluded.next_review_at,
                    fsrs_card_raw = excluded.fsrs_card_raw,
                    explicit_reps = excluded.explicit_reps,
                    implicit_reps = excluded.implicit_reps,
                    triage_origin = excluded.triage_origin,
                    bridge_source_lang = excluded.bridge_source_lang,
                    error_category_tag = excluded.error_category_tag,
                    leech_rehab_count = excluded.leech_rehab_count,
                    updated_at = excluded.updated_at,
                    context_sentence = COALESCE(excluded.context_sentence, lexical_ledger.context_sentence),
                    context_translation_zh = COALESCE(excluded.context_translation_zh, lexical_ledger.context_translation_zh),
                    context_meaning_zh = COALESCE(excluded.context_meaning_zh, lexical_ledger.context_meaning_zh),
                    base_meaning_zh = COALESCE(excluded.base_meaning_zh, lexical_ledger.base_meaning_zh),
                    nuance_bridge_zh = COALESCE(excluded.nuance_bridge_zh, lexical_ledger.nuance_bridge_zh),
                    source_article_id = COALESCE(excluded.source_article_id, lexical_ledger.source_article_id),
                    audio_r2_key = COALESCE(excluded.audio_r2_key, lexical_ledger.audio_r2_key),
                    audio_clip_start_sec = COALESCE(excluded.audio_clip_start_sec, lexical_ledger.audio_clip_start_sec),
                    audio_clip_end_sec = COALESCE(excluded.audio_clip_end_sec, lexical_ledger.audio_clip_end_sec)
                """,
                (
                    row.id,
                    row.user_id,
                    row.lang,
                    row.lemma,
                    _json_dumps(row.surface_forms),
                    row.pos_or_kind,
                    row.zh_core_gloss,
                    row.spoken_counterpart,
                    row.false_friend_note,
                    row.scaffold_tier,
                    row.fsrs_state,
                    row.fsrs_stability,
                    row.fsrs_difficulty,
                    row.reps,
                    row.lapses,
                    last_review_at,
                    next_review_at,
                    _json_dumps(row.fsrs_card_raw),
                    row.explicit_reps,
                    row.implicit_reps,
                    row.triage_origin,
                    row.bridge_source_lang,
                    row.error_category_tag,
                    row.leech_rehab_count,
                    updated_at,
                    *ctx_text_vals,
                    *ctx_real_vals,
                ),
            )
            saved = self.get_lexical_entry(row.user_id, row.lang, row.lemma)
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload lexical_entry ({row.lang}, {row.lemma}) for user {row.user_id}"
                )
            return saved

    def list_lexical_entries(
        self,
        user_id: str,
        *,
        lang: str | None = None,
        max_tier: int | None = None,
    ) -> list[LexicalLedgerRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if lang is not None:
            clauses.append("lang = ?")
            params.append(lang)
        if max_tier is not None:
            clauses.append("scaffold_tier <= ?")
            params.append(max_tier)
        sql = f"SELECT * FROM lexical_ledger WHERE {' AND '.join(clauses)} ORDER BY next_review_at ASC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_lexical(r) for r in rows]

    def list_due_lexical_entries(
        self,
        user_id: str,
        *,
        before: datetime | None = None,
        lang: str | None = None,
        limit: int = 50,
    ) -> list[LexicalLedgerRow]:
        cutoff_iso = normalize_utc_iso(before or _utc_now())
        clauses = ["user_id = ?", "scaffold_tier < 3", "next_review_at <= ?"]
        params: list[Any] = [user_id, cutoff_iso]
        if lang is not None:
            clauses.append("lang = ?")
            params.append(lang)
        params.append(limit)
        sql = (
            f"SELECT * FROM lexical_ledger WHERE {' AND '.join(clauses)} "
            "ORDER BY next_review_at ASC LIMIT ?"
        )
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_lexical(r) for r in rows]

    # --- 5. concept_ledger ---
    def get_concept(
        self, user_id: str, canonical_key: str
    ) -> ConceptLedgerRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM concept_ledger WHERE user_id = ? AND canonical_key = ?",
                (user_id, canonical_key),
            ).fetchone()
            return self._row_to_concept(row) if row else None

    def upsert_concept(self, row: ConceptLedgerRow) -> ConceptLedgerRow:
        updated_at = normalize_utc_iso(row.updated_at) or normalize_utc_iso(_utc_now())
        with self._lock:
            self._assert_row_ownership("concept_ledger", row.id, row.user_id)
            self._conn.execute(
                """
                INSERT INTO concept_ledger (
                    id, user_id, canonical_key, domain, depth_level,
                    trilingual_terms, mastery_notes, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, canonical_key) DO UPDATE SET
                    domain = excluded.domain,
                    depth_level = excluded.depth_level,
                    trilingual_terms = excluded.trilingual_terms,
                    mastery_notes = excluded.mastery_notes,
                    updated_at = excluded.updated_at
                """,
                (
                    row.id,
                    row.user_id,
                    row.canonical_key,
                    row.domain,
                    row.depth_level,
                    _json_dumps(row.trilingual_terms),
                    row.mastery_notes,
                    updated_at,
                ),
            )
            saved = self.get_concept(row.user_id, row.canonical_key)
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload concept {row.canonical_key} for user {row.user_id}"
                )
            return saved

    def list_concepts(
        self, user_id: str, *, domain: str | None = None
    ) -> list[ConceptLedgerRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if domain is not None:
            clauses.append("domain = ?")
            params.append(domain)
        sql = f"SELECT * FROM concept_ledger WHERE {' AND '.join(clauses)} ORDER BY updated_at DESC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_concept(r) for r in rows]

    # --- 6. commute_flags ---
    def create_commute_flag(
        self, row: CommuteFlagRow, *, event_id: str | None = None
    ) -> tuple[CommuteFlagRow, bool]:
        with self._lock:
            target_row = row
            if event_id:
                deterministic_id = _deterministic_flag_id(row.user_id, event_id)
                if self.has_processed_event(row.user_id, event_id):
                    existing = self.get_commute_flag(deterministic_id, row.user_id)
                    if existing is not None:
                        return existing, False
                target_row = row.model_copy(update={"id": deterministic_id})
                existing = self.get_commute_flag(target_row.id, target_row.user_id)
                if existing is not None:
                    self.record_processed_event(
                        row.user_id,
                        event_id,
                        kind="commute_flag",
                        result={"flag_id": existing.id},
                    )
                    return existing, False

            created_at = normalize_utc_iso(target_row.created_at) or normalize_utc_iso(
                _utc_now()
            )
            self._assert_row_ownership("commute_flags", target_row.id, target_row.user_id)
            self._conn.execute(
                """
                INSERT INTO commute_flags (
                    id, user_id, article_id, paragraph_id, sentence_id,
                    selected_text, audio_sec, track_hint, voice_memo_r2_key,
                    voice_memo_transcript, prewarmed_blue_card,
                    prewarmed_gold_card, inbox_status, created_at,
                    claimed_by, claim_expires_at, attempt_count, last_error
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    target_row.id,
                    target_row.user_id,
                    target_row.article_id,
                    target_row.paragraph_id,
                    target_row.sentence_id,
                    target_row.selected_text,
                    target_row.audio_sec,
                    target_row.track_hint,
                    target_row.voice_memo_r2_key,
                    target_row.voice_memo_transcript,
                    _json_dumps(target_row.prewarmed_blue_card)
                    if target_row.prewarmed_blue_card is not None
                    else None,
                    _json_dumps(target_row.prewarmed_gold_card)
                    if target_row.prewarmed_gold_card is not None
                    else None,
                    target_row.inbox_status,
                    created_at,
                    target_row.claimed_by,
                    normalize_utc_iso(target_row.claim_expires_at),
                    int(target_row.attempt_count or 0),
                    target_row.last_error,
                ),
            )
            if event_id:
                self.record_processed_event(
                    target_row.user_id,
                    event_id,
                    kind="commute_flag",
                    result={"flag_id": target_row.id},
                )
            saved = self.get_commute_flag(target_row.id, target_row.user_id)
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload commute_flag {target_row.id} for user {target_row.user_id}"
                )
            return saved, True

    def get_commute_flag(
        self, flag_id: str, user_id: str
    ) -> CommuteFlagRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM commute_flags WHERE id = ? AND user_id = ?",
                (flag_id, user_id),
            ).fetchone()
            return self._row_to_flag(row) if row else None

    def list_commute_flags(
        self,
        user_id: str,
        *,
        inbox_status: str | None = None,
        limit: int = 100,
    ) -> list[CommuteFlagRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if inbox_status is not None:
            clauses.append("inbox_status = ?")
            params.append(inbox_status)
        params.append(limit)
        sql = (
            f"SELECT * FROM commute_flags WHERE {' AND '.join(clauses)} "
            "ORDER BY created_at DESC LIMIT ?"
        )
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_flag(r) for r in rows]

    def update_commute_flag(
        self, flag_id: str, user_id: str, patch: dict[str, Any]
    ) -> CommuteFlagRow:
        with self._lock:
            existing = self.get_commute_flag(flag_id, user_id)
            if existing is None:
                raise KeyError(f"CommuteFlag {flag_id} not found for user {user_id}")
            updated = existing.model_copy(update=patch)
            self._conn.execute(
                """
                UPDATE commute_flags SET
                    paragraph_id = ?,
                    sentence_id = ?,
                    selected_text = ?,
                    audio_sec = ?,
                    track_hint = ?,
                    voice_memo_r2_key = ?,
                    voice_memo_transcript = ?,
                    prewarmed_blue_card = ?,
                    prewarmed_gold_card = ?,
                    inbox_status = ?,
                    claimed_by = ?,
                    claim_expires_at = ?,
                    attempt_count = ?,
                    last_error = ?
                WHERE id = ? AND user_id = ?
                """,
                (
                    updated.paragraph_id,
                    updated.sentence_id,
                    updated.selected_text,
                    updated.audio_sec,
                    updated.track_hint,
                    updated.voice_memo_r2_key,
                    updated.voice_memo_transcript,
                    _json_dumps(updated.prewarmed_blue_card)
                    if updated.prewarmed_blue_card is not None
                    else None,
                    _json_dumps(updated.prewarmed_gold_card)
                    if updated.prewarmed_gold_card is not None
                    else None,
                    updated.inbox_status,
                    updated.claimed_by,
                    normalize_utc_iso(updated.claim_expires_at),
                    int(updated.attempt_count or 0),
                    updated.last_error,
                    flag_id,
                    user_id,
                ),
            )
            saved = self.get_commute_flag(flag_id, user_id)
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload commute_flag {flag_id} for user {user_id}"
                )
            return saved

    # --- 7. dossiers ---
    def get_dossier(
        self, dossier_id: str, user_id: str, *, include_deleted: bool = False
    ) -> DossierRow | None:
        with self._lock:
            sql = "SELECT * FROM dossiers WHERE id = ? AND user_id = ?"
            if not include_deleted:
                sql += " AND deleted_at IS NULL"
            row = self._conn.execute(sql, (dossier_id, user_id)).fetchone()
            return self._row_to_dossier(row) if row else None

    def get_dossier_by_slug(
        self, user_id: str, slug: str, *, include_deleted: bool = False
    ) -> DossierRow | None:
        with self._lock:
            sql = "SELECT * FROM dossiers WHERE user_id = ? AND slug = ?"
            if not include_deleted:
                sql += " AND deleted_at IS NULL"
            row = self._conn.execute(sql, (user_id, slug)).fetchone()
            return self._row_to_dossier(row) if row else None

    def upsert_dossier(self, row: DossierRow) -> DossierRow:
        updated_at = normalize_utc_iso(row.updated_at) or normalize_utc_iso(_utc_now())
        user_edited_at = normalize_utc_iso(row.user_edited_at)
        deleted_at = normalize_utc_iso(row.deleted_at)
        with self._lock:
            self._assert_row_ownership("dossiers", row.id, row.user_id)
            self._conn.execute(
                """
                INSERT INTO dossiers (
                    id, user_id, slug, title, domain, evolving_synthesis,
                    updated_at, user_edited_at, deleted_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, slug) DO UPDATE SET
                    title = excluded.title,
                    domain = excluded.domain,
                    evolving_synthesis = excluded.evolving_synthesis,
                    updated_at = excluded.updated_at,
                    user_edited_at = COALESCE(excluded.user_edited_at, dossiers.user_edited_at),
                    deleted_at = excluded.deleted_at
                """,
                (
                    row.id,
                    row.user_id,
                    row.slug,
                    row.title,
                    row.domain,
                    row.evolving_synthesis,
                    updated_at,
                    user_edited_at,
                    deleted_at,
                ),
            )
            saved = self.get_dossier_by_slug(
                row.user_id, row.slug, include_deleted=True
            )
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload dossier {row.slug} for user {row.user_id}"
                )
            return saved

    def list_dossiers(
        self,
        user_id: str,
        *,
        domain: str | None = None,
        include_deleted: bool = False,
    ) -> list[DossierRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if not include_deleted:
            clauses.append("deleted_at IS NULL")
        if domain is not None:
            clauses.append("domain = ?")
            params.append(domain)
        sql = f"SELECT * FROM dossiers WHERE {' AND '.join(clauses)} ORDER BY updated_at DESC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_dossier(r) for r in rows]

    # --- 8. thesis_cards ---
    def upsert_thesis_card(self, row: ThesisCardRow) -> ThesisCardRow:
        now = _utc_now()
        created_at = normalize_utc_iso(row.created_at) or normalize_utc_iso(now)
        updated_at = normalize_utc_iso(row.updated_at) or normalize_utc_iso(now)
        user_edited_at = normalize_utc_iso(row.user_edited_at)
        deleted_at = normalize_utc_iso(row.deleted_at)
        next_review_at = normalize_utc_iso(row.next_review_at) or normalize_utc_iso(
            now + timedelta(days=3)
        )
        exported_md_at = normalize_utc_iso(row.exported_md_at)
        with self._lock:
            self._assert_row_ownership("thesis_cards", row.id, row.user_id)
            self._conn.execute(
                """
                INSERT INTO thesis_cards (
                    id, user_id, dossier_id, source_article_id, paragraph_anchor,
                    core_claim, causal_dominoes, counter_steelman,
                    key_foreign_expressions, fsrs_stability, next_review_at,
                    fsrs_card_raw, exported_md_at, created_at,
                    updated_at, user_edited_at, deleted_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    dossier_id = excluded.dossier_id,
                    source_article_id = excluded.source_article_id,
                    paragraph_anchor = excluded.paragraph_anchor,
                    core_claim = excluded.core_claim,
                    causal_dominoes = excluded.causal_dominoes,
                    counter_steelman = excluded.counter_steelman,
                    key_foreign_expressions = excluded.key_foreign_expressions,
                    fsrs_stability = excluded.fsrs_stability,
                    next_review_at = excluded.next_review_at,
                    fsrs_card_raw = excluded.fsrs_card_raw,
                    exported_md_at = excluded.exported_md_at,
                    updated_at = excluded.updated_at,
                    user_edited_at = COALESCE(excluded.user_edited_at, thesis_cards.user_edited_at),
                    deleted_at = excluded.deleted_at
                WHERE thesis_cards.user_id = excluded.user_id
                """,
                (
                    row.id,
                    row.user_id,
                    row.dossier_id,
                    row.source_article_id,
                    row.paragraph_anchor,
                    row.core_claim,
                    _json_dumps(row.causal_dominoes),
                    row.counter_steelman,
                    _json_dumps(row.key_foreign_expressions),
                    row.fsrs_stability,
                    next_review_at,
                    _json_dumps(row.fsrs_card_raw),
                    exported_md_at,
                    created_at,
                    updated_at,
                    user_edited_at,
                    deleted_at,
                ),
            )
            saved = self.get_thesis_card(row.id, row.user_id, include_deleted=True)
            if saved is None:
                raise RuntimeError(
                    f"Failed to reload thesis_card {row.id} for user {row.user_id}"
                )
            return saved

    def get_thesis_card(
        self, card_id: str, user_id: str, *, include_deleted: bool = False
    ) -> ThesisCardRow | None:
        with self._lock:
            sql = "SELECT * FROM thesis_cards WHERE id = ? AND user_id = ?"
            if not include_deleted:
                sql += " AND deleted_at IS NULL"
            row = self._conn.execute(sql, (card_id, user_id)).fetchone()
            return self._row_to_thesis(row) if row else None

    def list_thesis_cards(
        self,
        user_id: str,
        *,
        dossier_id: str | None = None,
        include_deleted: bool = False,
    ) -> list[ThesisCardRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if not include_deleted:
            clauses.append("deleted_at IS NULL")
        if dossier_id is not None:
            clauses.append("dossier_id = ?")
            params.append(dossier_id)
        sql = f"SELECT * FROM thesis_cards WHERE {' AND '.join(clauses)} ORDER BY created_at DESC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_thesis(r) for r in rows]

    def update_thesis_card(
        self, card_id: str, user_id: str, patch: dict[str, Any]
    ) -> ThesisCardRow:
        existing = self.get_thesis_card(card_id, user_id)
        if existing is None:
            raise KeyError(f"ThesisCard {card_id} not found for user {user_id}")
        updated = existing.model_copy(update=patch)
        return self.upsert_thesis_card(updated)

    # --- Event deduplication ---
    def has_processed_event(self, user_id: str, event_id: str) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT 1 FROM _processed_events WHERE user_id = ? AND event_id = ?",
                (user_id, event_id),
            ).fetchone()
            return row is not None

    def record_processed_event(
        self,
        user_id: str,
        event_id: str,
        *,
        kind: str,
        result: dict[str, Any] | None = None,
    ) -> bool:
        created_at = normalize_utc_iso(_utc_now())
        with self._lock:
            cur = self._conn.execute(
                """
                INSERT OR IGNORE INTO _processed_events (
                    user_id, event_id, kind, result_json, created_at
                ) VALUES (?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    event_id,
                    kind,
                    _json_dumps(result) if result is not None else None,
                    created_at,
                ),
            )
            return cur.rowcount > 0

    def claim_processed_event(
        self, user_id: str, event_id: str, *, kind: str
    ) -> bool:
        return self.record_processed_event(user_id, event_id, kind=kind, result=None)

    def finalize_processed_event(
        self,
        user_id: str,
        event_id: str,
        *,
        kind: str,
        result: dict[str, Any] | None = None,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                UPDATE _processed_events
                SET kind = ?, result_json = ?
                WHERE user_id = ? AND event_id = ?
                """,
                (
                    kind,
                    _json_dumps(result) if result is not None else None,
                    user_id,
                    event_id,
                ),
            )

    def release_processed_event(self, user_id: str, event_id: str) -> None:
        with self._lock:
            self._conn.execute(
                "DELETE FROM _processed_events WHERE user_id = ? AND event_id = ?",
                (user_id, event_id),
            )

    # --- v3.0 Distributed Coordination, Nodes, Job Leases & FSRS Inbox (Offline SQLite) ---
    def acquire_job_lease(
        self,
        *,
        user_id: str,
        job_key: str,
        job_type: str,
        owner_run_id: str,
        lease_seconds: int = 180,
        checkpoint: dict[str, Any] | None = None,
    ) -> tuple[bool, WorkerJobRunRow]:
        self.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
        now = _utc_now()
        now_iso = normalize_utc_iso(now)
        exp_iso = normalize_utc_iso(now + timedelta(seconds=max(30, int(lease_seconds))))
        assert now_iso is not None and exp_iso is not None
        with self.transaction():
            self._conn.execute(
                """
                UPDATE worker_job_runs
                SET status = 'aborted',
                    finished_at = ?,
                    error_text = COALESCE(error_text, 'Lease expired before renewal')
                WHERE job_key = ?
                  AND status IN ('queued', 'running')
                  AND lease_expires_at <= ?
                """,
                (now_iso, job_key, now_iso),
            )
            existing = self._conn.execute(
                """
                SELECT * FROM worker_job_runs
                WHERE job_key = ?
                  AND status IN ('queued', 'running')
                  AND lease_expires_at > ?
                LIMIT 1
                """,
                (job_key, now_iso),
            ).fetchone()
            if existing is not None:
                return False, self._row_to_job_run(existing)

            job_id = str(uuid.uuid4())
            self._conn.execute(
                """
                INSERT INTO worker_job_runs (
                    job_id, user_id, job_key, job_type, owner_run_id, status,
                    lease_expires_at, checkpoint_json, started_at
                ) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)
                """,
                (
                    job_id,
                    user_id,
                    job_key,
                    job_type,
                    owner_run_id,
                    exp_iso,
                    _json_dumps(checkpoint or {}),
                    now_iso,
                ),
            )
            created = self._conn.execute(
                "SELECT * FROM worker_job_runs WHERE job_id = ?", (job_id,)
            ).fetchone()
            assert created is not None
            return True, self._row_to_job_run(created)

    def renew_job_lease(
        self,
        *,
        job_id: str,
        owner_run_id: str,
        lease_seconds: int = 180,
        checkpoint: dict[str, Any] | None = None,
    ) -> bool:
        now = _utc_now()
        now_iso = normalize_utc_iso(now)
        exp_iso = normalize_utc_iso(now + timedelta(seconds=max(30, int(lease_seconds))))
        assert now_iso is not None and exp_iso is not None
        with self.transaction():
            if checkpoint is None:
                cur = self._conn.execute(
                    """
                    UPDATE worker_job_runs
                    SET lease_expires_at = ?
                    WHERE job_id = ? AND owner_run_id = ?
                      AND status = 'running' AND lease_expires_at > ?
                    """,
                    (exp_iso, job_id, owner_run_id, now_iso),
                )
            else:
                cur = self._conn.execute(
                    """
                    UPDATE worker_job_runs
                    SET lease_expires_at = ?, checkpoint_json = ?
                    WHERE job_id = ? AND owner_run_id = ?
                      AND status = 'running' AND lease_expires_at > ?
                    """,
                    (exp_iso, _json_dumps(checkpoint), job_id, owner_run_id, now_iso),
                )
            return cur.rowcount > 0

    def finish_job_run(
        self,
        *,
        job_id: str,
        owner_run_id: str,
        status: str,
        checkpoint: dict[str, Any] | None = None,
        result: dict[str, Any] | None = None,
        error_text: str | None = None,
    ) -> bool:
        if status not in ("succeeded", "failed", "aborted"):
            raise ValueError(f"Invalid terminal job status: {status!r}")
        now_iso = normalize_utc_iso(_utc_now())
        safe_err = error_text[:240] if error_text is not None else None
        with self.transaction():
            existing = self._conn.execute(
                "SELECT * FROM worker_job_runs WHERE job_id = ? AND owner_run_id = ?",
                (job_id, owner_run_id),
            ).fetchone()
            if existing is None:
                return False
            next_cp = (
                _json_dumps(checkpoint)
                if checkpoint is not None
                else existing["checkpoint_json"]
            )
            next_res = (
                _json_dumps(result) if result is not None else existing["result_json"]
            )
            next_err = safe_err if safe_err is not None else existing["error_text"]
            cur = self._conn.execute(
                """
                UPDATE worker_job_runs
                SET status = ?, checkpoint_json = ?, result_json = ?,
                    error_text = ?, finished_at = ?
                WHERE job_id = ? AND owner_run_id = ?
                """,
                (status, next_cp, next_res, next_err, now_iso, job_id, owner_run_id),
            )
            return cur.rowcount > 0

    def get_job_run(self, job_id: str, user_id: str) -> WorkerJobRunRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM worker_job_runs WHERE job_id = ? AND user_id = ?",
                (job_id, user_id),
            ).fetchone()
            return self._row_to_job_run(row) if row else None

    def list_job_runs(
        self,
        user_id: str,
        *,
        job_key: str | None = None,
        statuses: Sequence[str] | None = None,
        limit: int = 20,
    ) -> list[WorkerJobRunRow]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if job_key is not None:
            clauses.append("job_key = ?")
            params.append(job_key)
        if statuses:
            placeholders = ", ".join("?" for _ in statuses)
            clauses.append(f"status IN ({placeholders})")
            params.extend(statuses)
        params.append(limit)
        sql = (
            f"SELECT * FROM worker_job_runs WHERE {' AND '.join(clauses)} "
            "ORDER BY started_at DESC LIMIT ?"
        )
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_job_run(r) for r in rows]

    def claim_pending_commute_flags(
        self,
        user_id: str,
        owner_run_id: str,
        *,
        limit: int = 10,
        claim_seconds: int = 180,
        max_attempts: int = 3,
    ) -> list[CommuteFlagRow]:
        now = _utc_now()
        now_iso = normalize_utc_iso(now)
        exp_iso = normalize_utc_iso(now + timedelta(seconds=max(30, int(claim_seconds))))
        assert now_iso is not None and exp_iso is not None
        with self.transaction():
            self._conn.execute(
                """
                UPDATE commute_flags
                SET inbox_status = CASE WHEN attempt_count >= ? THEN 'failed' ELSE 'pending' END,
                    claimed_by = NULL,
                    claim_expires_at = NULL,
                    last_error = CASE WHEN attempt_count >= ?
                        THEN COALESCE(last_error, 'Exceeded max prewarm attempts')
                        ELSE last_error END
                WHERE user_id = ?
                  AND inbox_status = 'processing'
                  AND claim_expires_at IS NOT NULL
                  AND claim_expires_at <= ?
                """,
                (max_attempts, max_attempts, user_id, now_iso),
            )
            picked = self._conn.execute(
                """
                SELECT id FROM commute_flags
                WHERE user_id = ? AND inbox_status = 'pending' AND attempt_count < ?
                ORDER BY created_at ASC LIMIT ?
                """,
                (user_id, max_attempts, max(1, int(limit))),
            ).fetchall()
            ids = [r["id"] for r in picked]
            if not ids:
                return []
            placeholders = ", ".join("?" for _ in ids)
            self._conn.execute(
                f"""
                UPDATE commute_flags
                SET inbox_status = 'processing',
                    claimed_by = ?,
                    claim_expires_at = ?,
                    attempt_count = attempt_count + 1
                WHERE id IN ({placeholders})
                """,
                [owner_run_id, exp_iso, *ids],
            )
            rows = self._conn.execute(
                f"SELECT * FROM commute_flags WHERE id IN ({placeholders}) ORDER BY created_at ASC",
                ids,
            ).fetchall()
            return [self._row_to_flag(r) for r in rows]

    def upsert_worker_node(self, row: WorkerNodeRow) -> WorkerNodeRow:
        hb_iso = normalize_utc_iso(row.last_heartbeat_at) or normalize_utc_iso(_utc_now())
        upd_iso = normalize_utc_iso(row.updated_at) or hb_iso
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO worker_nodes (
                    node_id, user_id, display_name, tailscale_url, priority,
                    last_heartbeat_at, status, capabilities_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(node_id) DO UPDATE SET
                    display_name = excluded.display_name,
                    tailscale_url = excluded.tailscale_url,
                    priority = excluded.priority,
                    last_heartbeat_at = excluded.last_heartbeat_at,
                    status = excluded.status,
                    capabilities_json = excluded.capabilities_json,
                    updated_at = excluded.updated_at
                """,
                (
                    row.node_id,
                    row.user_id,
                    row.display_name,
                    row.tailscale_url,
                    row.priority,
                    hb_iso,
                    row.status,
                    _json_dumps(row.capabilities_json),
                    upd_iso,
                ),
            )
            saved = self._conn.execute(
                "SELECT * FROM worker_nodes WHERE node_id = ?", (row.node_id,)
            ).fetchone()
            assert saved is not None
            return self._row_to_worker_node(saved)

    def list_worker_nodes(self, user_id: str) -> list[WorkerNodeRow]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM worker_nodes WHERE user_id = ? ORDER BY priority ASC",
                (user_id,),
            ).fetchall()
            return [self._row_to_worker_node(r) for r in rows]

    def enqueue_fsrs_inbox_event(
        self, user_id: str, event_id: str, payload_json: dict[str, Any]
    ) -> bool:
        now_iso = normalize_utc_iso(_utc_now())
        with self._lock:
            cur = self._conn.execute(
                """
                INSERT OR IGNORE INTO fsrs_event_inbox (
                    user_id, event_id, payload_json, created_at
                ) VALUES (?, ?, ?, ?)
                """,
                (user_id, event_id, _json_dumps(payload_json), now_iso),
            )
            return cur.rowcount > 0

    def list_unprocessed_fsrs_inbox(
        self, user_id: str, *, limit: int = 100
    ) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT user_id, event_id, payload_json, created_at
                FROM fsrs_event_inbox
                WHERE user_id = ? AND processed_at IS NULL
                ORDER BY created_at ASC LIMIT ?
                """,
                (user_id, limit),
            ).fetchall()
            return [
                {
                    "user_id": r["user_id"],
                    "event_id": r["event_id"],
                    "payload_json": _json_loads(r["payload_json"], {}),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    def mark_fsrs_inbox_processed(
        self, user_id: str, event_ids: Sequence[str]
    ) -> int:
        ids = [e for e in event_ids if e]
        if not ids:
            return 0
        now_iso = normalize_utc_iso(_utc_now())
        placeholders = ", ".join("?" for _ in ids)
        with self._lock:
            cur = self._conn.execute(
                f"""
                UPDATE fsrs_event_inbox
                SET processed_at = ?
                WHERE user_id = ? AND event_id IN ({placeholders}) AND processed_at IS NULL
                """,
                [now_iso, user_id, *ids],
            )
            return int(cur.rowcount)

    def get_ai_routing_config(self, user_id: str) -> dict[str, Any]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM worker_ai_routing_config WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            if row is not None:
                return {
                    "user_id": row["user_id"],
                    "routing_json": _json_loads(row["routing_json"], {}),
                    "config_version": int(row["config_version"]),
                    "podcast_feed_token": row["podcast_feed_token"],
                    "updated_at": row["updated_at"],
                }
            token = secrets.token_hex(32)
            now_iso = normalize_utc_iso(_utc_now())
            self._conn.execute(
                """
                INSERT INTO worker_ai_routing_config (
                    user_id, routing_json, config_version, podcast_feed_token, updated_at
                ) VALUES (?, '{}', 1, ?, ?)
                """,
                (user_id, token, now_iso),
            )
            return {
                "user_id": user_id,
                "routing_json": {},
                "config_version": 1,
                "podcast_feed_token": token,
                "updated_at": now_iso,
            }

    def upsert_ai_routing_config(
        self,
        user_id: str,
        routing_json: dict[str, Any],
        *,
        config_version: int | None = None,
        podcast_feed_token: str | None = None,
    ) -> dict[str, Any]:
        existing = self.get_ai_routing_config(user_id)
        next_ver = (
            int(config_version)
            if config_version is not None
            else int(existing["config_version"]) + 1
        )
        next_token = podcast_feed_token or str(existing["podcast_feed_token"])
        now_iso = normalize_utc_iso(_utc_now())
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO worker_ai_routing_config (
                    user_id, routing_json, config_version, podcast_feed_token, updated_at
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    routing_json = excluded.routing_json,
                    config_version = excluded.config_version,
                    podcast_feed_token = excluded.podcast_feed_token,
                    updated_at = excluded.updated_at
                """,
                (user_id, _json_dumps(routing_json), next_ver, next_token, now_iso),
            )
        return self.get_ai_routing_config(user_id)

    def rotate_podcast_feed_token(self, user_id: str) -> str:
        existing = self.get_ai_routing_config(user_id)
        new_token = secrets.token_hex(32)
        self.upsert_ai_routing_config(
            user_id,
            existing["routing_json"],
            config_version=int(existing["config_version"]) + 1,
            podcast_feed_token=new_token,
        )
        return new_token

    def get_daily_study_plan(
        self, user_id: str, plan_date: str, mode: str = "FOCUS_20M"
    ) -> DailyStudyPlanRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM daily_study_plans WHERE user_id = ? AND plan_date = ? AND mode = ?",
                (user_id, plan_date, mode),
            ).fetchone()
            if row is None:
                return None
            return DailyStudyPlanRow(
                user_id=row["user_id"],
                plan_date=row["plan_date"],
                mode=row["mode"],
                plan_json=_json_loads(row["plan_json"], {}),
                ai_meta=_json_loads(row["ai_meta"], {}),
                created_at=row["created_at"],
                updated_at=row["updated_at"],
            )

    def upsert_daily_study_plan(self, row: DailyStudyPlanRow) -> DailyStudyPlanRow:
        now_iso = normalize_utc_iso(_utc_now())
        created_iso = normalize_utc_iso(row.created_at) or now_iso
        updated_iso = normalize_utc_iso(row.updated_at) or now_iso
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO daily_study_plans (
                    user_id, plan_date, mode, plan_json, ai_meta, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, plan_date, mode) DO UPDATE SET
                    plan_json = excluded.plan_json,
                    ai_meta = excluded.ai_meta,
                    updated_at = excluded.updated_at
                """,
                (
                    row.user_id,
                    row.plan_date,
                    row.mode,
                    _json_dumps(row.plan_json),
                    _json_dumps(row.ai_meta),
                    created_iso,
                    updated_iso,
                ),
            )
        saved = self.get_daily_study_plan(row.user_id, row.plan_date, row.mode)
        assert saved is not None
        return saved

    def get_daily_metrics_snapshot(
        self, user_id: str, snapshot_date: str
    ) -> DailyMetricsSnapshotRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM daily_metrics_snapshots WHERE user_id = ? AND snapshot_date = ?",
                (user_id, snapshot_date),
            ).fetchone()
            if row is None:
                return None
            return DailyMetricsSnapshotRow(
                user_id=row["user_id"],
                snapshot_date=row["snapshot_date"],
                real_coverage_pct=row["real_coverage_pct"],
                coverage_is_estimated=bool(row["coverage_is_estimated"]),
                scaffolds_per_1k=row["scaffolds_per_1k"],
                reading_wpm=row["reading_wpm"],
                articles_completed=int(row["articles_completed"] or 0),
                focus_minutes=float(row["focus_minutes"] or 0.0),
                ai_stats_json=_json_loads(row["ai_stats_json"], {}),
                created_at=row["created_at"],
            )

    def upsert_daily_metrics_snapshot(
        self, row: DailyMetricsSnapshotRow
    ) -> DailyMetricsSnapshotRow:
        created_iso = normalize_utc_iso(row.created_at) or normalize_utc_iso(_utc_now())
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO daily_metrics_snapshots (
                    user_id, snapshot_date, real_coverage_pct, coverage_is_estimated,
                    scaffolds_per_1k, reading_wpm, articles_completed, focus_minutes,
                    ai_stats_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, snapshot_date) DO UPDATE SET
                    real_coverage_pct = excluded.real_coverage_pct,
                    coverage_is_estimated = excluded.coverage_is_estimated,
                    scaffolds_per_1k = excluded.scaffolds_per_1k,
                    reading_wpm = excluded.reading_wpm,
                    articles_completed = excluded.articles_completed,
                    focus_minutes = excluded.focus_minutes,
                    ai_stats_json = excluded.ai_stats_json
                """,
                (
                    row.user_id,
                    row.snapshot_date,
                    row.real_coverage_pct,
                    1 if row.coverage_is_estimated else 0,
                    row.scaffolds_per_1k,
                    row.reading_wpm,
                    row.articles_completed,
                    row.focus_minutes,
                    _json_dumps(row.ai_stats_json),
                    created_iso,
                ),
            )
        saved = self.get_daily_metrics_snapshot(row.user_id, row.snapshot_date)
        assert saved is not None
        return saved

    def list_daily_metrics_snapshots(
        self, user_id: str, *, limit: int = 30
    ) -> list[DailyMetricsSnapshotRow]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM daily_metrics_snapshots
                WHERE user_id = ?
                ORDER BY snapshot_date DESC
                LIMIT ?
                """,
                (user_id, max(1, int(limit))),
            ).fetchall()
            return [
                DailyMetricsSnapshotRow(
                    user_id=r["user_id"],
                    snapshot_date=r["snapshot_date"],
                    real_coverage_pct=r["real_coverage_pct"],
                    coverage_is_estimated=bool(r["coverage_is_estimated"]),
                    scaffolds_per_1k=r["scaffolds_per_1k"],
                    reading_wpm=r["reading_wpm"],
                    articles_completed=int(r["articles_completed"] or 0),
                    focus_minutes=float(r["focus_minutes"] or 0.0),
                    ai_stats_json=_json_loads(r["ai_stats_json"], {}),
                    created_at=r["created_at"],
                )
                for r in reversed(rows)
            ]


class LiveSupabaseStore(DatabaseStore):
    """Live Supabase PostgREST + RPC store with local SQLite event_id deduplication sidecar."""

    def __init__(
        self,
        *,
        supabase_url: str | None = None,
        supabase_key: str | None = None,
        client: Any | None = None,
        dedup_db_path: str | Path = ":memory:",
        settings: WorkerSettings | None = None,
    ) -> None:
        cfg = settings or get_settings()
        self._httpx_client: Any | None = None
        if client is not None:
            self._client = client
        else:
            raw_url = supabase_url or cfg.supabase_url
            url = re.sub(r"/rest/v1/?$", "", raw_url.strip()).rstrip("/") if raw_url else ""
            key = supabase_key or cfg.supabase_service_role_key or cfg.supabase_anon_key
            if not url or not key:
                raise ValueError(
                    "LiveSupabaseStore requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY."
                )
            if create_supabase_sdk_client is None:
                raise RuntimeError("supabase package is not installed in current Python env.")
            if ClientOptions is not None:
                if httpx is not None:
                    httpx_kwargs: dict[str, Any] = {"http2": False, "timeout": 30.0}
                    if _needs_socks_workaround():
                        httpx_kwargs["proxy"] = resolve_http_proxy_url()
                        httpx_kwargs["trust_env"] = False
                    self._httpx_client = httpx.Client(**httpx_kwargs)
                    opts = ClientOptions(
                        postgrest_client_timeout=30,
                        httpx_client=self._httpx_client,
                    )
                else:
                    opts = ClientOptions(postgrest_client_timeout=30)
            else:
                opts = None
            self._client = create_supabase_sdk_client(url, key, options=opts)

        self._dedup_lock = threading.RLock()
        self._user_locks_guard = threading.Lock()
        self._user_locks: dict[str, threading.RLock] = {}
        if str(dedup_db_path) != ":memory:":
            path = Path(dedup_db_path)
            path.parent.mkdir(parents=True, exist_ok=True)
            target = str(path)
        else:
            target = ":memory:"
        self._dedup_conn = sqlite3.connect(
            target, check_same_thread=False, isolation_level=None
        )
        with self._dedup_lock:
            self._dedup_conn.execute(
                """
                CREATE TABLE IF NOT EXISTS _processed_events (
                    user_id TEXT NOT NULL,
                    event_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    result_json TEXT,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (user_id, event_id)
                )
                """
            )

    def close(self) -> None:
        with self._dedup_lock:
            self._dedup_conn.close()
        if self._httpx_client is not None:
            try:
                self._httpx_client.close()
            except Exception:
                pass
            self._httpx_client = None

    @staticmethod
    def _dump_row(row: Any, *, exclude_none_timestamps: tuple[str, ...] = ()) -> dict[str, Any]:
        payload = row.model_dump(mode="json")
        for key in exclude_none_timestamps:
            if payload.get(key) is None:
                payload.pop(key, None)
        return payload

    def _assert_row_ownership(self, table: str, row_id: str, user_id: str) -> None:
        resp = (
            self._client.table(table)
            .select("user_id")
            .eq("id", row_id)
            .limit(1)
            .execute()
        )
        data = resp.data or []
        if data and data[0].get("user_id") != user_id:
            raise PermissionError(
                f"Cross-user id collision on {table}.id={row_id}: "
                f"owned by {data[0].get('user_id')}, cannot write as {user_id}."
            )

    # --- 1. user_profiles ---
    def get_user_profile(self, user_id: str) -> UserProfileRow | None:
        resp = (
            self._client.table("user_profiles")
            .select("*")
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        data = resp.data or []
        return UserProfileRow.model_validate(data[0]) if data else None

    def upsert_user_profile(self, row: UserProfileRow) -> UserProfileRow:
        payload = self._dump_row(row, exclude_none_timestamps=("created_at", "updated_at"))
        resp = (
            self._client.table("user_profiles")
            .upsert(payload, on_conflict="user_id")
            .execute()
        )
        return UserProfileRow.model_validate((resp.data or [payload])[0])

    # --- 2. source_subscriptions ---
    def upsert_source_subscription(
        self, row: SourceSubscriptionRow
    ) -> SourceSubscriptionRow:
        self._assert_row_ownership("source_subscriptions", row.id, row.user_id)
        payload = self._dump_row(row, exclude_none_timestamps=("created_at",))
        resp = (
            self._client.table("source_subscriptions")
            .upsert(payload, on_conflict="id")
            .execute()
        )
        return SourceSubscriptionRow.model_validate((resp.data or [payload])[0])

    def list_source_subscriptions(
        self,
        user_id: str,
        *,
        active_only: bool = True,
        lang: str | None = None,
        domain: str | None = None,
    ) -> list[SourceSubscriptionRow]:
        q = self._client.table("source_subscriptions").select("*").eq("user_id", user_id)
        if active_only:
            q = q.eq("is_active", True)
        if lang is not None:
            q = q.eq("lang", lang)
        if domain is not None:
            q = q.eq("domain", domain)
        resp = q.order("created_at", desc=True).execute()
        return [SourceSubscriptionRow.model_validate(item) for item in (resp.data or [])]

    # --- 3. study_articles ---
    def upsert_article(self, row: StudyArticleRow) -> StudyArticleRow:
        self._assert_row_ownership("study_articles", row.id, row.user_id)
        payload = self._dump_row(
            row,
            exclude_none_timestamps=(
                "created_at",
                "updated_at",
                "user_edited_at",
                "deleted_at",
                "bundle_updated_at",
            ),
        )
        resp = (
            self._client.table("study_articles")
            .upsert(payload, on_conflict="id")
            .execute()
        )
        return StudyArticleRow.model_validate((resp.data or [payload])[0])

    def get_article(
        self, article_id: str, user_id: str, *, include_deleted: bool = False
    ) -> StudyArticleRow | None:
        q = (
            self._client.table("study_articles")
            .select("*")
            .eq("id", article_id)
            .eq("user_id", user_id)
        )
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        resp = q.limit(1).execute()
        data = resp.data or []
        if not data:
            return None
        art = StudyArticleRow.model_validate(data[0])
        if not include_deleted and art.deleted_at is not None:
            return None
        return art

    def find_article_by_url(
        self, user_id: str, original_url: str, *, include_deleted: bool = True
    ) -> StudyArticleRow | None:
        q = (
            self._client.table("study_articles")
            .select("*")
            .eq("user_id", user_id)
            .eq("original_url", original_url)
        )
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        resp = q.limit(1).execute()
        data = resp.data or []
        return StudyArticleRow.model_validate(data[0]) if data else None

    def find_articles_by_urls(
        self, user_id: str, urls: Sequence[str], *, include_deleted: bool = True
    ) -> dict[str, StudyArticleRow]:
        unique_urls = list(dict.fromkeys(u for u in urls if u))
        if not unique_urls:
            return {}
        out: dict[str, StudyArticleRow] = {}
        chunk_size = 50
        for idx in range(0, len(unique_urls), chunk_size):
            batch = unique_urls[idx : idx + chunk_size]
            q = (
                self._client.table("study_articles")
                .select("*")
                .eq("user_id", user_id)
                .in_("original_url", batch)
            )
            if not include_deleted and hasattr(q, "is_"):
                q = q.is_("deleted_at", "null")
            resp = q.execute()
            for item in resp.data or []:
                art = StudyArticleRow.model_validate(item)
                if art.original_url and (include_deleted or art.deleted_at is None):
                    out[art.original_url] = art
        return out

    def list_articles(
        self,
        user_id: str,
        *,
        funnel_stage: str | None = None,
        funnel_stages: Sequence[str] | None = None,
        read_status: str | None = None,
        cluster_id: str | None = None,
        include_deleted: bool = False,
        limit: int = 50,
    ) -> list[StudyArticleRow]:
        q = self._client.table("study_articles").select("*").eq("user_id", user_id)
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        if funnel_stage is not None:
            q = q.eq("funnel_stage", funnel_stage)
        if funnel_stages:
            q = q.in_("funnel_stage", list(funnel_stages))
        if read_status is not None:
            q = q.eq("read_status", read_status)
        if cluster_id is not None:
            q = q.eq("same_event_cluster_id", cluster_id)
        resp = q.order("created_at", desc=True).limit(limit).execute()
        rows = [StudyArticleRow.model_validate(item) for item in (resp.data or [])]
        if not include_deleted:
            rows = [r for r in rows if r.deleted_at is None]
        return rows

    def update_article(
        self, article_id: str, user_id: str, patch: dict[str, Any]
    ) -> StudyArticleRow:
        serialized = {
            k: (normalize_utc_iso(v) if isinstance(v, datetime) else v)
            for k, v in patch.items()
        }
        resp = (
            self._client.table("study_articles")
            .update(serialized)
            .eq("id", article_id)
            .eq("user_id", user_id)
            .execute()
        )
        data = resp.data or []
        if not data:
            raise KeyError(f"Article {article_id} not found for user {user_id}")
        return StudyArticleRow.model_validate(data[0])

    def delete_article(self, article_id: str, user_id: str) -> bool:
        """Soft-delete article preserving tombstone for URL dedup."""
        now_iso = normalize_utc_iso(_utc_now())
        q = (
            self._client.table("study_articles")
            .update({"deleted_at": now_iso, "user_edited_at": now_iso})
            .eq("id", article_id)
            .eq("user_id", user_id)
        )
        if hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        resp = q.execute()
        return bool(resp.data)

    def metabolize_expired_articles(
        self, target_user: str, *, now: datetime | None = None
    ) -> list[tuple[str, str | None]]:
        del now  # PostgreSQL server uses NOW() inside metabolize_expired_articles
        resp = self._client.rpc(
            "metabolize_expired_articles", {"target_user": target_user}
        ).execute()
        rows = resp.data or []
        return [
            (str(item["archived_id"]), item.get("audio_key_to_purge"))
            for item in rows
        ]

    # --- 4. lexical_ledger ---
    def get_lexical_entry(
        self, user_id: str, lang: str, lemma: str
    ) -> LexicalLedgerRow | None:
        resp = (
            self._client.table("lexical_ledger")
            .select("*")
            .eq("user_id", user_id)
            .eq("lang", lang)
            .eq("lemma", lemma)
            .limit(1)
            .execute()
        )
        data = resp.data or []
        return LexicalLedgerRow.model_validate(data[0]) if data else None

    def upsert_lexical_entry(self, row: LexicalLedgerRow) -> LexicalLedgerRow:
        payload = self._dump_row(
            row,
            exclude_none_timestamps=(
                "next_review_at",
                "updated_at",
                *_LEXICAL_CONTEXT_COLS,
            ),
        )
        for col in _LEXICAL_CONTEXT_COLS:
            if col not in payload:
                val = _get_optional_row_attr(row, col)
                if val is not None:
                    payload[col] = (
                        float(val) if col in _LEXICAL_CONTEXT_REAL_COLS else val
                    )
        resp = (
            self._client.table("lexical_ledger")
            .upsert(payload, on_conflict="user_id,lang,lemma")
            .execute()
        )
        return LexicalLedgerRow.model_validate((resp.data or [payload])[0])

    def list_lexical_entries(
        self,
        user_id: str,
        *,
        lang: str | None = None,
        max_tier: int | None = None,
    ) -> list[LexicalLedgerRow]:
        q = self._client.table("lexical_ledger").select("*").eq("user_id", user_id)
        if lang is not None:
            q = q.eq("lang", lang)
        if max_tier is not None:
            q = q.lte("scaffold_tier", max_tier)
        resp = q.order("next_review_at", desc=False).execute()
        return [LexicalLedgerRow.model_validate(item) for item in (resp.data or [])]

    def list_due_lexical_entries(
        self,
        user_id: str,
        *,
        before: datetime | None = None,
        lang: str | None = None,
        limit: int = 50,
    ) -> list[LexicalLedgerRow]:
        cutoff_iso = normalize_utc_iso(before or _utc_now())
        q = (
            self._client.table("lexical_ledger")
            .select("*")
            .eq("user_id", user_id)
            .lt("scaffold_tier", 3)
            .lte("next_review_at", cutoff_iso)
        )
        if lang is not None:
            q = q.eq("lang", lang)
        resp = q.order("next_review_at", desc=False).limit(limit).execute()
        return [LexicalLedgerRow.model_validate(item) for item in (resp.data or [])]

    # --- 5. concept_ledger ---
    def get_concept(
        self, user_id: str, canonical_key: str
    ) -> ConceptLedgerRow | None:
        resp = (
            self._client.table("concept_ledger")
            .select("*")
            .eq("user_id", user_id)
            .eq("canonical_key", canonical_key)
            .limit(1)
            .execute()
        )
        data = resp.data or []
        return ConceptLedgerRow.model_validate(data[0]) if data else None

    def upsert_concept(self, row: ConceptLedgerRow) -> ConceptLedgerRow:
        payload = self._dump_row(row, exclude_none_timestamps=("updated_at",))
        resp = (
            self._client.table("concept_ledger")
            .upsert(payload, on_conflict="user_id,canonical_key")
            .execute()
        )
        return ConceptLedgerRow.model_validate((resp.data or [payload])[0])

    def list_concepts(
        self, user_id: str, *, domain: str | None = None
    ) -> list[ConceptLedgerRow]:
        q = self._client.table("concept_ledger").select("*").eq("user_id", user_id)
        if domain is not None:
            q = q.eq("domain", domain)
        resp = q.order("updated_at", desc=True).execute()
        return [ConceptLedgerRow.model_validate(item) for item in (resp.data or [])]

    # --- 6. commute_flags ---
    def create_commute_flag(
        self, row: CommuteFlagRow, *, event_id: str | None = None
    ) -> tuple[CommuteFlagRow, bool]:
        with self.event_guard(row.user_id):
            target_row = row
            if event_id:
                deterministic_id = _deterministic_flag_id(row.user_id, event_id)
                if self.has_processed_event(row.user_id, event_id):
                    existing = self.get_commute_flag(deterministic_id, row.user_id)
                    if existing is not None:
                        return existing, False
                target_row = row.model_copy(update={"id": deterministic_id})
                self._assert_row_ownership(
                    "commute_flags", target_row.id, target_row.user_id
                )
                existing = self.get_commute_flag(target_row.id, target_row.user_id)
                if existing is not None:
                    self.record_processed_event(
                        target_row.user_id,
                        event_id,
                        kind="commute_flag",
                        result={"flag_id": existing.id},
                    )
                    return existing, False
            else:
                self._assert_row_ownership(
                    "commute_flags", target_row.id, target_row.user_id
                )

            payload = self._dump_row(target_row, exclude_none_timestamps=("created_at",))
            resp = (
                self._client.table("commute_flags")
                .upsert(payload, on_conflict="id", ignore_duplicates=True)
                .execute()
            )
            data = resp.data or []
            if data:
                saved = CommuteFlagRow.model_validate(data[0])
                created = True
            else:
                existing_after = self.get_commute_flag(target_row.id, target_row.user_id)
                if existing_after is not None:
                    saved = existing_after
                    created = False
                else:
                    saved = CommuteFlagRow.model_validate(payload)
                    created = True

            if event_id:
                self.record_processed_event(
                    target_row.user_id,
                    event_id,
                    kind="commute_flag",
                    result={"flag_id": saved.id},
                )
            return saved, created

    def get_commute_flag(
        self, flag_id: str, user_id: str
    ) -> CommuteFlagRow | None:
        resp = (
            self._client.table("commute_flags")
            .select("*")
            .eq("id", flag_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        data = resp.data or []
        return CommuteFlagRow.model_validate(data[0]) if data else None

    def list_commute_flags(
        self,
        user_id: str,
        *,
        inbox_status: str | None = None,
        limit: int = 100,
    ) -> list[CommuteFlagRow]:
        q = self._client.table("commute_flags").select("*").eq("user_id", user_id)
        if inbox_status is not None:
            q = q.eq("inbox_status", inbox_status)
        resp = q.order("created_at", desc=True).limit(limit).execute()
        return [CommuteFlagRow.model_validate(item) for item in (resp.data or [])]

    def update_commute_flag(
        self, flag_id: str, user_id: str, patch: dict[str, Any]
    ) -> CommuteFlagRow:
        serialized = {
            k: (normalize_utc_iso(v) if isinstance(v, datetime) else v)
            for k, v in patch.items()
        }
        resp = (
            self._client.table("commute_flags")
            .update(serialized)
            .eq("id", flag_id)
            .eq("user_id", user_id)
            .execute()
        )
        data = resp.data or []
        if not data:
            raise KeyError(f"CommuteFlag {flag_id} not found for user {user_id}")
        return CommuteFlagRow.model_validate(data[0])

    # --- 7. dossiers ---
    def get_dossier(
        self, dossier_id: str, user_id: str, *, include_deleted: bool = False
    ) -> DossierRow | None:
        q = (
            self._client.table("dossiers")
            .select("*")
            .eq("id", dossier_id)
            .eq("user_id", user_id)
        )
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        resp = q.limit(1).execute()
        data = resp.data or []
        if not data:
            return None
        dossier = DossierRow.model_validate(data[0])
        if not include_deleted and dossier.deleted_at is not None:
            return None
        return dossier

    def get_dossier_by_slug(
        self, user_id: str, slug: str, *, include_deleted: bool = False
    ) -> DossierRow | None:
        q = (
            self._client.table("dossiers")
            .select("*")
            .eq("user_id", user_id)
            .eq("slug", slug)
        )
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        resp = q.limit(1).execute()
        data = resp.data or []
        if not data:
            return None
        dossier = DossierRow.model_validate(data[0])
        if not include_deleted and dossier.deleted_at is not None:
            return None
        return dossier

    def upsert_dossier(self, row: DossierRow) -> DossierRow:
        self._assert_row_ownership("dossiers", row.id, row.user_id)
        payload = self._dump_row(row, exclude_none_timestamps=("updated_at",))
        resp = (
            self._client.table("dossiers")
            .upsert(payload, on_conflict="user_id,slug")
            .execute()
        )
        return DossierRow.model_validate((resp.data or [payload])[0])

    def list_dossiers(
        self,
        user_id: str,
        *,
        domain: str | None = None,
        include_deleted: bool = False,
    ) -> list[DossierRow]:
        q = self._client.table("dossiers").select("*").eq("user_id", user_id)
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        if domain is not None:
            q = q.eq("domain", domain)
        resp = q.order("updated_at", desc=True).execute()
        rows = [DossierRow.model_validate(item) for item in (resp.data or [])]
        if not include_deleted:
            rows = [r for r in rows if r.deleted_at is None]
        return rows

    # --- 8. thesis_cards ---
    def upsert_thesis_card(self, row: ThesisCardRow) -> ThesisCardRow:
        self._assert_row_ownership("thesis_cards", row.id, row.user_id)
        payload = self._dump_row(
            row, exclude_none_timestamps=("next_review_at", "created_at", "updated_at")
        )
        resp = (
            self._client.table("thesis_cards")
            .upsert(payload, on_conflict="id")
            .execute()
        )
        return ThesisCardRow.model_validate((resp.data or [payload])[0])

    def get_thesis_card(
        self, card_id: str, user_id: str, *, include_deleted: bool = False
    ) -> ThesisCardRow | None:
        q = (
            self._client.table("thesis_cards")
            .select("*")
            .eq("id", card_id)
            .eq("user_id", user_id)
        )
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        resp = q.limit(1).execute()
        data = resp.data or []
        if not data:
            return None
        card = ThesisCardRow.model_validate(data[0])
        if not include_deleted and card.deleted_at is not None:
            return None
        return card

    def list_thesis_cards(
        self,
        user_id: str,
        *,
        dossier_id: str | None = None,
        include_deleted: bool = False,
    ) -> list[ThesisCardRow]:
        q = self._client.table("thesis_cards").select("*").eq("user_id", user_id)
        if not include_deleted and hasattr(q, "is_"):
            q = q.is_("deleted_at", "null")
        if dossier_id is not None:
            q = q.eq("dossier_id", dossier_id)
        resp = q.order("created_at", desc=True).execute()
        rows = [ThesisCardRow.model_validate(item) for item in (resp.data or [])]
        if not include_deleted:
            rows = [r for r in rows if r.deleted_at is None]
        return rows

    def update_thesis_card(
        self, card_id: str, user_id: str, patch: dict[str, Any]
    ) -> ThesisCardRow:
        serialized = {
            k: (normalize_utc_iso(v) if isinstance(v, datetime) else v)
            for k, v in patch.items()
        }
        resp = (
            self._client.table("thesis_cards")
            .update(serialized)
            .eq("id", card_id)
            .eq("user_id", user_id)
            .execute()
        )
        data = resp.data or []
        if not data:
            raise KeyError(f"ThesisCard {card_id} not found for user {user_id}")
        return ThesisCardRow.model_validate(data[0])

    # --- Event deduplication (shared Supabase processed_events + SQLite fallback) ---
    def has_processed_event(self, user_id: str, event_id: str) -> bool:
        try:
            resp = (
                self._client.table("processed_events")
                .select("event_id")
                .eq("user_id", user_id)
                .eq("event_id", event_id)
                .limit(1)
                .execute()
            )
            if resp.data:
                return True
        except Exception:
            pass
        with self._dedup_lock:
            row = self._dedup_conn.execute(
                "SELECT 1 FROM _processed_events WHERE user_id = ? AND event_id = ?",
                (user_id, event_id),
            ).fetchone()
            return row is not None

    def record_processed_event(
        self,
        user_id: str,
        event_id: str,
        *,
        kind: str,
        result: dict[str, Any] | None = None,
    ) -> bool:
        created_at = normalize_utc_iso(_utc_now())
        remote_inserted: bool | None = None
        try:
            resp = (
                self._client.table("processed_events")
                .upsert(
                    {
                        "user_id": user_id,
                        "event_id": event_id,
                        "kind": kind,
                        "result_json": result,
                        "created_at": created_at,
                    },
                    on_conflict="user_id,event_id",
                    ignore_duplicates=True,
                )
                .execute()
            )
            remote_inserted = bool(resp.data)
        except Exception:
            remote_inserted = None

        with self._dedup_lock:
            cur = self._dedup_conn.execute(
                """
                INSERT OR IGNORE INTO _processed_events (
                    user_id, event_id, kind, result_json, created_at
                ) VALUES (?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    event_id,
                    kind,
                    _json_dumps(result) if result is not None else None,
                    created_at,
                ),
            )
            local_inserted = cur.rowcount > 0
        return remote_inserted if remote_inserted is not None else local_inserted

    @contextmanager
    def event_guard(self, user_id: str) -> Iterator[None]:
        with self._user_locks_guard:
            lock = self._user_locks.setdefault(user_id, threading.RLock())
        with lock:
            yield

    def claim_processed_event(
        self, user_id: str, event_id: str, *, kind: str
    ) -> bool:
        return self.record_processed_event(user_id, event_id, kind=kind, result=None)

    def finalize_processed_event(
        self,
        user_id: str,
        event_id: str,
        *,
        kind: str,
        result: dict[str, Any] | None = None,
    ) -> None:
        try:
            (
                self._client.table("processed_events")
                .update({"kind": kind, "result_json": result})
                .eq("user_id", user_id)
                .eq("event_id", event_id)
                .execute()
            )
        except Exception:
            pass
        with self._dedup_lock:
            self._dedup_conn.execute(
                """
                UPDATE _processed_events
                SET kind = ?, result_json = ?
                WHERE user_id = ? AND event_id = ?
                """,
                (
                    kind,
                    _json_dumps(result) if result is not None else None,
                    user_id,
                    event_id,
                ),
            )

    def release_processed_event(self, user_id: str, event_id: str) -> None:
        try:
            (
                self._client.table("processed_events")
                .delete()
                .eq("user_id", user_id)
                .eq("event_id", event_id)
                .execute()
            )
        except Exception:
            pass
        with self._dedup_lock:
            self._dedup_conn.execute(
                "DELETE FROM _processed_events WHERE user_id = ? AND event_id = ?",
                (user_id, event_id),
            )

    # --- v3.0 Distributed Coordination, Nodes, Job Leases & FSRS Inbox (Live Supabase) ---
    def acquire_job_lease(
        self,
        *,
        user_id: str,
        job_key: str,
        job_type: str,
        owner_run_id: str,
        lease_seconds: int = 180,
        checkpoint: dict[str, Any] | None = None,
    ) -> tuple[bool, WorkerJobRunRow]:
        resp = self._client.rpc(
            "acquire_job_lease",
            {
                "p_user_id": user_id,
                "p_job_key": job_key,
                "p_job_type": job_type,
                "p_owner_run_id": owner_run_id,
                "p_lease_seconds": max(30, int(lease_seconds)),
                "p_checkpoint": checkpoint or {},
            },
        ).execute()
        rows = resp.data or []
        if not rows:
            raise RuntimeError(f"acquire_job_lease returned empty result for {job_key}")
        item = rows[0]
        acquired = bool(item["acquired"])
        job_id = str(item["job_id"])
        row = self.get_job_run(job_id, user_id)
        if row is None:
            row = WorkerJobRunRow(
                job_id=job_id,
                user_id=user_id,
                job_key=job_key,
                job_type=job_type,
                owner_run_id=str(item["owner_run_id"]),
                status="running",
                lease_expires_at=item["lease_expires_at"],
                checkpoint_json=item.get("checkpoint_json") or {},
                started_at=_utc_now(),
            )
        return acquired, row

    def renew_job_lease(
        self,
        *,
        job_id: str,
        owner_run_id: str,
        lease_seconds: int = 180,
        checkpoint: dict[str, Any] | None = None,
    ) -> bool:
        resp = self._client.rpc(
            "renew_job_lease",
            {
                "p_job_id": job_id,
                "p_owner_run_id": owner_run_id,
                "p_lease_seconds": max(30, int(lease_seconds)),
                "p_checkpoint": checkpoint,
            },
        ).execute()
        return bool(resp.data)

    def finish_job_run(
        self,
        *,
        job_id: str,
        owner_run_id: str,
        status: str,
        checkpoint: dict[str, Any] | None = None,
        result: dict[str, Any] | None = None,
        error_text: str | None = None,
    ) -> bool:
        resp = self._client.rpc(
            "finish_job_run",
            {
                "p_job_id": job_id,
                "p_owner_run_id": owner_run_id,
                "p_status": status,
                "p_checkpoint": checkpoint,
                "p_result": result,
                "p_error_text": error_text[:240] if error_text else None,
            },
        ).execute()
        return bool(resp.data)

    def get_job_run(self, job_id: str, user_id: str) -> WorkerJobRunRow | None:
        resp = (
            self._client.table("worker_job_runs")
            .select("*")
            .eq("job_id", job_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        data = resp.data or []
        return WorkerJobRunRow.model_validate(data[0]) if data else None

    def list_job_runs(
        self,
        user_id: str,
        *,
        job_key: str | None = None,
        statuses: Sequence[str] | None = None,
        limit: int = 20,
    ) -> list[WorkerJobRunRow]:
        q = self._client.table("worker_job_runs").select("*").eq("user_id", user_id)
        if job_key is not None:
            q = q.eq("job_key", job_key)
        if statuses:
            q = q.in_("status", list(statuses))
        resp = q.order("started_at", desc=True).limit(limit).execute()
        return [WorkerJobRunRow.model_validate(item) for item in (resp.data or [])]

    def claim_pending_commute_flags(
        self,
        user_id: str,
        owner_run_id: str,
        *,
        limit: int = 10,
        claim_seconds: int = 180,
        max_attempts: int = 3,
    ) -> list[CommuteFlagRow]:
        resp = self._client.rpc(
            "claim_pending_commute_flags",
            {
                "p_user_id": user_id,
                "p_owner_run_id": owner_run_id,
                "p_limit": limit,
                "p_claim_seconds": claim_seconds,
                "p_max_attempts": max_attempts,
            },
        ).execute()
        return [CommuteFlagRow.model_validate(item) for item in (resp.data or [])]

    def upsert_worker_node(self, row: WorkerNodeRow) -> WorkerNodeRow:
        payload = self._dump_row(row, exclude_none_timestamps=("updated_at",))
        resp = (
            self._client.table("worker_nodes")
            .upsert(payload, on_conflict="node_id")
            .execute()
        )
        return WorkerNodeRow.model_validate((resp.data or [payload])[0])

    def list_worker_nodes(self, user_id: str) -> list[WorkerNodeRow]:
        resp = (
            self._client.table("worker_nodes")
            .select("*")
            .eq("user_id", user_id)
            .order("priority", desc=False)
            .execute()
        )
        return [WorkerNodeRow.model_validate(item) for item in (resp.data or [])]

    def enqueue_fsrs_inbox_event(
        self, user_id: str, event_id: str, payload_json: dict[str, Any]
    ) -> bool:
        resp = (
            self._client.table("fsrs_event_inbox")
            .upsert(
                {
                    "user_id": user_id,
                    "event_id": event_id,
                    "payload_json": payload_json,
                },
                on_conflict="user_id,event_id",
                ignore_duplicates=True,
            )
            .execute()
        )
        return bool(resp.data)

    def list_unprocessed_fsrs_inbox(
        self, user_id: str, *, limit: int = 100
    ) -> list[dict[str, Any]]:
        q = (
            self._client.table("fsrs_event_inbox")
            .select("*")
            .eq("user_id", user_id)
        )
        if hasattr(q, "is_"):
            q = q.is_("processed_at", "null")
        resp = q.order("created_at", desc=False).limit(limit).execute()
        return list(resp.data or [])

    def mark_fsrs_inbox_processed(
        self, user_id: str, event_ids: Sequence[str]
    ) -> int:
        ids = [e for e in event_ids if e]
        if not ids:
            return 0
        now_iso = normalize_utc_iso(_utc_now())
        resp = (
            self._client.table("fsrs_event_inbox")
            .update({"processed_at": now_iso})
            .eq("user_id", user_id)
            .in_("event_id", ids)
            .execute()
        )
        return len(resp.data or [])

    def get_ai_routing_config(self, user_id: str) -> dict[str, Any]:
        resp = (
            self._client.table("worker_ai_routing_config")
            .select("*")
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        rows = resp.data or []
        if rows:
            item = rows[0]
            return {
                "user_id": item["user_id"],
                "routing_json": _json_loads(item.get("routing_json"), {}),
                "config_version": int(item.get("config_version", 1)),
                "podcast_feed_token": str(item.get("podcast_feed_token") or ""),
                "updated_at": item.get("updated_at"),
            }
        token = secrets.token_hex(32)
        payload = {
            "user_id": user_id,
            "routing_json": {},
            "config_version": 1,
            "podcast_feed_token": token,
            "updated_at": normalize_utc_iso(_utc_now()),
        }
        ins = (
            self._client.table("worker_ai_routing_config")
            .upsert(payload, on_conflict="user_id")
            .execute()
        )
        out = (ins.data or [payload])[0]
        return {
            "user_id": out["user_id"],
            "routing_json": _json_loads(out.get("routing_json"), {}),
            "config_version": int(out.get("config_version", 1)),
            "podcast_feed_token": str(out.get("podcast_feed_token") or token),
            "updated_at": out.get("updated_at"),
        }

    def upsert_ai_routing_config(
        self,
        user_id: str,
        routing_json: dict[str, Any],
        *,
        config_version: int | None = None,
        podcast_feed_token: str | None = None,
    ) -> dict[str, Any]:
        existing = self.get_ai_routing_config(user_id)
        next_ver = (
            int(config_version)
            if config_version is not None
            else int(existing["config_version"]) + 1
        )
        next_token = podcast_feed_token or str(existing["podcast_feed_token"]) or secrets.token_hex(32)
        payload = {
            "user_id": user_id,
            "routing_json": routing_json,
            "config_version": next_ver,
            "podcast_feed_token": next_token,
            "updated_at": normalize_utc_iso(_utc_now()),
        }
        resp = (
            self._client.table("worker_ai_routing_config")
            .upsert(payload, on_conflict="user_id")
            .execute()
        )
        out = (resp.data or [payload])[0]
        return {
            "user_id": out["user_id"],
            "routing_json": _json_loads(out.get("routing_json"), {}),
            "config_version": int(out.get("config_version", next_ver)),
            "podcast_feed_token": str(out.get("podcast_feed_token") or next_token),
            "updated_at": out.get("updated_at"),
        }

    def rotate_podcast_feed_token(self, user_id: str) -> str:
        existing = self.get_ai_routing_config(user_id)
        new_token = secrets.token_hex(32)
        self.upsert_ai_routing_config(
            user_id,
            existing["routing_json"],
            config_version=int(existing["config_version"]) + 1,
            podcast_feed_token=new_token,
        )
        return new_token

    def get_daily_study_plan(
        self, user_id: str, plan_date: str, mode: str = "FOCUS_20M"
    ) -> DailyStudyPlanRow | None:
        resp = (
            self._client.table("daily_study_plans")
            .select("*")
            .eq("user_id", user_id)
            .eq("plan_date", plan_date)
            .limit(1)
            .execute()
        )
        rows = resp.data or []
        if not rows:
            return None
        raw = rows[0]
        pj = _json_loads(raw.get("plan_json"), {})
        modes_map = pj.get("_modes") if isinstance(pj, dict) else None
        if isinstance(modes_map, dict) and mode in modes_map:
            entry = modes_map[mode]
            return DailyStudyPlanRow.model_validate(
                {
                    "user_id": raw["user_id"],
                    "plan_date": str(raw["plan_date"]),
                    "mode": mode,
                    "plan_json": entry.get("plan_json", {}),
                    "ai_meta": entry.get("ai_meta", {}),
                    "created_at": raw.get("created_at"),
                    "updated_at": raw.get("updated_at"),
                }
            )
        if str(raw.get("default_budget") or "FOCUS_20M") != mode:
            return None
        ai_meta = pj.get("_ai_meta", {}) if isinstance(pj, dict) else {}
        clean_plan = (
            {k: v for k, v in pj.items() if not k.startswith("_")}
            if isinstance(pj, dict)
            else {}
        )
        return DailyStudyPlanRow.model_validate(
            {
                "user_id": raw["user_id"],
                "plan_date": str(raw["plan_date"]),
                "mode": mode,
                "plan_json": clean_plan,
                "ai_meta": ai_meta if isinstance(ai_meta, dict) else {},
                "created_at": raw.get("created_at"),
                "updated_at": raw.get("updated_at"),
            }
        )

    def upsert_daily_study_plan(self, row: DailyStudyPlanRow) -> DailyStudyPlanRow:
        now_iso = normalize_utc_iso(_utc_now())
        existing_resp = (
            self._client.table("daily_study_plans")
            .select("plan_json")
            .eq("user_id", row.user_id)
            .eq("plan_date", row.plan_date)
            .limit(1)
            .execute()
        )
        existing_pj = (
            _json_loads((existing_resp.data or [{}])[0].get("plan_json"), {})
            if existing_resp.data
            else {}
        )
        modes_map = (
            dict(existing_pj.get("_modes", {}))
            if isinstance(existing_pj, dict) and isinstance(existing_pj.get("_modes"), dict)
            else {}
        )
        modes_map[row.mode] = {
            "plan_json": row.plan_json,
            "ai_meta": row.ai_meta,
        }
        stored_plan_json = {
            **row.plan_json,
            "_ai_meta": row.ai_meta,
            "_modes": modes_map,
        }
        payload = {
            "user_id": row.user_id,
            "plan_date": row.plan_date,
            "default_budget": row.mode,
            "plan_json": stored_plan_json,
            "updated_at": normalize_utc_iso(row.updated_at) or now_iso,
        }
        resp = (
            self._client.table("daily_study_plans")
            .upsert(payload, on_conflict="user_id,plan_date")
            .execute()
        )
        saved = (resp.data or [payload])[0]
        return DailyStudyPlanRow.model_validate(
            {
                "user_id": saved["user_id"],
                "plan_date": str(saved["plan_date"]),
                "mode": row.mode,
                "plan_json": row.plan_json,
                "ai_meta": row.ai_meta,
                "created_at": saved.get("created_at"),
                "updated_at": saved.get("updated_at"),
            }
        )

    @staticmethod
    def _row_to_metrics_snapshot(raw: dict[str, Any]) -> DailyMetricsSnapshotRow:
        ai_stats = _json_loads(raw.get("ai_stats_json"), {})
        if not isinstance(ai_stats, dict):
            ai_stats = {}
        focus_minutes = float(ai_stats.get("_focus_minutes", 0.0) or 0.0)
        has_coverage = ai_stats.get("_has_coverage", True)
        has_scaffolds = ai_stats.get("_has_scaffolds", True)
        has_wpm = ai_stats.get("_has_wpm", True)
        clean_ai = {k: v for k, v in ai_stats.items() if not k.startswith("_")}
        cov = raw.get("coverage_pct")
        scaf = raw.get("scaffolds_per_1k")
        wpm = raw.get("reading_wpm")
        return DailyMetricsSnapshotRow.model_validate(
            {
                "user_id": raw["user_id"],
                "snapshot_date": str(raw.get("metric_date") or raw.get("snapshot_date")),
                "real_coverage_pct": float(cov) if (cov is not None and has_coverage) else None,
                "coverage_is_estimated": bool(raw.get("coverage_is_estimated", True)),
                "scaffolds_per_1k": float(scaf) if (scaf is not None and has_scaffolds) else None,
                "reading_wpm": float(wpm) if (wpm is not None and has_wpm) else None,
                "articles_completed": int(raw.get("articles_sampled") or 0),
                "focus_minutes": focus_minutes,
                "ai_stats_json": clean_ai,
                "created_at": raw.get("created_at"),
            }
        )

    def get_daily_metrics_snapshot(
        self, user_id: str, snapshot_date: str
    ) -> DailyMetricsSnapshotRow | None:
        resp = (
            self._client.table("daily_metrics_snapshots")
            .select("*")
            .eq("user_id", user_id)
            .eq("metric_date", snapshot_date)
            .limit(1)
            .execute()
        )
        rows = resp.data or []
        return self._row_to_metrics_snapshot(rows[0]) if rows else None

    def upsert_daily_metrics_snapshot(
        self, row: DailyMetricsSnapshotRow
    ) -> DailyMetricsSnapshotRow:
        stored_ai = {
            **(row.ai_stats_json or {}),
            "_focus_minutes": float(row.focus_minutes or 0.0),
            "_has_coverage": row.real_coverage_pct is not None,
            "_has_scaffolds": row.scaffolds_per_1k is not None,
            "_has_wpm": row.reading_wpm is not None,
        }
        payload = {
            "user_id": row.user_id,
            "metric_date": row.snapshot_date,
            "coverage_pct": float(row.real_coverage_pct or 0.0),
            "coverage_is_estimated": bool(row.coverage_is_estimated),
            "scaffolds_per_1k": float(row.scaffolds_per_1k or 0.0),
            "reading_wpm": float(row.reading_wpm or 0.0),
            "reading_wpm_is_estimated": row.reading_wpm is None,
            "articles_sampled": int(row.articles_completed or 0),
            "ai_stats_json": stored_ai,
        }
        resp = (
            self._client.table("daily_metrics_snapshots")
            .upsert(payload, on_conflict="user_id,metric_date")
            .execute()
        )
        saved = (resp.data or [payload])[0]
        return self._row_to_metrics_snapshot(saved)

    def list_daily_metrics_snapshots(
        self, user_id: str, *, limit: int = 30
    ) -> list[DailyMetricsSnapshotRow]:
        resp = (
            self._client.table("daily_metrics_snapshots")
            .select("*")
            .eq("user_id", user_id)
            .order("metric_date", desc=True)
            .limit(max(1, int(limit)))
            .execute()
        )
        rows = [self._row_to_metrics_snapshot(r) for r in (resp.data or [])]
        return sorted(rows, key=lambda r: r.snapshot_date)


def create_db_client(
    settings: WorkerSettings | None = None,
    *,
    force_offline: bool = False,
    db_path: str | Path | None = None,
) -> DatabaseStore:
    """Create either OfflineSupabaseStore or LiveSupabaseStore based on configuration."""
    cfg = settings or get_settings()
    if force_offline or cfg.is_offline_mode:
        target = (
            db_path
            if db_path is not None
            else (cfg.resolved_local_data_dir / "offline_supabase.db")
        )
        return OfflineSupabaseStore(
            db_path=target,
            default_profile=cfg.default_user_profile,
        )
    dedup_path = cfg.resolved_local_data_dir / "event_dedup.db"
    return LiveSupabaseStore(dedup_db_path=dedup_path, settings=cfg)
