import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  X,
} from "lucide-react";
import type {
  CoreLang,
  DeepAnalysisStatus,
  Domain,
  PulseSummaryZh,
  StudyArticleRow,
} from "@polyglot-intel/contracts";
import { TodayPlanBar } from "@/features/home/TodayPlanBar";
import { registerAndroidBackHandler } from "@/features/reader";
import { useAppStore } from "@/store/useAppStore";
import {
  formatDomainZh,
  formatEstimateMinutesZh,
  formatLangZh,
  formatReadStatusZh,
} from "./commuteLabels";

type FeedFilter = "all" | "en" | "ja" | "de";

export interface MorningPulseFeedProps {
  onOpenImport?: () => void;
  onOpenBlindCommute?: () => void;
}

function parsePulseSummary(
  raw: StudyArticleRow["pulse_summary_zh"]
): PulseSummaryZh | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<PulseSummaryZh>;
  if (typeof obj.thesis !== "string") return null;
  return {
    thesis: obj.thesis,
    causal_chain: Array.isArray(obj.causal_chain)
      ? obj.causal_chain.map(String)
      : [],
    worth_reading_reason:
      typeof obj.worth_reading_reason === "string"
        ? obj.worth_reading_reason
        : "",
  };
}

function resolveDeepAnalysisBadge(
  status: DeepAnalysisStatus | null | undefined,
  hasTextOffline: boolean,
  isV11Bundle: boolean
): { label: string; cls: string } | null {
  if (status === "queued") {
    return {
      label: "等待 PC 精算",
      cls: "bg-[var(--highlight-bg)] text-[var(--highlight-ink)]",
    };
  }
  if (status === "processing") {
    return {
      label: "PC 精算中",
      cls: "bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  if (status === "failed") {
    return {
      label: "精算待重试",
      cls: "bg-[var(--danger-soft)] text-[var(--danger)]",
    };
  }
  if (status === "ready" || (hasTextOffline && isV11Bundle)) {
    return {
      label: "离线精算就绪",
      cls: "bg-[var(--success-soft)] text-[var(--success)]",
    };
  }
  return null;
}

const LANG_FILTERS: Array<{ id: FeedFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "en", label: "英" },
  { id: "ja", label: "日" },
  { id: "de", label: "德" },
];

const CAPTURE_LANGS: Array<{ id: CoreLang; label: string }> = [
  { id: "en", label: "英语 EN" },
  { id: "ja", label: "日语 JA" },
  { id: "de", label: "德语 DE" },
];

const CAPTURE_DOMAINS: Array<{ id: Domain; label: string }> = [
  { id: "finance", label: "财经" },
  { id: "politics", label: "时政" },
  { id: "ai", label: "AI" },
];

export function MorningPulseFeed({
  onOpenImport,
  onOpenBlindCommute,
}: MorningPulseFeedProps = {}) {
  const articles = useAppStore((s) => s.articles);
  const bundlesById = useAppStore((s) => s.bundlesById);
  const cachedBundleIds = useAppStore((s) => s.cachedBundleIds);
  const cachedAudioIds = useAppStore((s) => s.cachedAudioIds);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pullLiveNews = useAppStore((s) => s.pullLiveNews);
  const queueArticleForPc = useAppStore((s) => s.queueArticleForPc);

  const [filter, setFilter] = useState<FeedFilter>("all");
  const [isPullingNews, setIsPullingNews] = useState(false);
  const [pullToast, setPullToast] = useState<string | null>(null);

  // Mobile Quick-Capture Sheet state (+ 剪藏)
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureUrl, setCaptureUrl] = useState("");
  const [captureTitle, setCaptureTitle] = useState("");
  const [captureText, setCaptureText] = useState("");
  const [captureLang, setCaptureLang] = useState<CoreLang>("en");
  const [captureDomain, setCaptureDomain] = useState<Domain>("finance");
  const [captureSubmitting, setCaptureSubmitting] = useState(false);
  const [captureFeedback, setCaptureFeedback] = useState<{
    message: string;
    articleId?: string;
    isError?: boolean;
  } | null>(null);

  // Close Quick-Capture Sheet cleanly on Android back button
  useEffect(() => {
    if (!captureOpen) return;
    return registerAndroidBackHandler(() => {
      setCaptureOpen(false);
      return true;
    });
  }, [captureOpen]);

  const activeArticles = useMemo(
    () => articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE"),
    [articles]
  );

  const matchesLangFilter = (art: StudyArticleRow): boolean => {
    if (filter === "all") return true;
    return art.lang === filter;
  };

  const visibleArticles = useMemo(
    () =>
      activeArticles.filter(
        (a) =>
          (a.funnel_stage === "MORNING_DIGEST" ||
            a.funnel_stage === "L1_PULSE" ||
            a.funnel_stage === "L2_BUNDLE" ||
            a.funnel_stage === "L0_RAW") &&
          matchesLangFilter(a)
      ),
    [activeArticles, filter]
  );

  const handleOpenArticle = async (articleId: string) => {
    await selectArticle(articleId);
    setCommuteSubView("reader");
  };

  const handlePullLiveNews = async () => {
    if (isPullingNews) return;
    setIsPullingNews(true);
    setPullToast(null);
    try {
      const langParam = filter === "all" ? "all" : filter;
      const res = await pullLiveNews(langParam);
      setPullToast(res.message);
    } catch {
      setPullToast("拉取外刊失败，请检查网络后重试");
    } finally {
      setIsPullingNews(false);
    }
  };

  const handleOpenCapture = () => {
    setCaptureFeedback(null);
    setCaptureOpen(true);
  };

  const handleSubmitCapture = async (e: FormEvent) => {
    e.preventDefault();
    if (captureSubmitting) return;
    const cleanUrl = captureUrl.trim();
    const cleanText = captureText.trim();
    if (!cleanUrl && !cleanText) {
      setCaptureFeedback({
        message: "请粘贴原文链接或外文正文内容。",
        isError: true,
      });
      return;
    }

    setCaptureSubmitting(true);
    setCaptureFeedback(null);
    try {
      const res = await queueArticleForPc({
        url: cleanUrl || undefined,
        title: captureTitle.trim() || undefined,
        text: cleanText || undefined,
        lang: captureLang,
        domain: captureDomain,
      });
      setCaptureUrl("");
      setCaptureTitle("");
      setCaptureText("");
      setCaptureFeedback({
        message: res.queuedForPc
          ? "已加入 PC 深度精算队列，完成后自动同步"
          : "PC 已完成深度精算，可直接开始精读",
        articleId: res.article.id,
      });
    } catch {
      setCaptureFeedback({
        message: "剪藏保存失败，请稍后重试。",
        isError: true,
      });
    } finally {
      setCaptureSubmitting(false);
    }
  };

  return (
    <div
      className="max-w-[740px] mx-auto px-4 sm:px-5 py-4 pb-24 space-y-5"
      data-testid="morning-pulse-feed"
    >
      {/* 1. Clean 1-Row Language Filter Pills + Live Pull + "+ 剪藏" Quick Capture */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div
            className="flex items-center gap-1.5"
            role="tablist"
            aria-label="语言筛选"
          >
            {LANG_FILTERS.map((item) => {
              const active = filter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`feed-filter-${item.id}`}
                  onClick={() => setFilter(item.id)}
                  className={`px-3 py-1.5 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--text-primary)] text-[var(--text-inverse)]"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isPullingNews}
              onClick={() => void handlePullLiveNews()}
              data-testid="pull-live-news-btn"
              aria-label="拉取最新外刊"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[12px] font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] disabled:opacity-55 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isPullingNews ? "animate-spin" : ""}`}
              />
              <span className="hidden sm:inline">
                {isPullingNews ? "拉取中" : "拉取外刊"}
              </span>
            </button>

            <button
              type="button"
              onClick={handleOpenCapture}
              data-testid="mobile-quick-capture-btn"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[12px] font-semibold bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] hover:bg-[var(--accent-solid)] hover:text-white transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>剪藏</span>
            </button>
          </div>
        </div>

        {pullToast && (
          <div
            role="status"
            data-testid="pull-news-feedback"
            className="rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] px-3.5 py-2 text-xs text-[var(--accent)] flex items-center justify-between gap-2"
          >
            <span>{pullToast}</span>
            <button
              type="button"
              onClick={() => setPullToast(null)}
              aria-label="关闭提示"
              className="p-0.5 rounded hover:bg-[var(--bg-surface)]/50 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* 2. Single Focused Hero Card: 继续阅读 / 今日精读 */}
      <TodayPlanBar
        onOpenArticle={(id) => void handleOpenArticle(id)}
        onOpenBlindCommute={onOpenBlindCommute}
      />

      {/* 3. Clean Editorial Article List with Honest Offline & PC Analysis Badges */}
      <section aria-label="今日阅读列表">
        {visibleArticles.length === 0 ? (
          <div className="py-14 text-center space-y-3">
            <p className="text-sm text-[var(--text-tertiary)]">
              当前筛选下暂无文章，点击右上角「+ 剪藏」快速添加一篇吧。
            </p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleOpenCapture}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--accent-solid)] text-white text-xs font-medium hover:bg-[var(--accent-solid-hover)] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                快速剪藏
              </button>
              {onOpenImport && (
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-muted)] transition-colors cursor-pointer"
                >
                  完整导入
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {visibleArticles.map((art) => {
              const pulse = parsePulseSummary(art.pulse_summary_zh);
              const showStatus = art.read_status !== "unread";
              const isDigest = art.funnel_stage === "MORNING_DIGEST";

              // HONEST offline cache check — NEVER fake from art.r2_bundle_key / art.r2_audio_key!
              const cachedBundle = bundlesById[art.id];
              const hasTextOffline = Boolean(
                cachedBundleIds[art.id] || cachedBundle
              );
              const hasAudioOffline = Boolean(cachedAudioIds[art.id]);
              const analysisBadge = resolveDeepAnalysisBadge(
                art.deep_analysis_status,
                hasTextOffline,
                cachedBundle?.bundleVersion === "1.1"
              );

              return (
                <article
                  key={art.id}
                  data-testid={`feed-card-${art.id}`}
                  onClick={() => void handleOpenArticle(art.id)}
                  className="py-4 sm:py-5 px-3 -mx-3 rounded-xl hover:bg-[var(--bg-subtle)]/65 transition-colors cursor-pointer flex items-start justify-between gap-3.5"
                >
                  <div className="min-w-0 flex-1">
                    {/* Quiet 1-line meta + honest offline & deep analysis badges */}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-tertiary)] tabular-nums">
                      {isDigest && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[10px] font-semibold text-[var(--accent)]">
                          晨读
                        </span>
                      )}
                      <span>{formatLangZh(art.lang)}</span>
                      <span>·</span>
                      <span>{formatDomainZh(art.domain)}</span>
                      <span>·</span>
                      <span>
                        {formatEstimateMinutesZh(art.audio_duration_sec)}
                      </span>

                      {hasTextOffline && (
                        <span
                          data-testid={`badge-offline-text-${art.id}`}
                          title="正文已离线缓存"
                          className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] font-medium text-[var(--text-secondary)]"
                        >
                          文
                        </span>
                      )}

                      {hasAudioOffline && (
                        <span
                          data-testid={`badge-offline-audio-${art.id}`}
                          title="原声音频已离线缓存"
                          className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[10px] font-medium text-[var(--accent)]"
                        >
                          音
                        </span>
                      )}

                      {analysisBadge && (
                        <span
                          data-testid={`analysis-status-${art.id}`}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${analysisBadge.cls}`}
                        >
                          {analysisBadge.label}
                        </span>
                      )}

                      {!hasTextOffline && !analysisBadge && (
                        <span
                          data-testid={`badge-not-cached-${art.id}`}
                          className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-tertiary)]"
                        >
                          待下载
                        </span>
                      )}

                      {showStatus && (
                        <>
                          <span>·</span>
                          <span
                            className={
                              art.read_status === "completed"
                                ? "text-[var(--success)]"
                                : "text-[var(--accent)]"
                            }
                          >
                            {formatReadStatusZh(art.read_status)}
                          </span>
                        </>
                      )}

                      {art.is_pinned && (
                        <span
                          className="inline-flex items-center text-[var(--highlight-ink)] ml-0.5"
                          title="已置顶"
                          aria-label="已置顶"
                        >
                          <Pin className="w-3 h-3" />
                        </span>
                      )}
                    </div>

                    {/* Clear headline */}
                    <h3 className="text-[17px] font-semibold text-[var(--text-primary)] leading-[1.4] tracking-[-0.01em] mt-1.5">
                      {art.title}
                    </h3>

                    {/* Concise 2-line Chinese summary */}
                    {pulse?.thesis && (
                      <p className="text-[14px] text-[var(--text-secondary)] leading-relaxed line-clamp-2 mt-1.5">
                        {pulse.thesis}
                      </p>
                    )}
                  </div>

                  {/* Quiet play icon */}
                  <button
                    type="button"
                    data-testid={
                      isDigest
                        ? `play-digest-${art.id}`
                        : `play-article-${art.id}`
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      void playArticleParagraph(art.id, "p1", 0);
                    }}
                    aria-label={`朗读 ${art.title}`}
                    className="shrink-0 mt-1 w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Lightweight Mobile Quick-Capture Bottom Sheet (+ 剪藏) */}
      {captureOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="快速剪藏"
          data-testid="mobile-capture-sheet"
          onClick={() => setCaptureOpen(false)}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-[2px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[480px] rounded-t-3xl sm:rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-sheet)] p-5 space-y-4 safe-bottom max-h-[88vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Scissors className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  快速剪藏到 PC 精算队列
                </h2>
              </div>
              <button
                type="button"
                data-back-close=""
                aria-label="关闭剪藏面板"
                onClick={() => setCaptureOpen(false)}
                className="w-8 h-8 rounded-full inline-flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitCapture(e)} className="space-y-3.5">
              {/* Language Selector */}
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  文章语种
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {CAPTURE_LANGS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCaptureLang(opt.id)}
                      data-testid={`mobile-capture-lang-${opt.id}`}
                      aria-pressed={captureLang === opt.id}
                      className={`py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                        captureLang === opt.id
                          ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                          : "bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Domain Selector */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-[var(--text-tertiary)] mr-1">
                  领域
                </span>
                {CAPTURE_DOMAINS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCaptureDomain(opt.id)}
                    aria-pressed={captureDomain === opt.id}
                    className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                      captureDomain === opt.id
                        ? "bg-[var(--text-primary)] text-[var(--text-inverse)]"
                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* URL Input */}
              <div className="space-y-1">
                <label
                  htmlFor="mobile-capture-url-input"
                  className="block text-xs font-medium text-[var(--text-secondary)]"
                >
                  原文链接（可选）
                </label>
                <input
                  id="mobile-capture-url-input"
                  type="url"
                  value={captureUrl}
                  onChange={(e) => setCaptureUrl(e.target.value)}
                  placeholder="https://..."
                  data-testid="mobile-capture-url"
                  className="w-full h-10 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              {/* Title Input */}
              <div className="space-y-1">
                <label
                  htmlFor="mobile-capture-title-input"
                  className="block text-xs font-medium text-[var(--text-secondary)]"
                >
                  标题（可选）
                </label>
                <input
                  id="mobile-capture-title-input"
                  type="text"
                  value={captureTitle}
                  onChange={(e) => setCaptureTitle(e.target.value)}
                  placeholder="留空自动截取首行"
                  data-testid="mobile-capture-title"
                  className="w-full h-10 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              {/* Paste Text */}
              <div className="space-y-1">
                <label
                  htmlFor="mobile-capture-text-input"
                  className="block text-xs font-medium text-[var(--text-secondary)]"
                >
                  粘贴外文正文（可选）
                </label>
                <textarea
                  id="mobile-capture-text-input"
                  rows={4}
                  value={captureText}
                  onChange={(e) => setCaptureText(e.target.value)}
                  placeholder="直接粘贴文章正文，可立即阅读原版，PC 上线后自动精算语境词义与语音..."
                  data-testid="mobile-capture-text"
                  className="w-full p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] resize-none"
                />
              </div>

              {captureFeedback && (
                <div
                  role="status"
                  data-testid="mobile-capture-feedback"
                  className={`rounded-xl px-3.5 py-2.5 text-xs flex items-start justify-between gap-2 ${
                    captureFeedback.isError
                      ? "bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)]"
                      : "bg-[var(--success-soft)] border border-[var(--success-border)] text-[var(--success)]"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    {!captureFeedback.isError && (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{captureFeedback.message}</span>
                  </div>
                  {captureFeedback.articleId && (
                    <button
                      type="button"
                      onClick={() => {
                        const aid = captureFeedback.articleId!;
                        setCaptureOpen(false);
                        void handleOpenArticle(aid);
                      }}
                      className="shrink-0 font-semibold underline cursor-pointer"
                    >
                      去阅读
                    </button>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={captureSubmitting}
                data-testid="mobile-capture-submit"
                className="w-full h-11 rounded-xl bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] disabled:opacity-55 text-white text-sm font-medium transition-colors cursor-pointer"
              >
                {captureSubmitting ? "正在加入队列..." : "加入 PC 精算队列"}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
