import { useMemo } from "react";
import { Calendar, CheckCircle2, ExternalLink, GitCommit, Sparkles } from "lucide-react";
import type {
  FsrsRating,
  StudyArticleRow,
  ThesisCardRow,
} from "@polyglot-intel/contracts";

export interface DossierTimelineProps {
  cards: ThesisCardRow[];
  articlesById: Record<string, StudyArticleRow>;
  onReviewCard: (thesisCardId: string, rating: FsrsRating) => void | Promise<void>;
  onJumpToSource: (articleId: string, paragraphAnchor: string) => void | Promise<void>;
}

const FSRS_BUTTONS: Array<{ rating: FsrsRating; label: string; cls: string }> = [
  {
    rating: 1,
    label: "1: 重来",
    cls: "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20",
  },
  {
    rating: 2,
    label: "2: 困难",
    cls: "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20",
  },
  {
    rating: 3,
    label: "3: 良好",
    cls: "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20",
  },
  {
    rating: 4,
    label: "4: 掌握",
    cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20",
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
      <div className="rounded-lg border border-dashed border-slate-700/80 bg-slate-900/40 p-6 text-center text-xs text-slate-400">
        该卷宗尚无提纯论点卡。可在桌面三栏工作台点击「💎 一键提纯入库」沉淀第一张论点卡。
      </div>
    );
  }

  return (
    <div
      data-testid="dossier-timeline"
      className="relative pl-5 flex flex-col gap-3 before:content-[''] before:absolute before:left-2 before:top-2 before:bottom-2 before:w-px before:bg-slate-700"
    >
      {chronologicalCards.map((card) => {
        const sourceArticle = card.source_article_id
          ? articlesById[card.source_article_id]
          : undefined;
        const anchor = card.paragraph_anchor?.trim() || "p1";

        return (
          <article
            key={card.id}
            data-testid={`thesis-card-${card.id}`}
            className="relative rounded-lg border border-slate-700/80 bg-slate-900/75 p-3.5 flex flex-col gap-2.5"
          >
            <span className="absolute -left-[19px] top-4 w-2.5 h-2.5 rounded-full bg-amber-400 border-2 border-slate-950" />

            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100 leading-snug flex-1">
                {card.core_claim}
              </h3>
              <div className="flex items-center gap-1.5 shrink-0">
                {card.exported_md_at && (
                  <span
                    data-testid={`exported-badge-${card.id}`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    已导出 MD
                  </span>
                )}
                <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 border border-slate-700">
                  S={card.fsrs_stability.toFixed(1)}d
                </span>
              </div>
            </div>

            {/* Source Backlink Jump */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              {card.source_article_id ? (
                <button
                  type="button"
                  onClick={() =>
                    void onJumpToSource(card.source_article_id!, anchor)
                  }
                  className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-medium"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>
                    回跳原文：{sourceArticle?.title ?? card.source_article_id} #
                    {anchor}
                  </span>
                </button>
              ) : (
                <span>无原文坐标绑定</span>
              )}

              <span className="inline-flex items-center gap-1 font-mono text-slate-400">
                <Calendar className="w-3 h-3" />
                下次复习：{formatShortDate(card.next_review_at)}
              </span>
            </div>

            {/* Causal Dominoes */}
            {card.causal_dominoes.length > 0 && (
              <div className="rounded bg-slate-950/75 border border-slate-800 p-2.5">
                <div className="flex items-center gap-1 text-[11px] font-medium text-amber-300 mb-1.5">
                  <GitCommit className="w-3.5 h-3.5" />
                  <span>因果骨牌链</span>
                </div>
                <ol className="space-y-1 text-xs text-slate-200 list-decimal list-inside">
                  {card.causal_dominoes.map((dom, idx) => (
                    <li key={`${card.id}-dom-${idx}`}>{dom}</li>
                  ))}
                </ol>
              </div>
            )}

            {/* Counter Steelman */}
            {card.counter_steelman && (
              <div className="rounded bg-rose-950/20 border border-rose-500/30 px-2.5 py-1.5 text-xs text-rose-200">
                <span className="font-semibold text-rose-300">
                  最强反方 Steelman：
                </span>
                {card.counter_steelman}
              </div>
            )}

            {/* Key Foreign Expressions */}
            {card.key_foreign_expressions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                {card.key_foreign_expressions.map((expr, idx) => (
                  <span
                    key={`${card.id}-${idx}-${expr}`}
                    className="px-2 py-0.5 rounded text-[11px] font-mono bg-sky-500/15 text-sky-200 border border-sky-500/30"
                  >
                    [[{expr}]]
                  </span>
                ))}
              </div>
            )}

            {/* 4 FSRS Review Rating Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
              <span className="text-[11px] text-slate-400">
                FSRS 论点巩固评分：
              </span>
              <div className="flex flex-wrap gap-1.5">
                {FSRS_BUTTONS.map((btn) => (
                  <button
                    key={btn.rating}
                    type="button"
                    onClick={() => void onReviewCard(card.id, btn.rating)}
                    className={`px-2 py-1 rounded text-[11px] border font-medium transition-colors ${btn.cls}`}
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
