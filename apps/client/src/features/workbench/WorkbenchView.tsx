import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  Command,
  Flag,
  Headphones,
  Languages,
  Mic,
  MoreHorizontal,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import type {
  BundleLang,
  CommuteFlagRow,
  CoreLang,
  ReadStatus,
  StudyArticleRow,
  StudySentence,
} from "@polyglot-intel/contracts";
import { SettingsConsole } from "@/features/settings";
import { useAppStore } from "@/store/useAppStore";
import { sliceByCodePoints } from "@/features/commute/sentenceSegmentation";
import {
  useReadingPrefs,
  type ReaderFontFamily,
  type ReaderFontSize,
  type ReadingTheme,
} from "../../lib/theme";
import { ArticleComparisonPane } from "./ArticleComparisonPane";
import { DeepDiveInbox } from "./DeepDiveInbox";
import { DualTrackWarRoom, type StudyDrawerTab } from "./DualTrackWarRoom";
import { IngestionModal } from "./IngestionModal";
import { PurifyModal } from "./PurifyModal";
import { TodayPlanBar } from "@/features/home/TodayPlanBar";
import {
  useReadingSessionTelemetry,
  type ReaderLens,
} from "@/features/reader";
import { CommandPalette } from "@/features/studio/CommandPalette";
import {
  DOMAIN_SHORT_LABELS,
  LANG_LABELS,
  clearPendingWorkbenchAnchor,
  extractPulseThesis,
  formatDurationLabel,
  formatTimeSec,
  normalizeCoreLang,
  parsePrewarmedBlueCard,
  parsePrewarmedGoldCard,
  readPendingWorkbenchAnchor,
} from "./types";

export interface WorkbenchViewProps {
  initialAnchor?: { articleId: string; paragraphId: string } | null;
  onOpenImport?: () => void;
  onNavigateNotes?: () => void;
  onOpenSettings?: () => void;
  onNavigateTab?: (tab: "read" | "review" | "notes" | "progress") => void;
  initialView?: "feed" | "reader";
}

type LangFilter = "all" | CoreLang;

const LANG_FILTER_OPTIONS: Array<{ value: LangFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "en", label: "英语" },
  { value: "ja", label: "日语" },
  { value: "de", label: "德语" },
];

const SPEED_CYCLE = [0.75, 1.0, 1.25, 1.5] as const;

const READ_STATUS_BADGE: Partial<Record<ReadStatus, string>> = {
  in_progress: "在读",
  completed: "已读",
  fluency_loop: "听读中",
};

function matchesLangFilter(lang: BundleLang, filter: LangFilter): boolean {
  if (filter === "all") return true;
  if (lang === "tri_relay") return filter === "en";
  return lang === filter;
}

export function WorkbenchView({
  initialAnchor = null,
  onOpenImport,
  onNavigateNotes,
  onOpenSettings,
  onNavigateTab,
  initialView,
}: WorkbenchViewProps) {
  const articles = useAppStore((s) => s.articles);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const activeBundle = useAppStore((s) => s.activeBundle);
  const bundlesById = useAppStore((s) => s.bundlesById);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setArticleReadStatus = useAppStore((s) => s.setArticleReadStatus);
  const toggleArticleReadStatus = useAppStore((s) => s.toggleArticleReadStatus);
  const toggleArticleFluencyLoop = useAppStore(
    (s) => s.toggleArticleFluencyLoop
  );
  const pullLiveNews = useAppStore((s) => s.pullLiveNews);

  const commuteFlags = useAppStore((s) => s.commuteFlags);
  const localVoiceMemos = useAppStore((s) => s.localVoiceMemos);
  const playVoiceMemo = useAppStore((s) => s.playVoiceMemo);
  const flagMoment = useAppStore((s) => s.flagMoment);
  const resolveFlag = useAppStore((s) => s.resolveFlag);
  const recordLookup = useAppStore((s) => s.recordLookup);
  const lookupAnyWord = useAppStore((s) => s.lookupAnyWord);
  const lookupWordInContext = useAppStore((s) => s.lookupWordInContext);
  const addWordToLexicalLedger = useAppStore((s) => s.addWordToLexicalLedger);
  const translateSentence = useAppStore((s) => s.translateSentence);
  const recordSelfInfer = useAppStore((s) => s.recordSelfInfer);
  const slashMastered = useAppStore((s) => s.slashMastered);
  const answerMcq = useAppStore((s) => s.answerMcq);

  const trackAResults = useAppStore((s) => s.trackAResults);
  const trackBThreads = useAppStore((s) => s.trackBThreads);
  const runTrackA = useAppStore((s) => s.runTrackA);
  const runTrackB = useAppStore((s) => s.runTrackB);
  const previewTts = useAppStore((s) => s.previewTts);

  const dossiers = useAppStore((s) => s.dossiers);
  const purifyToDossier = useAppStore((s) => s.purifyToDossier);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);

  const audioState = useAppStore((s) => s.audioState);
  const playbackRate = useAppStore((s) => s.playbackRate);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);
  const speakText = useAppStore((s) => s.speakText);
  const ttsNotice = useAppStore((s) => s.ttsNotice);
  const clearTtsNotice = useAppStore((s) => s.clearTtsNotice);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
  const isRecordingMemo = useAppStore((s) => s.isRecordingMemo);
  const startVoiceMemo = useAppStore((s) => s.startVoiceMemo);
  const stopVoiceMemoAndFlag = useAppStore((s) => s.stopVoiceMemoAndFlag);

  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);

  const { prefs, setTheme, setFontSize, setFontFamily } = useReadingPrefs();

  const [viewMode, setViewMode] = useState<"feed" | "reader">(() => {
    if (initialView) return initialView;
    if (initialAnchor || readPendingWorkbenchAnchor()) return "reader";
    return "feed";
  });
  const [langFilter, setLangFilter] = useState<LangFilter>("all");
  const [showInboxOnFeed, setShowInboxOnFeed] = useState(false);

  const [activeFlagId, setActiveFlagId] = useState<string | null>(null);
  const [highlightedParagraphId, setHighlightedParagraphId] = useState<
    string | null
  >(null);
  const [selectedSentenceId, setSelectedSentenceId] = useState<string | null>(
    null
  );
  const [selectedText, setSelectedText] = useState<string>("");
  const [revealedSentences, setRevealedSentences] = useState<
    Record<string, boolean>
  >({});

  // Reader progressive-disclosure state (Study Drawer CLOSED by default!)
  const [studyDrawerOpen, setStudyDrawerOpen] = useState(false);
  const [studyDrawerTab, setStudyDrawerTab] =
    useState<StudyDrawerTab>("trackA");
  const [showBilingual, setShowBilingual] = useState(
    () => prefs.readingLayer === "bilingual"
  );
  const [showSyntaxGlobal, setShowSyntaxGlobal] = useState(false);
  const [activeLens, setActiveLens] = useState<ReaderLens>(() =>
    prefs.readingLayer === "bilingual" ? "veil" : "clean"
  );
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [localSettingsOpen, setLocalSettingsOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [isPurifyOpen, setIsPurifyOpen] = useState(false);
  const [localImportOpen, setLocalImportOpen] = useState(false);
  const [audioToast, setAudioToast] = useState<string | null>(null);
  const [miniPlayerDismissed, setMiniPlayerDismissed] = useState(false);
  const [isPullingNews, setIsPullingNews] = useState(false);
  const [feedNotice, setFeedNotice] = useState<string | null>(null);

  const revealedRef = useRef<Record<string, boolean>>({});
  const lastAppliedAnchorKeyRef = useRef<string | null>(null);
  const prevArticlesLenRef = useRef<number>(articles.length);
  const suppressAutoReaderRef = useRef(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  // Consume initialAnchor prop (once per anchor change) or pending Dossier jump-back anchor
  useEffect(() => {
    if (initialAnchor) {
      const anchorKey = `${initialAnchor.articleId}:${initialAnchor.paragraphId}`;
      if (lastAppliedAnchorKeyRef.current === anchorKey) return;
      lastAppliedAnchorKeyRef.current = anchorKey;
      clearPendingWorkbenchAnchor();
      setHighlightedParagraphId(initialAnchor.paragraphId);
      setViewMode("reader");
      if (
        initialAnchor.articleId &&
        initialAnchor.articleId !== useAppStore.getState().activeArticleId
      ) {
        void selectArticle(initialAnchor.articleId);
      }
      return;
    }

    lastAppliedAnchorKeyRef.current = null;
    const pending = readPendingWorkbenchAnchor();
    if (!pending) return;
    clearPendingWorkbenchAnchor();
    setHighlightedParagraphId(pending.paragraphId);
    setViewMode("reader");
    if (
      pending.articleId &&
      pending.articleId !== useAppStore.getState().activeArticleId
    ) {
      void selectArticle(pending.articleId);
    }
  }, [initialAnchor, selectArticle]);

  // Auto-switch to reader when a new article is manually imported (not during RSS feed refresh)
  useEffect(() => {
    if (
      articles.length > prevArticlesLenRef.current &&
      !suppressAutoReaderRef.current
    ) {
      setViewMode("reader");
      setShowInboxOnFeed(false);
    }
    prevArticlesLenRef.current = articles.length;
  }, [articles.length]);

  // Re-open floating audio mini-player whenever playback starts
  useEffect(() => {
    if (audioState.isPlaying) {
      setMiniPlayerDismissed(false);
    }
  }, [audioState.isPlaying, audioState.articleId]);

  // Close top-bar popovers on Escape or outside click
  useEffect(() => {
    if (!appearanceOpen && !moreMenuOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAppearanceOpen(false);
        setMoreMenuOpen(false);
      }
    };
    const handleClick = (e: MouseEvent) => {
      if (
        toolbarRef.current &&
        !toolbarRef.current.contains(e.target as Node)
      ) {
        setAppearanceOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("mousedown", handleClick);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("mousedown", handleClick);
    };
  }, [appearanceOpen, moreMenuOpen]);

  const articlesById = useMemo(() => {
    const map: Record<string, StudyArticleRow> = {};
    for (const art of articles) {
      map[art.id] = art;
    }
    return map;
  }, [articles]);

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

  const activeArticle = activeArticleId ? articlesById[activeArticleId] : null;
  const activeDomain =
    activeBundle?.domain ?? activeArticle?.domain ?? "finance";
  const activeCoreLang = normalizeCoreLang(
    activeBundle?.lang ?? activeArticle?.lang ?? "en"
  );

  const visibleArticles = useMemo(
    () => articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE"),
    [articles]
  );

  const morningDigest = useMemo(
    () =>
      visibleArticles.find((a) => a.funnel_stage === "MORNING_DIGEST") ?? null,
    [visibleArticles]
  );

  const feedArticles = useMemo(() => {
    return visibleArticles.filter((art) => {
      if (langFilter === "all" && morningDigest && art.id === morningDigest.id) {
        return false;
      }
      return matchesLangFilter(art.lang, langFilter);
    });
  }, [visibleArticles, langFilter, morningDigest]);

  const unresolvedFlagsCount = useMemo(
    () => commuteFlags.filter((f) => f.inbox_status !== "resolved").length,
    [commuteFlags]
  );

  const currentArticleFlags = useMemo(() => {
    const aid = activeBundle?.articleId ?? activeArticleId;
    if (!aid) return [];
    return commuteFlags.filter((f) => f.article_id === aid);
  }, [commuteFlags, activeBundle?.articleId, activeArticleId]);

  const handleOpenImport = () => {
    if (onOpenImport) {
      onOpenImport();
    } else {
      setLocalImportOpen(true);
    }
  };

  const handleOpenSettings = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    const shellBtn =
      typeof document !== "undefined"
        ? document.querySelector<HTMLButtonElement>(
            '[data-testid="sync-settings-btn"]'
          )
        : null;
    if (shellBtn) {
      shellBtn.click();
    } else {
      setLocalSettingsOpen(true);
    }
  };

  const handleNavigateTab = (tab: "read" | "review" | "notes" | "progress") => {
    if (onNavigateTab) {
      onNavigateTab(tab);
      return;
    }
    if (tab === "read") {
      setDesktopTab("workbench");
      setViewMode("feed");
      return;
    }
    if (tab === "notes") {
      setDesktopTab("dossiers");
      onNavigateNotes?.();
      return;
    }
    if (tab === "progress") {
      setDesktopTab("dashboard");
      return;
    }
    if (tab === "review" && typeof document !== "undefined") {
      const reviewTabBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="nav-tab-review"]'
      );
      reviewTabBtn?.click();
    }
  };

  const handleSelectFlag = async (flag: CommuteFlagRow) => {
    setActiveFlagId(flag.id);
    setHighlightedParagraphId(flag.paragraph_id);
    setSelectedSentenceId(flag.sentence_id ?? null);
    setSelectedText(flag.selected_text ?? "");
    setStudyDrawerTab(
      flag.track_hint === "track_b_domain" ? "trackB" : "trackA"
    );
    setStudyDrawerOpen(true);
    setViewMode("reader");
    setShowInboxOnFeed(false);
    await selectArticle(flag.article_id);
  };

  const handleSelectArticle = async (articleId: string) => {
    setActiveFlagId(null);
    setHighlightedParagraphId(null);
    setSelectedSentenceId(null);
    setSelectedText("");
    await selectArticle(articleId);
  };

  const handleOpenArticleInReader = async (articleId: string) => {
    await handleSelectArticle(articleId);
    setViewMode("reader");
  };

  const handleRevealSentence = async (params: {
    articleId: string;
    paragraphId: string;
    sentence: StudySentence;
    coreLang: CoreLang;
  }) => {
    const key = `${params.articleId}:${params.paragraphId}:${params.sentence.sid}`;
    if (revealedRef.current[key] || revealedSentences[key]) return;
    revealedRef.current[key] = true;

    setRevealedSentences((prev) => ({ ...prev, [key]: true }));

    for (const target of params.sentence.targets) {
      const [start, end] = target.charRange;
      const surface =
        end > start
          ? sliceByCodePoints(params.sentence.rawText, start, end)
          : target.lemma;
      await recordLookup(params.coreLang, target.lemma, surface, {
        articleId: params.articleId,
        pid: params.paragraphId,
      });
    }
  };

  const handleToggleArticleAudio = async (targetArticleId?: string) => {
    const aid = targetArticleId ?? activeBundle?.articleId ?? activeArticleId;
    if (!aid) return;
    if (audioState.articleId === aid && audioState.isPlaying) {
      await pauseAudio();
      return;
    }
    if (audioState.articleId === aid && !audioState.isPlaying) {
      await resumeAudio();
      return;
    }
    const bundle = bundlesById[aid] ?? activeBundle;
    const firstPara = bundle?.paragraphs[0];
    await playArticleParagraph(
      aid,
      firstPara?.pid ?? "p1",
      firstPara?.audioStartSec ?? 0
    );
  };

  const showQuickToast = (msg: string) => {
    setAudioToast(msg);
    setTimeout(() => {
      setAudioToast((curr) => (curr === msg ? null : curr));
    }, 2000);
  };

  const handleMiniPlayerFlag = async () => {
    const aid = audioState.articleId ?? activeBundle?.articleId ?? activeArticleId;
    if (!aid) return;
    await flagMoment({
      articleId: aid,
      paragraphId: audioState.paragraphId ?? "p1",
      audioSec: audioState.positionSec,
      trackHint: "both",
    });
    showQuickToast("已标记当前段落");
  };

  const handlePullLiveNews = async () => {
    setIsPullingNews(true);
    setFeedNotice(null);
    suppressAutoReaderRef.current = true;
    try {
      const res = await pullLiveNews(langFilter);
      setFeedNotice(
        res.message ||
          (res.addedCount > 0
            ? `已拉取 ${res.addedCount} 篇最新外刊`
            : "当前已是最新内容")
      );
    } catch (err) {
      setFeedNotice(
        err instanceof Error ? err.message : "拉取外刊失败，请检查网络连接。"
      );
    } finally {
      setIsPullingNews(false);
      setTimeout(() => {
        suppressAutoReaderRef.current = false;
      }, 0);
    }
  };

  const handleCyclePlaybackRate = async () => {
    const idx = SPEED_CYCLE.findIndex((r) => Math.abs(r - playbackRate) < 0.05);
    const nextRate = SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length];
    await setPlaybackRate(nextRate);
    showQuickToast(`播放倍速 ${nextRate === 1 ? "1x" : `${nextRate}x`}`);
  };

  const handleMiniPlayerVoiceMemo = async () => {
    const aid = audioState.articleId ?? activeBundle?.articleId ?? activeArticleId;
    if (!aid) return;
    try {
      if (!isRecordingMemo) {
        const started = await startVoiceMemo();
        if (!started) {
          showQuickToast("无法启动录音，请检查麦克风权限");
        }
      } else {
        await stopVoiceMemoAndFlag({
          articleId: aid,
          paragraphId: audioState.paragraphId ?? "p1",
          trackHint: "both",
        });
        showQuickToast("语音笔记已保存");
      }
    } catch (err) {
      showQuickToast(
        err instanceof Error ? err.message : "语音录制失败，请稍后重试"
      );
    }
  };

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
        activeBundle?.executivePulse.coreThesis ??
        activeArticle?.title ??
        "",
      causalDominoes:
        goldSource?.causal_points.length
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

  const handleChangeLens = (lens: ReaderLens) => {
    setActiveLens(lens);
    setShowBilingual(lens === "veil");
    setShowSyntaxGlobal(lens === "xray");
  };

  useReadingSessionTelemetry({
    bundle: viewMode === "reader" ? activeBundle : null,
    coreLang: activeCoreLang,
    audioPlaying: audioState.isPlaying,
    isOffline: isOfflineSimulated,
    completed: activeArticle?.read_status === "completed",
  });

  // IME-safe Desktop Studio Hotkeys (Cmd/Ctrl+K, 1-4 lenses, v veil, g drawer, j/k sentence, [/] article, f flag, Space audio)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || (e as { keyCode?: number }).keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
        return;
      }

      if (isEditable || commandPaletteOpen || isPurifyOpen || localImportOpen) {
        return;
      }

      if (viewMode !== "reader") return;

      const key = e.key;
      if (key === "1") {
        handleChangeLens("clean");
      } else if (key === "2") {
        handleChangeLens("vocab");
      } else if (key === "3") {
        handleChangeLens("veil");
      } else if (key === "4") {
        handleChangeLens("xray");
      } else if (key === "v") {
        setShowBilingual((prev) => {
          const next = !prev;
          setActiveLens(next ? "veil" : "clean");
          return next;
        });
      } else if (key === "g") {
        setStudyDrawerOpen((v) => !v);
      } else if (key === "j" || key === "k") {
        const sents =
          activeBundle?.paragraphs.flatMap((p) =>
            p.sentences.map((s) => ({ pid: p.pid, sid: s.sid, rawText: s.rawText }))
          ) ?? [];
        if (sents.length === 0) return;
        const idx = sents.findIndex((s) => s.sid === selectedSentenceId);
        const nextIdx =
          key === "j"
            ? idx < 0
              ? 0
              : Math.min(sents.length - 1, idx + 1)
            : idx <= 0
            ? 0
            : idx - 1;
        const picked = sents[nextIdx];
        if (picked) {
          setHighlightedParagraphId(picked.pid);
          setSelectedSentenceId(picked.sid);
          setSelectedText(picked.rawText);
        }
      } else if (key === "[" || key === "]") {
        if (visibleArticles.length < 2) return;
        const curIdx = visibleArticles.findIndex((a) => a.id === activeArticleId);
        if (curIdx < 0) return;
        const nextIdx =
          key === "]"
            ? (curIdx + 1) % visibleArticles.length
            : (curIdx - 1 + visibleArticles.length) % visibleArticles.length;
        const targetArt = visibleArticles[nextIdx];
        if (targetArt) void handleSelectArticle(targetArt.id);
      } else if (key === "f") {
        void handleMiniPlayerFlag();
      } else if (key === " " && !(target instanceof HTMLButtonElement)) {
        e.preventDefault();
        void handleToggleArticleAudio();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const activeAudioArticle = audioState.articleId
    ? articlesById[audioState.articleId]
    : null;
  const audioProgressPct =
    audioState.durationSec > 0
      ? Math.min(100, (audioState.positionSec / audioState.durationSec) * 100)
      : 0;

  return (
    <div
      data-testid="workbench-view"
      className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col"
    >
      {/* VIEW 1: READING HOME (FEED) */}
      {viewMode === "feed" ? (
        <div
          data-testid="reading-home-feed"
          className="w-full max-w-[760px] mx-auto px-6 sm:px-8 py-8 space-y-6 pb-24"
        >
          {/* Clean Header */}
          <header className="flex items-center justify-between gap-4">
            <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              阅读
            </h1>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="pull-live-news-btn"
                disabled={isPullingNews}
                onClick={() => void handlePullLiveNews()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] disabled:opacity-55 text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isPullingNews ? "animate-spin" : ""}`}
                />
                <span>{isPullingNews ? "拉取中..." : "拉取外刊"}</span>
              </button>
              {!onOpenImport && (
                <button
                  type="button"
                  onClick={handleOpenImport}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-sm font-medium shadow-[var(--shadow-xs)] transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>导入文章</span>
                </button>
              )}
            </div>
          </header>

          {feedNotice && (
            <div
              role="status"
              data-testid="feed-pull-notice"
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs text-[var(--text-secondary)] shadow-[var(--shadow-xs)]"
            >
              <span>{feedNotice}</span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setFeedNotice(null)}
                className="p-0.5 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Language Filter Pills + 待整理 (N) Pill */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="tablist"
              aria-label="按语种筛选文章"
            >
              {LANG_FILTER_OPTIONS.map((opt) => {
                const isActive = !showInboxOnFeed && langFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      setShowInboxOnFeed(false);
                      setLangFilter(opt.value);
                    }}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors ${
                      isActive
                        ? "bg-[var(--text-primary)] text-[var(--text-inverse)]"
                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {commuteFlags.length > 0 && (
              <button
                type="button"
                data-testid="toggle-inbox-pill"
                aria-pressed={showInboxOnFeed}
                onClick={() => setShowInboxOnFeed((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                  showInboxOnFeed
                    ? "bg-[var(--highlight-bg)] text-[var(--highlight-ink)] border-[var(--highlight-border)]"
                    : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <Flag className="w-3.5 h-3.5 text-[var(--highlight-ink)]" />
                <span>
                  {unresolvedFlagsCount > 0
                    ? `待整理 (${unresolvedFlagsCount})`
                    : `我的标记 (${commuteFlags.length})`}
                </span>
              </button>
            )}
          </div>

          {/* Toggle between Clean DeepDiveInbox and Editorial Reading Feed */}
          {showInboxOnFeed ? (
            <DeepDiveInbox
              flags={commuteFlags}
              articlesById={articlesById}
              activeFlagId={activeFlagId}
              onSelectFlag={handleSelectFlag}
              onResolveFlag={resolveFlag}
              localVoiceMemos={localVoiceMemos}
              onPlayVoiceMemo={playVoiceMemo}
            />
          ) : (
            <div className="space-y-6">
              {/* M5: TodayHub Plan Bar (default 20分精读) */}
              <TodayPlanBar
                onOpenArticle={(id) => void handleOpenArticleInReader(id)}
                onStartGuidedSample={() => {
                  const first = feedArticles[0] ?? morningDigest;
                  if (first) void handleOpenArticleInReader(first.id);
                }}
              />

              {/* Compact 今日精选 Morning Brief Strip */}
              {morningDigest && langFilter === "all" && (
                <section
                  data-testid="morning-brief-strip"
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-[var(--shadow-xs)] flex items-center justify-between gap-4 hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                  onClick={() => void handleOpenArticleInReader(morningDigest.id)}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-xs text-[var(--highlight-ink)] font-medium">
                      <span>今日精选</span>
                      <span className="text-[var(--text-tertiary)] font-normal tabular-nums">
                        · {formatDurationLabel(morningDigest.audio_duration_sec)}
                      </span>
                    </div>
                    <h2 className="text-base font-semibold text-[var(--text-primary)] line-clamp-1">
                      {morningDigest.title}
                    </h2>
                    {extractPulseThesis(morningDigest) && (
                      <p className="text-xs leading-relaxed text-[var(--text-secondary)] line-clamp-1">
                        {extractPulseThesis(morningDigest)}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="播放今日精选"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleToggleArticleAudio(morningDigest.id);
                    }}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white text-xs font-medium transition-colors"
                  >
                    {audioState.articleId === morningDigest.id &&
                    audioState.isPlaying ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>暂停</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>播放</span>
                      </>
                    )}
                  </button>
                </section>
              )}

              {/* Clean Hairline-Divided Editorial Article List */}
              {feedArticles.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-14 text-center space-y-3">
                  <p className="text-sm text-[var(--text-tertiary)]">
                    暂无待读文章，导入一篇外刊或 PDF 开始阅读吧。
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenImport}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-xs font-medium text-[var(--text-primary)] transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    导入文章
                  </button>
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {feedArticles.map((art) => {
                    const summary = extractPulseThesis(art);
                    const statusLabel = READ_STATUS_BADGE[art.read_status];
                    const isPlayingThis =
                      audioState.articleId === art.id && audioState.isPlaying;
                    const cachedBundle = bundlesById[art.id];
                    const hasTextReady = Boolean(cachedBundle || art.r2_bundle_key);
                    const hasAudioReady = Boolean(
                      cachedBundle?.audioTrack?.r2Key || art.r2_audio_key
                    );
                    const coveragePct =
                      cachedBundle?.coverageSummary?.estimatedCoveragePct;

                    return (
                      <li key={art.id} data-testid={`feed-article-${art.id}`}>
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => void handleOpenArticleInReader(art.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              void handleOpenArticleInReader(art.id);
                            }
                          }}
                          className="group py-5 px-3 -mx-3 rounded-xl hover:bg-[var(--bg-subtle)]/65 transition-colors cursor-pointer flex items-start justify-between gap-4 focus:outline-none"
                        >
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--text-tertiary)] tabular-nums">
                              <span>{DOMAIN_SHORT_LABELS[art.domain]}</span>
                              <span>·</span>
                              <span>{LANG_LABELS[art.lang]}</span>
                              <span>·</span>
                              <span>
                                {formatDurationLabel(art.audio_duration_sec)}
                              </span>
                              {hasTextReady && (
                                <span className="px-1.5 rounded bg-[var(--bg-subtle)] text-[10px] font-medium text-[var(--text-secondary)]">
                                  文
                                </span>
                              )}
                              {hasAudioReady && (
                                <span className="px-1.5 rounded bg-[var(--accent-soft)] text-[10px] font-medium text-[var(--accent)]">
                                  音
                                </span>
                              )}
                              {typeof coveragePct === "number" && (
                                <span className="text-[11px] text-[var(--success)]">
                                  · 覆盖 {coveragePct.toFixed(0)}%
                                </span>
                              )}
                              {statusLabel && (
                                <>
                                  <span>·</span>
                                  <span className="text-[var(--text-secondary)]">
                                    {statusLabel}
                                  </span>
                                </>
                              )}
                              {art.is_pinned && (
                                <>
                                  <span>·</span>
                                  <span className="text-[var(--highlight-ink)]">
                                    已置顶
                                  </span>
                                </>
                              )}
                            </div>

                            <h3
                              style={{ fontFamily: "var(--font-serif)" }}
                              className="text-[18px] font-semibold leading-[1.4] tracking-[-0.01em] text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors line-clamp-2"
                            >
                              {art.title}
                            </h3>

                            {summary && (
                              <p className="text-sm leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                                {summary}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            aria-label={`朗读 ${art.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleArticleAudio(art.id);
                            }}
                            className={`mt-1 w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                              isPlayingThis
                                ? "bg-[var(--accent)] text-white"
                                : "text-[var(--text-tertiary)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                            }`}
                          >
                            {isPlayingThis ? (
                              <Pause className="w-4 h-4" />
                            ) : (
                              <Play className="w-4 h-4 ml-0.5" />
                            )}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      ) : (
        /* VIEW 2: FULL-FOCUS ARTICLE READER (80%+ CLEAN CANVAS!) */
        <div
          data-testid="full-focus-reader"
          className="flex flex-col flex-1 min-h-screen"
        >
          {/* Sticky 52px Top Reader Bar */}
          <div
            ref={toolbarRef}
            className="sticky top-0 z-30 h-[52px] bg-[var(--bg-canvas)]/92 backdrop-blur-md border-b border-[var(--border-subtle)] px-4 sm:px-6 flex items-center justify-between gap-3"
          >
            {/* Left: Back to Reading Home + ≥1280px Sidebar Toggle + Subtle Article Switcher */}
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                aria-label="切换左侧文章栏"
                title="显示/收起文章栏"
                data-testid="toggle-left-sidebar-btn"
                onClick={() => setLeftSidebarOpen((v) => !v)}
                className="hidden xl:inline-flex items-center justify-center w-8 h-8 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setAppearanceOpen(false);
                  setMoreMenuOpen(false);
                  setViewMode("feed");
                }}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>文章列表</span>
              </button>

              {articles.length > 0 && (
                <>
                  <span className="h-4 w-px bg-[var(--border-subtle)] shrink-0" />
                  <select
                    aria-label="切换文章"
                    value={activeArticleId ?? articles[0]?.id ?? ""}
                    onChange={(e) => void handleSelectArticle(e.target.value)}
                    className="max-w-[200px] sm:max-w-[300px] truncate bg-transparent text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none cursor-pointer"
                  >
                    {articles.map((art) => (
                      <option
                        key={art.id}
                        value={art.id}
                        className="bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      >
                        {art.title}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>

            {/* Right: Crisp Controls (⌘K, 🎧, 译, Aa, ✨ 精讲, ⋯) */}
            <div className="flex items-center gap-1 shrink-0 relative">
              <button
                type="button"
                data-testid="open-command-palette-btn"
                aria-label="快捷命令面板"
                title="快捷命令 (Ctrl/Cmd+K)"
                onClick={() => setCommandPaletteOpen(true)}
                className="hidden md:inline-flex items-center gap-1 px-2 h-8 rounded-lg text-[11px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--bg-subtle)] border border-[var(--border-subtle)] transition-colors cursor-pointer mr-1"
              >
                <Command className="w-3 h-3" />
                <span>K</span>
              </button>
              {/* 1. Audio Toggle */}
              <button
                type="button"
                aria-label={
                  audioState.isPlaying &&
                  audioState.articleId ===
                    (activeBundle?.articleId ?? activeArticleId)
                    ? "暂停朗读"
                    : "朗读文章"
                }
                onClick={() => void handleToggleArticleAudio()}
                className={`inline-flex items-center justify-center w-9 h-9 rounded-lg transition-colors ${
                  audioState.isPlaying &&
                  audioState.articleId ===
                    (activeBundle?.articleId ?? activeArticleId)
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Headphones className="w-4 h-4" />
              </button>

              {/* 2. Bilingual Translation Toggle */}
              <button
                type="button"
                aria-label="双语译文"
                aria-pressed={showBilingual}
                onClick={() => setShowBilingual((v) => !v)}
                className={`inline-flex items-center justify-center w-9 h-9 rounded-lg text-sm font-medium transition-colors ${
                  showBilingual
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                译
              </button>

              {/* 3. Aa Reading Appearance Popover Trigger */}
              <button
                type="button"
                aria-label="阅读设置"
                aria-expanded={appearanceOpen}
                onClick={() => {
                  setMoreMenuOpen(false);
                  setAppearanceOpen((v) => !v);
                }}
                className={`inline-flex items-center justify-center px-2.5 h-9 rounded-lg text-sm font-medium transition-colors ${
                  appearanceOpen
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                Aa
              </button>

              {/* 4. ✨ 精讲 Study Drawer Toggle (CLOSED by default!) */}
              <button
                type="button"
                aria-label="精讲助手"
                aria-expanded={studyDrawerOpen}
                onClick={() => setStudyDrawerOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 h-9 rounded-lg text-xs font-medium transition-colors ${
                  studyDrawerOpen
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>精讲</span>
              </button>

              {/* 5. ⋯ More Actions Overflow Trigger */}
              <button
                type="button"
                aria-label="更多操作"
                aria-expanded={moreMenuOpen}
                onClick={() => {
                  setAppearanceOpen(false);
                  setMoreMenuOpen((v) => !v);
                }}
                className={`inline-flex items-center justify-center w-9 h-9 rounded-lg transition-colors ${
                  moreMenuOpen
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {/* Aa Appearance Popover */}
              {appearanceOpen && (
                <div
                  data-testid="appearance-popover"
                  className="absolute right-0 top-[46px] z-40 w-[264px] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-md)] p-4 space-y-4"
                >
                  {/* Theme */}
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-[var(--text-secondary)]">
                      主题
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: "paper", label: "宣纸" },
                          { id: "sepia", label: "暖羊皮" },
                          { id: "ink", label: "纯白" },
                          { id: "night", label: "暗夜" },
                        ] as Array<{ id: ReadingTheme; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTheme(opt.id)}
                          className={`py-1.5 px-2 rounded-lg text-xs font-medium border transition-colors ${
                            prefs.theme === opt.id
                              ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Font Size */}
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-[var(--text-secondary)]">
                      字号
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: "sm", label: "小" },
                          { id: "md", label: "中" },
                          { id: "lg", label: "大" },
                        ] as Array<{ id: ReaderFontSize; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFontSize(opt.id)}
                          className={`py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            prefs.fontSize === opt.id
                              ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Font Family */}
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-[var(--text-secondary)]">
                      字体
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: "sans", label: "无衬线" },
                          { id: "serif", label: "衬线体" },
                        ] as Array<{ id: ReaderFontFamily; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFontFamily(opt.id)}
                          className={`py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            prefs.fontFamily === opt.id
                              ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Syntax Highlights Toggle */}
                  <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      显示句子成分
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={showSyntaxGlobal}
                      onClick={() => setShowSyntaxGlobal((v) => !v)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                        showSyntaxGlobal
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {showSyntaxGlobal ? "已开启" : "关闭"}
                    </button>
                  </div>
                </div>
              )}

              {/* ⋯ Overflow Menu */}
              {moreMenuOpen && (
                <div
                  data-testid="reader-more-menu"
                  role="menu"
                  className="absolute right-0 top-[46px] z-40 w-[200px] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-md)] py-1.5"
                >
                  {activeArticle && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          void toggleArticleReadStatus(activeArticle.id);
                          setMoreMenuOpen(false);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] flex items-center gap-2 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                        <span>
                          {activeArticle.read_status === "completed"
                            ? "已读完"
                            : "标为已读"}
                        </span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          void toggleArticleFluencyLoop(activeArticle.id);
                          setMoreMenuOpen(false);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] flex items-center gap-2 cursor-pointer"
                      >
                        <Headphones className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>
                          {activeArticle.read_status === "fluency_loop"
                            ? "已在听单"
                            : "加入听单"}
                        </span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    disabled={!(activeBundle?.articleId ?? activeArticleId)}
                    onClick={() => {
                      setIsPurifyOpen(true);
                      setMoreMenuOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-40 flex items-center gap-2"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>保存为笔记</span>
                  </button>

                  <div className="my-1 border-t border-[var(--border-subtle)]" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowBilingual((v) => !v);
                      setMoreMenuOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>{showBilingual ? "隐藏双语译文" : "开启双语译文"}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* ≥1280px 3-Pane Studio: Collapsible 260px Left Article Rail + ≥584px Reading Canvas + Optional 380px Right Study Drawer */}
          <div className="flex flex-1 min-w-0">
            {leftSidebarOpen && (
              <aside
                data-testid="desktop-left-article-rail"
                aria-label="文章导航栏"
                className="hidden xl:flex flex-col w-[260px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 max-h-[calc(100vh-52px)] sticky top-[52px] overflow-y-auto"
              >
                <div className="px-3.5 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--text-primary)]">
                    今日阅读 ({visibleArticles.length})
                  </span>
                  {unresolvedFlagsCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[var(--highlight-bg)] text-[var(--highlight-ink)] text-[10px] font-medium tabular-nums">
                      标记 {unresolvedFlagsCount}
                    </span>
                  )}
                </div>
                <ul className="divide-y divide-[var(--border-subtle)] p-2 space-y-1">
                  {visibleArticles.map((art) => {
                    const isCurrent = art.id === activeArticleId;
                    return (
                      <li key={`rail-${art.id}`}>
                        <button
                          type="button"
                          onClick={() => void handleSelectArticle(art.id)}
                          className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors cursor-pointer space-y-1 ${
                            isCurrent
                              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                              : "hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-tertiary)]">
                            <span>{LANG_LABELS[art.lang]}</span>
                            <span>·</span>
                            <span>{DOMAIN_SHORT_LABELS[art.domain]}</span>
                          </div>
                          <div className="text-xs font-medium leading-snug line-clamp-2">
                            {art.title}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </aside>
            )}

            <div className="flex-1 min-w-0">
              <ArticleComparisonPane
                articles={articles}
                activeArticleId={activeArticleId}
                activeBundle={activeBundle}
                highlightedParagraphId={highlightedParagraphId}
                selectedSentenceId={selectedSentenceId}
                revealedSentences={revealedSentences}
                onSelectArticle={handleSelectArticle}
                onSelectSentence={({ paragraphId, sentenceId, rawText }) => {
                  setActiveFlagId(null);
                  setHighlightedParagraphId(paragraphId);
                  setSelectedSentenceId(sentenceId);
                  setSelectedText(rawText);
                  setStudyDrawerTab("trackA");
                  setStudyDrawerOpen(true);
                }}
                onRevealSentence={handleRevealSentence}
                onLookupTarget={(lang, lemma, surface, scope) =>
                  recordLookup(lang, lemma, surface, scope)
                }
                onSpeakText={speakText}
                onLookupAnyWord={lookupAnyWord}
                onLookupWordInContext={lookupWordInContext}
                onAddWordToLedger={addWordToLexicalLedger}
                onTranslateSentence={translateSentence}
                onRecordSelfInfer={recordSelfInfer}
                activeLens={activeLens}
                onChangeLens={handleChangeLens}
                showBilingual={showBilingual}
                showSyntaxGlobal={showSyntaxGlobal}
                readerFontFamily={prefs.fontFamily}
                playingParagraphId={
                  audioState.isPlaying &&
                  audioState.articleId ===
                    (activeBundle?.articleId ?? activeArticleId)
                    ? audioState.paragraphId
                    : null
                }
                onPlayParagraph={(pid, startSec) => {
                  const aid = activeBundle?.articleId ?? activeArticleId;
                  if (!aid) return;
                  setMiniPlayerDismissed(false);
                  return playArticleParagraph(aid, pid, startSec);
                }}
                onFlagSentence={async ({
                  articleId: aid,
                  paragraphId,
                  sentenceId,
                  rawText,
                  audioSec,
                }) => {
                  await flagMoment({
                    articleId: aid,
                    paragraphId,
                    sentenceId,
                    selectedText: rawText,
                    audioSec,
                    trackHint: "both",
                  });
                }}
                onSlashMastered={slashMastered}
                onAnswerMcq={answerMcq}
                onSetReadStatus={(status) => {
                  const aid = activeBundle?.articleId ?? activeArticleId;
                  if (!aid) return;
                  return setArticleReadStatus(aid, status);
                }}
                onToggleReadStatus={() => {
                  const aid = activeBundle?.articleId ?? activeArticleId;
                  if (!aid) return;
                  return toggleArticleReadStatus(aid);
                }}
                onToggleFluencyLoop={() => {
                  const aid = activeBundle?.articleId ?? activeArticleId;
                  if (!aid) return;
                  return toggleArticleFluencyLoop(aid);
                }}
                onOpenPurifyModal={() => setIsPurifyOpen(true)}
                isOffline={isOfflineSimulated}
                unlockedKana={unlockedKana}
                unlockedPhonemes={unlockedPhonemes}
                onToggleKana={toggleKana}
                onTogglePhoneme={togglePhoneme}
              />
            </div>

            {/* Collapsible Right 380px Study Drawer (CLOSED by default!) */}
            {studyDrawerOpen && (
              <DualTrackWarRoom
                articleId={activeBundle?.articleId ?? activeArticleId}
                lang={activeCoreLang}
                domain={activeDomain}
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
                onClose={() => setStudyDrawerOpen(false)}
                activeTab={studyDrawerTab}
                onTabChange={setStudyDrawerTab}
                articleFlags={currentArticleFlags}
                articlesById={articlesById}
                activeFlagId={activeFlagId}
                onSelectFlag={handleSelectFlag}
                onResolveFlag={resolveFlag}
              />
            )}
          </div>
        </div>
      )}

      {/* Dismissible TTS Notice Banner when mini-player is hidden */}
      {ttsNotice && (!audioState.articleId || miniPlayerDismissed) && (
        <div
          role="status"
          data-testid="tts-notice-banner"
          className="fixed bottom-5 left-1/2 lg:left-[calc(50%+28px)] -translate-x-1/2 z-30 w-[min(560px,calc(100%-2rem))] rounded-xl bg-[var(--bg-surface)] border border-[var(--highlight-border)] shadow-[var(--shadow-sm)] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--highlight-ink)]"
        >
          <span>{ttsNotice}</span>
          <button
            type="button"
            aria-label="关闭语音提示"
            onClick={() => clearTtsNotice()}
            className="p-1 rounded-lg hover:bg-[var(--bg-subtle)] shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Audio Mini-Player — stays visible when PAUSED until dismissed via × */}
      {audioState.articleId && !miniPlayerDismissed && (
        <div
          data-testid="floating-audio-player"
          aria-label="音频播放器"
          className="fixed bottom-5 left-1/2 lg:left-[calc(50%+28px)] -translate-x-1/2 z-30 w-[min(640px,calc(100%-2rem))] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-md)] overflow-hidden"
        >
          {ttsNotice && (
            <div
              role="status"
              data-testid="tts-notice-banner"
              className="px-3.5 py-1.5 bg-[var(--highlight-bg)]/60 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[11px] text-[var(--highlight-ink)]"
            >
              <span className="truncate">{ttsNotice}</span>
              <button
                type="button"
                aria-label="关闭语音提示"
                onClick={() => clearTtsNotice()}
                className="p-0.5 rounded hover:bg-[var(--bg-surface)]/70 shrink-0 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Scrubber along top edge */}
          <div className="relative h-1 w-full bg-[var(--bg-muted)]">
            <div
              className="h-full bg-[var(--accent)] transition-all"
              style={{ width: `${audioProgressPct}%` }}
            />
            <input
              type="range"
              min={0}
              max={Math.max(1, audioState.durationSec)}
              value={Math.min(audioState.positionSec, audioState.durationSec)}
              aria-label="音频播放进度"
              onChange={(e) => void seekAudio(Number(e.target.value))}
              className="absolute inset-0 w-full h-3 -top-1 opacity-0 cursor-pointer"
            />
          </div>

          <div className="h-[52px] px-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-label="后退 10 秒"
                onClick={() =>
                  void seekAudio(Math.max(0, audioState.positionSec - 10))
                }
                className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label={audioState.isPlaying ? "暂停" : "继续播放"}
                onClick={() =>
                  void (audioState.isPlaying ? pauseAudio() : resumeAudio())
                }
                className="w-8 h-8 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                {audioState.isPlaying ? (
                  <Pause className="w-4 h-4" />
                ) : (
                  <Play className="w-4 h-4 ml-0.5" />
                )}
              </button>
              <button
                type="button"
                aria-label="前进 10 秒"
                onClick={() =>
                  void seekAudio(
                    Math.min(
                      audioState.durationSec,
                      audioState.positionSec + 10
                    )
                  )
                }
                className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <RotateCw className="w-4 h-4" />
              </button>
            </div>

            <div className="min-w-0 flex-1 flex items-center gap-2">
              <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                {audioToast ??
                  activeAudioArticle?.title ??
                  (audioState.isPlaying ? "正在朗读" : "已暂停")}
              </span>
              <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                {formatTimeSec(audioState.positionSec)} /{" "}
                {formatTimeSec(audioState.durationSec)}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid="mini-player-speed-btn"
                aria-label="调整播放语速"
                onClick={() => void handleCyclePlaybackRate()}
                className="px-2 py-1 rounded-lg text-[11px] font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                {playbackRate === 1 ? "1x" : `${playbackRate}x`}
              </button>
              <button
                type="button"
                aria-label="标记当前段落"
                onClick={() => void handleMiniPlayerFlag()}
                className="p-1.5 rounded-lg text-[var(--highlight-ink)] hover:bg-[var(--highlight-bg)] transition-colors cursor-pointer"
              >
                <Flag className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label={isRecordingMemo ? "结束语音笔记" : "语音笔记"}
                onClick={() => void handleMiniPlayerVoiceMemo()}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  isRecordingMemo
                    ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                {isRecordingMemo ? (
                  <Square className="w-4 h-4" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                aria-label="关闭播放器"
                onClick={() => {
                  void pauseAudio();
                  setMiniPlayerDismissed(true);
                }}
                className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save as Note Card Modal */}
      {(activeBundle?.articleId ?? activeArticleId) && (
        <PurifyModal
          isOpen={isPurifyOpen}
          articleId={(activeBundle?.articleId ?? activeArticleId)!}
          paragraphAnchor={highlightedParagraphId ?? "p1"}
          domain={activeDomain}
          dossiers={dossiers}
          initialDraft={purifyDraft}
          onPurify={purifyToDossier}
          onClose={() => setIsPurifyOpen(false)}
          onGoToDossiers={() => {
            setDesktopTab("dossiers");
            onNavigateNotes?.();
          }}
        />
      )}

      {/* Cmd/Ctrl+K Studio Command Palette */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        articles={visibleArticles}
        onOpenArticle={(id) => void handleOpenArticleInReader(id)}
        onSelectLens={viewMode === "reader" ? handleChangeLens : undefined}
        onSelectTheme={setTheme}
        onOpenImport={handleOpenImport}
        onOpenSettings={handleOpenSettings}
        onNavigateTab={handleNavigateTab}
      />

      {/* Fallback Local Settings Console when WorkbenchView is rendered standalone without App shell */}
      {localSettingsOpen && (
        <SettingsConsole
          open={localSettingsOpen}
          onClose={() => setLocalSettingsOpen(false)}
          effectiveMode="desktop"
        />
      )}

      {/* Fallback Local Import Modal when WorkbenchView is rendered standalone without App shell */}
      {!onOpenImport && (
        <IngestionModal
          open={localImportOpen}
          onClose={() => setLocalImportOpen(false)}
          onImported={() => {
            setLocalImportOpen(false);
            setViewMode("reader");
          }}
        />
      )}
    </div>
  );
}
