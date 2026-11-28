-- =============================================================================
-- supabase/migrations/0005_v3_1_context_learning.rollback.sql
-- Safe non-destructive rollback for 0005_v3_1_context_learning.sql.
-- Revokes v3.1 column-level UPDATE grants and drops v3.1 indexes/constraints
-- while preserving additive columns so no user data is lost.
-- =============================================================================

BEGIN;

-- 1. Revoke v3.1 contextual column UPDATE privileges from anon/authenticated
--    (preserves 0003 column-level UPDATE baseline on zh_core_gloss, spoken_counterpart,
--    false_friend_note, surface_forms)
REVOKE UPDATE (
    context_sentence,
    context_translation_zh,
    context_meaning_zh,
    base_meaning_zh,
    nuance_bridge_zh,
    source_article_id,
    audio_r2_key,
    audio_clip_start_sec,
    audio_clip_end_sec
) ON TABLE public.lexical_ledger FROM PUBLIC, anon, authenticated;

-- 2. Drop v3.1 indexes and check constraints (additive columns preserved)
DROP INDEX IF EXISTS public.idx_lexical_ledger_source_article;
DROP INDEX IF EXISTS public.idx_study_articles_deep_analysis_queue;

ALTER TABLE public.lexical_ledger
    DROP CONSTRAINT IF EXISTS lexical_ledger_audio_clip_bounds_check;

ALTER TABLE public.study_articles
    DROP CONSTRAINT IF EXISTS study_articles_deep_analysis_status_check;

-- 3. Mark 0005 unapplied in schema_migrations
DELETE FROM public.schema_migrations WHERE version = '0005_v3_1_context_learning';

COMMIT;
