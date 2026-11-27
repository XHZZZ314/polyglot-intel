-- supabase/migrations/0001_initial_schema.sql
-- Global Trilingual Anti-Noise Intelligence Engine x Adaptive Deep-Learning Workbench
-- BYOK Multi-Tenant Seam: Every table enforces user_id UUID NOT NULL.
-- Personal-phase constant: 00000000-0000-0000-0000-000000000001

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. 用户认知画像与全局配置表（外置化个人起点，严禁写死在 Prompt 中）
CREATE TABLE user_profiles (
    user_id UUID PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001',
    display_name TEXT NOT NULL DEFAULT 'Owner',
    lang_profile JSONB NOT NULL DEFAULT '{
        "en": {"stage": "L2_FULL", "target_budget_per_1k": 10},
        "ja": {"stage": "L0_ICEBREAK", "unlocked_kana": [], "vocab_mastered": 0},
        "de": {"stage": "L0_ICEBREAK", "unlocked_phonemes": [], "vocab_mastered": 0}
    }'::jsonb,
    commute_prefs JSONB NOT NULL DEFAULT '{
        "one_way_minutes": 35,
        "daily_l2_quota": 3,
        "daily_pulse_quota": 8,
        "magazine_rolling_days": 3,
        "auto_archive_hours": 72
    }'::jsonb,
    byok_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Idempotent personal-phase default user seed so child FK inserts succeed on fresh migrations
INSERT INTO user_profiles (user_id)
VALUES ('00000000-0000-0000-0000-000000000001')
ON CONFLICT (user_id) DO NOTHING;

-- 2. 一手信源订阅表（英/日/德 × 金融/政经/AI）
CREATE TABLE source_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    source_type TEXT NOT NULL CHECK (source_type IN ('rss_full', 'rss_headline_only', 'arxiv_api', 'podcast_rss')),
    feed_url TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. 情报与学习包主表（支撑 L0→L1→L2 漏斗与 72h 零负债新陈代谢）
CREATE TABLE study_articles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    source_id UUID REFERENCES source_subscriptions(id) ON DELETE SET NULL,
    same_event_cluster_id UUID,
    funnel_stage TEXT NOT NULL CHECK (funnel_stage IN ('L0_RAW', 'L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST', 'COLD_ARCHIVE')),
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('auto_feed', 'bookmarklet', 'manual_url', 'manual_pdf')),
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de', 'tri_relay')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    title TEXT NOT NULL,
    original_url TEXT,
    pulse_summary_zh JSONB,
    r2_bundle_key TEXT,
    r2_audio_key TEXT,
    audio_duration_sec REAL,
    is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
    read_status TEXT NOT NULL DEFAULT 'unread' CHECK (read_status IN ('unread', 'in_progress', 'completed', 'fluency_loop')),
    published_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_articles_active_magazine ON study_articles (user_id, funnel_stage, expires_at);
CREATE INDEX idx_articles_cluster ON study_articles (user_id, same_event_cluster_id);

-- 4. 语言认知账本表（FSRS-6 记忆参数 + 四级脚手架渐隐档位）
CREATE TABLE lexical_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    lemma TEXT NOT NULL,
    surface_forms TEXT[] NOT NULL DEFAULT '{}',
    pos_or_kind TEXT NOT NULL DEFAULT 'vocab' CHECK (pos_or_kind IN ('vocab', 'collocation', 'syntax_pattern')),
    zh_core_gloss TEXT NOT NULL,
    spoken_counterpart TEXT,
    false_friend_note TEXT,
    scaffold_tier SMALLINT NOT NULL DEFAULT 0 CHECK (scaffold_tier BETWEEN 0 AND 3),
    fsrs_state SMALLINT NOT NULL DEFAULT 0,
    fsrs_stability REAL NOT NULL DEFAULT 0.0,
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
    reps INT NOT NULL DEFAULT 0,
    lapses INT NOT NULL DEFAULT 0,
    last_review_at TIMESTAMPTZ,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fsrs_card_raw JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (user_id, lang, lemma)
);

CREATE INDEX idx_lexical_due ON lexical_ledger (user_id, lang, next_review_at) WHERE scaffold_tier < 3;

-- 5. 专业领域概念三阶账本表（L1扫盲 → L2传导机制 → L3跨学派批判，三语跨界互通）
CREATE TABLE concept_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    canonical_key TEXT NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    depth_level SMALLINT NOT NULL DEFAULT 1 CHECK (depth_level BETWEEN 1 AND 3),
    trilingual_terms JSONB NOT NULL DEFAULT '{"en": "", "ja": "", "de": ""}'::jsonb,
    mastery_notes TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, canonical_key)
);

-- 6. 地铁通勤捕获锚点表（连接手机 1 秒盲操与电脑 Deep-Dive Inbox）
CREATE TABLE commute_flags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    article_id UUID NOT NULL REFERENCES study_articles(id) ON DELETE CASCADE,
    paragraph_id TEXT NOT NULL,
    sentence_id TEXT,
    selected_text TEXT,
    audio_sec REAL,
    track_hint TEXT NOT NULL DEFAULT 'both' CHECK (track_hint IN ('track_a_lang', 'track_b_domain', 'both')),
    voice_memo_r2_key TEXT,
    voice_memo_transcript TEXT,
    prewarmed_blue_card JSONB,
    prewarmed_gold_card JSONB,
    inbox_status TEXT NOT NULL DEFAULT 'pending' CHECK (inbox_status IN ('pending', 'prewarmed', 'resolved')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Dossier 母题活卷宗表
CREATE TABLE dossiers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    evolving_synthesis TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, slug)
);

-- 8. 领域原子论点卡表（从金卡提纯入库，双向绑定原文坐标 + 长周期 FSRS 防遗忘）
CREATE TABLE thesis_cards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    dossier_id UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    source_article_id UUID REFERENCES study_articles(id) ON DELETE SET NULL,
    paragraph_anchor TEXT,
    core_claim TEXT NOT NULL,
    causal_dominoes TEXT[] NOT NULL DEFAULT '{}',
    counter_steelman TEXT,
    key_foreign_expressions TEXT[] DEFAULT '{}',
    fsrs_stability REAL NOT NULL DEFAULT 3.0,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '3 days'),
    fsrs_card_raw JSONB NOT NULL DEFAULT '{}'::jsonb,
    exported_md_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 72 小时零负债新陈代谢函数（每晚 Worker 批处理自动调用）
-- Uses CTE to capture pre-UPDATE r2_audio_key before clearing it to NULL.
CREATE OR REPLACE FUNCTION metabolize_expired_articles(target_user UUID)
RETURNS TABLE(archived_id UUID, audio_key_to_purge TEXT) AS $$
BEGIN
    RETURN QUERY
    WITH expired AS (
        SELECT sa.id, sa.r2_audio_key
        FROM study_articles AS sa
        WHERE sa.user_id = target_user
          AND sa.is_pinned = FALSE
          AND sa.funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
          AND sa.read_status = 'unread'
          AND sa.expires_at IS NOT NULL
          AND sa.expires_at < NOW()
        FOR UPDATE
    )
    UPDATE study_articles AS sa
    SET funnel_stage = 'COLD_ARCHIVE',
        r2_audio_key = NULL
    FROM expired
    WHERE sa.id = expired.id
    RETURNING sa.id, expired.r2_audio_key;
END;
$$ LANGUAGE plpgsql;

/* =====================================================================
   Phase 4 公开多用户 BYOK 一键启用模板（个人阶段无需开启 Auth，保持注释即可）
   ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
   ALTER TABLE source_subscriptions ENABLE ROW LEVEL SECURITY;
   ALTER TABLE study_articles ENABLE ROW LEVEL SECURITY;
   ALTER TABLE lexical_ledger ENABLE ROW LEVEL SECURITY;
   ALTER TABLE concept_ledger ENABLE ROW LEVEL SECURITY;
   ALTER TABLE commute_flags ENABLE ROW LEVEL SECURITY;
   ALTER TABLE dossiers ENABLE ROW LEVEL SECURITY;
   ALTER TABLE thesis_cards ENABLE ROW LEVEL SECURITY;

   CREATE POLICY user_isolation ON user_profiles USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON source_subscriptions USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON study_articles USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON lexical_ledger USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON concept_ledger USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON commute_flags USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON dossiers USING (user_id = auth.uid());
   CREATE POLICY user_isolation ON thesis_cards USING (user_id = auth.uid());
   ===================================================================== */
