import { useEffect, useState } from "react";
import type { EscapeCurvePoint } from "@polyglot-intel/contracts";

export interface EscapeCurveChartProps {
  points: EscapeCurvePoint[];
}

const SVG_W = 560;
const SVG_H = 224;
const PAD_L = 46;
const PAD_R = 24;
const PAD_T = 26;
const PAD_B = 32;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

function safeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function EscapeCurveChart({ points }: EscapeCurveChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number>(
    Math.max(0, points.length - 1)
  );

  useEffect(() => {
    setSelectedIndex(Math.max(0, points.length - 1));
  }, [points.length]);

  const target95 = safeFinite(points[0]?.target_95 ?? 95, 95);
  const target98 = safeFinite(points[0]?.target_98 ?? 98, 98);

  if (points.length === 0) {
    return (
      <section
        data-testid="escape-curve-panel"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              阅读理解度
            </h3>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
              目标 {target95}% 顺畅 · {target98}% 无障碍
            </p>
          </div>
          <span
            data-testid="escape-latest-pct"
            className="text-xs font-medium px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] tabular-nums"
          >
            0.0%
          </span>
        </div>

        <div
          data-testid="escape-curve-empty"
          className="h-[180px] rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 flex flex-col items-center justify-center gap-2 text-center px-5"
        >
          <p className="text-sm font-medium text-[var(--text-secondary)]">
            积累 2 天以上真实学习记录后生成趋势曲线
          </p>
          <p className="text-xs text-[var(--text-tertiary)] max-w-[320px] leading-relaxed">
            完成文章阅读或生词复习并同步真实快照后，这里仅绘制真实统计曲线。
          </p>
          <div className="flex items-center gap-4 text-[11px] pt-1">
            <span className="text-[var(--highlight-ink)]">
              --- {target95}% 读懂线
            </span>
            <span className="text-[var(--success)]">
              --- {target98}% 无障碍线
            </span>
          </div>
        </div>
      </section>
    );
  }

  // Fewer than 2 real days: show honest single-day reading without fabricating a trend line
  if (points.length === 1) {
    const only = points[0];
    const coverage = Math.min(100, Math.max(0, safeFinite(only.coverage_pct, 0)));
    const articles = Math.max(0, Math.round(safeFinite(only.articles_sampled, 0)));

    return (
      <section
        data-testid="escape-curve-panel"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              阅读理解度
            </h3>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
              目标 {target95}% 顺畅 · {target98}% 无障碍
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs tabular-nums">
            <span
              data-testid="escape-latest-pct"
              className="px-2.5 py-0.5 rounded-full font-semibold bg-[var(--accent-soft)] text-[var(--accent)]"
            >
              {coverage.toFixed(1)}%
            </span>
            <span className="text-[var(--text-tertiary)]">{articles} 篇</span>
          </div>
        </div>

        <div
          data-testid="escape-curve-insufficient"
          className="h-[180px] rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 flex flex-col items-center justify-center gap-2 text-center px-5"
        >
          <p className="text-xs text-[var(--text-tertiary)] tabular-nums">
            {only.date} · 实测理解度{" "}
            <strong className="text-[var(--text-primary)]">
              {coverage.toFixed(1)}%
            </strong>{" "}
            （{articles} 篇）
          </p>
          <p className="text-sm font-medium text-[var(--text-secondary)]">
            积累 2 天以上真实学习记录后生成趋势曲线
          </p>
        </div>
      </section>
    );
  }

  const coverages = points.map((p) =>
    Math.min(100, Math.max(0, safeFinite(p.coverage_pct, 0)))
  );
  const minVal = Math.min(80, ...coverages, target95 - 5);
  const minY = Math.floor(minVal / 5) * 5;
  const maxY = 100;
  const spanY = Math.max(1, maxY - minY);

  const getX = (idx: number): number =>
    PAD_L + (idx / Math.max(1, points.length - 1)) * PLOT_W;

  const getY = (val: number): number => {
    const clamped = Math.min(maxY, Math.max(minY, safeFinite(val, minY)));
    return PAD_T + ((maxY - clamped) / spanY) * PLOT_H;
  };

  const coords = points.map((pt, idx) => ({
    x: getX(idx),
    y: getY(coverages[idx]),
    point: pt,
    coverage: coverages[idx],
    articles: Math.max(0, Math.round(safeFinite(pt.articles_sampled, 0))),
  }));

  const activeIdx = Math.min(Math.max(0, selectedIndex), coords.length - 1);
  const activeCoord = coords[activeIdx];
  const latestCoord = coords[coords.length - 1];

  const linePoints = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const baselineY = (PAD_T + PLOT_H).toFixed(1);
  const areaPoints = `${coords[0].x.toFixed(1)},${baselineY} ${linePoints} ${coords[
    coords.length - 1
  ].x.toFixed(1)},${baselineY}`;

  const y95 = getY(target95);
  const y98 = getY(target98);
  const label98Y = Math.max(14, y98 - 6);
  const label95Y = y95 - y98 < 18 ? y95 + 13 : y95 - 6;

  const yTicks = [minY, Math.round((minY + maxY) / 2), 95, 100].filter(
    (v, i, arr) => v >= minY && v <= maxY && arr.indexOf(v) === i
  );

  const deltaToTarget = activeCoord.coverage - target98;

  return (
    <section
      data-testid="escape-curve-panel"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)] flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">
            阅读理解度
          </h3>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
            目标 {target95}% 顺畅 · {target98}% 无障碍
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs tabular-nums">
          <span
            data-testid="escape-latest-pct"
            className={`px-2.5 py-0.5 rounded-full font-semibold ${
              latestCoord.coverage >= target98
                ? "bg-[var(--success-soft)] text-[var(--success)]"
                : latestCoord.coverage >= target95
                  ? "bg-[var(--highlight-bg)] text-[var(--highlight-ink)]"
                  : "bg-[var(--accent-soft)] text-[var(--accent)]"
            }`}
          >
            {latestCoord.coverage.toFixed(1)}%
          </span>
          <span className="text-[var(--text-tertiary)]">
            {latestCoord.articles} 篇
          </span>
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label="阅读理解度变化趋势图"
        >
          <defs>
            <linearGradient id="escapeAreaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.18" />
              <stop
                offset="100%"
                stopColor="var(--accent)"
                stopOpacity="0.01"
              />
            </linearGradient>
          </defs>

          {yTicks.map((tick) => {
            const y = getY(tick);
            return (
              <g key={tick}>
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
                  fill="var(--text-tertiary)"
                  fontSize="10.5"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {/* 95% comprehension threshold line (label anchored cleanly on LEFT) */}
          <line
            x1={PAD_L}
            y1={y95}
            x2={SVG_W - PAD_R}
            y2={y95}
            stroke="var(--highlight-ink)"
            strokeOpacity="0.65"
            strokeWidth="1.25"
            strokeDasharray="4 4"
          />
          <text
            x={PAD_L + 8}
            y={label95Y}
            textAnchor="start"
            fill="var(--highlight-ink)"
            fontSize="10.5"
            fontWeight="500"
          >
            {target95}% 读懂线
          </text>

          {/* 98% effortless threshold line (label anchored cleanly on LEFT) */}
          <line
            x1={PAD_L}
            y1={y98}
            x2={SVG_W - PAD_R}
            y2={y98}
            stroke="var(--success)"
            strokeOpacity="0.7"
            strokeWidth="1.25"
            strokeDasharray="4 4"
          />
          <text
            x={PAD_L + 8}
            y={label98Y}
            textAnchor="start"
            fill="var(--success)"
            fontSize="10.5"
            fontWeight="500"
          >
            {target98}% 无障碍线
          </text>

          <polygon points={areaPoints} fill="url(#escapeAreaFill)" />

          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={linePoints}
          />

          {coords.map((c, idx) => {
            const isSelected = idx === activeIdx;
            return (
              <g key={`${c.point.date}-${idx}`}>
                <text
                  x={c.x}
                  y={SVG_H - 10}
                  textAnchor="middle"
                  fill="var(--text-tertiary)"
                  fontSize="10.5"
                >
                  {c.point.date}
                </text>
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 5.5 : 4}
                  fill={isSelected ? "var(--bg-surface)" : "var(--accent)"}
                  stroke="var(--accent)"
                  strokeWidth={isSelected ? 2.5 : 1.5}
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
        data-testid="escape-selected-detail"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2 text-xs tabular-nums"
      >
        <span className="text-[var(--text-secondary)]">
          周期{" "}
          <strong className="font-semibold text-[var(--text-primary)]">
            {activeCoord.point.date}
          </strong>{" "}
          · 理解度{" "}
          <strong className="font-semibold text-[var(--accent)]">
            {activeCoord.coverage.toFixed(1)}%
          </strong>{" "}
          · {activeCoord.articles} 篇
        </span>
        <span className="text-[var(--text-tertiary)]">
          距 {target98}% 目标{" "}
          <strong
            className={
              deltaToTarget >= 0
                ? "font-semibold text-[var(--success)]"
                : "font-semibold text-[var(--text-secondary)]"
            }
          >
            {deltaToTarget >= 0 ? "+" : ""}
            {deltaToTarget.toFixed(1)}%
          </strong>
        </span>
      </div>
    </section>
  );
}
