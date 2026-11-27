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
  en: "EN 英语",
  ja: "JA 日语",
  de: "DE 德语",
};

const DOMAIN_TABS: Array<{ value: DomainFilter; label: string }> = [
  { value: "all", label: "全部领域" },
  { value: "finance", label: "金融经济" },
  { value: "politics", label: "社会政治" },
  { value: "ai", label: "AI 发展" },
];

const DEPTH_LABEL: Record<1 | 2 | 3, string> = {
  1: "L1 扫盲",
  2: "L2 传导机制",
  3: "L3 跨学派批判",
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

  return (
    <section
      data-testid="concept-heatmap-panel"
      className="terminal-panel rounded-xl p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-wider text-amber-400">
            CONCEPT TOPOLOGY · 三语概念深度热力矩阵
          </p>
          <h3 className="text-sm font-semibold text-slate-100">
            EN / JA / DE × 领域 × L1–L3 概念深度 (27 拓扑单元)
          </h3>
        </div>
        <span
          data-testid="heatmap-summary-badge"
          className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300"
        >
          累计 {matrix.grandTotal} · 活跃 {matrix.activeCells27}/27
        </span>
      </div>

      <div
        className="flex flex-wrap gap-1.5"
        role="tablist"
        aria-label="概念热力图领域筛选"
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
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                active
                  ? "bg-amber-500/20 border-amber-400/60 text-amber-200"
                  : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1.5 text-xs">
          <thead>
            <tr>
              <th className="text-left text-[11px] font-mono text-slate-400 px-2 py-1">
                语言 / 深度
              </th>
              {DEPTHS.map((depth) => (
                <th
                  key={depth}
                  className="text-center text-[11px] font-mono text-slate-300 px-2 py-1"
                >
                  {DEPTH_LABEL[depth]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LANGS.map((lang) => (
              <tr key={lang}>
                <td className="font-mono text-slate-200 px-2 py-2 whitespace-nowrap bg-slate-900/60 rounded-lg border border-slate-800/80">
                  {LANG_LABEL[lang]}
                </td>
                {DEPTHS.map((depth) => {
                  const key = `${lang}-L${depth}`;
                  const cell = matrix.byLangDepth.get(key) ?? {
                    total: 0,
                    byDomain: { finance: 0, politics: 0, ai: 0 },
                  };
                  const ratio = cell.total / Math.max(1, matrix.maxCount);
                  const alpha =
                    cell.total === 0
                      ? 0.06
                      : Number((0.14 + ratio * 0.54).toFixed(2));
                  return (
                    <td key={key} className="p-0">
                      <div
                        data-testid={`heatmap-cell-${lang}-L${depth}`}
                        style={{
                          backgroundColor: `rgba(56, 189, 248, ${alpha})`,
                        }}
                        title={`${LANG_LABEL[lang]} ${DEPTH_LABEL[depth]} — 金融:${cell.byDomain.finance} 政治:${cell.byDomain.politics} AI:${cell.byDomain.ai}`}
                        className={`rounded-lg border px-2.5 py-2 text-center transition-colors ${
                          cell.total > 0
                            ? "border-sky-400/40 text-slate-100"
                            : "border-slate-800/80 text-slate-500"
                        }`}
                      >
                        <div className="text-sm font-mono font-semibold">
                          {cell.total}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {domainFilter === "all"
                            ? `F:${cell.byDomain.finance} P:${cell.byDomain.politics} A:${cell.byDomain.ai}`
                            : domainFilter.toUpperCase()}
                        </div>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
