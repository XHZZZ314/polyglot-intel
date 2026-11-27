import { useMemo } from "react";
import type {
  CoreLang,
  LexicalLedgerRow,
  TransferAuditSummary,
} from "@polyglot-intel/contracts";

export interface TransferAuditPanelProps {
  audit: TransferAuditSummary;
  lexicalLedger: LexicalLedgerRow[];
}

const LANGS: CoreLang[] = ["en", "ja", "de"];
const LANG_NAMES: Record<CoreLang, string> = {
  en: "EN 英语",
  ja: "JA 日语",
  de: "DE 德语",
};

function safeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function computeMedian(values: number[]): number {
  const clean = values
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return 0;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 0
    ? (clean[mid - 1] + clean[mid]) / 2
    : clean[mid];
}

export function TransferAuditPanel({
  audit,
  lexicalLedger,
}: TransferAuditPanelProps) {
  const totalLemmas = Math.max(0, Math.round(safeFinite(audit.total_lemmas, 0)));
  const tier3Mastered = Math.max(
    0,
    Math.min(totalLemmas, Math.round(safeFinite(audit.tier3_mastered, 0)))
  );
  const masteryPct =
    totalLemmas > 0 ? ((tier3Mastered / totalLemmas) * 100).toFixed(1) : "0.0";
  const medianHalfLife = Math.max(
    0,
    safeFinite(audit.median_half_life_days, 0)
  );
  const leveragePct = Math.max(
    0,
    Math.min(100, safeFinite(audit.cross_lingual_leverage_pct, 0))
  );

  const langBreakdown = useMemo(() => {
    const rows = LANGS.map((lang) => {
      const items = lexicalLedger.filter((row) => row.lang === lang);
      const tier3 = items.filter((row) => row.scaffold_tier === 3).length;
      const tier0to2 = items.length - tier3;
      const medianDays = computeMedian(
        items.map((row) => safeFinite(row.fsrs_stability, 0))
      );
      const falseFriends = items.filter(
        (row) =>
          typeof row.false_friend_note === "string" &&
          row.false_friend_note.trim().length > 0
      ).length;
      return {
        key: lang,
        label: LANG_NAMES[lang],
        total: items.length,
        tier0to2,
        tier3,
        medianDays,
        falseFriends,
      };
    });

    const allMedian = computeMedian(
      lexicalLedger.map((row) => safeFinite(row.fsrs_stability, 0))
    );
    const totalRow = {
      key: "total",
      label: "合计",
      total: lexicalLedger.length,
      tier0to2: rows.reduce((acc, r) => acc + r.tier0to2, 0),
      tier3: rows.reduce((acc, r) => acc + r.tier3, 0),
      medianDays: allMedian,
      falseFriends: rows.reduce((acc, r) => acc + r.falseFriends, 0),
    };

    return { rows, totalRow };
  }, [lexicalLedger]);

  return (
    <section
      data-testid="transfer-audit-panel"
      className="terminal-panel rounded-xl p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-wider text-violet-400">
            TRANSFER &amp; FSRS AUDIT · 跨语正迁移与半衰期审计
          </p>
          <h3 className="text-sm font-semibold text-slate-100">
            FSRS-6 语料稳定性资产表与撤拐达成率
          </h3>
        </div>
        <span className="text-xs font-mono px-2 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
          Tier 3 撤拐率 {masteryPct}%
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-lg bg-slate-900/70 border border-slate-800 p-2.5">
          <p className="text-[10px] font-mono uppercase text-slate-400">
            词库资产总计
          </p>
          <p
            data-testid="audit-total-lemmas"
            className="text-lg font-mono font-semibold text-slate-100 mt-0.5"
          >
            {totalLemmas}
          </p>
        </div>
        <div className="rounded-lg bg-slate-900/70 border border-slate-800 p-2.5">
          <p className="text-[10px] font-mono uppercase text-slate-400">
            Tier 3 已撤拐
          </p>
          <p
            data-testid="audit-tier3-mastered"
            className="text-lg font-mono font-semibold text-emerald-300 mt-0.5"
          >
            {tier3Mastered}{" "}
            <span className="text-xs text-slate-400">({masteryPct}%)</span>
          </p>
        </div>
        <div className="rounded-lg bg-slate-900/70 border border-slate-800 p-2.5">
          <p className="text-[10px] font-mono uppercase text-slate-400">
            中位半衰期
          </p>
          <p
            data-testid="audit-median-halflife"
            className="text-lg font-mono font-semibold text-sky-300 mt-0.5"
          >
            {medianHalfLife.toFixed(1)} 天
          </p>
        </div>
        <div className="rounded-lg bg-slate-900/70 border border-slate-800 p-2.5">
          <p className="text-[10px] font-mono uppercase text-slate-400">
            跨语免背杠杆
          </p>
          <p
            data-testid="audit-leverage-pct"
            className="text-lg font-mono font-semibold text-amber-300 mt-0.5"
          >
            {leveragePct.toFixed(1)}%
          </p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b border-slate-800 text-[11px] font-mono text-slate-400">
              <th className="text-left py-1.5 px-2">语言</th>
              <th className="text-right py-1.5 px-2">词条总数</th>
              <th className="text-right py-1.5 px-2">Tier 0–2</th>
              <th className="text-right py-1.5 px-2">Tier 3</th>
              <th className="text-right py-1.5 px-2">中位半衰期 (d)</th>
              <th className="text-right py-1.5 px-2">假朋友警示</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {langBreakdown.rows.map((row) => (
              <tr
                key={row.key}
                data-testid={`audit-row-${row.key}`}
                className="border-b border-slate-800/60 text-slate-200"
              >
                <td className="py-1.5 px-2 font-sans text-slate-200">
                  {row.label}
                </td>
                <td className="py-1.5 px-2 text-right">{row.total}</td>
                <td className="py-1.5 px-2 text-right text-amber-300">
                  {row.tier0to2}
                </td>
                <td className="py-1.5 px-2 text-right text-emerald-300">
                  {row.tier3}
                </td>
                <td className="py-1.5 px-2 text-right text-sky-300">
                  {row.medianDays.toFixed(1)}
                </td>
                <td className="py-1.5 px-2 text-right text-rose-300">
                  {row.falseFriends}
                </td>
              </tr>
            ))}
            <tr
              data-testid="audit-row-total"
              className="bg-slate-900/60 text-slate-100 font-semibold"
            >
              <td className="py-1.5 px-2 font-sans">
                {langBreakdown.totalRow.label}
              </td>
              <td className="py-1.5 px-2 text-right">
                {langBreakdown.totalRow.total}
              </td>
              <td className="py-1.5 px-2 text-right text-amber-300">
                {langBreakdown.totalRow.tier0to2}
              </td>
              <td className="py-1.5 px-2 text-right text-emerald-300">
                {langBreakdown.totalRow.tier3}
              </td>
              <td className="py-1.5 px-2 text-right text-sky-300">
                {langBreakdown.totalRow.medianDays.toFixed(1)}
              </td>
              <td className="py-1.5 px-2 text-right text-rose-300">
                {langBreakdown.totalRow.falseFriends}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
