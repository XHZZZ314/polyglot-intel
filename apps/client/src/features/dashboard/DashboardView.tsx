import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Sparkles, X } from "lucide-react";
import type {
  ConceptHeatmapCell,
  CoreLang,
  Domain,
  EscapeCurvePoint,
  ScissorsMetricPoint,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import {
  getSupabaseClient,
  isSupabaseConfigured,
  USER_ID,
} from "@/lib/supabase";
import { useAppStore } from "@/store/useAppStore";
import { ConceptHeatmap } from "./ConceptHeatmap";
import { EscapeCurveChart } from "./EscapeCurveChart";
import { KanaPhonicsMatrixPanel } from "./KanaPhonicsMatrixPanel";
import { ScissorsChart } from "./ScissorsChart";
import { TransferAuditPanel } from "./TransferAuditPanel";

function safeNonNegative(value: number | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : fallback;
}

/**
 * Only real ISO calendar dates (e.g. "2026-11-27") from Worker/Supabase
 * `daily_metrics_snapshots` qualify as real historical snapshots.
 * Synthetic seed placeholders ("W-3", "W-2", "W-1", "Now") are strictly excluded.
 */
function isRealSnapshotDate(dateStr: string | undefined | null): boolean {
  return typeof dateStr === "string" && /^\d{4}-\d{2}-\d{2}/.test(dateStr.trim());
}

interface DailyMetricsSnapshotRow {
  metric_date: string;
  coverage_pct?: number | null;
  coverage_is_estimated?: boolean | null;
  scaffolds_per_1k?: number | null;
  reading_wpm?: number | null;
  articles_sampled?: number | null;
}

export function DashboardView() {
  const articles = useAppStore((s) => s.articles);
  const dossiers = useAppStore((s) => s.dossiers);
  const thesisCards = useAppStore((s) => s.thesisCards);
  const dashboardMetrics = useAppStore((s) => s.dashboardMetrics);
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);
  const refreshDashboardMetrics = useAppStore((s) => s.refreshDashboardMetrics);
  const ttsNotice = useAppStore((s) => s.ttsNotice);
  const clearTtsNotice = useAppStore((s) => s.clearTtsNotice);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [supabaseSnapshots, setSupabaseSnapshots] = useState<{
    escape: EscapeCurvePoint[];
    scissors: ScissorsMetricPoint[];
  } | null>(null);
  const [errorProfile, setErrorProfile] = useState<{
    eligible?: boolean;
    sample_size?: number;
    suggestion_zh?: string | null;
    applied?: boolean;
  } | null>(null);
  const [applyingProfile, setApplyingProfile] = useState(false);

  const loadSupabaseSnapshots = async (): Promise<{
    escape: EscapeCurvePoint[];
    scissors: ScissorsMetricPoint[];
  } | null> => {
    if (isOfflineSimulated || !isSupabaseConfigured()) return null;
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data, error } = await client
        .from("daily_metrics_snapshots")
        .select(
          "metric_date, coverage_pct, coverage_is_estimated, scaffolds_per_1k, reading_wpm, articles_sampled"
        )
        .eq("user_id", USER_ID)
        .order("metric_date", { ascending: true })
        .limit(60);
      if (error || !Array.isArray(data) || data.length === 0) return null;
      const rows = (data as DailyMetricsSnapshotRow[]).filter((r) =>
        isRealSnapshotDate(r.metric_date)
      );
      if (rows.length === 0) return null;
      return {
        escape: rows.map((r) => ({
          date: r.metric_date,
          coverage_pct: safeNonNegative(r.coverage_pct ?? 0, 0),
          articles_sampled: Math.round(
            safeNonNegative(r.articles_sampled ?? 0, 0)
          ),
          coverage_is_estimated: Boolean(r.coverage_is_estimated),
          target_95: 95,
          target_98: 98,
        })),
        scissors: rows.map((r) => ({
          date: r.metric_date,
          scaffolds_per_1k: safeNonNegative(r.scaffolds_per_1k ?? 0, 0),
          reading_wpm: safeNonNegative(r.reading_wpm ?? 0, 0),
        })),
      };
    } catch {
      return null;
    }
  };

  useEffect(() => {
    void refreshDashboardMetrics();
  }, [refreshDashboardMetrics]);

  useEffect(() => {
    if (isOfflineSimulated || !isSupabaseConfigured()) return;
    let cancelled = false;
    void loadSupabaseSnapshots().then((snap) => {
      if (!cancelled && snap) {
        setSupabaseSnapshots(snap);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOfflineSimulated]);

  useEffect(() => {
    if (isOfflineSimulated || !isWorkerReachableConfigured()) return;
    let cancelled = false;
    void api
      .fetchErrorProfile()
      .then((res) => {
        if (!cancelled && res && typeof res === "object") {
          setErrorProfile(
            res as {
              eligible?: boolean;
              sample_size?: number;
              suggestion_zh?: string | null;
              applied?: boolean;
            }
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOfflineSimulated]);

  const handleErrorProfileAction = async (action: "accept" | "revert") => {
    setApplyingProfile(true);
    try {
      const res = await api.applyErrorProfile(action);
      setErrorProfile((prev) => ({
        ...prev,
        applied: Boolean(
          (res as { applied?: unknown })?.applied ?? action === "accept"
        ),
      }));
    } finally {
      setApplyingProfile(false);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refreshDashboardMetrics();
      const snap = await loadSupabaseSnapshots();
      if (snap) {
        setSupabaseSnapshots(snap);
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // Strip out any synthetic seed placeholders ("W-3", "W-2", "W-1", "Now")!
  const storeRealEscape = useMemo(
    () =>
      (dashboardMetrics.escape_curve ?? []).filter((pt) =>
        isRealSnapshotDate(pt.date)
      ),
    [dashboardMetrics.escape_curve]
  );

  const storeRealScissors = useMemo(
    () =>
      (dashboardMetrics.scissors_metrics ?? []).filter((pt) =>
        isRealSnapshotDate(pt.date)
      ),
    [dashboardMetrics.scissors_metrics]
  );

  const realEscapePoints =
    storeRealEscape.length > 0
      ? storeRealEscape
      : supabaseSnapshots?.escape ?? [];

  const realScissorsPoints =
    storeRealScissors.length > 0
      ? storeRealScissors
      : supabaseSnapshots?.scissors ?? [];

  const hasWorkerLiveMetrics =
    storeRealEscape.length > 0 ||
    storeRealScissors.length > 0 ||
    Boolean(
      dashboardMetrics.ai_stats &&
        Object.keys(dashboardMetrics.ai_stats).length > 0
    );

  // Honest real-time heatmap derived strictly from actual articles & thesisCards when no live Worker heatmap exists
  const liveHeatmapCells = useMemo<ConceptHeatmapCell[]>(() => {
    if (hasWorkerLiveMetrics && dashboardMetrics.concept_heatmap.length > 0) {
      return dashboardMetrics.concept_heatmap;
    }
    const counts = new Map<string, ConceptHeatmapCell>();
    const bump = (lang: CoreLang, domain: Domain, depth: 1 | 2 | 3) => {
      const key = `${lang}:${domain}:${depth}`;
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { lang, domain, depth_level: depth, count: 1 });
      }
    };

    const articlesById = new Map(articles.map((a) => [a.id, a]));
    const dossiersById = new Map(dossiers.map((d) => [d.id, d]));

    for (const art of articles) {
      if (art.funnel_stage === "COLD_ARCHIVE") continue;
      const lang: CoreLang =
        art.lang === "ja" || art.lang === "de" ? art.lang : "en";
      const depth: 1 | 2 | 3 =
        art.read_status === "completed" || art.read_status === "fluency_loop"
          ? 2
          : 1;
      bump(lang, art.domain, depth);
    }

    for (const card of thesisCards) {
      const srcArt = card.source_article_id
        ? articlesById.get(card.source_article_id)
        : undefined;
      const srcDossier = dossiersById.get(card.dossier_id);
      const lang: CoreLang =
        srcArt?.lang === "ja" || srcArt?.lang === "de" ? srcArt.lang : "en";
      const domain: Domain = srcDossier?.domain ?? srcArt?.domain ?? "finance";
      bump(lang, domain, 3);
    }

    return Array.from(counts.values());
  }, [
    hasWorkerLiveMetrics,
    dashboardMetrics.concept_heatmap,
    articles,
    dossiers,
    thesisCards,
  ]);

  const activeArticles = useMemo(
    () => articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE"),
    [articles]
  );
  const completedArticlesCount = useMemo(
    () =>
      activeArticles.filter(
        (a) =>
          a.read_status === "completed" || a.read_status === "fluency_loop"
      ).length,
    [activeArticles]
  );

  const latestEscape = realEscapePoints[realEscapePoints.length - 1];
  const firstScissors = realScissorsPoints[0];
  const latestScissors = realScissorsPoints[realScissorsPoints.length - 1];

  const hasEscapeData = realEscapePoints.length > 0;
  const hasScissorsData = realScissorsPoints.length > 0;

  const latestCoveragePct = Math.min(
    100,
    safeNonNegative(latestEscape?.coverage_pct, 0)
  );
  const latestReadingWpm = Math.round(
    safeNonNegative(latestScissors?.reading_wpm, 0)
  );
  const firstReadingWpm = Math.round(
    safeNonNegative(firstScissors?.reading_wpm, latestReadingWpm)
  );
  const hasSpeedDelta = realScissorsPoints.length >= 2;
  const speedDelta = latestReadingWpm - firstReadingWpm;

  const totalLemmas = Math.round(
    safeNonNegative(dashboardMetrics.transfer_audit?.total_lemmas, 0)
  );
  const masteredLemmas = Math.min(
    totalLemmas,
    Math.round(
      safeNonNegative(dashboardMetrics.transfer_audit?.tier3_mastered, 0)
    )
  );
  const masteryRate =
    totalLemmas > 0 ? ((masteredLemmas / totalLemmas) * 100).toFixed(1) : "0.0";
  const avgMemoryDays = safeNonNegative(
    dashboardMetrics.transfer_audit?.median_half_life_days,
    0
  );

  const hasTrendCurves =
    realEscapePoints.length >= 2 || realScissorsPoints.length >= 2;

  return (
    <div
      data-testid="dashboard-view"
      className="max-w-[1040px] mx-auto px-5 py-6 space-y-6"
    >
      {/* Calm Header */}
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-[var(--text-primary)] tracking-tight">
          学习进度
        </h1>

        <button
          type="button"
          data-testid="refresh-dashboard-btn"
          onClick={() => void handleRefresh()}
          disabled={isRefreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs font-medium disabled:opacity-55 transition-colors cursor-pointer"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`}
          />
          <span>刷新</span>
        </button>
      </header>

      {/* Top 4 Calm KPI Cards (zero fake historical fallback values!) */}
      <section
        aria-label="核心学习指标"
        className="grid grid-cols-2 lg:grid-cols-4 gap-3"
      >
        <div
          data-testid="kpi-comprehension"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)]"
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-xs font-medium text-[var(--text-tertiary)]">
              阅读理解度
            </p>
            {latestEscape?.coverage_is_estimated && (
              <span
                data-testid="kpi-coverage-estimated-badge"
                className="px-1.5 py-0.5 rounded-full bg-[var(--highlight-bg)] text-[var(--highlight-ink)] text-[10px] font-medium"
              >
                估算基线
              </span>
            )}
          </div>
          <p className="mt-1.5 text-2xl font-semibold text-[var(--text-primary)] tabular-nums">
            {hasEscapeData ? `${latestCoveragePct.toFixed(1)}%` : "--"}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {hasEscapeData ? "目标 98% 无障碍" : "待积累真实记录"}
          </p>
        </div>

        <div
          data-testid="kpi-reading-speed"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)]"
        >
          <p className="text-xs font-medium text-[var(--text-tertiary)]">
            阅读速度
          </p>
          <p className="mt-1.5 text-2xl font-semibold text-[var(--text-primary)] tabular-nums">
            {hasScissorsData ? (
              <>
                {latestReadingWpm}{" "}
                <span className="text-sm font-normal text-[var(--text-secondary)]">
                  词/分
                </span>
              </>
            ) : (
              "--"
            )}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {hasSpeedDelta
              ? `较初期 ${speedDelta >= 0 ? "+" : ""}${speedDelta}`
              : hasScissorsData
              ? "当日实测速度"
              : "完成精读后记录"}
          </p>
        </div>

        <div
          data-testid="kpi-mastered-vocab"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)]"
        >
          <p className="text-xs font-medium text-[var(--text-tertiary)]">
            已掌握词汇
          </p>
          <p className="mt-1.5 text-2xl font-semibold text-[var(--text-primary)] tabular-nums">
            {masteredLemmas}{" "}
            <span className="text-sm font-normal text-[var(--text-tertiary)]">
              / {totalLemmas}
            </span>
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            掌握率 {masteryRate}%
          </p>
        </div>

        <div
          data-testid="kpi-memory-days"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)]"
        >
          <p className="text-xs font-medium text-[var(--text-tertiary)]">
            平均记忆时长
          </p>
          <p className="mt-1.5 text-2xl font-semibold text-[var(--text-primary)] tabular-nums">
            {avgMemoryDays.toFixed(1)}{" "}
            <span className="text-sm font-normal text-[var(--text-secondary)]">
              天
            </span>
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            已读 {completedArticlesCount}/{activeArticles.length} 篇 ·{" "}
            {dossiers.length} 专题
          </p>
        </div>
      </section>

      {/* Honest Real-Time Activity Snapshot when < 2 days of historical snapshots exist */}
      {!hasTrendCurves && (
        <section
          data-testid="dashboard-realtime-summary"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="space-y-0.5">
            <p className="font-medium text-[var(--text-primary)]">
              当前实时积累概览（不展示虚构历史曲线）
            </p>
            <p className="text-[var(--text-tertiary)]">
              积累 2 天以上真实学习记录后生成趋势曲线
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)] tabular-nums">
            <span>
              文章 <strong className="text-[var(--text-primary)]">{activeArticles.length}</strong> 篇（已读 {completedArticlesCount}）
            </span>
            <span>
              词库 <strong className="text-[var(--text-primary)]">{lexicalLedger.length}</strong> 条
            </span>
            <span>
              专题 <strong className="text-[var(--text-primary)]">{dossiers.length}</strong> 个 · 笔记{" "}
              <strong className="text-[var(--text-primary)]">{thesisCards.length}</strong> 张
            </span>
          </div>
        </section>
      )}

      {/* Optional Reversible Error-Profile Advisory (n >= 10) */}
      {errorProfile?.eligible && errorProfile.suggestion_zh && (
        <section
          data-testid="error-profile-advisory"
          className="rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/50 p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                学习薄弱项建议（基于近期 {errorProfile.sample_size ?? 10} 次错因标注）
              </span>
            </div>
            <p className="text-xs text-[var(--text-primary)] leading-relaxed">
              {errorProfile.suggestion_zh}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {errorProfile.applied ? (
              <button
                type="button"
                disabled={applyingProfile}
                onClick={() => void handleErrorProfileAction("revert")}
                className="px-3 py-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                恢复默认权重
              </button>
            ) : (
              <button
                type="button"
                disabled={applyingProfile}
                onClick={() => void handleErrorProfileAction("accept")}
                className="px-3 py-1.5 rounded-full bg-[var(--accent-solid)] text-white text-xs font-medium hover:bg-[var(--accent-solid-hover)] cursor-pointer"
              >
                采纳强化建议
              </button>
            )}
          </div>
        </section>
      )}

      {/* Quiet AI Engine Telemetry Summary when present */}
      {dashboardMetrics.ai_stats &&
        Object.keys(dashboardMetrics.ai_stats).length > 0 && (
          <section
            data-testid="dashboard-ai-stats"
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]"
          >
            <span className="font-medium text-[var(--text-primary)]">
              AI 辅助引擎今日运行概览
            </span>
            <span className="tabular-nums text-[var(--text-tertiary)]">
              总调用 {String(dashboardMetrics.ai_stats.total_calls ?? 0)} 次 ·
              降级 {String(dashboardMetrics.ai_stats.fallback_calls ?? 0)} 次
            </span>
          </section>
        )}

      {/* 2-Column Clean Charts Grid (REAL snapshots only — NEVER synthetic trajectories!) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <EscapeCurveChart points={realEscapePoints} />
        <ScissorsChart points={realScissorsPoints} />
        <ConceptHeatmap cells={liveHeatmapCells} />
        <TransferAuditPanel
          audit={dashboardMetrics.transfer_audit}
          lexicalLedger={lexicalLedger}
        />
      </div>

      {/* Dismissible TTS notice when speaking kana/phonemes without installed language pack */}
      {ttsNotice && (
        <div
          role="status"
          data-testid="dashboard-tts-notice"
          className="rounded-xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)] px-4 py-2.5 text-xs text-[var(--highlight-ink)] flex items-center justify-between gap-2"
        >
          <span>{ttsNotice}</span>
          <button
            type="button"
            aria-label="关闭语音提示"
            onClick={clearTtsNotice}
            className="p-1 rounded-lg hover:bg-black/5 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible Reference Accordion (collapsed by default) */}
      <KanaPhonicsMatrixPanel
        unlockedKana={unlockedKana}
        unlockedPhonemes={unlockedPhonemes}
        onToggleKana={toggleKana}
        onTogglePhoneme={togglePhoneme}
      />
    </div>
  );
}
