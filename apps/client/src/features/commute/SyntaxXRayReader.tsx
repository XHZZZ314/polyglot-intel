import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle,
  ChevronDown,
  ChevronRight,
  Headphones,
  Layers,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Sparkles,
} from "lucide-react";
import type { CoreLang, StudyTarget } from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";
import { InlinePeekCapsule } from "./InlinePeekCapsule";
import { SentenceCard } from "./SentenceCard";
import {
  TriLingualRelayPanel,
  type FuriganaDisplayMode,
} from "./TriLingualRelayPanel";

function formatSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function SyntaxXRayReader() {
  const activeBundle = useAppStore((s) => s.activeBundle);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const articles = useAppStore((s) => s.articles);
  const audioState = useAppStore((s) => s.audioState);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
  const recordParagraphPass = useAppStore((s) => s.recordParagraphPass);
  const setArticleReadStatus = useAppStore((s) => s.setArticleReadStatus);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

  const [revealedSentenceSid, setRevealedSentenceSid] = useState<string | null>(
    null
  );
  const [expandedFoldedPids, setExpandedFoldedPids] = useState<
    Record<string, boolean>
  >({});
  const [passedPids, setPassedPids] = useState<Record<string, boolean>>({});
  const [pulseExpanded, setPulseExpanded] = useState(false);
  const [furiganaMode, setFuriganaMode] = useState<FuriganaDisplayMode>("auto");
  const [globalXrayDefault, setGlobalXrayDefault] = useState(false);

  const paragraphRefs = useRef<Record<string, HTMLElement | null>>({});

  const activeArticle = useMemo(
    () => articles.find((a) => a.id === activeArticleId) ?? null,
    [articles, activeArticleId]
  );

  // Auto-collapse single-sentence translation on article or paragraph change
  useEffect(() => {
    setRevealedSentenceSid(null);
  }, [activeBundle?.articleId, audioState.paragraphId]);

  // Auto-collapse single-sentence translation on browser/WebView window scroll
  useEffect(() => {
    if (revealedSentenceSid === null || typeof window === "undefined") return;
    const handleWindowScroll = () => {
      setRevealedSentenceSid(null);
    };
    window.addEventListener("scroll", handleWindowScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleWindowScroll);
    };
  }, [revealedSentenceSid]);

  // Reset per-article local expand/pass state when switching articles
  useEffect(() => {
    setExpandedFoldedPids({});
    setPassedPids({});
  }, [activeBundle?.articleId]);

  // Auto-scroll spotlight to active paragraph matching audioState.paragraphId
  useEffect(() => {
    if (!activeBundle) return;
    if (audioState.articleId !== activeBundle.articleId) return;
    if (!audioState.paragraphId) return;
    const el = paragraphRefs.current[audioState.paragraphId];
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [activeBundle, audioState.articleId, audioState.paragraphId]);

  if (!activeBundle) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center space-y-3">
        <p className="text-sm text-slate-300">尚未选择研读内容</p>
        <button
          type="button"
          onClick={() => setCommuteSubView("feed")}
          className="px-4 py-2 rounded-lg bg-sky-500/20 border border-sky-400/50 text-sky-200 text-xs font-medium"
        >
          返回脉冲首页
        </button>
      </div>
    );
  }

  const effectiveCoreLang: CoreLang =
    activeBundle.lang === "ja" || activeBundle.lang === "de"
      ? activeBundle.lang
      : "en";

  const isCurrentArticleAudio = audioState.articleId === activeBundle.articleId;
  const durationSec = Math.max(
    1,
    audioState.durationSec || activeBundle.audioTrack?.durationSec || 45
  );
  const currentPos = isCurrentArticleAudio ? audioState.positionSec : 0;

  const handlePrimaryPlayPause = () => {
    if (isCurrentArticleAudio) {
      if (audioState.isPlaying) {
        void pauseAudio();
      } else {
        void resumeAudio();
      }
    } else {
      const firstPid = activeBundle.paragraphs[0]?.pid ?? "p1";
      const startSec = activeBundle.paragraphs[0]?.audioStartSec ?? 0;
      void playArticleParagraph(activeBundle.articleId, firstPid, startSec);
    }
  };

  const handleParagraphPass = async (pid: string, targets: StudyTarget[]) => {
    await recordParagraphPass(activeBundle.articleId, pid, targets);
    setPassedPids((prev) => ({ ...prev, [pid]: true }));
  };

  const cycleFuriganaMode = () => {
    setFuriganaMode((prev) =>
      prev === "auto" ? "show" : prev === "show" ? "hide" : "auto"
    );
  };

  const furiganaLabel =
    furiganaMode === "auto"
      ? "假名: 自动"
      : furiganaMode === "show"
      ? "假名: 全显"
      : "假名: 全隐";

  return (
    <div
      className="space-y-3 pb-28"
      data-testid="syntax-xray-reader"
      onScroll={() => {
        if (revealedSentenceSid !== null) {
          setRevealedSentenceSid(null);
        }
      }}
    >
      {/* Sticky Mini Audio Bar */}
      <div
        className="sticky top-[88px] z-20 rounded-xl border border-slate-700/90 bg-slate-950/95 backdrop-blur px-3 py-2.5 shadow-lg space-y-2"
        style={{ top: "var(--commute-header-offset, 0px)" }}
        data-testid="sticky-audio-bar"
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setCommuteSubView("feed")}
            className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            脉冲
          </button>

          <div className="flex items-center gap-1.5 text-[11px] font-mono text-sky-300 truncate">
            <Headphones className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isCurrentArticleAudio
                ? `段落 ${audioState.paragraphId ?? "p1"}`
                : "待播音"}
            </span>
            <span className="text-slate-400">
              {formatSec(currentPos)} / {formatSec(durationSec)}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void seekAudio(Math.max(0, currentPos - 10))}
              aria-label="后退10秒"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handlePrimaryPlayPause}
              aria-label={
                isCurrentArticleAudio && audioState.isPlaying
                  ? "暂停播放"
                  : "开始播放"
              }
              data-testid="reader-play-pause-btn"
              className="p-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
            >
              {isCurrentArticleAudio && audioState.isPlaying ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                void seekAudio(Math.min(durationSec, currentPos + 10))
              }
              aria-label="前进10秒"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <input
          type="range"
          min={0}
          max={durationSec}
          step={1}
          value={Math.min(durationSec, Math.floor(currentPos))}
          onChange={(e) => void seekAudio(Number(e.target.value))}
          aria-label="音频进度条"
          className="w-full h-1.5 accent-sky-400 cursor-pointer"
        />
      </div>

      {/* Article Header & Controls */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
            {activeBundle.lang.toUpperCase()}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">
            {activeBundle.domain.toUpperCase()}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400">
            {activeBundle.renderMode}
          </span>
          <span className="text-slate-400 ml-auto">
            {activeBundle.sourceMeta.publisher}
          </span>
        </div>

        <h2 className="text-base font-semibold leading-snug text-slate-100">
          {activeBundle.title}
        </h2>

        {/* Reader Toolbar */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setGlobalXrayDefault((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
              globalXrayDefault
                ? "bg-sky-500/20 border-sky-400/50 text-sky-200"
                : "bg-slate-800 border-slate-700 text-slate-300"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            {globalXrayDefault ? "全篇 X-Ray: 开" : "全篇 X-Ray: 关"}
          </button>

          <button
            type="button"
            onClick={cycleFuriganaMode}
            data-testid="furigana-toggle-btn"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs bg-slate-800 border border-slate-700 text-slate-200 hover:border-sky-400/50"
          >
            {furiganaLabel}
          </button>

          <button
            type="button"
            onClick={() =>
              void setArticleReadStatus(activeBundle.articleId, "completed")
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
              activeArticle?.read_status === "completed"
                ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-200"
                : "bg-slate-800 border-slate-700 text-slate-300 hover:border-emerald-400/50"
            }`}
          >
            <CheckCircle className="w-3.5 h-3.5" />
            {activeArticle?.read_status === "completed" ? "已完读" : "标记已读"}
          </button>

          <button
            type="button"
            onClick={() =>
              void setArticleReadStatus(activeBundle.articleId, "fluency_loop")
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
              activeArticle?.read_status === "fluency_loop"
                ? "bg-violet-500/20 border-violet-400/50 text-violet-200"
                : "bg-slate-800 border-slate-700 text-slate-300 hover:border-violet-400/50"
            }`}
          >
            <Headphones className="w-3.5 h-3.5" />
            {activeArticle?.read_status === "fluency_loop"
              ? "已在磨耳朵池"
              : "加入磨耳朵"}
          </button>
        </div>

        {/* Collapsible Executive Pulse */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 overflow-hidden">
          <button
            type="button"
            onClick={() => setPulseExpanded((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2 text-xs text-slate-300 hover:bg-slate-800/50"
          >
            <span className="font-medium text-sky-300">
              核心论点脉络 · Executive Pulse
            </span>
            {pulseExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
          {pulseExpanded && (
            <div className="px-3 pb-3 pt-1 border-t border-slate-800/80 space-y-2 text-xs">
              <p className="text-slate-100 leading-relaxed">
                {activeBundle.executivePulse.coreThesis}
              </p>
              <ul className="space-y-1 text-slate-300 list-disc list-inside">
                {activeBundle.executivePulse.causalChain.map((step, idx) => (
                  <li key={`${step}-${idx}`}>{step}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {/* Paragraphs Stream */}
      <div className="space-y-4">
        {activeBundle.paragraphs.map((para) => {
          const isAudioActive =
            isCurrentArticleAudio && audioState.paragraphId === para.pid;
          const isFoldedExpanded = Boolean(expandedFoldedPids[para.pid]);
          const isFoldedCollapsed = para.isFoldedL1Concept && !isFoldedExpanded;
          const paraTargets = para.sentences.flatMap((s) => s.targets);
          const isPassed = Boolean(passedPids[para.pid]);

          return (
            <article
              key={para.pid}
              ref={(el) => {
                paragraphRefs.current[para.pid] = el;
              }}
              data-pid={para.pid}
              data-active-audio={isAudioActive ? "true" : "false"}
              className={`rounded-2xl border p-3.5 space-y-3 transition-all ${
                isAudioActive
                  ? "border-sky-500/60 border-l-4 border-l-sky-400 bg-sky-950/20 shadow-md"
                  : "border-slate-800/90 bg-slate-900/55"
              }`}
            >
              {/* Paragraph Header */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    {para.pid}
                  </span>
                  {isAudioActive && (
                    <span className="text-[11px] font-mono text-sky-300">
                      聚光朗读中
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void playArticleParagraph(
                        activeBundle.articleId,
                        para.pid,
                        para.audioStartSec
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-sky-300"
                  >
                    <Play className="w-3 h-3" />
                    播放本段
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleParagraphPass(para.pid, paraTargets)
                    }
                    data-testid={`pass-paragraph-${para.pid}`}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                      isPassed
                        ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-200"
                        : "bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/30 text-emerald-300"
                    }`}
                  >
                    <CheckCircle className="w-3 h-3" />
                    {isPassed ? "本段已结算" : "完读本段"}
                  </button>
                </div>
              </div>

              {/* Folded L1 Concept Banner */}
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
                  className="w-full rounded-xl border border-indigo-500/35 bg-indigo-950/30 px-3 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-indigo-950/50 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Layers className="w-4 h-4 text-indigo-300 shrink-0" />
                    <span className="text-xs text-indigo-100">
                      {para.foldedSummaryZh ?? "已折叠熟知 L1 前置概念"}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-indigo-300 shrink-0">
                    {isFoldedExpanded ? "收起原文" : "展开原文"}
                  </span>
                </button>
              )}

              {/* Sentences & Inline Peek Assets */}
              {!isFoldedCollapsed && (
                <div className="space-y-3">
                  {para.sentences.map((sent) => (
                    <SentenceCard
                      key={sent.sid}
                      articleId={activeBundle.articleId}
                      pid={para.pid}
                      effectiveCoreLang={effectiveCoreLang}
                      sentence={sent}
                      isTranslationRevealed={revealedSentenceSid === sent.sid}
                      onSetTranslationRevealed={(sid, reveal) => {
                        setRevealedSentenceSid(reveal ? sid : null);
                      }}
                      furiganaMode={furiganaMode}
                      defaultXrayActive={globalXrayDefault}
                    />
                  ))}

                  {para.inlineAssets.map((asset) => (
                    <InlinePeekCapsule
                      key={`${activeBundle.articleId}:${asset.assetId}`}
                      articleId={activeBundle.articleId}
                      asset={asset}
                    />
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>

      {/* Tri-Lingual Relay Panel */}
      {activeBundle.triLingualRelayAttach && (
        <TriLingualRelayPanel
          articleId={activeBundle.articleId}
          relay={activeBundle.triLingualRelayAttach}
          furiganaMode={furiganaMode}
        />
      )}
    </div>
  );
}
