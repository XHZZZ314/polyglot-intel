-- =============================================================================
-- supabase/migrations/0005_v3_1_context_learning.sql
-- Polyglot Intel (Yudu) v3.1 — Contextual FSRS Ledger & Deep Analysis Queue
-- Prerequisite: 0001_initial_schema.sql, 0002_personal_phase_grants.sql,
--               0003_v3_production_coord.sql, 0004_v3_0_1_mobile_sync_m4a.sql
-- Idempotent additive migration: safe to re-apply after 0005 rollback.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Migration Audit Ledger
-- ---------------------------------------------------------------------------
INSERT INTO public.schema_migrations (version, description)
VALUES (
    '0005_v3_1_context_learning',
    'v3.1 contextual FSRS ledger fields and study_articles deep_analysis_status lifecycle'
)
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Additive Contextual Columns on public.lexical_ledger
-- ---------------------------------------------------------------------------
ALTER TABLE public.lexical_ledger
    ADD COLUMN IF NOT EXISTS context_sentence TEXT,
    ADD COLUMN IF NOT EXISTS context_translation_zh TEXT,
    ADD COLUMN IF NOT EXISTS context_meaning_zh TEXT,
    ADD COLUMN IF NOT EXISTS base_meaning_zh TEXT,
    ADD COLUMN IF NOT EXISTS nuance_bridge_zh TEXT,
    ADD COLUMN IF NOT EXISTS source_article_id UUID REFERENCES public.study_articles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS audio_r2_key TEXT,
    ADD COLUMN IF NOT EXISTS audio_clip_start_sec REAL,
    ADD COLUMN IF NOT EXISTS audio_clip_end_sec REAL;

ALTER TABLE public.lexical_ledger
    DROP CONSTRAINT IF EXISTS lexical_ledger_audio_clip_bounds_check;
ALTER TABLE public.lexical_ledger
    ADD CONSTRAINT lexical_ledger_audio_clip_bounds_check
    CHECK (
        (audio_clip_start_sec IS NULL OR audio_clip_start_sec >= 0)
        AND (audio_clip_end_sec IS NULL OR audio_clip_end_sec >= 0)
        AND (
            audio_clip_start_sec IS NULL
            OR audio_clip_end_sec IS NULL
            OR audio_clip_end_sec >= audio_clip_start_sec
        )
    );

CREATE INDEX IF NOT EXISTS idx_lexical_ledger_source_article
    ON public.lexical_ledger (user_id, source_article_id)
    WHERE source_article_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Additive Deep Analysis Lifecycle Status on public.study_articles
--    Supports mobile capture queue -> PC deep compute lifecycle:
--    queued | processing | ready | failed
-- ---------------------------------------------------------------------------
ALTER TABLE public.study_articles
    ADD COLUMN IF NOT EXISTS deep_analysis_status TEXT NOT NULL DEFAULT 'ready';

ALTER TABLE public.study_articles
    DROP CONSTRAINT IF EXISTS study_articles_deep_analysis_status_check;
ALTER TABLE public.study_articles
    ADD CONSTRAINT study_articles_deep_analysis_status_check
    CHECK (deep_analysis_status IN ('queued', 'processing', 'ready', 'failed'));

CREATE INDEX IF NOT EXISTS idx_study_articles_deep_analysis_queue
    ON public.study_articles (user_id, deep_analysis_status, created_at ASC)
    WHERE deleted_at IS NULL AND deep_analysis_status IN ('queued', 'processing');

-- ---------------------------------------------------------------------------
-- 4. Least-Privilege Grants (consistent with 0002 / 0003 / 0004)
--    - service_role retains full privileges on both tables.
--    - anon / authenticated may UPDATE descriptive context columns on
--      lexical_ledger (never FSRS scheduling or scaffold_tier columns).
--    - deep_analysis_status on study_articles remains service_role-only for
--      UPDATE (mobile clients may set 'queued' on manual INSERT only).
-- ---------------------------------------------------------------------------
GRANT ALL PRIVILEGES ON TABLE
    public.study_articles,
    public.lexical_ledger
TO service_role;

GRANT SELECT, INSERT ON TABLE
    public.study_articles,
    public.lexical_ledger
TO anon, authenticated;

GRANT UPDATE (
    zh_core_gloss,
    spoken_counterpart,
    false_friend_note,
    surface_forms,
    context_sentence,
    context_translation_zh,
    context_meaning_zh,
    base_meaning_zh,
    nuance_bridge_zh,
    source_article_id,
    audio_r2_key,
    audio_clip_start_sec,
    audio_clip_end_sec
) ON TABLE public.lexical_ledger TO anon, authenticated;

COMMIT;
