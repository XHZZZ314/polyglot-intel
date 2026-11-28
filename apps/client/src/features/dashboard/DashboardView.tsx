import { useEffect, useState } from "react";
import { RefreshCw, Sparkles, X } from "lucide-react";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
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

export function DashboardView() {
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
  const [errorProfile, setErrorProfile] = useState<{
    eligible?: boolean;
    sample_size?: number;
    suggestion_zh?: string | null;
    applied?: boolean;
  } | null>(null);
  const [applyingProfile, setApplyingProfile] = useState(false);

  useEffect(() => {
    void refreshDashboardMetrics();
  }, [refreshDashboardMetrics]);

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
        applied: Boolean((res as { applied?: unknown })?.applied ?? action === "accept"),
      }));
    } finally {
      setApplyingProfile(false);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refreshDashboardMetrics();
    } finally {
      setIsRefreshing(false);
    }
  };

  const latestEscape =
    dashboardMetrics.escape_curve[dashboardMetrics.escape_curve.length - 1];
  const firstScissors = dashboardMetrics.scissors_metrics[0];
  const latestScissors =
    dashboardMetrics.scissors_metrics[
      dashboardMetrics.scissors_metrics.length - 1
    ];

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
  const hasSpeedDelta = dashboardMetrics.scissors_metrics.length > 1;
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
  const jaDeSharePct = Math.min(
    100,
    safeNonNegative(
      dashboardMetrics.transfer_audit?.cross_lingual_leverage_pct,
      0
    )
  );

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

      {/* Top 4 Calm KPI Cards */}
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
            {latestCoveragePct.toFixed(1)}%
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            目标 98% 无障碍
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
            {latestReadingWpm}{" "}
            <span className="text-sm font-normal text-[var(--text-secondary)]">
              词/分
            </span>
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {hasSpeedDelta
              ? `较初期 ${speedDelta >= 0 ? "+" : ""}${speedDelta}`
              : "近期平均速度"}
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
            日德语占比 {jaDeSharePct.toFixed(1)}%
          </p>
        </div>
      </section>

      {/* M5: Optional Reversible Error-Profile Advisory (n >= 10) */}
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

      {/* M5: Quiet AI Engine Telemetry Summary when present */}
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

      {/* 2-Column Clean Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <EscapeCurveChart points={dashboardMetrics.escape_curve} />
        <ScissorsChart points={dashboardMetrics.scissors_metrics} />
        <ConceptHeatmap cells={dashboardMetrics.concept_heatmap} />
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
