# SPEC.md — 全球三语反噪音情报引擎 × 自适应深度学习工作台 工程规范书

> **版本**：`v1.0.0`（冻结基线版）  
> **上游决策依据**：[BRAINSTORM_REPORT.md 第 7 章（D1~D12 锁定决议）](file:///d:/多学习/BRAINSTORM_REPORT.md#L266-L295)  
> **目标受众**：零编程基础项目主理人（用于验收把关） & AI 编码智能体（用于逐阶段零幻觉施工）  
> **核心铁律**：
> 1. 拒绝幼稚打卡、火苗、宠物与套壳机翻；聚焦**金融经济、社会政治、AI 发展**三大严肃领域的认知与语言双重复利。
> 2. 严守**「电脑重算力预加工 → 云端丰巢柜异步中转 → 手机 APK 弱网/断网半听半看与盲操插旗 → 电脑三栏蓝金双轨深挖沉淀」**物理闭环。
> 3. 第一天预埋多用户 BYOK 隔离接缝（`user_id` + `LLMProvider` + `StudyBundle` 契约 + 外置画像），但严禁在个人阶段提前编写登录注册、计费与公共内容广场。

---

## 1. 本机实测环境基线与全局技术选型

### 1.1 主力电脑实测硬件与运行时（已核验）
- **操作系统**：Windows（工作区根目录：`d:\多学习`）
- **CPU / 显卡**：`AMD Ryzen AI 9 H 365 w/ Radeon 880M`（10 核 Zen 5 高性能 CPU，**无 NVIDIA CUDA 独立显卡** → 全工程严禁引入强依赖 CUDA 的本地推理包）
- **已装工具链**：
  - `Python 3.13.15`（`pip 26.2.1`）
  - `Node.js v22.23.2`
  - `Git 2.47.1`
  - `FFmpeg 9.0.2-full_build`（原生支持 `libopus` 窄带高音质音频编码）
- **已就绪算力凭证**：
  - 本地 Antigravity 环境（可通过 `google-antigravity` Python SDK 编程调度 Agent 算力）
  - 系统钥匙串已配置 `gemini-api` 密钥（可直接调用 `gemini-3.8-flash-tts`、`gemini-3.5-transcribe` 及 `gemini-4-hydrogen` / `gemini-4-neon`）

### 1.2 全局技术栈锁定表

| 层级 | 选定技术方案 | 选型理由（通俗解释） |
| :--- | :--- | :--- |
| **前端与跨端 UI** | `React 19` + `Vite 6` + `TypeScript` + `Tailwind CSS v4` + `Zustand` | 一套代码自适应**手机窄屏单栏通勤端**与**电脑宽屏三栏研学台**，AI 编码成熟度最高、零双端重复开发。 |
| **Android APK 外壳** | `Capacitor 7` + 原生 Kotlin `androidx.media3` (`ExoPlayer` + `MediaSessionService`) + `@capacitor/filesystem` | 直接打包正式签名 APK：调用安卓 14/15 官方媒体前台服务锁死**锁屏 45 分钟不断音**，支持耳机按键双击盲操插旗与原生沙盒离线存储。 |
| **APK 编译流水线** | `GitHub Actions`（Ubuntu 云端自动构建） | **本机免装 30GB Android Studio 与 Gradle**；代码推送后云端 5 分钟自动产出已签名 `.apk` 供手机下载安装。 |
| **云端异步丰巢柜** | `Supabase PostgreSQL`（结构化数据/进度/账本） + `Cloudflare R2`（`.opus` 音频与 `.webp` 切图） | 电脑算完即可关机休眠；R2 每月 10GB 免费且**免下行流量费**；表结构天生兼容未来多用户 BYOK。 |
| **本地后厨引擎** | `Python 3.13` + `Pydantic v2` + `fsrs >= 6.3` + `docling >= 2.18` + `feedparser` / `trafilatura` | 全部原生兼容 Python 3.13 与纯 CPU 运行；`Pydantic` 充当大模型结构化 JSON 输出的刚性质检门。 |
| **多通道语音管线** | `gemini-3.8-flash-tts`（双人电台/书面口语对比） + `edge-tts`（超长文零成本保底） + `gemini-3.5-transcribe`（原生播客对齐） + `FFmpeg Opus 28kbps` | 兼顾播客级真实呼吸感、零成本长文兜底与每小时仅 ~12MB 的极致离线体积。 |

---

## 2. 仓库目录树规范（Monorepo 结构）

后续进入编码阶段时，严格按以下目录边界组织文件，杜绝跨层耦合：

```text
d:\多学习\
├── BRAINSTORM_REPORT.md                 # 前期多专家脑暴与 12 项拍板决议档案
├── SPEC.md                              # 本工程规范书（唯一权威施工图纸）
├── .env.example                         # 环境变量模板（绝不提交真实密钥）
├── .github/
│   └── workflows/
│       └── build-apk.yml                # GitHub Actions 云端自动编译签名 Android APK
├── packages/
│   └── contracts/
│       ├── study-bundle.schema.json     # 标准学习包 JSON Schema 契约
│       └── types.ts                     # 前端共享 TypeScript 类型定义
├── supabase/
│   └── migrations/
│       └── 0001_initial_schema.sql      # 核心 8 张表、索引、72h 代谢函数与预埋 RLS
├── services/
│   └── worker/                          # 电脑本地 Python 3.13 预加工与深挖预热后厨
│       ├── pyproject.toml
│       ├── config.py                    # 读取 .env 与外置用户认知画像
│       ├── schemas.py                   # Pydantic 严格数据模型（与 contracts 1:1 对应）
│       ├── providers/
│       │   ├── llm_base.py              # LLMProvider 抽象接口（BYOK 核心接缝 1）
│       │   ├── antigravity_provider.py  # 个人本地 google-antigravity SDK 适配器 + JSON 清洗重试
│       │   ├── gemini_api_provider.py   # 标准 google-genai >= 3.5.0 API 适配器（低延迟/未来 BYOK）
│       │   ├── tts_provider.py          # gemini-3.8-flash-tts + edge-tts + FFmpeg Opus 编码器
│       │   ├── transcribe_provider.py   # gemini-3.5-transcribe 原生播客时间戳对齐器
│       │   └── storage_r2.py            # Cloudflare R2 上传与过期对象清理适配器
│       ├── pipelines/
│       │   ├── ingest_funnel.py         # L0 粗筛去重 → L1 脉冲卡 → L2 精加工漏斗与同事件聚类
│       │   ├── pdf_cleaner.py           # arXiv HTML/ar5iv 直取 → IBM Docling 纯 CPU 洗稿 + 单图图说
│       │   ├── sla_annotator.py         # 注意力预算熔断（Top 8~12 靶点）+ 四级拐杖 + 日德破冰生成
│       │   ├── morning_digest.py        # 受控词表（96%熟词 + 到期FSRS词）晨间微简报与电台合成
│       │   ├── flag_prewarmer.py        # 监听手机回传插旗 → 转写10s语音备注 → 预生成蓝金双轨初稿
│       │   └── fsrs_engine.py           # FSRS-6 记忆稳定性计算与 L0~L3 脚手架升降档状态机
│       ├── server.py                    # 本地轻量 FastAPI 接口（承接桌面实时双轨追问、书签剪藏与PDF拖拽）
│       └── tests/                       # 契约校验、FSRS 状态机与管线单元测试
└── apps/
    └── client/                          # 手机 APK 与电脑桌面研学台统一前端工程
        ├── package.json
        ├── capacitor.config.ts
        ├── android/                     # Capacitor Android 工程（含 Media3 前台播放服务与线控拦截）
        │   └── app/src/main/
        │       ├── AndroidManifest.xml
        │       └── java/com/polyglot/intel/
        │           ├── CommuteMediaService.kt
        │           └── NativeAudioBridgePlugin.kt
        └── src/
            ├── lib/
            │   ├── supabase.ts
            │   ├── offlineMagazine.ts   # 手机端 3 天弹匣同步、沙盒落盘与 72h/7d 自动退壳器
            │   └── markdownExporter.ts  # Dossier 论点卡一键导出本地 Markdown 备份
            ├── features/
            │   ├── commute/             # 【手机端窄屏视图】脉冲首页、半听半看跟读器、盲操插旗栏、极速FSRS快刷舱
            │   ├── workbench/           # 【电脑端宽屏三栏视图】Deep-Dive Inbox、毛玻璃对照、蓝金双轨卡、剪藏书签页
            │   ├── dossiers/            # 母题活卷宗时间轴与正反方立场墙
            │   └── dashboard/           # 彭博终端风 4 大硬核复利可视化图表与五十音/拼读矩阵
            └── App.tsx                  # 响应式路由切换（窄屏APK通勤态 vs 宽屏桌面工作站态）
```

---

## 3. 数据库表结构契约与 BYOK 多租户预埋（Supabase SQL）

> **BYOK 接缝原则**：所有表从第一天强制包含 `user_id UUID NOT NULL`。个人自用阶段默认使用固定常量 `00000000-0000-0000-0000-000000000001`；未来开放公开平台时，只需启用文末预置的 `ROW LEVEL SECURITY` 注释块，业务查询代码**零修改**。

```sql
-- supabase/migrations/0001_initial_schema.sql

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. 用户认知画像与全局配置表（外置化个人起点，严禁写死在 Prompt 中）
CREATE TABLE user_profiles (
    user_id UUID PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001',
    display_name TEXT NOT NULL DEFAULT 'Owner',
    -- 语言起点与矩阵状态：记录各语种当前阶段 (L0_ICEBREAK / L1_SKELETON / L2_FULL) 及已点亮假名/德语拼读集合
    lang_profile JSONB NOT NULL DEFAULT '{
        "en": {"stage": "L2_FULL", "target_budget_per_1k": 10},
        "ja": {"stage": "L0_ICEBREAK", "unlocked_kana": [], "vocab_mastered": 0},
        "de": {"stage": "L0_ICEBREAK", "unlocked_phonemes": [], "vocab_mastered": 0}
    }'::jsonb,
    -- 通勤与阅读节律画像
    commute_prefs JSONB NOT NULL DEFAULT '{
        "one_way_minutes": 35,
        "daily_l2_quota": 3,
        "daily_pulse_quota": 8,
        "magazine_rolling_days": 3,
        "auto_archive_hours": 72
    }'::jsonb,
    -- 预留多用户 BYOK 加密配置槽（个人阶段留空）
    byok_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
    same_event_cluster_id UUID,                     -- 用于串联同一国际事件的英→日→德三语共振报道
    funnel_stage TEXT NOT NULL CHECK (funnel_stage IN ('L0_RAW', 'L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST', 'COLD_ARCHIVE')),
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('auto_feed', 'bookmarklet', 'manual_url', 'manual_pdf')),
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de', 'tri_relay')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    title TEXT NOT NULL,
    original_url TEXT,
    pulse_summary_zh JSONB,                         -- L1 脉冲卡数据：{thesis, causal_chain[], worth_reading_reason}
    r2_bundle_key TEXT,                             -- 指向 Cloudflare R2 上的 StudyBundle v1 JSON
    r2_audio_key TEXT,                              -- 指向 Cloudflare R2 上的 .opus 音频文件
    audio_duration_sec REAL,
    is_pinned BOOLEAN NOT NULL DEFAULT FALSE,       -- 手动导入或地铁插旗后自动置 TRUE，永不过期
    read_status TEXT NOT NULL DEFAULT 'unread' CHECK (read_status IN ('unread', 'in_progress', 'completed', 'fluency_loop')),
    published_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,                         -- auto_feed 默认 NOW() + INTERVAL '72 hours'；is_pinned=TRUE 时置 NULL
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_articles_active_magazine ON study_articles (user_id, funnel_stage, expires_at);
CREATE INDEX idx_articles_cluster ON study_articles (user_id, same_event_cluster_id);

-- 4. 语言认知账本表（FSRS-6 记忆参数 + 四级脚手架渐隐档位）
CREATE TABLE lexical_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    lemma TEXT NOT NULL,                            -- 归一化词元、高频政经搭配或句法结构 ID
    surface_forms TEXT[] NOT NULL DEFAULT '{}',
    pos_or_kind TEXT NOT NULL DEFAULT 'vocab' CHECK (pos_or_kind IN ('vocab', 'collocation', 'syntax_pattern')),
    zh_core_gloss TEXT NOT NULL,
    spoken_counterpart TEXT,                        -- 对应的母语者咖啡馆日常口语表达
    false_friend_note TEXT,                         -- 中日同形异义（如 検討/手当て）或德英假朋友（如 Billion）警示
    scaffold_tier SMALLINT NOT NULL DEFAULT 0 CHECK (scaffold_tier BETWEEN 0 AND 3),
    -- FSRS-6 核心状态字段
    fsrs_state SMALLINT NOT NULL DEFAULT 0,         -- 0=New, 1=Learning, 2=Review, 3=Relearning
    fsrs_stability REAL NOT NULL DEFAULT 0.0,       -- 记忆稳定性 S（天数）
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,      -- 个人难度 D (1~10)
    reps INT NOT NULL DEFAULT 0,
    lapses INT NOT NULL DEFAULT 0,
    last_review_at TIMESTAMPTZ,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fsrs_card_raw JSONB NOT NULL DEFAULT '{}'::jsonb, -- 完整序列化 py-fsrs Card 对象，保证无损恢复
    UNIQUE (user_id, lang, lemma)
);

CREATE INDEX idx_lexical_due ON lexical_ledger (user_id, lang, next_review_at) WHERE scaffold_tier < 3;

-- 5. 专业领域概念三阶账本表（L1扫盲 → L2传导机制 → L3跨学派批判，三语跨界互通）
CREATE TABLE concept_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    canonical_key TEXT NOT NULL,                    -- 如 yield_curve_inversion, carry_trade_unwind, moe_load_balancing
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
    audio_sec REAL,                                 -- 耳机按键或锁屏插旗时的精确播放秒数
    track_hint TEXT NOT NULL DEFAULT 'both' CHECK (track_hint IN ('track_a_lang', 'track_b_domain', 'both')),
    voice_memo_r2_key TEXT,                         -- 可选 10 秒地铁离线 Opus 语音条 R2 路径
    voice_memo_transcript TEXT,                     -- 回家后电脑自动转写出的备忘文本
    prewarmed_blue_card JSONB,                      -- 电脑后台提前算好的轨道 A（语言解剖+书面口语对比）初稿
    prewarmed_gold_card JSONB,                      -- 电脑后台提前算好的轨道 B（领域传导+隐含假设+反方）初稿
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
    evolving_synthesis TEXT,                        -- 卷宗当前核心脉络综述
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, slug)
);

-- 8. 领域原子论点卡表（从金卡提纯入库，双向绑定原文坐标 + 长周期 FSRS 防遗忘）
CREATE TABLE thesis_cards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    dossier_id UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    source_article_id UUID REFERENCES study_articles(id) ON DELETE SET NULL,
    paragraph_anchor TEXT,                          -- 点击一键跳回原报告对应段落
    core_claim TEXT NOT NULL,                       -- 核心因果断言
    causal_dominoes TEXT[] NOT NULL DEFAULT '{}',   -- 用于快刷舱“因果链关键环完形回想”
    counter_steelman TEXT,                          -- 最强反方观点 / 隐含前提漏洞
    key_foreign_expressions TEXT[] DEFAULT '{}',    -- 顺带绑定的 1~2 个高阶外语原句表达
    fsrs_stability REAL NOT NULL DEFAULT 3.0,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '3 days'),
    fsrs_card_raw JSONB NOT NULL DEFAULT '{}'::jsonb,
    exported_md_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 72 小时零负债新陈代谢函数（每晚 Worker 批处理自动调用）
CREATE OR REPLACE FUNCTION metabolize_expired_articles(target_user UUID)
RETURNS TABLE(archived_id UUID, audio_key_to_purge TEXT) AS $$
BEGIN
    RETURN QUERY
    UPDATE study_articles
    SET funnel_stage = 'COLD_ARCHIVE',
        r2_audio_key = NULL
    WHERE user_id = target_user
      AND is_pinned = FALSE
      AND funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
      AND read_status = 'unread'
      AND expires_at IS NOT NULL
      AND expires_at < NOW()
    RETURNING id, r2_audio_key;
END;
$$ LANGUAGE plpgsql;

/* =====================================================================
   Phase 4 公开多用户 BYOK 一键启用模板（个人阶段无需开启 Auth，保持注释即可）
   ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
   CREATE POLICY user_isolation ON study_articles USING (user_id = auth.uid());
   -- 对其余 7 张表应用相同 user_id = auth.uid() 策略
   ===================================================================== */
```

---

## 4. Cloudflare R2 存储布局与手机 APK 弹匣管理协议

### 4.1 R2 对象路径规范
所有二进制与大体积静态包均不塞入 PostgreSQL，统一存放于 R2 存储桶 `polyglot-intel-vault`：
- `users/{user_id}/bundles/{article_id}/bundle.v1.json` — 预计算好的完整 `StudyBundle` 数据包（gzip 压缩后通常 `< 80KB`）
- `users/{user_id}/bundles/{article_id}/narration.opus` — 全文或双语混编导读音频（28kbps Opus，15 分钟约 `3.1MB`）
- `users/{user_id}/bundles/{article_id}/figures/{fig_id}.webp` — PDF 研报裁剪出的高清自适应图表（单张 `< 120KB`）
- `users/{user_id}/briefings/{YYYY-MM-DD}/morning_radio.opus` — 每日晨间定制情报微简报 & 双主播电台
- `users/{user_id}/memos/{flag_id}.opus` — 手机地铁录制的 10 秒离线语音备注（约 `35KB`，转写完成后即清理）

### 4.2 手机端（Android APK）离线闪存弹匣状态机
1. **拉取时机**：每次 APK 在前台打开或从后台唤醒且检测到网络连接（优先 Wi-Fi，蜂窝网下支持一键手动拉取）时，查询 `study_articles` 中 `funnel_stage IN ('MORNING_DIGEST', 'L1_PULSE', 'L2_BUNDLE')` 的活跃清单，将缺失的 `bundle.v1.json`、`.opus` 与 `.webp` 并发下载至 Capacitor 原生应用沙盒 `Directory.Data/magazine/`（绝不使用易被系统误删的浏览器临时 Cache）。
2. **滚动退壳铁律（防撑爆手机存储）**：
   - 云端已沉入 `COLD_ARCHIVE` 的未读过期条目 → 手机下次联网对账时**静默删除本地音频与图片**；
   - 标记为 `completed`（已读完且未加入 `fluency_loop` 熟料磨耳朵池）超过 **7 天**的文章 → 保留文字 JSON 供随时检索，自动删除本地 `.opus` 音频文件；
   - 确保整个 APK 本地占用空间长期稳定在 **`150MB ~ 350MB`** 区间。
3. **离线队列回传（Outbox Pattern）**：地铁飞行模式/断网期间产生的所有生词点击（`Lapse`）、左滑斩词（`Mastered`）、完读（`Pass`）、快刷舱评分、插旗锚点及 10 秒语音 `.opus` 文件，全部毫秒级追加写入手机本地持久化队列 `outbox_events.json`；一旦网络恢复，按时间戳幂等批量上推至 Supabase 与 R2。

---

## 5. 标准学习包协议（`StudyBundle v1.0` JSON 契约）

前端阅读器（手机单栏 & 电脑三栏）完全由以下标准化 JSON 驱动，上游无论是英语外刊、PDF 论文还是日/德 0 基础同源快讯，均统一编译为此结构：

```json
{
  "bundleVersion": "1.0",
  "articleId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "lang": "en",
  "renderMode": "FULL_ARTICLE",
  "domain": "finance",
  "title": "Why Japan's Yield Curve Shift Ripples Across Global Tech Valuations",
  "sourceMeta": {
    "publisher": "BIS Quarterly Review",
    "publishedAt": "2026-11-25T14:00:00Z",
    "originalUrl": "https://www.bis.org/publ/qtrpdf/r_qt2611.htm",
    "hasLocalPdf": true
  },
  "executivePulse": {
    "coreThesis": "日债长端利率抬升正在收紧全球低成本日元融资池，迫使高估值 AI 科技股面临贴现率与套息资金撤出的双重挤压。",
    "causalChain": [
      "日本服务业薪资通胀超预期粘性",
      "日银缩减购债推升10年期日债收益率",
      "美日利差收窄引发日元套息头寸平仓",
      "全球高久期科技资产流动性溢价收缩"
    ],
    "knownConceptsFolded": ["yield_curve_inversion"]
  },
  "audioTrack": {
    "r2Key": "users/00000000-0000-0000-0000-000000000001/bundles/9b1deb4d/narration.opus",
    "durationSec": 512.4
  },
  "paragraphs": [
    {
      "pid": "p1",
      "isFoldedL1Concept": false,
      "foldedSummaryZh": null,
      "audioStartSec": 0.0,
      "audioEndSec": 24.6,
      "sentences": [
        {
          "sid": "p1_s1",
          "audioStartSec": 0.0,
          "audioEndSec": 11.8,
          "rawText": "As domestic wage pressures entrench services inflation, the Bank of Japan faces mounting pressure to normalize policy rates.",
          "zhTranslation": "随着国内薪资压力使服务业通胀根深蒂固，日本央行正面临越来越大的政策利率正常化压力。",
          "xray": {
            "subjectRanges": [[56, 73]],
            "verbRanges": [[74, 79]],
            "objectRanges": [[80, 97]],
            "dimClauseRanges": [[0, 55]],
            "syntaxArcs": []
          },
          "targets": [
            {
              "lemma": "entrench",
              "charRange": [27, 35],
              "scaffoldTier": 0,
              "inlineGloss": "使根深蒂固",
              "mcqChoices": ["使稳固确立/难以逆转", "暂时缓解/削弱"],
              "etymologyOrTransfer": "en- (进入) + trench (战壕) → 像挖进战壕一样难以撼动",
              "falseFriendNote": null
            }
          ],
          "jaDeMorphology": null
        }
      ],
      "inlineAssets": [
        {
          "assetId": "fig_1",
          "kind": "figure",
          "label": "Figure 1: Yen Carry Trade vs Nasdaq Real Yield Spread",
          "r2ImageKey": "users/00000000-0000-0000-0000-000000000001/bundles/9b1deb4d/figures/fig_1.webp",
          "svgFormula": null,
          "audioIntuitionZh": "图1显示过去18个月每当日债10年期收益率跳升超15个基点，纳斯达克科技权重股在随后两周内平均回撤4.2%。"
        }
      ]
    }
  ],
  "triLingualRelayAttach": {
    "jaAtomic": {
      "headline": "日銀、追加利上げの環境整いつつあるとの認識示す",
      "audioStartSec": 460.0,
      "audioEndSec": 485.0,
      "bunsetsuTokens": [
        {"surface": "日銀", "reading": "にちぎん", "gloss": "日本央行", "hideFurigana": false},
        {"surface": "、", "reading": null, "gloss": null, "hideFurigana": true},
        {"surface": "追加利上げの", "reading": "ついか りあげ の", "gloss": "追加加息的", "hideFurigana": false},
        {"surface": "環境", "reading": "かんきょう", "gloss": null, "hideFurigana": true}
      ],
      "verbLego": [
        {"surface": "整いつつある", "bricks": ["整い (就绪)", "つつある (正在逐步…)"], "meaningZh": "正在逐步成熟/就绪"}
      ],
      "falseFriends": [],
      "activatedKana": ["に", "ち", "ぎ", "ん", "つ", "い", "か", "り", "あ", "げ"]
    },
    "deAtomic": {
      "headline": "Die Notenbank hat angesichts hartnäckiger Inflation eine Zinswende signalisiert.",
      "audioStartSec": 485.0,
      "audioEndSec": 512.4,
      "compoundSplits": [
        {"word": "Notenbank", "parts": ["Noten (钞票/notes)", "Bank (银行)"], "meaningZh": "中央银行"},
        {"word": "Zinswende", "parts": ["Zins (利率)", "Wende (转折)"], "meaningZh": "利率转向"}
      ],
      "satzklammerArc": {"auxRange": [14, 17], "verbEndRange": [67, 79], "label": "hat ... signalisiert (释放了信号)"},
      "activatedPhonemes": ["ie", "ch", "ä", "z"]
    }
  }
}
```

---

## 6. 自适应自进化引擎与双轨复习算法规范（SLA Engine）

### 6.1 注意力预算熔断制（防满屏高亮反噬理解）
1. **初筛（本地确定性过滤）**：对文章分词与词形还原后，剔除 `lexical_ledger` 中 `scaffold_tier = 3` 或当前可提取概率 $R > 0.90$ 的熟词，筛选出：① $R \in [0.70, 0.89]$ 处于遗忘临界区的半熟词；② 政经/AI 高频词表中尚未入库的新词（上限 35 个候选）。
2. **精排（LLM 上下文含金量裁决）**：将候选池随正文送入 `LLMProvider`，硬性约束每 1,000 词**最多选出 8~12 个**对理解本文因果链最关键的高复用表达（优先选动词搭配、逻辑连接词与核心术语，剔除一次性冷僻人名地名），且同一自然段最多不超过 3 个醒目靶点。
3. **静默查词底座**：未入选 Top 8~12 的其余普通生词**渲染为普通正文字体颜色（0 视觉干扰）**，但保留轻点即时查词义能力；一旦用户主动点查了某个系统原以为已掌握的熟词，立即触发**强负反馈（Lapse）**将其降档保护。

### 6.2 四级脚手架渐隐梯子与确定性事件映射

**彻底弃用“页面停留秒数”等高噪音猜测信号**，严格根据以下交互事件驱动 `py-fsrs` 更新记忆稳定性 $S$（天）并计算 `scaffold_tier`：

| 脚手架档位 | 触发条件（基于 FSRS 稳定性 $S$） | 界面视觉与交互表现（遵循专业倒置效应） |
| :--- | :--- | :--- |
| **`Tier 0`（全拐杖护航）** | 新词或 $S < 2.0$ 天 | 行内紧邻展示极简中文微注；日语显示假名（Furigana），德语显示复合词切分线与框式弧线。 |
| **`Tier 1`（微阻力检索）** | $2.0 \le S < 10.0$ 天 | **撤除中文直译与多余假名**，仅显示低饱和度细下划线；轻点弹出**语境二选一微思考（Yanagisawa MCQ）**或词根同源线索，答对才升档。 |
| **`Tier 2`（呼吸标提醒）** | $10.0 \le S < 21.0$ 天 | 撤除一切文字线索，仅保留 12% 透明度的极淡底纹，提醒“老朋友重逢，靠上下文自己提取”。 |
| **`Tier 3`（彻底隐身）** | $S \ge 21.0$ 天，或用户手动**左滑斩词** | **撤除全部高亮与标记**，回归如原版《经济学人》般纯净文本（仅当未来主动点查该词时才触发 `Lapse` 重新降回 `Tier 1`）。 |

**确定性交互事件 → FSRS Rating 映射表**：
- 整段/整篇完读且**未点击**其中包含的 `Tier 1 / Tier 2` 靶点 → 记为 `Rating.Good`（稳定性 $S$ 增长）；
- 阅读中主动点击查看释义、二选一选错、或长按/滑开该句中文迷雾 → 记为 `Rating.Again`（重置入短期复习，回退至 `Tier 0/1`）；
- 拇指在词卡上点击 **「⚡ 已熟斩掉」** → 强制写入 `scaffold_tier = 3, fsrs_stability = 365.0`；
- 手机 APK「极速 FSRS 快刷舱」手动刷卡 → 直接映射 `Again / Hard / Good / Easy` 四档标准评分。

### 6.3 《今日定制晨间微简报》生成契约
每晚批处理从 `lexical_ledger` 提取 `next_review_at <= NOW() + 12h` 的 **10~15 个到期半熟词**，结合当日最新抓取的 L1 政经/AI 脉冲快讯，生成一篇 220~280 字的微简报，硬性满足：
1. 除这 10~15 个靶点词外，其余句子必须使用高可读性常用词与用户已达 `Tier 3` 的熟词；
2. 靶点词以 `Tier 1 / Tier 2` 形态嵌入文中——早晨通勤顺畅读过未点开即批量完成当日 FSRS 复习结算。

---

## 7. 双端核心交互与原生 Android 桥接规范

### 7.1 手机通勤端（Capacitor 7 Android APK）
1. **原生 `CommuteMediaService`（防国产安卓杀后台）**：
   - 在 `AndroidManifest.xml` 中注册 `FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`WAKE_LOCK` 权限，并将服务声明为 `android:foregroundServiceType="mediaPlayback"`；
   - 基于 `androidx.media3:media3-session` 托管 `.opus` 本地文件播放，自动渲染系统锁屏播放卡片与蓝牙车载/耳机元信息；
   - **盲操线控拦截**：在 `MediaSession.Callback.onMediaButtonEvent` 中捕获耳机双击（或锁屏通知栏自定义「🚩 插旗」按钮），立即通知前端插件记录当前 `articleId + paragraphId + currentPositionSec`，触发 40ms 短促震动反馈，全程无需解锁掏手机。
2. **半听半看单栏阅读器**：
   - 掏出手机点亮屏幕时，自动平滑滚屏至当前音频时间戳所在的 `pid` 自然段并点亮左侧聚光竖条；
   - **轻点任意长难句** → 原地切换 **「句法 X 光透视」**（主语/核心谓语高亮加粗，修饰从句降至 45% 透明度，德语首尾框式动词绘出顶部连接细弧线）；
   - **长按或右滑单句** → 在该句正下方平滑展开单句中文译文（滑至下一屏自动收起，省去一半屏幕高度）；
   - **底部大拇指常驻热区**：左键 `[🚩 1秒插旗（默认双轨）]`，右键 `[🎙️ 按住说10秒备忘]`（调用原生录音直存沙盒 `.opus`），右上角入口切换 `[⚡ 极速 FSRS 快刷舱]`。

### 7.2 电脑重度研学台（宽屏三栏模式）
1. **开屏首站 `Deep-Dive Inbox`**：展示今日地铁捕获的所有旗标卡片（含已自动转写出的 10 秒语音备注文字），点击任意卡片即刻定位左栏原文并秒开已预热好的蓝金双轨卡。
2. **蓝金双轨作战室（非线性结构化卡片）**：
   - **🟦 轨道 A · 语言解剖台**：
     - 句法骨架与高价值搭配提炼；
     - **「📰 新闻书面体 vs 🗣️ 咖啡馆母语口语体」双声道对照栏**：每条配独立播放按钮（调用 `gemini-3.8-flash-tts` 即时合成试听），直观掌握语域切换；
     - 中日/德英金融政经“假朋友”红牌警示。
   - **🟨 轨道 B · 领域批判推演室**：
     - 顶部按领域挂载一键追问芯片（金融：`[画传导路径]` `[拆隐含宏观假设]` `[历史周期类比]`；政经：`[利益赢家vs输家]` `[最强反方 Steelman]`；AI/论文：`[与前代SOTA核心差异]` `[实验与算力假设漏洞]`）；
     - 每个芯片下方支持展开独立折叠子线程多轮追问，绝不与轨道 A 语法讨论混杂。
   - **💎 一键提纯入库**：点击底部按钮，自动将语言表达写入 `lexical_ledger`，将核心因果论断挂入指定 `Dossier 母题卷宗`（生成 `thesis_cards`），并支持同步写入本地 `d:\多学习\vault_export\` 目录下的双向链接 Markdown 备份文件。
3. **彭博终端风 4 大硬核复利仪表盘**：
   - **标杆外刊裸读覆盖率逃逸曲线**（对标 95% 大意线与 98% 自由阅读红线）；
   - **每千词脚手架下发密度 vs 裸眼净阅读流速剪刀差图**；
   - **语言（EN/JA/DE）× 领域概念深度（L1/L2/L3）二维热力拓扑图**；
   - **跨语言正迁移免背杠杆率 & FSRS 资产中位半衰期审计表**。

---

## 8. GitHub Actions 云端自动打包签名 APK 规范

为彻底免除本地安装 Android Studio 的负担，`.github/workflows/build-apk.yml` 标准流程如下：
1. 在云端 `ubuntu-latest` 容器中拉取仓库代码，安装 `Node.js 22` 与 `Temurin JDK 21`；
2. 注入前端运行所需的公开环境变量（`VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`、`VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT`）；
3. 执行 `npm ci && npm run build` 产出静态前端产物，运行 `npx cap sync android` 同步至原生壳；
4. 从 GitHub Repository Secrets 解码专属签名证书（`ANDROID_KEYSTORE_BASE64`、`KEYSTORE_PASSWORD`、`KEY_ALIAS`、`KEY_PASSWORD`——*注：Phase 1 初始化时由脚本在本地用自带 `keytool` 一键生成一次，保证后续所有升级版 APK 签名一致、手机可直接覆盖安装不丢本地数据！*）；
5. 执行 `./gradlew assembleRelease`，将产出的 `polyglot-intel-release.apk` 上传至 GitHub Actions Artifact 与 GitHub Release，手机浏览器点开即可一键下载覆盖更新。

---

## 9. 四阶段垂直切片施工路线图与验收清单（Vibe Coding Playbook）

每次进入编码开发时，严格按以下切片逐一闭环、逐一测试，**严禁跳步或跨阶段堆砌未验证代码**：

### Phase 1（第 1~2 周）：英语单语全闭环 + 正式云编译 APK 上地铁
- **M1.1 云端地基与契约初始化**：执行 `0001_initial_schema.sql` 建表；配置 `.env` 连通 Supabase 与 Cloudflare R2；跑通 `StudyBundle` Pydantic 校验测试。
- **M1.2 本地后厨英语最小管线**：打通手动粘贴 URL / 浏览器一键剪藏书签 → 本地 `AntigravityLocalProvider` 抽取脉冲摘要、X 光掩码与 Top 8~12 英语靶点 → `gemini-3.8-flash-tts` / `edge-tts` + `FFmpeg` 产出 `.opus` 并上传 R2。
- **M1.3 桌面三栏研学台 v1**：跑通宽屏阅读、右侧毛玻璃迷雾擦除、选中文本生成蓝金双轨作战卡、一键提纯入 Dossier 及本地 Markdown 导出。
- **M1.4 Capacitor + Media3 正式 APK 云编译**：完成离线弹匣同步器、单栏 X 光跟读器、锁屏前台播放与双击插旗/10秒录音回传，推送 GitHub Actions 产出第一版签名 APK 真机装机验收。
- **✅ Phase 1 验收红线**：手机装好 APK 拉完 2 篇英文专栏后**开飞行模式锁屏听满 15 分钟不断音**，双击打 2 个锚点，关飞行模式后电脑 `Deep-Dive Inbox` 5 秒内弹出预热好的蓝金双轨卡。

### Phase 2（第 3~4 周）：日/德 0 基础同源双开 + 伪装复习与快刷舱
- **M2.1 三语同事件共振与日德原子解剖**：上线英文主报道关联 2~3 句原版日/德标题金句管线（日语假名/文节竖线/动词活用乐高、德语复合词激光切分/框式动词连接弧线、假朋友警示）。
- **M2.2 按需音素解锁矩阵**：上线日语 92 假名与德语核心拼读点亮面板，阅读中遇词自动点亮。
- **M2.3 FSRS 四级渐隐闭环 & 晨间定制微简报 & 极速快刷舱**：打通 `Tier 0 -> Tier 3` 自动撤拐、每晚生成受控词表《晨间定制情报微简报》双主播电台，并在手机 APK 实装可选的「极速 FSRS 快刷舱」（语料卡 + 因果骨牌论点卡）。

### Phase 3（第 5~6 周）：纯 CPU 论文 PDF 洗稿 + 全自动信源漏斗 + 彭博复利仪表盘
- **M3.1 论文与研报纯 CPU 洗稿管线**：接入 `arXiv HTML / ar5iv` 直取与 `IBM Docling` 纯 CPU 双栏/宽表解析，裁剪图表生成多模态白话趋势图说与公式物理直觉微注，手机端上线 `Inline Peek` 原地展开胶囊。
- **M3.2 三语一手权威源自动漏斗 & 原生播客对齐**：配齐美联储/BIS/日银/德央行/智库/NHK/DW 订阅源，实现每晚活跃时段自动跑 `L0→L1→L2` 补满 3 天弹匣 + `72h` 过期退壳 + `gemini-3.5-transcribe` 原生播客对齐。
- **M3.3 彭博终端风 4 大硬核复利仪表盘**：实装裸读覆盖率逃逸曲线、拐杖撤除剪刀差、三语×领域 L1-L3 热力拓扑与跨语言正迁移免背杠杆表。

### Phase 4（未来按需开启）：零重构开放多用户公开 BYOK 平台
- 开启 Supabase Auth 登录与预置的 8 张表 `ROW LEVEL SECURITY` 策略；
- 前端设置页开放用户绑定自有商业 API Key，云端部署无状态 `GeminiStandardProvider / OpenAICompatibleProvider` Worker（你本人的主力账号继续保留免费使用本地电脑 Antigravity Worker）。
