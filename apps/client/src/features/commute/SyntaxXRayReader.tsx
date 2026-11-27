import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Headphones,
  MoreHorizontal,
  Sparkles,
} from "lucide-react";
import type { CoreLang, StudyTarget } from "@polyglot-intel/contracts";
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

export function SyntaxXRayReader({
  audioDockOpen = false,
  onToggleAudioDock,
  onOpenAudioDock,
}: SyntaxXRayReaderProps = {}) {
  const activeBundle = useAppStore((s) => s.activeBundle);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const articles = useAppStore((s) => s.articles);
  const audioState = useAppStore((s) => s.audioState);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const recordParagraphPass = useAppStore((s) => s.recordParagraphPass);
  const setArticleReadStatus = useAppStore((s) => s.setArticleReadStatus);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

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
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);

  const paragraphRefs = useRef<Record<string, HTMLElement | null>>({});
  const topBarRef = useRef<HTMLDivElement | null>(null);

  const activeArticle = useMemo(
    () => articles.find((a) => a.id === activeArticleId) ?? null,
    [articles, activeArticleId]
  );

  // Close Aa / More popovers on Escape or outside click
  useEffect(() => {
    if (!appearanceOpen && !moreOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAppearanceOpen(false);
        setMoreOpen(false);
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
  }, [appearanceOpen, moreOpen]);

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
  }, [activeBundle?.articleId]);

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
              className={`h-9 px-2.5 rounded-lg flex items-center justify-center text-sm font-semibold transition-colors cursor-pointer ${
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
                <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]">
                  {(
                    [
                      { id: "light", label: "浅色" },
                      { id: "dark", label: "深色" },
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
              className="absolute right-4 top-[54px] z-40 w-44 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-[var(--shadow-md)] space-y-0.5"
              data-testid="reader-more-popover"
            >
              <button
                type="button"
                onClick={() => {
                  void setArticleReadStatus(activeBundle.articleId, "completed");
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
                  void setArticleReadStatus(
                    activeBundle.articleId,
                    "fluency_loop"
                  );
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

      {/* Centered Book-Like Editorial Column (max-w-[680px]) */}
      <article className="max-w-[680px] mx-auto px-5 pt-7 pb-28">
        {/* Clean Editorial Header */}
        <header className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
            <span>{activeBundle.sourceMeta.publisher}</span>
            <span>·</span>
            <span>{formatDomainZh(activeBundle.domain)}</span>
            <span>·</span>
            <span>{formatLangZh(activeBundle.lang)}</span>
          </div>

          <h1
            className="text-[24px] sm:text-[28px] font-bold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)]"
            style={{ fontFamily: readerFontStyle }}
          >
            {activeBundle.title}
          </h1>
        </header>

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
                data-active-audio={isAudioActive ? "true" : "false"}
                className={`group relative transition-all ${
                  isAudioActive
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
                        onRequestAudio={onOpenAudioDock}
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

        {/* Clean End-of-Article Footer */}
        <footer className="mt-10 pt-6 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void setArticleReadStatus(activeBundle.articleId, "completed")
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
                void setArticleReadStatus(
                  activeBundle.articleId,
                  "fluency_loop"
                )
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
    </div>
  );
}
