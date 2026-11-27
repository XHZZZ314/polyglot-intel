import { ExternalLink, Scale, ShieldAlert, TrendingUp } from "lucide-react";
import type {
  DossierRow,
  StudyArticleRow,
  ThesisCardRow,
} from "@polyglot-intel/contracts";

export interface SteelmanWallProps {
  cards: ThesisCardRow[];
  dossiersById: Record<string, DossierRow>;
  articlesById: Record<string, StudyArticleRow>;
  onJumpToSource: (articleId: string, paragraphAnchor: string) => void | Promise<void>;
}

export function SteelmanWall({
  cards,
  dossiersById,
  articlesById,
  onJumpToSource,
}: SteelmanWallProps) {
  if (cards.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-700/80 bg-slate-900/40 p-6 text-center text-xs text-slate-400">
        当前筛选范围下暂无可对撞的正反方论点卡。
      </div>
    );
  }

  return (
    <div data-testid="steelman-wall" className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-xs text-slate-400 px-1">
        <span className="inline-flex items-center gap-1.5 text-amber-300 font-medium">
          <Scale className="w-4 h-4" />
          正反方立场碰撞墙 (Steelman Collision)
        </span>
        <span>共 {cards.length} 组论点交锋</span>
      </div>

      {cards.map((card) => {
        const dossier = dossiersById[card.dossier_id];
        const article = card.source_article_id
          ? articlesById[card.source_article_id]
          : undefined;
        const anchor = card.paragraph_anchor?.trim() || "p1";

        return (
          <div
            key={card.id}
            data-testid={`steelman-row-${card.id}`}
            className="rounded-lg border border-slate-700/80 bg-slate-900/75 p-3 flex flex-col gap-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-b border-slate-800 pb-2">
              <span className="font-semibold text-slate-200">
                {dossier?.title ?? "未知卷宗"}
              </span>
              {card.source_article_id && (
                <button
                  type="button"
                  onClick={() =>
                    void onJumpToSource(card.source_article_id!, anchor)
                  }
                  className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>
                    {article?.title ?? card.source_article_id} #{anchor}
                  </span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Pro Side */}
              <div className="rounded-md border border-emerald-500/35 bg-emerald-950/15 p-3 flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                  <TrendingUp className="w-4 h-4" />
                  <span>正方核心因果断言 (Pro)</span>
                </div>
                <p className="text-xs font-medium text-slate-100 leading-relaxed">
                  {card.core_claim}
                </p>
                {card.causal_dominoes.length > 0 && (
                  <ul className="text-[11px] text-slate-300 list-disc list-inside space-y-0.5">
                    {card.causal_dominoes.map((dom, idx) => (
                      <li key={`${card.id}-pro-${idx}`}>{dom}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Con / Steelman Side */}
              <div className="rounded-md border border-rose-500/35 bg-rose-950/15 p-3 flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                  <ShieldAlert className="w-4 h-4" />
                  <span>反方最强 Steelman / 漏洞 (Con)</span>
                </div>
                <p className="text-xs text-slate-100 leading-relaxed">
                  {card.counter_steelman?.trim() ||
                    "暂未补充反方 Steelman，建议在工作台轨道 B 追问补齐边界条件。"}
                </p>
                {card.key_foreign_expressions.length > 0 && (
                  <div className="mt-auto pt-1 flex flex-wrap gap-1">
                    {card.key_foreign_expressions.map((expr, idx) => (
                      <span
                        key={`${card.id}-wall-${idx}-${expr}`}
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-900 text-sky-300 border border-slate-700"
                      >
                        {expr}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
