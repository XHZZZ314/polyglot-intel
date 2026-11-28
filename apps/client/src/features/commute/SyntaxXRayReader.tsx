import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Headphones,
  MoreHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import type {
  CommuteFlagRow,
  CoreLang,
  StudyArticleRow,
  StudyTarget,
} from "@polyglot-intel/contracts";
import { DualTrackWarRoom, type StudyDrawerTab } from "@/features/workbench/DualTrackWarRoom";
import { PurifyModal } from "@/features/workbench/PurifyModal";
import {
  PostReadConsolidationCard,
  PreReadWarmupSheet,
  ReaderLensBar,
  StruggleLifelinePill,
  useReadingSessionTelemetry,
  type ReaderLens,
} from "@/features/reader";
import {
  clearPendingWorkbenchAnchor,
  parsePrewarmedBlueCard,
  parsePrewarmedGoldCard,
  readPendingWorkbenchAnchor,
} from "@/features/workbench/types";
import {
  useReadingPrefs,
  type ReaderFontFamily,
  type ReaderFontSize,
} from "@/lib/theme";
import { useAppStore } from "@/store/useAppStore";
import { formatDomainZh, formatLangZh } from "./commuteLabels";
import { InlinePeekCapsule } from "./InlinePeekCapsule";
import { SentenceCard } from "./SentenceCard";
import {
  TriLingualRelayPanel,
  type FuriganaDisplayMode,
} from "./TriLingualRelayPanel";

export interface SyntaxXRayReaderProps {
  audioDockOpen?: boolean;
  onToggleAudioDock?: () => void;
  onOpenAudioDock?: () => void;
  onNavigateNotes?: () => void;
}

const FONT_SIZE_OPTIONS: Array<{ id: ReaderFontSize; label: string }> = [
  { id: "sm", label: "小" },
  { id: "md", label: "中" },
  { id: "lg", label: "大" },
];

const FONT_FAMILY_OPTIONS: Array<{ id: ReaderFontFamily; label: string }> = [
  { id: "sans", label: "无衬线" },
  { id: "serif", label: "衬线体" },
];

const FURIGANA_OPTIONS: Array<{ id: FuriganaDisplayMode; label: string }> = [
  { id: "auto", label: "智能" },
  { id: "show", label: "显示" },
  { id: "hide", label: "隐藏" },
];

function isSafeHttpUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url.trim());
}

export function SyntaxXRayReader({
  audioDockOpen = false,
  onToggleAudioDock,
  onOpenAudioDock,
  onNavigateNotes,
}: SyntaxXRayReaderProps = {}) {
  const activeBundle = useAppStore((s) => s.activeBundle);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const articles = useAppStore((s) => s.articles);
  const audioState = useAppStore((s) => s.audioState);
  const ttsNotice = useAppStore((s) => s.ttsNotice);
  const clearTtsNotice = useAppStore((s) => s.clearTtsNotice);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const recordParagraphPass = useAppStore((s) => s.recordParagraphPass);
  const toggleArticleReadStatus = useAppStore((s) => s.toggleArticleReadStatus);
  const toggleArticleFluencyLoop = useAppStore((s) => s.toggleArticleFluencyLoop);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);

  // Study Drawer & Note Purify state
  const commuteFlags = useAppStore((s) => s.commuteFlags);
  const resolveFlag = useAppStore((s) => s.resolveFlag);
  const trackAResults = useAppStore((s) => s.trackAResults);
  const trackBThreads = useAppStore((s) => s.trackBThreads);
  const runTrackA = useAppStore((s) => s.runTrackA);
  const runTrackB = useAppStore((s) => s.runTrackB);
  const previewTts = useAppStore((s) => s.previewTts);
  const dossiers = useAppStore((s) => s.dossiers);
  const purifyToDossier = useAppStore((s) => s.purifyToDossier);

  const { prefs, setTheme, setFontSize, setFontFamily } = useReadingPrefs();

  const [focusedSentenceSid, setFocusedSentenceSid] = useState<string | null>(
    null
  );
  const [revealedSentenceSid, setRevealedSentenceSid] = useState<string | null>(
    null
  );
  const [showAllTranslations, setShowAllTranslations] = useState(false);
  const [expandedFoldedPids, setExpandedFoldedPids] = useState<
    Record<string, boolean>
  >({});
  const [passedPids, setPassedPids] = useState<Record<string, boolean>>({});
  const [pulseExpanded, setPulseExpanded] = useState(false);
  const [furiganaMode, setFuriganaMode] = useState<FuriganaDisplayMode>("auto");
  const [globalXrayDefault, setGlobalXrayDefault] = useState(false);
  const [activeLens, setActiveLens] = useState<ReaderLens>("clean");
  const [showPlainL2, setShowPlainL2] = useState(false);
  const [struggleCount, setStruggleCount] = useState(0);
  const [lifelineDismissed, setLifelineDismissed] = useState(false);
  const [forceWarmupOpen, setForceWarmupOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);

  // Mobile Study Bottom Sheet & PurifyModal
  const [studySheetOpen, setStudySheetOpen] = useState(false);
  const [studySheetTab, setStudySheetTab] = useState<StudyDrawerTab>("trackA");
  const [activeFlagId, setActiveFlagId] = useState<string | null>(null);
  const [highlightedParagraphId, setHighlightedParagraphId] = useState<
    string | null
  >(null);
  const [selectedSentenceId, setSelectedSentenceId] = useState<string | null>(
    null
  );
  const [selectedText, setSelectedText] = useState("");
  const [isPurifyOpen, setIsPurifyOpen] = useState(false);

  const paragraphRefs = useRef<Record<string, HTMLElement | null>>({});
  const topBarRef = useRef<HTMLDivElement | null>(null);

  const articlesById = useMemo(() => {
    const map: Record<string, StudyArticleRow> = {};
    for (const art of articles) {
      map[art.id] = art;
    }
    return map;
  }, [articles]);

  const activeArticle = useMemo(
    () => articles.find((a) => a.id === activeArticleId) ?? null,
    [articles, activeArticleId]
  );

  const activeFlag = useMemo(
    () => commuteFlags.find((f) => f.id === activeFlagId) ?? null,
    [commuteFlags, activeFlagId]
  );

  const prewarmedBlueCard = useMemo(
    () => parsePrewarmedBlueCard(activeFlag?.prewarmed_blue_card),
    [activeFlag]
  );
  const prewarmedGoldCard = useMemo(
    () => parsePrewarmedGoldCard(activeFlag?.prewarmed_gold_card),
    [activeFlag]
  );

  const currentArticleFlags = useMemo(() => {
    const aid = activeBundle?.articleId ?? activeArticleId;
    if (!aid) return [];
    return commuteFlags.filter((f) => f.article_id === aid);
  }, [commuteFlags, activeBundle?.articleId, activeArticleId]);

  // Close Aa / More / Study Sheet on Escape or outside click
  useEffect(() => {
    if (!appearanceOpen && !moreOpen && !studySheetOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAppearanceOpen(false);
        setMoreOpen(false);
        if (!isPurifyOpen) {
          setStudySheetOpen(false);
        }
      }
    };
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && topBarRef.current?.contains(target)) return;
      setAppearanceOpen(false);
      setMoreOpen(false);
    };
    window.addEventListener("keydown", handleKey);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      window.removeEventListener("keydown", handleKey);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [appearanceOpen, moreOpen, studySheetOpen, isPurifyOpen]);

  // Auto-collapse single-sentence translation on article or paragraph change
  useEffect(() => {
    setRevealedSentenceSid(null);
  }, [activeBundle?.articleId, audioState.paragraphId]);

  // Auto-collapse single-sentence translation & track reading progress on window scroll
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleWindowScroll = () => {
      if (revealedSentenceSid !== null) {
        setRevealedSentenceSid(null);
      }
      const docEl = document.documentElement;
      const maxScroll = Math.max(1, docEl.scrollHeight - window.innerHeight);
      const ratio = Math.min(1, Math.max(0, window.scrollY / maxScroll));
      setScrollProgress(Math.round(ratio * 100));
    };
    window.addEventListener("scroll", handleWindowScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleWindowScroll);
    };
  }, [revealedSentenceSid]);

  // Reset per-article local state when switching articles
  useEffect(() => {
    setExpandedFoldedPids({});
    setPassedPids({});
    setFocusedSentenceSid(null);
    setPulseExpanded(false);
    setAppearanceOpen(false);
    setMoreOpen(false);
    setScrollProgress(0);
    setHighlightedParagraphId(null);
    setActiveFlagId(null);
    setSelectedSentenceId(null);
    setSelectedText("");
    setStruggleCount(0);
    setLifelineDismissed(false);
    setShowPlainL2(false);
    setForceWarmupOpen(false);
  }, [activeBundle?.articleId]);

  // Consume pending anchor (e.g. from Notes -> 查看原文 or 待回顾 flag tap)
  useEffect(() => {
    const pending = readPendingWorkbenchAnchor();
    if (!pending) return;

    if (
      pending.articleId &&
      pending.articleId !== activeBundle?.articleId
    ) {
      if (pending.articleId !== useAppStore.getState().activeArticleId) {
        void selectArticle(pending.articleId);
      }
      return;
    }

    clearPendingWorkbenchAnchor();
    setHighlightedParagraphId(pending.paragraphId);
    setExpandedFoldedPids((prev) => ({
      ...prev,
      [pending.paragraphId]: true,
    }));

    const matchingFlag = useAppStore
      .getState()
      .commuteFlags.find(
        (f) =>
          f.article_id === pending.articleId &&
          f.paragraph_id === pending.paragraphId
      );
    if (matchingFlag) {
      setActiveFlagId(matchingFlag.id);
      setSelectedSentenceId(matchingFlag.sentence_id ?? null);
      setSelectedText(matchingFlag.selected_text ?? "");
      if (
        pending.openStudySheet === true &&
        (matchingFlag.prewarmed_blue_card || matchingFlag.prewarmed_gold_card)
      ) {
        setStudySheetTab(
          matchingFlag.track_hint === "track_b_domain" ? "trackB" : "trackA"
        );
        setStudySheetOpen(true);
      }
    }
  }, [activeBundle?.articleId, selectArticle]);

  // Scroll to highlighted anchor paragraph when jumped from Notes or Flags
  useEffect(() => {
    if (!highlightedParagraphId || !activeBundle) return;
    const el = paragraphRefs.current[highlightedParagraphId];
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [highlightedParagraphId, activeBundle]);

  const isAudioActiveOrSeeked =
    audioState.isPlaying || audioState.positionSec > 0;

  // Auto-scroll spotlight to active paragraph matching audioState.paragraphId
  useEffect(() => {
    if (!activeBundle) return;
    if (audioState.articleId !== activeBundle.articleId) return;
    if (!audioState.paragraphId) return;
    if (!isAudioActiveOrSeeked) return;
    const el = paragraphRefs.current[audioState.paragraphId];
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [
    activeBundle,
    audioState.articleId,
    audioState.paragraphId,
    isAudioActiveOrSeeked,
  ]);

  const purifyDraft = useMemo(() => {
    const scopeId = activeBundle?.articleId ?? activeArticleId ?? "global";
    const threadEntries = Object.entries(trackBThreads)
      .filter(([k]) => k.startsWith(`${scopeId}:`))
      .flatMap(([, items]) => items);
    const latestTrackB = threadEntries[threadEntries.length - 1]?.response;
    const goldSource = latestTrackB ?? prewarmedGoldCard;
    const activePara =
      activeBundle?.paragraphs.find((p) => p.pid === highlightedParagraphId) ??
      activeBundle?.paragraphs[0];
    const targetLemmas =
      activePara?.sentences.flatMap((s) => s.targets.map((t) => t.lemma)) ?? [];

    const exprs = new Set<string>();
    if (selectedText.trim()) exprs.add(selectedText.trim());
    if (prewarmedBlueCard?.written_text) {
      exprs.add(prewarmedBlueCard.written_text);
    }
    for (const lemma of targetLemmas.slice(0, 3)) {
      exprs.add(lemma);
    }

    return {
      coreClaim:
        activeBundle?.executivePulse.coreThesis ?? activeArticle?.title ?? "",
      causalDominoes: goldSource?.causal_points.length
        ? goldSource.causal_points
        : activeBundle?.executivePulse.causalChain ?? [],
      counterSteelman: goldSource?.steelman_counter ?? "",
      keyForeignExpressions: Array.from(exprs),
      lemmas: targetLemmas,
    };
  }, [
    activeBundle,
    activeArticleId,
    activeArticle,
    highlightedParagraphId,
    trackBThreads,
    prewarmedGoldCard,
    prewarmedBlueCard,
    selectedText,
  ]);

  const effectiveCoreLangForHook: CoreLang =
    activeBundle?.lang === "ja" || activeBundle?.lang === "de"
      ? activeBundle.lang
      : "en";

  useReadingSessionTelemetry({
    bundle: activeBundle,
    coreLang: effectiveCoreLangForHook,
    audioPlaying: audioState.isPlaying,
    isOffline: isOfflineSimulated,
    completed: activeArticle?.read_status === "completed",
  });

  if (!activeBundle) {
    return (
      <div className="max-w-[680px] mx-auto px-5 py-16 text-center space-y-4">
        <p className="text-sm text-[var(--text-secondary)]">还没有打开文章</p>
        <button
          type="button"
          onClick={() => setCommuteSubView("feed")}
          className="px-4 py-2 rounded-full bg-[var(--accent)] text-white text-xs font-medium hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
        >
          去选文章
        </button>
      </div>
    );
  }

  const effectiveCoreLang: CoreLang =
    activeBundle.lang === "ja" || activeBundle.lang === "de"
      ? activeBundle.lang
      : "en";

  const isCurrentArticleAudio = audioState.articleId === activeBundle.articleId;
  const isAudioPlayingHere = isCurrentArticleAudio && audioState.isPlaying;
  const hasJapaneseContent =
    activeBundle.lang === "ja" ||
    Boolean(activeBundle.triLingualRelayAttach?.jaAtomic) ||
    activeBundle.paragraphs.some((p) =>
      p.sentences.some((s) => Boolean(s.jaDeMorphology?.bunsetsuTokens?.length))
    );

  const safeExternalUrl = isSafeHttpUrl(activeBundle.sourceMeta.originalUrl)
    ? activeBundle.sourceMeta.originalUrl
    : null;
  const isLocalPdfSource =
    activeBundle.sourceMeta.hasLocalPdf ||
    Boolean(activeBundle.sourceMeta.originalUrl?.startsWith("local-pdf://"));

  const audioProgressPct =
    isCurrentArticleAudio && audioState.durationSec > 0
      ? Math.min(
          100,
          Math.round((audioState.positionSec / audioState.durationSec) * 100)
        )
      : 0;
  const progressPct = Math.max(scrollProgress, audioProgressPct);

  const handleToggleAudio = () => {
    setAppearanceOpen(false);
    setMoreOpen(false);
    if (isAudioPlayingHere) {
      void pauseAudio();
      onToggleAudioDock?.();
      return;
    }
    const firstPid = activeBundle.paragraphs[0]?.pid ?? "p1";
    const startSec = activeBundle.paragraphs[0]?.audioStartSec ?? 0;
    onOpenAudioDock?.();
    void playArticleParagraph(activeBundle.articleId, firstPid, startSec);
  };

  const handleParagraphPass = async (pid: string, targets: StudyTarget[]) => {
    await recordParagraphPass(activeBundle.articleId, pid, targets);
    setPassedPids((prev) => ({ ...prev, [pid]: true }));
  };

  const handleSelectFlagInSheet = async (flag: CommuteFlagRow) => {
    setActiveFlagId(flag.id);
    setHighlightedParagraphId(flag.paragraph_id);
    setSelectedSentenceId(flag.sentence_id ?? null);
    setSelectedText(flag.selected_text ?? "");
    setStudySheetTab(
      flag.track_hint === "track_b_domain" ? "trackB" : "trackA"
    );
    if (flag.article_id !== activeBundle.articleId) {
      await selectArticle(flag.article_id);
    }
  };

  const readerFontStyle =
    prefs.fontFamily === "serif" ? "var(--font-serif)" : "var(--font-sans)";

  return (
    <div
      className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      data-testid="syntax-xray-reader"
      onScroll={() => {
        if (revealedSentenceSid !== null) {
          setRevealedSentenceSid(null);
        }
      }}
    >
      {/* Single Clean 52px Sticky Top Reader Bar */}
      <div
        ref={topBarRef}
        className="sticky z-20 bg-[var(--bg-canvas)]/95 backdrop-blur border-b border-[var(--border-subtle)]"
        style={{
          top: "var(--commute-header-offset, 0px)",
          paddingTop: "env(safe-area-inset-top)",
        }}
        data-testid="reader-top-bar"
      >
        <div className="max-w-[740px] mx-auto h-[52px] px-4 flex items-center justify-between gap-2 relative">
          <button
            type="button"
            onClick={() => setCommuteSubView("feed")}
            data-testid="reader-back-btn"
            className="inline-flex items-center gap-1.5 h-9 px-2 -ml-2 rounded-lg text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>返回</span>
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleToggleAudio}
              data-testid="reader-audio-toggle-btn"
              aria-label="收听朗读"
              aria-pressed={audioDockOpen || isAudioPlayingHere}
              className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                audioDockOpen || isAudioPlayingHere
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Headphones className="w-[18px] h-[18px]" />
            </button>

            <button
              type="button"
              onClick={() => {
                setAppearanceOpen(false);
                setMoreOpen(false);
                setShowAllTranslations((v) => !v);
              }}
              data-testid="reader-bilingual-toggle-btn"
              aria-label="双语对照"
              aria-pressed={showAllTranslations}
              className={`w-9 h-9 rounded-lg flex items-center justify-center text-sm font-semibold transition-colors cursor-pointer ${
                showAllTranslations
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              译
            </button>

            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                setAppearanceOpen((v) => !v);
              }}
              data-testid="reader-appearance-btn"
              aria-label="阅读设置"
              aria-expanded={appearanceOpen}
              className={`h-9 px-2 rounded-lg flex items-center justify-center text-sm font-semibold transition-colors cursor-pointer ${
                appearanceOpen
                  ? "bg-[var(--bg-muted)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              Aa
            </button>

            <button
              type="button"
              onClick={() => {
                setAppearanceOpen(false);
                setMoreOpen(false);
                setStudySheetOpen((v) => !v);
              }}
              data-testid="reader-study-btn"
              aria-label="精讲助手"
              aria-expanded={studySheetOpen}
              className={`h-9 px-2.5 rounded-lg inline-flex items-center gap-1 text-xs font-medium transition-colors cursor-pointer ${
                studySheetOpen
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>精讲</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAppearanceOpen(false);
                setMoreOpen((v) => !v);
              }}
              data-testid="reader-more-btn"
              aria-label="更多操作"
              aria-expanded={moreOpen}
              className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                moreOpen
                  ? "bg-[var(--bg-muted)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              <MoreHorizontal className="w-[18px] h-[18px]" />
            </button>
          </div>

          {/* Aa Appearance & Reading Aids Popover */}
          {appearanceOpen && (
            <div
              className="absolute right-4 top-[54px] z-40 w-72 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-md)] space-y-4"
              data-testid="reader-appearance-popover"
            >
              {/* Theme */}
              <div className="space-y-1.5">
                <div className="text-xs text-[var(--text-tertiary)]">主题</div>
                <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]">
                  {(
                    [
                      { id: "paper", label: "宣纸" },
                      { id: "sepia", label: "暖羊皮" },
                      { id: "ink", label: "纯白" },
                      { id: "night", label: "暗夜" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTheme(opt.id)}
                      data-testid={`theme-opt-${opt.id}`}
                      aria-pressed={prefs.theme === opt.id}
                      className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        prefs.theme === opt.id
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Font Size */}
              <div className="space-y-1.5">
                <div className="text-xs text-[var(--text-tertiary)]">字号</div>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]">
                  {FONT_SIZE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFontSize(opt.id)}
                      data-testid={`fontsize-opt-${opt.id}`}
                      aria-pressed={prefs.fontSize === opt.id}
                      className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        prefs.fontSize === opt.id
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Font Family */}
              <div className="space-y-1.5">
                <div className="text-xs text-[var(--text-tertiary)]">字体</div>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]">
                  {FONT_FAMILY_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFontFamily(opt.id)}
                      data-testid={`fontfamily-opt-${opt.id}`}
                      aria-pressed={prefs.fontFamily === opt.id}
                      className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        prefs.fontFamily === opt.id
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-3 space-y-3">
                {/* Sentence structure global toggle */}
                <button
                  type="button"
                  onClick={() => setGlobalXrayDefault((v) => !v)}
                  data-testid="global-xray-toggle-btn"
                  aria-pressed={globalXrayDefault}
                  className="w-full flex items-center justify-between py-1 text-left cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                    句子成分
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                      globalXrayDefault
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "bg-[var(--bg-subtle)] text-[var(--text-tertiary)]"
                    }`}
                  >
                    {globalXrayDefault ? "已开启" : "已关闭"}
                  </span>
                </button>

                {/* Furigana setting (JA or tri-lingual relay only) */}
                {hasJapaneseContent && (
                  <div className="space-y-1.5">
                    <div className="text-xs text-[var(--text-tertiary)]">
                      注音
                    </div>
                    <div
                      className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]"
                      data-testid="furigana-segmented"
                    >
                      {FURIGANA_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFuriganaMode(opt.id)}
                          data-testid={`furigana-mode-${opt.id}`}
                          aria-pressed={furiganaMode === opt.id}
                          className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            furiganaMode === opt.id
                              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Overflow Menu Popover */}
          {moreOpen && (
            <div
              className="absolute right-4 top-[54px] z-40 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-[var(--shadow-md)] space-y-0.5"
              data-testid="reader-more-popover"
            >
              <button
                type="button"
                onClick={() => {
                  void toggleArticleReadStatus(activeBundle.articleId);
                  setMoreOpen(false);
                }}
                data-testid="more-mark-completed"
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <CheckCircle2
                  className={`w-4 h-4 ${
                    activeArticle?.read_status === "completed"
                      ? "text-[var(--success)]"
                      : "text-[var(--text-tertiary)]"
                  }`}
                />
                <span>
                  {activeArticle?.read_status === "completed"
                    ? "已读完"
                    : "标为已读"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  void toggleArticleFluencyLoop(activeBundle.articleId);
                  setMoreOpen(false);
                }}
                data-testid="more-add-fluency"
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <Headphones
                  className={`w-4 h-4 ${
                    activeArticle?.read_status === "fluency_loop"
                      ? "text-[var(--accent)]"
                      : "text-[var(--text-tertiary)]"
                  }`}
                />
                <span>
                  {activeArticle?.read_status === "fluency_loop"
                    ? "已在听单"
                    : "加入听单"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsPurifyOpen(true);
                  setMoreOpen(false);
                }}
                data-testid="more-save-note"
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <BookmarkPlus className="w-4 h-4 text-[var(--accent)]" />
                <span>保存为笔记</span>
              </button>

              {safeExternalUrl && (
                <a
                  href={safeExternalUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setMoreOpen(false)}
                  data-testid="more-original-url"
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-subtle)] transition-colors"
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>原文链接</span>
                </a>
              )}
            </div>
          )}
        </div>

        {/* Crisp 2px Reading Progress Bar */}
        <div
          className="h-[2px] w-full bg-[var(--bg-muted)]"
          data-testid="reader-progress-bar"
        >
          <div
            className="h-full bg-[var(--accent)] transition-all duration-150"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Dismissible Quiet TTS Language-Pack Notice */}
      {ttsNotice && (
        <div className="max-w-[680px] mx-auto px-5 pt-4">
          <div
            role="status"
            data-testid="reader-tts-notice"
            className="rounded-xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--highlight-ink)]"
          >
            <span>{ttsNotice}</span>
            <button
              type="button"
              onClick={clearTtsNotice}
              aria-label="关闭语音提示"
              className="p-1 rounded-md hover:bg-[var(--bg-surface)]/50 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Centered Book-Like Editorial Column (max-w-[680px]) */}
      <article className="max-w-[680px] mx-auto px-5 pt-7 pb-28">
        {/* Clean Editorial Header */}
        <header className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
            <span>{activeBundle.sourceMeta.publisher}</span>
            <span>·</span>
            <span>{formatDomainZh(activeBundle.domain)}</span>
            <span>·</span>
            <span>{formatLangZh(activeBundle.lang)}</span>
            {safeExternalUrl ? (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors"
              >
                <span>原文链接</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : isLocalPdfSource ? (
              <span className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11px]">
                <FileText className="w-3 h-3" />
                本地 PDF
              </span>
            ) : null}
          </div>

          <h1
            className="text-[24px] sm:text-[28px] font-bold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)]"
            style={{ fontFamily: readerFontStyle }}
          >
            {activeBundle.title}
          </h1>
        </header>

        {/* M5: 4-Exclusive Reading Lens Bar + AI Provenance */}
        <ReaderLensBar
          activeLens={activeLens}
          onChangeLens={(lens) => {
            setActiveLens(lens);
            setShowAllTranslations(lens === "veil");
            setGlobalXrayDefault(lens === "xray");
          }}
          aiMeta={activeBundle.aiMeta}
          hasPlainL2={activeBundle.paragraphs.some((p) =>
            p.sentences.some((s) => Boolean(s.plainL2Paraphrase))
          )}
          plainL2Active={showPlainL2}
          onTogglePlainL2={() => setShowPlainL2((v) => !v)}
        />

        {/* M5: 30s Pre-Read Warmup Sheet + Continuity Diff + Coverage Pill */}
        <PreReadWarmupSheet
          bundle={activeBundle}
          coreLang={effectiveCoreLang}
          forceExpanded={forceWarmupOpen}
          onForceExpandedConsumed={() => setForceWarmupOpen(false)}
        />

        {/* M5: Struggle Lifeline Pill (triggered on >=2 lookup/translation signals or hardcore band) */}
        <StruggleLifelinePill
          visible={
            !lifelineDismissed &&
            (struggleCount >= 2 ||
              activeBundle.coverageSummary?.difficultyBand === "hardcore")
          }
          plainL2Active={showPlainL2}
          onTogglePlainL2={() => setShowPlainL2((v) => !v)}
          onOpenWarmup={() => setForceWarmupOpen(true)}
          onStartListening={handleToggleAudio}
          onDismiss={() => setLifelineDismissed(true)}
        />

        {/* Collapsible Article Guide (Collapsed by Default) */}
        <section className="mt-5 rounded-xl bg-[var(--bg-subtle)]/75 overflow-hidden">
          <button
            type="button"
            onClick={() => setPulseExpanded((v) => !v)}
            aria-expanded={pulseExpanded}
            data-testid="reader-summary-toggle"
            className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <span>文章导读</span>
            {pulseExpanded ? (
              <ChevronDown className="w-4 h-4 text-[var(--text-tertiary)]" />
            ) : (
              <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)]" />
            )}
          </button>

          {pulseExpanded && (
            <div className="px-4 pb-4 pt-1 border-t border-[var(--border-subtle)] space-y-2.5 text-[14px] leading-relaxed">
              <p className="text-[var(--text-primary)]">
                {activeBundle.executivePulse.coreThesis}
              </p>
              {activeBundle.executivePulse.causalChain.length > 0 && (
                <ul className="space-y-1 text-[13px] text-[var(--text-secondary)] list-disc list-inside">
                  {activeBundle.executivePulse.causalChain.map((step, idx) => (
                    <li key={`${step}-${idx}`}>{step}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        {/* Continuous Borderless Prose Stream */}
        <div className="mt-7 space-y-6" style={{ fontFamily: readerFontStyle }}>
          {activeBundle.paragraphs.map((para, paraIdx) => {
            const isAudioActive =
              isCurrentArticleAudio &&
              isAudioActiveOrSeeked &&
              audioState.paragraphId === para.pid;
            const isFlagHighlighted = highlightedParagraphId === para.pid;
            const isFoldedExpanded = Boolean(expandedFoldedPids[para.pid]);
            const isFoldedCollapsed =
              para.isFoldedL1Concept && !isFoldedExpanded;
            const paraTargets = para.sentences.flatMap((s) => s.targets);
            const isPassed = Boolean(passedPids[para.pid]);

            return (
              <section
                key={para.pid}
                ref={(el) => {
                  paragraphRefs.current[para.pid] = el;
                }}
                data-pid={para.pid}
                data-paragraph-id={para.pid}
                data-active-audio={isAudioActive ? "true" : "false"}
                data-flag-highlighted={isFlagHighlighted ? "true" : "false"}
                className={`group relative transition-all ${
                  isFlagHighlighted
                    ? "border-l-2 border-[var(--highlight-ink)] bg-[var(--highlight-bg)]/20 rounded-r-lg pl-4 -ml-4 py-1"
                    : isAudioActive
                    ? "border-l-2 border-[var(--accent)] pl-4 -ml-4"
                    : ""
                }`}
              >
                {/* Folded background concept disclosure */}
                {para.isFoldedL1Concept && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedFoldedPids((prev) => ({
                        ...prev,
                        [para.pid]: !prev[para.pid],
                      }))
                    }
                    aria-expanded={isFoldedExpanded}
                    data-testid={`folded-concept-${para.pid}`}
                    className="w-full mb-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                  >
                    <span className="text-xs text-[var(--text-secondary)]">
                      {para.foldedSummaryZh ?? "背景知识（已掌握）"}
                    </span>
                    <span className="text-xs font-medium text-[var(--accent)] shrink-0">
                      {isFoldedExpanded ? "收起" : "展开"}
                    </span>
                  </button>
                )}

                {!isFoldedCollapsed && (
                  <div className="space-y-2.5">
                    {para.sentences.map((sent) => (
                      <SentenceCard
                        key={sent.sid}
                        articleId={activeBundle.articleId}
                        pid={para.pid}
                        paragraphAudioStartSec={para.audioStartSec}
                        effectiveCoreLang={effectiveCoreLang}
                        sentence={sent}
                        isFocused={focusedSentenceSid === sent.sid}
                        onFocusToggle={(sid) =>
                          setFocusedSentenceSid((prev) =>
                            prev === sid ? null : sid
                          )
                        }
                        isTranslationRevealed={revealedSentenceSid === sent.sid}
                        showGlobalTranslation={showAllTranslations}
                        onSetTranslationRevealed={(sid, reveal) => {
                          setRevealedSentenceSid(reveal ? sid : null);
                        }}
                        furiganaMode={furiganaMode}
                        defaultXrayActive={globalXrayDefault}
                        showPlainL2={showPlainL2}
                        onStruggleSignal={() =>
                          setStruggleCount((c) => c + 1)
                        }
                        onRequestAudio={onOpenAudioDock}
                        onOpenStudy={({ paragraphId, sentenceId, rawText }) => {
                          setActiveFlagId(null);
                          setHighlightedParagraphId(paragraphId);
                          setSelectedSentenceId(sentenceId);
                          setSelectedText(rawText);
                          setStudySheetTab("trackA");
                          setStudySheetOpen(true);
                        }}
                      />
                    ))}

                    {para.inlineAssets.map((asset) => (
                      <InlinePeekCapsule
                        key={`${activeBundle.articleId}:${asset.assetId}`}
                        articleId={activeBundle.articleId}
                        asset={asset}
                      />
                    ))}

                    {/* Quiet right-aligned paragraph checkmark */}
                    <div className="flex justify-end pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          void handleParagraphPass(para.pid, paraTargets)
                        }
                        data-testid={`pass-paragraph-${para.pid}`}
                        aria-label={`标记第 ${paraIdx + 1} 段已读`}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] transition-opacity cursor-pointer ${
                          isPassed
                            ? "text-[var(--success)] opacity-100"
                            : "text-[var(--text-tertiary)] opacity-45 hover:opacity-100 focus:opacity-100 hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Check className="w-3 h-3" />
                        <span>{isPassed ? "本段已读" : "标记已读"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>

        {/* M5: 60s Post-Read Consolidation Loop + Ephemeral Glossary */}
        <PostReadConsolidationCard
          bundle={activeBundle}
          coreLang={effectiveCoreLang}
          onOpenPurifyModal={() => setIsPurifyOpen(true)}
        />

        {/* Clean End-of-Article Footer */}
        <footer className="mt-10 pt-6 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void toggleArticleReadStatus(activeBundle.articleId)
              }
              data-testid="footer-mark-completed"
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                activeArticle?.read_status === "completed"
                  ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                  : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {activeArticle?.read_status === "completed" ? "已读完" : "标为已读"}
            </button>

            <button
              type="button"
              onClick={() =>
                void toggleArticleFluencyLoop(activeBundle.articleId)
              }
              data-testid="footer-add-fluency"
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                activeArticle?.read_status === "fluency_loop"
                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                  : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              }`}
            >
              <Headphones className="w-3.5 h-3.5" />
              {activeArticle?.read_status === "fluency_loop"
                ? "已在听单"
                : "加入听单"}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsPurifyOpen(true)}
            data-testid="footer-save-note"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            保存为笔记
          </button>
        </footer>

        {/* Collapsible Related Japanese / German Reading */}
        {activeBundle.triLingualRelayAttach && (
          <TriLingualRelayPanel
            articleId={activeBundle.articleId}
            relay={activeBundle.triLingualRelayAttach}
            furiganaMode={furiganaMode}
          />
        )}
      </article>

      {/* Sleek Mobile Study Bottom Sheet hosting DualTrackWarRoom */}
      {studySheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="精讲助手"
          data-testid="mobile-study-sheet"
          onClick={() => setStudySheetOpen(false)}
          className="fixed inset-0 z-40 flex flex-col justify-end bg-[var(--bg-overlay)] backdrop-blur-[2px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[680px] mx-auto max-h-[85vh] rounded-t-2xl border-t border-x border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-sheet)] overflow-hidden flex flex-col [&>aside]:!w-full [&>aside]:!border-l-0 [&>aside]:!static [&>aside]:!h-auto [&>aside]:max-h-[85vh]"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <DualTrackWarRoom
              articleId={activeBundle.articleId}
              lang={effectiveCoreLang}
              domain={activeBundle.domain}
              sentenceId={selectedSentenceId}
              selectedText={selectedText}
              onChangeSelectedText={setSelectedText}
              prewarmedBlueCard={prewarmedBlueCard}
              prewarmedGoldCard={prewarmedGoldCard}
              trackAResults={trackAResults}
              trackBThreads={trackBThreads}
              onRunTrackA={runTrackA}
              onRunTrackB={runTrackB}
              onPreviewTts={previewTts}
              onOpenPurifyModal={() => setIsPurifyOpen(true)}
              onClose={() => setStudySheetOpen(false)}
              activeTab={studySheetTab}
              onTabChange={setStudySheetTab}
              articleFlags={currentArticleFlags}
              articlesById={articlesById}
              activeFlagId={activeFlagId}
              onSelectFlag={handleSelectFlagInSheet}
              onResolveFlag={resolveFlag}
            />
          </div>
        </div>
      )}

      {/* Save as Note Card Modal */}
      <PurifyModal
        isOpen={isPurifyOpen}
        articleId={activeBundle.articleId}
        paragraphAnchor={highlightedParagraphId ?? "p1"}
        domain={activeBundle.domain}
        dossiers={dossiers}
        initialDraft={purifyDraft}
        onPurify={purifyToDossier}
        onClose={() => setIsPurifyOpen(false)}
        onGoToDossiers={() => {
          setStudySheetOpen(false);
          setDesktopTab("dossiers");
          onNavigateNotes?.();
        }}
      />
    </div>
  );
}
