import { useMemo, useState } from "react";
import type {
  ConceptHeatmapCell,
  CoreLang,
  Domain,
} from "@polyglot-intel/contracts";

export interface ConceptHeatmapProps {
  cells: ConceptHeatmapCell[];
}

type DomainFilter = "all" | Domain;

const LANGS: CoreLang[] = ["en", "ja", "de"];
const DOMAINS: Domain[] = ["finance", "politics", "ai"];
const DEPTHS: Array<1 | 2 | 3> = [1, 2, 3];

const LANG_LABEL: Record<CoreLang, string> = {
  en: "英语",
  ja: "日语",
  de: "德语",
};

const DOMAIN_TABS: Array<{ value: DomainFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "finance", label: "金融" },
  { value: "politics", label: "政治" },
  { value: "ai", label: "AI" },
];

const DEPTH_LABEL: Record<1 | 2 | 3, string> = {
  1: "入门",
  2: "进阶",
  3: "精通",
};

export interface NormalizedHeatmapCell {
  lang: CoreLang;
  domain: Domain;
  depth_level: 1 | 2 | 3;
  count: number;
}

export function normalizeConceptHeatmap27(
  cells: ConceptHeatmapCell[]
): NormalizedHeatmapCell[] {
  const countMap = new Map<string, number>();
  for (const cell of cells) {
    if (!cell) continue;
    const key = `${cell.lang}|${cell.domain}|${cell.depth_level}`;
    const safeCount = Number.isFinite(cell.count) ? Math.max(0, cell.count) : 0;
    countMap.set(key, (countMap.get(key) ?? 0) + safeCount);
  }

  const normalized: NormalizedHeatmapCell[] = [];
  for (const lang of LANGS) {
    for (const domain of DOMAINS) {
      for (const depth of DEPTHS) {
        const key = `${lang}|${domain}|${depth}`;
        normalized.push({
          lang,
          domain,
          depth_level: depth,
          count: countMap.get(key) ?? 0,
        });
      }
    }
  }
  return normalized;
}

export function ConceptHeatmap({ cells }: ConceptHeatmapProps) {
  const [domainFilter, setDomainFilter] = useState<DomainFilter>("all");
  const [selectedCellKey, setSelectedCellKey] = useState<string | null>(null);

  const normalized27 = useMemo(() => normalizeConceptHeatmap27(cells), [cells]);

  const matrix = useMemo(() => {
    const byLangDepth = new Map<
      string,
      { total: number; byDomain: Record<Domain, number> }
    >();

    for (const lang of LANGS) {
      for (const depth of DEPTHS) {
        byLangDepth.set(`${lang}-L${depth}`, {
          total: 0,
          byDomain: { finance: 0, politics: 0, ai: 0 },
        });
      }
    }

    for (const item of normalized27) {
      const bucket = byLangDepth.get(`${item.lang}-L${item.depth_level}`);
      if (!bucket) continue;
      bucket.byDomain[item.domain] += item.count;
      if (domainFilter === "all" || domainFilter === item.domain) {
        bucket.total += item.count;
      }
    }

    const totals = Array.from(byLangDepth.values()).map((v) => v.total);
    const maxCount = Math.max(1, ...totals);
    const grandTotal = totals.reduce((acc, n) => acc + n, 0);
    const activeCells27 = normalized27.filter((c) => c.count > 0).length;

    return { byLangDepth, maxCount, grandTotal, activeCells27 };
  }, [normalized27, domainFilter]);

  const selectedDetail = useMemo(() => {
    if (!selectedCellKey) return null;
    const [lang, depthToken] = selectedCellKey.split("-L") as [
      CoreLang,
      string,
    ];
    const depth = Number(depthToken) as 1 | 2 | 3;
    const cell = matrix.byLangDepth.get(selectedCellKey);
    if (!cell || !LANG_LABEL[lang] || !DEPTH_LABEL[depth]) return null;
    return { lang, depth, cell };
  }, [selectedCellKey, matrix]);

  return (
    <section
      data-testid="concept-heatmap-panel"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">
            知识分布
          </h3>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
            按语种与理解深度统计，点击格子查看分类明细
          </p>
        </div>
        <span
          data-testid="heatmap-summary-badge"
          className="text-xs text-[var(--text-tertiary)] tabular-nums"
        >
          共 {matrix.grandTotal} 项 · 已覆盖 {matrix.activeCells27}/27
        </span>
      </div>

      <div
        className="flex flex-wrap gap-1.5"
        role="tablist"
        aria-label="知识分布领域筛选"
      >
        {DOMAIN_TABS.map((tab) => {
          const active = domainFilter === tab.value;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`heatmap-domain-${tab.value}`}
              onClick={() => setDomainFilter(tab.value)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-2 text-xs">
          <thead>
            <tr>
              <th className="text-left text-xs font-medium text-[var(--text-tertiary)] px-2 py-1">
                语种
              </th>
              {DEPTHS.map((depth) => (
                <th
                  key={depth}
                  className="text-center text-xs font-medium text-[var(--text-secondary)] px-2 py-1"
                >
                  {DEPTH_LABEL[depth]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LANGS.map((lang) => (
              <tr key={lang}>
                <td className="font-medium text-[var(--text-primary)] px-2 py-2.5 whitespace-nowrap">
                  {LANG_LABEL[lang]}
                </td>
                {DEPTHS.map((depth) => {
                  const key = `${lang}-L${depth}`;
                  const cell = matrix.byLangDepth.get(key) ?? {
                    total: 0,
                    byDomain: { finance: 0, politics: 0, ai: 0 },
                  };
                  const ratio = cell.total / Math.max(1, matrix.maxCount);
                  const tintPct = Math.round(12 + ratio * 28);
                  const isSelected = selectedCellKey === key;
                  const tooltip = `${LANG_LABEL[lang]} · ${DEPTH_LABEL[depth]}（金融 ${cell.byDomain.finance} · 政治 ${cell.byDomain.politics} · AI ${cell.byDomain.ai}）`;

                  return (
                    <td key={key} className="p-0">
                      <button
                        type="button"
                        data-testid={`heatmap-cell-${lang}-L${depth}`}
                        title={tooltip}
                        aria-label={tooltip}
                        aria-pressed={isSelected}
                        onClick={() =>
                          setSelectedCellKey((prev) =>
                            prev === key ? null : key
                          )
                        }
                        style={{
                          backgroundColor:
                            cell.total === 0
                              ? "var(--bg-subtle)"
                              : `color-mix(in srgb, var(--accent) ${tintPct}%, var(--bg-surface))`,
                        }}
                        className={`w-full rounded-xl py-3 px-2 text-center transition-all cursor-pointer border ${
                          isSelected
                            ? "border-[var(--accent)]"
                            : "border-[var(--border-subtle)]"
                        } ${
                          cell.total > 0
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-tertiary)]"
                        }`}
                      >
                        <span className="text-base font-semibold tabular-nums">
                          {cell.total}
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {matrix.grandTotal === 0 && !selectedDetail && (
        <p
          data-testid="heatmap-empty-hint"
          className="text-xs text-[var(--text-tertiary)] text-center py-1"
        >
          当前领域尚无真实积累记录，完成文章阅读或保存笔记后将自动更新。
        </p>
      )}

      {selectedDetail && (
        <div
          data-testid="heatmap-selected-detail"
          className="rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2 text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2 tabular-nums"
        >
          <span className="font-medium text-[var(--text-primary)]">
            {LANG_LABEL[selectedDetail.lang]} ·{" "}
            {DEPTH_LABEL[selectedDetail.depth]}
          </span>
          <span>
            金融 {selectedDetail.cell.byDomain.finance} · 政治{" "}
            {selectedDetail.cell.byDomain.politics} · AI{" "}
            {selectedDetail.cell.byDomain.ai}
          </span>
        </div>
      )}
    </section>
  );
}
