import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/useAppStore";
import { ConceptHeatmap } from "./ConceptHeatmap";
import { EscapeCurveChart } from "./EscapeCurveChart";
import { KanaPhonicsMatrixPanel } from "./KanaPhonicsMatrixPanel";
import { ScissorsChart } from "./ScissorsChart";
import { TransferAuditPanel } from "./TransferAuditPanel";

export function DashboardView() {
  const dashboardMetrics = useAppStore((s) => s.dashboardMetrics);
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);
  const refreshDashboardMetrics = useAppStore((s) => s.refreshDashboardMetrics);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    void refreshDashboardMetrics();
  }, [refreshDashboardMetrics]);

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
  const latestScissors =
    dashboardMetrics.scissors_metrics[
      dashboardMetrics.scissors_metrics.length - 1
    ];
  const latestCoveragePct =
    latestEscape && Number.isFinite(latestEscape.coverage_pct)
      ? Math.min(100, Math.max(0, latestEscape.coverage_pct))
      : 0;
  const latestReadingWpm =
    latestScissors && Number.isFinite(latestScissors.reading_wpm)
      ? Math.max(0, Math.round(latestScissors.reading_wpm))
      : 0;
  const rawTotalLemmas = dashboardMetrics.transfer_audit?.total_lemmas;
  const totalLemmas =
    typeof rawTotalLemmas === "number" && Number.isFinite(rawTotalLemmas)
      ? Math.max(0, Math.round(rawTotalLemmas))
      : 0;

  return (
    <div data-testid="dashboard-view" className="space-y-4">
      {/* Bloomberg Terminal Ticker Header */}
      <div className="terminal-panel rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-[11px] font-mono uppercase tracking-widest text-sky-400">
            BLOOMBERG TERMINAL · 三语复利认知仪表盘
          </p>
          <h2 className="text-base font-semibold text-slate-100">
            裸读逃逸曲线 · 剪刀差 · 概念拓扑 · FSRS 迁移审计 &amp; 92 假名/德语拼读矩阵
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-sky-300">
              裸读: {latestCoveragePct.toFixed(1)}%
            </span>
            <span className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-emerald-300">
              流速: {latestReadingWpm} WPM
            </span>
            <span className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-amber-300">
              词库: {totalLemmas}
            </span>
          </div>

          <button
            type="button"
            data-testid="refresh-dashboard-btn"
            onClick={() => void handleRefresh()}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 text-sky-200 text-xs font-medium disabled:opacity-60 transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`}
            />
            刷新指标
          </button>
        </div>
      </div>

      {/* 2x2 Bloomberg Analytics Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <EscapeCurveChart points={dashboardMetrics.escape_curve} />
        <ScissorsChart points={dashboardMetrics.scissors_metrics} />
        <ConceptHeatmap cells={dashboardMetrics.concept_heatmap} />
        <TransferAuditPanel
          audit={dashboardMetrics.transfer_audit}
          lexicalLedger={lexicalLedger}
        />
      </div>

      {/* Full-width 92 Kana / 24 DE Phonics Interactive Matrix */}
      <KanaPhonicsMatrixPanel
        unlockedKana={unlockedKana}
        unlockedPhonemes={unlockedPhonemes}
        onToggleKana={toggleKana}
        onTogglePhoneme={togglePhoneme}
      />
    </div>
  );
}
