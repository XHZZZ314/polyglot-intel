import { useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Headphones,
  Pause,
  Sparkles,
  Volume2,
} from "lucide-react";
import type {
  CoreLang,
  DifficultyBand,
  StudyBundle,
} from "@polyglot-intel/contracts";
import { getMediaUrl } from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import { useAppStore } from "@/store/useAppStore";

export interface PreReadWarmupSheetProps {
  bundle: StudyBundle;
  coreLang: CoreLang;
  forceExpanded?: boolean;
  onForceExpandedConsumed?: () => void;
}

const BAND_META: Record<
  DifficultyBand,
  { label: string; cls: string }
> = {
  comfort: {
    label: "轻松阅读",
    cls: "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]",
  },
  i_plus_1: {
    label: "适度进阶",
    cls: "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
  stretch: {
    label: "挑战精读",
    cls: "bg-[var(--highlight-bg)] text-[var(--highlight-ink)] border-[var(--highlight-border)]",
  },
  hardcore: {
    label: "高难深研",
    cls: "bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger-border)]",
  },
};

export function PreReadWarmupSheet({
  bundle,
  coreLang,
  forceExpanded = false,
  onForceExpandedConsumed,
}: PreReadWarmupSheetProps) {
  const speakText = useAppStore((s) => s.speakText);
  const stopSpeech = useAppStore((s) => s.stopSpeech);
  const recordPreTeachSeen = useAppStore((s) => s.recordPreTeachSeen);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);

  const [expanded, setExpanded] = useState(false);
  const [seenLemmas, setSeenLemmas] = useState<Record<string, boolean>>({});
  const [isPlayingPrimer, setIsPlayingPrimer] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const primer = bundle.preReadingPrimer;
  const continuity = bundle.continuityDiff;
  const coverage = bundle.coverageSummary;
  const primerChapter = bundle.audioChapters?.find((c) => c.kind === "primer");

  const hasContent = Boolean(primer || continuity || coverage);
  if (!hasContent) return null;

  const isOpen = expanded || forceExpanded;

  const handleToggleOpen = () => {
    if (forceExpanded) {
      onForceExpandedConsumed?.();
      setExpanded(false);
    } else {
      setExpanded((v) => !v);
    }
  };

  const handleTogglePrimerAudio = async () => {
    if (isPlayingPrimer) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      await stopSpeech();
      setIsPlayingPrimer(false);
      return;
    }

    const r2Key = primer?.primerAudioKey || primerChapter?.r2Key || null;
    const canStreamRemote =
      Boolean(r2Key) &&
      !isOfflineSimulated &&
      (Boolean(import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim()) ||
        isWorkerReachableConfigured()) &&
      typeof Audio !== "undefined";

    if (canStreamRemote && r2Key) {
      try {
        const url = getMediaUrl(r2Key);
        const audio = new Audio(url);
        audioRef.current = audio;
        setIsPlayingPrimer(true);
        audio.onended = () => {
          setIsPlayingPrimer(false);
          audioRef.current = null;
        };
        audio.onerror = () => {
          setIsPlayingPrimer(false);
          audioRef.current = null;
          if (primer?.primerTranscriptZh) {
            void speakText(primer.primerTranscriptZh, "zh");
          }
        };
        await audio.play();
        return;
      } catch {
        setIsPlayingPrimer(false);
        audioRef.current = null;
      }
    }

    const spokenScript =
      primer?.primerTranscriptZh ||
      primer?.schemaContextZh ||
      bundle.executivePulse.coreThesis;
    if (spokenScript) {
      setIsPlayingPrimer(true);
      try {
        await speakText(spokenScript, "zh");
      } finally {
        setIsPlayingPrimer(false);
      }
    }
  };

  const handleMarkPreTeach = async (lemma: string) => {
    if (seenLemmas[lemma]) return;
    setSeenLemmas((prev) => ({ ...prev, [lemma]: true }));
    await recordPreTeachSeen(coreLang, lemma);
  };

  const bandMeta = coverage ? BAND_META[coverage.difficultyBand] : null;
  const blockerCount = primer?.preTeachBlockers?.length ?? 0;

  return (
    <section
      data-testid="pre-read-warmup-sheet"
      aria-label="读前热身与难度评估"
      className="mt-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] overflow-hidden"
    >
      {/* Compact Header Strip */}
      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-canvas)]/60">
        <button
          type="button"
          onClick={handleToggleOpen}
          aria-expanded={isOpen}
          data-testid="pre-read-warmup-toggle"
          className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>30 秒读前热身</span>
          {blockerCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium tabular-nums">
              {blockerCount} 个先导词
            </span>
          )}
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
          )}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {coverage && bandMeta && (
            <span
              data-testid="coverage-summary-pill"
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-medium tabular-nums ${bandMeta.cls}`}
            >
              <span>覆盖 {coverage.estimatedCoveragePct.toFixed(0)}%</span>
              {coverage.coverageIsEstimated && (
                <span className="opacity-80">· 估算值</span>
              )}
              <span>· {bandMeta.label}</span>
            </span>
          )}

          {(primer?.primerAudioKey ||
            primerChapter?.r2Key ||
            primer?.primerTranscriptZh ||
            primer?.schemaContextZh) && (
            <button
              type="button"
              data-testid="play-primer-audio-btn"
              onClick={() => void handleTogglePrimerAudio()}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                isPlayingPrimer
                  ? "bg-[var(--accent-solid)] text-white"
                  : "bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90"
              }`}
            >
              {isPlayingPrimer ? (
                <>
                  <Pause className="w-3 h-3" />
                  <span>停止导听</span>
                </>
              ) : (
                <>
                  <Headphones className="w-3 h-3" />
                  <span>听 40 秒读前导听</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Continuity Diff Banner (visible even when warmup collapsed) */}
      {continuity && (
        <div
          data-testid="continuity-diff-badge"
          className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--highlight-bg)]/45 text-xs text-[var(--highlight-ink)] flex items-start gap-2"
        >
          <BookOpen className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <div className="min-w-0 leading-relaxed">
            <span className="font-semibold">较上篇更新：</span>
            <span>{continuity.whatChangedZh}</span>
          </div>
        </div>
      )}

      {/* Expandable Cognitive Warmup Body */}
      {isOpen && primer && (
        <div
          data-testid="pre-read-warmup-body"
          className="px-4 py-4 border-t border-[var(--border-subtle)] space-y-4"
        >
          {primer.schemaContextZh && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                背景脉络
              </div>
              <p className="text-sm leading-relaxed text-[var(--text-primary)]">
                {primer.schemaContextZh}
              </p>
            </div>
          )}

          {primer.predictionQuestion && (
            <div className="rounded-xl bg-[var(--bg-subtle)]/80 border border-[var(--border-subtle)] px-3.5 py-2.5 space-y-1">
              <div className="text-[11px] font-medium text-[var(--accent)]">
                带着这个问题读
              </div>
              <p className="text-[13px] font-medium text-[var(--text-primary)] leading-relaxed">
                {primer.predictionQuestion}
              </p>
            </div>
          )}

          {primer.preTeachBlockers.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                先认识这 {primer.preTeachBlockers.length} 个关键拦路词（读正文更顺畅）
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {primer.preTeachBlockers.map((item) => {
                  const seen = Boolean(seenLemmas[item.lemma]);
                  return (
                    <div
                      key={item.lemma}
                      data-testid={`pre-teach-card-${item.lemma}`}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {item.lemma}
                          </span>
                          {item.pronunciationHint && (
                            <span className="text-[11px] text-[var(--text-tertiary)] truncate">
                              {item.pronunciationHint}
                            </span>
                          )}
                          <button
                            type="button"
                            aria-label={`朗读 ${item.lemma}`}
                            onClick={() => void speakText(item.lemma, coreLang)}
                            className="w-6 h-6 rounded-full inline-flex items-center justify-center text-[var(--accent)] bg-[var(--accent-soft)] hover:opacity-90 shrink-0 cursor-pointer"
                          >
                            <Volume2 className="w-3 h-3" />
                          </button>
                        </div>

                        <button
                          type="button"
                          data-testid={`pre-teach-ack-${item.lemma}`}
                          onClick={() => void handleMarkPreTeach(item.lemma)}
                          className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                            seen
                              ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                              : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          }`}
                        >
                          <Check className="w-3 h-3" />
                          <span>{seen ? "已记下" : "先记一下"}</span>
                        </button>
                      </div>

                      <div className="text-xs font-medium text-[var(--text-primary)]">
                        {item.zhGloss}
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                        {item.whyBlockerZh}
                      </p>
                      {item.exampleL2 && (
                        <p className="text-[11px] italic text-[var(--text-tertiary)] leading-relaxed">
                          “{item.exampleL2}”
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
