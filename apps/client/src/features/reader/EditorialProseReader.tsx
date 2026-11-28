import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ChevronRight,
  ChevronUp,
  Headphones,
  Scissors,
  Sparkles,
} from "lucide-react";
import type {
  CoreLang,
  LookupWordResponse,
  StudyBundle,
  StudyParagraph,
  StudySentence,
} from "@polyglot-intel/contracts";
import { sanitizeSvgFormula } from "@/features/commute/sentenceSegmentation";
import {
  MiniAudioPill,
  MiniAudioTopDot,
  type AudioListeningMode,
} from "@/features/commute/MiniAudioPill";
import { ArticleOverviewSheet } from "./ArticleOverviewSheet";
import { FullTranslationView } from "./FullTranslationView";
import { ReadingLayerPill, type ReadingLayer } from "./ReadingLayerPill";
import { WordContextSheet } from "./WordContextSheet";
import {
  findAdjacentWordTokenIndex,
  getParagraphCohesiveTranslation,
  getSentenceTokens,
  isPlaceholderTranslation,
  mergeLookupResponseIntoEntry,
  resolveEffectiveLang,
  resolveTokenFamiliarity,
  resolveWordFromBundle,
  type LangCode,
  type WordFamiliarity,
  type WordSheetEntry,
} from "./wordLookupHelper";

export interface EditorialReaderAudioProps {
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  playbackRate: number;
  activeParagraphId?: string | null;
  activeSentenceId?: string | null;
  isAbLoopActive?: boolean;
  listeningMode?: AudioListeningMode;
  isRecordingMemo?: boolean;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onPrevSentence?: () => void;
  onNextSentence?: () => void;
  onSkipBackward?: (sec?: number) => void;
  onSkipForward?: (sec?: number) => void;
  onPlaybackRateChange: (rate: number) => void;
  onToggleAbLoop: () => void;
  onListeningModeChange?: (mode: AudioListeningMode) => void;
  onOpenBlindMode?: () => void;
  onFlagSentence?: () => void;
  onToggleVoiceMemo?: () => void;
}

export interface EditorialProseReaderProps {
  bundle: StudyBundle;
  readingLayer?: ReadingLayer;
  defaultLayer?: ReadingLayer;
  onReadingLayerChange?: (layer: ReadingLayer) => void;
  familiarityByLemma?: Record<string, WordFamiliarity>;
  savedCollocations?: string[];
  showUnderlines?: boolean;
  furiganaMode?: "auto" | "show" | "hide";
  isOnline?: boolean;
  onLookupWordOnline?: (
    entry: WordSheetEntry
  ) => Promise<LookupWordResponse | null>;
  onWordSelect?: (entry: WordSheetEntry) => void;
  onSpeakText?: (text: string, lang: CoreLang) => void;
  onAddToReview?: (entry: WordSheetEntry) => void;
  onMarkMastered?: (entry: WordSheetEntry) => void;
  onSaveCollocation?: (entry: WordSheetEntry) => void;
  onBack?: () => void;
  audio?: EditorialReaderAudioProps;
  audioDockOpen?: boolean;
  onAudioDockOpenChange?: (open: boolean) => void;
  headerActions?: ReactNode;
  className?: string;
}

interface ActiveSelection {
  pid: string;
  sid: string;
  startIdx: number;
  endIdx: number;
}

interface EditorialParagraphProps {
  paragraph: StudyParagraph;
  lang: LangCode;
  layer: ReadingLayer;
  showUnderlines: boolean;
  furiganaMode: "auto" | "show" | "hide";
  familiarityByLemma?: Record<string, WordFamiliarity>;
  /** Only non-null when this specific paragraph contains the active audio sentence */
  activeAudioSid: string | null;
  /** Only non-null when this specific paragraph contains the selected word/phrase */
  selectedSid: string | null;
  selectedStartIdx: number;
  selectedEndIdx: number;
  /** Pipe-delimited expanded sentence IDs within THIS paragraph (stable primitive for React.memo) */
  expandedSidsKey: string;
  isJumpHighlighted: boolean;
  onToggleSentenceExpand: (sid: string) => void;
}

const HAS_KANJI_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

function hasDeepBreakdownContent(s: StudySentence): boolean {
  const hasChunks = Array.isArray(s.clauseChunks) && s.clauseChunks.length > 0;
  const hasLiteral = Boolean(s.literalGlossZh?.trim());
  const hasDiscourse = Boolean(s.discourseNoteZh?.trim());
  const hasMorph = Boolean(
    s.jaDeMorphology &&
      ((s.jaDeMorphology.bunsetsuTokens?.length ?? 0) > 0 ||
        (s.jaDeMorphology.verbLego?.length ?? 0) > 0 ||
        (s.jaDeMorphology.compoundSplits?.length ?? 0) > 0 ||
        (s.jaDeMorphology.falseFriends?.length ?? 0) > 0 ||
        Boolean(s.jaDeMorphology.satzklammerArc))
  );
  const hasZh = !isPlaceholderTranslation(s.zhTranslation);
  return hasChunks || hasLiteral || hasDiscourse || hasMorph || hasZh;
}

function getFamiliarityClass(fam: WordFamiliarity, clickable: boolean): string {
  if (!clickable) return "";
  switch (fam) {
    case "unknown":
      return "tok-unknown";
    case "learning":
      return "tok-learning";
    case "mastered":
      return "tok-mastered";
    default:
      return "tok-interactive";
  }
}

/**
 * Memoized paragraph renderer: 250ms audio playback updates ONLY re-render
 * the previous and newly active paragraphs — zero work for the rest of the article!
 */
const EditorialParagraph = memo(function EditorialParagraph({
  paragraph,
  lang,
  layer,
  showUnderlines,
  furiganaMode,
  familiarityByLemma,
  activeAudioSid,
  selectedSid,
  selectedStartIdx,
  selectedEndIdx,
  expandedSidsKey,
  isJumpHighlighted,
  onToggleSentenceExpand,
}: EditorialParagraphProps) {
  const tokenizedSentences = useMemo(
    () =>
      paragraph.sentences.map((sentence) => ({
        sentence,
        tokens: getSentenceTokens(sentence, lang),
      })),
    [paragraph.sentences, lang]
  );

  const cohesiveZh = useMemo(
    () => getParagraphCohesiveTranslation(paragraph),
    [paragraph]
  );

  const expandedSidSet = useMemo(
    () => new Set(expandedSidsKey ? expandedSidsKey.split("|") : []),
    [expandedSidsKey]
  );

  const expandedSentences = useMemo(
    () => paragraph.sentences.filter((s) => expandedSidSet.has(s.sid)),
    [paragraph.sentences, expandedSidSet]
  );

  const isJapanese = lang === "ja";

  return (
    <section
      data-pid={paragraph.pid}
      data-testid={`editorial-para-${paragraph.pid}`}
      className={`editorial-paragraph-block ${
        isJumpHighlighted ? "para-jump-flash" : ""
      }`}
    >
      {/* True continuous <p> editorial prose — ZERO SentenceCard stacks, ZERO per-word listeners */}
      <p
        lang={lang}
        data-testid={`editorial-p-${paragraph.pid}`}
        className="m-0 text-[var(--text-primary)]"
      >
        {tokenizedSentences.map(({ sentence, tokens }, sIdx) => {
          const isAudioActive = activeAudioSid === sentence.sid;
          const isSentSelected = selectedSid === sentence.sid;
          const isSentExpanded = expandedSidSet.has(sentence.sid);
          const showDeepChip =
            layer === "deep" && hasDeepBreakdownContent(sentence);

          return (
            <span
              key={sentence.sid}
              data-sid={sentence.sid}
              className={isAudioActive ? "sent-audio-active" : undefined}
            >
              {tokens.map((tok) => {
                const isSelected =
                  isSentSelected &&
                  tok.idx >= selectedStartIdx &&
                  tok.idx <= selectedEndIdx;

                if (!tok.clickable && !isSelected) {
                  return <span key={tok.idx}>{tok.surface}</span>;
                }

                const familiarity = resolveTokenFamiliarity({
                  token: tok,
                  sentence,
                  familiarityByLemma,
                  showUnderlines,
                });

                const famClass = getFamiliarityClass(familiarity, tok.clickable);
                const cls = isSelected
                  ? `${famClass} tok-selected`.trim()
                  : famClass;

                const showRuby =
                  isJapanese &&
                  furiganaMode !== "hide" &&
                  Boolean(tok.reading) &&
                  tok.reading !== tok.surface &&
                  HAS_KANJI_RE.test(tok.surface);

                return (
                  <span
                    key={tok.idx}
                    data-pid={paragraph.pid}
                    data-sid={sentence.sid}
                    data-tidx={tok.idx}
                    className={cls || undefined}
                  >
                    {showRuby ? (
                      <ruby>
                        {tok.surface}
                        <rt>{tok.reading}</rt>
                      </ruby>
                    ) : (
                      tok.surface
                    )}
                  </span>
                );
              })}

              {showDeepChip && (
                <button
                  type="button"
                  data-deep-toggle-sid={sentence.sid}
                  data-testid={`deep-expand-chip-${sentence.sid}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSentenceExpand(sentence.sid);
                  }}
                  aria-expanded={isSentExpanded}
                  className={`inline-flex items-center gap-0.5 align-middle ml-1 px-1.5 py-0.5 rounded-full text-[11px] font-sans font-medium border transition-colors cursor-pointer ${
                    isSentExpanded
                      ? "bg-[var(--sem-lang-solid)] border-[var(--sem-lang-solid)] text-[var(--text-inverse)]"
                      : "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--sem-lang-ink)] hover:border-[var(--sem-lang-border)]"
                  }`}
                >
                  <Scissors className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>{isSentExpanded ? "收起" : "拆句"}</span>
                </button>
              )}

              {/* Natural inter-sentence space for space-delimited scripts */}
              {sIdx < tokenizedSentences.length - 1 && !isJapanese ? " " : null}
            </span>
          );
        })}
      </p>

      {/* L1 Bilingual Cohesive Paragraph Translation Block */}
      {layer === "bilingual" && cohesiveZh && (
        <div
          lang="zh-Hans"
          data-testid={`para-bilingual-${paragraph.pid}`}
          className="prose-bilingual-zh"
        >
          {cohesiveZh}
        </div>
      )}

      {/* L2 / On-Demand Sentence Deconstruction Cards (never collapsed by scroll!) */}
      {expandedSentences.length > 0 && (
        <div className="mt-3 space-y-2.5" lang="zh-Hans">
          {expandedSentences.map((sent) => {
            const chunks = sent.clauseChunks ?? [];
            const morph = sent.jaDeMorphology;
            const hasZh = !isPlaceholderTranslation(sent.zhTranslation);

            return (
              <div
                key={sent.sid}
                data-testid={`sentence-breakdown-${sent.sid}`}
                className="rounded-xl bg-[var(--bg-surface)] border border-[var(--sem-lang-border)] p-3.5 shadow-[var(--shadow-xs)] space-y-2.5 text-[13px]"
                style={{ fontFamily: "var(--font-sans-zh)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--sem-lang-ink)]">
                    <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>长难句精读拆解</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleSentenceExpand(sent.sid)}
                    data-testid={`sentence-breakdown-close-${sent.sid}`}
                    className="inline-flex items-center gap-0.5 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <span>收起</span>
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                {hasZh && (
                  <p className="text-[14px] leading-relaxed text-[var(--text-primary)] font-medium">
                    {sent.zhTranslation}
                  </p>
                )}

                {sent.literalGlossZh && (
                  <p
                    data-testid={`sentence-literal-${sent.sid}`}
                    className="text-xs leading-relaxed text-[var(--text-secondary)] bg-[var(--bg-subtle)]/70 rounded-lg px-2.5 py-1.5"
                  >
                    <span className="font-semibold text-[var(--text-tertiary)]">
                      直译语序：
                    </span>
                    {sent.literalGlossZh}
                  </p>
                )}

                {chunks.length > 0 && (
                  <div
                    data-testid={`sentence-chunks-${sent.sid}`}
                    className="space-y-1.5"
                  >
                    {chunks.map((chunk, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-2 space-y-1"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                          <span className="text-[13px] font-medium text-[var(--text-primary)]">
                            {chunk.text}
                          </span>
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)]">
                            {chunk.roleZh}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)]">
                          {chunk.glossZh}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {sent.discourseNoteZh && (
                  <p
                    data-testid={`sentence-discourse-${sent.sid}`}
                    className="text-xs leading-relaxed text-[var(--text-secondary)] border-l-2 border-[var(--sem-lang-border)] pl-2.5"
                  >
                    <span className="font-semibold text-[var(--sem-lang-ink)]">
                      语篇逻辑：
                    </span>
                    {sent.discourseNoteZh}
                  </p>
                )}

                {/* JA / DE Clean Morphological Breakdown */}
                {morph && (
                  <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                    {morph.bunsetsuTokens && morph.bunsetsuTokens.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {morph.bunsetsuTokens.map((bt, i) => (
                          <span
                            key={i}
                            className="inline-flex items-baseline gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                          >
                            <span className="font-semibold">{bt.surface}</span>
                            {bt.reading && !bt.hideFurigana && (
                              <span className="text-[10px] text-[var(--text-tertiary)]">
                                ({bt.reading})
                              </span>
                            )}
                            {bt.gloss && (
                              <span className="text-[var(--sem-lang-ink)]">
                                {bt.gloss}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}

                    {morph.compoundSplits && morph.compoundSplits.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {morph.compoundSplits.map((cs, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                          >
                            <span className="font-semibold">
                              {cs.parts.join(" + ")}
                            </span>
                            <span className="text-[var(--text-tertiary)]">
                              = {cs.meaningZh}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}

                    {morph.satzklammerArc && (
                      <div className="text-[11px] text-[var(--sem-lang-ink)] bg-[var(--sem-lang-soft)]/50 rounded-md px-2 py-1">
                        德语框型结构：{morph.satzklammerArc.label}
                      </div>
                    )}

                    {morph.verbLego && morph.verbLego.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {morph.verbLego.map((vl, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                          >
                            <span className="font-semibold">
                              {vl.bricks.join(" + ")}
                            </span>
                            <span className="text-[var(--text-tertiary)]">
                              → {vl.meaningZh}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}

                    {morph.falseFriends && morph.falseFriends.length > 0 && (
                      <div className="space-y-1">
                        {morph.falseFriends.map((ff, i) => (
                          <div
                            key={i}
                            className="text-[11px] rounded-md bg-[var(--sem-learn-bg)]/60 text-[var(--sem-learn-ink)] px-2 py-1"
                          >
                            警惕同形异义词 {ff.term}：非「{ff.misleadingZh}」，实指「
                            {ff.actualMeaning}」
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Optional Inline Assets (figures / sanitized SVG formulas) */}
      {paragraph.inlineAssets.length > 0 && (
        <div className="mt-3 space-y-2.5">
          {paragraph.inlineAssets.map((asset) => (
            <figure
              key={asset.assetId}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
            >
              {asset.svgFormula && (
                <div
                  className="overflow-x-auto"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeSvgFormula(asset.svgFormula),
                  }}
                />
              )}
              <figcaption
                lang="zh-Hans"
                className="mt-2 text-xs text-[var(--text-secondary)] leading-relaxed"
              >
                <span className="font-medium text-[var(--text-primary)]">
                  {asset.label}
                </span>
                {asset.audioIntuitionZh ? ` — ${asset.audioIntuitionZh}` : ""}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </section>
  );
});

export function EditorialProseReader({
  bundle,
  readingLayer: controlledLayer,
  defaultLayer = "immersion",
  onReadingLayerChange,
  familiarityByLemma,
  savedCollocations = [],
  showUnderlines = true,
  furiganaMode = "auto",
  isOnline = false,
  onLookupWordOnline,
  onWordSelect,
  onSpeakText,
  onAddToReview,
  onMarkMastered,
  onSaveCollocation,
  onBack,
  audio,
  audioDockOpen: controlledAudioDockOpen,
  onAudioDockOpenChange,
  headerActions,
  className = "",
}: EditorialProseReaderProps) {
  const effectiveLang = resolveEffectiveLang(bundle.lang);

  const [uncontrolledLayer, setUncontrolledLayer] =
    useState<ReadingLayer>(defaultLayer);
  const activeLayer = controlledLayer ?? uncontrolledLayer;
  const lastProseLayerRef = useRef<ReadingLayer>(
    defaultLayer === "full_zh" ? "bilingual" : defaultLayer
  );

  const [uncontrolledAudioOpen, setUncontrolledAudioOpen] = useState(false);
  const isAudioDockOpen = controlledAudioDockOpen ?? uncontrolledAudioOpen;

  const setAudioDockOpen = useCallback(
    (next: boolean) => {
      setUncontrolledAudioOpen(next);
      onAudioDockOpenChange?.(next);
    },
    [onAudioDockOpenChange]
  );

  // WordContextSheet active selection & resolved entry
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [sheetEntry, setSheetEntry] = useState<WordSheetEntry | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);

  // Manually expanded sentences (L2 deep deconstruction) — NEVER collapsed on scroll!
  const [expandedSentenceIds, setExpandedSentenceIds] = useState<Set<string>>(
    () => new Set()
  );
  const [jumpHighlightPid, setJumpHighlightPid] = useState<string | null>(null);

  // Auto-hiding minimal top header & reading progress hairline
  const [headerHidden, setHeaderHidden] = useState(false);
  const [scrollProgressPct, setScrollProgressPct] = useState(0);

  const articleRef = useRef<HTMLElement | null>(null);
  const scrollAnchorRef = useRef<{ pid: string; top: number } | null>(null);
  const pendingJumpPidRef = useRef<string | null>(null);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onlineLookupReqIdRef = useRef(0);
  const lastScrollYRef = useRef(0);
  const scrollAnchorYRef = useRef(0);

  // Reset article-scoped overlays when article changes
  useEffect(() => {
    setSelection(null);
    setSheetEntry(null);
    setOverviewOpen(false);
    setExpandedSentenceIds(new Set());
    setJumpHighlightPid(null);
  }, [bundle.articleId]);

  useEffect(() => {
    return () => {
      if (jumpTimerRef.current) {
        clearTimeout(jumpTimerRef.current);
      }
    };
  }, []);

  // Capture topmost visible [data-pid] paragraph before switching prose layers
  const captureScrollAnchor = useCallback(() => {
    const container = articleRef.current;
    if (!container) return;
    const paras = container.querySelectorAll<HTMLElement>("[data-pid]");
    for (const el of Array.from(paras)) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom > 56) {
        const pid = el.dataset.pid;
        if (pid) {
          scrollAnchorRef.current = { pid, top: rect.top };
        }
        break;
      }
    }
  }, []);

  const handleLayerChange = useCallback(
    (nextLayer: ReadingLayer) => {
      if (nextLayer === activeLayer) return;
      if (activeLayer !== "full_zh" && nextLayer !== "full_zh") {
        captureScrollAnchor();
      }
      if (activeLayer !== "full_zh") {
        lastProseLayerRef.current = activeLayer;
      }
      if (nextLayer === "full_zh") {
        setSelection(null);
        setSheetEntry(null);
      }
      setUncontrolledLayer(nextLayer);
      onReadingLayerChange?.(nextLayer);
    },
    [activeLayer, captureScrollAnchor, onReadingLayerChange]
  );

  // Scroll Anchor Preservation: keep topmost visible [data-pid] locked at its viewport Y offset
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor || activeLayer === "full_zh") return;
    scrollAnchorRef.current = null;

    const container = articleRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(
      `[data-pid="${anchor.pid}"]`
    );
    if (!el) return;
    const newTop = el.getBoundingClientRect().top;
    const delta = newTop - anchor.top;
    if (Math.abs(delta) > 1 && typeof window.scrollBy === "function") {
      try {
        window.scrollBy(0, delta);
      } catch {
        // jsdom no-op safety
      }
    }
  }, [activeLayer]);

  const scrollToParagraphAndFlash = useCallback((pid: string) => {
    const container = articleRef.current;
    if (!container) return false;
    const target = container.querySelector<HTMLElement>(`[data-pid="${pid}"]`);
    if (!target) return false;

    if (typeof target.scrollIntoView === "function") {
      try {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        // jsdom fallback
      }
    }
    setJumpHighlightPid(pid);
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
    }
    jumpTimerRef.current = setTimeout(() => {
      setJumpHighlightPid(null);
    }, 1400);
    return true;
  }, []);

  // Complete deferred jump when transitioning out of full_zh back to prose
  useLayoutEffect(() => {
    const pendingPid = pendingJumpPidRef.current;
    if (!pendingPid || activeLayer === "full_zh") return;
    pendingJumpPidRef.current = null;
    scrollToParagraphAndFlash(pendingPid);
  }, [activeLayer, scrollToParagraphAndFlash]);

  const handleJumpToParagraph = useCallback(
    (pid: string) => {
      if (activeLayer === "full_zh") {
        pendingJumpPidRef.current = pid;
        const targetLayer =
          lastProseLayerRef.current === "full_zh"
            ? "bilingual"
            : lastProseLayerRef.current;
        setUncontrolledLayer(targetLayer);
        onReadingLayerChange?.(targetLayer);
      } else {
        scrollToParagraphAndFlash(pid);
      }
    },
    [activeLayer, onReadingLayerChange, scrollToParagraphAndFlash]
  );

  // Auto-hiding minimal top header (>48px scroll down hides, >24px scroll up reveals) + progress hairline
  // NOTE: Scrolling NEVER collapses expandedSentenceIds!
  useEffect(() => {
    if (typeof window === "undefined") return;
    lastScrollYRef.current = window.scrollY || 0;
    scrollAnchorYRef.current = window.scrollY || 0;

    const handleScroll = () => {
      const y = Math.max(0, window.scrollY || 0);
      const docEl = document.documentElement;
      const scrollable = Math.max(
        1,
        (docEl.scrollHeight || 0) - (window.innerHeight || 0)
      );
      setScrollProgressPct(Math.min(100, Math.max(0, (y / scrollable) * 100)));

      if (y < 24) {
        setHeaderHidden(false);
        scrollAnchorYRef.current = y;
        lastScrollYRef.current = y;
        return;
      }

      const prevY = lastScrollYRef.current;
      if (y > prevY) {
        // Scrolling down
        if (prevY < scrollAnchorYRef.current) {
          scrollAnchorYRef.current = prevY;
        }
        if (y - scrollAnchorYRef.current > 48) {
          setHeaderHidden(true);
          scrollAnchorYRef.current = y;
        }
      } else if (y < prevY) {
        // Scrolling up
        if (prevY > scrollAnchorYRef.current) {
          scrollAnchorYRef.current = prevY;
        }
        if (scrollAnchorYRef.current - y > 24) {
          setHeaderHidden(false);
          scrollAnchorYRef.current = y;
        }
      }
      lastScrollYRef.current = y;
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const openSelectionEntry = useCallback(
    (nextSel: ActiveSelection, tokenEl?: HTMLElement | null) => {
      const resolved = resolveWordFromBundle({
        bundle,
        paragraphId: nextSel.pid,
        sentenceId: nextSel.sid,
        tokenStartIdx: nextSel.startIdx,
        tokenEndIdx: nextSel.endIdx,
        lang: effectiveLang,
      });
      if (!resolved) return;

      setSelection(nextSel);
      setSheetEntry(resolved);
      onWordSelect?.(resolved);

      // Smoothly position tapped line into the upper 25%–35% of viewport so sentence & sheet coexist
      if (
        tokenEl &&
        typeof window !== "undefined" &&
        typeof window.scrollBy === "function"
      ) {
        const rect = tokenEl.getBoundingClientRect();
        const vh = window.innerHeight || 800;
        const targetTop = vh * 0.3;
        if (rect.top < vh * 0.18 || rect.top > vh * 0.42) {
          try {
            window.scrollBy({
              top: rect.top - targetTop,
              behavior: "smooth",
            });
          } catch {
            // jsdom no-op safety
          }
        }
      }
    },
    [bundle, effectiveLang, onWordSelect]
  );

  // Single delegated onClick at <article> level — ZERO per-word React closures/listeners!
  const handleArticleClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const rawTarget = e.target as HTMLElement | null;
      if (!rawTarget) return;

      const tokenEl = rawTarget.closest<HTMLElement>("[data-tidx]");
      if (!tokenEl) return;

      const pid = tokenEl.dataset.pid;
      const sid = tokenEl.dataset.sid;
      const tidx = Number(tokenEl.dataset.tidx);
      if (!pid || !sid || !Number.isFinite(tidx)) return;

      openSelectionEntry(
        { pid, sid, startIdx: tidx, endIdx: tidx },
        tokenEl
      );
    },
    [openSelectionEntry]
  );

  const activeSentenceTokens = useMemo(() => {
    if (!selection) return [];
    const p = bundle.paragraphs.find((para) => para.pid === selection.pid);
    const s = p?.sentences.find((sent) => sent.sid === selection.sid);
    if (!s) return [];
    return getSentenceTokens(s, effectiveLang);
  }, [bundle.paragraphs, selection, effectiveLang]);

  const leftExpandIdx = useMemo(() => {
    if (!selection || activeSentenceTokens.length === 0) return null;
    return findAdjacentWordTokenIndex(
      activeSentenceTokens,
      selection.startIdx,
      -1
    );
  }, [selection, activeSentenceTokens]);

  const rightExpandIdx = useMemo(() => {
    if (!selection || activeSentenceTokens.length === 0) return null;
    return findAdjacentWordTokenIndex(
      activeSentenceTokens,
      selection.endIdx,
      1
    );
  }, [selection, activeSentenceTokens]);

  const handleExpandLeft = useCallback(() => {
    if (!selection || leftExpandIdx === null) return;
    openSelectionEntry({
      ...selection,
      startIdx: leftExpandIdx,
    });
  }, [selection, leftExpandIdx, openSelectionEntry]);

  const handleExpandRight = useCallback(() => {
    if (!selection || rightExpandIdx === null) return;
    openSelectionEntry({
      ...selection,
      endIdx: rightExpandIdx,
    });
  }, [selection, rightExpandIdx, openSelectionEntry]);

  const handleFetchOnlineContext = useCallback(
    async (entry: WordSheetEntry) => {
      if (!onLookupWordOnline) return;
      const reqId = ++onlineLookupReqIdRef.current;
      setSheetEntry((curr) => (curr ? { ...curr, isLoading: true } : curr));
      try {
        const res = await onLookupWordOnline(entry);
        if (onlineLookupReqIdRef.current !== reqId) return;
        if (res) {
          setSheetEntry((curr) =>
            curr ? mergeLookupResponseIntoEntry(curr, res) : curr
          );
        } else {
          setSheetEntry((curr) => (curr ? { ...curr, isLoading: false } : curr));
        }
      } catch {
        if (onlineLookupReqIdRef.current === reqId) {
          setSheetEntry((curr) => (curr ? { ...curr, isLoading: false } : curr));
        }
      }
    },
    [onLookupWordOnline]
  );

  const handleToggleSentenceExpand = useCallback((sid: string) => {
    setExpandedSentenceIds((prev) => {
      const next = new Set(prev);
      if (next.has(sid)) {
        next.delete(sid);
      } else {
        next.add(sid);
      }
      return next;
    });
  }, []);

  const handleDeconstructSentence = useCallback(
    (pid: string, sid: string) => {
      setExpandedSentenceIds((prev) => {
        if (prev.has(sid)) return prev;
        const next = new Set(prev);
        next.add(sid);
        return next;
      });
      setSelection(null);
      setSheetEntry(null);
      scrollToParagraphAndFlash(pid);
    },
    [scrollToParagraphAndFlash]
  );

  const handleJumpToOccurrence = useCallback(
    (pid: string, _sid: string) => {
      scrollToParagraphAndFlash(pid);
    },
    [scrollToParagraphAndFlash]
  );

  // Sentence index map for MiniAudioPill indicator (S04 · 01:12/05:40)
  const flatSentences = useMemo(() => {
    const out: Array<{ pid: string; sid: string; idx: number }> = [];
    for (const p of bundle.paragraphs) {
      for (const s of p.sentences) {
        out.push({ pid: p.pid, sid: s.sid, idx: out.length });
      }
    }
    return out;
  }, [bundle.paragraphs]);

  const activeAudioMeta = useMemo(() => {
    if (!audio?.activeSentenceId) return null;
    return (
      flatSentences.find((item) => item.sid === audio.activeSentenceId) ?? null
    );
  }, [audio?.activeSentenceId, flatSentences]);

  const activeAudioPid =
    audio?.activeParagraphId ?? activeAudioMeta?.pid ?? null;
  const activeAudioSid = audio?.activeSentenceId ?? null;

  const isWordSheetOpen = Boolean(sheetEntry);
  const showMiniAudioPill = Boolean(audio && isAudioDockOpen && !isWordSheetOpen);
  const showTopAudioDot = Boolean(audio && isWordSheetOpen && audio.isPlaying);
  const hideLayerPill = isWordSheetOpen || showMiniAudioPill;

  const activeEntryFamiliarity: WordFamiliarity = useMemo(() => {
    if (!sheetEntry || !familiarityByLemma) return "neutral";
    return (
      familiarityByLemma[sheetEntry.lemma] ??
      familiarityByLemma[sheetEntry.lemma.toLowerCase()] ??
      familiarityByLemma[sheetEntry.surface] ??
      familiarityByLemma[sheetEntry.surface.toLowerCase()] ??
      "neutral"
    );
  }, [sheetEntry, familiarityByLemma]);

  const isCollocationSaved = useMemo(() => {
    if (!sheetEntry || savedCollocations.length === 0) return false;
    const key = (sheetEntry.collocation || sheetEntry.surface).toLowerCase();
    return savedCollocations.some((c) => c.toLowerCase() === key);
  }, [sheetEntry, savedCollocations]);

  const overviewPreviewText =
    bundle.articleOverview?.summaryZh?.trim() ||
    bundle.executivePulse?.coreThesis?.trim() ||
    "";

  return (
    <div
      data-testid="editorial-prose-reader"
      className={`min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] ${className}`}
    >
      {/* Reading Progress Hairline */}
      <div
        className="fixed top-0 inset-x-0 z-50 h-[2px] bg-transparent pointer-events-none"
        aria-hidden="true"
      >
        <div
          data-testid="reading-progress-bar"
          className="h-full bg-[var(--sem-lang-solid)] transition-[width] duration-150"
          style={{ width: `${scrollProgressPct}%` }}
        />
      </div>

      {/* Minimal Auto-Hiding Top Header */}
      <header
        data-testid="editorial-top-header"
        data-hidden={headerHidden ? "true" : "false"}
        className={`sticky top-0 z-20 safe-top bg-[var(--bg-canvas)]/92 backdrop-blur-md border-b border-[var(--border-subtle)]/70 transition-transform duration-200 ${
          headerHidden ? "-translate-y-full" : "translate-y-0"
        }`}
      >
        <div className="mx-auto max-w-[var(--reader-max-width,65ch)] h-12 px-4 sm:px-6 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                data-testid="editorial-back-btn"
                aria-label="返回文章列表"
                className="p-1.5 -ml-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            <span className="text-xs font-medium text-[var(--text-secondary)] truncate">
              {bundle.sourceMeta.publisher}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {showTopAudioDot && audio && (
              <MiniAudioTopDot
                isPlaying={audio.isPlaying}
                onTogglePlay={audio.onTogglePlay}
                onExpandAudio={() => {
                  setSelection(null);
                  setSheetEntry(null);
                  setAudioDockOpen(true);
                }}
                sentenceLabel={
                  activeAudioMeta
                    ? `S${String(activeAudioMeta.idx + 1).padStart(2, "0")}`
                    : undefined
                }
              />
            )}

            {audio && !showTopAudioDot && isAudioDockOpen && (
              <button
                type="button"
                onClick={() => setAudioDockOpen(false)}
                data-testid="header-toggle-audio-dock"
                aria-label="切换回阅读层次栏"
                title="切换回阅读层次栏"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)] cursor-pointer"
              >
                <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
                <span>层切换</span>
              </button>
            )}

            {headerActions}
          </div>
        </div>
      </header>

      {/* Main Content Area: Full Translation (L1+) vs Continuous Editorial Prose (L0 / L1 / L2) */}
      {activeLayer === "full_zh" ? (
        <FullTranslationView
          bundle={bundle}
          onJumpToParagraph={handleJumpToParagraph}
          onBackToOriginal={() => {
            const backLayer =
              lastProseLayerRef.current === "full_zh"
                ? "immersion"
                : lastProseLayerRef.current;
            handleLayerChange(backLayer);
          }}
        />
      ) : (
        <main className="mx-auto w-full max-w-[var(--reader-max-width,65ch)] px-4 sm:px-6 pt-5 pb-36">
          {/* Editorial Title Block */}
          <header className="mb-5">
            <h1
              lang={effectiveLang}
              className="text-[24px] sm:text-[28px] font-semibold leading-[1.3] tracking-tight text-[var(--text-primary)]"
              style={{ fontFamily: "var(--reader-font-family, var(--font-serif))" }}
            >
              {bundle.title}
            </h1>

            {activeLayer === "bilingual" && bundle.titleZh && (
              <p
                lang="zh-Hans"
                className="mt-2 text-[15px] leading-relaxed text-[var(--text-bilingual)]"
                style={{ fontFamily: "var(--font-sans-zh)" }}
              >
                {bundle.titleZh}
              </p>
            )}

            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-[var(--text-tertiary)]">
              <span>{bundle.sourceMeta.publisher}</span>
              {bundle.sourceMeta.publishedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{bundle.sourceMeta.publishedAt.slice(0, 10)}</span>
                </>
              )}
              {bundle.audioTrack?.durationSec ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    约 {Math.max(1, Math.round(bundle.audioTrack.durationSec / 60))}{" "}
                    分钟
                  </span>
                </>
              ) : null}
            </div>

            {/* Single compact clickable overview bar under title: ✦ 导读: ... ▸ */}
            {overviewPreviewText && (
              <button
                type="button"
                onClick={() => setOverviewOpen(true)}
                data-testid="overview-bar-trigger"
                lang="zh-Hans"
                className="mt-4 w-full text-left rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--sem-lang-border)] px-3.5 py-2.5 flex items-center gap-2 transition-colors shadow-[var(--shadow-xs)] cursor-pointer"
              >
                <Sparkles
                  className="w-3.5 h-3.5 text-[var(--sem-lang-ink)] shrink-0"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold text-[var(--sem-lang-ink)] shrink-0">
                  导读
                </span>
                <span className="text-xs text-[var(--text-secondary)] truncate flex-1">
                  {overviewPreviewText}
                </span>
                <ChevronRight
                  className="w-4 h-4 text-[var(--text-tertiary)] shrink-0"
                  aria-hidden="true"
                />
              </button>
            )}
          </header>

          {/* Continuous Editorial Prose Article with SINGLE delegated click listener */}
          <article
            ref={articleRef}
            lang={effectiveLang}
            data-testid="editorial-article"
            onClick={handleArticleClick}
            className="editorial-prose"
          >
            {bundle.paragraphs.map((para) => {
              const isAudioHere =
                activeAudioPid === para.pid ||
                (activeAudioSid !== null &&
                  para.sentences.some((s) => s.sid === activeAudioSid));

              const isSelectionHere = selection?.pid === para.pid;

              const expandedInPara = para.sentences
                .filter((s) => expandedSentenceIds.has(s.sid))
                .map((s) => s.sid)
                .join("|");

              return (
                <EditorialParagraph
                  key={para.pid}
                  paragraph={para}
                  lang={effectiveLang}
                  layer={activeLayer}
                  showUnderlines={showUnderlines}
                  furiganaMode={furiganaMode}
                  familiarityByLemma={familiarityByLemma}
                  activeAudioSid={isAudioHere ? activeAudioSid : null}
                  selectedSid={isSelectionHere ? selection.sid : null}
                  selectedStartIdx={isSelectionHere ? selection.startIdx : -1}
                  selectedEndIdx={isSelectionHere ? selection.endIdx : -1}
                  expandedSidsKey={expandedInPara}
                  isJumpHighlighted={jumpHighlightPid === para.pid}
                  onToggleSentenceExpand={handleToggleSentenceExpand}
                />
              );
            })}
          </article>

          {/* Optional Tri-Lingual Relay Morphological Extension in Deep Mode */}
          {activeLayer === "deep" &&
            bundle.triLingualRelayAttach &&
            (bundle.triLingualRelayAttach.jaAtomic ||
              bundle.triLingualRelayAttach.deAtomic) && (
              <section
                data-testid="editorial-trilingual-relay"
                lang="zh-Hans"
                className="mt-8 pt-5 border-t border-[var(--border-subtle)] space-y-3"
              >
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                  三语精读拓展（日 / 德语对照）
                </h2>

                {bundle.triLingualRelayAttach.jaAtomic && (
                  <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-[var(--sem-lang-ink)]">
                      日语同源表达
                    </div>
                    <p
                      lang="ja"
                      className="text-sm font-medium text-[var(--text-primary)] leading-relaxed"
                    >
                      {bundle.triLingualRelayAttach.jaAtomic.headline}
                    </p>
                    {bundle.triLingualRelayAttach.jaAtomic.bunsetsuTokens.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {bundle.triLingualRelayAttach.jaAtomic.bunsetsuTokens.map(
                          (bt, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-baseline gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px]"
                            >
                              <span className="font-medium text-[var(--text-primary)]">
                                {bt.surface}
                              </span>
                              {bt.reading && !bt.hideFurigana && (
                                <span className="text-[10px] text-[var(--text-tertiary)]">
                                  ({bt.reading})
                                </span>
                              )}
                              {bt.gloss && (
                                <span className="text-[var(--sem-lang-ink)]">
                                  {bt.gloss}
                                </span>
                              )}
                            </span>
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}

                {bundle.triLingualRelayAttach.deAtomic && (
                  <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-[var(--sem-lang-ink)]">
                      德语同源表达
                    </div>
                    <p
                      lang="de"
                      className="text-sm font-medium text-[var(--text-primary)] leading-relaxed"
                    >
                      {bundle.triLingualRelayAttach.deAtomic.headline}
                    </p>
                    {bundle.triLingualRelayAttach.deAtomic.compoundSplits.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {bundle.triLingualRelayAttach.deAtomic.compoundSplits.map(
                          (cs, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px]"
                            >
                              <span className="font-medium text-[var(--text-primary)]">
                                {cs.parts.join(" + ")}
                              </span>
                              <span className="text-[var(--text-tertiary)]">
                                = {cs.meaningZh}
                              </span>
                            </span>
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}
        </main>
      )}

      {/* Single Floating Thumb-Zone Layer Pill (auto-hides when WordContextSheet or MiniAudioPill is active) */}
      <ReadingLayerPill
        activeLayer={activeLayer}
        onLayerChange={handleLayerChange}
        onToggleAudio={() => {
          if (audio) {
            setAudioDockOpen(true);
            if (!audio.isPlaying) {
              audio.onTogglePlay();
            }
          }
        }}
        isAudioPlaying={Boolean(audio?.isPlaying)}
        hasAudio={Boolean(audio)}
        hidden={hideLayerPill}
      />

      {/* Collapsed 52dp / Expanded Audio Pill (mutually exclusive with WordContextSheet & LayerPill) */}
      {audio && (
        <MiniAudioPill
          visible={isAudioDockOpen}
          hiddenBySheet={isWordSheetOpen}
          isPlaying={audio.isPlaying}
          positionSec={audio.positionSec}
          durationSec={audio.durationSec || bundle.audioTrack?.durationSec || 1}
          playbackRate={audio.playbackRate}
          activeSentenceIndex={activeAudioMeta?.idx}
          totalSentences={flatSentences.length}
          activeSentenceId={audio.activeSentenceId}
          isAbLoopActive={Boolean(audio.isAbLoopActive)}
          listeningMode={audio.listeningMode}
          isRecordingMemo={audio.isRecordingMemo}
          onTogglePlay={audio.onTogglePlay}
          onSeek={audio.onSeek}
          onPrevSentence={audio.onPrevSentence}
          onNextSentence={audio.onNextSentence}
          onSkipBackward={audio.onSkipBackward}
          onSkipForward={audio.onSkipForward}
          onPlaybackRateChange={audio.onPlaybackRateChange}
          onToggleAbLoop={audio.onToggleAbLoop}
          onListeningModeChange={audio.onListeningModeChange}
          onOpenBlindMode={audio.onOpenBlindMode}
          onFlagSentence={audio.onFlagSentence}
          onToggleVoiceMemo={audio.onToggleVoiceMemo}
          onCloseDock={() => setAudioDockOpen(false)}
        />
      )}

      {/* Non-Blocking Word Context Bottom Sheet */}
      <WordContextSheet
        open={isWordSheetOpen}
        entry={sheetEntry}
        lang={effectiveLang}
        familiarity={activeEntryFamiliarity}
        isCollocationSaved={isCollocationSaved}
        canExpandLeft={leftExpandIdx !== null}
        canExpandRight={rightExpandIdx !== null}
        isOnline={isOnline}
        onClose={() => {
          setSelection(null);
          setSheetEntry(null);
        }}
        onSpeak={onSpeakText}
        onExpandLeft={handleExpandLeft}
        onExpandRight={handleExpandRight}
        onFetchOnlineContext={
          onLookupWordOnline ? handleFetchOnlineContext : undefined
        }
        onAddToReview={onAddToReview}
        onMarkMastered={onMarkMastered}
        onSaveCollocation={onSaveCollocation}
        onDeconstructSentence={handleDeconstructSentence}
        onJumpToOccurrence={handleJumpToOccurrence}
      />

      {/* Article Overview Sheet (on-demand via compact overview bar) */}
      <ArticleOverviewSheet
        open={overviewOpen}
        onClose={() => setOverviewOpen(false)}
        bundle={bundle}
        onJumpToParagraph={handleJumpToParagraph}
        onOpenFullTranslation={() => handleLayerChange("full_zh")}
      />
    </div>
  );
}
