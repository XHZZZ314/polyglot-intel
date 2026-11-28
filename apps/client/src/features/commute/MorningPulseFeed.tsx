import { useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  Check,
  Mic,
  Pin,
  Play,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import type { PulseSummaryZh, StudyArticleRow } from "@polyglot-intel/contracts";
import { TodayPlanBar } from "@/features/home/TodayPlanBar";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import { useAppStore } from "@/store/useAppStore";
import {
  formatDomainZh,
  formatEstimateMinutesZh,
  formatLangZh,
  formatReadStatusZh,
} from "./commuteLabels";

type FeedFilter = "all" | "en" | "ja" | "de" | "flags";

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

const LANG_FILTERS: Array<{ id: Exclude<FeedFilter, "flags">; label: string }> =
  [
    { id: "all", label: "全部" },
    { id: "en", label: "英语" },
    { id: "ja", label: "日语" },
    { id: "de", label: "德语" },
  ];

export function MorningPulseFeed({
  onOpenImport,
  onOpenBlindCommute,
}: MorningPulseFeedProps = {}) {
  const articles = useAppStore((s) => s.articles);
  const bundlesById = useAppStore((s) => s.bundlesById);
  const commuteFlags = useAppStore((s) => s.commuteFlags);
  const localVoiceMemos = useAppStore((s) => s.localVoiceMemos);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const playVoiceMemo = useAppStore((s) => s.playVoiceMemo);
  const resolveFlag = useAppStore((s) => s.resolveFlag);
  const retryFlag = useAppStore((s) => s.retryFlag);
  const pullLiveNews = useAppStore((s) => s.pullLiveNews);

  const [filter, setFilter] = useState<FeedFilter>("all");
  const [isPullingNews, setIsPullingNews] = useState(false);
  const [pullToast, setPullToast] = useState<string | null>(null);
  const [playingMemoFlagId, setPlayingMemoFlagId] = useState<string | null>(null);

  const activeArticles = useMemo(
    () => articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE"),
    [articles]
  );

  const unresolvedFlags = useMemo(
    () => commuteFlags.filter((f) => f.inbox_status !== "resolved"),
    [commuteFlags]
  );

  // Return cleanly to the article feed once the last unresolved flag is completed
  useEffect(() => {
    if (filter === "flags" && unresolvedFlags.length === 0) {
      setFilter("all");
    }
  }, [filter, unresolvedFlags.length]);

  const articlesById = useMemo(
    () => new Map(articles.map((a) => [a.id, a])),
    [articles]
  );

  const matchesLangFilter = (art: StudyArticleRow): boolean => {
    if (filter === "all" || filter === "flags") return true;
    return art.lang === filter;
  };

  const digests = useMemo(
    () =>
      activeArticles.filter(
        (a) => a.funnel_stage === "MORNING_DIGEST" && matchesLangFilter(a)
      ),
    [activeArticles, filter]
  );

  const feedRows = useMemo(
    () =>
      activeArticles.filter(
        (a) =>
          (a.funnel_stage === "L1_PULSE" || a.funnel_stage === "L2_BUNDLE") &&
          matchesLangFilter(a)
      ),
    [activeArticles, filter]
  );

  const handleOpenArticle = async (articleId: string) => {
    await selectArticle(articleId);
    setCommuteSubView("reader");
  };

  const handleOpenFlagArticle = async (articleId: string, paragraphId: string) => {
    writePendingWorkbenchAnchor({
      articleId,
      paragraphId,
      openStudySheet: true,
    });
    await handleOpenArticle(articleId);
  };

  const handlePullLiveNews = async () => {
    if (isPullingNews) return;
    setIsPullingNews(true);
    setPullToast(null);
    try {
      const langParam =
        filter === "en" || filter === "ja" || filter === "de" ? filter : "all";
      const res = await pullLiveNews(langParam);
      setPullToast(res.message);
    } catch {
      setPullToast("拉取外刊失败，请检查网络后重试");
    } finally {
      setIsPullingNews(false);
    }
  };

  const handlePlayFlagMemo = async (flagId: string) => {
    setPlayingMemoFlagId(flagId);
    try {
      await playVoiceMemo(flagId);
    } finally {
      setPlayingMemoFlagId((curr) => (curr === flagId ? null : curr));
    }
  };

  return (
    <div
      className="max-w-[740px] mx-auto px-5 py-5 pb-24 space-y-6"
      data-testid="morning-pulse-feed"
    >
      {/* Language Filter Pills, Live News Pull & Saved Highlights Pill */}
      <div className="space-y-2.5">
        <div
          className="flex flex-wrap items-center gap-2"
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
                className={`px-3.5 py-1.5 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--text-primary)] text-[var(--text-inverse)]"
                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </button>
            );
          })}

          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              disabled={isPullingNews}
              onClick={() => void handlePullLiveNews()}
              data-testid="pull-live-news-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] disabled:opacity-55 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isPullingNews ? "animate-spin" : ""}`}
              />
              <span>{isPullingNews ? "拉取中" : "拉取外刊"}</span>
            </button>

            {unresolvedFlags.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={filter === "flags"}
                data-testid="feed-filter-flags"
                onClick={() =>
                  setFilter((prev) => (prev === "flags" ? "all" : "flags"))
                }
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
                  filter === "flags"
                    ? "bg-[var(--highlight-ink)] text-white"
                    : "bg-[var(--highlight-bg)] text-[var(--highlight-ink)] hover:opacity-90"
                }`}
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>待回顾</span>
                <span className="tabular-nums">{unresolvedFlags.length}</span>
              </button>
            )}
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

      {/* Saved Highlights / Commute Flags View */}
      {filter === "flags" ? (
        <section
          aria-label="待回顾标记"
          className="divide-y divide-[var(--border-subtle)]"
          data-testid="feed-flags-list"
        >
          {unresolvedFlags.length === 0 ? (
            <div className="py-12 text-center text-sm text-[var(--text-tertiary)]">
              暂无待回顾标记
            </div>
          ) : (
            unresolvedFlags.map((flag) => {
              const art = articlesById.get(flag.article_id);
              const hasLocalMemo = Boolean(localVoiceMemos[flag.id]);
              return (
                <div
                  key={flag.id}
                  className="py-4 flex items-start justify-between gap-4"
                >
                  <div
                    className="min-w-0 flex-1 cursor-pointer space-y-1.5"
                    onClick={() =>
                      void handleOpenFlagArticle(
                        flag.article_id,
                        flag.paragraph_id
                      )
                    }
                  >
                    <div className="text-xs text-[var(--text-tertiary)]">
                      {art ? art.title : "已收藏文章"}
                    </div>
                    <p className="text-sm text-[var(--text-primary)] leading-relaxed line-clamp-2">
                      {flag.selected_text ??
                        flag.voice_memo_transcript ??
                        "已标记该处段落，点击回到原文继续阅读"}
                    </p>
                    {hasLocalMemo && (
                      <button
                        type="button"
                        data-testid={`play-flag-memo-${flag.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePlayFlagMemo(flag.id);
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        <Mic className="w-3 h-3" />
                        <span>
                          {playingMemoFlagId === flag.id
                            ? "正在播放..."
                            : "播放语音"}
                        </span>
                      </button>
                    )}
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5">
                    {flag.inbox_status === "failed" && (
                      <button
                        type="button"
                        data-testid={`retry-flag-${flag.id}`}
                        onClick={() => void retryFlag(flag.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)] hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        重试解析
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void resolveFlag(flag.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      标为完成
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </section>
      ) : (
        <>
          {/* M5: TodayHub Plan Bar (default 20分精读 + Blind Commute launcher) */}
          <TodayPlanBar
            onOpenArticle={(id) => void handleOpenArticle(id)}
            onOpenBlindCommute={onOpenBlindCommute}
            onStartGuidedSample={() => {
              const first = feedRows[0] ?? digests[0];
              if (first) void handleOpenArticle(first.id);
            }}
          />

          {/* Compact Morning Digest Card */}
          {digests.map((digest) => {
            const pulse = parsePulseSummary(digest.pulse_summary_zh);
            return (
              <section
                key={digest.id}
                data-testid={`morning-digest-card-${digest.id}`}
                onClick={() => void handleOpenArticle(digest.id)}
                className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 sm:p-5 shadow-[var(--shadow-xs)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                    <span className="font-medium text-[var(--accent)]">
                      今日精选
                    </span>
                    <span className="text-[var(--text-tertiary)] tabular-nums">
                      · {formatEstimateMinutesZh(digest.audio_duration_sec)}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void playArticleParagraph(digest.id, "p1", 0);
                    }}
                    data-testid={`play-digest-${digest.id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 text-xs font-medium transition-opacity cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    播放
                  </button>
                </div>

                <h2 className="text-[17px] font-semibold text-[var(--text-primary)] leading-[1.4] mt-2.5">
                  {digest.title}
                </h2>

                {pulse?.thesis && (
                  <p className="text-[14px] text-[var(--text-secondary)] leading-relaxed line-clamp-2 mt-1.5">
                    {pulse.thesis}
                  </p>
                )}
              </section>
            );
          })}

          {/* Editorial Hairline-Divided Article Feed */}
          <section aria-label="推荐文章">
            {feedRows.length === 0 && digests.length === 0 ? (
              <div className="py-14 text-center space-y-3">
                <p className="text-sm text-[var(--text-tertiary)]">
                  暂无待读文章，去导入一篇吧。
                </p>
                {onOpenImport && (
                  <button
                    type="button"
                    onClick={onOpenImport}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--accent)] text-white text-xs font-medium hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    导入文章
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {feedRows.map((art) => {
                  const pulse = parsePulseSummary(art.pulse_summary_zh);
                  const showStatus = art.read_status !== "unread";
                  const cachedBundle = bundlesById[art.id];
                  const hasTextReady = Boolean(cachedBundle || art.r2_bundle_key);
                  const hasAudioReady = Boolean(
                    cachedBundle?.audioTrack?.r2Key || art.r2_audio_key
                  );
                  const coveragePct =
                    cachedBundle?.coverageSummary?.estimatedCoveragePct;
                  return (
                    <article
                      key={art.id}
                      data-testid={`feed-card-${art.id}`}
                      onClick={() => void handleOpenArticle(art.id)}
                      className="py-5 px-3 -mx-3 rounded-xl hover:bg-[var(--bg-subtle)]/65 transition-colors cursor-pointer flex items-start justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        {/* 1. Quiet 1-line meta + [文]/[音] offline badges */}
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-tertiary)] tabular-nums">
                          <span>{formatLangZh(art.lang)}</span>
                          <span>·</span>
                          <span>{formatDomainZh(art.domain)}</span>
                          <span>·</span>
                          <span>
                            {formatEstimateMinutesZh(art.audio_duration_sec)}
                          </span>
                          {hasTextReady && (
                            <span
                              title="正文已离线就绪"
                              className="px-1.5 py-0.2 rounded bg-[var(--bg-subtle)] text-[10px] font-medium text-[var(--text-secondary)]"
                            >
                              文
                            </span>
                          )}
                          {hasAudioReady && (
                            <span
                              title="音频已就绪"
                              className="px-1.5 py-0.2 rounded bg-[var(--accent-soft)] text-[10px] font-medium text-[var(--accent)]"
                            >
                              音
                            </span>
                          )}
                          {typeof coveragePct === "number" && (
                            <span className="text-[11px] text-[var(--success)]">
                              · 覆盖 {coveragePct.toFixed(0)}%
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

                        {/* 2. Clear headline */}
                        <h3 className="text-[17px] font-semibold text-[var(--text-primary)] leading-[1.4] tracking-[-0.01em] mt-1.5">
                          {art.title}
                        </h3>

                        {/* 3. Concise 2-line Chinese summary */}
                        {pulse?.thesis && (
                          <p className="text-[14px] text-[var(--text-secondary)] leading-relaxed line-clamp-2 mt-1.5">
                            {pulse.thesis}
                          </p>
                        )}
                      </div>

                      {/* 4. Quiet ghost play icon */}
                      <button
                        type="button"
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
        </>
      )}
    </div>
  );
}
