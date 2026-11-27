import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BookOpen, Headphones, Radio, Zap } from "lucide-react";
import { useAppStore, type CommuteSubView } from "@/store/useAppStore";
import { CommuteHotzone } from "./CommuteHotzone";
import { FluencyLoopPlayer } from "./FluencyLoopPlayer";
import { FsrsFastDeck } from "./FsrsFastDeck";
import { MorningPulseFeed } from "./MorningPulseFeed";
import { SyntaxXRayReader } from "./SyntaxXRayReader";

const SUB_TABS: Array<{
  id: CommuteSubView;
  label: string;
  Icon: typeof Radio;
}> = [
  { id: "feed", label: "脉冲首页", Icon: Radio },
  { id: "reader", label: "单栏跟读", Icon: BookOpen },
  { id: "fast_deck", label: "⚡ 极速 FSRS 快刷舱", Icon: Zap },
  { id: "fluency_loop", label: "🎧 熟料磨耳朵池", Icon: Headphones },
];

export function CommuteView() {
  const commuteSubView = useAppStore((s) => s.commuteSubView);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const audioState = useAppStore((s) => s.audioState);

  const headerRef = useRef<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(96);

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setHeaderHeight(Math.ceil(h));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [commuteSubView, audioState.isPlaying]);

  return (
    <div
      className="min-h-screen bg-slate-950 text-slate-100"
      style={{ "--commute-header-offset": `${headerHeight}px` } as CSSProperties}
      data-testid="commute-view"
    >
      {/* Top Subview Navigation Header */}
      <header
        ref={headerRef}
        className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/95 backdrop-blur px-3 py-2.5"
      >
        <div className="max-w-lg mx-auto space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-mono uppercase tracking-wider text-sky-400">
              COMMUTE MODE · 地铁通勤端
            </span>
            <div className="flex items-center gap-2 text-[11px] font-mono">
              {isOfflineSimulated && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/40">
                  离线
                </span>
              )}
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                Outbox: {pendingOutboxCount}
              </span>
            </div>
          </div>

          <nav
            className="grid grid-cols-4 gap-1.5"
            aria-label="通勤模式子视图切换"
          >
            {SUB_TABS.map(({ id, label, Icon }) => {
              const active = commuteSubView === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setCommuteSubView(id)}
                  data-testid={`commute-tab-${id}`}
                  aria-current={active ? "page" : undefined}
                  className={`flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl border text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-sky-500/20 border-sky-400/60 text-sky-200"
                      : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate max-w-full">{label}</span>
                </button>
              );
            })}
          </nav>

          {commuteSubView === "feed" && audioState.isPlaying && (
            <button
              type="button"
              onClick={() => setCommuteSubView("reader")}
              className="w-full rounded-lg bg-sky-500/15 border border-sky-400/40 px-2.5 py-1 text-[11px] font-mono text-sky-200 text-left flex items-center justify-between"
            >
              <span>正在播放 · 段落 {audioState.paragraphId ?? "p1"}</span>
              <span>进入跟读 →</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Content Column */}
      <main className="max-w-lg mx-auto px-3 pt-3">
        {commuteSubView === "feed" && <MorningPulseFeed />}
        {commuteSubView === "reader" && <SyntaxXRayReader />}
        {commuteSubView === "fast_deck" && <FsrsFastDeck />}
        {commuteSubView === "fluency_loop" && <FluencyLoopPlayer />}
      </main>

      {/* Bottom Thumb Hotzone (Flag + 10s Voice Memo) */}
      <CommuteHotzone hidden={commuteSubView === "fast_deck"} />
    </div>
  );
}
