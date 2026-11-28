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
  Bookmark,
  Check,
  CheckCircle2,
  Languages,
  Loader2,
  Plus,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import type {
  CoreLang,
  DiglotToken,
  StudySentence,
  StudyTarget,
} from "@polyglot-intel/contracts";
import type { WordLookupResult } from "@/lib/localArticleParser";
import { useAppStore } from "@/store/useAppStore";
import { formatTierLabelZh } from "./commuteLabels";
import {
  codePointLength,
  deduplicateSyntaxArcs,
  getDeterministicMcqOptions,
  segmentSentenceText,
  sliceByCodePoints,
} from "./sentenceSegmentation";
import {
  DE_PHONEME_SAMPLES,
  type FuriganaDisplayMode,
} from "./TriLingualRelayPanel";

function isPlaceholderTranslation(text: string | null | undefined): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  return (
    trimmed.startsWith("点击句子下方「译文」") ||
    trimmed.startsWith("关键词参考：") ||
    trimmed.startsWith("已保存链接")
  );
}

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
  paragraphAudioStartSec?: number;
  effectiveCoreLang: CoreLang;
  sentence: StudySentence;
  isFocused?: boolean;
  onFocusToggle?: (sid: string) => void;
  isTranslationRevealed: boolean;
  showGlobalTranslation?: boolean;
  onSetTranslationRevealed: (sid: string, reveal: boolean) => void;
  furiganaMode?: FuriganaDisplayMode;
  defaultXrayActive?: boolean;
  showPlainL2?: boolean;
  onStruggleSignal?: () => void;
  onRequestAudio?: () => void;
  onOpenStudy?: (params: {
    paragraphId: string;
    sentenceId: string;
    rawText: string;
  }) => void;
}

interface PlainToken {
  text: string;
  clickable: boolean;
}

const EN_DE_WORD_RE =
  /([A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß]+)*)/g;
const JA_WORD_RE =
  /([\u4e00-\u9fff\u3400-\u4dbf]+[\u3040-\u309f]*|[\u30a0-\u30ffー]{2,}|[A-Za-z]{2,})/g;

function tokenizePlainText(text: string, lang: CoreLang): PlainToken[] {
  if (!text) return [];
  const regex = lang === "ja" ? JA_WORD_RE : EN_DE_WORD_RE;
  const parts = text.split(regex);
  const out: PlainToken[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const chunk = parts[i];
    if (!chunk) continue;
    const isMatchedWord = i % 2 === 1;
    const clickable =
      isMatchedWord && (lang === "ja" ? chunk.length >= 1 : chunk.length >= 2);
    out.push({ text: chunk, clickable });
  }
  return out;
}

export function SentenceCard({
  articleId,
  pid,
  paragraphAudioStartSec = 0,
  effectiveCoreLang,
  sentence,
  isFocused: controlledFocused,
  onFocusToggle,
  isTranslationRevealed,
  showGlobalTranslation = false,
  onSetTranslationRevealed,
  furiganaMode = "auto",
  defaultXrayActive = false,
  showPlainL2 = false,
  onStruggleSignal,
  onRequestAudio,
  onOpenStudy,
}: SentenceCardProps) {
  const recordLookup = useAppStore((s) => s.recordLookup);
  const answerMcq = useAppStore((s) => s.answerMcq);
  const recordSelfInfer = useAppStore((s) => s.recordSelfInfer);
  const slashMastered = useAppStore((s) => s.slashMastered);
  const flagMoment = useAppStore((s) => s.flagMoment);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const speakText = useAppStore((s) => s.speakText);
  const lookupAnyWord = useAppStore((s) => s.lookupAnyWord);
  const addWordToLexicalLedger = useAppStore((s) => s.addWordToLexicalLedger);
  const translateSentence = useAppStore((s) => s.translateSentence);
  const audioPositionSec = useAppStore((s) => s.audioState.positionSec);
  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);

  const [uncontrolledFocused, setUncontrolledFocused] = useState(false);
  const isFocused = controlledFocused ?? uncontrolledFocused;

  const [isXrayActive, setIsXrayActive] = useState(defaultXrayActive);
  const [activeTargetLemma, setActiveTargetLemma] = useState<string | null>(
    null
  );
  const [activeWordLookup, setActiveWordLookup] = useState<{
    surface: string;
    loading: boolean;
    result: WordLookupResult | null;
    addedToLedger: boolean;
  } | null>(null);
  const [mcqFeedbackByLemma, setMcqFeedbackByLemma] = useState<
    Record<string, { choice: string; isCorrect: boolean }>
  >({});
  const [selfInferRevealedByLemma, setSelfInferRevealedByLemma] = useState<
    Record<string, "correct" | "wrong">
  >({});
  const [activeDiglotIdx, setActiveDiglotIdx] = useState<number | null>(null);
  const [flaggedHere, setFlaggedHere] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);

  const lookupReqIdRef = useRef(0);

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

  const needsOnlineTranslation = isPlaceholderTranslation(
    sentence.zhTranslation
  );

  const ensureSentenceTranslatedIfEmpty = useCallback(
    (mode?: "fast" | "deep") => {
      if (mode !== "deep" && !needsOnlineTranslation) {
        return;
      }
      setIsTranslating(true);
      const req =
        mode === "deep"
          ? translateSentence(articleId, pid, sentence.sid, "deep")
          : translateSentence(articleId, pid, sentence.sid);
      void req.finally(() => {
        setIsTranslating(false);
      });
    },
    [
      articleId,
      needsOnlineTranslation,
      pid,
      sentence.sid,
      translateSentence,
    ]
  );

  // Trigger silent lookup for Tier 1/2 targets when single-sentence translation is opened
  const triggerRevealTranslation = useCallback(() => {
    if (!isTranslationRevealed) {
      onStruggleSignal?.();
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
      ensureSentenceTranslatedIfEmpty();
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
    ensureSentenceTranslatedIfEmpty,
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
      ensureSentenceTranslatedIfEmpty();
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
    ensureSentenceTranslatedIfEmpty,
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

  const handleSentenceClick = () => {
    if (gestureConsumedClickRef.current) {
      gestureConsumedClickRef.current = false;
      return;
    }
    if (onFocusToggle) {
      onFocusToggle(sentence.sid);
    } else {
      setUncontrolledFocused((prev) => !prev);
    }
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
    setActiveWordLookup(null);
    const isOpening = activeTargetLemma !== target.lemma;
    setActiveTargetLemma(isOpening ? target.lemma : null);

    if (isOpening) {
      onStruggleSignal?.();
      setMcqFeedbackByLemma((prev) => {
        if (!prev[target.lemma]) return prev;
        const next = { ...prev };
        delete next[target.lemma];
        return next;
      });
    }

    if (
      isOpening &&
      target.triageRole !== "SELF_INFER" &&
      (target.scaffoldTier === 2 || target.scaffoldTier === 3)
    ) {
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

  const handleAnyWordActivate = (
    e: MouseEvent | KeyboardEvent,
    surface: string
  ) => {
    e.stopPropagation();
    setActiveTargetLemma(null);

    if (
      activeWordLookup &&
      activeWordLookup.surface.toLowerCase() === surface.toLowerCase()
    ) {
      setActiveWordLookup(null);
      return;
    }

    const reqId = ++lookupReqIdRef.current;
    setActiveWordLookup({
      surface,
      loading: true,
      result: null,
      addedToLedger: false,
    });

    void lookupAnyWord(surface, effectiveCoreLang)
      .then((res) => {
        if (lookupReqIdRef.current !== reqId) return;
        setActiveWordLookup({
          surface,
          loading: false,
          result: res,
          addedToLedger: res.inLedger,
        });
      })
      .catch(() => {
        if (lookupReqIdRef.current !== reqId) return;
        setActiveWordLookup({
          surface,
          loading: false,
          result: {
            word: surface,
            lemma: surface,
            lang: effectiveCoreLang,
            zhGloss: `暂未查到「${surface}」的词典释义，可加入生词本稍后复习`,
            inLedger: false,
            source: "heuristic",
          },
          addedToLedger: false,
        });
      });
  };

  const handleDiglotClick = (
    e: MouseEvent,
    tok: DiglotToken,
    idx: number
  ) => {
    e.stopPropagation();
    setActiveDiglotIdx((prev) => (prev === idx ? null : idx));
    if (tok.lang !== "zh") {
      void speakText(tok.surface, tok.lang);
      void recordLookup(tok.lang, tok.surface, tok.surface, {
        articleId,
        pid,
      });
    }
  };

  const handleFlagSentence = async (e: MouseEvent) => {
    e.stopPropagation();
    await flagMoment({
      articleId,
      paragraphId: pid,
      sentenceId: sentence.sid,
      selectedText: sentence.rawText.slice(0, 140),
      audioSec: audioPositionSec,
      trackHint: "both",
    });
    setFlaggedHere(true);
  };

  const mcqOptions = useMemo(
    () =>
      activeTarget
        ? getDeterministicMcqOptions(activeTarget, sentence.sid)
        : [],
    [activeTarget, sentence.sid]
  );

  const morph = sentence.jaDeMorphology;
  const showTranslation = isTranslationRevealed || showGlobalTranslation;
  const hasSentenceMorph = Boolean(
    morph &&
      (morph.bunsetsuTokens?.length ||
        morph.verbLego?.length ||
        morph.compoundSplits?.length ||
        morph.falseFriends?.length ||
        morph.activatedKana?.length ||
        morph.activatedPhonemes?.length)
  );
  const sentenceStartSec = Number.isFinite(sentence.audioStartSec)
    ? sentence.audioStartSec
    : paragraphAudioStartSec;

  return (
    <div
      className={`rounded-xl transition-colors cursor-pointer ${
        isFocused
          ? "bg-[var(--highlight-bg)]/45 px-3 -mx-3 py-2"
          : "hover:bg-[var(--bg-subtle)]/40 px-1.5 -mx-1.5 py-0.5"
      }`}
      data-testid={`sentence-card-${sentence.sid}`}
      data-focused={isFocused ? "true" : "false"}
      data-xray-active={isXrayActive ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={clearLongPressTimer}
      onPointerLeave={clearLongPressTimer}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={handleSentenceClick}
    >
      {/* German Satzklammer / SyntaxArc SVG above sentence when syntax view is active */}
      {isXrayActive && arcCoords.length > 0 && (
        <div className="mb-1" data-testid="satzklammer-arc-container">
          <svg
            data-testid="satzklammer-svg"
            viewBox={`0 0 ${svgWidth} 34`}
            className="w-full h-8 overflow-visible"
            aria-label="句法成分连接弧线"
          >
            {arcCoords.map((coord, idx) => {
              const midX = (coord.x1 + coord.x2) / 2;
              const stroke =
                coord.kind === "satzklammer"
                  ? "var(--highlight-ink)"
                  : "var(--accent)";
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

      {/* Continuous book-like prose sentence with subtle LingQ underlines + any-word lookup */}
      <div
        ref={textWrapperRef}
        className="text-[var(--text-primary)] tracking-[0.005em] select-text"
        style={{
          fontSize: "var(--reader-font-size, 17px)",
          lineHeight:
            effectiveCoreLang === "ja"
              ? 1.85
              : "var(--reader-line-height, 1.8)",
        }}
        data-testid={`sentence-raw-${sentence.sid}`}
      >
        {segments.map((seg) => {
          const xrayClasses: string[] = [];
          if (isXrayActive) {
            if (seg.isSubject) {
              xrayClasses.push("font-semibold text-[var(--accent)]");
            }
            if (seg.isVerb || seg.isSatzklammerAux || seg.isSatzklammerVerb) {
              xrayClasses.push("font-semibold text-[var(--highlight-ink)]");
            }
            if (seg.isObject) {
              xrayClasses.push("font-medium text-[var(--success)]");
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
            const plainTokens = tokenizePlainText(seg.text, effectiveCoreLang);
            return (
              <span
                key={`${seg.start}-${seg.end}`}
                data-arc-from={
                  seg.fromArcIds.length > 0
                    ? seg.fromArcIds.join(" ")
                    : undefined
                }
                data-arc-to={
                  seg.toArcIds.length > 0 ? seg.toArcIds.join(" ") : undefined
                }
                className={xrayClasses.join(" ") || undefined}
              >
                {plainTokens.map((tok, tokIdx) =>
                  tok.clickable ? (
                    <span
                      key={`${seg.start}-${tokIdx}`}
                      role="button"
                      tabIndex={0}
                      data-any-word={tok.text}
                      onClick={(e) => handleAnyWordActivate(e, tok.text)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleAnyWordActivate(e, tok.text);
                        }
                      }}
                      className="cursor-pointer rounded-sm hover:bg-[var(--bg-subtle)] hover:text-[var(--accent)] transition-colors"
                    >
                      {tok.text}
                    </span>
                  ) : (
                    <span key={`${seg.start}-${tokIdx}`}>{tok.text}</span>
                  )
                )}
              </span>
            );
          }

          const t = seg.target;
          let tierClasses = "";
          if (t.scaffoldTier === 0) {
            tierClasses =
              "underline decoration-dotted decoration-[var(--highlight-ink)] decoration-2 underline-offset-4 bg-[var(--highlight-bg)]/50 hover:bg-[var(--highlight-bg)] rounded-sm px-0.5 transition-colors";
          } else if (t.scaffoldTier === 1) {
            tierClasses =
              "underline decoration-[var(--accent)]/60 decoration-[1.5px] underline-offset-4 hover:bg-[var(--accent-soft)] rounded-sm transition-colors";
          } else if (t.scaffoldTier === 2) {
            tierClasses =
              "bg-amber-400/12 hover:bg-[var(--highlight-bg)]/50 rounded-sm px-0.5 transition-colors";
          } else {
            // Tier 3: completely clean plain text
            tierClasses = "";
          }

          const combinedClass = [...xrayClasses, tierClasses, "cursor-pointer"]
            .filter(Boolean)
            .join(" ");

          return (
            <span
              key={`${seg.start}-${seg.end}`}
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
          );
        })}
      </div>

      {/* Compact inline micro-strip shown ONLY when sentence is tapped/focused */}
      {isFocused && (
        <div
          className="mt-2.5 flex flex-wrap items-center gap-1.5"
          data-testid={`sentence-actions-${sentence.sid}`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => triggerRevealTranslation()}
            aria-expanded={isTranslationRevealed}
            data-testid={`toggle-translation-${sentence.sid}`}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              isTranslationRevealed
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Languages className="w-3.5 h-3.5" />
            译文
          </button>

          <button
            type="button"
            onClick={() => setIsXrayActive((prev) => !prev)}
            aria-pressed={isXrayActive}
            data-testid={`toggle-xray-${sentence.sid}`}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              isXrayActive
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            句法
          </button>

          {onOpenStudy && (
            <button
              type="button"
              onClick={() =>
                onOpenStudy({
                  paragraphId: pid,
                  sentenceId: sentence.sid,
                  rawText: sentence.rawText,
                })
              }
              data-testid={`study-sentence-${sentence.sid}`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--accent)] hover:border-[var(--accent-border)] transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              精讲
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onRequestAudio?.();
              void playArticleParagraph(articleId, pid, sentenceStartSec);
            }}
            data-testid={`play-sentence-${sentence.sid}`}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--accent)] transition-colors cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            朗读
          </button>

          <button
            type="button"
            onClick={(e) => void handleFlagSentence(e)}
            data-testid={`flag-sentence-${sentence.sid}`}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              flaggedHere
                ? "bg-[var(--highlight-bg)] text-[var(--highlight-ink)] border border-[var(--highlight-border)]"
                : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--highlight-ink)]"
            }`}
          >
            {flaggedHere ? (
              <>
                <Check className="w-3.5 h-3.5" />
                已标记
              </>
            ) : (
              <>
                <Bookmark className="w-3.5 h-3.5" />
                标记
              </>
            )}
          </button>
        </div>
      )}

      {/* Lightweight Word Popover for Pre-Annotated Target */}
      {activeTarget && (
        <div
          className="mt-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-md)] space-y-3 text-sm"
          data-testid={`target-popover-${activeTarget.lemma}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-base font-semibold text-[var(--text-primary)] truncate">
                {activeTarget.lemma}
              </span>
              <button
                type="button"
                onClick={() =>
                  void speakText(activeTarget.lemma, effectiveCoreLang)
                }
                data-testid="popover-speak-word-btn"
                aria-label={`朗读 ${activeTarget.lemma}`}
                className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--accent)] bg-[var(--accent-soft)] hover:opacity-90 transition-opacity cursor-pointer shrink-0"
              >
                <Volume2 className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)] shrink-0">
                {formatTierLabelZh(activeTarget.scaffoldTier)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  void slashMastered(effectiveCoreLang, activeTarget.lemma);
                  setActiveTargetLemma(null);
                }}
                data-testid={`slash-mastered-${activeTarget.lemma}`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--success-soft)] hover:opacity-90 border border-[var(--success-border)] text-[var(--success)] text-xs font-medium transition-opacity cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                已掌握
              </button>
              <button
                type="button"
                onClick={() => setActiveTargetLemma(null)}
                aria-label="关闭释义"
                className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* SELF_INFER guess-first card OR Tier 1 MCQ OR direct gloss */}
          {activeTarget.triageRole === "SELF_INFER" &&
          activeTarget.inferHint &&
          !selfInferRevealedByLemma[activeTarget.lemma] ? (
            <div
              data-testid={`self-infer-box-${activeTarget.lemma}`}
              className="rounded-xl bg-[var(--accent-soft)]/55 border border-[var(--accent-border)] p-3 space-y-2.5"
            >
              <div className="text-[11px] font-semibold text-[var(--accent)]">
                先结合语境猜一猜（猜对记忆更牢固）
              </div>
              <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                {activeTarget.inferHint}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid={`self-infer-correct-${activeTarget.lemma}`}
                  onClick={() => {
                    setSelfInferRevealedByLemma((prev) => ({
                      ...prev,
                      [activeTarget.lemma]: "correct",
                    }));
                    void recordSelfInfer(
                      effectiveCoreLang,
                      activeTarget.lemma,
                      true
                    );
                  }}
                  className="px-3 py-1.5 rounded-full bg-[var(--success-soft)] border border-[var(--success-border)] text-[var(--success)] text-xs font-medium cursor-pointer"
                >
                  我想到了 · 核对释义
                </button>
                <button
                  type="button"
                  data-testid={`self-infer-reveal-${activeTarget.lemma}`}
                  onClick={() => {
                    setSelfInferRevealedByLemma((prev) => ({
                      ...prev,
                      [activeTarget.lemma]: "wrong",
                    }));
                    void recordSelfInfer(
                      effectiveCoreLang,
                      activeTarget.lemma,
                      false
                    );
                  }}
                  className="px-3 py-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs font-medium cursor-pointer"
                >
                  直接看释义
                </button>
              </div>
            </div>
          ) : (activeTarget.scaffoldTier === 1 ||
            Boolean(mcqFeedbackByLemma[activeTarget.lemma])) &&
          mcqOptions.length === 2 ? (
            <div className="space-y-2.5">
              <div className="text-xs text-[var(--text-tertiary)]">
                选出正确含义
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
                      className={`min-h-[40px] px-3 py-2 rounded-xl border text-[13px] font-medium text-left transition-colors cursor-pointer disabled:cursor-not-allowed ${
                        isPicked
                          ? opt.isCorrect
                            ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                            : "bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]"
                          : isDisabled
                          ? "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-tertiary)] opacity-60"
                          : "bg-[var(--bg-subtle)]/70 border-[var(--border-subtle)] hover:border-[var(--accent)] text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.choice}
                    </button>
                  );
                })}
              </div>

              {mcqFeedbackByLemma[activeTarget.lemma] && (
                <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 space-y-1 text-xs">
                  <div className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 ${
                        mcqFeedbackByLemma[activeTarget.lemma].isCorrect
                          ? "text-[var(--success)]"
                          : "text-[var(--danger)]"
                      }`}
                    />
                    <span
                      className={
                        mcqFeedbackByLemma[activeTarget.lemma].isCorrect
                          ? "text-[var(--success)]"
                          : "text-[var(--danger)]"
                      }
                    >
                      {mcqFeedbackByLemma[activeTarget.lemma].isCorrect
                        ? "答对了，已记录"
                        : "答错了，稍后会再复习"}
                    </span>
                  </div>
                  <div className="text-[var(--text-primary)] text-[13px]">
                    释义：{activeTarget.inlineGloss}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              <div className="text-[15px] font-medium text-[var(--text-primary)]">
                {activeTarget.inlineGloss}
              </div>
              {activeTarget.scaffoldTier >= 2 && (
                <div className="text-xs text-[var(--text-tertiary)]">
                  已加入生词复习
                </div>
              )}
            </div>
          )}

          {activeTarget.etymologyOrTransfer && (
            <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] leading-relaxed">
              助记：{activeTarget.etymologyOrTransfer}
            </div>
          )}

          {activeTarget.falseFriendNote && (
            <div className="rounded-xl bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs text-[var(--danger)] flex items-start gap-1.5 leading-relaxed">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>易混词：{activeTarget.falseFriendNote}</span>
            </div>
          )}
        </div>
      )}

      {/* Lightweight Word Popover for Any Tapped Word */}
      {activeWordLookup && !activeTarget && (
        <div
          className="mt-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-md)] space-y-3 text-sm"
          data-testid="any-word-popover"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center flex-wrap gap-2 min-w-0">
              <span className="text-base font-semibold text-[var(--text-primary)]">
                {activeWordLookup.result?.lemma || activeWordLookup.surface}
              </span>
              {(activeWordLookup.result?.phonetic ||
                activeWordLookup.result?.reading) && (
                <span className="text-xs text-[var(--text-tertiary)]">
                  {activeWordLookup.result.phonetic ||
                    activeWordLookup.result.reading}
                </span>
              )}
              {activeWordLookup.result?.partOfSpeech && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
                  {activeWordLookup.result.partOfSpeech}
                </span>
              )}
              <button
                type="button"
                onClick={() =>
                  void speakText(
                    activeWordLookup.result?.lemma || activeWordLookup.surface,
                    effectiveCoreLang
                  )
                }
                data-testid="popover-speak-word-btn"
                aria-label={`朗读 ${activeWordLookup.surface}`}
                className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--accent)] bg-[var(--accent-soft)] hover:opacity-90 transition-opacity cursor-pointer shrink-0"
              >
                <Volume2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!activeWordLookup.loading && activeWordLookup.result && (
                activeWordLookup.addedToLedger ? (
                  <button
                    type="button"
                    onClick={() => {
                      void slashMastered(
                        effectiveCoreLang,
                        activeWordLookup.result!.lemma
                      );
                      setActiveWordLookup(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--success-soft)] border border-[var(--success-border)] text-[var(--success)] text-xs font-medium cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    已掌握
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="add-word-ledger-btn"
                    onClick={() => {
                      const res = activeWordLookup.result!;
                      void addWordToLexicalLedger({
                        lang: effectiveCoreLang,
                        lemma: res.lemma,
                        surfaceForm: activeWordLookup.surface,
                        meaningZh: res.zhGloss,
                        phonetic: res.phonetic ?? res.reading,
                      });
                      setActiveWordLookup((prev) =>
                        prev ? { ...prev, addedToLedger: true } : null
                      );
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] hover:opacity-90 border border-[var(--accent-border)] text-[var(--accent)] text-xs font-medium transition-opacity cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    加入生词本
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setActiveWordLookup(null)}
                aria-label="关闭释义"
                className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {activeWordLookup.loading ? (
            <div className="flex items-center gap-2 text-xs text-[var(--text-tertiary)] py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>正在查询释义...</span>
            </div>
          ) : (
            activeWordLookup.result && (
              <div className="space-y-2">
                <div className="text-[15px] font-medium text-[var(--text-primary)]">
                  {activeWordLookup.result.zhGloss}
                </div>
                {activeWordLookup.result.enDef && (
                  <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {activeWordLookup.result.enDef}
                  </div>
                )}
                {activeWordLookup.result.etymologyOrTransfer && (
                  <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] leading-relaxed">
                    助记：{activeWordLookup.result.etymologyOrTransfer}
                  </div>
                )}
                {activeWordLookup.result.falseFriendNote && (
                  <div className="rounded-xl bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs text-[var(--danger)] flex items-start gap-1.5 leading-relaxed">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>易混词：{activeWordLookup.result.falseFriendNote}</span>
                  </div>
                )}
                {activeWordLookup.addedToLedger && (
                  <div className="text-xs text-[var(--success)]">
                    已加入生词本复习计划
                  </div>
                )}
              </div>
            )
          )}
        </div>
      )}

      {/* Diglot Weave Chips */}
      {morph?.diglotTokens && morph.diglotTokens.length > 0 && (
        <div
          className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] space-y-2"
          data-testid={`diglot-weave-${sentence.sid}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-xs text-[var(--text-tertiary)]">双语混读</div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {morph.diglotTokens.map((tok, idx) => (
              <button
                key={`${tok.surface}-${idx}`}
                type="button"
                onClick={(e) => handleDiglotClick(e, tok, idx)}
                className={`px-2.5 py-1 rounded-lg border transition-colors cursor-pointer ${
                  tok.lang === "zh"
                    ? "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                    : "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] hover:opacity-90"
                }`}
              >
                {tok.surface}
                {activeDiglotIdx === idx && (tok.gloss || tok.reading) && (
                  <span className="ml-1 text-[11px] text-[var(--text-secondary)]">
                    ({tok.reading ? `${tok.reading} · ` : ""}
                    {tok.gloss})
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Sentence-level JA/DE Morphology (revealed cleanly on sentence tap or syntax view) */}
      {hasSentenceMorph && (isFocused || isXrayActive) && morph && (
        <div
          className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] space-y-2 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          {morph.bunsetsuTokens && morph.bunsetsuTokens.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {morph.bunsetsuTokens.map((tok, idx) => {
                const showReading =
                  Boolean(tok.reading) &&
                  (furiganaMode === "show" ||
                    (furiganaMode === "auto" && !tok.hideFurigana));
                return (
                  <button
                    key={`${tok.surface}-${idx}`}
                    type="button"
                    onClick={() => void speakText(tok.surface, "ja")}
                    className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] text-[var(--text-primary)] cursor-pointer transition-colors"
                  >
                    {showReading ? (
                      <ruby>
                        {tok.surface}
                        <rt className="text-[10px] text-[var(--accent)]">
                          {tok.reading}
                        </rt>
                      </ruby>
                    ) : (
                      tok.surface
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {morph.compoundSplits && morph.compoundSplits.length > 0 && (
            <div className="space-y-1.5">
              {morph.compoundSplits.map((cs, idx) => (
                <div
                  key={`${cs.word}-${idx}`}
                  className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 flex flex-wrap items-center gap-1.5"
                >
                  <button
                    type="button"
                    onClick={() => void speakText(cs.word, "de")}
                    className="font-semibold text-[var(--highlight-ink)] hover:underline cursor-pointer"
                  >
                    {cs.word}
                  </button>
                  <span className="text-[var(--text-tertiary)]">=</span>
                  <span className="text-[var(--text-primary)]">
                    {cs.parts.join(" · ")}
                  </span>
                  <span className="text-[var(--text-secondary)] ml-auto">
                    → {cs.meaningZh}
                  </span>
                </div>
              ))}
            </div>
          )}

          {morph.verbLego && morph.verbLego.length > 0 && (
            <div className="space-y-1.5">
              {morph.verbLego.map((vl, idx) => (
                <div
                  key={`${vl.surface}-${idx}`}
                  className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 flex flex-wrap items-center gap-1.5"
                >
                  <span className="font-semibold text-[var(--highlight-ink)]">
                    {vl.surface}
                  </span>
                  <span className="text-[var(--text-tertiary)]">=</span>
                  {vl.bricks.map((b, bi) => (
                    <span
                      key={`${b}-${bi}`}
                      className="px-1.5 py-0.5 rounded bg-[var(--highlight-bg)] text-[var(--highlight-ink)]"
                    >
                      {b}
                    </span>
                  ))}
                  <span className="text-[var(--text-secondary)] ml-auto">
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
                  className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-1.5 text-[var(--danger)]"
                >
                  易混词：{ff.term} 并非「{ff.misleadingZh}」→ 实义「
                  {ff.actualMeaning}」
                </div>
              ))}
            </div>
          )}

          {morph.activatedKana && morph.activatedKana.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[var(--text-tertiary)]">涉及假名：</span>
              {morph.activatedKana.map((k) => {
                const active = unlockedKana.includes(k);
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      toggleKana(k);
                      void speakText(k, "ja");
                    }}
                    aria-pressed={active}
                    className={`px-2 py-0.5 rounded-md border text-xs cursor-pointer ${
                      active
                        ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                        : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {k}
                  </button>
                );
              })}
            </div>
          )}

          {morph.activatedPhonemes && morph.activatedPhonemes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[var(--text-tertiary)]">涉及发音：</span>
              {morph.activatedPhonemes.map((p) => {
                const active = unlockedPhonemes.includes(p);
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      togglePhoneme(p);
                      void speakText(DE_PHONEME_SAMPLES[p] ?? p, "de");
                    }}
                    aria-pressed={active}
                    className={`px-2 py-0.5 rounded-md border text-xs cursor-pointer ${
                      active
                        ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                        : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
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

      {/* Plain L2 Paraphrase lifeline when enabled */}
      {showPlainL2 && sentence.plainL2Paraphrase && (
        <div
          data-testid={`sentence-plain-l2-${sentence.sid}`}
          onClick={(e) => e.stopPropagation()}
          className="mt-2 rounded-xl bg-[var(--highlight-bg)]/55 border border-[var(--highlight-border)] px-3 py-2 text-xs leading-relaxed text-[var(--highlight-ink)]"
        >
          <span className="font-semibold mr-1.5">简明外语：</span>
          <span>{sentence.plainL2Paraphrase}</span>
        </div>
      )}

      {/* Calm Chinese Translation (single-sentence tap/gesture or full bilingual toggle) */}
      {showTranslation && (
        <div
          className="mt-2 pl-3 border-l-2 border-[var(--border-strong)] text-[15px] leading-[1.75] text-[var(--text-secondary)] flex items-baseline justify-between gap-2"
          data-testid={`sentence-translation-${sentence.sid}`}
          onClick={(e) => e.stopPropagation()}
        >
          <span>
            {isTranslating
              ? "正在生成中文译文..."
              : sentence.zhTranslation?.trim()
              ? sentence.zhTranslation
              : "暂未获取中文译文，联网后轻点译文可自动翻译"}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {needsOnlineTranslation && !isTranslating && (
              <button
                type="button"
                onClick={() => ensureSentenceTranslatedIfEmpty("fast")}
                data-testid={`translate-sentence-btn-${sentence.sid}`}
                className="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
              >
                翻译
              </button>
            )}
            {!isTranslating && (
              <button
                type="button"
                onClick={() => ensureSentenceTranslatedIfEmpty("deep")}
                data-testid={`deep-translate-btn-${sentence.sid}`}
                className="text-[11px] text-[var(--text-tertiary)] hover:text-[var(--accent)] cursor-pointer"
              >
                精译
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
