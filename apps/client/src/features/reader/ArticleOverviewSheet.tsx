import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Sparkles,
  X,
} from "lucide-react";
import type { StudyBundle } from "@polyglot-intel/contracts";
import { registerAndroidBackHandler } from "./wordLookupHelper";

export interface ArticleOverviewSheetProps {
  open: boolean;
  onClose: () => void;
  bundle: StudyBundle;
  onJumpToParagraph?: (pid: string) => void;
  onOpenFullTranslation?: () => void;
}

export function ArticleOverviewSheet({
  open,
  onClose,
  bundle,
  onJumpToParagraph,
  onOpenFullTranslation,
}: ArticleOverviewSheetProps) {
  const [quizExpanded, setQuizExpanded] = useState(false);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>(
    {}
  );

  // Register with Android hardware back stack when open
  useEffect(() => {
    if (!open) return;
    return registerAndroidBackHandler(() => {
      onClose();
      return true;
    });
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const overview = bundle.articleOverview;
  const summaryZh =
    overview?.summaryZh?.trim() ||
    bundle.executivePulse?.coreThesis?.trim() ||
    "";
  const registerAndToneZh = overview?.registerAndToneZh?.trim() || "";
  const outline = overview?.outline ?? [];
  const glossary = overview?.glossary ?? [];
  const ephemeralGlossary = bundle.ephemeralGlossary ?? [];
  const causalChain = bundle.executivePulse?.causalChain ?? [];
  const comprehensionChecks =
    bundle.postReadingLoop?.comprehensionChecks ?? [];

  const handleJump = (pid: string) => {
    onJumpToParagraph?.(pid);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--bg-overlay)] animate-fade-in"
      onClick={onClose}
      data-testid="article-overview-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="文章导读与脉络"
        data-testid="article-overview-sheet"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-t-2xl bg-[var(--bg-surface)] border-t border-x border-[var(--border-strong)] shadow-[var(--shadow-sheet)] overflow-hidden"
      >
        {/* Drag handle & Header */}
        <div className="px-4 pt-2.5 pb-3 border-b border-[var(--border-subtle)] shrink-0">
          <div className="mx-auto w-10 h-1 rounded-full bg-[var(--border-strong)] mb-2.5" />
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles
                className="w-4 h-4 text-[var(--sem-lang-ink)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold text-[var(--text-primary)] truncate">
                文章导读与脉络
              </h2>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onOpenFullTranslation && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenFullTranslation();
                    onClose();
                  }}
                  data-testid="overview-open-full-zh-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)] hover:opacity-90 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>全文译文</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                data-back-close="true"
                data-testid="overview-close-btn"
                aria-label="关闭导读"
                className="p-1.5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div
          className="flex-1 overflow-y-auto px-4 py-4 space-y-5 safe-bottom"
          lang="zh-Hans"
        >
          {/* 1. Summary & Register/Tone */}
          <section className="space-y-2.5">
            {bundle.titleZh && (
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                {bundle.titleZh}
              </p>
            )}
            {summaryZh && (
              <p
                data-testid="overview-summary-text"
                className="text-[14px] leading-[1.75] text-[var(--text-primary)]"
              >
                {summaryZh}
              </p>
            )}
            {registerAndToneZh && (
              <div
                data-testid="overview-register-tone"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--bg-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                <span className="font-medium text-[var(--text-tertiary)]">
                  语体与基调：
                </span>
                <span>{registerAndToneZh}</span>
              </div>
            )}
          </section>

          {/* 2. Logical Outline with Jump-to-Paragraph */}
          {outline.length > 0 ? (
            <section className="space-y-2" data-testid="overview-outline-section">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                段落结构与逻辑脉络
              </h3>
              <ol className="space-y-1.5">
                {outline.map((item, idx) => {
                  const firstPid = item.pids[0];
                  return (
                    <li key={`${item.titleZh}-${idx}`}>
                      <button
                        type="button"
                        disabled={!firstPid || !onJumpToParagraph}
                        data-testid={`overview-outline-jump-${firstPid ?? idx}`}
                        onClick={() => firstPid && handleJump(firstPid)}
                        className="w-full text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--sem-lang-border)] px-3 py-2.5 flex items-start justify-between gap-2.5 transition-colors cursor-pointer disabled:cursor-default"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-mono text-[var(--sem-lang-ink)]">
                              {idx + 1}.
                            </span>
                            <span className="text-sm font-medium text-[var(--text-primary)]">
                              {item.titleZh}
                            </span>
                          </div>
                          {item.roleZh && (
                            <p className="mt-0.5 text-xs text-[var(--text-secondary)] pl-5">
                              {item.roleZh}
                            </p>
                          )}
                        </div>
                        {firstPid && (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-mono text-[var(--sem-lang-ink)] shrink-0 mt-0.5">
                            {item.pids.join(" / ")}
                            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : causalChain.length > 0 ? (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                核心论证链条
              </h3>
              <ol className="space-y-1.5">
                {causalChain.map((item, idx) => (
                  <li
                    key={idx}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] flex gap-2"
                  >
                    <span className="font-mono text-[var(--sem-lang-ink)]">
                      {idx + 1}.
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {/* 3. Unified Glossary */}
          {(glossary.length > 0 || ephemeralGlossary.length > 0) && (
            <section className="space-y-2" data-testid="overview-glossary-section">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                核心术语定译（本文语境 vs 基础义）
              </h3>
              <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 overflow-hidden">
                {glossary.map((g, idx) => (
                  <div key={`${g.term}-${idx}`} className="px-3 py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {g.term}
                      </span>
                      <span className="text-xs font-medium text-[var(--sem-lang-ink)]">
                        本文：{g.articleTranslationZh}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      基础义：{g.baseMeaningZh}
                    </p>
                    {g.noteZh && (
                      <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                        {g.noteZh}
                      </p>
                    )}
                  </div>
                ))}
                {glossary.length === 0 &&
                  ephemeralGlossary.map((e, idx) => (
                    <div key={`${e.term}-${idx}`} className="px-3 py-2.5 flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-[var(--text-primary)]">
                        {e.term}
                      </span>
                      <span className="text-xs text-[var(--text-secondary)]">
                        {e.zhGloss}
                      </span>
                    </div>
                  ))}
              </div>
            </section>
          )}

          {/* 4. Optional On-Demand Comprehension Check (strictly collapsed by default) */}
          {comprehensionChecks.length > 0 && (
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setQuizExpanded((v) => !v)}
                aria-expanded={quizExpanded}
                data-testid="overview-comprehension-toggle"
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5 text-[var(--sem-lang-ink)]" aria-hidden="true" />
                  理解自测（{comprehensionChecks.length} 题 · 可选）
                </span>
                {quizExpanded ? (
                  <ChevronUp className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4" aria-hidden="true" />
                )}
              </button>

              {quizExpanded && (
                <div
                  className="px-3.5 pb-3.5 pt-1 space-y-4 border-t border-[var(--border-subtle)]"
                  data-testid="overview-comprehension-panel"
                >
                  {comprehensionChecks.map((check, qIdx) => {
                    const chosen = selectedAnswers[qIdx];
                    const answered = typeof chosen === "number";
                    return (
                      <div key={qIdx} className="space-y-2 pt-2">
                        <p className="text-xs font-medium text-[var(--text-primary)] leading-relaxed">
                          {qIdx + 1}. {check.questionZh}
                        </p>
                        <div className="space-y-1.5">
                          {check.options.map((opt, optIdx) => {
                            const isChosen = chosen === optIdx;
                            const isCorrect = optIdx === check.answerIndex;
                            let btnStyle =
                              "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--sem-lang-border)]";
                            if (answered && isCorrect) {
                              btnStyle =
                                "border-[var(--sem-master-border)] bg-[var(--sem-master-soft)] text-[var(--sem-master-ink)]";
                            } else if (answered && isChosen && !isCorrect) {
                              btnStyle =
                                "border-[var(--sem-friction-border)] bg-[var(--sem-friction-soft)] text-[var(--sem-friction-ink)]";
                            }

                            return (
                              <button
                                key={optIdx}
                                type="button"
                                onClick={() =>
                                  setSelectedAnswers((prev) => ({
                                    ...prev,
                                    [qIdx]: optIdx,
                                  }))
                                }
                                className={`w-full text-left px-3 py-2 rounded-lg border text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${btnStyle}`}
                              >
                                <span>{opt}</span>
                                {answered && isCorrect && (
                                  <CheckCircle2
                                    className="w-3.5 h-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                        {answered && check.explanationZh && (
                          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)] bg-[var(--bg-subtle)] rounded-lg px-2.5 py-2">
                            {check.explanationZh}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
