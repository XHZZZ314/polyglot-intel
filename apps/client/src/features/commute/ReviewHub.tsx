import { useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  Mic,
  RefreshCw,
} from "lucide-react";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import { useAppStore } from "@/store/useAppStore";
import { formatTimeSec } from "./commuteLabels";
import { FluencyLoopPlayer } from "./FluencyLoopPlayer";
import { FsrsFastDeck, isLexicalCardDue } from "./FsrsFastDeck";

type ReviewSegment = "lexical" | "fluency" | "flags";

export interface ReviewHubProps {
  onOpenArticle?: (articleId: string) => void;
}

export function ReviewHub({ onOpenArticle }: ReviewHubProps = {}) {
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const articles = useAppStore((s) => s.articles);
  const commuteFlags = useAppStore((s) => s.commuteFlags);
  const localVoiceMemos = useAppStore((s) => s.localVoiceMemos);
  const playVoiceMemo = useAppStore((s) => s.playVoiceMemo);
  const resolveFlag = useAppStore((s) => s.resolveFlag);
  const retryFlag = useAppStore((s) => s.retryFlag);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

  const [segment, setSegment] = useState<ReviewSegment>("lexical");
  const [playingMemoFlagId, setPlayingMemoFlagId] = useState<string | null>(
    null
  );

  const dueLexCount = useMemo(() => {
    const nowMs = Date.now();
    return lexicalLedger.filter((r) => isLexicalCardDue(r, nowMs)).length;
  }, [lexicalLedger]);

  const loopCount = useMemo(
    () =>
      articles.filter(
        (a) =>
          a.read_status === "fluency_loop" && a.funnel_stage !== "COLD_ARCHIVE"
      ).length,
    [articles]
  );

  const unresolvedFlags = useMemo(
    () => commuteFlags.filter((f) => f.inbox_status !== "resolved"),
    [commuteFlags]
  );

  const articlesById = useMemo(
    () => new Map(articles.map((a) => [a.id, a])),
    [articles]
  );

  const segments: Array<{
    id: ReviewSegment;
    label: string;
    count: number;
  }> = [
    { id: "lexical", label: "语境词卡", count: dueLexCount },
    { id: "fluency", label: "精听循环", count: loopCount },
    { id: "flags", label: "待回顾标记", count: unresolvedFlags.length },
  ];

  const handleOpenFlagArticle = async (
    articleId: string,
    paragraphId: string
  ) => {
    writePendingWorkbenchAnchor({
      articleId,
      paragraphId,
      openStudySheet: true,
    });
    await selectArticle(articleId);
    if (onOpenArticle) {
      onOpenArticle(articleId);
    } else {
      setCommuteSubView("reader");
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
      className="max-w-[580px] mx-auto px-4 sm:px-5 py-5 pb-24 space-y-5"
      data-testid="review-hub"
    >
      {/* Clean 3-Segment Switcher: 语境词卡 (FSRS) · 精听循环 · 待回顾标记 (Flags) */}
      <div
        className="grid grid-cols-3 gap-1 p-1 rounded-full bg-[var(--bg-subtle)]"
        role="tablist"
        aria-label="复习精听切换"
      >
        {segments.map((item) => {
          const active = segment === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`review-tab-${item.id}`}
              onClick={() => setSegment(item.id)}
              className={`py-2 px-2 rounded-full text-[13px] font-medium transition-colors flex items-center justify-center gap-1 cursor-pointer ${
                active
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="truncate">{item.label}</span>
              <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                {item.count}
              </span>
            </button>
          );
        })}
      </div>

      {segment === "lexical" && (
        <FsrsFastDeck controlledTab="lexical" onOpenArticle={onOpenArticle} />
      )}

      {segment === "fluency" && (
        <FluencyLoopPlayer onOpenArticle={onOpenArticle} />
      )}

      {segment === "flags" && (
        <section
          aria-label="待回顾标记"
          data-testid="review-flags-list"
          className="space-y-3"
        >
          {unresolvedFlags.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center space-y-2 shadow-[var(--shadow-xs)]">
              <CheckCircle2 className="w-7 h-7 text-[var(--success)] mx-auto" />
              <p className="text-sm font-medium text-[var(--text-primary)]">
                暂无待回顾标记
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                精听或盲听时点击「标记」或录制语音备忘，会集中汇总在这里回看。
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] overflow-hidden">
              {unresolvedFlags.map((flag) => {
                const art = articlesById.get(flag.article_id);
                const hasLocalMemo = Boolean(localVoiceMemos[flag.id]);
                return (
                  <article
                    key={flag.id}
                    data-testid={`review-flag-${flag.id}`}
                    className="p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
                          <span className="truncate font-medium text-[var(--text-secondary)]">
                            {art ? art.title : "已收藏文章"}
                          </span>
                          {typeof flag.audio_sec === "number" && (
                            <span className="tabular-nums">
                              · {formatTimeSec(flag.audio_sec)}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-[var(--text-primary)] leading-relaxed">
                          {flag.selected_text ??
                            flag.voice_memo_transcript ??
                            "已标记该处段落，点击回到原文继续精读"}
                        </p>
                        {flag.selected_text && flag.voice_memo_transcript && (
                          <p className="text-xs text-[var(--text-secondary)] leading-relaxed bg-[var(--bg-subtle)] rounded-lg px-2.5 py-1.5">
                            语音笔记：{flag.voice_memo_transcript}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void handleOpenFlagArticle(
                              flag.article_id,
                              flag.paragraph_id
                            )
                          }
                          data-testid={`open-flag-article-${flag.id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>查看原文</span>
                        </button>

                        {hasLocalMemo && (
                          <button
                            type="button"
                            data-testid={`play-flag-memo-${flag.id}`}
                            onClick={() => void handlePlayFlagMemo(flag.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--bg-muted)] transition-colors cursor-pointer"
                          >
                            <Mic className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>
                              {playingMemoFlagId === flag.id
                                ? "正在播放..."
                                : "播放语音"}
                            </span>
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {flag.inbox_status === "failed" && (
                          <button
                            type="button"
                            data-testid={`retry-flag-${flag.id}`}
                            onClick={() => void retryFlag(flag.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)] hover:opacity-90 transition-opacity cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            重试解析
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`resolve-flag-${flag.id}`}
                          onClick={() => void resolveFlag(flag.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          标为完成
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
