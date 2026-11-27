import { useEffect, useState } from "react";
import {
  BarChart3,
  BookMarked,
  Columns3,
  Monitor,
  RefreshCw,
  Smartphone,
  UploadCloud,
  Wifi,
  WifiOff,
} from "lucide-react";
import { CommuteView } from "@/features/commute";
import { DashboardView } from "@/features/dashboard";
import { DossiersView } from "@/features/dossiers";
import { WorkbenchView } from "@/features/workbench";
import {
  useAppStore,
  type DesktopTab,
  type ViewModeOverride,
} from "@/store/useAppStore";

const DESKTOP_TABS: Array<{
  id: DesktopTab;
  label: string;
  Icon: typeof Columns3;
}> = [
  { id: "workbench", label: "三栏研学台", Icon: Columns3 },
  { id: "dossiers", label: "Dossiers 活卷宗", Icon: BookMarked },
  { id: "dashboard", label: "彭博复利仪表盘", Icon: BarChart3 },
];

const VIEW_MODES: Array<{ id: ViewModeOverride; label: string }> = [
  { id: "auto", label: "自动" },
  { id: "mobile", label: "手机" },
  { id: "desktop", label: "桌面" },
];

const NARROW_MEDIA_QUERY = "(max-width: 1023px)";

function detectNarrowViewport(): boolean {
  if (typeof window === "undefined") return false;
  const mediaMatches =
    typeof window.matchMedia === "function"
      ? window.matchMedia(NARROW_MEDIA_QUERY).matches
      : false;
  const widthMatches = window.innerWidth > 0 && window.innerWidth < 1024;
  return mediaMatches || widthMatches;
}

export default function App() {
  const viewModeOverride = useAppStore((s) => s.viewModeOverride);
  const setViewModeOverride = useAppStore((s) => s.setViewModeOverride);
  const desktopTab = useAppStore((s) => s.desktopTab);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const setOfflineSimulated = useAppStore((s) => s.setOfflineSimulated);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const flushOutbox = useAppStore((s) => s.flushOutbox);
  const storageTelemetry = useAppStore((s) => s.storageTelemetry);
  const syncOfflineMagazine = useAppStore((s) => s.syncOfflineMagazine);
  const refreshArticles = useAppStore((s) => s.refreshArticles);
  const initializeApp = useAppStore((s) => s.initializeApp);

  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    detectNarrowViewport()
  );
  const [workbenchAnchor, setWorkbenchAnchor] = useState<{
    articleId: string;
    paragraphId: string;
  } | null>(null);
  const [isFlushing, setIsFlushing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    void initializeApp();
  }, [initializeApp]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleViewportChange = () => {
      setIsNarrowViewport(detectNarrowViewport());
    };

    handleViewportChange();
    window.addEventListener("resize", handleViewportChange);

    const mql =
      typeof window.matchMedia === "function"
        ? window.matchMedia(NARROW_MEDIA_QUERY)
        : null;
    if (mql) {
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", handleViewportChange);
      } else if (typeof mql.addListener === "function") {
        mql.addListener(handleViewportChange);
      }
    }

    return () => {
      window.removeEventListener("resize", handleViewportChange);
      if (mql) {
        if (typeof mql.removeEventListener === "function") {
          mql.removeEventListener("change", handleViewportChange);
        } else if (typeof mql.removeListener === "function") {
          mql.removeListener(handleViewportChange);
        }
      }
    };
  }, []);

  const effectiveMode: "mobile" | "desktop" =
    viewModeOverride === "auto"
      ? isNarrowViewport
        ? "mobile"
        : "desktop"
      : viewModeOverride;

  const handleFlushOutbox = async () => {
    setIsFlushing(true);
    try {
      await flushOutbox();
    } finally {
      setIsFlushing(false);
    }
  };

  const handleSyncMagazine = async () => {
    setIsSyncing(true);
    try {
      if (isOfflineSimulated) {
        await syncOfflineMagazine();
      } else {
        await refreshArticles();
      }
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div
      data-testid="app-root"
      data-effective-mode={effectiveMode}
      className="min-h-screen bg-slate-950 text-slate-100"
    >
      {/* Compact Global Shell Bar in normal document flow so CommuteView sticky header is never covered */}
      <header
        data-testid="app-shell-bar"
        className="border-b border-slate-800/90 bg-slate-950/95 px-3 py-2"
      >
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
          {/* Left: Brand & Active Shell Mode */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono font-semibold tracking-wider text-sky-400">
              POLYGLOT INTEL
            </span>
            <span
              data-testid="effective-mode-badge"
              className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300"
            >
              {effectiveMode === "mobile" ? (
                <>
                  <Smartphone className="w-3 h-3 text-sky-400" />
                  COMMUTE
                </>
              ) : (
                <>
                  <Monitor className="w-3 h-3 text-emerald-400" />
                  WORKBENCH
                </>
              )}
            </span>
          </div>

          {/* Center: Desktop 3-Tab Switcher */}
          {effectiveMode === "desktop" && (
            <nav
              aria-label="桌面端工作区导航"
              className="flex flex-wrap items-center gap-1.5"
            >
              {DESKTOP_TABS.map(({ id, label, Icon }) => {
                const active = desktopTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`desktop-tab-${id}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      setWorkbenchAnchor(null);
                      setDesktopTab(id);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                      active
                        ? "bg-sky-500/20 border-sky-400/60 text-sky-100"
                        : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: Preview Toggle, Offline Simulation, Outbox & Magazine Telemetry */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <div
              role="group"
              aria-label="单代码库视图切换"
              className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-800 p-0.5"
            >
              {VIEW_MODES.map((mode) => {
                const active = viewModeOverride === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    data-testid={`view-mode-${mode.id}`}
                    aria-pressed={active}
                    onClick={() => setViewModeOverride(mode.id)}
                    className={`px-2 py-0.5 rounded-md transition-colors ${
                      active
                        ? "bg-sky-500/25 text-sky-200"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="offline-toggle"
              aria-pressed={isOfflineSimulated}
              onClick={() => setOfflineSimulated(!isOfflineSimulated)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border transition-colors ${
                isOfflineSimulated
                  ? "bg-amber-500/20 border-amber-400/50 text-amber-200"
                  : "bg-slate-900 border-slate-800 text-slate-300 hover:text-slate-100"
              }`}
            >
              {isOfflineSimulated ? (
                <>
                  <WifiOff className="w-3 h-3" />
                  离线模拟中
                </>
              ) : (
                <>
                  <Wifi className="w-3 h-3 text-emerald-400" />
                  在线联机
                </>
              )}
            </button>

            <span
              data-testid="outbox-badge"
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300"
            >
              Outbox: {pendingOutboxCount}
            </span>

            <button
              type="button"
              data-testid="flush-outbox-btn"
              disabled={isOfflineSimulated || pendingOutboxCount === 0 || isFlushing}
              onClick={() => void handleFlushOutbox()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-200 hover:border-sky-500/50 disabled:opacity-45 transition-colors"
            >
              <UploadCloud className="w-3 h-3" />
              冲刷 Outbox
            </button>

            <span
              data-testid="magazine-telemetry"
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400"
            >
              {storageTelemetry.totalMB.toFixed(2)} MB · {storageTelemetry.articleCount}篇
            </span>

            <button
              type="button"
              data-testid="sync-magazine-btn"
              disabled={isSyncing}
              onClick={() => void handleSyncMagazine()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 transition-colors"
            >
              <RefreshCw
                className={`w-3 h-3 ${isSyncing ? "animate-spin" : ""}`}
              />
              同步弹匣
            </button>
          </div>
        </div>
      </header>

      {/* Responsive Body */}
      {effectiveMode === "mobile" ? (
        <CommuteView />
      ) : (
        <main className="max-w-[1600px] mx-auto p-3">
          {desktopTab === "workbench" && (
            <WorkbenchView initialAnchor={workbenchAnchor} />
          )}
          {desktopTab === "dossiers" && (
            <DossiersView
              onJumpToParagraph={(articleId, paragraphId) =>
                setWorkbenchAnchor({ articleId, paragraphId })
              }
            />
          )}
          {desktopTab === "dashboard" && <DashboardView />}
        </main>
      )}
    </div>
  );
}
