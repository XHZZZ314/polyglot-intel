import { ExternalLink, Scale } from "lucide-react";
import type {
  DossierRow,
  StudyArticleRow,
  ThesisCardRow,
} from "@polyglot-intel/contracts";

export interface SteelmanWallProps {
  cards: ThesisCardRow[];
  selectedDossierId?: string | null;
  dossiersById: Record<string, DossierRow>;
  articlesById: Record<string, StudyArticleRow>;
  onJumpToSource: (
    articleId: string,
    paragraphAnchor: string
  ) => void | Promise<void>;
}

export function SteelmanWall({
  cards,
  selectedDossierId,
  dossiersById,
  articlesById,
  onJumpToSource,
}: SteelmanWallProps) {
  const visibleCards = selectedDossierId
    ? cards.filter((c) => c.dossier_id === selectedDossierId)
    : cards;

  if (visibleCards.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-10 text-center text-sm text-[var(--text-tertiary)]">
        当前专题下暂无可对比的观点笔记。
      </div>
    );
  }

  return (
    <div data-testid="steelman-wall" className="flex flex-col gap-4">
      <div className="flex items-center justify-between text-xs text-[var(--text-tertiary)] px-0.5">
        <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
          <Scale className="w-3.5 h-3.5 text-[var(--accent)]" />
          正反观点对比
        </span>
        <span className="tabular-nums">共 {visibleCards.length} 组</span>
      </div>

      {visibleCards.map((card) => {
        const dossier = dossiersById[card.dossier_id];
        const article = card.source_article_id
          ? articlesById[card.source_article_id]
          : undefined;
        const anchor = card.paragraph_anchor?.trim() || "p1";

        return (
          <article
            key={card.id}
            data-testid={`steelman-row-${card.id}`}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                {dossier?.title ?? "未分类专题"}
              </span>
              {card.source_article_id && (
                <button
                  type="button"
                  onClick={() =>
                    void onJumpToSource(card.source_article_id!, anchor)
                  }
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)] hover:underline max-w-full cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    查看原文{article?.title ? ` · ${article.title}` : ""}
                  </span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Primary Perspective */}
              <div className="rounded-xl bg-[var(--bg-subtle)] p-4 flex flex-col gap-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--success)]">
                  <span
                    aria-hidden="true"
                    className="w-2 h-2 rounded-full bg-[var(--success)]"
                  />
                  <span>主要观点</span>
                </div>
                <p className="text-sm font-medium text-[var(--text-primary)] leading-relaxed">
                  {card.core_claim}
                </p>
                {card.causal_dominoes.length > 0 && (
                  <ol className="text-xs text-[var(--text-secondary)] list-decimal list-inside space-y-1 leading-relaxed">
                    {card.causal_dominoes.map((point, idx) => (
                      <li key={`${card.id}-pro-${idx}`}>{point}</li>
                    ))}
                  </ol>
                )}
              </div>

              {/* Counter Perspective */}
              <div className="rounded-xl bg-[var(--danger-soft)] p-4 flex flex-col gap-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--danger)]">
                  <span
                    aria-hidden="true"
                    className="w-2 h-2 rounded-full bg-[var(--danger)]"
                  />
                  <span>反方观点</span>
                </div>
                <p className="text-sm text-[var(--text-primary)] leading-relaxed">
                  {card.counter_steelman?.trim() ||
                    "暂未补充反方观点，可在精读页面的延伸思考中继续补充。"}
                </p>
                {card.key_foreign_expressions.length > 0 && (
                  <div className="mt-auto pt-2 flex flex-wrap gap-1.5">
                    {card.key_foreign_expressions.map((expr, idx) => (
                      <span
                        key={`${card.id}-wall-${idx}-${expr}`}
                        className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)]"
                      >
                        {expr}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
