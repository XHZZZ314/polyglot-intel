import { useEffect, useState } from "react";
import type { ScissorsMetricPoint } from "@polyglot-intel/contracts";

export interface ScissorsChartProps {
  points: ScissorsMetricPoint[];
}

const SVG_W = 560;
const SVG_H = 220;
const PAD_L = 44;
const PAD_R = 46;
const PAD_T = 22;
const PAD_B = 34;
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
        className="terminal-panel rounded-xl p-4 flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
          <div>
            <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
              SCISSORS METRIC · 脚手架密度 vs 阅读流速剪刀差
            </p>
            <h3 className="text-sm font-semibold text-slate-100">
              每千词拐杖下发密度 vs 裸眼净流速 (WPM)
            </h3>
          </div>
          <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400">
            0 WPM
          </span>
        </div>

        <div
          data-testid="scissors-chart-empty"
          className="h-[180px] rounded-lg border border-dashed border-slate-700/80 bg-slate-900/40 flex flex-col items-center justify-center gap-2 text-center px-4"
        >
          <p className="text-sm text-slate-300 font-medium">
            暂无脚手架与阅读流速数据
          </p>
          <p className="text-xs text-slate-500">
            积累跟读与撤拐记录后，将追踪每千词脚手架衰减（下行）与阅读流速提升（上行）的剪刀差张角。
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
    points.length === 1
      ? PAD_L + PLOT_W / 2
      : PAD_L + (idx / Math.max(1, points.length - 1)) * PLOT_W;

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
  const firstCoord = coords[0];
  const latestCoord = coords[coords.length - 1];

  const scaffDelta = latestCoord.scaffolds - firstCoord.scaffolds;
  const wpmDelta = latestCoord.wpm - firstCoord.wpm;

  const scaffLine = coords
    .map((c) => `${c.x.toFixed(1)},${c.yScaff.toFixed(1)}`)
    .join(" ");
  const wpmLine = coords
    .map((c) => `${c.x.toFixed(1)},${c.yWpm.toFixed(1)}`)
    .join(" ");

  return (
    <section
      data-testid="scissors-chart-panel"
      className="terminal-panel rounded-xl p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
            SCISSORS METRIC · 脚手架密度 vs 阅读流速剪刀差
          </p>
          <h3 className="text-sm font-semibold text-slate-100">
            每千词拐杖下发密度 vs 裸眼净流速 (WPM)
          </h3>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span
            data-testid="scissors-scaffolds-badge"
            className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30"
          >
            拐杖 {latestCoord.scaffolds.toFixed(1)}/1k (
            {scaffDelta <= 0 ? "" : "+"}
            {scaffDelta.toFixed(1)})
          </span>
          <span
            data-testid="scissors-wpm-badge"
            className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
          >
            {Math.round(latestCoord.wpm)} WPM ({wpmDelta >= 0 ? "+" : ""}
            {Math.round(wpmDelta)})
          </span>
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label="脚手架密度与阅读流速剪刀差双轴图"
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
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text
                  x={PAD_L - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-sky-400/80 text-[10px] font-mono"
                >
                  {leftVal.toFixed(0)}
                </text>
                <text
                  x={SVG_W - PAD_R + 6}
                  y={y + 3}
                  textAnchor="start"
                  className="fill-emerald-400/80 text-[10px] font-mono"
                >
                  {Math.round(rightVal)}
                </text>
              </g>
            );
          })}

          {coords.length > 1 && (
            <>
              <polyline
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={scaffLine}
              />
              <polyline
                fill="none"
                stroke="#34d399"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={wpmLine}
              />
            </>
          )}

          {coords.map((c, idx) => {
            const isSelected = idx === activeIdx;
            return (
              <g key={`${c.date}-${idx}`}>
                <text
                  x={c.x}
                  y={SVG_H - 10}
                  textAnchor="middle"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {c.date}
                </text>
                <circle
                  cx={c.x}
                  cy={c.yScaff}
                  r={isSelected ? 5.5 : 3.8}
                  fill="#38bdf8"
                  stroke="#0f172a"
                  strokeWidth="1.5"
                  className="cursor-pointer"
                  onClick={() => setSelectedIndex(idx)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                />
                <circle
                  cx={c.x}
                  cy={c.yWpm}
                  r={isSelected ? 5.5 : 3.8}
                  fill="#34d399"
                  stroke="#0f172a"
                  strokeWidth="1.5"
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
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2 text-xs font-mono"
      >
        <span className="text-slate-300">
          周期 <strong className="text-slate-100">{activeCoord.date}</strong>
        </span>
        <div className="flex items-center gap-4">
          <span className="text-sky-300">
            拐杖密度: <strong>{activeCoord.scaffolds.toFixed(1)}</strong> / 1k词
          </span>
          <span className="text-emerald-300">
            净流速: <strong>{Math.round(activeCoord.wpm)}</strong> WPM
          </span>
        </div>
      </div>
    </section>
  );
}
