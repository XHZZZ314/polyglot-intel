import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Capacitor } from "@capacitor/core";
import {
  BarChart2,
  BookMarked,
  BookOpen,
  Cloud,
  CloudOff,
  Layers,
  Moon,
  Plus,
  Sun,
  User,
} from "lucide-react";
import { CommuteView, ReviewHub } from "@/features/commute";
import { DossiersView } from "@/features/dossiers";
import { LibraryView } from "@/features/library/LibraryView";
import { MeView } from "@/features/me/MeView";
import { SettingsConsole } from "@/features/settings/SettingsConsole";
import { IngestionModal } from "@/features/workbench/IngestionModal";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import { useReadingPrefs } from "@/lib/theme";
import { useAppStore, type DesktopTab } from "@/store/useAppStore";

const LazyWorkbenchView = lazy(() =>
  import("@/features/workbench/WorkbenchView").then((m) => ({
    default: m.WorkbenchView,
  }))
);

const LazyDashboardView = lazy(() =>
  import("@/features/dashboard/DashboardView").then((m) => ({
    default: m.DashboardView,
  }))
);

export type MobileTab = "read" | "review" | "library" | "me";
export type DesktopNavTab = "read" | "review" | "notes" | "progress";
export type AppTab = MobileTab | DesktopNavTab;

const MOBILE_NAV_TABS: Array<{
  id: MobileTab;
  label: string;
  title: string;
  Icon: typeof BookOpen;
}> = [
  { id: "read", label: "今日阅读", title: "今日阅读", Icon: BookOpen },
  { id: "review", label: "复习精听", title: "复习精听", Icon: Layers },
  { id: "library", label: "词库笔记", title: "词库笔记", Icon: BookMarked },
  { id: "me", label: "我的", title: "我的", Icon: User },
];

const DESKTOP_NAV_TABS: Array<{
  id: DesktopNavTab;
  label: string;
  title: string;
  Icon: typeof BookOpen;
}> = [
  { id: "read", label: "阅读", title: "阅读", Icon: BookOpen },
  { id: "review", label: "复习", title: "复习", Icon: Layers },
  { id: "notes", label: "笔记", title: "笔记", Icon: BookMarked },
  { id: "progress", label: "进度", title: "进度", Icon: BarChart2 },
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

function desktopTabToAppTab(tab: DesktopTab): AppTab {
  switch (tab) {
    case "dossiers":
      return "notes";
    case "dashboard":
      return "progress";
    case "workbench":
    default:
      return "read";
  }
}

function resolveMobileTab(tab: AppTab): MobileTab {
  switch (tab) {
    case "review":
      return "review";
    case "library":
    case "notes":
      return "library";
    case "me":
    case "progress":
      return "me";
    case "read":
    default:
      return "read";
  }
}

function resolveDesktopTab(tab: AppTab): DesktopNavTab {
  switch (tab) {
    case "review":
      return "review";
    case "notes":
    case "library":
      return "notes";
    case "progress":
    case "me":
      return "progress";
    case "read":
    default:
      return "read";
  }
}

function DesktopChunkFallback() {
  return (
    <div
      data-testid="desktop-view-loading"
      className="min-h-[40vh] flex items-center justify-center text-sm text-[var(--text-tertiary)]"
    >
      正在加载工作台…
    </div>
  );
}

export default function App() {
  const viewModeOverride = useAppStore((s) => s.viewModeOverride);
  const desktopTab = useAppStore((s) => s.desktopTab);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const initializeApp = useAppStore((s) => s.initializeApp);

  const { prefs, toggleTheme } = useReadingPrefs();

  const [activeTab, setActiveTab] = useState<AppTab>(() =>
    desktopTabToAppTab(desktopTab)
  );
  const [mobileInReader, setMobileInReader] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [backExitHintVisible, setBackExitHintVisible] = useState(false);
  const lastBackPressMsRef = useRef(0);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    detectNarrowViewport()
  );

  const prevDesktopTabRef = useRef<DesktopTab>(desktopTab);

  // Tag native Android runtime so index.css suppresses duplicate WebView env(safe-area-inset-*)
  useEffect(() => {
    if (
      typeof document !== "undefined" &&
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === "android"
    ) {
      document.documentElement.setAttribute("data-platform", "android-native");
    }
  }, []);

  useEffect(() => {
    void initializeApp();
  }, [initializeApp]);

  // Keep unified tab in sync if a child feature calls store.setDesktopTab directly
  useEffect(() => {
    if (prevDesktopTabRef.current !== desktopTab) {
      prevDesktopTabRef.current = desktopTab;
      setActiveTab(desktopTabToAppTab(desktopTab));
    }
  }, [desktopTab]);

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

  const resolvedMobileTab = resolveMobileTab(activeTab);
  const resolvedDesktopTab = resolveDesktopTab(activeTab);
  const resolvedTab: AppTab =
    effectiveMode === "mobile" ? resolvedMobileTab : resolvedDesktopTab;

  const handleSelectTab = useCallback(
    (tab: AppTab) => {
      setActiveTab(tab);
      if (tab !== "read") {
        setMobileInReader(false);
      }
      if (tab === "read") {
        prevDesktopTabRef.current = "workbench";
        setDesktopTab("workbench");
      } else if (tab === "notes" || tab === "library") {
        prevDesktopTabRef.current = "dossiers";
        setDesktopTab("dossiers");
      } else if (tab === "progress" || tab === "me") {
        prevDesktopTabRef.current = "dashboard";
        setDesktopTab("dashboard");
      }
    },
    [setDesktopTab]
  );

  const handleJumpToArticle = useCallback(() => {
    handleSelectTab("read");
    if (effectiveMode === "mobile") {
      setCommuteSubView("reader");
      setMobileInReader(true);
    }
  }, [effectiveMode, handleSelectTab, setCommuteSubView]);

  const handleOpenArticleFromReview = useCallback(
    (articleId: string) => {
      const state = useAppStore.getState();
      const targetId = articleId || state.activeArticleId;
      if (targetId && targetId !== state.activeArticleId) {
        void state.selectArticle(targetId);
      }
      if (effectiveMode === "desktop" && targetId) {
        writePendingWorkbenchAnchor({ articleId: targetId, paragraphId: "p1" });
      }
      handleSelectTab("read");
      if (effectiveMode === "mobile") {
        setCommuteSubView("reader");
        setMobileInReader(true);
      }
    },
    [effectiveMode, handleSelectTab, setCommuteSubView]
  );

  const handleNavigateNotesFromReader = useCallback(() => {
    setMobileInReader(false);
    handleSelectTab(effectiveMode === "mobile" ? "library" : "notes");
  }, [effectiveMode, handleSelectTab]);

  const handleImported = () => {
    setImportOpen(false);
    const targetId = useAppStore.getState().activeArticleId;
    if (effectiveMode === "desktop" && targetId) {
      writePendingWorkbenchAnchor({ articleId: targetId, paragraphId: "p1" });
    }
    handleSelectTab("read");
    if (effectiveMode === "mobile") {
      setCommuteSubView("reader");
      setMobileInReader(true);
    }
  };

  // Handle `yudu:android-back` AFTER MainActivity.java's `window.__yuduBackHandlers` stack:
  // reader -> feed -> read tab -> double-back exit.
  useEffect(() => {
    if (typeof window === "undefined") return;
    let hintTimer: ReturnType<typeof setTimeout> | null = null;
    const handleAndroidBack = (evt: Event) => {
      if (evt.defaultPrevented) return;
      evt.preventDefault();
      if (syncPopoverOpen) {
        setSyncPopoverOpen(false);
        return;
      }
      if (importOpen) {
        setImportOpen(false);
        return;
      }
      if (
        effectiveMode === "mobile" &&
        resolvedMobileTab === "read" &&
        mobileInReader
      ) {
        useAppStore.setState({ activeArticleId: null, activeBundle: null });
        setCommuteSubView("feed");
        setMobileInReader(false);
        return;
      }
      if (resolvedTab !== "read") {
        handleSelectTab("read");
        return;
      }
      const now = Date.now();
      if (now - lastBackPressMsRef.current < 2000) {
        setBackExitHintVisible(false);
        void nativeAudioBridge.moveTaskToBack();
        return;
      }
      lastBackPressMsRef.current = now;
      setBackExitHintVisible(true);
      if (hintTimer) clearTimeout(hintTimer);
      hintTimer = setTimeout(() => setBackExitHintVisible(false), 2000);
    };
    window.addEventListener("yudu:android-back", handleAndroidBack);
    return () => {
      window.removeEventListener("yudu:android-back", handleAndroidBack);
      if (hintTimer) clearTimeout(hintTimer);
    };
  }, [
    effectiveMode,
    handleSelectTab,
    importOpen,
    mobileInReader,
    resolvedMobileTab,
    resolvedTab,
    setCommuteSubView,
    syncPopoverOpen,
  ]);

  const currentMobileMeta =
    MOBILE_NAV_TABS.find((t) => t.id === resolvedMobileTab) ??
    MOBILE_NAV_TABS[0];

  const hideMobileChrome =
    effectiveMode === "mobile" &&
    resolvedMobileTab === "read" &&
    mobileInReader;

  const hasSyncAttention = isOfflineSimulated || pendingOutboxCount > 0;

  const renderDesktopContent = () => {
    if (resolvedDesktopTab === "read") {
      return (
        <Suspense fallback={<DesktopChunkFallback />}>
          <LazyWorkbenchView
            onOpenImport={() => setImportOpen(true)}
            onNavigateNotes={() => handleSelectTab("notes")}
            onOpenSettings={() => setSyncPopoverOpen(true)}
            onNavigateTab={(tab) => handleSelectTab(tab)}
          />
        </Suspense>
      );
    }

    if (resolvedDesktopTab === "review") {
      return <ReviewHub onOpenArticle={handleOpenArticleFromReview} />;
    }

    if (resolvedDesktopTab === "notes") {
      return <DossiersView onJumpToWorkbench={handleJumpToArticle} />;
    }

    return (
      <Suspense fallback={<DesktopChunkFallback />}>
        <LazyDashboardView />
      </Suspense>
    );
  };

  const renderMobileContent = () => {
    if (resolvedMobileTab === "read") {
      return (
        <CommuteView
          embeddedMode="read"
          onReaderModeChange={setMobileInReader}
          onOpenImport={() => setImportOpen(true)}
          onNavigateNotes={handleNavigateNotesFromReader}
        />
      );
    }

    if (resolvedMobileTab === "review") {
      return <ReviewHub onOpenArticle={handleOpenArticleFromReview} />;
    }

    if (resolvedMobileTab === "library") {
      return (
        <LibraryView
          onJumpToArticle={handleJumpToArticle}
          onOpenArticle={handleOpenArticleFromReview}
        />
      );
    }

    return <MeView onOpenSettings={() => setSyncPopoverOpen(true)} />;
  };

  return (
    <div
      data-testid="app-root"
      data-effective-mode={effectiveMode}
      data-active-tab={resolvedTab}
      className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {effectiveMode === "desktop" ? (
        <div className="flex min-h-screen">
          {/* Desktop Slim 56px Editorial Icon Rail */}
          <aside
            data-testid="app-shell-bar"
            aria-label="主导航栏"
            className="w-[56px] shrink-0 sticky top-0 h-screen flex flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] py-3"
          >
            <div className="flex flex-col items-center gap-3">
              {/* Brand Mark */}
              <div
                title="语读"
                className="w-9 h-9 rounded-xl bg-[var(--accent-solid)] text-white inline-flex items-center justify-center text-sm font-semibold shadow-[var(--shadow-xs)] select-none"
              >
                语
              </div>

              {/* Primary Import Action */}
              <button
                type="button"
                data-testid="open-import-btn"
                aria-label="导入文章"
                title="导入文章"
                onClick={() => setImportOpen(true)}
                className="w-10 h-10 rounded-xl inline-flex items-center justify-center bg-[var(--accent-soft)] hover:bg-[var(--accent-solid)] text-[var(--accent)] hover:text-white border border-[var(--accent-border)] transition-colors cursor-pointer"
              >
                <Plus className="w-[18px] h-[18px]" />
                <span className="sr-only">导入文章</span>
              </button>

              {/* 4 Unified Desktop Rail Tabs */}
              <nav
                aria-label="主功能导航"
                className="flex flex-col items-center gap-1.5 pt-1"
              >
                {DESKTOP_NAV_TABS.map(({ id, label, Icon }) => {
                  const active = resolvedDesktopTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`nav-tab-${id}`}
                      aria-label={label}
                      title={label}
                      aria-current={active ? "page" : undefined}
                      onClick={() => handleSelectTab(id)}
                      className={`w-10 h-10 rounded-xl inline-flex items-center justify-center transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--bg-subtle)] text-[var(--accent)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Icon
                        className="w-[19px] h-[19px]"
                        strokeWidth={active ? 2.1 : 1.75}
                      />
                      <span className="sr-only">{label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Quiet Bottom Utility Stack */}
            <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-col items-center gap-1.5">
              <button
                type="button"
                data-testid="sync-settings-btn"
                aria-expanded={syncPopoverOpen}
                aria-label="同步与设置"
                title={
                  isOfflineSimulated
                    ? "离线模式 · 打开设置"
                    : pendingOutboxCount > 0
                    ? `待同步 ${pendingOutboxCount} 条 · 打开设置`
                    : "已同步 · 打开设置"
                }
                onClick={() => setSyncPopoverOpen((v) => !v)}
                className="relative w-10 h-10 rounded-xl inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                {isOfflineSimulated ? (
                  <CloudOff className="w-[18px] h-[18px] text-[var(--highlight-ink)]" />
                ) : (
                  <Cloud className="w-[18px] h-[18px]" />
                )}
                <span
                  className={`absolute top-2 right-2 w-2 h-2 rounded-full ${
                    isOfflineSimulated
                      ? "bg-[var(--highlight-ink)]"
                      : pendingOutboxCount > 0
                      ? "bg-[var(--accent)]"
                      : "bg-[var(--success)]"
                  }`}
                />
              </button>

              <button
                type="button"
                data-testid="theme-toggle-btn"
                aria-label={
                  prefs.theme === "night" ? "切换宣纸主题" : "切换暗夜主题"
                }
                title={
                  prefs.theme === "night" ? "切换宣纸主题" : "切换暗夜主题"
                }
                onClick={toggleTheme}
                className="w-10 h-10 rounded-xl inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                {prefs.theme === "night" ? (
                  <Sun className="w-[18px] h-[18px]" />
                ) : (
                  <Moon className="w-[18px] h-[18px]" />
                )}
              </button>
            </div>
          </aside>

          {/* Main Desktop Canvas */}
          <main className="flex-1 min-w-0 bg-[var(--bg-canvas)]">
            {renderDesktopContent()}
          </main>
        </div>
      ) : (
        <div className="min-h-screen flex flex-col bg-[var(--bg-canvas)]">
          {/* Notch-Safe Mobile Top Bar: outer safe-top padding, inner strict 52px bar */}
          {!hideMobileChrome && (
            <header
              data-testid="app-shell-bar"
              className="sticky top-0 z-30 safe-top border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/95 backdrop-blur-md"
            >
              <div className="h-[52px] px-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)]">
                    {currentMobileMeta.title}
                  </span>
                </div>

                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    data-testid="sync-settings-btn"
                    aria-expanded={syncPopoverOpen}
                    aria-label="同步与设置"
                    onClick={() => setSyncPopoverOpen((v) => !v)}
                    className="relative w-11 h-11 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    {isOfflineSimulated ? (
                      <CloudOff className="w-[18px] h-[18px] text-[var(--highlight-ink)]" />
                    ) : (
                      <Cloud className="w-[18px] h-[18px]" />
                    )}
                    {hasSyncAttention && (
                      <span className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-[var(--highlight-ink)]" />
                    )}
                  </button>
                </div>
              </div>
            </header>
          )}

          {/* Mobile Main Content */}
          <main
            className={`flex-1 min-w-0 ${hideMobileChrome ? "" : "pb-20"}`}
          >
            {renderMobileContent()}
          </main>

          {/* Clean 4-Tab Mobile Bottom Navigation (今日阅读 / 复习精听 / 词库笔记 / 我的) */}
          {!hideMobileChrome && (
            <nav
              aria-label="底部导航"
              data-testid="mobile-bottom-nav"
              className="fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md safe-bottom"
            >
              <div className="grid grid-cols-4 h-14 max-w-lg mx-auto">
                {MOBILE_NAV_TABS.map(({ id, label, Icon }) => {
                  const active = resolvedMobileTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`nav-tab-${id}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => handleSelectTab(id)}
                      className={`flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors cursor-pointer ${
                        active
                          ? "text-[var(--accent)] font-semibold"
                          : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)] font-medium"
                      }`}
                    >
                      <Icon
                        className="w-5 h-5"
                        strokeWidth={active ? 2.2 : 1.8}
                      />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </nav>
          )}
        </div>
      )}

      {/* Full-Size Settings & Sync Console Modal / Sheet */}
      <SettingsConsole
        open={syncPopoverOpen}
        onClose={() => setSyncPopoverOpen(false)}
        effectiveMode={effectiveMode}
      />

      {/* On-Demand Article Import Modal */}
      <IngestionModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImported}
        mode={effectiveMode}
      />

      {backExitHintVisible && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--text-primary)] text-[var(--bg-canvas)] text-xs font-medium shadow-md pointer-events-none"
        >
          再按一次返回桌面
        </div>
      )}
    </div>
  );
}
