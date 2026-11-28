import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Flag,
  Headphones,
  Highlighter,
  Languages,
  Loader2,
  Pin,
  Plus,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import type {
  CoreLang,
  InlineAsset,
  ReadStatus,
  ScaffoldTier,
  StudyArticleRow,
  StudyBundle,
  StudySentence,
  StudyTarget,
  TtsLang,
} from "@polyglot-intel/contracts";
import { getMediaUrl } from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import type { WordLookupResult } from "@/lib/localArticleParser";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  codePointLength,
  deduplicateSyntaxArcs,
  getDeterministicMcqOptions,
  segmentSentenceText,
  type TextSegment,
} from "@/features/commute/sentenceSegmentation";
import {
  PostReadConsolidationCard,
  PreReadWarmupSheet,
  ReaderLensBar,
  StruggleLifelinePill,
  type ReaderLens,
} from "@/features/reader";
import { FullTranslationView } from "@/features/reader/FullTranslationView";
import {
  getParagraphCohesiveTranslation,
  isPlaceholderTranslation,
} from "@/features/reader/wordLookupHelper";
import {
  resolveWordContextLocal,
  type AddWordToLexicalLedgerParams,
  type LookupWordInContextOptions,
  type ResolvedWordContext,
} from "@/store/useAppStore";
import {
  DOMAIN_LABELS,
  LANG_LABELS,
  formatDurationLabel,
  formatParagraphNumber,
  normalizeCoreLang,
  sanitizeSvgFormula,
} from "./types";

export interface ArticleComparisonPaneProps {
  articles: StudyArticleRow[];
  activeArticleId: string | null;
  activeBundle: StudyBundle | null;
  highlightedParagraphId: string | null;
  selectedSentenceId: string | null;
  revealedSentences: Record<string, boolean>;
  onSelectArticle: (articleId: string) => void | Promise<void>;
  onSelectSentence: (params: {
    articleId: string;
    paragraphId: string;
    sentenceId: string;
    rawText: string;
  }) => void;
  onRevealSentence: (params: {
    articleId: string;
    paragraphId: string;
    sentence: StudySentence;
    coreLang: CoreLang;
  }) => void | Promise<void>;
  onLookupTarget: (
    coreLang: CoreLang,
    lemma: string,
    surfaceForm: string,
    scope: { articleId: string; pid: string }
  ) => void | Promise<void>;
  onSpeakText?: (
    text: string,
    lang: TtsLang,
    rate?: number
  ) => void | Promise<void>;
  onLookupAnyWord?: (
    rawWord: string,
    lang: CoreLang
  ) => Promise<WordLookupResult>;
  onLookupWordInContext?: (
    articleId: string,
    sentenceId: string,
    surface: string,
    options?: LookupWordInContextOptions
  ) => Promise<ResolvedWordContext>;
  onAddWordToLedger?: (
    params: AddWordToLexicalLedgerParams
  ) => void | Promise<void>;
  onTranslateSentence?: (
    articleId: string,
    paragraphId: string,
    sentenceId: string,
    mode?: "fast" | "deep"
  ) => Promise<string | null>;
  onRecordSelfInfer?: (
    coreLang: CoreLang,
    lemma: string,
    isCorrect: boolean
  ) => void | Promise<void>;
  activeLens?: ReaderLens;
  onChangeLens?: (lens: ReaderLens) => void;
  showBilingual?: boolean;
  showSyntaxGlobal?: boolean;
  showPdfView?: boolean;
  onTogglePdfView?: () => void;
  readerFontFamily?: "sans" | "serif";
  playingParagraphId?: string | null;
  onPlayParagraph?: (paragraphId: string, startSec: number) => void | Promise<void>;
  onFlagSentence?: (params: {
    articleId: string;
    paragraphId: string;
    sentenceId: string;
    rawText: string;
    audioSec: number;
  }) => void | Promise<void>;
  onSlashMastered?: (coreLang: CoreLang, lemma: string) => void | Promise<void>;
  onAnswerMcq?: (
    coreLang: CoreLang,
    lemma: string,
    isCorrect: boolean
  ) => void | Promise<void>;
  onSetReadStatus?: (readStatus: ReadStatus) => void | Promise<void>;
  onToggleReadStatus?: () => void | Promise<void>;
  onToggleFluencyLoop?: () => void | Promise<void>;
  onOpenPurifyModal?: () => void;
  isOffline?: boolean;
  unlockedKana?: string[];
  unlockedPhonemes?: string[];
  onToggleKana?: (kana: string) => void;
  onTogglePhoneme?: (phoneme: string) => void;
}

const TIER_LABELS: Record<ScaffoldTier, string> = {
  0: "生词",
  1: "巩固中",
  2: "熟悉",
  3: "已掌握",
};

const ASSET_KIND_LABELS: Record<InlineAsset["kind"], string> = {
  figure: "图表",
  formula: "公式",
  table: "表格",
};

type SegmentRun =
  | { kind: "plain"; seg: TextSegment }
  | { kind: "target"; target: StudyTarget; segments: TextSegment[]; text: string };

function groupTargetRuns(segments: TextSegment[]): SegmentRun[] {
  const runs: SegmentRun[] = [];
  for (const seg of segments) {
    if (!seg.target) {
      runs.push({ kind: "plain", seg });
      continue;
    }
    const last = runs[runs.length - 1];
    if (
      last &&
      last.kind === "target" &&
      last.target.lemma === seg.target.lemma
    ) {
      last.segments.push(seg);
      last.text += seg.text;
    } else {
      runs.push({
        kind: "target",
        target: seg.target,
        segments: [seg],
        text: seg.text,
      });
    }
  }
  return runs;
}

function targetUnderlineClass(tier: ScaffoldTier): string {
  return `word-tier-${tier}`;
}

function syntaxSegmentClass(seg: TextSegment, syntaxOn: boolean): string {
  if (!syntaxOn) return "";
  if (seg.isDimClause) return "opacity-55";
  if (seg.isSubject) {
    return "border-b-2 border-[var(--accent)]/70";
  }
  if (seg.isVerb || seg.isSatzklammerAux || seg.isSatzklammerVerb) {
    return "border-b-2 border-[var(--highlight-ink)]/80 font-medium";
  }
  if (seg.isObject) {
    return "border-b-2 border-[var(--success)]/70";
  }
  return "";
}

function isSafeHttpUrl(url?: string | null): boolean {
  return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

function needsOnlineTranslation(zh?: string | null): boolean {
  const t = (zh ?? "").trim();
  if (!t) return true;
  return (
    t.startsWith("点击句子下方「译文」") ||
    t.startsWith("关键词参考：") ||
    t.startsWith("[待翻译]") ||
    t.startsWith("暂无中文译文")
  );
}

function tokenizePlainSegment(
  text: string,
  lang: CoreLang
): Array<{ text: string; clickable: boolean }> {
  if (!text) return [];
  const regex =
    lang === "ja"
      ? /([\u4e00-\u9fff々〆ヵヶ]+[\u3040-\u309f]*|[\u30a0-\u30ffー]{2,}|[\u3040-\u309f]{2,}|[A-Za-z]{2,})/g
      : /([A-Za-zÀ-ÖØ-öø-ÿß]{2,}(?:['’-][A-Za-zÀ-ÖØ-öø-ÿß]+)*)/g;

  const parts: Array<{ text: string; clickable: boolean }> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push({
        text: text.slice(lastIndex, match.index),
        clickable: false,
      });
    }
    parts.push({ text: match[0], clickable: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push({ text: text.slice(lastIndex), clickable: false });
  }
  return parts;
}

type WordPopoverState =
  | {
      kind: "target";
      paraPid: string;
      sentSid: string;
      sentenceText: string;
      sentenceZh: string;
      key: string;
      surface: string;
      target: StudyTarget;
      lookupResult: WordLookupResult | null;
      contextResult: ResolvedWordContext | null;
      loading: boolean;
    }
  | {
      kind: "any";
      paraPid: string;
      sentSid: string;
      sentenceText: string;
      sentenceZh: string;
      key: string;
      surface: string;
      lookupResult: WordLookupResult | null;
      contextResult: ResolvedWordContext | null;
      loading: boolean;
    };

function AssetCard({
  asset,
}: {
  asset: InlineAsset;
  isOffline?: boolean;
}) {
  const [imgError, setImgError] = useState(false);

  const useInlineFigureSvg = Boolean(
    asset.kind === "figure" && asset.svgFormula
  );

  let resolvedSrc: string | null = null;
  if (
    asset.kind === "figure" &&
    !useInlineFigureSvg &&
    asset.r2ImageKey &&
    isWorkerReachableConfigured()
  ) {
    try {
      resolvedSrc = getMediaUrl(asset.r2ImageKey);
    } catch {
      resolvedSrc = null;
    }
  }

  return (
    <figure className="my-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)] space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-[var(--text-primary)]">
          {asset.label}
        </span>
        <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
          {ASSET_KIND_LABELS[asset.kind]}
        </span>
      </div>

      {asset.kind === "figure" && (
        <div>
          {useInlineFigureSvg && asset.svgFormula ? (
            <div
              data-testid={`svg-figure-${asset.assetId}`}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 overflow-x-auto"
              dangerouslySetInnerHTML={{
                __html: sanitizeSvgFormula(asset.svgFormula),
              }}
            />
          ) : resolvedSrc && !imgError ? (
            <img
              src={resolvedSrc}
              alt={asset.label}
              onError={() => setImgError(true)}
              className="max-h-56 w-full object-contain rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
            />
          ) : (
            <div className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-3 text-xs text-[var(--text-tertiary)]">
              离线状态下暂无法加载图片，可查看下方解读。
            </div>
          )}
        </div>
      )}

      {asset.kind === "formula" && asset.svgFormula && (
        <div
          data-testid={`svg-formula-${asset.assetId}`}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 overflow-x-auto"
          dangerouslySetInnerHTML={{
            __html: sanitizeSvgFormula(asset.svgFormula),
          }}
        />
      )}

      <figcaption className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
        <span className="font-medium text-[var(--text-primary)]">通俗解读：</span>
        {asset.audioIntuitionZh}
      </figcaption>
    </figure>
  );
}

export function ArticleComparisonPane({
  articles,
  activeArticleId,
  activeBundle,
  highlightedParagraphId,
  selectedSentenceId,
  revealedSentences,
  onSelectSentence,
  onRevealSentence,
  onLookupTarget,
  onSpeakText,
  onLookupAnyWord,
  onLookupWordInContext,
  onAddWordToLedger,
  onTranslateSentence,
  onRecordSelfInfer,
  activeLens = "clean",
  onChangeLens,
  showBilingual = false,
  showSyntaxGlobal = false,
  readerFontFamily = "sans",
  playingParagraphId = null,
  onPlayParagraph,
  onFlagSentence,
  onSlashMastered,
  onAnswerMcq,
  onSetReadStatus,
  onToggleReadStatus,
  onToggleFluencyLoop,
  onOpenPurifyModal,
  isOffline = false,
  unlockedKana = [],
  unlockedPhonemes = [],
  onToggleKana,
  onTogglePhoneme,
}: ArticleComparisonPaneProps) {
  const [guideOpen, setGuideOpen] = useState(false);
  const [relayOpen, setRelayOpen] = useState(false);
  const [expandedFoldedPids, setExpandedFoldedPids] = useState<
    Record<string, boolean>
  >({});
  const [focusedSentenceKey, setFocusedSentenceKey] = useState<string | null>(
    null
  );
  const [sentenceTranslationsOpen, setSentenceTranslationsOpen] = useState<
    Record<string, boolean>
  >({});
  const [sentenceSyntaxOpen, setSentenceSyntaxOpen] = useState<
    Record<string, boolean>
  >({});
  const [translatingKeys, setTranslatingKeys] = useState<
    Record<string, boolean>
  >({});
  const [flaggedFeedbackKey, setFlaggedFeedbackKey] = useState<string | null>(
    null
  );
  const [activeWordPopover, setActiveWordPopover] =
    useState<WordPopoverState | null>(null);
  const [addedLedgerKeys, setAddedLedgerKeys] = useState<
    Record<string, boolean>
  >({});
  const [mcqFeedback, setMcqFeedback] = useState<
    Record<string, "correct" | "wrong">
  >({});
  const [selfInferRevealed, setSelfInferRevealed] = useState<
    Record<string, "correct" | "wrong">
  >({});
  const [showPlainL2, setShowPlainL2] = useState(false);
  const [struggleCount, setStruggleCount] = useState(0);
  const [lifelineDismissed, setLifelineDismissed] = useState(false);
  const [forceWarmupOpen, setForceWarmupOpen] = useState(false);
  const [readerTab, setReaderTab] = useState<"original" | "full_zh">("original");
  const [localJumpPid, setLocalJumpPid] = useState<string | null>(null);

  const paragraphRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lookupReqIdRef = useRef(0);

  // Reset transient per-article UI state on article change
  useEffect(() => {
    setGuideOpen(false);
    setRelayOpen(false);
    setFocusedSentenceKey(null);
    setActiveWordPopover(null);
    setStruggleCount(0);
    setLifelineDismissed(false);
    setShowPlainL2(false);
    setForceWarmupOpen(false);
    setReaderTab("original");
    setLocalJumpPid(null);
  }, [activeBundle?.articleId, activeArticleId]);

  // Safely scroll to highlighted or jumped paragraph if supported
  useEffect(() => {
    const targetPid =
      readerTab === "original" ? localJumpPid ?? highlightedParagraphId : null;
    if (!targetPid) return;
    const el = paragraphRefs.current[targetPid];
    if (el && typeof el.scrollIntoView === "function") {
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        // jsdom no-op safety
      }
    }
    if (localJumpPid) {
      const timer = setTimeout(() => setLocalJumpPid(null), 1600);
      return () => clearTimeout(timer);
    }
  }, [highlightedParagraphId, localJumpPid, readerTab, activeArticleId]);

  const activeArticle = useMemo(
    () => articles.find((a) => a.id === activeArticleId) ?? articles[0] ?? null,
    [articles, activeArticleId]
  );

  if (!activeBundle && !activeArticle) {
    return (
      <section className="max-w-[var(--reader-max-width,680px)] mx-auto px-6 sm:px-8 py-16 text-center text-sm text-[var(--text-tertiary)]">
        暂无待读文章，点击上方按钮导入一篇开始阅读。
      </section>
    );
  }

  const articleId = activeBundle?.articleId ?? activeArticle!.id;
  const bundleLang = activeBundle?.lang ?? activeArticle?.lang ?? "en";
  const coreLang = normalizeCoreLang(bundleLang);
  const hasLocalPdf = activeBundle?.sourceMeta.hasLocalPdf === true;
  const domain = activeBundle?.domain ?? activeArticle?.domain ?? "finance";
  const proseFontVar =
    readerFontFamily === "serif" ? "var(--font-serif)" : "var(--font-sans)";
  const proseLineHeight =
    bundleLang === "ja" ? "1.85" : "var(--reader-line-height, 1.8)";

  const triggerOnlineTranslationIfNeeded = async (
    paraPid: string,
    sent: StudySentence,
    mode?: "fast" | "deep"
  ) => {
    if (
      !onTranslateSentence ||
      (mode !== "deep" && !needsOnlineTranslation(sent.zhTranslation))
    ) {
      return;
    }
    const key = `${articleId}:${paraPid}:${sent.sid}`;
    if (translatingKeys[key]) return;
    setTranslatingKeys((prev) => ({ ...prev, [key]: true }));
    try {
      if (mode === "deep") {
        await onTranslateSentence(articleId, paraPid, sent.sid, "deep");
      } else {
        await onTranslateSentence(articleId, paraPid, sent.sid);
      }
    } finally {
      setTranslatingKeys((prev) => ({ ...prev, [key]: false }));
    }
  };

  const handleSpeakWord = (word: string, langToSpeak: TtsLang) => {
    if (!word.trim()) return;
    if (onSpeakText) {
      void onSpeakText(word, langToSpeak);
    } else if (nativeAudioBridge.isTtsAvailable()) {
      void nativeAudioBridge.speakText({ text: word, lang: langToSpeak });
    }
  };

  const openAnyWordLookup = (
    paraPid: string,
    sent: StudySentence,
    surface: string
  ) => {
    const popKey = `${articleId}:${paraPid}:${sent.sid}:any:${surface.toLowerCase()}`;
    if (activeWordPopover?.key === popKey) {
      setActiveWordPopover(null);
      return;
    }
    const reqId = ++lookupReqIdRef.current;
    const localCtx = resolveWordContextLocal(activeBundle, sent.sid, surface);
    const shouldFetchContext =
      Boolean(onLookupWordInContext) && !localCtx.contextMeaningZh;
    const shouldFetchDict =
      Boolean(onLookupAnyWord) && localCtx.baseMeanings.length === 0;

    setActiveWordPopover({
      kind: "any",
      paraPid,
      sentSid: sent.sid,
      sentenceText: sent.rawText,
      sentenceZh: sent.zhTranslation,
      key: popKey,
      surface,
      lookupResult: null,
      contextResult: localCtx,
      loading: shouldFetchContext || shouldFetchDict,
    });

    if (shouldFetchContext && onLookupWordInContext) {
      void onLookupWordInContext(articleId, sent.sid, surface, {
        paragraphId: paraPid,
        lemma: localCtx.lemma,
      })
        .then((ctxRes) => {
          if (lookupReqIdRef.current !== reqId) return;
          setActiveWordPopover((curr) =>
            curr && curr.key === popKey
              ? { ...curr, contextResult: ctxRes, loading: false }
              : curr
          );
        })
        .catch(() => {
          if (lookupReqIdRef.current !== reqId) return;
          setActiveWordPopover((curr) =>
            curr && curr.key === popKey ? { ...curr, loading: false } : curr
          );
        });
    }

    if (onLookupAnyWord) {
      void onLookupAnyWord(surface, coreLang)
        .then((res) => {
          if (lookupReqIdRef.current !== reqId) return;
          setActiveWordPopover((curr) =>
            curr && curr.key === popKey
              ? { ...curr, lookupResult: res, loading: false }
              : curr
          );
        })
        .catch(() => {
          if (lookupReqIdRef.current !== reqId) return;
          setActiveWordPopover((curr) =>
            curr && curr.key === popKey ? { ...curr, loading: false } : curr
          );
        });
    }
  };

  const renderDirectSentenceTranslation = (
    paraPid: string,
    sent: StudySentence,
    revealKey: string,
    isRevealed: boolean
  ) => {
    const isTranslating = Boolean(translatingKeys[revealKey]);
    return (
      <div
        key={`zh-${revealKey}`}
        data-testid={`glass-compare-${paraPid}-${sent.sid}`}
        data-sentence-key={revealKey}
        data-revealed={isRevealed ? "true" : "false"}
        onClick={() => {
          if (!isRevealed) {
            void onRevealSentence({
              articleId,
              paragraphId: paraPid,
              sentence: sent,
              coreLang,
            });
          }
          void triggerOnlineTranslationIfNeeded(paraPid, sent);
        }}
        className="border-l-2 border-[var(--border-subtle)] pl-3.5 py-0.5 text-[15px] leading-[1.78] text-[var(--text-secondary)] select-text"
      >
        <div className="flex items-baseline justify-between gap-2">
          <p className="flex items-center gap-2">
            {isTranslating && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
            )}
            <span>
              {isTranslating ? "正在翻译此句..." : sent.zhTranslation}
            </span>
          </p>
          {onTranslateSentence && !isTranslating && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void triggerOnlineTranslationIfNeeded(paraPid, sent, "deep");
              }}
              className="shrink-0 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--accent)] cursor-pointer"
            >
              精译
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <article
      aria-label="文章正文阅读区"
      className="max-w-[var(--reader-max-width,680px)] mx-auto px-6 sm:px-8 pt-8 sm:pt-10 pb-36"
    >
      {/* Clean Editorial Header */}
      <header className="space-y-4 pb-6 border-b border-[var(--border-subtle)]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-tertiary)] tabular-nums">
          <span>{activeBundle?.sourceMeta.publisher ?? "外刊精读"}</span>
          <span>·</span>
          <span>{DOMAIN_LABELS[domain]}</span>
          <span>·</span>
          <span>{LANG_LABELS[bundleLang]}</span>
          <span>·</span>
          <span>
            {formatDurationLabel(
              activeBundle?.audioTrack?.durationSec ??
                activeArticle?.audio_duration_sec
            )}
          </span>
          {activeArticle?.is_pinned && (
            <span className="inline-flex items-center gap-1 text-[var(--highlight-ink)] ml-1">
              <Pin className="w-3 h-3" />
              已置顶
            </span>
          )}
          {isSafeHttpUrl(activeBundle?.sourceMeta.originalUrl) &&
          activeBundle?.sourceMeta.originalUrl ? (
            <div className="inline-flex items-center gap-2 ml-auto">
              {hasLocalPdf && (
                <span
                  data-testid="pdf-source-meta-badge"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                >
                  <FileText className="w-3 h-3" />
                  <span>PDF 已提取文本</span>
                </span>
              )}
              <a
                href={activeBundle.sourceMeta.originalUrl}
                target="_blank"
                rel="noreferrer"
                data-testid="article-original-source-link"
                className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors"
              >
                <span>原文链接</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          ) : (hasLocalPdf ||
              activeBundle?.sourceMeta.originalUrl?.startsWith(
                "local-pdf://"
              )) && (
            <span
              data-testid="local-pdf-badge"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] ml-auto"
            >
              <FileText className="w-3 h-3" />
              <span>本地 PDF</span>
            </span>
          )}
        </div>

        <h1
          style={{ fontFamily: "var(--font-serif)" }}
          className="text-[26px] sm:text-[30px] font-bold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)]"
        >
          {activeBundle?.title ?? activeArticle?.title}
        </h1>

        {/* Collapsible Article Guide (Collapsed by default!) */}
        {activeBundle && (
          <div className="pt-1">
            <button
              type="button"
              aria-expanded={guideOpen}
              onClick={() => setGuideOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              {guideOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
              )}
              <span>文章导读</span>
            </button>

            {guideOpen && (
              <div
                data-testid="article-guide-panel"
                className="mt-3 rounded-xl bg-[var(--bg-subtle)]/80 border border-[var(--border-subtle)] p-4 space-y-2.5"
              >
                <p className="text-sm leading-relaxed text-[var(--text-primary)]">
                  <span className="font-medium text-[var(--text-secondary)]">
                    摘要：
                  </span>
                  {activeBundle.executivePulse.coreThesis}
                </p>
                {activeBundle.executivePulse.causalChain.length > 0 && (
                  <ol className="space-y-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)] list-decimal list-outside pl-5">
                    {activeBundle.executivePulse.causalChain.map((step, idx) => (
                      <li key={`${step}-${idx}`}>{step}</li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      {/* Desktop Mode Tabs: Original Prose vs Full-Article Chinese Translation */}
      {activeBundle && (
        <div
          data-testid="desktop-reader-view-tabs"
          className="mt-4 flex flex-wrap items-center justify-between gap-2"
        >
          <div
            role="tablist"
            aria-label="桌面阅读视图切换"
            className="inline-flex items-center gap-1 p-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={readerTab === "original"}
              data-testid="desktop-tab-original"
              onClick={() => setReaderTab("original")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                readerTab === "original"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>原文阅读</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={readerTab === "full_zh"}
              data-testid="desktop-tab-full-zh"
              onClick={() => setReaderTab("full_zh")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                readerTab === "full_zh"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Languages className="w-3.5 h-3.5" />
              <span>全文译文</span>
            </button>
          </div>
        </div>
      )}

      {/* Full-Article Cohesive Chinese Translation View on Desktop */}
      {activeBundle && readerTab === "full_zh" ? (
        <FullTranslationView
          bundle={activeBundle}
          onJumpToParagraph={(pid) => {
            setReaderTab("original");
            setLocalJumpPid(pid);
          }}
          onBackToOriginal={() => setReaderTab("original")}
          className="px-0 pt-5 pb-10"
        />
      ) : (
        <>
          {/* M5: 4-Exclusive Lens Bar + AI Provenance + 30s Pre-Read Warmup + Struggle Lifeline */}
          {activeBundle && (
            <>
              {onChangeLens && (
                <ReaderLensBar
                  activeLens={activeLens}
                  onChangeLens={onChangeLens}
                  aiMeta={activeBundle.aiMeta}
                  hasPlainL2={activeBundle.paragraphs.some((p) =>
                    p.sentences.some((s) => Boolean(s.plainL2Paraphrase))
                  )}
                  plainL2Active={showPlainL2}
                  onTogglePlainL2={() => setShowPlainL2((v) => !v)}
                />
              )}
              <PreReadWarmupSheet
                bundle={activeBundle}
                coreLang={coreLang}
                forceExpanded={forceWarmupOpen}
                onForceExpandedConsumed={() => setForceWarmupOpen(false)}
              />
              <StruggleLifelinePill
                visible={
                  !lifelineDismissed &&
                  (struggleCount >= 2 ||
                    activeBundle.coverageSummary?.difficultyBand === "hardcore")
                }
                plainL2Active={showPlainL2}
                onTogglePlainL2={() => setShowPlainL2((v) => !v)}
                onOpenWarmup={() => setForceWarmupOpen(true)}
                onStartListening={
                  onPlayParagraph
                    ? () =>
                        void onPlayParagraph(
                          activeBundle.paragraphs[0]?.pid ?? "p1",
                          activeBundle.paragraphs[0]?.audioStartSec ?? 0
                        )
                    : undefined
                }
                onDismiss={() => setLifelineDismissed(true)}
              />
            </>
          )}

          {/* Continuous Editorial Prose — ZERO nested paragraph/sentence boxes */}
          <div className="mt-8 space-y-6">
        {(activeBundle?.paragraphs ?? []).map((para) => {
          const isHighlighted =
            highlightedParagraphId === para.pid || localJumpPid === para.pid;
          const isPlayingPara = playingParagraphId === para.pid;
          const isFoldedExpanded = Boolean(expandedFoldedPids[para.pid]);

          const focusedSentenceInPara = para.sentences.find(
            (s) =>
              focusedSentenceKey === `${articleId}:${para.pid}:${s.sid}`
          );

          const popoverInPara =
            activeWordPopover && activeWordPopover.paraPid === para.pid
              ? activeWordPopover
              : null;

          const individuallyOpenedTranslations = para.sentences.filter((s) => {
            const k = `${articleId}:${para.pid}:${s.sid}`;
            return Boolean(sentenceTranslationsOpen[k]);
          });
          const hasExplicitParaZh = !isPlaceholderTranslation(
            para.zhTranslation
          );
          const cohesiveParaZh = getParagraphCohesiveTranslation(para);

          const activeSyntaxSentencesInPara = para.sentences.filter((s) => {
            const k = `${articleId}:${para.pid}:${s.sid}`;
            return showSyntaxGlobal || Boolean(sentenceSyntaxOpen[k]);
          });

          const paraSyntaxArcs = activeSyntaxSentencesInPara.flatMap((s) => {
            const len = Math.max(1, codePointLength(s.rawText));
            return deduplicateSyntaxArcs(s.xray, s.jaDeMorphology, len).map(
              (arc) => ({
                sid: s.sid,
                len,
                arc,
              })
            );
          });

          const paraMorphEntries = activeSyntaxSentencesInPara
            .filter((s) => {
              const m = s.jaDeMorphology;
              return Boolean(
                m &&
                  (m.bunsetsuTokens?.length ||
                    m.verbLego?.length ||
                    m.compoundSplits?.length ||
                    m.falseFriends?.length ||
                    m.activatedKana?.length ||
                    m.activatedPhonemes?.length)
              );
            })
            .map((s) => ({ sid: s.sid, morph: s.jaDeMorphology! }));

          return (
            <div
              key={para.pid}
              ref={(el) => {
                paragraphRefs.current[para.pid] = el;
              }}
              data-paragraph-id={para.pid}
              data-flag-highlighted={isHighlighted ? "true" : "false"}
              className={`transition-colors ${
                isHighlighted
                  ? "pl-4 -ml-4 border-l-2 border-[var(--highlight-ink)] bg-[var(--highlight-bg)]/25 rounded-r-lg py-1.5"
                  : isPlayingPara
                  ? "pl-4 -ml-4 border-l-2 border-[var(--accent)]"
                  : ""
              }`}
            >
              {isHighlighted && (
                <div className="text-[11px] font-medium text-[var(--highlight-ink)] mb-1">
                  已定位 · {formatParagraphNumber(para.pid)}
                </div>
              )}

              {/* Optional Collapsible Background Knowledge Disclosure */}
              {para.isFoldedL1Concept && (
                <div className="mb-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3.5 py-2.5">
                  <button
                    type="button"
                    aria-expanded={isFoldedExpanded}
                    onClick={() =>
                      setExpandedFoldedPids((prev) => ({
                        ...prev,
                        [para.pid]: !prev[para.pid],
                      }))
                    }
                    className="flex items-center justify-between w-full text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      {isFoldedExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {para.foldedSummaryZh || "背景知识（已掌握）"}
                      </span>
                    </span>
                    <span className="text-[11px] text-[var(--accent)] shrink-0 ml-2">
                      {isFoldedExpanded ? "收起背景" : "展开背景"}
                    </span>
                  </button>
                  {isFoldedExpanded && (
                    <div
                      data-testid={`folded-l1-detail-${para.pid}`}
                      className="mt-2 pt-2 border-t border-[var(--border-subtle)] text-xs leading-relaxed text-[var(--text-tertiary)]"
                    >
                      已掌握背景概念：
                      {activeBundle?.executivePulse.knownConceptsFolded.join(
                        "、"
                      ) || "前置背景"}
                    </div>
                  )}
                </div>
              )}

              {/* Flowing Continuous Paragraph */}
              <p
                style={{
                  fontFamily: proseFontVar,
                  fontSize: "var(--reader-font-size, 17px)",
                  lineHeight: proseLineHeight,
                }}
                className="text-[var(--text-primary)] tracking-[0.005em]"
              >
                {para.sentences.map((sent, sIdx) => {
                  const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                  const isFocused =
                    focusedSentenceKey === revealKey ||
                    selectedSentenceId === sent.sid;
                  const syntaxOn =
                    showSyntaxGlobal || Boolean(sentenceSyntaxOpen[revealKey]);
                  const arcs = deduplicateSyntaxArcs(
                    sent.xray,
                    sent.jaDeMorphology,
                    Array.from(sent.rawText).length
                  );
                  const segments = segmentSentenceText(
                    sent.rawText,
                    sent.xray,
                    sent.targets,
                    arcs
                  );
                  const runs = groupTargetRuns(segments);

                  return (
                    <span key={sent.sid}>
                      <span
                        data-sentence-id={sent.sid}
                        onClick={() => {
                          setFocusedSentenceKey((prev) =>
                            prev === revealKey ? null : revealKey
                          );
                        }}
                        className={`rounded-[4px] transition-colors cursor-pointer ${
                          isFocused
                            ? "bg-[var(--highlight-bg)]/60"
                            : "hover:bg-[var(--bg-subtle)]/70"
                        }`}
                      >
                        {runs.map((run, rIdx) => {
                          if (run.kind === "plain") {
                            const synCls = syntaxSegmentClass(
                              run.seg,
                              syntaxOn
                            );
                            const tokens = tokenizePlainSegment(
                              run.seg.text,
                              coreLang
                            );
                            return (
                              <span
                                key={`${sent.sid}-p-${rIdx}`}
                                className={synCls || undefined}
                              >
                                {tokens.map((tok, tIdx) =>
                                  tok.clickable ? (
                                    <span
                                      key={`${sent.sid}-w-${rIdx}-${tIdx}`}
                                      data-testid={`any-word-${para.pid}-${sent.sid}-${tok.text}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openAnyWordLookup(
                                          para.pid,
                                          sent,
                                          tok.text
                                        );
                                      }}
                                      className="inline cursor-pointer rounded-[3px] hover:bg-[var(--accent-soft)]/55 hover:text-[var(--accent)] transition-colors"
                                    >
                                      {tok.text}
                                    </span>
                                  ) : (
                                    <span key={`${sent.sid}-sep-${rIdx}-${tIdx}`}>
                                      {tok.text}
                                    </span>
                                  )
                                )}
                              </span>
                            );
                          }

                          const target = run.target;
                          const surface = run.text;
                          const popKey = `${revealKey}:${target.lemma}`;
                          const isPopOpen = activeWordPopover?.key === popKey;
                          const synCls = syntaxSegmentClass(
                            run.segments[0],
                            syntaxOn
                          );

                          return (
                            <button
                              key={`${sent.sid}-t-${target.lemma}-${rIdx}`}
                              type="button"
                              data-testid={`target-word-${para.pid}-${sent.sid}-${target.lemma}`}
                              aria-label={`${surface}（${TIER_LABELS[target.scaffoldTier]}）`}
                              aria-expanded={isPopOpen}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isPopOpen) {
                                  setActiveWordPopover(null);
                                  return;
                                }
                                const localCtx = resolveWordContextLocal(
                                  activeBundle,
                                  sent.sid,
                                  surface,
                                  target.lemma
                                );
                                const shouldFetchContext =
                                  Boolean(onLookupWordInContext) &&
                                  !localCtx.contextMeaningZh;
                                const shouldEnrich =
                                  Boolean(onLookupAnyWord) &&
                                  (target.inlineGloss.startsWith("点击查词：") ||
                                    localCtx.baseMeanings.length === 0);
                                const reqId = ++lookupReqIdRef.current;
                                setActiveWordPopover({
                                  kind: "target",
                                  paraPid: para.pid,
                                  sentSid: sent.sid,
                                  sentenceText: sent.rawText,
                                  sentenceZh: sent.zhTranslation,
                                  key: popKey,
                                  surface,
                                  target,
                                  lookupResult: null,
                                  contextResult: localCtx,
                                  loading: shouldFetchContext || shouldEnrich,
                                });
                                setStruggleCount((c) => c + 1);
                                if (target.triageRole !== "SELF_INFER") {
                                  void onLookupTarget(
                                    coreLang,
                                    target.lemma,
                                    surface,
                                    { articleId, pid: para.pid }
                                  );
                                }
                                if (shouldFetchContext && onLookupWordInContext) {
                                  void onLookupWordInContext(
                                    articleId,
                                    sent.sid,
                                    surface,
                                    {
                                      paragraphId: para.pid,
                                      lemma: target.lemma,
                                    }
                                  )
                                    .then((ctxRes) => {
                                      if (lookupReqIdRef.current !== reqId) {
                                        return;
                                      }
                                      setActiveWordPopover((curr) =>
                                        curr && curr.key === popKey
                                          ? {
                                              ...curr,
                                              contextResult: ctxRes,
                                              loading: false,
                                            }
                                          : curr
                                      );
                                    })
                                    .catch(() => {
                                      if (lookupReqIdRef.current !== reqId) {
                                        return;
                                      }
                                      setActiveWordPopover((curr) =>
                                        curr && curr.key === popKey
                                          ? { ...curr, loading: false }
                                          : curr
                                      );
                                    });
                                }
                                if (shouldEnrich && onLookupAnyWord) {
                                  void onLookupAnyWord(surface, coreLang)
                                    .then((res) => {
                                      if (lookupReqIdRef.current !== reqId) {
                                        return;
                                      }
                                      setActiveWordPopover((curr) =>
                                        curr && curr.key === popKey
                                          ? {
                                              ...curr,
                                              lookupResult: res,
                                              loading: false,
                                            }
                                          : curr
                                      );
                                    })
                                    .catch(() => {
                                      if (lookupReqIdRef.current !== reqId) {
                                        return;
                                      }
                                      setActiveWordPopover((curr) =>
                                        curr && curr.key === popKey
                                          ? { ...curr, loading: false }
                                          : curr
                                      );
                                    });
                                }
                              }}
                              className={`inline font-inherit text-inherit p-0 border-0 align-baseline cursor-pointer ${targetUnderlineClass(
                                target.scaffoldTier
                              )} ${synCls}`}
                            >
                              {surface}
                            </button>
                          );
                        })}
                      </span>
                      {sIdx < para.sentences.length - 1 ? " " : ""}
                    </span>
                  );
                })}
              </p>

              {/* Contextual vs Base Word Popover (works for BOTH annotated targets & ANY clicked word!) */}
              {popoverInPara && (() => {
                const isTarget = popoverInPara.kind === "target";
                const res = popoverInPara.lookupResult;
                const ctx = popoverInPara.contextResult;
                const displayLemma = isTarget
                  ? popoverInPara.target.lemma
                  : ctx?.lemma || res?.lemma || popoverInPara.surface;
                const displayPhonetic =
                  ctx?.ipaOrReading ||
                  (isTarget ? popoverInPara.target.ipaOrReading : null) ||
                  res?.phonetic ||
                  res?.reading ||
                  null;
                const displayPos =
                  ctx?.pos ||
                  (isTarget ? popoverInPara.target.pos : null) ||
                  res?.partOfSpeech ||
                  null;
                const displayJlpt = res?.jlpt || null;
                const contextMeaning =
                  ctx?.contextMeaningZh?.trim() ||
                  (isTarget
                    ? popoverInPara.target.contextMeaningZh?.trim() ||
                      (!popoverInPara.target.inlineGloss.startsWith("点击查词：")
                        ? popoverInPara.target.inlineGloss.trim()
                        : "")
                    : "") ||
                  null;
                const baseMeanings: string[] = [];
                for (const m of ctx?.baseMeanings ?? []) {
                  const clean = m.trim();
                  if (clean && !baseMeanings.includes(clean)) {
                    baseMeanings.push(clean);
                  }
                }
                if (isTarget && popoverInPara.target.baseMeaningZh?.trim()) {
                  const bm = popoverInPara.target.baseMeaningZh.trim();
                  if (!baseMeanings.includes(bm)) baseMeanings.push(bm);
                }
                if (
                  res?.zhGloss &&
                  !res.zhGloss.startsWith("当前处于离线") &&
                  !baseMeanings.includes(res.zhGloss.trim())
                ) {
                  baseMeanings.push(res.zhGloss.trim());
                }
                const nuanceBridge =
                  ctx?.nuanceBridgeZh?.trim() ||
                  (isTarget ? popoverInPara.target.nuanceBridgeZh?.trim() : "") ||
                  null;
                const baseContrast = ctx?.baseMeaningContrastZh?.trim() || null;
                const collocation =
                  ctx?.collocation?.trim() ||
                  (isTarget ? popoverInPara.target.collocation?.trim() : "") ||
                  null;
                const grammarRole = ctx?.grammarRoleZh?.trim() || null;
                const fallbackGloss =
                  contextMeaning ||
                  baseMeanings[0] ||
                  (popoverInPara.loading
                    ? "正在查询语境与词典释义..."
                    : `已选中「${popoverInPara.surface}」`);
                const displayEtymology = isTarget
                  ? popoverInPara.target.etymologyOrTransfer ||
                    res?.etymologyOrTransfer ||
                    null
                  : res?.etymologyOrTransfer || null;
                const displayFalseFriend = isTarget
                  ? popoverInPara.target.falseFriendNote ||
                    res?.falseFriendNote ||
                    null
                  : res?.falseFriendNote || null;
                const effectiveTier: ScaffoldTier | null = isTarget
                  ? popoverInPara.target.scaffoldTier
                  : res?.scaffoldTier ?? null;
                const isInLedger =
                  isTarget ||
                  Boolean(res?.inLedger) ||
                  Boolean(addedLedgerKeys[popoverInPara.key]);

                return (
                  <div
                    data-testid={`word-popover-${displayLemma}`}
                    className="mt-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-sm)] p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-base font-semibold text-[var(--text-primary)]">
                          {displayLemma}
                        </span>
                        {displayPhonetic && (
                          <span className="text-xs text-[var(--text-tertiary)]">
                            {displayPhonetic}
                          </span>
                        )}
                        {displayPos && (
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
                            {displayPos}
                          </span>
                        )}
                        {displayJlpt && (
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium">
                            {displayJlpt}
                          </span>
                        )}
                        {effectiveTier !== null ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            {TIER_LABELS[effectiveTier]}
                          </span>
                        ) : (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
                            语境词典
                          </span>
                        )}
                        <button
                          type="button"
                          data-testid="popover-speak-word-btn"
                          aria-label={`朗读单词 ${displayLemma}`}
                          onClick={() =>
                            handleSpeakWord(popoverInPara.surface, coreLang)
                          }
                          className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!isInLedger && onAddWordToLedger && (
                          <button
                            type="button"
                            data-testid="add-to-ledger-btn"
                            onClick={async () => {
                              await onAddWordToLedger({
                                lang: coreLang,
                                lemma: displayLemma,
                                surfaceForm: popoverInPara.surface,
                                meaningZh:
                                  contextMeaning ??
                                  baseMeanings[0] ??
                                  undefined,
                                phonetic: displayPhonetic ?? undefined,
                                contextSentence: popoverInPara.sentenceText,
                                contextTranslationZh:
                                  popoverInPara.sentenceZh || null,
                                contextMeaningZh: contextMeaning,
                                baseMeaningZh:
                                  baseMeanings.length > 0
                                    ? baseMeanings.join("；")
                                    : null,
                                nuanceBridgeZh: nuanceBridge,
                                sourceArticleId: articleId,
                              });
                              setAddedLedgerKeys((prev) => ({
                                ...prev,
                                [popoverInPara.key]: true,
                              }));
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] hover:brightness-95 transition-all cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            加入生词本
                          </button>
                        )}
                        {!isTarget && addedLedgerKeys[popoverInPara.key] && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]">
                            <Check className="w-3.5 h-3.5" />
                            已加入生词本
                          </span>
                        )}
                        {onSlashMastered &&
                          effectiveTier !== null &&
                          effectiveTier < 3 && (
                            <button
                              type="button"
                              onClick={() => {
                                void onSlashMastered(coreLang, displayLemma);
                                setActiveWordPopover(null);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)] hover:brightness-95 transition-all cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              已掌握
                            </button>
                          )}
                        <button
                          type="button"
                          aria-label="关闭词卡"
                          onClick={() => setActiveWordPopover(null)}
                          className="p-1 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {isTarget &&
                    popoverInPara.target.triageRole === "SELF_INFER" &&
                    popoverInPara.target.inferHint &&
                    !selfInferRevealed[popoverInPara.key] ? (
                      <div
                        data-testid={`self-infer-box-${displayLemma}`}
                        className="rounded-xl bg-[var(--accent-soft)]/55 border border-[var(--accent-border)] p-3 space-y-2"
                      >
                        <div className="text-[11px] font-semibold text-[var(--accent)]">
                          先结合语境猜一猜（猜对记忆更牢固）
                        </div>
                        <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                          {popoverInPara.target.inferHint}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            data-testid={`self-infer-correct-${displayLemma}`}
                            onClick={() => {
                              setSelfInferRevealed((prev) => ({
                                ...prev,
                                [popoverInPara.key]: "correct",
                              }));
                              void onRecordSelfInfer?.(
                                coreLang,
                                popoverInPara.target.lemma,
                                true
                              );
                            }}
                            className="px-3 py-1 rounded-full text-xs font-medium bg-[var(--success-soft)] border border-[var(--success-border)] text-[var(--success)] cursor-pointer"
                          >
                            我想到了 · 核对释义
                          </button>
                          <button
                            type="button"
                            data-testid={`self-infer-reveal-${displayLemma}`}
                            onClick={() => {
                              setSelfInferRevealed((prev) => ({
                                ...prev,
                                [popoverInPara.key]: "wrong",
                              }));
                              void onRecordSelfInfer?.(
                                coreLang,
                                popoverInPara.target.lemma,
                                false
                              );
                            }}
                            className="px-3 py-1 rounded-full text-xs font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] cursor-pointer"
                          >
                            直接看释义
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {contextMeaning ? (
                          <div
                            data-testid="desktop-word-context-meaning"
                            className="rounded-lg bg-[var(--accent-soft)]/60 border border-[var(--accent-border)] px-3 py-2 space-y-1"
                          >
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)]">
                              <Sparkles className="w-3 h-3" />
                              <span>本文语境义</span>
                            </div>
                            <p className="text-sm font-medium text-[var(--text-primary)]">
                              {contextMeaning}
                            </p>
                            {nuanceBridge && (
                              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                                {nuanceBridge}
                              </p>
                            )}
                            {(collocation || grammarRole) && (
                              <div className="flex flex-wrap gap-1.5 pt-0.5 text-[11px]">
                                {collocation && (
                                  <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
                                    搭配：{collocation}
                                  </span>
                                )}
                                {grammarRole && (
                                  <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                                    句中作用：{grammarRole}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="text-sm text-[var(--text-primary)] flex items-center gap-2">
                            {popoverInPara.loading && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
                            )}
                            <span>{fallbackGloss}</span>
                          </div>
                        )}

                        {baseMeanings.length > 0 && (
                          <div
                            data-testid="desktop-word-base-meanings"
                            className="rounded-lg bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)] px-3 py-2 space-y-1"
                          >
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                              <BookOpen className="w-3 h-3" />
                              <span>基础词典义</span>
                            </div>
                            <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                              {baseMeanings.join("；")}
                            </p>
                            {baseContrast && (
                              <p className="text-[11px] text-[var(--highlight-ink)]">
                                {baseContrast}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {res?.enDef && res.enDef !== fallbackGloss && (
                      <div className="text-xs text-[var(--text-tertiary)] leading-relaxed">
                        {res.enDef}
                      </div>
                    )}

                    {/* Quick 2-choice context check when available */}
                    {isTarget &&
                      popoverInPara.target.mcqChoices.length >= 2 && (
                        <div className="pt-1 space-y-2">
                          <div className="text-xs text-[var(--text-tertiary)]">
                            选出正确含义
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {getDeterministicMcqOptions(
                              popoverInPara.target,
                              popoverInPara.sentSid
                            ).map((opt) => (
                              <button
                                key={opt.choice}
                                type="button"
                                onClick={() => {
                                  setMcqFeedback((prev) => ({
                                    ...prev,
                                    [popoverInPara.key]: opt.isCorrect
                                      ? "correct"
                                      : "wrong",
                                  }));
                                  void onAnswerMcq?.(
                                    coreLang,
                                    popoverInPara.target.lemma,
                                    opt.isCorrect
                                  );
                                }}
                                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] text-[var(--text-primary)] transition-colors cursor-pointer"
                              >
                                {opt.choice}
                              </button>
                            ))}
                          </div>
                          {mcqFeedback[popoverInPara.key] && (
                            <div
                              className={`text-xs font-medium ${
                                mcqFeedback[popoverInPara.key] === "correct"
                                  ? "text-[var(--success)]"
                                  : "text-[var(--danger)]"
                              }`}
                            >
                              {mcqFeedback[popoverInPara.key] === "correct"
                                ? "答对了，已记录"
                                : "答错了，稍后会再复习"}
                            </div>
                          )}
                        </div>
                      )}

                    {displayEtymology && (
                      <div className="text-xs text-[var(--text-secondary)]">
                        助记：{displayEtymology}
                      </div>
                    )}

                    {displayFalseFriend && (
                      <div className="flex items-start gap-1.5 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs text-[var(--danger)]">
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                        <span>易混词：{displayFalseFriend}</span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Sleek Inline Sentence Action Strip (ONLY visible when a sentence is tapped!) */}
              {focusedSentenceInPara && (() => {
                const sent = focusedSentenceInPara;
                const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                const isTrOpen = Boolean(sentenceTranslationsOpen[revealKey]);
                const isSynOpen = Boolean(sentenceSyntaxOpen[revealKey]);
                const isFlagged = flaggedFeedbackKey === revealKey;

                return (
                  <div
                    data-testid="sentence-action-bar"
                    className="mt-2.5 flex flex-wrap items-center gap-1"
                  >
                    <div className="inline-flex items-center gap-0.5 p-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-sm)]">
                      <button
                        type="button"
                        onClick={() => {
                          const nextOpen = !isTrOpen;
                          setSentenceTranslationsOpen((prev) => ({
                            ...prev,
                            [revealKey]: nextOpen,
                          }));
                          if (nextOpen && !revealedSentences[revealKey]) {
                            void onRevealSentence({
                              articleId,
                              paragraphId: para.pid,
                              sentence: sent,
                              coreLang,
                            });
                          }
                          if (nextOpen) {
                            void triggerOnlineTranslationIfNeeded(
                              para.pid,
                              sent
                            );
                          }
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                          isTrOpen
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Languages className="w-3.5 h-3.5" />
                        译文
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setSentenceSyntaxOpen((prev) => ({
                            ...prev,
                            [revealKey]: !isSynOpen,
                          }))
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                          isSynOpen
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Highlighter className="w-3.5 h-3.5" />
                        句法
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onSelectSentence({
                            articleId,
                            paragraphId: para.pid,
                            sentenceId: sent.sid,
                            rawText: sent.rawText,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] transition-colors"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        精讲
                      </button>

                      {onPlayParagraph && (
                        <button
                          type="button"
                          onClick={() =>
                            void onPlayParagraph(para.pid, sent.audioStartSec)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          朗读
                        </button>
                      )}

                      {onFlagSentence && (
                        <button
                          type="button"
                          onClick={() => {
                            void onFlagSentence({
                              articleId,
                              paragraphId: para.pid,
                              sentenceId: sent.sid,
                              rawText: sent.rawText,
                              audioSec: sent.audioStartSec,
                            });
                            setFlaggedFeedbackKey(revealKey);
                            setTimeout(() => {
                              setFlaggedFeedbackKey((curr) =>
                                curr === revealKey ? null : curr
                              );
                            }, 1800);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                            isFlagged
                              ? "bg-[var(--highlight-bg)] text-[var(--highlight-ink)]"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Flag className="w-3.5 h-3.5" />
                          {isFlagged ? "已标记" : "标记"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Desktop Syntax Arcs (German Satzklammer SVG) & JA/DE Morphology when 句法 is active */}
              {(paraSyntaxArcs.length > 0 || paraMorphEntries.length > 0) && (
                <div
                  data-testid={`desktop-morphology-${para.pid}`}
                  className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 p-3.5 space-y-3 text-xs"
                >
                  {paraSyntaxArcs.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                        句法连接结构
                      </div>
                      <svg
                        data-testid={`desktop-satzklammer-svg-${para.pid}`}
                        viewBox="0 0 420 38"
                        className="w-full h-9 overflow-visible"
                        aria-label="句法成分连接弧线"
                      >
                        {paraSyntaxArcs.map(({ arc, len }, idx) => {
                          const x1 = Math.max(
                            16,
                            Math.min(
                              404,
                              ((arc.fromRange[0] + arc.fromRange[1]) / 2 / len) *
                                420
                            )
                          );
                          const x2 = Math.max(
                            16,
                            Math.min(
                              404,
                              ((arc.toRange[0] + arc.toRange[1]) / 2 / len) *
                                420
                            )
                          );
                          const midX = (x1 + x2) / 2;
                          const stroke =
                            arc.kind === "satzklammer"
                              ? "var(--highlight-ink)"
                              : "var(--accent)";
                          const yPeak = Math.max(6, 12 - idx * 3);
                          return (
                            <g key={`${arc.id}-${idx}`}>
                              <title>{arc.label}</title>
                              <path
                                d={`M ${x1.toFixed(1)} 32 Q ${midX.toFixed(1)} ${yPeak} ${x2.toFixed(1)} 32`}
                                fill="none"
                                stroke={stroke}
                                strokeWidth="1.75"
                                strokeDasharray={
                                  arc.kind === "satzklammer" ? "none" : "4 2"
                                }
                              />
                              <circle cx={x1} cy={32} r="2.5" fill={stroke} />
                              <circle cx={x2} cy={32} r="2.5" fill={stroke} />
                              <text
                                x={midX}
                                y={yPeak + 9}
                                textAnchor="middle"
                                fill={stroke}
                                fontSize="9.5"
                              >
                                {arc.label}
                              </text>
                            </g>
                          );
                        })}
                      </svg>
                    </div>
                  )}

                  {paraMorphEntries.map(({ sid, morph }) => (
                    <div key={`morph-${sid}`} className="space-y-2">
                      {morph.bunsetsuTokens && morph.bunsetsuTokens.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {morph.bunsetsuTokens.map((tok, idx) => (
                            <span
                              key={`${tok.surface}-${idx}`}
                              className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                            >
                              {tok.reading && !tok.hideFurigana ? (
                                <ruby>
                                  {tok.surface}
                                  <rt className="text-[10px] text-[var(--accent)]">
                                    {tok.reading}
                                  </rt>
                                </ruby>
                              ) : (
                                tok.surface
                              )}
                            </span>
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

                      {morph.compoundSplits && morph.compoundSplits.length > 0 && (
                        <div className="space-y-1.5">
                          {morph.compoundSplits.map((cs, idx) => (
                            <div
                              key={`${cs.word}-${idx}`}
                              className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 flex flex-wrap items-center gap-1.5"
                            >
                              <span className="font-semibold text-[var(--highlight-ink)]">
                                {cs.word}
                              </span>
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

                      {morph.activatedKana &&
                        morph.activatedKana.length > 0 &&
                        onToggleKana && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[var(--text-tertiary)]">
                              涉及假名：
                            </span>
                            {morph.activatedKana.map((k) => {
                              const active = unlockedKana.includes(k);
                              return (
                                <button
                                  key={k}
                                  type="button"
                                  onClick={() => onToggleKana(k)}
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

                      {morph.activatedPhonemes &&
                        morph.activatedPhonemes.length > 0 &&
                        onTogglePhoneme && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[var(--text-tertiary)]">
                              涉及发音：
                            </span>
                            {morph.activatedPhonemes.map((p) => {
                              const active = unlockedPhonemes.includes(p);
                              return (
                                <button
                                  key={p}
                                  type="button"
                                  onClick={() => onTogglePhoneme(p)}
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
                  ))}
                </div>
              )}

              {/* Plain L2 Paraphrase lifeline when toggled */}
              {showPlainL2 &&
                para.sentences.some((s) => Boolean(s.plainL2Paraphrase)) && (
                  <div className="mt-2.5 space-y-1.5">
                    {para.sentences
                      .filter((s) => Boolean(s.plainL2Paraphrase))
                      .map((sent) => (
                        <div
                          key={`plain-${sent.sid}`}
                          data-testid={`desktop-plain-l2-${sent.sid}`}
                          className="rounded-xl bg-[var(--highlight-bg)]/55 border border-[var(--highlight-border)] px-3.5 py-2 text-xs leading-relaxed text-[var(--highlight-ink)]"
                        >
                          <span className="font-semibold mr-1.5">简明外语：</span>
                          <span>{sent.plainL2Paraphrase}</span>
                        </div>
                      ))}
                  </div>
                )}

              {/* Direct Paragraph-Level Cohesive Bilingual Translation (ZERO gray curtains!) */}
              {showBilingual ? (
                <div
                  lang="zh-Hans"
                  data-testid={`para-bilingual-${para.pid}`}
                  className="mt-2.5 border-l-2 border-[var(--border-subtle)] pl-3.5 py-0.5 space-y-1 text-[15px] leading-[1.82] text-[var(--text-secondary)] select-text"
                >
                  {para.discourseRoleZh && (
                    <div className="text-[11px] font-medium text-[var(--accent)]">
                      {para.discourseRoleZh}
                    </div>
                  )}
                  {hasExplicitParaZh ? (
                    <p
                      data-testid={
                        para.sentences.length === 1
                          ? `glass-compare-${para.pid}-${para.sentences[0].sid}`
                          : undefined
                      }
                      onClick={
                        para.sentences.length === 1
                          ? () => {
                              const sent = para.sentences[0];
                              const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                              if (!revealedSentences[revealKey]) {
                                void onRevealSentence({
                                  articleId,
                                  paragraphId: para.pid,
                                  sentence: sent,
                                  coreLang,
                                });
                              }
                            }
                          : undefined
                      }
                    >
                      {para.zhTranslation}
                    </p>
                  ) : (
                    <p>
                      {para.sentences.map((sent, sIdx) => {
                        const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                        const isRevealed = Boolean(revealedSentences[revealKey]);
                        const isTranslating = Boolean(translatingKeys[revealKey]);
                        const text = isTranslating
                          ? "正在翻译此句..."
                          : sent.zhTranslation;
                        return (
                          <span
                            key={`bilingual-${revealKey}`}
                            data-testid={`glass-compare-${para.pid}-${sent.sid}`}
                            data-sentence-key={revealKey}
                            data-revealed={isRevealed ? "true" : "false"}
                            onClick={() => {
                              if (!isRevealed) {
                                void onRevealSentence({
                                  articleId,
                                  paragraphId: para.pid,
                                  sentence: sent,
                                  coreLang,
                                });
                              }
                              void triggerOnlineTranslationIfNeeded(
                                para.pid,
                                sent
                              );
                            }}
                            className="cursor-pointer rounded-[3px] hover:bg-[var(--bg-subtle)]/70 transition-colors"
                          >
                            {text}
                            {sIdx < para.sentences.length - 1 ? " " : ""}
                          </span>
                        );
                      })}
                      {!cohesiveParaZh && para.sentences.length === 0 && (
                        <span className="text-xs italic text-[var(--text-tertiary)]">
                          暂无中文译文
                        </span>
                      )}
                    </p>
                  )}
                </div>
              ) : (
                individuallyOpenedTranslations.length > 0 && (
                  <div className="mt-2.5 space-y-2" lang="zh-Hans">
                    {individuallyOpenedTranslations.map((sent) => {
                      const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                      const isRevealed = Boolean(revealedSentences[revealKey]);
                      return renderDirectSentenceTranslation(
                        para.pid,
                        sent,
                        revealKey,
                        isRevealed
                      );
                    })}
                  </div>
                )
              )}

              {/* Editorial Inline Figures & Formulas */}
              {para.inlineAssets.length > 0 && (
                <div>
                  {para.inlineAssets.map((asset) => (
                    <AssetCard
                      key={asset.assetId}
                      asset={asset}
                      isOffline={isOffline}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
        </>
      )}

      {/* M5: 60s Post-Read Consolidation Loop + Ephemeral Glossary */}
      {activeBundle && (
        <PostReadConsolidationCard
          bundle={activeBundle}
          coreLang={coreLang}
          onOpenPurifyModal={onOpenPurifyModal}
        />
      )}

      {/* Collapsible Related Foreign Reports (Tri-lingual Relay) */}
      {activeBundle?.triLingualRelayAttach && (
        <section className="mt-12 pt-6 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            aria-expanded={relayOpen}
            onClick={() => setRelayOpen((v) => !v)}
            className="flex items-center justify-between w-full text-left py-1 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              {relayOpen ? (
                <ChevronDown className="w-4 h-4 text-[var(--text-tertiary)]" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)]" />
              )}
              <span>相关外语报道</span>
            </span>
            <span className="text-xs text-[var(--text-tertiary)]">
              {[
                activeBundle.triLingualRelayAttach.jaAtomic ? "日语" : null,
                activeBundle.triLingualRelayAttach.deAtomic ? "德语" : null,
              ]
                .filter(Boolean)
                .join(" / ")}
            </span>
          </button>

          {relayOpen && (
            <div className="mt-4 space-y-3">
              {activeBundle.triLingualRelayAttach.jaAtomic && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-[var(--text-tertiary)]">
                      日语报道
                    </div>
                    <button
                      type="button"
                      data-testid="play-relay-ja-btn"
                      aria-label="朗读日语报道"
                      onClick={() => {
                        const ja = activeBundle.triLingualRelayAttach?.jaAtomic;
                        if (!ja) return;
                        if (onPlayParagraph) {
                          void onPlayParagraph("p_ja_atomic", ja.audioStartSec);
                        } else {
                          handleSpeakWord(ja.headline, "ja");
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>朗读</span>
                    </button>
                  </div>
                  <p className="text-base leading-relaxed text-[var(--text-primary)]">
                    {activeBundle.triLingualRelayAttach.jaAtomic.headline}
                  </p>
                  {activeBundle.triLingualRelayAttach.jaAtomic.activatedKana
                    .length > 0 &&
                    onToggleKana && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-xs text-[var(--text-tertiary)]">
                          涉及假名：
                        </span>
                        {activeBundle.triLingualRelayAttach.jaAtomic.activatedKana.map(
                          (k) => {
                            const active = unlockedKana.includes(k);
                            return (
                              <button
                                key={k}
                                type="button"
                                onClick={() => onToggleKana(k)}
                                className={`px-2 py-0.5 rounded-md text-xs border transition-colors ${
                                  active
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]"
                                }`}
                              >
                                {k}
                              </button>
                            );
                          }
                        )}
                      </div>
                    )}
                </div>
              )}

              {activeBundle.triLingualRelayAttach.deAtomic && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-[var(--text-tertiary)]">
                      德语报道
                    </div>
                    <button
                      type="button"
                      data-testid="play-relay-de-btn"
                      aria-label="朗读德语报道"
                      onClick={() => {
                        const de = activeBundle.triLingualRelayAttach?.deAtomic;
                        if (!de) return;
                        if (onPlayParagraph) {
                          void onPlayParagraph("p_de_atomic", de.audioStartSec);
                        } else {
                          handleSpeakWord(de.headline, "de");
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>朗读</span>
                    </button>
                  </div>
                  <p className="text-base leading-relaxed text-[var(--text-primary)]">
                    {activeBundle.triLingualRelayAttach.deAtomic.headline}
                  </p>
                  {activeBundle.triLingualRelayAttach.deAtomic
                    .satzklammerArc && (
                    <div className="text-xs text-[var(--text-secondary)]">
                      {
                        activeBundle.triLingualRelayAttach.deAtomic
                          .satzklammerArc.label
                      }
                    </div>
                  )}
                  {activeBundle.triLingualRelayAttach.deAtomic.activatedPhonemes
                    .length > 0 &&
                    onTogglePhoneme && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-xs text-[var(--text-tertiary)]">
                          涉及发音：
                        </span>
                        {activeBundle.triLingualRelayAttach.deAtomic.activatedPhonemes.map(
                          (p) => {
                            const active = unlockedPhonemes.includes(p);
                            return (
                              <button
                                key={p}
                                type="button"
                                onClick={() => onTogglePhoneme(p)}
                                className={`px-2 py-0.5 rounded-md text-xs border transition-colors ${
                                  active
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]"
                                }`}
                              >
                                {p}
                              </button>
                            );
                          }
                        )}
                      </div>
                    )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Quiet End-of-Article Footer */}
      {(onSetReadStatus ||
        onToggleReadStatus ||
        onToggleFluencyLoop ||
        onOpenPurifyModal) && (
        <footer className="mt-12 pt-6 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(onToggleReadStatus || onSetReadStatus) && (
              <button
                type="button"
                onClick={() =>
                  void (onToggleReadStatus
                    ? onToggleReadStatus()
                    : onSetReadStatus?.("completed"))
                }
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                  activeArticle?.read_status === "completed"
                    ? "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]"
                    : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                {activeArticle?.read_status === "completed"
                  ? "已读完"
                  : "标为已读"}
              </button>
            )}
            {(onToggleFluencyLoop || onSetReadStatus) && (
              <button
                type="button"
                onClick={() =>
                  void (onToggleFluencyLoop
                    ? onToggleFluencyLoop()
                    : onSetReadStatus?.("fluency_loop"))
                }
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                  activeArticle?.read_status === "fluency_loop"
                    ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                    : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <Headphones className="w-3.5 h-3.5" />
                {activeArticle?.read_status === "fluency_loop"
                  ? "已在听单"
                  : "加入听单"}
              </button>
            )}
          </div>

          {onOpenPurifyModal && (
            <button
              type="button"
              onClick={onOpenPurifyModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] text-[var(--text-primary)] transition-colors"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              保存为笔记
            </button>
          )}
        </footer>
      )}
    </article>
  );
}
