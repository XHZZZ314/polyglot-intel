import { useMemo } from "react";
import { Calendar, CheckCircle2, ExternalLink } from "lucide-react";
import type {
  FsrsRating,
  StudyArticleRow,
  ThesisCardRow,
} from "@polyglot-intel/contracts";

export interface DossierTimelineProps {
  cards: ThesisCardRow[];
  articlesById: Record<string, StudyArticleRow>;
  onReviewCard: (
    thesisCardId: string,
    rating: FsrsRating
  ) => void | Promise<void>;
  onJumpToSource: (
    articleId: string,
    paragraphAnchor: string
  ) => void | Promise<void>;
}

const MEMORY_RATINGS: Array<{ rating: FsrsRating; label: string; cls: string }> =
  [
    {
      rating: 1,
      label: "忘记",
      cls: "bg-[var(--danger-soft)] text-[var(--danger)] hover:opacity-85",
    },
    {
      rating: 2,
      label: "模糊",
      cls: "bg-[var(--highlight-bg)] text-[var(--highlight-ink)] hover:opacity-85",
    },
    {
      rating: 3,
      label: "记得",
      cls: "bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85",
    },
    {
      rating: 4,
      label: "很熟",
      cls: "bg-[var(--success-soft)] text-[var(--success)] hover:opacity-85",
    },
  ];

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "待安排";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

export function DossierTimeline({
  cards,
  articlesById,
  onReviewCard,
  onJumpToSource,
}: DossierTimelineProps) {
  const chronologicalCards = useMemo(() => {
    return [...cards].sort((a, b) => {
      const ta = a.created_at ? Date.parse(a.created_at) : 0;
      const tb = b.created_at ? Date.parse(b.created_at) : 0;
      return ta - tb;
    });
  }, [cards]);

  if (chronologicalCards.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-10 text-center text-sm text-[var(--text-tertiary)]">
        这个专题还没有笔记，阅读文章时可以随时保存重点内容。
      </div>
    );
  }

  return (
    <div
      data-testid="dossier-timeline"
      className="relative pl-6 flex flex-col gap-5 before:content-[''] before:absolute before:left-[7px] before:top-3 before:bottom-3 before:w-px before:bg-[var(--border-subtle)]"
    >
      {chronologicalCards.map((card) => {
        const sourceArticle = card.source_article_id
          ? articlesById[card.source_article_id]
          : undefined;
        const anchor = card.paragraph_anchor?.trim() || "p1";
        const reviewDays = Number.isFinite(card.fsrs_stability)
          ? Math.max(0, Math.round(card.fsrs_stability))
          : 0;

        return (
          <article
            key={card.id}
            data-testid={`thesis-card-${card.id}`}
            className="relative rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-3.5"
          >
            {/* Subtle timeline rail marker */}
            <span
              aria-hidden="true"
              className="absolute -left-[22px] top-6 w-2.5 h-2.5 rounded-full bg-[var(--accent)] ring-4 ring-[var(--bg-canvas)]"
            />

            {/* Header: Claim & Quiet Status */}
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
                <span className="font-medium text-[var(--text-tertiary)]">
                  主要观点
                </span>
                <div className="flex items-center gap-2">
                  {card.exported_md_at && (
                    <span
                      data-testid={`exported-badge-${card.id}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--success-soft)] text-[var(--success)] font-medium"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      已导出
                    </span>
                  )}
                  <span className="tabular-nums">
                    复习间隔 {reviewDays} 天
                  </span>
                </div>
              </div>

              <h3 className="text-base font-semibold text-[var(--text-primary)] leading-snug">
                {card.core_claim}
              </h3>
            </div>

            {/* Concise Numbered Points */}
            {card.causal_dominoes.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="text-xs font-medium text-[var(--text-tertiary)]">
                  逻辑要点
                </div>
                <ol className="space-y-1.5 text-sm text-[var(--text-secondary)] leading-relaxed list-decimal list-inside">
                  {card.causal_dominoes.map((point, idx) => (
                    <li key={`${card.id}-dom-${idx}`}>{point}</li>
                  ))}
                </ol>
              </div>
            )}

            {/* Calm Counter-Perspective Callout */}
            {card.counter_steelman && (
              <div className="rounded-xl bg-[var(--bg-subtle)] border-l-2 border-[var(--highlight-ink)] px-3.5 py-2.5 text-sm text-[var(--text-secondary)] leading-relaxed">
                <span className="font-semibold text-[var(--text-primary)]">
                  反方观点：
                </span>
                {card.counter_steelman}
              </div>
            )}

            {/* Clean Foreign Expression Chips (no raw [[...]] brackets) */}
            {card.key_foreign_expressions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {card.key_foreign_expressions.map((expr, idx) => (
                  <span
                    key={`${card.id}-${idx}-${expr}`}
                    className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--accent-soft)] text-[var(--accent)]"
                  >
                    {expr}
                  </span>
                ))}
              </div>
            )}

            {/* Source Link & Next Review */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
              {card.source_article_id ? (
                <button
                  type="button"
                  onClick={() =>
                    void onJumpToSource(card.source_article_id!, anchor)
                  }
                  className="inline-flex items-center gap-1.5 text-[var(--accent)] hover:underline font-medium max-w-full cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    查看原文
                    {sourceArticle?.title ? ` · ${sourceArticle.title}` : ""}
                  </span>
                </button>
              ) : (
                <span>未关联原文</span>
              )}

              <span className="inline-flex items-center gap-1 tabular-nums">
                <Calendar className="w-3.5 h-3.5" />
                <span>下次复习 {formatShortDate(card.next_review_at)}</span>
              </span>
            </div>

            {/* Compact Memory Rating Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
              <span className="text-xs text-[var(--text-tertiary)]">
                记忆程度：
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {MEMORY_RATINGS.map((btn) => (
                  <button
                    key={btn.rating}
                    type="button"
                    onClick={() => void onReviewCard(card.id, btn.rating)}
                    className={`min-h-[32px] px-3 py-1 rounded-full text-xs font-medium transition-opacity cursor-pointer ${btn.cls}`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
