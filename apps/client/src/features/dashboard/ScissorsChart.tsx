import { useEffect, useState } from "react";
import type { ScissorsMetricPoint } from "@polyglot-intel/contracts";

export interface ScissorsChartProps {
  points: ScissorsMetricPoint[];
}

const SVG_W = 560;
const SVG_H = 224;
const PAD_L = 44;
const PAD_R = 46;
const PAD_T = 24;
const PAD_B = 32;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

function safeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function ScissorsChart({ points }: ScissorsChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number>(
    Math.max(0, points.length - 1)
  );

  useEffect(() => {
    setSelectedIndex(Math.max(0, points.length - 1));
  }, [points.length]);

  if (points.length === 0) {
    return (
      <section
        data-testid="scissors-chart-panel"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              阅读速度与查词趋势
            </h3>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
              查词减少与速度提升同步追踪
            </p>
          </div>
          <span className="text-xs font-medium px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] tabular-nums">
            0 词/分
          </span>
        </div>

        <div
          data-testid="scissors-chart-empty"
          className="h-[180px] rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 flex flex-col items-center justify-center gap-2 text-center px-5"
        >
          <p className="text-sm font-medium text-[var(--text-secondary)]">
            积累 2 天以上真实学习记录后生成趋势曲线
          </p>
          <p className="text-xs text-[var(--text-tertiary)] max-w-[320px] leading-relaxed">
            仅根据真实阅读会话统计每千词查词频次与阅读速度，不伪造历史走势。
          </p>
        </div>
      </section>
    );
  }

  // Fewer than 2 real days: display honest single-day summary without fabricating a trend line
  if (points.length === 1) {
    const only = points[0];
    const scaff = Math.max(0, safeFinite(only.scaffolds_per_1k, 0));
    const wpm = Math.max(0, safeFinite(only.reading_wpm, 0));

    return (
      <section
        data-testid="scissors-chart-panel"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              阅读速度与查词趋势
            </h3>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
              左轴：每千词提示 · 右轴：阅读速度
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
            <span
              data-testid="scissors-scaffolds-badge"
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--highlight-bg)] text-[var(--highlight-ink)] font-medium"
            >
              提示词 {scaff.toFixed(1)}/千词
            </span>
            <span
              data-testid="scissors-wpm-badge"
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
            >
              速度 {Math.round(wpm)} 词/分
            </span>
          </div>
        </div>

        <div
          data-testid="scissors-chart-insufficient"
          className="h-[180px] rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 flex flex-col items-center justify-center gap-2 text-center px-5"
        >
          <p className="text-xs text-[var(--text-tertiary)] tabular-nums">
            {only.date} · 提示 {scaff.toFixed(1)}/千词 · 速度 {Math.round(wpm)} 词/分
          </p>
          <p className="text-sm font-medium text-[var(--text-secondary)]">
            积累 2 天以上真实学习记录后生成趋势曲线
          </p>
        </div>
      </section>
    );
  }

  const scaffolds = points.map((p) =>
    Math.max(0, safeFinite(p.scaffolds_per_1k, 0))
  );
  const wpms = points.map((p) => Math.max(0, safeFinite(p.reading_wpm, 0)));

  const minScaff = 0;
  const maxScaff = Math.max(15, ...scaffolds);
  const spanScaff = Math.max(1, maxScaff - minScaff);

  const rawMinWpm = Math.min(...wpms);
  const rawMaxWpm = Math.max(...wpms);
  const minWpm = Math.max(0, Math.floor((rawMinWpm - 20) / 10) * 10);
  const maxWpm = Math.max(minWpm + 20, Math.ceil((rawMaxWpm + 20) / 10) * 10);
  const spanWpm = Math.max(1, maxWpm - minWpm);

  const getX = (idx: number): number =>
    PAD_L + (idx / Math.max(1, points.length - 1)) * PLOT_W;

  const getScaffY = (val: number): number =>
    PAD_T + ((maxScaff - safeFinite(val, 0)) / spanScaff) * PLOT_H;

  const getWpmY = (val: number): number =>
    PAD_T + ((maxWpm - safeFinite(val, minWpm)) / spanWpm) * PLOT_H;

  const coords = points.map((pt, idx) => ({
    x: getX(idx),
    yScaff: getScaffY(scaffolds[idx]),
    yWpm: getWpmY(wpms[idx]),
    scaffolds: scaffolds[idx],
    wpm: wpms[idx],
    date: pt.date,
  }));

  const activeIdx = Math.min(Math.max(0, selectedIndex), coords.length - 1);
  const activeCoord = coords[activeIdx];
  const latestCoord = coords[coords.length - 1];

  const scaffLine = coords
    .map((c) => `${c.x.toFixed(1)},${c.yScaff.toFixed(1)}`)
    .join(" ");
  const wpmLine = coords
    .map((c) => `${c.x.toFixed(1)},${c.yWpm.toFixed(1)}`)
    .join(" ");

  return (
    <section
      data-testid="scissors-chart-panel"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">
            阅读速度与查词趋势
          </h3>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
            左轴：每千词提示 · 右轴：阅读速度
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
          <span
            data-testid="scissors-scaffolds-badge"
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--highlight-bg)] text-[var(--highlight-ink)] font-medium"
          >
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full bg-[var(--highlight-ink)]"
            />
            提示词 {latestCoord.scaffolds.toFixed(1)}/千词
          </span>
          <span
            data-testid="scissors-wpm-badge"
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
          >
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full bg-[var(--accent)]"
            />
            速度 {Math.round(latestCoord.wpm)} 词/分
          </span>
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label="阅读速度与查词趋势双轴图"
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = PAD_T + ratio * PLOT_H;
            const leftVal = maxScaff - ratio * spanScaff;
            const rightVal = maxWpm - ratio * spanWpm;
            return (
              <g key={ratio}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={SVG_W - PAD_R}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeWidth="1"
                />
                <text
                  x={PAD_L - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--highlight-ink)"
                  fontSize="10.5"
                >
                  {leftVal.toFixed(0)}
                </text>
                <text
                  x={SVG_W - PAD_R + 8}
                  y={y + 3.5}
                  textAnchor="start"
                  fill="var(--accent)"
                  fontSize="10.5"
                >
                  {Math.round(rightVal)}
                </text>
              </g>
            );
          })}

          <polyline
            fill="none"
            stroke="var(--highlight-ink)"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={scaffLine}
          />
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={wpmLine}
          />

          {coords.map((c, idx) => {
            const isSelected = idx === activeIdx;
            return (
              <g key={`${c.date}-${idx}`}>
                <text
                  x={c.x}
                  y={SVG_H - 10}
                  textAnchor="middle"
                  fill="var(--text-tertiary)"
                  fontSize="10.5"
                >
                  {c.date}
                </text>
                <circle
                  cx={c.x}
                  cy={c.yScaff}
                  r={isSelected ? 5 : 3.75}
                  fill={isSelected ? "var(--bg-surface)" : "var(--highlight-ink)"}
                  stroke="var(--highlight-ink)"
                  strokeWidth={isSelected ? 2.25 : 1.5}
                  className="cursor-pointer"
                  onClick={() => setSelectedIndex(idx)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                />
                <circle
                  cx={c.x}
                  cy={c.yWpm}
                  r={isSelected ? 5 : 3.75}
                  fill={isSelected ? "var(--bg-surface)" : "var(--accent)"}
                  stroke="var(--accent)"
                  strokeWidth={isSelected ? 2.25 : 1.5}
                  className="cursor-pointer"
                  onClick={() => setSelectedIndex(idx)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                />
              </g>
            );
          })}
        </svg>
      </div>

      <div
        data-testid="scissors-selected-detail"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2 text-xs tabular-nums"
      >
        <span className="text-[var(--text-secondary)]">
          周期{" "}
          <strong className="font-semibold text-[var(--text-primary)]">
            {activeCoord.date}
          </strong>
        </span>
        <div className="flex items-center gap-4">
          <span className="text-[var(--highlight-ink)]">
            提示词{" "}
            <strong className="font-semibold">
              {activeCoord.scaffolds.toFixed(1)}
            </strong>
            /千词
          </span>
          <span className="text-[var(--accent)]">
            速度{" "}
            <strong className="font-semibold">
              {Math.round(activeCoord.wpm)}
            </strong>{" "}
            词/分
          </span>
        </div>
      </div>
    </section>
  );
}
