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
  en: "英语",
  ja: "日语",
  de: "德语",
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
  const masteredCount = Math.max(
    0,
    Math.min(totalLemmas, Math.round(safeFinite(audit.tier3_mastered, 0)))
  );
  const masteryPct =
    totalLemmas > 0 ? ((masteredCount / totalLemmas) * 100).toFixed(1) : "0.0";
  const avgMemoryDays = Math.max(
    0,
    safeFinite(audit.median_half_life_days, 0)
  );
  const jaDeSharePct = Math.max(
    0,
    Math.min(100, safeFinite(audit.cross_lingual_leverage_pct, 0))
  );

  const langBreakdown = useMemo(() => {
    const rows = LANGS.map((lang) => {
      const items = lexicalLedger.filter((row) => row.lang === lang);
      const mastered = items.filter((row) => row.scaffold_tier === 3).length;
      const learning = items.length - mastered;
      const medianDays = computeMedian(
        items.map((row) => safeFinite(row.fsrs_stability, 0))
      );
      const confusableCount = items.filter(
        (row) =>
          typeof row.false_friend_note === "string" &&
          row.false_friend_note.trim().length > 0
      ).length;
      return {
        key: lang,
        label: LANG_NAMES[lang],
        total: items.length,
        learning,
        mastered,
        medianDays,
        confusableCount,
      };
    });

    const allMedian = computeMedian(
      lexicalLedger.map((row) => safeFinite(row.fsrs_stability, 0))
    );
    const totalRow = {
      key: "total",
      label: "合计",
      total: lexicalLedger.length,
      learning: rows.reduce((acc, r) => acc + r.learning, 0),
      mastered: rows.reduce((acc, r) => acc + r.mastered, 0),
      medianDays: allMedian,
      confusableCount: rows.reduce((acc, r) => acc + r.confusableCount, 0),
    };

    return { rows, totalRow };
  }, [lexicalLedger]);

  return (
    <section
      data-testid="transfer-audit-panel"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">
            词汇掌握情况
          </h3>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
            各语种词汇学习进度与记忆时长
          </p>
        </div>
        <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[var(--success-soft)] text-[var(--success)] tabular-nums">
          掌握率 {masteryPct}%
        </span>
      </div>

      {/* Minimalist Summary Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
          <p className="text-[11px] text-[var(--text-tertiary)]">生词总数</p>
          <p
            data-testid="audit-total-lemmas"
            className="text-base font-semibold text-[var(--text-primary)] mt-0.5 tabular-nums"
          >
            {totalLemmas}
          </p>
        </div>
        <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
          <p className="text-[11px] text-[var(--text-tertiary)]">已掌握</p>
          <p
            data-testid="audit-tier3-mastered"
            className="text-base font-semibold text-[var(--success)] mt-0.5 tabular-nums"
          >
            {masteredCount}{" "}
            <span className="text-xs font-normal text-[var(--text-tertiary)]">
              ({masteryPct}%)
            </span>
          </p>
        </div>
        <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
          <p className="text-[11px] text-[var(--text-tertiary)]">
            平均记忆天数
          </p>
          <p
            data-testid="audit-median-halflife"
            className="text-base font-semibold text-[var(--accent)] mt-0.5 tabular-nums"
          >
            {avgMemoryDays.toFixed(1)} 天
          </p>
        </div>
        <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
          <p className="text-[11px] text-[var(--text-tertiary)]">日/德词条占比</p>
          <p
            data-testid="audit-leverage-pct"
            className="text-base font-semibold text-[var(--text-primary)] mt-0.5 tabular-nums"
          >
            {jaDeSharePct.toFixed(1)}%
          </p>
        </div>
      </div>

      {/* Language Breakdown Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse tabular-nums">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] text-[var(--text-tertiary)]">
              <th className="text-left font-medium py-2 px-2">语种</th>
              <th className="text-right font-medium py-2 px-2">总数</th>
              <th className="text-right font-medium py-2 px-2">学习中</th>
              <th className="text-right font-medium py-2 px-2">已掌握</th>
              <th className="text-right font-medium py-2 px-2">记忆天数</th>
              <th className="text-right font-medium py-2 px-2">易混词</th>
            </tr>
          </thead>
          <tbody>
            {langBreakdown.rows.map((row) => (
              <tr
                key={row.key}
                data-testid={`audit-row-${row.key}`}
                className="border-b border-[var(--border-subtle)] text-[var(--text-secondary)]"
              >
                <td className="py-2.5 px-2 font-medium text-[var(--text-primary)]">
                  {row.label}
                </td>
                <td className="py-2.5 px-2 text-right">{row.total}</td>
                <td className="py-2.5 px-2 text-right text-[var(--highlight-ink)]">
                  {row.learning}
                </td>
                <td className="py-2.5 px-2 text-right text-[var(--success)]">
                  {row.mastered}
                </td>
                <td className="py-2.5 px-2 text-right text-[var(--accent)]">
                  {row.medianDays.toFixed(1)}
                </td>
                <td
                  className={`py-2.5 px-2 text-right ${
                    row.confusableCount > 0
                      ? "text-[var(--danger)]"
                      : "text-[var(--text-tertiary)]"
                  }`}
                >
                  {row.confusableCount}
                </td>
              </tr>
            ))}
            <tr
              data-testid="audit-row-total"
              className="bg-[var(--bg-subtle)]/70 text-[var(--text-primary)] font-semibold"
            >
              <td className="py-2.5 px-2 rounded-l-lg">
                {langBreakdown.totalRow.label}
              </td>
              <td className="py-2.5 px-2 text-right">
                {langBreakdown.totalRow.total}
              </td>
              <td className="py-2.5 px-2 text-right text-[var(--highlight-ink)]">
                {langBreakdown.totalRow.learning}
              </td>
              <td className="py-2.5 px-2 text-right text-[var(--success)]">
                {langBreakdown.totalRow.mastered}
              </td>
              <td className="py-2.5 px-2 text-right text-[var(--accent)]">
                {langBreakdown.totalRow.medianDays.toFixed(1)}
              </td>
              <td className="py-2.5 px-2 text-right rounded-r-lg text-[var(--danger)]">
                {langBreakdown.totalRow.confusableCount}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {lexicalLedger.length === 0 && (
        <p
          data-testid="audit-empty-hint"
          className="text-xs text-[var(--text-tertiary)] text-center"
        >
          尚无生词本记录，阅读查词或复习后将实时汇总各语种掌握情况。
        </p>
      )}
    </section>
  );
}
