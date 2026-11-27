import { useEffect, useState } from "react";
import type { EscapeCurvePoint } from "@polyglot-intel/contracts";

export interface EscapeCurveChartProps {
  points: EscapeCurvePoint[];
}

const SVG_W = 560;
const SVG_H = 220;
const PAD_L = 46;
const PAD_R = 20;
const PAD_T = 22;
const PAD_B = 34;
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
        className="terminal-panel rounded-xl p-4 flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
          <div>
            <p className="text-[11px] font-mono uppercase tracking-wider text-sky-400">
              ESCAPE CURVE · 裸读覆盖率逃逸曲线
            </p>
            <h3 className="text-sm font-semibold text-slate-100">
              外刊词频覆盖率 vs 95% / 98% 临界线
            </h3>
          </div>
          <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400">
            0.0%
          </span>
        </div>

        <div
          data-testid="escape-curve-empty"
          className="h-[180px] rounded-lg border border-dashed border-slate-700/80 bg-slate-900/40 flex flex-col items-center justify-center gap-2 text-center px-4"
        >
          <p className="text-sm text-slate-300 font-medium">
            暂无裸读覆盖率采样数据
          </p>
          <p className="text-xs text-slate-500">
            完成首篇 L2 研读或词汇复盘后，将自动绘制覆盖率曲线并追踪 95% 大意线与 98% 自由阅读红线。
          </p>
          <div className="flex items-center gap-4 text-[11px] font-mono pt-1">
            <span className="text-amber-400">--- {target95}% 大意线</span>
            <span className="text-rose-400">--- {target98}% 自由阅读红线</span>
          </div>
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
    points.length === 1
      ? PAD_L + PLOT_W / 2
      : PAD_L + (idx / Math.max(1, points.length - 1)) * PLOT_W;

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
  const areaPoints =
    coords.length > 1
      ? `${coords[0].x.toFixed(1)},${baselineY} ${linePoints} ${coords[
          coords.length - 1
        ].x.toFixed(1)},${baselineY}`
      : "";

  const y95 = getY(target95);
  const y98 = getY(target98);
  const yTicks = [minY, Math.round((minY + maxY) / 2), 95, 98, 100].filter(
    (v, i, arr) => v >= minY && v <= maxY && arr.indexOf(v) === i
  );

  return (
    <section
      data-testid="escape-curve-panel"
      className="terminal-panel rounded-xl p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-wider text-sky-400">
            ESCAPE CURVE · 裸读覆盖率逃逸曲线
          </p>
          <h3 className="text-sm font-semibold text-slate-100">
            外刊词频覆盖率 vs 95% / 98% 临界线
          </h3>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono">
          <span
            data-testid="escape-latest-pct"
            className={`px-2 py-0.5 rounded border ${
              latestCoord.coverage >= target98
                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                : latestCoord.coverage >= target95
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                  : "bg-sky-500/20 text-sky-300 border-sky-500/40"
            }`}
          >
            {latestCoord.coverage.toFixed(1)}%
          </span>
          <span className="text-slate-400">
            样本 {latestCoord.articles} 篇
          </span>
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label="外刊裸读覆盖率逃逸曲线"
        >
          <defs>
            <linearGradient id="escapeAreaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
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
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text
                  x={PAD_L - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {/* 95% comprehension threshold line */}
          <line
            x1={PAD_L}
            y1={y95}
            x2={SVG_W - PAD_R}
            y2={y95}
            stroke="#f59e0b"
            strokeWidth="1.5"
            strokeDasharray="5 4"
          />
          <text
            x={SVG_W - PAD_R - 4}
            y={y95 - 4}
            textAnchor="end"
            className="fill-amber-400 text-[10px] font-mono"
          >
            {target95}% 大意线
          </text>

          {/* 98% effortless reading redline */}
          <line
            x1={PAD_L}
            y1={y98}
            x2={SVG_W - PAD_R}
            y2={y98}
            stroke="#f43f5e"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <text
            x={SVG_W - PAD_R - 4}
            y={y98 - 4}
            textAnchor="end"
            className="fill-rose-400 text-[10px] font-mono"
          >
            {target98}% 自由阅读红线
          </text>

          {areaPoints && (
            <polygon points={areaPoints} fill="url(#escapeAreaFill)" />
          )}

          {coords.length > 1 && (
            <polyline
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={linePoints}
            />
          )}

          {coords.map((c, idx) => {
            const isSelected = idx === activeIdx;
            return (
              <g key={`${c.point.date}-${idx}`}>
                <text
                  x={c.x}
                  y={SVG_H - 10}
                  textAnchor="middle"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {c.point.date}
                </text>
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 6 : 4}
                  fill={isSelected ? "#e0f2fe" : "#38bdf8"}
                  stroke="#0284c7"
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
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2 text-xs font-mono"
      >
        <span className="text-slate-300">
          周期 <strong className="text-sky-300">{activeCoord.point.date}</strong> ·
          覆盖率{" "}
          <strong className="text-slate-100">
            {activeCoord.coverage.toFixed(1)}%
          </strong>{" "}
          · 采样 <strong className="text-slate-100">{activeCoord.articles}</strong> 篇
        </span>
        <span className="text-slate-400">
          距 98% 红线{" "}
          <strong
            className={
              activeCoord.coverage >= target98
                ? "text-emerald-400"
                : "text-rose-300"
            }
          >
            {(activeCoord.coverage - target98 >= 0 ? "+" : "") +
              (activeCoord.coverage - target98).toFixed(1)}
            %
          </strong>
        </span>
      </div>
    </section>
  );
}
