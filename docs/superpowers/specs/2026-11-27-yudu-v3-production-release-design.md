# 语读（Polyglot Intel）v3.0 正式版统一架构与产品设计规格书

> **文档权威性与版本关系**：本文档为「语读 v3.0 正式版」唯一权威设计规格书，已完整合入并收敛：**全量代码审计 + 3 路竞品深研 + AI 认知教学与前端专项蓝图 + 4 轮实现前安全与架构评审**。与根目录历史基线 [SPEC.md](../../../SPEC.md) 冲突之处一律以本文档为准；本文档未覆盖的既有领域不变量沿用 `SPEC.md`。
> **基准仓库**：`d:\多学习`（Baseline Commit: `75aaa29`，Python `3.13.15`，`fsrs 6.3.x`）
> **部署形态**：个人生产阶段（保留多用户 BYOK 隔离接缝 `user_id` + `LLMProvider`，不做登录注册/计费）；Windows 笔记本（纯 CPU，无 CUDA）+ 未来常驻 Apple Silicon Mac mini 双机互斥共存；Android 正式签名 APK（GitHub Actions 构建）。

---

## 1. 系统总览与核心不变量

### 1.1 系统拓扑

```mermaid
flowchart TB
  subgraph NODES["双 PC 算力节点（Mac mini priority=10 / Windows 笔记本 priority=20）"]
    SCH["内置异步调度器（06:00 Asia/Shanghai · 唤醒补跑 · 每2分钟预热/重放）"]
    JR["统一 JobRunner（202+job_id · 180s租约 · 45s续租 · 检查点）"]
    SUB["受租约绑定的批处理子进程（stdin EOF/JobObject 即死 · 复用单例 Docling · 跑完释放 2-4GB RAM）"]
    NLP["三语形态引擎（EN + JA fugashi/unidic-lite + DE 可分动词/复合词）"]
    MR["统一 ModelRouter（唯一 AI/TTS/转写出口 · 用途路由 · 故障域熔断 · 长连接池 · 显式 aiMeta）"]
    SCH --> JR --> SUB
    SUB --> NLP
    SUB <--> MR
  end

  subgraph CLOUD["云端异步底盘（永远在线 · 零单点故障）"]
    PG["Supabase Postgres（业务主表+列级权限+user_edited_at/软删 + fsrs_event_inbox + processed_events + 锁/节点/路由/计划/指标）"]
    R2["Cloudflare R2（权威资产真身：永久 bundle.json/.webp + 72h 音频代谢 + 1天未完成分片清理规则）"]
    SYNC["Supabase Storage 私有桶 polyglot-sync（72h 活跃热缓存 + 手机 mobile_uploads 中转 + vault 备份）"]
    POD["Supabase Storage 独立公开桶 polyglot-podcast（无 SELECT 列举策略 · 仅含稳定随机 token 路径的 podcast.xml 与播客音频）"]
  end

  subgraph CLIENT["Android 正式 APK & 桌面浏览器（真离线优先）"]
    LOC["既有混合离线存储（Android Capacitor Filesystem + Web IndexedDB，仅缓存活跃 72h 精选与收藏）"]
    UI["统一书刊阅读引擎（3 护眼主题 · 4 互斥滤镜 · 手机单手两段抽屉/通勤盲操 · 桌面 ≥1280px 三栏工作室）"]
    TS["可选 Tailscale Serve HTTPS 加速（按 priority 2s /health 实探 · 禁 Funnel · 不通静默退回云端）"]
  end

  SUB -->|"先 R2 后热缓存/播客镜像"| R2 & SYNC & POD
  SUB --> PG
  CLIENT <-->|"双向同步（服务端 RPC LWW / fsrs_event_inbox 追加 / 软删）"| PG & SYNC
  CLIENT -.->|"有网且节点在线时实时深挖 AI"| TS -.-> JR
```

### 1.2 五条工程与产品硬不变量
1. **默认拒绝与最小权限**：所有 API 密钥与本机端点白名单绝不进云端 `anon` 可写表；Worker **除 `GET /health` 外全部路由（含 GET/POST/PUT/PATCH/DELETE）一律强制鉴权**；对 `anon` 全面收回全部表的 `DELETE` 权限与敏感列写权限；播客公开桶与私有同步桶彻底物理隔离且播客桶不设 `SELECT` 列举策略。
2. **离线优先与零 Feed 膨胀**：PC 上游并发拉取、反噪音筛选与 L2 认知预计算；手机端沿用既有 **Capacitor Filesystem（原生文件）+ IndexedDB（Web 与元数据）** 混合本地存储，仅缓存活跃 72h 精选刊物与收藏；即使所有 PC 关机，仍可 100% 离线阅读、盲听、**查已预缓存词汇（`StudyBundle` + `ephemeralGlossary` + 内置离线词表）**、标难句与录 10 秒语音。
3. **契约与音频完全前向兼容**：保持 `bundleVersion: "1.0"` 不变，所有 v3.0 认知脚手架与溯源字段严格为可选增量字段；**双语认知点火音频单独存为 `primer.opus`，正文 `narration.opus` 保持从 `0.0s` 起算原样不动**，确保旧客户端及 M3→M5 过渡期句级高亮零错位。
4. **零静默假结果**：严禁把静态模板或 `【要点直译】+ 原文` 伪装成真实 AI 输出；所有结果必带 `aiMeta`，兜底模板落标后在后台自动重算并通过 `bundle_updated_at` 驱动手机增量拉新。
5. **95% 纯墨克制与零打扰**：阅读画布无彩虹荧光涂抹、无 300ms 单双击延迟、无强制弹窗教程、无破坏阅读流的模态 AI 气泡。

---

## 2. 安全架构与数据库迁移（`0003_v3_production_coord.sql`）

### 2.1 密钥、路由端点与防 SSRF 闭环
- **路由偏好脱离 `user_profiles`**：`user_profiles` 仍供客户端直写 `lang_profile`，**绝不存放 API 密钥或 `base_url`**。
- **专用路由配置表 `worker_ai_routing_config`**：仅 `service_role` 可写；客户端经鉴权后的 `POST /api/worker/ai-config` 由当前在线 Worker 写入。
- **密钥纯本机化 + 跨平台落盘规范**：API Key 仅存各机器本机——优先 OS keyring（Windows Credential Manager / macOS Keychain，部署手册注明 macOS 首次 LaunchAgent 访问 Keychain 需人工点一次「始终允许」），回退本机配置文件（Windows 落在用户目录 ACL 保护的 `%LOCALAPPDATA%\yudu\`，macOS/Linux 使用 `0600` 权限）。前端设置页写密钥时显式徽标提示 **「当前密钥写入目标节点：`● Mac mini` / `● Windows 本机`」**。
- **本机端点白名单防窃密**：Worker 仅允许向以下地址发送本机 API Key：① 官方内置域名；② 本机回环地址（如 Ollama `http://127.0.0.1:*`）；③ 该机器本机 `.local_data/trusted_endpoints.json`（或 `.env`）已确认的 `https://` 源站。
- **本地 `.env` 清理**：删除 `.env` 第 37 行孤立 64 位无键名十六进制字符串；`.env.example` 的 `VAULT_EXPORT_DIR` 改为跨平台相对路径。

### 2.2 `0003` 数据库表、列级最小权限与触发器（附回滚脚本与迁移记录）
- **迁移可审计与可回滚**：`0003` 建 `schema_migrations(version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())` 记录已执行迁移，并配套提供 **`supabase/migrations/0003_v3_production_coord.rollback.sql`**（安全撤回权限/触发器/函数，保留增量列防丢数据）。
- **全面收回 `anon` 硬删除权限**：
  - `REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM anon, authenticated;`（客户端无直连 `.delete()` 调用）。
  - Worker 的 `DELETE /api/articles/{id}`（`db/supabase_client.py:1779`）改为软删除（`SET deleted_at = NOW(), user_edited_at = NOW()`）；所有列表查询过滤 `deleted_at IS NULL`；**墓碑行长期保留**，确保次日 URL 去重不会把用户已删文章重新抓回来。
- **既有表增量列、列级权限与防覆盖触发器**：
  1. **`study_articles`**：
     - 新增 `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`（Worker 字段变更更新）、**`user_edited_at TIMESTAMPTZ`**（**独立用户编辑时间戳**，仅在 `is_pinned`/`read_status`/`deleted_at` 变更时推进，绝不与 Worker 夜间更新混用！）、`deleted_at TIMESTAMPTZ`、`bundle_updated_at TIMESTAMPTZ`。
     - `REVOKE UPDATE ON TABLE public.study_articles FROM anon, authenticated;`
     - `GRANT UPDATE (is_pinned, read_status, deleted_at, user_edited_at) ON TABLE public.study_articles TO anon, authenticated;`
     - 客户端写入拆分：手机新导入文章用 `INSERT`（触发器校验仅允许 `ingest_origin IN ('manual_url','bookmarklet','manual_pdf')`）；修改置顶/已读/软删一律调用服务端原子 RPC **`patch_article_user_fields(p_article_id, p_user_id, p_is_pinned, p_read_status, p_deleted_at, p_client_edited_at)`**（服务端将超前时钟钳制为 `LEAST(p_client_edited_at, NOW())` 并仅在 `>= COALESCE(user_edited_at, '-infinity')` 时生效，消除先读后写丢更新）。
  2. **`lexical_ledger`**：
     - 新增 `explicit_reps INT NOT NULL DEFAULT 0`、`implicit_reps INT NOT NULL DEFAULT 0`、`triage_origin TEXT NOT NULL DEFAULT 'standard'`、`bridge_source_lang TEXT`、`error_category_tag TEXT`、`leech_rehab_count INT NOT NULL DEFAULT 0`。
     - `REVOKE UPDATE ON TABLE public.lexical_ledger FROM anon, authenticated;`
     - `GRANT UPDATE (zh_core_gloss, spoken_counterpart, false_friend_note, surface_forms) ON TABLE public.lexical_ledger TO anon, authenticated;` — **`anon` 严禁直接修改任何 FSRS 列与 `scaffold_tier`**！
     - 离线手机 FSRS 事件一律追加写入新表 **`fsrs_event_inbox`**（`(user_id, event_id)` PK、`payload_json`、`created_at`、`processed_at`，`anon` 仅 `INSERT`/`SELECT`），由 PC/Mac mini 调度器每 2 分钟拉取并经权威 Python `FSRS6Engine` 单调重放（在线连 Tailscale 时也可直调 `POST /api/fsrs/events`），彻底杜绝客户端整行覆盖与绕过 Tier 3 门槛。
  3. **`commute_flags`**：
     - 新增 `claimed_by TEXT`、`claim_expires_at TIMESTAMPTZ`、`attempt_count INT NOT NULL DEFAULT 0`、`last_error TEXT`；扩展 `inbox_status` 约束为 `('pending', 'processing', 'prewarmed', 'resolved', 'failed')`（同步更新 `packages/contracts/types.ts`、`schemas.py` 与前端失败重试 UI）。
     - `REVOKE UPDATE ON TABLE public.commute_flags FROM anon, authenticated;`
     - `GRANT UPDATE (inbox_status) ON TABLE public.commute_flags TO anon, authenticated;`
     - `BEFORE UPDATE` 触发器限制 `anon`/`authenticated` 仅可执行 `pending/prewarmed/failed → resolved` 及 `failed → pending`（重试）；Worker 写回带条件 `WHERE id = $1 AND claimed_by = $2 AND inbox_status = 'processing'`。
  4. **`dossiers`、`thesis_cards`**：
     - 新增 `updated_at`、`user_edited_at`、`deleted_at`，同步通过服务端 LWW RPC 写入防离线覆盖。
- **新增生产协调与学习表（全量最小权限）**：
  - `worker_ai_routing_config`（`user_id` PK、用途路由 JSON、`podcast_feed_token` 稳定 256-bit 随机串、版本号、`updated_at`）：仅 `service_role` 读写（`anon` 不直接查此表，非敏感路由视图经鉴权 Worker API 返回，彻底杜绝 token 泄露）。
  - `worker_nodes`（`node_id` PK、`user_id`、`display_name`、`tailscale_url`、`priority` 数值小优先：Mac mini=10 / 笔记本=20、`last_heartbeat_at`、`status`、`capabilities_json`）：`anon` 仅 `SELECT`，写入仅 `service_role`。
  - `worker_job_runs`（`job_id` PK、`user_id`、`job_key` 形如 `daily_pipeline:{user_id}:{YYYY-MM-DD}`、`job_type`、`owner_run_id` 形如 `{node_id}:{process_run_id}`、`status`、`lease_expires_at`、`checkpoint_json`、`started_at`、`finished_at`、`error_text` 脱敏截断 ≤240 字）：`anon` 仅 `SELECT`，写入仅 `service_role`。
  - `processed_events`（`(user_id, event_id)` PK、`kind`、`result_json`、`created_at`，保留 **90 天**定时清理）：仅 `service_role` 读写。
  - `fsrs_event_inbox`（`(user_id, event_id)` PK、`payload_json`、`created_at`、`processed_at`）：`anon` 仅 `INSERT`/`SELECT`，`service_role` 全权处理与清理（保留 30 天已处理记录）。
  - `daily_metrics_snapshots`（`(user_id, metric_date)` PK、`metric_version`、`coverage_pct`、`coverage_is_estimated`、`coverage_algo_version`、`scaffolds_per_1k`、`lookup_rate_per_1k`、`reading_wpm`、`reading_wpm_is_estimated`、`articles_sampled`、`ai_stats_json`）：`anon` 仅 `SELECT`，写入仅 `service_role`。
  - `daily_study_plans`、`learner_error_profiles`：`anon` 仅 `SELECT`，写入仅 `service_role`。
- **原子 RPC 与权限收回**：
  - 新增 `acquire_job_lease`、`renew_job_lease`、`finish_job_run`、`claim_pending_commute_flags`（仅 `service_role` 可执行）；新增 `patch_article_user_fields`、`patch_dossier_user_fields`（`anon`/`authenticated`/`service_role` 可执行，内置角色与时钟钳制护栏）。
  - 对所有后台 RPC 及既有 `metabolize_expired_articles(UUID)` 显式执行 `REVOKE ALL ON FUNCTION ... FROM PUBLIC; GRANT EXECUTE ON FUNCTION ... TO service_role;`。

### 2.3 Worker 全量默认拒绝鉴权（除 `/health` 外零例外）
- Worker 严格监听 `127.0.0.1:8787`，仅通过私有 tailnet `tailscale serve` 暴露 `https://<host>.<tailnet>.ts.net`；**严禁开启 `tailscale funnel`**。
- **除 `GET /health` 外，全部接口（包括 `GET /api/articles`、`GET /api/media/...` 语音备忘录及全部变更/AI 接口）一律过鉴权中间件**：
  1. 无代理头（`X-Forwarded-For` / `Tailscale-*`）的本机 loopback 直连放行；
  2. `Tailscale-User-Login` 命中 `ALLOWED_TAILSCALE_LOGINS` 白名单放行；
  3. 有效个人 Bearer Token（`hmac.compare_digest`）兜底放行。
- 消耗 AI/TTS/转写额度的接口叠加内存令牌桶限流；`GET /api/worker/ai-config` 始终打码密钥。

### 2.4 真 PostgreSQL 权限与并发测试夹具（M1 强制门禁）
- 不再仅靠静态 `sqlglot` 解析或 SQLite fake 声称通过权限/并发验收：
  - 在 GitHub Actions 新增 `services: postgres:16` 集成测试任务，并在 `services/worker/tests/test_m1_postgres_security.py` 中提供本地 `TEST_POSTGRES_URL` 真实执行夹具（启动脚本预建 `anon`、`authenticated`、`service_role` 角色，顺序执行 `0001 → 0002 → 0003` 及回滚脚本校验）。
  - 真实验证：多连接并发抢租约互斥、原子认领 `commute_flags`、`SET ROLE anon` 下硬删除/修改 FSRS 列/修改 `claimed_by`/写入 `worker_ai_routing_config` 全部报错拦截、以及 `patch_article_user_fields` 离线置顶不被 Worker 更新覆盖。

---

## 3. 统一 ModelRouter、客户端 AI 边界与零假结果治理

1. **后端唯一出口与长连接池**：`services/worker/providers/model_router.py` 统一纳管文本 LLM、PDF 图表视觉解说、TTS、语音转写，按供应商复用长连接客户端（仅配置版本号变更时重建）；`is_available()` 保持纯内存同步读取，配置同步走后台异步刷新。
2. **用途路由 + 能力矩阵 + 独立故障域熔断**：
   - `fast`（查词、Track A、临时 L2 简写、实时单句翻译、60s 费曼点评）：**15s**；
   - `batch`（L1 脉搏、跨篇对比、Macro Pass、每日计划寄语）：**60s**；
   - `deep`（L2 分块精析、Track B、图表视觉、周度复盘）：**单块 60s / 单问 120s**；
   - `tts` 与 `transcribe` 独立配置与超时。
   - 三类通道：Antigravity 本地引擎、Gemini API（`v1beta`）、任意 OpenAI 兼容端点；模型声明 `supports_vision`、`supports_json_schema`、`fault_domain`。`401/403/配额耗尽` 直切独立故障域（OpenAI 兼容），`429` 先切同域备选模型桶再跨域。给本地 Agent 传显式最小 `RetryConfig` 杜绝重试相乘；维护每 `(provider, model)` 真熔断器与冷却期。
3. **客户端自有 AI 通道（`localStudyAnalyzer.ts`）收口**：默认关闭，设置页明确标注为「离家直连兜底通道（可选 · 仅当所有 PC 节点离线且需在外实时问 AI 时启用）」，主路径统一走 Worker `ModelRouter`。
4. **零静默假结果与实时翻译回写策略**：
   - 修复 `AntigravityProvider.describe_figure` 真传 `google.antigravity.types.Image`；
   - 修复 `TTSProvider` 单句 429 先退避重试、仍失败则整篇回退并如实记录 `backend_counts`；
   - 废除 `_deterministic_zh_translation` 的 `【要点直译】+ 原文`，未译句置空串 `""` + `translationStatus="pending"`；用户点击「实时翻译」获取真译文后，**立刻写入本地缓存；若当前连通在线 Worker，则异步回写 R2/`polyglot-sync` 并递增 `bundle_updated_at`** 供双端共享；
   - 兜底模板标 `aiMeta.isFallback=true`，后台自动重算覆盖并递增 `bundle_updated_at`。

---

## 4. 并发重构、双机协同、对象存储与双向同步协议

### 4.1 并发瓶颈根治与租约绑定子进程
- **批量去重与 RSS 重试**：`ingest_funnel.py` 按源批量 `in_()` URL 去重（含未删除与已软删墓碑行，防止已删文章复活重抓）；RSS 并发限流 + 单源超时快速重试 1 次。
- **仅对晋级 L2 的 3–5 篇做重清洗**：L1 排序使用 RSS 摘要长度 + 领域/聚类信号；仅 L2 晋级篇目执行 PDF/arXiv 清洗（arXiv 优先毫秒级拉取 `arxiv.org/html/{id}`，常规 PDF 进 Docling）。
- **租约强绑定子进程**：每日批处理与单篇 Docling 在带超时的独立子进程中运行（子进程内复用单一 `DocumentConverter`，跑完释放 2–4GB RAM 且零 GIL 阻塞）。子进程监听父进程 `stdin` 管道（Windows 同步挂 Job Object `KILL_ON_JOB_CLOSE` / POSIX 进程组），一旦续租失败、时钟跳变或父进程终止即见 EOF 立刻 `os._exit(137)`；**Cloudflare R2 桶配套配置 1 天自动中止未完成分片上传生命周期规则**，消除 `os._exit` 残留孤儿分片风险。
- **异步门面、LLM 信号量与时区声明**：封装 `AsyncStoreFacade` 统一隔离同步 DB/R2；LLM 设独立并发信号量；`pyproject.toml` 显式声明 `"tzdata>=2024.1"`。

### 4.2 全路径分布式互斥与双平台常驻
- 06:00 定时、唤醒补跑、手动触发统一经 `JobRunner`（手动 API 立刻返 `202 + job_id`），租约 **180s / 每 45s 续租 / 连败 2 次中止**，持有者 `node_id:process_run_id`，`job_key` 含 `user_id`；检查点全链路：`ingest → l1 → l2 → digest → podcast → metrics_snapshot → metabolize`，L2 逐篇异常隔离。
- 后台每 2 分钟同时运行 `flag_prewarmer`（RPC 原子认领 + 死信上限）与 `fsrs_event_inbox` 重放消费者。
- 调度循环每 30 秒比对墙钟差值捕获合盖唤醒，每轮包异常防静默退出，`/api/worker/status` 暴露调度/预热/重放最近时间与活跃任务。
- Windows 用 Task Scheduler（用户登录时触发 + 每 5 分钟重复且 `IgnoreNew`）；Mac mini 用 `~/Library/LaunchAgents/com.yudu.worker.plist` + 自动登录/禁休眠/断电自启/Keychain 放行/Tailscale HTTPS 指南。

### 4.3 双对象存储归属、三区物理隔离与移动上传闭环
- **Cloudflare R2（权威资产真身）**：永久保存 `bundle.json` 与 `.webp`；72h 退壳仅删未置顶文章的音频（冷归档不含音频），另配 1 天未完成分片自动中止规则。
- **Supabase Storage `polyglot-sync`（私有热缓存与中转，依赖 Supabase 项目级 CORS）**：
  - `users/{uid}/active/{article_id}/*`：`anon` 仅 `SELECT`；
  - `users/{uid}/mobile_uploads/memos/{flag_id}.opus` 与 `users/{uid}/mobile_uploads/bundles/{article_id}.json`：`anon` 仅 `INSERT`（RLS 限定路径前缀、MIME `audio/ogg|audio/webm|application/json` 且 `≤2MB`）；
  - **手机上传完整闭环**：手机本地始终先落盘 Capacitor Filesystem/IndexedDB 保证立刻可读；通勤语音标签行以 `sync://users/{uid}/mobile_uploads/memos/{flag_id}.opus` 引用中转文件，Worker 经 `service_role` 下载转写成功后立即删除该中转语音文件；手机导入的临时 Bundle 由 Worker 晋升转存至 R2 与 `active/{article_id}/bundle.json`（从而重装手机也能从 `active/*` 完整找回），并清理 `mobile_uploads/bundles/` 中转文件；
  - `users/{uid}/vault/*`：仅 `service_role` 读写（供双 PC 拉齐 Obsidian 导出）。
- **Supabase Storage `polyglot-podcast`（独立公开播客桶）**：仅存 `feeds/{stable_token}/podcast.xml` 与近 72h 播客音频；**绝不创建 `storage.objects` 的公开 `SELECT` 策略**（公开桶直接通过精确 URL 读取，无 `SELECT` 策略可防匿名列举 `feeds/` 下的 token！）。`stable_token` 生成一次稳定使用、支持手动轮换。
- **写入顺序与 72h 同步清理**：严格按 **R2 → `polyglot-sync` → `polyglot-podcast`** 写入，检查点记录已发布对象；72h `metabolize_expired_articles` 同步清理 R2 音频、`polyglot-sync/active/{article_id}/*` 与 `polyglot-podcast` 过期音频。

---

## 5. AI 原生认知脚手架、三语形态学与真实指标（`StudyBundle 1.0` 兼容扩展）

### 5.1 覆盖率三层基线、五区认知分级与全局仲裁
- **三层覆盖率基线（M3 独立数据子任务）**：
  - 产出许可证干净（CC-BY-SA / MIT）、与各语种分词词元形式严格对齐的 EN / JA（对齐 `fugashi` 词元） / DE 三份紧凑 Top-6k 静态词频表（存入 `services/worker/data/freq/`）；
  - 叠加 `lexical_ledger` 显式覆盖与专名/数字/停用词规则排除；显式积累 `<30` 篇/次前标 `coverageIsEstimated=true`，92/95/98 作软配额参考。
- **统一全库 R 区间常量**：`ACTIVE_REVIEW_R = [0.65, 0.89]`、`KNOWN_CUTOFF_R = 0.90`、`BACKLOG_SAVEABLE_R = [0.65, 0.85]`。
- **分块标注 + 全篇合并仲裁**：
  - 1 次 Macro Pass（导读/读前/跨篇对比[先校验 `is_same_event: bool`]/读后/段落论辩角色）+ **按输出 token 量动态切分的并行 Chunk Passes**（每块独立 60s 超时与局部回退）；
  - **全篇合并仲裁层（Python 确定性收口）**：`IN_CONTEXT_FSRS` 与 `CROSS_LINGUAL_BRIDGE` 先由代码查库分配；分块 LLM 对剩余未知词打分归类后，由全篇仲裁器按优先级统一裁定全篇配额（拦路词 1–7 / 自悟词 / 总锚点 `≤12/1k` 且 `≤3/段`），避免分块超额；当天读前热身揭晓过的词禁止同日触发原位 FSRS 静默加分。
- **FSRS 显式/隐式彻底隔离（堵死 Tier 3 绕过路径）**：
  - 统一 `compute_scaffold_tier(stability, explicit_reps=...)` 并在 `fsrs_engine.py`、`sla_annotator.py:596-607` 及 `sla_annotator.py:1741-1747` **三处强制共用**——若 `explicit_reps == 0`，无论隐式滑屏把稳定性推多高，最高止步 `Tier 2`！
  - **显式证据定义**：`mcq_correct`、独立 FSRS 卡片评分（Good/Easy）、`SELF_INFER` 一次猜中、以及用户主动右划/点击 **`slash_mastered`（「斩/已掌握」）** 均记入 `explicit_reps += 1`；被动 `paragraph_pass` / `read_unclicked` 仅记 `implicit_reps += 1`。
  - 生成效应（`SELF_INFER` 一次猜中 `×1.5`）与跨语桥（`×1.75`）采用相对系数乘以 `fsrs.Scheduler` 基线稳定性；配合四层防雪崩护栏与忘词三选一诊断筹码。

### 5.2 独立点火音频、严肃阅读增强、三语形态学与真实指标
- **独立双语认知点火音频（零高亮错位）**：35–45s 双语认知点火段保存为**独立对象 `primer.opus`**，由 `StudyBundle.audioChapters[]` 引用其 `r2Key`；正文 `narration.opus` 从 `0.0s` 原样起算。新客户端自动连播 `primer.opus → narration.opus`（支持一键跳过、>98% 自动跳过），旧客户端完全不受影响。
- **严肃阅读增强**：论辩与央行/外交委婉语译码（附原文摘录 vs `AI 释义` 标签防轻信）；跨篇连续性对比（聚类信号剔除裸 4 位年份与通用缩写）；读中 4 信号本地卡顿侦测（单段 ≤1 次、45s 冷却、零弹窗）+ Top-4 难句 `i+1` 原语简写 + 读后 60s 巩固（含零额外 TTS 的 20s 摩擦句 0.85×→1.0× 原声跟读）；动态每日计划（10/20/45m）与 `n >= 10` 样本门槛的可采纳/撤销周度错因建议。
- **日/德词元化与 Python 3.13 Wheel 门禁**：日语 `fugashi[unidic-lite]`（熟汉字在生复合词仍留假名）；德语校验 `spacy` Python 3.13 Windows/macOS wheel 可用性并钉死版本，缺失则用 `simplemma` + 增强型 `Satzklammer` 可分动词与复合词拆解无缝兜底。
- **诚实指标口径**：查词率、专注阅读 WPM（严格排除音频播放时间并在空闲 >15s / 切后台暂停）、每日各模型调用/兜底/延迟标 `is_estimated=false`；覆盖率显式标 `coverage_is_estimated=true` + `coverage_algo_version`；统一 `apiFetch` 与 `fetchMediaJson` Bundle 校验器（接受 `"1.0"` 与前向 `"1.1"`）。

---

## 6. 书刊级前端重塑与架构瘦身

- **三套书刊主题 + 多语种排印**：`Warm Paper 宣纸`（默认 `#F7F4EE`）、`Pure Ink 纯白`、`Obsidian Night 暗夜`（`#121316`），四套独立 WCAG AA+/AAA 语义色系；`<article lang="en|de|ja">` 隔离字库（日文字体排中文字体前、行内 `<ruby>` 行高 `2.28`、德语 `hyphens: auto`、自适应 `65ch` 栏宽）。
- **零冲突交互物理**：
  - 0ms 点词直接弹 **32vh 速览抽屉**（零 300ms 等待，移除双绑 `onTouchStart` 与横向滑屏），**仅当目标句会被抽屉遮挡时做最小位移滚动**；
  - **纯色暖纸幕布 + 120ms 淡显** 替代高耗电且漏字形的 `blur(5px)`，滚动永不误收起；
  - 4 档互斥滤镜（`静读(1) / 词汇(2) / 幕布(3) / 透视(4)`），开启 `透视` 自动隐去生词下划线防碰撞；
  - 全屏通勤盲操屏（`88px` 播停 / `72px` ±10s / `80px` 双半屏盲标与按住录 10s 语音 + 触觉反馈 + `MediaSession` 耳机钩子）；
  - 桌面三栏断点 **`≥1280px`**（`56px | 260px | 1fr ≥584px 居中 65ch + 栏内 sticky 音频条 | 380px`），`1024–1279px` 收起左栏变两栏；全部快捷键带 `e.isComposing`（输入法组字）与 `<button>` 焦点防 `Space` 双触发护栏。
- **提前拆分 Store 与快照基线**：**M0 阶段即先把 3,370 行的 `useAppStore.ts` 按领域拆分为 `sync / reader / audio / study / settings` slices**，并对同一测试 Bundle 拍下移动/桌面基线行为快照，避免 M1–M4 继续往巨型单文件堆代码。

---

## 7. 执行里程碑与验证门禁

| 里程碑 | 核心交付 | 独立验证门禁 |
| :--- | :--- | :--- |
| **M0（前端止痛包 + Store 拆分 ∥ M1）** | 拆分 `useAppStore.ts` 为 5 slices + 基线快照；3 套书刊主题 + 日/德字体与断词修复 + 刘海屏 `safe-top` 修复 + 44px 热区 + 独立 `SettingsConsole` 外壳 | 现有 Vitest 全绿 + 390px/1440px 浏览器目测核验 |
| **M1（安全、迁移、真 PG 夹具与多机锁）** | `0003` 迁移 + 回滚 SQL + `schema_migrations`（列级权限/收回 `anon` DELETE/`user_edited_at`/软删/`fsrs_event_inbox`/`worker_ai_routing_config`/`processed_events`/全 RPC 收回 `PUBLIC`）+ 密钥本机化与端点白名单 + Worker 除 `/health` 全量鉴权 + 统一 `JobRunner`（180s 租约 + `stdin` EOF/JobObject 子进程强绑定）+ 清理 `.env` 第 37 行 + `tzdata` 依赖 | **真 PostgreSQL 集成测试（角色权限/并发争锁/触发器/LWW）** + pytest 全绿 + live Supabase 迁移执行成功 |
| **M2（统一 ModelRouter、并发、形态学与播客）** | `ModelRouter`（用途路由/故障域熔断/长连接/修复 `describe_figure` 真传图与 TTS 混音色）+ 批量 URL 去重（含软删墓碑）+ 仅 L2 延迟清洗（arXiv HTML 优先 + 子进程单例 Docling）+ `fugashi` 日语 & 德语词元化 + 独立公开桶 `polyglot-podcast`（无 SELECT 列举策略 + 稳定可轮换 token）+ R2 1天未完成分片清理规则 | pytest 全绿 + live Antigravity/Gemini/TTS/Docling 端到端实测 |
| **M3（AI 认知脚手架、词频基线与真实指标）** | `StudyBundle 1.0` 增量可选字段（1:1 同步）+ EN/JA/DE 许可证干净 Top-6k 静态词频表 + 动态并行分块标注 + 全篇配额仲裁（五区分级/30s 热身/Top-4 `i+1` L2/论辩透视/跨篇对比/60s 巩固）+ 独立 `primer.opus` 分章音频 + 三处统一 `compute_scaffold_tier(S, explicit_reps)` + 实时翻译回写 + 动态每日计划与真实指标快照 | 契约一致性测试 + pytest 全绿 + 真实外刊产出 Bundle 人工抽检 |
| **M4（真双向同步与双平台常驻）** | R2 真身 + `polyglot-sync` 私有桶 RLS（`active/*` + `mobile_uploads/*` 中转清理闭环）+ 72h 双存储同步清理 + 客户端拆分为 INSERT/RPC LWW/`fsrs_event_inbox` 追加 + `bundle_updated_at` 缓存刷新 + 手机按 priority 2s `/health` 实探 Tailscale + Windows Task Scheduler 常驻配置 & Mac mini `LaunchAgent`（含 Keychain 首次放行手册） | 双端 live 真实互通实测（PC 算 → 云端 → 手机离线读/置顶/录10s语音/FSRS → 云端 → PC 重放预热） |
| **M5（统一书刊引擎、实操走查与签名 APK）** | 统一 `src/features/reader/`（0ms 点词/最小位移两段抽屉/纯色纸幕/4 互斥滤镜/通勤盲操屏/30s 热身/60s 巩固/60s 上手沙盒文）+ 桌面 `≥1280px` 三栏工作室与 IME 安全快捷键 → **390px 手机端 + 1440px 桌面端浏览器以首次用户视角全程实操点击走查** → GitHub Actions 签名 release APK 验证 | 全量 Vitest + Pytest + PG 集成测试 + TS/Vite build + 浏览器双端实操截图验收 + 正式 APK 产出校验 |
