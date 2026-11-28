import { useMemo, useState } from "react";
import {
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Headphones,
  HelpCircle,
  Sparkles,
  Volume2,
} from "lucide-react";
import type { CoreLang, StudyBundle } from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";

export interface PostReadConsolidationCardProps {
  bundle: StudyBundle;
  coreLang: CoreLang;
  onOpenPurifyModal?: () => void;
}

const CATEGORY_LABELS: Record<"proper_noun" | "jargon" | "one_off", string> = {
  proper_noun: "专名",
  jargon: "行话",
  one_off: "低频词",
};

export function PostReadConsolidationCard({
  bundle,
  coreLang,
  onOpenPurifyModal,
}: PostReadConsolidationCardProps) {
  const speakText = useAppStore((s) => s.speakText);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);

  const [selectedAnswers, setSelectedAnswers] = useState<
    Record<number, number>
  >({});
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [shadowingStep, setShadowingStep] = useState<Record<string, "0.85x" | "1.0x">>({});

  const loop = bundle.postReadingLoop;
  const glossary = bundle.ephemeralGlossary ?? [];

  const shadowingSentences = useMemo(() => {
    const ids = loop?.shadowingSentenceIds ?? [];
    if (ids.length === 0) return [];
    const out: Array<{
      pid: string;
      sid: string;
      rawText: string;
      audioStartSec: number;
    }> = [];
    for (const para of bundle.paragraphs) {
      for (const sent of para.sentences) {
        if (ids.includes(sent.sid)) {
          out.push({
            pid: para.pid,
            sid: sent.sid,
            rawText: sent.rawText,
            audioStartSec: Number.isFinite(sent.audioStartSec)
              ? sent.audioStartSec
              : para.audioStartSec,
          });
        }
      }
    }
    return out;
  }, [bundle.paragraphs, loop?.shadowingSentenceIds]);

  if (!loop && glossary.length === 0) return null;

  const handlePlayShadowing = async (
    item: { pid: string; sid: string; rawText: string; audioStartSec: number },
    rate: number
  ) => {
    const stepLabel = rate < 0.95 ? "0.85x" : "1.0x";
    setShadowingStep((prev) => ({ ...prev, [item.sid]: stepLabel }));
    await setPlaybackRate(rate);
    await speakText(item.rawText, coreLang, rate);
  };

  return (
    <section
      data-testid="post-read-consolidation-card"
      aria-label="读后 60 秒巩固"
      className="mt-8 space-y-4"
    >
      {loop && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] space-y-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                读后 60 秒巩固
              </h2>
            </div>
            <span className="text-[11px] text-[var(--text-tertiary)]">
              检验理解 · 语音跟读 · 迁移思考
            </span>
          </div>

          {/* 1. Comprehension Checks */}
          {loop.comprehensionChecks.length > 0 && (
            <div className="space-y-3">
              {loop.comprehensionChecks.map((check, qIdx) => {
                const picked = selectedAnswers[qIdx];
                const answered = typeof picked === "number";
                const isCorrect = answered && picked === check.answerIndex;
                return (
                  <div
                    key={`${qIdx}-${check.questionZh}`}
                    data-testid={`post-read-check-${qIdx}`}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start gap-2 text-xs font-medium text-[var(--text-primary)] leading-relaxed">
                      <HelpCircle className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                      <span>{check.questionZh}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {check.options.map((opt, optIdx) => {
                        const isPicked = picked === optIdx;
                        const isRightOpt = optIdx === check.answerIndex;
                        return (
                          <button
                            key={`${optIdx}-${opt}`}
                            type="button"
                            data-testid={`post-read-opt-${qIdx}-${optIdx}`}
                            disabled={answered}
                            onClick={() =>
                              setSelectedAnswers((prev) => ({
                                ...prev,
                                [qIdx]: optIdx,
                              }))
                            }
                            className={`text-left px-3 py-2 rounded-xl border text-xs transition-colors cursor-pointer disabled:cursor-default ${
                              answered && isRightOpt
                                ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)] font-medium"
                                : isPicked && !isRightOpt
                                ? "bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]"
                                : answered
                                ? "bg-[var(--bg-subtle)]/60 border-[var(--border-subtle)] text-[var(--text-tertiary)] opacity-70"
                                : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--accent)]"
                            }`}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>

                    {answered && (
                      <div
                        data-testid={`post-read-feedback-${qIdx}`}
                        className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1"
                      >
                        <div
                          className={`inline-flex items-center gap-1 font-medium ${
                            isCorrect
                              ? "text-[var(--success)]"
                              : "text-[var(--highlight-ink)]"
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isCorrect ? "理解准确" : "看看原文线索"}</span>
                        </div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {check.explanationZh}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 2. 20s Shadowing Sentences (0.85x -> 1.0x) */}
          {shadowingSentences.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <Headphones className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>20 秒金句影子跟读（先慢速再常速）</span>
              </div>
              <div className="space-y-2">
                {shadowingSentences.map((item) => (
                  <div
                    key={item.sid}
                    data-testid={`shadowing-item-${item.sid}`}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <p className="text-xs leading-relaxed text-[var(--text-primary)] flex-1">
                      {item.rawText}
                    </p>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handlePlayShadowing(item, 0.85)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                          shadowingStep[item.sid] === "0.85x"
                            ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                            : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent)]"
                        }`}
                      >
                        <Volume2 className="w-3 h-3" />
                        <span>0.85×</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePlayShadowing(item, 1.0)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                          shadowingStep[item.sid] === "1.0x"
                            ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                            : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent)]"
                        }`}
                      >
                        <Volume2 className="w-3 h-3" />
                        <span>1.0×</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void playArticleParagraph(
                            bundle.articleId,
                            item.pid,
                            item.audioStartSec
                          )
                        }
                        className="px-2 py-1 rounded-full text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        原声
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. Transfer Reflection Prompt */}
          {loop.transferPromptZh && (
            <div className="rounded-xl bg-[var(--accent-soft)]/50 border border-[var(--accent-border)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="text-[11px] font-medium text-[var(--accent)]">
                  迁移思考
                </div>
                <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                  {loop.transferPromptZh}
                </p>
              </div>
              {onOpenPurifyModal && (
                <button
                  type="button"
                  onClick={onOpenPurifyModal}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--accent-border)] text-[var(--accent)] hover:bg-[var(--accent-soft)] text-xs font-medium transition-colors cursor-pointer"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>记为笔记卡片</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Ephemeral Glossary (collapsible reference chips — never pollutes FSRS) */}
      {glossary.length > 0 && (
        <div
          data-testid="ephemeral-glossary-card"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 overflow-hidden"
        >
          <button
            type="button"
            aria-expanded={glossaryOpen}
            onClick={() => setGlossaryOpen((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <span>
              本文专名与临时词汇表（{glossary.length} 项 · 仅速查不进生词本）
            </span>
            {glossaryOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
            )}
          </button>
          {glossaryOpen && (
            <div className="px-4 pb-3.5 pt-1 border-t border-[var(--border-subtle)] flex flex-wrap gap-2">
              {glossary.map((item) => (
                <span
                  key={`${item.term}-${item.category}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs"
                >
                  <span className="font-semibold text-[var(--text-primary)]">
                    {item.term}
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    {item.zhGloss}
                  </span>
                  <span className="text-[10px] text-[var(--text-tertiary)]">
                    {CATEGORY_LABELS[item.category]}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
