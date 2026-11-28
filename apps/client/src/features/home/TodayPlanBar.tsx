import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Clock,
  Headphones,
  Layers,
  Sparkles,
} from "lucide-react";
import type {
  DailyStudyPlanRow,
  StudyArticleRow,
  StudyPlanMode,
} from "@polyglot-intel/contracts";
import { isLexicalCardDue } from "@/features/commute/FsrsFastDeck";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import {
  fetchDailyStudyPlanFromSupabase,
  isSupabaseConfigured,
} from "@/lib/supabase";
import { useAppStore } from "@/store/useAppStore";

export interface TodayPlanBarProps {
  onOpenArticle: (articleId: string) => void;
  onOpenBlindCommute?: () => void;
  /** @deprecated Kept optional for backwards prop compatibility; no longer renders duplicate CTA */
  onStartGuidedSample?: () => void;
}

const PLAN_MODES: Array<{
  id: StudyPlanMode;
  label: string;
  desc: string;
}> = [
  { id: "COMMUTE_10M", label: "10分通勤", desc: "晨读精听 + 语境词卡" },
  { id: "FOCUS_20M", label: "20分精读", desc: "1 篇外刊精读 + 到期词卡复习" },
  { id: "DEEP_45M", label: "45分深研", desc: "深度长文精读 + 专题笔记整理" },
];

export function TodayPlanBar({
  onOpenArticle,
  onOpenBlindCommute,
}: TodayPlanBarProps) {
  const articles = useAppStore((s) => s.articles);
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);

  // Default: 20分精读 (FOCUS_20M)
  const [mode, setMode] = useState<StudyPlanMode>("FOCUS_20M");
  const [remotePlan, setRemotePlan] = useState<DailyStudyPlanRow | null>(null);

  useEffect(() => {
    if (isOfflineSimulated) {
      setRemotePlan(null);
      return;
    }
    let cancelled = false;
    const todayDate = new Date().toISOString().slice(0, 10);
    const loader = isWorkerReachableConfigured()
      ? api.fetchDailyStudyPlan(mode).catch(() =>
          isSupabaseConfigured()
            ? fetchDailyStudyPlanFromSupabase(todayDate, mode)
            : null
        )
      : isSupabaseConfigured()
      ? fetchDailyStudyPlanFromSupabase(todayDate, mode)
      : Promise.resolve(null);

    void loader
      .then((plan) => {
        if (!cancelled) setRemotePlan(plan);
      })
      .catch(() => {
        if (!cancelled) setRemotePlan(null);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, isOfflineSimulated]);

  const dueVocabCount = useMemo(() => {
    const nowMs = Date.now();
    return lexicalLedger.filter((r) => isLexicalCardDue(r, nowMs)).length;
  }, [lexicalLedger]);

  const recommendedArticle: StudyArticleRow | null = useMemo(() => {
    const active = articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE");
    const inProgress = active.find((a) => a.read_status === "in_progress");
    if (mode === "COMMUTE_10M") {
      return (
        active.find((a) => a.funnel_stage === "MORNING_DIGEST") ??
        inProgress ??
        active.find((a) => a.read_status !== "completed") ??
        active[0] ??
        null
      );
    }
    return (
      inProgress ??
      active.find(
        (a) => a.funnel_stage === "L2_BUNDLE" && a.read_status !== "completed"
      ) ??
      active.find((a) => a.read_status !== "completed") ??
      active[0] ??
      null
    );
  }, [articles, mode]);

  const isContinuing = recommendedArticle?.read_status === "in_progress";

  const planSummaryText = useMemo(() => {
    const remoteHeadline =
      typeof remotePlan?.plan_json?.summary_zh === "string"
        ? remotePlan.plan_json.summary_zh
        : null;
    if (remoteHeadline) return remoteHeadline;
    const meta = PLAN_MODES.find((m) => m.id === mode);
    return meta?.desc ?? "今日阅读节奏已就绪";
  }, [remotePlan, mode]);

  const unreadCount = useMemo(
    () =>
      articles.filter(
        (a) => a.funnel_stage !== "COLD_ARCHIVE" && a.read_status !== "completed"
      ).length,
    [articles]
  );

  return (
    <section
      data-testid="today-plan-bar"
      aria-label="今日精读"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-[var(--shadow-xs)] space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
          <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>{isContinuing ? "继续阅读" : "今日精读"}</span>
        </div>

        <div
          role="tablist"
          aria-label="今日时间预算"
          className="inline-flex items-center gap-1 p-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
        >
          {PLAN_MODES.map((m) => {
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`plan-mode-${m.id}`}
                onClick={() => setMode(m.id)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
        <p className="leading-relaxed">{planSummaryText}</p>
        <div className="flex items-center gap-2 text-[11px] text-[var(--text-tertiary)] tabular-nums">
          <span className="inline-flex items-center gap-1">
            <BookOpen className="w-3 h-3" />
            待读 {unreadCount} 篇
          </span>
          <span>·</span>
          <span className="inline-flex items-center gap-1">
            <Layers className="w-3 h-3" />
            到期 {dueVocabCount} 词
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {recommendedArticle && (
          <button
            type="button"
            data-testid="today-plan-start-btn"
            onClick={() => onOpenArticle(recommendedArticle.id)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white text-xs font-medium transition-colors cursor-pointer max-w-full"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate max-w-[230px] sm:max-w-[340px]">
              {isContinuing ? "继续：" : "开始："}
              {recommendedArticle.title}
            </span>
          </button>
        )}

        {onOpenBlindCommute && (
          <button
            type="button"
            data-testid="open-blind-commute-btn"
            onClick={onOpenBlindCommute}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] hover:opacity-90 text-xs font-medium transition-opacity cursor-pointer"
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>盲听通勤</span>
          </button>
        )}
      </div>
    </section>
  );
}
