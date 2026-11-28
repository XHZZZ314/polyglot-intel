import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  BookmarkPlus,
  BookOpen,
  CheckCircle2,
  FileText,
  Headphones,
  Layers,
  MoreHorizontal,
} from "lucide-react";
import type {
  CoreLang,
  LookupWordResponse,
} from "@polyglot-intel/contracts";
import type { AudioListeningMode } from "@/features/commute/MiniAudioPill";
import {
  EditorialProseReader,
  isPlaceholderTranslation,
  registerAndroidBackHandler,
  resolveEffectiveLang,
  useReadingSessionTelemetry,
  type EditorialReaderAudioProps,
  type WordFamiliarity,
  type WordSheetEntry,
} from "@/features/reader";
import { PurifyModal } from "@/features/workbench/PurifyModal";
import {
  clearPendingWorkbenchAnchor,
  readPendingWorkbenchAnchor,
} from "@/features/workbench/types";
import {
  useReadingPrefs,
  type ReaderFontSize,
  type ThemeId,
} from "@/lib/theme";
import { useAppStore, type CommuteSubView } from "@/store/useAppStore";
import { CommuteBlindMode } from "./CommuteBlindMode";
import { CommuteHotzone } from "./CommuteHotzone";
import { FluencyLoopPlayer } from "./FluencyLoopPlayer";
import { FsrsFastDeck } from "./FsrsFastDeck";
import { MorningPulseFeed } from "./MorningPulseFeed";

export interface CommuteViewProps {
  embeddedMode?: "read" | "standalone";
  onReaderModeChange?: (inReader: boolean) => void;
  onOpenImport?: () => void;
  onNavigateNotes?: () => void;
}

const STANDALONE_TABS: Array<{
  id: CommuteSubView;
  label: string;
  Icon: typeof BookOpen;
}> = [
  { id: "feed", label: "阅读", Icon: BookOpen },
  { id: "reader", label: "正文", Icon: FileText },
  { id: "fast_deck", label: "复习", Icon: Layers },
  { id: "fluency_loop", label: "听读", Icon: Headphones },
];

const QUICK_THEMES: Array<{ id: ThemeId; label: string }> = [
  { id: "paper", label: "宣纸" },
  { id: "sepia", label: "暖羊皮" },
  { id: "ink", label: "纯白" },
  { id: "night", label: "暗夜" },
];

const QUICK_FONT_SIZES: Array<{ id: ReaderFontSize; label: string }> = [
  { id: "sm", label: "小" },
  { id: "md", label: "中" },
  { id: "lg", label: "大" },
];

export function CommuteView({
  embeddedMode = "standalone",
  onReaderModeChange,
  onOpenImport,
  onNavigateNotes,
}: CommuteViewProps = {}) {
  const commuteSubView = useAppStore((s) => s.commuteSubView);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const articles = useAppStore((s) => s.articles);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const activeBundle = useAppStore((s) => s.activeBundle);
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const dossiers = useAppStore((s) => s.dossiers);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const audioState = useAppStore((s) => s.audioState);
  const playbackRate = useAppStore((s) => s.playbackRate);
  const isRecordingMemo = useAppStore((s) => s.isRecordingMemo);

  const selectArticle = useAppStore((s) => s.selectArticle);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);
  const toggleSentenceAbLoop = useAppStore((s) => s.toggleSentenceAbLoop);
  const clearAbLoop = useAppStore((s) => s.clearAbLoop);
  const speakText = useAppStore((s) => s.speakText);
  const addWordToLexicalLedger = useAppStore((s) => s.addWordToLexicalLedger);
  const slashMastered = useAppStore((s) => s.slashMastered);
  const flagMoment = useAppStore((s) => s.flagMoment);
  const startVoiceMemo = useAppStore((s) => s.startVoiceMemo);
  const stopVoiceMemoAndFlag = useAppStore((s) => s.stopVoiceMemoAndFlag);
  const toggleArticleReadStatus = useAppStore((s) => s.toggleArticleReadStatus);
  const toggleArticleFluencyLoop = useAppStore(
    (s) => s.toggleArticleFluencyLoop
  );
  const purifyToDossier = useAppStore((s) => s.purifyToDossier);

  const { prefs, setTheme, setFontSize, setReadingLayer } = useReadingPrefs();

  const [audioDockOpen, setAudioDockOpen] = useState(false);
  const [blindModeOpen, setBlindModeOpen] = useState(false);
  const [listeningMode, setListeningMode] =
    useState<AudioListeningMode>("continuous");
  const [readerMoreOpen, setReaderMoreOpen] = useState(false);
  const [isPurifyOpen, setIsPurifyOpen] = useState(false);

  const headerRef = useRef<HTMLElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const shadowPauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isShadowPausingRef = useRef(false);
  const shadowPauseSawPausedRef = useRef(false);
  const listeningModeRef = useRef<AudioListeningMode>(listeningMode);
  const prevShadowSentenceRef = useRef<{
    articleId: string | null;
    sid: string | null;
  }>({ articleId: null, sid: null });
  const skipNextShadowTransitionRef = useRef(false);
  const [headerHeight, setHeaderHeight] = useState(
    embeddedMode === "read" ? 0 : 48
  );

  listeningModeRef.current = listeningMode;

  const cancelShadowPause = useCallback(() => {
    if (shadowPauseTimerRef.current !== null) {
      clearTimeout(shadowPauseTimerRef.current);
      shadowPauseTimerRef.current = null;
    }
    isShadowPausingRef.current = false;
    shadowPauseSawPausedRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      cancelShadowPause();
    };
  }, [cancelShadowPause]);

  useEffect(() => {
    if (listeningMode !== "shadow_pause") {
      cancelShadowPause();
    }
  }, [listeningMode, cancelShadowPause]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (document.hidden && isShadowPausingRef.current) {
        cancelShadowPause();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [cancelShadowPause]);

  const effectiveView: CommuteSubView =
    embeddedMode === "read"
      ? commuteSubView === "reader"
        ? "reader"
        : "feed"
      : commuteSubView;

  const activeArticle = useMemo(
    () => articles.find((a) => a.id === activeArticleId) ?? null,
    [articles, activeArticleId]
  );

  const effectiveLang: CoreLang = useMemo(
    () =>
      activeBundle
        ? resolveEffectiveLang(activeBundle.lang)
        : activeArticle
        ? resolveEffectiveLang(activeArticle.lang)
        : "en",
    [activeBundle, activeArticle]
  );

  useReadingSessionTelemetry({
    bundle: effectiveView === "reader" ? activeBundle : null,
    coreLang: effectiveLang,
    audioPlaying: audioState.isPlaying,
    isOffline: isOfflineSimulated,
    completed: activeArticle?.read_status === "completed",
  });

  // Open audio dock when playback or recording starts
  useEffect(() => {
    if (audioState.isPlaying || isRecordingMemo) {
      setAudioDockOpen(true);
    }
  }, [audioState.isPlaying, isRecordingMemo]);

  // Close overflow menu on outside click or Escape
  useEffect(() => {
    if (!readerMoreOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && moreMenuRef.current?.contains(target)) return;
      setReaderMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setReaderMoreOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [readerMoreOpen]);

  // Inform App shell when entering/exiting full-screen reader
  useEffect(() => {
    onReaderModeChange?.(effectiveView === "reader");
  }, [effectiveView, onReaderModeChange]);

  useEffect(() => {
    return () => {
      onReaderModeChange?.(false);
    };
  }, [onReaderModeChange]);

  const handleBackFromReader = useCallback(() => {
    cancelShadowPause();
    setReaderMoreOpen(false);
    setIsPurifyOpen(false);
    if (!useAppStore.getState().audioState.isPlaying) {
      setAudioDockOpen(false);
    }
    useAppStore.setState({ activeArticleId: null, activeBundle: null });
    setCommuteSubView("feed");
  }, [cancelShadowPause, setCommuteSubView]);

  // Register reader exit on Android back stack (nested sheets mount later so LIFO closes them first!)
  useEffect(() => {
    if (effectiveView !== "reader") return;
    return registerAndroidBackHandler(() => {
      if (readerMoreOpen) {
        setReaderMoreOpen(false);
        return true;
      }
      handleBackFromReader();
      return true;
    });
  }, [effectiveView, readerMoreOpen, handleBackFromReader]);

  // Consume pending anchor when jumping from Notes or Flags into Reader
  useEffect(() => {
    if (effectiveView !== "reader") return;
    const pending = readPendingWorkbenchAnchor();
    if (!pending) return;
    if (pending.articleId && pending.articleId !== activeBundle?.articleId) {
      if (pending.articleId !== useAppStore.getState().activeArticleId) {
        void selectArticle(pending.articleId);
      }
      return;
    }
    clearPendingWorkbenchAnchor();
    const target = document.querySelector<HTMLElement>(
      `[data-pid="${pending.paragraphId}"]`
    );
    if (target && typeof target.scrollIntoView === "function") {
      try {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        // jsdom safety
      }
    }
  }, [effectiveView, activeBundle?.articleId, selectArticle]);

  useEffect(() => {
    if (embeddedMode === "read") {
      setHeaderHeight(0);
      return;
    }
    const el = headerRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setHeaderHeight(Math.ceil(h));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [embeddedMode, effectiveView]);

  // Derive familiarityByLemma map directly from lexicalLedger
  const familiarityByLemma = useMemo<Record<string, WordFamiliarity>>(() => {
    const map: Record<string, WordFamiliarity> = {};
    for (const row of lexicalLedger) {
      if (
        activeBundle &&
        activeBundle.lang !== "tri_relay" &&
        row.lang !== effectiveLang
      ) {
        continue;
      }
      const fam: WordFamiliarity =
        row.scaffold_tier >= 3
          ? "mastered"
          : row.scaffold_tier >= 1
          ? "learning"
          : "unknown";
      const lemma = row.lemma.trim();
      if (lemma) {
        map[lemma] = fam;
        map[lemma.toLowerCase()] = fam;
      }
      for (const sf of row.surface_forms ?? []) {
        const clean = sf.trim();
        if (clean) {
          map[clean] = fam;
          map[clean.toLowerCase()] = fam;
        }
      }
    }
    return map;
  }, [lexicalLedger, activeBundle, effectiveLang]);

  const savedCollocations = useMemo<string[]>(() => {
    const list: string[] = [];
    for (const row of lexicalLedger) {
      if (row.pos_or_kind === "collocation" || row.lemma.includes(" ")) {
        list.push(row.lemma);
        for (const sf of row.surface_forms ?? []) {
          if (sf && sf !== row.lemma) list.push(sf);
        }
      }
    }
    return list;
  }, [lexicalLedger]);

  // Flat ordered sentence timeline for prev/next navigation and flag context
  const flatSentences = useMemo(() => {
    if (!activeBundle) return [];
    const out: Array<{
      pid: string;
      sid: string;
      startSec: number;
      endSec: number;
      rawText: string;
      zhTranslation: string;
    }> = [];
    for (const para of activeBundle.paragraphs) {
      for (const sent of para.sentences) {
        const startSec = Number.isFinite(sent.audioStartSec)
          ? Math.max(0, sent.audioStartSec)
          : Math.max(0, para.audioStartSec ?? 0);
        const endSec =
          Number.isFinite(sent.audioEndSec) && sent.audioEndSec > startSec
            ? sent.audioEndSec
            : Math.max(startSec + 1, para.audioEndSec ?? startSec + 4);
        out.push({
          pid: para.pid,
          sid: sent.sid,
          startSec,
          endSec,
          rawText: sent.rawText,
          zhTranslation: sent.zhTranslation,
        });
      }
    }
    return out;
  }, [activeBundle]);

  const extractContextualFields = useCallback(
    (entry: WordSheetEntry) => {
      if (!activeBundle) {
        return {
          contextSentence: null,
          contextTranslationZh: null,
          audioR2Key: null,
          audioClipStartSec: null,
          audioClipEndSec: null,
        };
      }
      const para = activeBundle.paragraphs.find(
        (p) => p.pid === entry.paragraphId
      );
      const sent = para?.sentences.find((s) => s.sid === entry.sentenceId);
      const contextSentence = sent?.rawText?.trim() || null;
      const contextTranslationZh =
        sent?.zhTranslation && !isPlaceholderTranslation(sent.zhTranslation)
          ? sent.zhTranslation.trim()
          : null;
      const audioR2Key =
        activeArticle?.r2_audio_key ?? activeBundle.audioTrack?.r2Key ?? null;
      const audioClipStartSec =
        sent && Number.isFinite(sent.audioStartSec)
          ? sent.audioStartSec
          : para && Number.isFinite(para.audioStartSec)
          ? para.audioStartSec
          : null;
      const audioClipEndSec =
        sent && Number.isFinite(sent.audioEndSec)
          ? sent.audioEndSec
          : para && Number.isFinite(para.audioEndSec)
          ? para.audioEndSec
          : null;

      return {
        contextSentence,
        contextTranslationZh,
        audioR2Key,
        audioClipStartSec,
        audioClipEndSec,
      };
    },
    [activeBundle, activeArticle]
  );

  const handleLookupWordOnline = useCallback(
    async (entry: WordSheetEntry): Promise<LookupWordResponse | null> => {
      if (!activeBundle) return null;
      const resolved = await useAppStore
        .getState()
        .lookupWordInContext(
          activeBundle.articleId,
          entry.sentenceId,
          entry.surface,
          {
            paragraphId: entry.paragraphId,
            lemma: entry.lemma,
            phraseContext: entry.isPhrase ? entry.surface : undefined,
            forceRemote: true,
          }
        );
      if (
        !resolved.contextMeaningZh &&
        (!resolved.baseMeanings || resolved.baseMeanings.length === 0)
      ) {
        return null;
      }
      const source: LookupWordResponse["source"] =
        resolved.source === "llm" ||
        resolved.source === "dict" ||
        resolved.source === "bundle"
          ? resolved.source
          : "dict";
      return {
        surface: resolved.surface,
        lemma: resolved.lemma,
        pos: resolved.pos ?? null,
        ipaOrReading: resolved.ipaOrReading ?? null,
        contextMeaningZh:
          resolved.contextMeaningZh ||
          resolved.baseMeanings[0] ||
          resolved.lemma,
        baseMeanings: resolved.baseMeanings,
        baseMeaningContrastZh: resolved.baseMeaningContrastZh ?? null,
        nuanceBridgeZh: resolved.nuanceBridgeZh ?? null,
        grammarRoleZh: resolved.grammarRoleZh ?? null,
        collocation: resolved.collocation ?? null,
        source,
      };
    },
    [activeBundle]
  );

  const handleAddWordToReview = useCallback(
    (entry: WordSheetEntry) => {
      if (!activeBundle) return;
      const ctx = extractContextualFields(entry);
      const baseMeaningZh =
        entry.baseMeanings.length > 0
          ? entry.baseMeanings.join("；")
          : entry.baseMeaningContrastZh ?? null;
      void addWordToLexicalLedger({
        lang: effectiveLang,
        lemma: entry.lemma || entry.surface,
        surfaceForm: entry.surface,
        meaningZh:
          entry.contextMeaningZh || entry.baseMeanings[0] || entry.surface,
        phonetic: entry.ipaOrReading,
        contextSentence: ctx.contextSentence,
        contextTranslationZh: ctx.contextTranslationZh,
        contextMeaningZh: entry.contextMeaningZh ?? null,
        baseMeaningZh,
        nuanceBridgeZh: entry.nuanceBridgeZh ?? null,
        sourceArticleId: activeBundle.articleId,
        audioR2Key: ctx.audioR2Key,
        audioClipStartSec: ctx.audioClipStartSec,
        audioClipEndSec: ctx.audioClipEndSec,
      });
    },
    [
      activeBundle,
      effectiveLang,
      extractContextualFields,
      addWordToLexicalLedger,
    ]
  );

  const handleMarkWordMastered = useCallback(
    (entry: WordSheetEntry) => {
      void slashMastered(effectiveLang, entry.lemma || entry.surface);
    },
    [effectiveLang, slashMastered]
  );

  const handleSaveCollocation = useCallback(
    (entry: WordSheetEntry) => {
      if (!activeBundle) return;
      const expr = (entry.collocation || entry.surface).trim();
      if (!expr) return;
      const ctx = extractContextualFields(entry);
      const baseMeaningZh =
        entry.baseMeanings.length > 0
          ? entry.baseMeanings.join("；")
          : entry.baseMeaningContrastZh ?? null;
      void addWordToLexicalLedger({
        lang: effectiveLang,
        lemma: expr,
        surfaceForm: entry.surface,
        meaningZh: entry.contextMeaningZh || entry.baseMeanings[0] || expr,
        phonetic: entry.ipaOrReading,
        contextSentence: ctx.contextSentence,
        contextTranslationZh: ctx.contextTranslationZh,
        contextMeaningZh: entry.contextMeaningZh ?? null,
        baseMeaningZh,
        nuanceBridgeZh: entry.nuanceBridgeZh ?? null,
        sourceArticleId: activeBundle.articleId,
        audioR2Key: ctx.audioR2Key,
        audioClipStartSec: ctx.audioClipStartSec,
        audioClipEndSec: ctx.audioClipEndSec,
      });
    },
    [
      activeBundle,
      effectiveLang,
      extractContextualFields,
      addWordToLexicalLedger,
    ]
  );

  const isThisArticleAudio =
    Boolean(activeBundle) && audioState.articleId === activeBundle?.articleId;

  // Bright-screen end-of-sentence shadowing pause ("亮屏跟读留白"):
  // When playing in shadow_pause mode with screen awake (!document.hidden),
  // pause briefly on sentence transitions for clamped [2s, 8s] shadowing gap, then resume.
  useEffect(() => {
    if (!isThisArticleAudio || !activeBundle) {
      prevShadowSentenceRef.current = { articleId: null, sid: null };
      skipNextShadowTransitionRef.current = false;
      cancelShadowPause();
      return;
    }

    if (isShadowPausingRef.current) {
      if (!audioState.isPlaying) {
        shadowPauseSawPausedRef.current = true;
      } else if (shadowPauseSawPausedRef.current) {
        cancelShadowPause();
      }
    }

    const prev = prevShadowSentenceRef.current;
    const curSid = audioState.currentSentenceId ?? null;
    if (prev.articleId !== activeBundle.articleId) {
      prevShadowSentenceRef.current = {
        articleId: activeBundle.articleId,
        sid: curSid,
      };
      skipNextShadowTransitionRef.current = false;
      cancelShadowPause();
      return;
    }

    if (curSid === prev.sid) {
      return;
    }

    const prevSid = prev.sid;
    prevShadowSentenceRef.current = {
      articleId: activeBundle.articleId,
      sid: curSid,
    };

    if (skipNextShadowTransitionRef.current) {
      skipNextShadowTransitionRef.current = false;
      return;
    }

    if (
      listeningMode !== "shadow_pause" ||
      !prevSid ||
      !curSid ||
      !audioState.isPlaying ||
      (typeof document !== "undefined" && document.hidden)
    ) {
      return;
    }

    const prevSent = flatSentences.find((s) => s.sid === prevSid);
    const prevSentenceDurationSec = prevSent
      ? Math.max(0, prevSent.endSec - prevSent.startSec)
      : 3;
    const pauseMs = Math.round(
      Math.min(Math.max(prevSentenceDurationSec, 2), 8) * 1000
    );
    const targetArticleId = activeBundle.articleId;

    cancelShadowPause();
    isShadowPausingRef.current = true;
    shadowPauseSawPausedRef.current = false;
    void pauseAudio();

    shadowPauseTimerRef.current = setTimeout(() => {
      shadowPauseTimerRef.current = null;
      if (!isShadowPausingRef.current) return;
      isShadowPausingRef.current = false;
      shadowPauseSawPausedRef.current = false;
      if (listeningModeRef.current !== "shadow_pause") return;
      if (typeof document !== "undefined" && document.hidden) return;
      if (useAppStore.getState().audioState.articleId !== targetArticleId) {
        return;
      }
      void resumeAudio();
    }, pauseMs);
  }, [
    listeningMode,
    isThisArticleAudio,
    activeBundle,
    audioState.isPlaying,
    audioState.currentSentenceId,
    flatSentences,
    pauseAudio,
    resumeAudio,
    cancelShadowPause,
  ]);

  const readerDurationSec = Math.max(
    1,
    (isThisArticleAudio ? audioState.durationSec : 0) ||
      activeBundle?.audioTrack?.durationSec ||
      activeArticle?.audio_duration_sec ||
      1
  );
  const readerPosSec = isThisArticleAudio ? audioState.positionSec : 0;

  const resolveCurrentSentenceIdx = useCallback(() => {
    if (flatSentences.length === 0) return -1;
    if (isThisArticleAudio && audioState.currentSentenceId) {
      const byId = flatSentences.findIndex(
        (s) => s.sid === audioState.currentSentenceId
      );
      if (byId >= 0) return byId;
    }
    const byPos = flatSentences.findIndex(
      (s) => readerPosSec >= s.startSec && readerPosSec < s.endSec
    );
    return byPos >= 0 ? byPos : 0;
  }, [
    flatSentences,
    isThisArticleAudio,
    audioState.currentSentenceId,
    readerPosSec,
  ]);

  const stepReaderSentence = useCallback(
    (delta: -1 | 1) => {
      if (!activeBundle || flatSentences.length === 0) return;
      const curIdx = resolveCurrentSentenceIdx();
      const targetIdx = Math.max(
        0,
        Math.min(flatSentences.length - 1, (curIdx >= 0 ? curIdx : 0) + delta)
      );
      const target = flatSentences[targetIdx];
      if (!target) return;
      cancelShadowPause();
      skipNextShadowTransitionRef.current = true;
      if (isThisArticleAudio) {
        void seekAudio(target.startSec);
      } else {
        void playArticleParagraph(
          activeBundle.articleId,
          target.pid,
          target.startSec
        );
      }
      if (audioState.abLoopActive) {
        void toggleSentenceAbLoop(target.sid);
      }
    },
    [
      activeBundle,
      flatSentences,
      resolveCurrentSentenceIdx,
      cancelShadowPause,
      isThisArticleAudio,
      seekAudio,
      playArticleParagraph,
      audioState.abLoopActive,
      toggleSentenceAbLoop,
    ]
  );

  const flagCurrentCommutePoint = useCallback(() => {
    if (!activeBundle) return;
    const curIdx = resolveCurrentSentenceIdx();
    const sent = curIdx >= 0 ? flatSentences[curIdx] : flatSentences[0];
    void flagMoment({
      articleId: activeBundle.articleId,
      paragraphId:
        sent?.pid ??
        (isThisArticleAudio ? audioState.paragraphId : null) ??
        activeBundle.paragraphs[0]?.pid ??
        "p1",
      sentenceId: sent?.sid ?? null,
      selectedText: sent?.rawText.slice(0, 140) ?? null,
      audioSec: readerPosSec,
      trackHint: "both",
    });
  }, [
    activeBundle,
    resolveCurrentSentenceIdx,
    flatSentences,
    flagMoment,
    isThisArticleAudio,
    audioState.paragraphId,
    readerPosSec,
  ]);

  const handleToggleVoiceMemo = useCallback(() => {
    if (!activeBundle) return;
    if (isRecordingMemo) {
      const curIdx = resolveCurrentSentenceIdx();
      const sent = curIdx >= 0 ? flatSentences[curIdx] : flatSentences[0];
      void stopVoiceMemoAndFlag({
        articleId: activeBundle.articleId,
        paragraphId: sent?.pid ?? activeBundle.paragraphs[0]?.pid ?? "p1",
        sentenceId: sent?.sid ?? null,
        selectedText: sent?.rawText.slice(0, 140) ?? null,
        trackHint: "both",
      });
    } else {
      void startVoiceMemo();
    }
  }, [
    activeBundle,
    isRecordingMemo,
    resolveCurrentSentenceIdx,
    flatSentences,
    stopVoiceMemoAndFlag,
    startVoiceMemo,
  ]);

  const readerAudioProps = useMemo<EditorialReaderAudioProps | undefined>(() => {
    if (!activeBundle) return undefined;
    return {
      isPlaying: isThisArticleAudio && audioState.isPlaying,
      positionSec: readerPosSec,
      durationSec: readerDurationSec,
      playbackRate,
      activeParagraphId: isThisArticleAudio ? audioState.paragraphId : null,
      activeSentenceId: isThisArticleAudio
        ? audioState.currentSentenceId ?? null
        : null,
      isAbLoopActive: isThisArticleAudio && Boolean(audioState.abLoopActive),
      listeningMode,
      isRecordingMemo,
      onTogglePlay: () => {
        cancelShadowPause();
        if (isThisArticleAudio && audioState.isPlaying) {
          void pauseAudio();
        } else if (isThisArticleAudio) {
          void resumeAudio();
        } else {
          const firstPara = activeBundle.paragraphs[0];
          void playArticleParagraph(
            activeBundle.articleId,
            firstPara?.pid ?? "p1",
            firstPara?.audioStartSec ?? 0
          );
        }
      },
      onSeek: (sec: number) => {
        cancelShadowPause();
        skipNextShadowTransitionRef.current = true;
        if (isThisArticleAudio) {
          void seekAudio(sec);
        } else {
          const matched =
            flatSentences.find((s) => sec >= s.startSec && sec <= s.endSec) ??
            flatSentences[0];
          void playArticleParagraph(
            activeBundle.articleId,
            matched?.pid ?? "p1",
            sec
          );
        }
      },
      onPrevSentence: () => stepReaderSentence(-1),
      onNextSentence: () => stepReaderSentence(1),
      onSkipBackward: (delta = 10) => {
        cancelShadowPause();
        skipNextShadowTransitionRef.current = true;
        void seekAudio(Math.max(0, readerPosSec - delta));
      },
      onSkipForward: (delta = 10) => {
        cancelShadowPause();
        skipNextShadowTransitionRef.current = true;
        void seekAudio(Math.min(readerDurationSec, readerPosSec + delta));
      },
      onPlaybackRateChange: (rate: number) => void setPlaybackRate(rate),
      onToggleAbLoop: () => {
        cancelShadowPause();
        if (isThisArticleAudio && audioState.abLoopActive) {
          void clearAbLoop();
          setListeningMode((prev) =>
            prev === "sentence_loop" ? "continuous" : prev
          );
          return;
        }
        const curIdx = resolveCurrentSentenceIdx();
        const target = curIdx >= 0 ? flatSentences[curIdx] : flatSentences[0];
        if (target) {
          void toggleSentenceAbLoop(target.sid);
          setListeningMode("sentence_loop");
        }
      },
      onListeningModeChange: (mode: AudioListeningMode) => {
        if (mode !== "shadow_pause") {
          cancelShadowPause();
        }
        setListeningMode(mode);
        if (mode === "sentence_loop") {
          const curIdx = resolveCurrentSentenceIdx();
          const target = curIdx >= 0 ? flatSentences[curIdx] : flatSentences[0];
          if (target && !(isThisArticleAudio && audioState.abLoopActive)) {
            void toggleSentenceAbLoop(target.sid);
          }
        } else if (audioState.abLoopActive) {
          void clearAbLoop();
        }
      },
      onOpenBlindMode: () => {
        cancelShadowPause();
        setBlindModeOpen(true);
      },
      onFlagSentence: flagCurrentCommutePoint,
      onToggleVoiceMemo: handleToggleVoiceMemo,
    };
  }, [
    activeBundle,
    isThisArticleAudio,
    audioState.isPlaying,
    audioState.paragraphId,
    audioState.currentSentenceId,
    audioState.abLoopActive,
    readerPosSec,
    readerDurationSec,
    playbackRate,
    listeningMode,
    isRecordingMemo,
    cancelShadowPause,
    pauseAudio,
    resumeAudio,
    playArticleParagraph,
    seekAudio,
    flatSentences,
    stepReaderSentence,
    setPlaybackRate,
    clearAbLoop,
    resolveCurrentSentenceIdx,
    toggleSentenceAbLoop,
    flagCurrentCommutePoint,
    handleToggleVoiceMemo,
  ]);

  const purifyDraft = useMemo(
    () => ({
      coreClaim:
        activeBundle?.articleOverview?.summaryZh ??
        activeBundle?.executivePulse.coreThesis ??
        activeArticle?.title ??
        "",
      causalDominoes: activeBundle?.executivePulse.causalChain ?? [],
      counterSteelman: "",
      keyForeignExpressions: [],
      lemmas: [],
    }),
    [activeBundle, activeArticle]
  );

  // Floating feed-only mini-player ONLY when audio is actively playing or recording on the feed.
  // Inside EditorialProseReader, MiniAudioPill owns audio controls exclusively (never duplicated!).
  const showFeedFloatingPlayer =
    effectiveView === "feed" && (audioState.isPlaying || isRecordingMemo);

  const bottomOffsetClass =
    embeddedMode === "read" && effectiveView === "feed"
      ? "bottom-[calc(4.25rem+env(safe-area-inset-bottom))]"
      : "bottom-3";

  const readerHeaderActions = activeBundle ? (
    <div ref={moreMenuRef} className="relative">
      <button
        type="button"
        onClick={() => setReaderMoreOpen((v) => !v)}
        data-testid="reader-more-btn"
        aria-label="更多操作"
        aria-expanded={readerMoreOpen}
        className={`w-8 h-8 rounded-full inline-flex items-center justify-center transition-colors cursor-pointer ${
          readerMoreOpen
            ? "bg-[var(--bg-muted)] text-[var(--text-primary)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        }`}
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>

      {readerMoreOpen && (
        <div
          data-testid="reader-more-popover"
          className="absolute right-0 top-10 z-40 w-56 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-md)] space-y-3"
        >
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => {
                void toggleArticleReadStatus(activeBundle.articleId);
                setReaderMoreOpen(false);
              }}
              data-testid="more-mark-completed"
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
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
                setReaderMoreOpen(false);
              }}
              data-testid="more-add-fluency"
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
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
                  ? "已在精听列表"
                  : "加入精听循环"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsPurifyOpen(true);
                setReaderMoreOpen(false);
              }}
              data-testid="more-save-note"
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <BookmarkPlus className="w-4 h-4 text-[var(--accent)]" />
              <span>保存为专题笔记</span>
            </button>
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-2.5 space-y-2">
            <div className="text-[11px] text-[var(--text-tertiary)] px-1">
              主题
            </div>
            <div className="grid grid-cols-4 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)]">
              {QUICK_THEMES.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  data-testid={`reader-theme-${opt.id}`}
                  aria-pressed={prefs.theme === opt.id}
                  className={`py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                    prefs.theme === opt.id
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)]">
              {QUICK_FONT_SIZES.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFontSize(opt.id)}
                  data-testid={`reader-fontsize-${opt.id}`}
                  aria-pressed={prefs.fontSize === opt.id}
                  className={`py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                    prefs.fontSize === opt.id
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  ) : null;

  return (
    <div
      className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      style={
        { "--commute-header-offset": `${headerHeight}px` } as CSSProperties
      }
      data-testid="commute-view"
    >
      {/* Clean compact navigation bar ONLY in standalone mode */}
      {embeddedMode === "standalone" && (
        <header
          ref={headerRef}
          className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/95 backdrop-blur px-4 py-1.5"
        >
          <nav
            className="max-w-[740px] mx-auto grid grid-cols-4 gap-1"
            aria-label="阅读与复习切换"
          >
            {STANDALONE_TABS.map(({ id, label, Icon }) => {
              const active = effectiveView === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setCommuteSubView(id)}
                  data-testid={`commute-tab-${id}`}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center justify-center gap-1.5 h-9 px-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/50"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </header>
      )}

      {/* Main Content */}
      <main>
        {effectiveView === "feed" && (
          <MorningPulseFeed
            onOpenImport={onOpenImport}
            onOpenBlindCommute={() => setBlindModeOpen(true)}
          />
        )}

        {effectiveView === "reader" &&
          (activeBundle ? (
            <EditorialProseReader
              bundle={activeBundle}
              readingLayer={prefs.readingLayer}
              onReadingLayerChange={setReadingLayer}
              familiarityByLemma={familiarityByLemma}
              savedCollocations={savedCollocations}
              furiganaMode={prefs.furiganaMode}
              isOnline={!isOfflineSimulated}
              onLookupWordOnline={handleLookupWordOnline}
              onSpeakText={(text, lang) => void speakText(text, lang)}
              onAddToReview={handleAddWordToReview}
              onMarkMastered={handleMarkWordMastered}
              onSaveCollocation={handleSaveCollocation}
              onBack={handleBackFromReader}
              audio={readerAudioProps}
              audioDockOpen={audioDockOpen}
              onAudioDockOpenChange={setAudioDockOpen}
              headerActions={readerHeaderActions}
            />
          ) : (
            <div
              data-testid="reader-empty-fallback"
              className="max-w-[680px] mx-auto px-5 py-16 text-center space-y-4"
            >
              <p className="text-sm text-[var(--text-secondary)]">
                还没有打开文章
              </p>
              <button
                type="button"
                onClick={handleBackFromReader}
                className="px-4 py-2 rounded-full bg-[var(--accent)] text-white text-xs font-medium hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                返回今日阅读
              </button>
            </div>
          ))}

        {effectiveView === "fast_deck" && (
          <div className="max-w-[580px] mx-auto px-5 py-6">
            <FsrsFastDeck />
          </div>
        )}

        {effectiveView === "fluency_loop" && (
          <div className="max-w-[580px] mx-auto px-5 py-6">
            <FluencyLoopPlayer />
          </div>
        )}
      </main>

      {/* Feed-Only Floating Mini-Player when actively playing/recording */}
      <CommuteHotzone
        mode="audio-player"
        hidden={!showFeedFloatingPlayer}
        bottomOffsetClass={bottomOffsetClass}
        onOpenReader={
          effectiveView === "feed"
            ? () => {
                const state = useAppStore.getState();
                if (
                  state.audioState.articleId &&
                  state.audioState.articleId !== state.activeArticleId
                ) {
                  void state.selectArticle(state.audioState.articleId);
                }
                setCommuteSubView("reader");
              }
            : undefined
        }
        onOpenBlindCommute={() => setBlindModeOpen(true)}
        onClose={() => setAudioDockOpen(false)}
      />

      {/* Full-Screen Oversized Blind Commute Listening Mode */}
      <CommuteBlindMode
        open={blindModeOpen}
        onClose={() => setBlindModeOpen(false)}
      />

      {/* On-Demand Purify to Dossier Modal from Reader Menu */}
      {activeBundle && (
        <PurifyModal
          isOpen={isPurifyOpen}
          articleId={activeBundle.articleId}
          paragraphAnchor={activeBundle.paragraphs[0]?.pid ?? "p1"}
          domain={activeBundle.domain}
          dossiers={dossiers}
          initialDraft={purifyDraft}
          onPurify={purifyToDossier}
          onClose={() => setIsPurifyOpen(false)}
          onGoToDossiers={() => {
            setIsPurifyOpen(false);
            onNavigateNotes?.();
          }}
        />
      )}
    </div>
  );
}
