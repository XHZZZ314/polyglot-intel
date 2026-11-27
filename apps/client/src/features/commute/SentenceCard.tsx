import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type TouchEvent,
} from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Languages,
  Sparkles,
  Zap,
} from "lucide-react";
import type {
  CoreLang,
  DiglotToken,
  StudySentence,
  StudyTarget,
} from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";
import {
  codePointLength,
  deduplicateSyntaxArcs,
  getDeterministicMcqOptions,
  segmentSentenceText,
  sliceByCodePoints,
} from "./sentenceSegmentation";
import type { FuriganaDisplayMode } from "./TriLingualRelayPanel";

interface ArcCoord {
  id: string;
  x1: number;
  x2: number;
  label: string;
  kind: string;
}

export interface SentenceCardProps {
  articleId: string;
  pid: string;
  effectiveCoreLang: CoreLang;
  sentence: StudySentence;
  isTranslationRevealed: boolean;
  onSetTranslationRevealed: (sid: string, reveal: boolean) => void;
  furiganaMode?: FuriganaDisplayMode;
  defaultXrayActive?: boolean;
}

export function SentenceCard({
  articleId,
  pid,
  effectiveCoreLang,
  sentence,
  isTranslationRevealed,
  onSetTranslationRevealed,
  furiganaMode = "auto",
  defaultXrayActive = false,
}: SentenceCardProps) {
  const recordLookup = useAppStore((s) => s.recordLookup);
  const answerMcq = useAppStore((s) => s.answerMcq);
  const slashMastered = useAppStore((s) => s.slashMastered);
  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);

  const [isXrayActive, setIsXrayActive] = useState(defaultXrayActive);
  const [activeTargetLemma, setActiveTargetLemma] = useState<string | null>(null);
  const [mcqFeedbackByLemma, setMcqFeedbackByLemma] = useState<
    Record<string, { choice: string; isCorrect: boolean }>
  >({});
  const [activeDiglotIdx, setActiveDiglotIdx] = useState<number | null>(null);

  useEffect(() => {
    setIsXrayActive(defaultXrayActive);
  }, [defaultXrayActive]);

  const textCodePointLength = useMemo(
    () => codePointLength(sentence.rawText),
    [sentence.rawText]
  );

  const arcs = useMemo(
    () =>
      deduplicateSyntaxArcs(
        sentence.xray,
        sentence.jaDeMorphology,
        textCodePointLength
      ),
    [sentence.xray, sentence.jaDeMorphology, textCodePointLength]
  );

  const segments = useMemo(
    () =>
      segmentSentenceText(
        sentence.rawText,
        sentence.xray,
        sentence.targets,
        arcs
      ),
    [sentence.rawText, sentence.xray, sentence.targets, arcs]
  );

  const activeTarget: StudyTarget | null = useMemo(() => {
    if (!activeTargetLemma) return null;
    return (
      sentence.targets.find((t) => t.lemma === activeTargetLemma) ?? null
    );
  }, [activeTargetLemma, sentence.targets]);

  // Trigger silent lookup Lapse for Tier 1/2 targets when translation is opened
  const triggerRevealTranslation = useCallback(() => {
    if (!isTranslationRevealed) {
      for (const target of sentence.targets) {
        if (target.scaffoldTier === 1 || target.scaffoldTier === 2) {
          const surface = sliceByCodePoints(
            sentence.rawText,
            target.charRange[0],
            target.charRange[1]
          );
          void recordLookup(effectiveCoreLang, target.lemma, surface, {
            articleId,
            pid,
          });
        }
      }
      onSetTranslationRevealed(sentence.sid, true);
    } else {
      onSetTranslationRevealed(sentence.sid, false);
    }
  }, [
    isTranslationRevealed,
    sentence.targets,
    sentence.rawText,
    sentence.sid,
    recordLookup,
    effectiveCoreLang,
    articleId,
    pid,
    onSetTranslationRevealed,
  ]);

  const openTranslationOnly = useCallback(() => {
    if (!isTranslationRevealed) {
      for (const target of sentence.targets) {
        if (target.scaffoldTier === 1 || target.scaffoldTier === 2) {
          const surface = sliceByCodePoints(
            sentence.rawText,
            target.charRange[0],
            target.charRange[1]
          );
          void recordLookup(effectiveCoreLang, target.lemma, surface, {
            articleId,
            pid,
          });
        }
      }
      onSetTranslationRevealed(sentence.sid, true);
    }
  }, [
    isTranslationRevealed,
    sentence.targets,
    sentence.rawText,
    sentence.sid,
    recordLookup,
    effectiveCoreLang,
    articleId,
    pid,
    onSetTranslationRevealed,
  ]);

  // Gesture handling: Long-press (>=450ms) and Swipe-right (dx >= 48px)
  const gestureStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureConsumedClickRef = useRef(false);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearLongPressTimer, [clearLongPressTimer]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    gestureConsumedClickRef.current = false;
    gestureStartRef.current = { x: e.clientX, y: e.clientY };
    clearLongPressTimer();
    longPressTimerRef.current = setTimeout(() => {
      gestureConsumedClickRef.current = true;
      gestureStartRef.current = null;
      openTranslationOnly();
    }, 450);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = gestureStartRef.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      clearLongPressTimer();
    }
    if (dx >= 48 && Math.abs(dy) < 40) {
      gestureConsumedClickRef.current = true;
      gestureStartRef.current = null;
      openTranslationOnly();
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    clearLongPressTimer();
    const start = gestureStartRef.current;
    if (start) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (dx >= 48 && Math.abs(dy) < 40) {
        gestureConsumedClickRef.current = true;
        openTranslationOnly();
      }
    }
    gestureStartRef.current = null;
  };

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0];
    if (!touch) return;
    gestureConsumedClickRef.current = false;
    gestureStartRef.current = { x: touch.clientX, y: touch.clientY };
    clearLongPressTimer();
    longPressTimerRef.current = setTimeout(() => {
      gestureConsumedClickRef.current = true;
      gestureStartRef.current = null;
      openTranslationOnly();
    }, 450);
  };

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0];
    const start = gestureStartRef.current;
    if (!touch || !start) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      clearLongPressTimer();
    }
    if (dx >= 48 && Math.abs(dy) < 40) {
      gestureConsumedClickRef.current = true;
      gestureStartRef.current = null;
      openTranslationOnly();
    }
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    clearLongPressTimer();
    const touch = e.changedTouches[0];
    const start = gestureStartRef.current;
    if (touch && start) {
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (dx >= 48 && Math.abs(dy) < 40) {
        gestureConsumedClickRef.current = true;
        openTranslationOnly();
      }
    }
    gestureStartRef.current = null;
  };

  const handleCardClick = () => {
    if (gestureConsumedClickRef.current) {
      gestureConsumedClickRef.current = false;
      return;
    }
    setIsXrayActive((prev) => !prev);
  };

  // DOM measurement + jsdom proportional fallback for Satzklammer / SyntaxArc SVG
  const textWrapperRef = useRef<HTMLDivElement | null>(null);
  const [svgWidth, setSvgWidth] = useState<number>(400);
  const [arcCoords, setArcCoords] = useState<ArcCoord[]>([]);

  const computeArcCoords = useCallback(() => {
    if (!isXrayActive || arcs.length === 0) {
      setArcCoords([]);
      return;
    }
    const container = textWrapperRef.current;
    const len = Math.max(1, textCodePointLength);
    const rect = container?.getBoundingClientRect();
    const measuredWidth = rect && rect.width > 0 ? rect.width : 400;
    setSvgWidth(measuredWidth);

    const coords: ArcCoord[] = arcs.map((arc) => {
      if (container && rect && rect.width > 0) {
        const fromEl = container.querySelector(
          `[data-arc-from~="${arc.id}"]`
        ) as HTMLElement | null;
        const toEl = container.querySelector(
          `[data-arc-to~="${arc.id}"]`
        ) as HTMLElement | null;
        if (fromEl && toEl) {
          const fromRect = fromEl.getBoundingClientRect();
          const toRect = toEl.getBoundingClientRect();
          if (fromRect.width > 0 && toRect.width > 0) {
            return {
              id: arc.id,
              x1: fromRect.left - rect.left + fromRect.width / 2,
              x2: toRect.left - rect.left + toRect.width / 2,
              label: arc.label,
              kind: arc.kind,
            };
          }
        }
      }
      // Proportional character-midpoint fallback (safe for jsdom / first render)
      const fromMid = (arc.fromRange[0] + arc.fromRange[1]) / 2 / len;
      const toMid = (arc.toRange[0] + arc.toRange[1]) / 2 / len;
      return {
        id: arc.id,
        x1: Math.max(8, Math.min(measuredWidth - 8, fromMid * measuredWidth)),
        x2: Math.max(8, Math.min(measuredWidth - 8, toMid * measuredWidth)),
        label: arc.label,
        kind: arc.kind,
      };
    });

    setArcCoords(coords);
  }, [isXrayActive, arcs, textCodePointLength]);

  useLayoutEffect(() => {
    computeArcCoords();
  }, [computeArcCoords]);

  useEffect(() => {
    const el = textWrapperRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      computeArcCoords();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [computeArcCoords]);

  const handleTargetActivate = (
    e: MouseEvent | KeyboardEvent,
    target: StudyTarget
  ) => {
    e.stopPropagation();
    const isOpening = activeTargetLemma !== target.lemma;
    setActiveTargetLemma(isOpening ? target.lemma : null);

    if (isOpening) {
      setMcqFeedbackByLemma((prev) => {
        if (!prev[target.lemma]) return prev;
        const next = { ...prev };
        delete next[target.lemma];
        return next;
      });
    }

    if (isOpening && (target.scaffoldTier === 2 || target.scaffoldTier === 3)) {
      const surface = sliceByCodePoints(
        sentence.rawText,
        target.charRange[0],
        target.charRange[1]
      );
      void recordLookup(effectiveCoreLang, target.lemma, surface, {
        articleId,
        pid,
      });
    }
  };

  const handleDiglotClick = (
    e: MouseEvent,
    tok: DiglotToken,
    idx: number
  ) => {
    e.stopPropagation();
    setActiveDiglotIdx((prev) => (prev === idx ? null : idx));
    if (tok.lang !== "zh") {
      void recordLookup(tok.lang, tok.surface, tok.surface, {
        articleId,
        pid,
      });
    }
  };

  const mcqOptions = useMemo(
    () =>
      activeTarget
        ? getDeterministicMcqOptions(activeTarget, sentence.sid)
        : [],
    [activeTarget, sentence.sid]
  );

  const morph = sentence.jaDeMorphology;

  return (
    <div
      className={`rounded-xl border p-3.5 transition-colors select-none cursor-pointer ${
        isXrayActive
          ? "border-sky-500/50 bg-slate-900/90"
          : "border-slate-800/90 bg-slate-900/50 hover:border-slate-700"
      }`}
      data-testid={`sentence-card-${sentence.sid}`}
      data-xray-active={isXrayActive ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={clearLongPressTimer}
      onPointerLeave={clearLongPressTimer}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={handleCardClick}
    >
      {/* Top micro toolbar */}
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5 text-[11px] font-mono">
          <span
            className={`px-1.5 py-0.5 rounded ${
              isXrayActive
                ? "bg-sky-500/20 text-sky-300 border border-sky-400/40"
                : "bg-slate-800 text-slate-400"
            }`}
          >
            {isXrayActive ? "X-Ray 已开启" : "轻点开启 X-Ray"}
          </span>
          {isXrayActive && (
            <span className="text-slate-400 hidden sm:inline">
              主 · 谓 · 宾 · 从句45%淡化
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            triggerRevealTranslation();
          }}
          aria-expanded={isTranslationRevealed}
          aria-label="展开或收起单句译文"
          data-testid={`toggle-translation-${sentence.sid}`}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors"
        >
          {isTranslationRevealed ? (
            <>
              <EyeOff className="w-3 h-3 text-amber-300" />
              收起译文
            </>
          ) : (
            <>
              <Eye className="w-3 h-3 text-sky-300" />
              译文
            </>
          )}
        </button>
      </div>

      {/* Satzklammer / SyntaxArc top connecting SVG */}
      {isXrayActive && arcCoords.length > 0 && (
        <div className="mb-1" data-testid="satzklammer-arc-container">
          <svg
            data-testid="satzklammer-svg"
            viewBox={`0 0 ${svgWidth} 34`}
            className="w-full h-8 overflow-visible"
            aria-label="德语句法框式连接弧线"
          >
            {arcCoords.map((coord, idx) => {
              const midX = (coord.x1 + coord.x2) / 2;
              const stroke =
                coord.kind === "satzklammer" ? "#fbbf24" : "#38bdf8";
              const yPeak = Math.max(4, 10 - idx * 3);
              return (
                <g key={coord.id}>
                  <title>{coord.label}</title>
                  <path
                    d={`M ${coord.x1.toFixed(1)} 30 Q ${midX.toFixed(1)} ${yPeak} ${coord.x2.toFixed(1)} 30`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth="1.75"
                    strokeDasharray={
                      coord.kind === "satzklammer" ? "none" : "4 2"
                    }
                  />
                  <circle cx={coord.x1} cy={30} r="2.5" fill={stroke} />
                  <circle cx={coord.x2} cy={30} r="2.5" fill={stroke} />
                  <text
                    x={midX}
                    y={yPeak + 8}
                    textAnchor="middle"
                    fill={stroke}
                    fontSize="9"
                  >
                    {coord.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {/* Main sentence text rendered via atomic sweep-line segments */}
      <div
        ref={textWrapperRef}
        className="text-[15px] leading-relaxed text-slate-100 select-text"
        data-testid={`sentence-raw-${sentence.sid}`}
      >
        {segments.map((seg) => {
          const xrayClasses: string[] = [];
          if (isXrayActive) {
            if (seg.isSubject) {
              xrayClasses.push("font-semibold text-sky-300");
            }
            if (seg.isVerb || seg.isSatzklammerAux || seg.isSatzklammerVerb) {
              xrayClasses.push("font-bold text-amber-300");
            }
            if (seg.isObject) {
              xrayClasses.push("font-medium text-emerald-300");
            }
            if (
              seg.isDimClause &&
              !seg.isSubject &&
              !seg.isVerb &&
              !seg.isObject &&
              !seg.target
            ) {
              xrayClasses.push("opacity-45");
            }
          }

          if (!seg.target) {
            return (
              <span
                key={`${seg.start}-${seg.end}`}
                data-arc-from={
                  seg.fromArcIds.length > 0 ? seg.fromArcIds.join(" ") : undefined
                }
                data-arc-to={
                  seg.toArcIds.length > 0 ? seg.toArcIds.join(" ") : undefined
                }
                className={xrayClasses.join(" ") || undefined}
              >
                {seg.text}
              </span>
            );
          }

          const t = seg.target;
          let tierClasses = "";
          if (t.scaffoldTier === 0) {
            tierClasses = "border-b border-emerald-400/70 text-emerald-100";
          } else if (t.scaffoldTier === 1) {
            tierClasses = "border-b border-sky-400/50";
          } else if (t.scaffoldTier === 2) {
            tierClasses = "bg-amber-400/12 rounded px-0.5";
          } else {
            // Tier 3: completely clean plain text (zero highlight/underline/tint)
            tierClasses = "";
          }

          const combinedClass = [...xrayClasses, tierClasses, "cursor-pointer"]
            .filter(Boolean)
            .join(" ");

          return (
            <span key={`${seg.start}-${seg.end}`} className="inline">
              <span
                role="button"
                tabIndex={0}
                data-target-lemma={t.lemma}
                data-scaffold-tier={t.scaffoldTier}
                data-arc-from={
                  seg.fromArcIds.length > 0 ? seg.fromArcIds.join(" ") : undefined
                }
                data-arc-to={
                  seg.toArcIds.length > 0 ? seg.toArcIds.join(" ") : undefined
                }
                className={combinedClass}
                onClick={(e) => handleTargetActivate(e, t)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleTargetActivate(e, t);
                  }
                }}
              >
                {seg.text}
              </span>
              {t.scaffoldTier === 0 && seg.isTargetEnd && (
                <span
                  className="ml-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[11px] text-emerald-200 align-baseline"
                  data-testid={`tier0-gloss-${t.lemma}`}
                >
                  <span>({t.inlineGloss})</span>
                  {t.falseFriendNote && (
                    <span
                      title={t.falseFriendNote}
                      className="text-rose-300 font-bold"
                    >
                      !
                    </span>
                  )}
                </span>
              )}
            </span>
          );
        })}
      </div>

      {/* Interactive Target Popover (Tier 0-3 scaffolds + Yanagisawa MCQ + Slash Mastered) */}
      {activeTarget && (
        <div
          className="mt-2.5 rounded-xl border border-sky-500/40 bg-slate-950/95 p-3 space-y-2.5 text-xs"
          data-testid={`target-popover-${activeTarget.lemma}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm text-sky-300">
                {activeTarget.lemma}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-300">
                Tier {activeTarget.scaffoldTier}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                void slashMastered(effectiveCoreLang, activeTarget.lemma);
                setActiveTargetLemma(null);
              }}
              data-testid={`slash-mastered-${activeTarget.lemma}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-medium transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              ⚡ 已熟斩掉
            </button>
          </div>

          {/* Tier 1: Yanagisawa 2-choice MCQ (keep feedback visible after optimistic tier upgrade) */}
          {(activeTarget.scaffoldTier === 1 ||
            Boolean(mcqFeedbackByLemma[activeTarget.lemma])) &&
          mcqOptions.length === 2 ? (
            <div className="space-y-2">
              <div className="text-[11px] text-sky-300 flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5" />
                微阻力语境二选一 (Yanagisawa MCQ)
              </div>
              <div className="grid grid-cols-2 gap-2">
                {mcqOptions.map((opt) => {
                  const feedback = mcqFeedbackByLemma[activeTarget.lemma];
                  const isPicked = feedback?.choice === opt.choice;
                  const isDisabled = Boolean(feedback);
                  return (
                    <button
                      key={opt.choice}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => {
                        if (mcqFeedbackByLemma[activeTarget.lemma]) return;
                        setMcqFeedbackByLemma((prev) => ({
                          ...prev,
                          [activeTarget.lemma]: {
                            choice: opt.choice,
                            isCorrect: opt.isCorrect,
                          },
                        }));
                        void answerMcq(
                          effectiveCoreLang,
                          activeTarget.lemma,
                          opt.isCorrect
                        );
                      }}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors disabled:cursor-not-allowed ${
                        isPicked
                          ? opt.isCorrect
                            ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                            : "bg-rose-500/20 border-rose-400 text-rose-200"
                          : isDisabled
                          ? "bg-slate-900/60 border-slate-800 text-slate-500 opacity-60"
                          : "bg-slate-900 border-slate-700 hover:border-sky-400 text-slate-200"
                      }`}
                    >
                      {opt.choice}
                    </button>
                  );
                })}
              </div>
              {mcqFeedbackByLemma[activeTarget.lemma] && (
                <div className="rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-2 space-y-1">
                  <div className="flex items-center gap-1 font-medium">
                    <CheckCircle2
                      className={`w-3.5 h-3.5 ${
                        mcqFeedbackByLemma[activeTarget.lemma].isCorrect
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    />
                    <span>
                      {mcqFeedbackByLemma[activeTarget.lemma].isCorrect
                        ? "判断准确，记忆稳定性已提升"
                        : "已记为 Lapse，降低拐杖门槛保护记忆"}
                    </span>
                  </div>
                  <div className="text-slate-200">
                    释义：{activeTarget.inlineGloss}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="text-slate-100 font-medium">
                释义：{activeTarget.inlineGloss}
              </div>
              {activeTarget.scaffoldTier >= 2 && (
                <div className="text-[11px] text-amber-300/90">
                  已触发静默查词回退 (Lapse)，自动纳入短期强化巩固。
                </div>
              )}
            </div>
          )}

          {activeTarget.etymologyOrTransfer && (
            <div className="text-slate-300 bg-slate-900/90 rounded-lg px-2.5 py-1.5 border border-slate-800">
              词源/正迁移：{activeTarget.etymologyOrTransfer}
            </div>
          )}

          {activeTarget.falseFriendNote && (
            <div className="text-rose-200 bg-rose-950/40 rounded-lg px-2.5 py-1.5 border border-rose-500/40 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              <span>假朋友警示：{activeTarget.falseFriendNote}</span>
            </div>
          )}
        </div>
      )}

      {/* Diglot Weave Tokens (DIGLOT_WEAVE / ATOMIC_HEADLINE) */}
      {morph?.diglotTokens && morph.diglotTokens.length > 0 && (
        <div
          className="mt-2.5 pt-2 border-t border-slate-800/80 space-y-1.5"
          data-testid={`diglot-weave-${sentence.sid}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-[11px] font-mono text-sky-400">
            三语嵌合编织体 (Diglot Weave)
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {morph.diglotTokens.map((tok, idx) => (
              <button
                key={`${tok.surface}-${idx}`}
                type="button"
                onClick={(e) => handleDiglotClick(e, tok, idx)}
                className={`px-2 py-0.5 rounded-md border transition-colors ${
                  tok.lang === "zh"
                    ? "bg-slate-800/70 border-slate-700 text-slate-300"
                    : "bg-sky-500/15 border-sky-400/40 text-sky-200 hover:bg-sky-500/25"
                }`}
              >
                {tok.surface}
                {activeDiglotIdx === idx && (tok.gloss || tok.reading) && (
                  <span className="ml-1 text-[10px] text-amber-200">
                    ({tok.reading ? `${tok.reading} · ` : ""}
                    {tok.gloss})
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Sentence-level JA/DE Morphology (bunsetsuTokens, verbLego, compoundSplits, falseFriends, activated chips) */}
      {morph &&
        (morph.bunsetsuTokens?.length ||
          morph.verbLego?.length ||
          morph.compoundSplits?.length ||
          morph.falseFriends?.length ||
          morph.activatedKana?.length ||
          morph.activatedPhonemes?.length) && (
          <div
            className="mt-2.5 pt-2 border-t border-slate-800/80 space-y-2 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            {morph.bunsetsuTokens && morph.bunsetsuTokens.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {morph.bunsetsuTokens.map((tok, idx) => {
                  const showReading =
                    Boolean(tok.reading) &&
                    (furiganaMode === "show" ||
                      (furiganaMode === "auto" && !tok.hideFurigana));
                  return (
                    <span
                      key={`${tok.surface}-${idx}`}
                      className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200"
                    >
                      {showReading ? (
                        <ruby>
                          {tok.surface}
                          <rt className="text-[10px] text-sky-300">
                            {tok.reading}
                          </rt>
                        </ruby>
                      ) : (
                        tok.surface
                      )}
                    </span>
                  );
                })}
              </div>
            )}

            {morph.compoundSplits && morph.compoundSplits.length > 0 && (
              <div className="space-y-1">
                {morph.compoundSplits.map((cs, idx) => (
                  <div
                    key={`${cs.word}-${idx}`}
                    className="rounded-lg bg-slate-950/75 border border-slate-800 px-2.5 py-1.5 flex flex-wrap items-center gap-1.5"
                  >
                    <span className="font-semibold text-amber-300">
                      {cs.word}
                    </span>
                    <span className="text-slate-500">=</span>
                    <span className="font-mono text-slate-200">
                      {cs.parts.join(" | ")}
                    </span>
                    <span className="text-slate-400 ml-auto">
                      → {cs.meaningZh}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {morph.verbLego && morph.verbLego.length > 0 && (
              <div className="space-y-1">
                {morph.verbLego.map((vl, idx) => (
                  <div
                    key={`${vl.surface}-${idx}`}
                    className="rounded-lg bg-slate-950/75 border border-slate-800 px-2.5 py-1.5 flex flex-wrap items-center gap-1.5"
                  >
                    <span className="font-semibold text-amber-300">
                      {vl.surface}
                    </span>
                    <span className="text-slate-500">=</span>
                    {vl.bricks.map((b, bi) => (
                      <span
                        key={`${b}-${bi}`}
                        className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200"
                      >
                        {b}
                      </span>
                    ))}
                    <span className="text-slate-400 ml-auto">
                      → {vl.meaningZh}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {morph.falseFriends && morph.falseFriends.length > 0 && (
              <div className="space-y-1">
                {morph.falseFriends.map((ff, idx) => (
                  <div
                    key={`${ff.term}-${idx}`}
                    className="rounded-lg bg-rose-950/40 border border-rose-500/40 px-2.5 py-1.5 text-rose-200"
                  >
                    ⚠ {ff.term}：非「{ff.misleadingZh}」→ 实义「{ff.actualMeaning}」
                  </div>
                ))}
              </div>
            )}

            {morph.activatedKana && morph.activatedKana.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-400">假名:</span>
                {morph.activatedKana.map((k) => {
                  const active = unlockedKana.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => toggleKana(k)}
                      aria-pressed={active}
                      className={`px-1.5 py-0.5 rounded border text-[11px] ${
                        active
                          ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      {k}
                    </button>
                  );
                })}
              </div>
            )}

            {morph.activatedPhonemes && morph.activatedPhonemes.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-400">拼读:</span>
                {morph.activatedPhonemes.map((p) => {
                  const active = unlockedPhonemes.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => togglePhoneme(p)}
                      aria-pressed={active}
                      className={`px-1.5 py-0.5 rounded border font-mono text-[11px] ${
                        active
                          ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

      {/* Single-sentence Chinese translation reveal (auto-collapsed on scroll / paragraph / sentence switch) */}
      {isTranslationRevealed && (
        <div
          className="mt-2.5 pt-2.5 border-t border-sky-500/25 flex items-start gap-2 text-xs text-slate-200 bg-sky-950/25 rounded-lg px-2.5 py-2"
          data-testid={`sentence-translation-${sentence.sid}`}
          onClick={(e) => e.stopPropagation()}
        >
          <Languages className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
          <p className="leading-relaxed">{sentence.zhTranslation}</p>
        </div>
      )}
    </div>
  );
}
