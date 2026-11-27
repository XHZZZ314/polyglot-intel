import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  FileText,
  Layers,
  Pin,
  Sparkles,
} from "lucide-react";
import type {
  CoreLang,
  InlineAsset,
  StudyArticleRow,
  StudyBundle,
  StudySentence,
  StudyTarget,
} from "@polyglot-intel/contracts";
import { getMediaUrl } from "@/lib/api";
import { sliceByCodePoints } from "@/features/commute/sentenceSegmentation";
import {
  DOMAIN_LABELS,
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
    <div className="mt-2 rounded-md border border-slate-700/80 bg-slate-950/75 p-2.5 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-sky-300">
          {asset.label}
        </span>
        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
          {asset.kind}
        </span>
      </div>

      {asset.kind === "figure" && (
        <div>
          {resolvedSrc && !imgError ? (
            <img
              src={resolvedSrc}
              alt={asset.label}
              onError={() => setImgError(true)}
              className="max-h-48 w-full object-contain rounded border border-slate-800 bg-slate-900"
            />
          ) : (
            <div className="rounded border border-dashed border-slate-700 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-400">
              图表离线占位（R2 键：{asset.r2ImageKey ?? "无"}）
            </div>
          )}
        </div>
      )}

      {asset.kind === "formula" && asset.svgFormula && (
        <div
          data-testid={`svg-formula-${asset.assetId}`}
          className="rounded border border-slate-800 bg-slate-900/90 p-2 overflow-x-auto"
          dangerouslySetInnerHTML={{
            __html: sanitizeSvgFormula(asset.svgFormula),
          }}
        />
      )}

      <p className="text-xs text-slate-300 leading-relaxed">
        <span className="text-amber-300 font-medium">直觉微注：</span>
        {asset.audioIntuitionZh}
      </p>
    </div>
  );
}

export function ArticleComparisonPane({
  articles,
  activeArticleId,
  activeBundle,
  highlightedParagraphId,
  selectedSentenceId,
  revealedSentences,
  onSelectArticle,
  onSelectSentence,
  onRevealSentence,
  onLookupTarget,
}: ArticleComparisonPaneProps) {
  const [showPdfView, setShowPdfView] = useState(false);
  const [expandedFoldedPids, setExpandedFoldedPids] = useState<
    Record<string, boolean>
  >({});
  const [activeTargetPopover, setActiveTargetPopover] = useState<{
    key: string;
    target: StudyTarget;
  } | null>(null);
  const swipeStartXRef = useRef<Record<string, number>>({});
  const justSwipedRef = useRef<Record<string, boolean>>({});
  const paragraphRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Reset PDF toggle when switching to an article without local PDF
  useEffect(() => {
    if (!activeBundle?.sourceMeta.hasLocalPdf) {
      setShowPdfView(false);
    }
  }, [activeBundle?.articleId, activeBundle?.sourceMeta.hasLocalPdf]);

  // Safely scroll to highlighted paragraph if browser supports scrollIntoView
  useEffect(() => {
    if (!highlightedParagraphId) return;
    const el = paragraphRefs.current[highlightedParagraphId];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightedParagraphId, activeArticleId]);

  const activeArticle =
    articles.find((a) => a.id === activeArticleId) ?? articles[0] ?? null;

  if (!activeBundle && !activeArticle) {
    return (
      <section className="terminal-panel rounded-lg p-6 text-center text-sm text-slate-400">
        暂无活跃学习包，请在左侧投喂 URL、剪藏或 PDF。
      </section>
    );
  }

  const articleId = activeBundle?.articleId ?? activeArticle!.id;
  const coreLang = normalizeCoreLang(
    activeBundle?.lang ?? activeArticle?.lang ?? "en"
  );
  const hasLocalPdf = activeBundle?.sourceMeta.hasLocalPdf === true;

  return (
    <section
      className="terminal-panel rounded-lg p-3.5 flex flex-col gap-3"
      aria-label="中栏原文与毛玻璃对照阅读台"
    >
      {/* Top Article Switcher & Metadata */}
      <div className="flex flex-col gap-2 border-b border-slate-800 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <BookOpen className="w-4 h-4 text-sky-400 shrink-0" />
            <select
              aria-label="切换研学文章"
              value={articleId}
              onChange={(e) => void onSelectArticle(e.target.value)}
              className="flex-1 min-w-0 rounded bg-slate-950/90 border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {articles.map((art) => (
                <option key={art.id} value={art.id}>
                  [{DOMAIN_LABELS[art.domain]} · {art.lang.toUpperCase()}]{" "}
                  {art.title}
                </option>
              ))}
            </select>
          </div>

          {hasLocalPdf && (
            <button
              type="button"
              onClick={() => setShowPdfView((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs border transition-colors ${
                showPdfView
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/50"
                  : "bg-slate-800/80 text-slate-200 border-slate-600 hover:border-sky-400"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              原版 PDF 视图对照
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono">
            {activeBundle?.sourceMeta.publisher ?? "来源待同步"}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
            {DOMAIN_LABELS[activeBundle?.domain ?? activeArticle!.domain]}
          </span>
          {activeArticle?.is_pinned && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
              <Pin className="w-3 h-3" />
              已置顶永不过期
            </span>
          )}
          {activeBundle?.sourceMeta.originalUrl && (
            <a
              href={activeBundle.sourceMeta.originalUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 ml-auto"
            >
              <span>原始信源</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {/* Executive Pulse Summary */}
        {activeBundle && (
          <div className="rounded-md bg-slate-950/75 border border-slate-800 p-2.5">
            <div className="text-xs font-medium text-slate-100">
              <span className="text-amber-400 mr-1.5">核心脉冲：</span>
              {activeBundle.executivePulse.coreThesis}
            </div>
            {activeBundle.executivePulse.causalChain.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-300">
                {activeBundle.executivePulse.causalChain.map((step, idx) => (
                  <span key={`${step}-${idx}`} className="inline-flex items-center gap-1">
                    <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700/80">
                      {step}
                    </span>
                    {idx < activeBundle.executivePulse.causalChain.length - 1 && (
                      <span className="text-slate-500">→</span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Optional Original PDF Comparison View */}
      {hasLocalPdf && showPdfView && activeBundle && (
        <div
          data-testid="pdf-comparison-panel"
          className="rounded-md border border-amber-500/40 bg-slate-950/90 p-3 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
              <FileText className="w-4 h-4" />
              <span>原版双栏 PDF 核对视图</span>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Docling CPU 清洗对照 · {activeBundle.sourceMeta.publisher}
            </span>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/80 p-2.5 text-xs text-slate-300 space-y-1">
            <div>
              <span className="text-slate-400">文档标题：</span>
              <span className="text-slate-100">{activeBundle.title}</span>
            </div>
            {activeBundle.sourceMeta.originalUrl && (
              <div>
                <span className="text-slate-400">原始 PDF / arXiv 地址：</span>
                <a
                  href={activeBundle.sourceMeta.originalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 underline break-all"
                >
                  {activeBundle.sourceMeta.originalUrl}
                </a>
              </div>
            )}
            <p className="text-[11px] text-slate-400">
              已同步抽取 {activeBundle.paragraphs.length} 段结构化文本与{" "}
              {activeBundle.paragraphs.reduce(
                (acc, p) => acc + p.inlineAssets.length,
                0
              )}{" "}
              个图表/公式资产，便于与下方重排流式段落逐页核对。
            </p>
          </div>
        </div>
      )}

      {/* Column Headers for Original vs Glassmorphism Chinese Comparison */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-[11px] font-medium text-slate-400 px-1">
        <div className="md:col-span-7 flex items-center justify-between">
          <span>原版外刊正文 · 靶点脚手架</span>
          <span className="text-slate-500">点击句段送入蓝金双轨</span>
        </div>
        <div className="md:col-span-5 flex items-center justify-between">
          <span>毛玻璃中文对照</span>
          <span className="text-slate-500">点击或右滑单句刮开 (Lapse)</span>
        </div>
      </div>

      {/* Paragraph Rows */}
      <div className="flex flex-col gap-3">
        {(activeBundle?.paragraphs ?? []).map((para) => {
          const isHighlighted = highlightedParagraphId === para.pid;
          const isFoldedExpanded = Boolean(expandedFoldedPids[para.pid]);

          return (
            <div
              key={para.pid}
              ref={(el) => {
                paragraphRefs.current[para.pid] = el;
              }}
              data-paragraph-id={para.pid}
              data-flag-highlighted={isHighlighted ? "true" : "false"}
              className={`rounded-lg border p-3 transition-all ${
                isHighlighted
                  ? "border-amber-400/80 bg-amber-500/5 ring-2 ring-amber-400/50"
                  : "border-slate-800 bg-slate-900/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    #{para.pid}
                  </span>
                  {isHighlighted && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">
                      🚩 锚点聚焦
                    </span>
                  )}
                </div>
                <span className="text-[10px] font-mono text-slate-500">
                  {para.audioStartSec.toFixed(0)}s – {para.audioEndSec.toFixed(0)}s
                </span>
              </div>

              {para.isFoldedL1Concept && (
                <div className="mb-2.5 rounded border border-sky-500/30 bg-sky-950/30 p-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedFoldedPids((prev) => ({
                        ...prev,
                        [para.pid]: !prev[para.pid],
                      }))
                    }
                    className="flex items-center justify-between w-full text-left text-xs text-sky-300 font-medium"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {isFoldedExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {para.foldedSummaryZh || "已折叠熟知 L1 前置概念"}
                      </span>
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-500/30">
                      {isFoldedExpanded ? "收起概念说明" : "展开 L1 概念"}
                    </span>
                  </button>
                  {isFoldedExpanded && (
                    <div
                      data-testid={`folded-l1-detail-${para.pid}`}
                      className="mt-2 pt-2 border-t border-sky-500/20 text-[11px] text-slate-300"
                    >
                      该段落对应概念已进入您的 L2/L3 认知账本（
                      {activeBundle?.executivePulse.knownConceptsFolded.join(
                        ", "
                      ) || "前置概念"}
                      ），默认折叠入门科普以直接推进机制深挖。
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2.5">
                {para.sentences.map((sent) => {
                  const revealKey = `${articleId}:${para.pid}:${sent.sid}`;
                  const isRevealed = Boolean(revealedSentences[revealKey]);
                  const isSentenceSelected = selectedSentenceId === sent.sid;

                  return (
                    <div
                      key={sent.sid}
                      className="grid grid-cols-1 md:grid-cols-12 gap-3 items-stretch"
                    >
                      {/* Left: Original Sentence & Targets */}
                      <div
                        className={`md:col-span-7 rounded-md border p-2.5 flex flex-col gap-2 transition-colors ${
                          isSentenceSelected
                            ? "border-sky-400/80 bg-sky-500/10"
                            : "border-slate-800/90 bg-slate-950/60"
                        }`}
                      >
                        <p className="text-sm leading-relaxed text-slate-100">
                          {sent.rawText}
                        </p>

                        {sent.targets.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {sent.targets.map((target) => {
                              const [start, end] = target.charRange;
                              const surface =
                                end > start
                                  ? sliceByCodePoints(sent.rawText, start, end)
                                  : target.lemma;
                              const popKey = `${revealKey}:${target.lemma}`;
                              const isPopOpen =
                                activeTargetPopover?.key === popKey;

                              return (
                                <button
                                  key={target.lemma}
                                  type="button"
                                  onClick={() => {
                                    setActiveTargetPopover(
                                      isPopOpen
                                        ? null
                                        : { key: popKey, target }
                                    );
                                    void onLookupTarget(
                                      coreLang,
                                      target.lemma,
                                      surface,
                                      { articleId, pid: para.pid }
                                    );
                                  }}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border transition-colors ${
                                    target.scaffoldTier === 0
                                      ? "bg-amber-500/15 text-amber-200 border-amber-500/40"
                                      : target.scaffoldTier === 1
                                      ? "bg-sky-500/15 text-sky-200 border-sky-500/40"
                                      : target.scaffoldTier === 2
                                      ? "bg-slate-800/90 text-slate-300 border-slate-600/60"
                                      : "bg-slate-900 text-slate-400 border-slate-800"
                                  }`}
                                >
                                  <span className="font-medium">{surface}</span>
                                  <span className="text-[10px] opacity-75">
                                    T{target.scaffoldTier}
                                  </span>
                                  {target.scaffoldTier === 0 && (
                                    <span className="text-[10px] text-amber-300/90">
                                      · {target.inlineGloss}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {activeTargetPopover &&
                          activeTargetPopover.key.startsWith(`${revealKey}:`) && (
                            <div className="rounded border border-sky-500/40 bg-slate-900/95 p-2 text-xs text-slate-200 space-y-1">
                              <div className="flex items-center justify-between">
                                <span className="font-semibold text-sky-300">
                                  {activeTargetPopover.target.lemma}
                                </span>
                                <span className="text-[10px] text-slate-400">
                                  已记录点查 (Lapse)
                                </span>
                              </div>
                              <div>{activeTargetPopover.target.inlineGloss}</div>
                              {activeTargetPopover.target.etymologyOrTransfer && (
                                <div className="text-[11px] text-slate-400">
                                  词源/迁移：
                                  {activeTargetPopover.target.etymologyOrTransfer}
                                </div>
                              )}
                              {activeTargetPopover.target.falseFriendNote && (
                                <div className="flex items-center gap-1 text-[11px] text-rose-300">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  <span>
                                    {activeTargetPopover.target.falseFriendNote}
                                  </span>
                                </div>
                              )}
                            </div>
                          )}

                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[10px] font-mono text-slate-500">
                            {para.pid}:{sent.sid}
                          </span>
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
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-slate-800 hover:bg-sky-500/20 text-sky-300 border border-slate-700 hover:border-sky-500/50 transition-colors"
                          >
                            <Sparkles className="w-3 h-3" />
                            深挖此句
                          </button>
                        </div>
                      </div>

                      {/* Right: Gaussian-Blur Glassmorphism Chinese Comparison */}
                      <div
                        role="button"
                        tabIndex={0}
                        aria-label={`中文对照 ${para.pid} ${sent.sid}`}
                        data-testid={`glass-compare-${para.pid}-${sent.sid}`}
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
                              paragraphId: para.pid,
                              sentence: sent,
                              coreLang,
                            });
                          }
                        }}
                        onKeyDown={(e) => {
                          if (
                            (e.key === "Enter" || e.key === " ") &&
                            !isRevealed
                          ) {
                            e.preventDefault();
                            void onRevealSentence({
                              articleId,
                              paragraphId: para.pid,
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
                              paragraphId: para.pid,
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
                              paragraphId: para.pid,
                              sentence: sent,
                              coreLang,
                            });
                          }
                          delete swipeStartXRef.current[revealKey];
                        }}
                        className={`md:col-span-5 glass-comparison-blur rounded-md border p-2.5 flex flex-col justify-between cursor-pointer select-none ${
                          isRevealed
                            ? "border-slate-700 bg-slate-900/75"
                            : "border-slate-800/80 bg-slate-900/50"
                        }`}
                      >
                        <p className="text-xs leading-relaxed text-slate-200">
                          {sent.zhTranslation}
                        </p>
                        <div className="mt-2 flex items-center justify-between text-[10px]">
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <Eye className="w-3 h-3" />
                            {isRevealed ? "已刮开迷雾" : "点击或横滑刮开"}
                          </span>
                          {sent.targets.length > 0 && !isRevealed && (
                            <span className="text-amber-400/80">
                              记 Lapse
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {para.inlineAssets.length > 0 && (
                <div className="mt-2 flex flex-col gap-2">
                  {para.inlineAssets.map((asset) => (
                    <AssetCard key={asset.assetId} asset={asset} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Trilingual Relay Attachment */}
      {activeBundle?.triLingualRelayAttach && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-3 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
            <Layers className="w-3.5 h-3.5" />
            <span>同事件三语共振附挂</span>
          </div>
          {activeBundle.triLingualRelayAttach.jaAtomic && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2 text-xs">
              <div className="text-[11px] text-amber-300 font-medium mb-1">
                🇯🇵 日语原子标题
              </div>
              <div className="text-slate-100">
                {activeBundle.triLingualRelayAttach.jaAtomic.headline}
              </div>
            </div>
          )}
          {activeBundle.triLingualRelayAttach.deAtomic && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2 text-xs">
              <div className="text-[11px] text-sky-300 font-medium mb-1">
                🇩🇪 德语原子标题
              </div>
              <div className="text-slate-100">
                {activeBundle.triLingualRelayAttach.deAtomic.headline}
              </div>
              {activeBundle.triLingualRelayAttach.deAtomic.satzklammerArc && (
                <div className="mt-1 text-[11px] text-slate-400">
                  {
                    activeBundle.triLingualRelayAttach.deAtomic.satzklammerArc
                      .label
                  }
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
