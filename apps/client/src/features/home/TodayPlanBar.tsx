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
  onStartGuidedSample?: () => void;
}

const PLAN_MODES: Array<{
  id: StudyPlanMode;
  label: string;
  desc: string;
}> = [
  { id: "COMMUTE_10M", label: "10分通勤", desc: "晨读导听 + 速刷高频词" },
  { id: "FOCUS_20M", label: "20分精读", desc: "1 篇精读 + 读后巩固 + 复习" },
  { id: "DEEP_45M", label: "45分深研", desc: "多篇深读 + 双语延伸 + 笔记" },
];

export function TodayPlanBar({
  onOpenArticle,
  onOpenBlindCommute,
  onStartGuidedSample,
}: TodayPlanBarProps) {
  const articles = useAppStore((s) => s.articles);
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);

  // User-locked default: 20分精读 (FOCUS_20M)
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

  const dueVocabCount = useMemo(
    () => lexicalLedger.filter((r) => r.scaffold_tier < 3).length,
    [lexicalLedger]
  );

  const recommendedArticle: StudyArticleRow | null = useMemo(() => {
    const active = articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE");
    if (mode === "COMMUTE_10M") {
      return (
        active.find((a) => a.funnel_stage === "MORNING_DIGEST") ??
        active.find((a) => a.read_status !== "completed") ??
        active[0] ??
        null
      );
    }
    return (
      active.find(
        (a) => a.funnel_stage === "L2_BUNDLE" && a.read_status !== "completed"
      ) ??
      active.find((a) => a.read_status !== "completed") ??
      active[0] ??
      null
    );
  }, [articles, mode]);

  const planSummaryText = useMemo(() => {
    const remoteHeadline =
      typeof remotePlan?.plan_json?.summary_zh === "string"
        ? remotePlan.plan_json.summary_zh
        : null;
    if (remoteHeadline) return remoteHeadline;
    const meta = PLAN_MODES.find((m) => m.id === mode);
    return meta?.desc ?? "今日学习节奏已就绪";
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
      aria-label="今日学习计划"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)] space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
          <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>今日学习计划</span>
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
            待复习 {dueVocabCount} 词
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {recommendedArticle && (
          <button
            type="button"
            data-testid="today-plan-start-btn"
            onClick={() => onOpenArticle(recommendedArticle.id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white text-xs font-medium transition-colors cursor-pointer max-w-full"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate max-w-[220px] sm:max-w-[320px]">
              开始：{recommendedArticle.title}
            </span>
          </button>
        )}

        {onOpenBlindCommute && (
          <button
            type="button"
            data-testid="open-blind-commute-btn"
            onClick={onOpenBlindCommute}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] hover:opacity-90 text-xs font-medium transition-opacity cursor-pointer"
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>盲听通勤</span>
          </button>
        )}

        {onStartGuidedSample && (
          <button
            type="button"
            data-testid="guided-sample-btn"
            onClick={onStartGuidedSample}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[11px] font-medium transition-colors cursor-pointer"
          >
            <span>60 秒体验引导</span>
          </button>
        )}
      </div>
    </section>
  );
}
