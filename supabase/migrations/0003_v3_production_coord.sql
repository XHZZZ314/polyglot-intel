-- supabase/migrations/0003_v3_production_coord.sql
-- Polyglot Intel (语读) v3.0 Formal Production Coordination, Least-Privilege, Sync & Learning Schema
-- Prerequisite: 0001_initial_schema.sql and 0002_personal_phase_grants.sql
-- Idempotent: safe to re-apply after 0003_v3_production_coord.rollback.sql.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Migration Audit Ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.schema_migrations (version, description) VALUES
    ('0001_initial_schema', 'Initial 8-table schema and metabolize_expired_articles RPC'),
    ('0002_personal_phase_grants', 'Baseline personal-phase grants'),
    ('0003_v3_production_coord', 'v3.0 least-privilege columns, soft-delete, LWW RPCs, job leases, FSRS inbox, and storage RLS')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Additive Columns on Existing Tables (preserving zero-downtime compatibility)
-- ---------------------------------------------------------------------------

-- 2a. study_articles: separate Worker updated_at from user_edited_at, plus soft-delete & bundle cache invalidation
ALTER TABLE public.study_articles
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS user_edited_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS bundle_updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_articles_active_not_deleted
    ON public.study_articles (user_id, funnel_stage, created_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_articles_url_dedup
    ON public.study_articles (user_id, original_url)
    WHERE original_url IS NOT NULL;

-- 2b. lexical_ledger: explicit vs implicit evidence isolation + pedagogy telemetry
ALTER TABLE public.lexical_ledger
    ADD COLUMN IF NOT EXISTS explicit_reps INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS implicit_reps INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS triage_origin TEXT NOT NULL DEFAULT 'standard',
    ADD COLUMN IF NOT EXISTS bridge_source_lang TEXT,
    ADD COLUMN IF NOT EXISTS error_category_tag TEXT,
    ADD COLUMN IF NOT EXISTS leech_rehab_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2c. commute_flags: atomic claiming, retry/dead-letter cap, and 5-state inbox_status
ALTER TABLE public.commute_flags
    ADD COLUMN IF NOT EXISTS claimed_by TEXT,
    ADD COLUMN IF NOT EXISTS claim_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_error TEXT;

DO $$
DECLARE
    v_conname TEXT;
BEGIN
    FOR v_conname IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'commute_flags'
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%inbox_status%'
    LOOP
        EXECUTE format('ALTER TABLE public.commute_flags DROP CONSTRAINT IF EXISTS %I', v_conname);
    END LOOP;
END $$;

ALTER TABLE public.commute_flags
    ADD CONSTRAINT commute_flags_inbox_status_check
    CHECK (inbox_status IN ('pending', 'processing', 'prewarmed', 'resolved', 'failed'));

CREATE INDEX IF NOT EXISTS idx_commute_flags_claimable
    ON public.commute_flags (user_id, inbox_status, claim_expires_at, created_at);

-- 2d. dossiers & thesis_cards: LWW user_edited_at and soft-delete tombstones
ALTER TABLE public.dossiers
    ADD COLUMN IF NOT EXISTS user_edited_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.thesis_cards
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS user_edited_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- 3. New Production Coordination, Sync & Learning Tables
-- ---------------------------------------------------------------------------

-- 3a. Worker AI routing config & rotatable podcast token (service_role ONLY — NEVER anon-readable)
CREATE TABLE IF NOT EXISTS public.worker_ai_routing_config (
    user_id UUID PRIMARY KEY REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    routing_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    podcast_feed_token TEXT NOT NULL DEFAULT encode(gen_random_bytes(32), 'hex'),
    config_version INT NOT NULL DEFAULT 1,
    updated_by_node TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.worker_ai_routing_config (user_id)
VALUES ('00000000-0000-0000-0000-000000000001')
ON CONFLICT (user_id) DO NOTHING;

-- 3b. Multi-PC node registry (Mac mini priority=10 / Windows laptop priority=20)
CREATE TABLE IF NOT EXISTS public.worker_nodes (
    node_id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    tailscale_url TEXT,
    priority INT NOT NULL DEFAULT 20,
    last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'busy', 'degraded', 'offline')),
    capabilities_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_worker_nodes_user_priority
    ON public.worker_nodes (user_id, priority ASC);

-- 3c. Distributed lease-locked job runs & checkpoints
CREATE TABLE IF NOT EXISTS public.worker_job_runs (
    job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    job_key TEXT NOT NULL,
    job_type TEXT NOT NULL,
    owner_run_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'aborted')),
    lease_expires_at TIMESTAMPTZ NOT NULL,
    checkpoint_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_json JSONB,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    error_text TEXT CHECK (error_text IS NULL OR char_length(error_text) <= 240)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_job_runs_active_key
    ON public.worker_job_runs (job_key)
    WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS idx_worker_job_runs_user_started
    ON public.worker_job_runs (user_id, started_at DESC);

-- 3d. Shared idempotent event deduplication ledger (service_role ONLY, 90-day retention)
CREATE TABLE IF NOT EXISTS public.processed_events (
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    result_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_processed_events_created
    ON public.processed_events (created_at);

-- 3e. Append-only mobile FSRS event inbox (anon INSERT/SELECT only; replayed by Python FSRS6Engine)
CREATE TABLE IF NOT EXISTS public.fsrs_event_inbox (
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_fsrs_inbox_unprocessed
    ON public.fsrs_event_inbox (user_id, created_at ASC)
    WHERE processed_at IS NULL;

-- 3f. Daily real behavioral metrics snapshots (honest estimated vs measured flags)
CREATE TABLE IF NOT EXISTS public.daily_metrics_snapshots (
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    metric_date DATE NOT NULL,
    metric_version INT NOT NULL DEFAULT 1,
    coverage_pct REAL NOT NULL DEFAULT 0.0,
    coverage_is_estimated BOOLEAN NOT NULL DEFAULT TRUE,
    coverage_algo_version TEXT NOT NULL DEFAULT 'v3_freq_baseline_1',
    scaffolds_per_1k REAL NOT NULL DEFAULT 0.0,
    lookup_rate_per_1k REAL NOT NULL DEFAULT 0.0,
    reading_wpm REAL NOT NULL DEFAULT 0.0,
    reading_wpm_is_estimated BOOLEAN NOT NULL DEFAULT FALSE,
    articles_sampled INT NOT NULL DEFAULT 0,
    ai_stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, metric_date)
);

-- 3g. Dynamic daily study plans (10m / 20m / 45m budgets)
CREATE TABLE IF NOT EXISTS public.daily_study_plans (
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    plan_date DATE NOT NULL,
    default_budget TEXT NOT NULL DEFAULT 'FOCUS_20M'
        CHECK (default_budget IN ('COMMUTE_10M', 'FOCUS_20M', 'DEEP_45M')),
    plan_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, plan_date)
);

-- 3h. Weekly learner error diagnosis profile (n >= 10 threshold advisory)
CREATE TABLE IF NOT EXISTS public.learner_error_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.user_profiles(user_id) ON DELETE CASCADE,
    week_start DATE NOT NULL,
    sample_size INT NOT NULL DEFAULT 0,
    profile_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    advisory_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (advisory_status IN ('pending', 'accepted', 'dismissed', 'reverted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, week_start)
);

-- ---------------------------------------------------------------------------
-- 4. Guard & Timestamp Triggers (preserving user_edited_at separation)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_study_articles_insert()
RETURNS TRIGGER AS $$
BEGIN
    IF current_user IN ('anon', 'authenticated') THEN
        IF NEW.ingest_origin NOT IN ('manual_url', 'bookmarklet', 'manual_pdf') THEN
            RAISE EXCEPTION 'Role % may only insert manual articles (got %)',
                current_user, NEW.ingest_origin
                USING ERRCODE = '42501';
        END IF;
        NEW.user_edited_at := COALESCE(LEAST(NEW.user_edited_at, NOW()), NOW());
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_study_articles_guard_insert ON public.study_articles;
CREATE TRIGGER trg_study_articles_guard_insert
    BEFORE INSERT ON public.study_articles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_study_articles_insert();

CREATE OR REPLACE FUNCTION public.guard_study_articles_update()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at := NOW();
    IF current_user IN ('anon', 'authenticated') AND NEW.user_edited_at IS NOT NULL THEN
        NEW.user_edited_at := LEAST(NEW.user_edited_at, NOW());
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_study_articles_guard_update ON public.study_articles;
CREATE TRIGGER trg_study_articles_guard_update
    BEFORE UPDATE ON public.study_articles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_study_articles_update();

CREATE OR REPLACE FUNCTION public.guard_commute_flags_update()
RETURNS TRIGGER AS $$
BEGIN
    IF current_user IN ('anon', 'authenticated') THEN
        IF NOT (
            (OLD.inbox_status IN ('pending', 'prewarmed', 'failed') AND NEW.inbox_status = 'resolved')
            OR (OLD.inbox_status = 'failed' AND NEW.inbox_status = 'pending')
            OR (OLD.inbox_status = NEW.inbox_status)
        ) THEN
            RAISE EXCEPTION 'Role % cannot transition commute_flags.inbox_status from % to %',
                current_user, OLD.inbox_status, NEW.inbox_status
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_commute_flags_guard_update ON public.commute_flags;
CREATE TRIGGER trg_commute_flags_guard_update
    BEFORE UPDATE ON public.commute_flags
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_commute_flags_update();

-- ---------------------------------------------------------------------------
-- 5. Atomic Server RPCs (Leases, Flag Claiming, LWW User Patches, Metabolism)
-- ---------------------------------------------------------------------------

-- 5a. acquire_job_lease (serialized by advisory xact lock + partial unique index)
CREATE OR REPLACE FUNCTION public.acquire_job_lease(
    p_user_id UUID,
    p_job_key TEXT,
    p_job_type TEXT,
    p_owner_run_id TEXT,
    p_lease_seconds INT DEFAULT 180,
    p_checkpoint JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE(
    acquired BOOLEAN,
    job_id UUID,
    owner_run_id TEXT,
    lease_expires_at TIMESTAMPTZ,
    checkpoint_json JSONB
) AS $$
DECLARE
    v_existing public.worker_job_runs%ROWTYPE;
    v_inserted public.worker_job_runs%ROWTYPE;
    v_lease_sec INT := GREATEST(30, COALESCE(p_lease_seconds, 180));
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext(p_job_key));

    -- Reap expired active leases for this job_key first
    UPDATE public.worker_job_runs AS jr
    SET status = 'aborted',
        finished_at = NOW(),
        error_text = LEFT(COALESCE(jr.error_text, 'Lease expired before renewal'), 240)
    WHERE jr.job_key = p_job_key
      AND jr.status IN ('queued', 'running')
      AND jr.lease_expires_at <= NOW();

    -- Check for a currently valid lease
    SELECT * INTO v_existing
    FROM public.worker_job_runs AS jr
    WHERE jr.job_key = p_job_key
      AND jr.status IN ('queued', 'running')
      AND jr.lease_expires_at > NOW()
    LIMIT 1;

    IF FOUND THEN
        RETURN QUERY SELECT
            FALSE,
            v_existing.job_id,
            v_existing.owner_run_id,
            v_existing.lease_expires_at,
            v_existing.checkpoint_json;
        RETURN;
    END IF;

    INSERT INTO public.worker_job_runs (
        user_id, job_key, job_type, owner_run_id, status, lease_expires_at, checkpoint_json
    )
    VALUES (
        p_user_id,
        p_job_key,
        p_job_type,
        p_owner_run_id,
        'running',
        NOW() + make_interval(secs => v_lease_sec),
        COALESCE(p_checkpoint, '{}'::jsonb)
    )
    RETURNING * INTO v_inserted;

    RETURN QUERY SELECT
        TRUE,
        v_inserted.job_id,
        v_inserted.owner_run_id,
        v_inserted.lease_expires_at,
        v_inserted.checkpoint_json;
END;
$$ LANGUAGE plpgsql;

-- 5b. renew_job_lease
CREATE OR REPLACE FUNCTION public.renew_job_lease(
    p_job_id UUID,
    p_owner_run_id TEXT,
    p_lease_seconds INT DEFAULT 180,
    p_checkpoint JSONB DEFAULT NULL
)
RETURNS BOOLEAN AS $$
DECLARE
    v_lease_sec INT := GREATEST(30, COALESCE(p_lease_seconds, 180));
BEGIN
    UPDATE public.worker_job_runs AS jr
    SET lease_expires_at = NOW() + make_interval(secs => v_lease_sec),
        checkpoint_json = CASE
            WHEN p_checkpoint IS NULL THEN jr.checkpoint_json
            ELSE p_checkpoint
        END
    WHERE jr.job_id = p_job_id
      AND jr.owner_run_id = p_owner_run_id
      AND jr.status = 'running'
      AND jr.lease_expires_at > NOW();
    RETURN FOUND;
END;
$$ LANGUAGE plpgsql;

-- 5c. finish_job_run
CREATE OR REPLACE FUNCTION public.finish_job_run(
    p_job_id UUID,
    p_owner_run_id TEXT,
    p_status TEXT,
    p_checkpoint JSONB DEFAULT NULL,
    p_result JSONB DEFAULT NULL,
    p_error_text TEXT DEFAULT NULL
)
RETURNS BOOLEAN AS $$
BEGIN
    IF p_status NOT IN ('succeeded', 'failed', 'aborted') THEN
        RAISE EXCEPTION 'Invalid terminal job status: %', p_status USING ERRCODE = '22023';
    END IF;

    UPDATE public.worker_job_runs AS jr
    SET status = p_status,
        checkpoint_json = COALESCE(p_checkpoint, jr.checkpoint_json),
        result_json = COALESCE(p_result, jr.result_json),
        error_text = CASE
            WHEN p_error_text IS NULL THEN jr.error_text
            ELSE LEFT(p_error_text, 240)
        END,
        finished_at = NOW()
    WHERE jr.job_id = p_job_id
      AND jr.owner_run_id = p_owner_run_id;
    RETURN FOUND;
END;
$$ LANGUAGE plpgsql;

-- 5d. claim_pending_commute_flags (atomic SKIP LOCKED + dead-letter cap)
CREATE OR REPLACE FUNCTION public.claim_pending_commute_flags(
    p_user_id UUID,
    p_owner_run_id TEXT,
    p_limit INT DEFAULT 10,
    p_claim_seconds INT DEFAULT 180,
    p_max_attempts INT DEFAULT 3
)
RETURNS SETOF public.commute_flags AS $$
DECLARE
    v_claim_sec INT := GREATEST(30, COALESCE(p_claim_seconds, 180));
    v_max_att INT := GREATEST(1, COALESCE(p_max_attempts, 3));
    v_lim INT := GREATEST(1, LEAST(100, COALESCE(p_limit, 10)));
BEGIN
    -- Recover or dead-letter stale processing claims
    UPDATE public.commute_flags AS cf
    SET inbox_status = CASE
            WHEN cf.attempt_count >= v_max_att THEN 'failed'
            ELSE 'pending'
        END,
        claimed_by = NULL,
        claim_expires_at = NULL,
        last_error = CASE
            WHEN cf.attempt_count >= v_max_att
                THEN COALESCE(cf.last_error, 'Exceeded max prewarm attempts')
            ELSE cf.last_error
        END
    WHERE cf.user_id = p_user_id
      AND cf.inbox_status = 'processing'
      AND cf.claim_expires_at IS NOT NULL
      AND cf.claim_expires_at <= NOW();

    RETURN QUERY
    WITH picked AS (
        SELECT cf.id
        FROM public.commute_flags AS cf
        WHERE cf.user_id = p_user_id
          AND cf.inbox_status = 'pending'
          AND cf.attempt_count < v_max_att
        ORDER BY cf.created_at ASC
        LIMIT v_lim
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.commute_flags AS cf
    SET inbox_status = 'processing',
        claimed_by = p_owner_run_id,
        claim_expires_at = NOW() + make_interval(secs => v_claim_sec),
        attempt_count = cf.attempt_count + 1
    FROM picked
    WHERE cf.id = picked.id
    RETURNING cf.*;
END;
$$ LANGUAGE plpgsql;

-- 5e. patch_article_user_fields (server-side clock-clamped LWW; never clobbered by Worker updated_at)
CREATE OR REPLACE FUNCTION public.patch_article_user_fields(
    p_article_id UUID,
    p_user_id UUID,
    p_is_pinned BOOLEAN DEFAULT NULL,
    p_read_status TEXT DEFAULT NULL,
    p_deleted_at TIMESTAMPTZ DEFAULT NULL,
    p_client_edited_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE(
    applied BOOLEAN,
    article_id UUID,
    is_pinned BOOLEAN,
    read_status TEXT,
    deleted_at TIMESTAMPTZ,
    user_edited_at TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_eff_ts TIMESTAMPTZ := LEAST(COALESCE(p_client_edited_at, NOW()), NOW());
    v_row public.study_articles%ROWTYPE;
BEGIN
    IF p_read_status IS NOT NULL
       AND p_read_status NOT IN ('unread', 'in_progress', 'completed', 'fluency_loop') THEN
        RAISE EXCEPTION 'Invalid read_status: %', p_read_status USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_row
    FROM public.study_articles AS sa
    WHERE sa.id = p_article_id
      AND sa.user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_row.user_edited_at IS NOT NULL AND v_eff_ts < v_row.user_edited_at THEN
        RETURN QUERY SELECT
            FALSE,
            v_row.id,
            v_row.is_pinned,
            v_row.read_status,
            v_row.deleted_at,
            v_row.user_edited_at;
        RETURN;
    END IF;

    UPDATE public.study_articles AS sa
    SET is_pinned = COALESCE(p_is_pinned, sa.is_pinned),
        read_status = COALESCE(p_read_status, sa.read_status),
        deleted_at = COALESCE(p_deleted_at, sa.deleted_at),
        expires_at = CASE
            WHEN COALESCE(p_is_pinned, sa.is_pinned) = TRUE THEN NULL
            ELSE sa.expires_at
        END,
        user_edited_at = v_eff_ts,
        updated_at = NOW()
    WHERE sa.id = p_article_id
      AND sa.user_id = p_user_id
    RETURNING * INTO v_row;

    RETURN QUERY SELECT
        TRUE,
        v_row.id,
        v_row.is_pinned,
        v_row.read_status,
        v_row.deleted_at,
        v_row.user_edited_at;
END;
$$ LANGUAGE plpgsql;

-- 5f. patch_dossier_user_fields (server-side clock-clamped LWW for dossiers)
CREATE OR REPLACE FUNCTION public.patch_dossier_user_fields(
    p_dossier_id UUID,
    p_user_id UUID,
    p_title TEXT DEFAULT NULL,
    p_evolving_synthesis TEXT DEFAULT NULL,
    p_deleted_at TIMESTAMPTZ DEFAULT NULL,
    p_client_edited_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE(
    applied BOOLEAN,
    dossier_id UUID,
    title TEXT,
    deleted_at TIMESTAMPTZ,
    user_edited_at TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_eff_ts TIMESTAMPTZ := LEAST(COALESCE(p_client_edited_at, NOW()), NOW());
    v_row public.dossiers%ROWTYPE;
BEGIN
    SELECT * INTO v_row
    FROM public.dossiers AS d
    WHERE d.id = p_dossier_id
      AND d.user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_row.user_edited_at IS NOT NULL AND v_eff_ts < v_row.user_edited_at THEN
        RETURN QUERY SELECT
            FALSE,
            v_row.id,
            v_row.title,
            v_row.deleted_at,
            v_row.user_edited_at;
        RETURN;
    END IF;

    UPDATE public.dossiers AS d
    SET title = COALESCE(p_title, d.title),
        evolving_synthesis = COALESCE(p_evolving_synthesis, d.evolving_synthesis),
        deleted_at = COALESCE(p_deleted_at, d.deleted_at),
        user_edited_at = v_eff_ts,
        updated_at = NOW()
    WHERE d.id = p_dossier_id
      AND d.user_id = p_user_id
    RETURNING * INTO v_row;

    RETURN QUERY SELECT
        TRUE,
        v_row.id,
        v_row.title,
        v_row.deleted_at,
        v_row.user_edited_at;
END;
$$ LANGUAGE plpgsql;

-- 5g. metabolize_expired_articles (ignore soft-deleted rows, never touch user_edited_at)
CREATE OR REPLACE FUNCTION public.metabolize_expired_articles(target_user UUID)
RETURNS TABLE(archived_id UUID, audio_key_to_purge TEXT) AS $$
BEGIN
    RETURN QUERY
    WITH expired AS (
        SELECT sa.id, sa.r2_audio_key
        FROM public.study_articles AS sa
        WHERE sa.user_id = target_user
          AND sa.deleted_at IS NULL
          AND sa.is_pinned = FALSE
          AND sa.funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
          AND sa.read_status = 'unread'
          AND sa.expires_at IS NOT NULL
          AND sa.expires_at < NOW()
        FOR UPDATE
    )
    UPDATE public.study_articles AS sa
    SET funnel_stage = 'COLD_ARCHIVE',
        r2_audio_key = NULL,
        updated_at = NOW()
    FROM expired
    WHERE sa.id = expired.id
    RETURNING sa.id, expired.r2_audio_key;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- 6. Strict Least-Privilege Table, Column & Function Grants
-- ---------------------------------------------------------------------------

-- 6a. Revoke hard DELETE across ALL public tables from anon/authenticated
REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- 6b. Replace broad table-level UPDATE with minimal column-level UPDATE
REVOKE UPDATE ON TABLE
    public.study_articles,
    public.lexical_ledger,
    public.commute_flags,
    public.dossiers,
    public.thesis_cards
FROM PUBLIC, anon, authenticated;

GRANT UPDATE (is_pinned, read_status, deleted_at, user_edited_at)
    ON TABLE public.study_articles TO anon, authenticated;

GRANT UPDATE (zh_core_gloss, spoken_counterpart, false_friend_note, surface_forms)
    ON TABLE public.lexical_ledger TO anon, authenticated;

GRANT UPDATE (inbox_status)
    ON TABLE public.commute_flags TO anon, authenticated;

-- 6c. Strictly isolate service-only tables from anon/authenticated
REVOKE ALL ON TABLE
    public.schema_migrations,
    public.worker_ai_routing_config,
    public.processed_events
FROM PUBLIC, anon, authenticated;

-- 6d. Read-only coordination & analytics tables for anon/authenticated
REVOKE ALL ON TABLE
    public.worker_nodes,
    public.worker_job_runs,
    public.daily_metrics_snapshots,
    public.daily_study_plans,
    public.learner_error_profiles
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
    public.worker_nodes,
    public.worker_job_runs,
    public.daily_metrics_snapshots,
    public.daily_study_plans,
    public.learner_error_profiles
TO anon, authenticated;

-- 6e. Append-only fsrs_event_inbox for anon/authenticated (no UPDATE / DELETE)
REVOKE ALL ON TABLE public.fsrs_event_inbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.fsrs_event_inbox TO anon, authenticated;

-- 6f. Full privileges for backend Worker service_role
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- 6g. Explicitly revoke PUBLIC execute on all backend RPCs
REVOKE ALL ON FUNCTION public.metabolize_expired_articles(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.metabolize_expired_articles(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.acquire_job_lease(UUID, TEXT, TEXT, TEXT, INT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_job_lease(UUID, TEXT, TEXT, TEXT, INT, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.renew_job_lease(UUID, TEXT, INT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_job_lease(UUID, TEXT, INT, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.finish_job_run(UUID, TEXT, TEXT, JSONB, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_job_run(UUID, TEXT, TEXT, JSONB, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.claim_pending_commute_flags(UUID, TEXT, INT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pending_commute_flags(UUID, TEXT, INT, INT, INT) TO service_role;

-- Client-facing LWW RPCs (clock-clamped & column-bounded inside SECURITY DEFINER)
REVOKE ALL ON FUNCTION public.patch_article_user_fields(UUID, UUID, BOOLEAN, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.patch_article_user_fields(UUID, UUID, BOOLEAN, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)
    TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.patch_dossier_user_fields(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.patch_dossier_user_fields(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)
    TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Supabase Storage RLS (polyglot-sync private bucket; NO SELECT listing on polyglot-podcast)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('storage.objects') IS NOT NULL THEN
        -- Active 72h hot cache: anon/authenticated SELECT only under users/{uid}/active/*
        EXECUTE 'DROP POLICY IF EXISTS polyglot_sync_active_read ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY polyglot_sync_active_read ON storage.objects
            FOR SELECT TO anon, authenticated
            USING (
                bucket_id = 'polyglot-sync'
                AND name ~ '^users/[0-9a-f-]{36}/active/[^/]+/.+$'
            )
        $pol$;

        -- Mobile uploads staging: anon/authenticated INSERT only (MIME whitelist & <= 2MB)
        EXECUTE 'DROP POLICY IF EXISTS polyglot_sync_mobile_upload_insert ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY polyglot_sync_mobile_upload_insert ON storage.objects
            FOR INSERT TO anon, authenticated
            WITH CHECK (
                bucket_id = 'polyglot-sync'
                AND (
                    name ~ '^users/[0-9a-f-]{36}/mobile_uploads/memos/[0-9a-f-]{36}\.(opus|webm|m4a)$'
                    OR name ~ '^users/[0-9a-f-]{36}/mobile_uploads/bundles/[0-9a-f-]{36}\.json$'
                )
                AND COALESCE(metadata->>'mimetype', '') IN ('audio/ogg', 'audio/webm', 'audio/mp4', 'application/json')
                AND COALESCE((metadata->>'size')::bigint, 0) <= 2097152
            )
        $pol$;

        -- Explicitly ensure NO public SELECT listing policy exists on polyglot-podcast
        -- (Public bucket object URLs are fetched directly by exact 256-bit token path without enumeration)
        EXECUTE 'DROP POLICY IF EXISTS polyglot_podcast_public_list ON storage.objects';
    END IF;
END $$;

COMMIT;
