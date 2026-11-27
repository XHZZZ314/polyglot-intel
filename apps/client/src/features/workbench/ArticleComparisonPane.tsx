import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  FileText,
  Flag,
  Headphones,
  Highlighter,
  Languages,
  Pin,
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
} from "@polyglot-intel/contracts";
import { getMediaUrl } from "@/lib/api";
import {
  deduplicateSyntaxArcs,
  getDeterministicMcqOptions,
  segmentSentenceText,
  type TextSegment,
} from "@/features/commute/sentenceSegmentation";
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
  onOpenPurifyModal?: () => void;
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

function AssetCard({ asset }: { asset: InlineAsset }) {
  const [imgError, setImgError] = useState(false);

  let resolvedSrc: string | null = null;
  if (asset.kind === "figure" && asset.r2ImageKey) {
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
          {resolvedSrc && !imgError ? (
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
  showBilingual = false,
  showSyntaxGlobal = false,
  showPdfView = false,
  onTogglePdfView,
  readerFontFamily = "sans",
  playingParagraphId = null,
  onPlayParagraph,
  onFlagSentence,
  onSlashMastered,
  onAnswerMcq,
  onSetReadStatus,
  onOpenPurifyModal,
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
  const [flaggedFeedbackKey, setFlaggedFeedbackKey] = useState<string | null>(
    null
  );
  const [activeTargetPopover, setActiveTargetPopover] = useState<{
    paraPid: string;
    sentSid: string;
    key: string;
    surface: string;
    target: StudyTarget;
  } | null>(null);
  const [mcqFeedback, setMcqFeedback] = useState<
    Record<string, "correct" | "wrong">
  >({});

  const swipeStartXRef = useRef<Record<string, number>>({});
  const justSwipedRef = useRef<Record<string, boolean>>({});
  const paragraphRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Reset transient per-article UI state on article change
  useEffect(() => {
    setGuideOpen(false);
    setRelayOpen(false);
    setFocusedSentenceKey(null);
    setActiveTargetPopover(null);
  }, [activeBundle?.articleId, activeArticleId]);

  // Safely scroll to highlighted paragraph if supported
  useEffect(() => {
    if (!highlightedParagraphId) return;
    const el = paragraphRefs.current[highlightedParagraphId];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightedParagraphId, activeArticleId]);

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

  const renderTranslationRow = (
    paraPid: string,
    sent: StudySentence,
    revealKey: string,
    isRevealed: boolean
  ) => (
    <div
      key={`zh-${revealKey}`}
      role="button"
      tabIndex={0}
      aria-label={`中文译文 ${formatParagraphNumber(paraPid)}`}
      data-testid={`glass-compare-${paraPid}-${sent.sid}`}
      data-sentence-key={revealKey}
      data-revealed={isRevealed ? "true" : "false"}
      onClick={() => {
        if (justSwipedRef.current[revealKey]) {
          delete justSwipedRef.current[revealKey];
          return;
        }
        if (!isRevealed) {
          void onRevealSentence({
            articleId,
            paragraphId: paraPid,
            sentence: sent,
            coreLang,
          });
        }
      }}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !isRevealed) {
          e.preventDefault();
          void onRevealSentence({
            articleId,
            paragraphId: paraPid,
            sentence: sent,
            coreLang,
          });
        }
      }}
      onPointerDown={(e) => {
        delete justSwipedRef.current[revealKey];
        swipeStartXRef.current[revealKey] = e.clientX;
      }}
      onPointerUp={(e) => {
        const startX = swipeStartXRef.current[revealKey];
        if (
          typeof startX === "number" &&
          Math.abs(e.clientX - startX) >= 24 &&
          !isRevealed &&
          !justSwipedRef.current[revealKey]
        ) {
          justSwipedRef.current[revealKey] = true;
          void onRevealSentence({
            articleId,
            paragraphId: paraPid,
            sentence: sent,
            coreLang,
          });
        }
        delete swipeStartXRef.current[revealKey];
      }}
      onTouchStart={(e) => {
        delete justSwipedRef.current[revealKey];
        const x = e.touches?.[0]?.clientX;
        if (typeof x === "number") {
          swipeStartXRef.current[revealKey] = x;
        }
      }}
      onTouchEnd={(e) => {
        const startX = swipeStartXRef.current[revealKey];
        const endX = e.changedTouches?.[0]?.clientX;
        if (
          typeof startX === "number" &&
          typeof endX === "number" &&
          Math.abs(endX - startX) >= 24 &&
          !isRevealed &&
          !justSwipedRef.current[revealKey]
        ) {
          justSwipedRef.current[revealKey] = true;
          void onRevealSentence({
            articleId,
            paragraphId: paraPid,
            sentence: sent,
            coreLang,
          });
        }
        delete swipeStartXRef.current[revealKey];
      }}
      className={
        isRevealed
          ? "border-l-2 border-[var(--border-subtle)] pl-3.5 py-0.5 text-[15px] leading-[1.75] text-[var(--text-secondary)] select-text"
          : "rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] px-3.5 py-2 cursor-pointer select-none flex items-center gap-2 text-xs text-[var(--text-tertiary)] transition-colors"
      }
    >
      {isRevealed ? (
        <p>{sent.zhTranslation}</p>
      ) : (
        <>
          <Eye className="w-3.5 h-3.5 shrink-0" />
          <span>轻点或横滑查看译文</span>
        </>
      )}
    </div>
  );

  return (
    <article
      aria-label="文章正文阅读区"
      className="max-w-[var(--reader-max-width,680px)] mx-auto px-6 sm:px-8 py-8 sm:py-10 pb-28"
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
          {activeBundle?.sourceMeta.originalUrl && (
            <a
              href={activeBundle.sourceMeta.originalUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--accent)] ml-auto transition-colors"
            >
              <span>原文链接</span>
              <ExternalLink className="w-3 h-3" />
            </a>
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

      {/* Conditional Original PDF Comparison Drawer/Card (ONLY when hasLocalPdf === true) */}
      {hasLocalPdf && showPdfView && activeBundle && (
        <div
          data-testid="pdf-comparison-panel"
          className="mt-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)] space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <FileText className="w-4 h-4 text-[var(--accent)]" />
              <span>PDF 原文信息</span>
            </div>
            {onTogglePdfView && (
              <button
                type="button"
                onClick={onTogglePdfView}
                className="text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              >
                收起
              </button>
            )}
          </div>
          <div className="text-xs text-[var(--text-secondary)] space-y-1.5 leading-relaxed">
            <div>
              <span className="text-[var(--text-tertiary)]">来源：</span>
              <span>{activeBundle.sourceMeta.publisher}</span>
            </div>
            <div>
              <span className="text-[var(--text-tertiary)]">标题：</span>
              <span className="text-[var(--text-primary)]">
                {activeBundle.title}
              </span>
            </div>
            {activeBundle.sourceMeta.originalUrl && (
              <div>
                <span className="text-[var(--text-tertiary)]">原文地址：</span>
                <a
                  href={activeBundle.sourceMeta.originalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[var(--accent)] hover:underline break-all"
                >
                  {activeBundle.sourceMeta.originalUrl}
                </a>
              </div>
            )}
            <p className="text-[var(--text-tertiary)]">
              已整理 {activeBundle.paragraphs.length} 段正文与{" "}
              {activeBundle.paragraphs.reduce(
                (acc, p) => acc + p.inlineAssets.length,
                0
              )}{" "}
              处图表/公式，方便与下方正文对照核对。
            </p>
          </div>
        </div>
      )}

      {/* Continuous Editorial Prose — ZERO nested paragraph/sentence boxes */}
      <div className="mt-8 space-y-6">
        {(activeBundle?.paragraphs ?? []).map((para) => {
          const isHighlighted = highlightedParagraphId === para.pid;
          const isPlayingPara = playingParagraphId === para.pid;
          const isFoldedExpanded = Boolean(expandedFoldedPids[para.pid]);

          const focusedSentenceInPara = para.sentences.find(
            (s) =>
              focusedSentenceKey === `${articleId}:${para.pid}:${s.sid}`
          );

          const popoverInPara =
            activeTargetPopover && activeTargetPopover.paraPid === para.pid
              ? activeTargetPopover
              : null;

          const activeTranslationsInPara = para.sentences.filter((s) => {
            const k = `${articleId}:${para.pid}:${s.sid}`;
            return showBilingual || Boolean(sentenceTranslationsOpen[k]);
          });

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
                            return (
                              <span
                                key={`${sent.sid}-p-${rIdx}`}
                                className={synCls || undefined}
                              >
                                {run.seg.text}
                              </span>
                            );
                          }

                          const target = run.target;
                          const surface = run.text;
                          const popKey = `${revealKey}:${target.lemma}`;
                          const isPopOpen =
                            activeTargetPopover?.key === popKey;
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
                                setActiveTargetPopover(
                                  isPopOpen
                                    ? null
                                    : {
                                        paraPid: para.pid,
                                        sentSid: sent.sid,
                                        key: popKey,
                                        surface,
                                        target,
                                      }
                                );
                                void onLookupTarget(
                                  coreLang,
                                  target.lemma,
                                  surface,
                                  { articleId, pid: para.pid }
                                );
                              }}
                              className={`inline font-inherit text-inherit p-0 border-0 align-baseline ${targetUnderlineClass(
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

              {/* Lightweight Word Popover (appears cleanly below paragraph, zero broken lines!) */}
              {popoverInPara && (
                <div
                  data-testid={`word-popover-${popoverInPara.target.lemma}`}
                  className="mt-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-sm)] p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-base font-semibold text-[var(--text-primary)]">
                        {popoverInPara.target.lemma}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        {TIER_LABELS[popoverInPara.target.scaffoldTier]}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {onSlashMastered &&
                        popoverInPara.target.scaffoldTier < 3 && (
                          <button
                            type="button"
                            onClick={() => {
                              void onSlashMastered(
                                coreLang,
                                popoverInPara.target.lemma
                              );
                              setActiveTargetPopover(null);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)] hover:brightness-95 transition-all"
                          >
                            <Check className="w-3.5 h-3.5" />
                            已掌握
                          </button>
                        )}
                      <button
                        type="button"
                        aria-label="关闭词卡"
                        onClick={() => setActiveTargetPopover(null)}
                        className="p-1 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="text-sm text-[var(--text-primary)]">
                    {popoverInPara.target.inlineGloss}
                  </div>

                  {/* Quick 2-choice context check when available */}
                  {popoverInPara.target.mcqChoices.length >= 2 && (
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
                            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] text-[var(--text-primary)] transition-colors"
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

                  {popoverInPara.target.etymologyOrTransfer && (
                    <div className="text-xs text-[var(--text-secondary)]">
                      助记：{popoverInPara.target.etymologyOrTransfer}
                    </div>
                  )}

                  {popoverInPara.target.falseFriendNote && (
                    <div className="flex items-start gap-1.5 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs text-[var(--danger)]">
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>易混词：{popoverInPara.target.falseFriendNote}</span>
                    </div>
                  )}
                </div>
              )}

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

              {/* Calm Bilingual Translations (below paragraph, NEVER a cramped side blur smear!) */}
              {activeTranslationsInPara.length > 0 && (
                <div className="mt-2.5 space-y-2">
                  {activeTranslationsInPara.map((sent) => {
                    const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                    const isRevealed = Boolean(revealedSentences[revealKey]);
                    return renderTranslationRow(
                      para.pid,
                      sent,
                      revealKey,
                      isRevealed
                    );
                  })}
                </div>
              )}

              {/* Editorial Inline Figures & Formulas */}
              {para.inlineAssets.length > 0 && (
                <div>
                  {para.inlineAssets.map((asset) => (
                    <AssetCard key={asset.assetId} asset={asset} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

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
                  <div className="text-xs font-medium text-[var(--text-tertiary)]">
                    日语报道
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
                  <div className="text-xs font-medium text-[var(--text-tertiary)]">
                    德语报道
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
      {(onSetReadStatus || onOpenPurifyModal) && (
        <footer className="mt-12 pt-6 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {onSetReadStatus && (
              <button
                type="button"
                onClick={() => void onSetReadStatus("completed")}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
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
            {onSetReadStatus && (
              <button
                type="button"
                onClick={() => void onSetReadStatus("fluency_loop")}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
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
