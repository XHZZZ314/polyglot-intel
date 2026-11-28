-- supabase/migrations/0003_v3_production_coord.rollback.sql
-- Safe non-destructive rollback for 0003_v3_production_coord.sql.
-- Drops v3 triggers, RPC functions, and storage policies; restores 0002 grants
-- while preserving additive columns and tables so no user data is lost.

BEGIN;

-- 1. Drop storage RLS policies if running on Supabase
DO $$
BEGIN
    IF to_regclass('storage.objects') IS NOT NULL THEN
        EXECUTE 'DROP POLICY IF EXISTS polyglot_sync_active_read ON storage.objects';
        EXECUTE 'DROP POLICY IF EXISTS polyglot_sync_mobile_upload_insert ON storage.objects';
    END IF;
END $$;

-- 2. Drop v3 guard triggers & functions
DROP TRIGGER IF EXISTS trg_study_articles_guard_insert ON public.study_articles;
DROP TRIGGER IF EXISTS trg_study_articles_guard_update ON public.study_articles;
DROP TRIGGER IF EXISTS trg_commute_flags_guard_update ON public.commute_flags;

DROP FUNCTION IF EXISTS public.guard_study_articles_insert();
DROP FUNCTION IF EXISTS public.guard_study_articles_update();
DROP FUNCTION IF EXISTS public.guard_commute_flags_update();

-- 3. Drop v3 RPC functions
DROP FUNCTION IF EXISTS public.acquire_job_lease(UUID, TEXT, TEXT, TEXT, INT, JSONB);
DROP FUNCTION IF EXISTS public.renew_job_lease(UUID, TEXT, INT, JSONB);
DROP FUNCTION IF EXISTS public.finish_job_run(UUID, TEXT, TEXT, JSONB, JSONB, TEXT);
DROP FUNCTION IF EXISTS public.claim_pending_commute_flags(UUID, TEXT, INT, INT, INT);
DROP FUNCTION IF EXISTS public.patch_article_user_fields(UUID, UUID, BOOLEAN, TEXT, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.patch_dossier_user_fields(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ);

-- 4. Restore 0001 metabolize_expired_articles definition
CREATE OR REPLACE FUNCTION public.metabolize_expired_articles(target_user UUID)
RETURNS TABLE(archived_id UUID, audio_key_to_purge TEXT) AS $$
BEGIN
    RETURN QUERY
    WITH expired AS (
        SELECT sa.id, sa.r2_audio_key
        FROM public.study_articles AS sa
        WHERE sa.user_id = target_user
          AND sa.is_pinned = FALSE
          AND sa.funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
          AND sa.read_status = 'unread'
          AND sa.expires_at IS NOT NULL
          AND sa.expires_at < NOW()
        FOR UPDATE
    )
    UPDATE public.study_articles AS sa
    SET funnel_stage = 'COLD_ARCHIVE',
        r2_audio_key = NULL
    FROM expired
    WHERE sa.id = expired.id
    RETURNING sa.id, expired.r2_audio_key;
END;
$$ LANGUAGE plpgsql;

-- 5. Restore 0002 baseline table grants on original 8 tables
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.user_profiles,
    public.source_subscriptions,
    public.study_articles,
    public.lexical_ledger,
    public.concept_ledger,
    public.commute_flags,
    public.dossiers,
    public.thesis_cards
TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.metabolize_expired_articles(UUID) TO service_role;

-- 6. Mark 0003 unapplied in schema_migrations
DELETE FROM public.schema_migrations WHERE version = '0003_v3_production_coord';

COMMIT;
