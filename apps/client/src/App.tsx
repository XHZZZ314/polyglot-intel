import { useCallback, useEffect, useRef, useState } from "react";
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
} from "lucide-react";
import { CommuteView, ReviewHub } from "@/features/commute";
import { DashboardView } from "@/features/dashboard";
import { DossiersView } from "@/features/dossiers";
import { SettingsConsole } from "@/features/settings";
import { IngestionModal, WorkbenchView } from "@/features/workbench";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import { useReadingPrefs } from "@/lib/theme";
import { useAppStore, type DesktopTab } from "@/store/useAppStore";

export type AppTab = "read" | "review" | "notes" | "progress";

const NAV_TABS: Array<{
  id: AppTab;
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

  const handleSelectTab = useCallback(
    (tab: AppTab) => {
      setActiveTab(tab);
      if (tab !== "read") {
        setMobileInReader(false);
      }
      if (tab === "read") {
        prevDesktopTabRef.current = "workbench";
        setDesktopTab("workbench");
      } else if (tab === "notes") {
        prevDesktopTabRef.current = "dossiers";
        setDesktopTab("dossiers");
      } else if (tab === "progress") {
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
    handleSelectTab("notes");
  }, [handleSelectTab]);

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

  // Intercept Android hardware / edge-swipe back gesture so users step back smoothly instead of exiting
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
      if (effectiveMode === "mobile" && activeTab === "read" && mobileInReader) {
        setCommuteSubView("feed");
        setMobileInReader(false);
        return;
      }
      if (activeTab !== "read") {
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
    activeTab,
    effectiveMode,
    handleSelectTab,
    importOpen,
    mobileInReader,
    setCommuteSubView,
    syncPopoverOpen,
  ]);

  const currentTabMeta =
    NAV_TABS.find((t) => t.id === activeTab) ?? NAV_TABS[0];

  const hideMobileChrome =
    effectiveMode === "mobile" && activeTab === "read" && mobileInReader;

  const hasSyncAttention = isOfflineSimulated || pendingOutboxCount > 0;

  const renderPageContent = () => {
    if (activeTab === "read") {
      if (effectiveMode === "mobile") {
        return (
          <CommuteView
            embeddedMode="read"
            onReaderModeChange={setMobileInReader}
            onOpenImport={() => setImportOpen(true)}
            onNavigateNotes={handleNavigateNotesFromReader}
          />
        );
      }
      return (
        <WorkbenchView
          onOpenImport={() => setImportOpen(true)}
          onNavigateNotes={() => handleSelectTab("notes")}
        />
      );
    }

    if (activeTab === "review") {
      return <ReviewHub onOpenArticle={handleOpenArticleFromReview} />;
    }

    if (activeTab === "notes") {
      return <DossiersView onJumpToWorkbench={handleJumpToArticle} />;
    }

    return <DashboardView />;
  };

  return (
    <div
      data-testid="app-root"
      data-effective-mode={effectiveMode}
      data-active-tab={activeTab}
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

              {/* 4 Unified Primary Icon Tabs */}
              <nav aria-label="主功能导航" className="flex flex-col items-center gap-1.5 pt-1">
                {NAV_TABS.map(({ id, label, Icon }) => {
                  const active = activeTab === id;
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
                      <Icon className="w-[19px] h-[19px]" strokeWidth={active ? 2.1 : 1.75} />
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
            {renderPageContent()}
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
                    {currentTabMeta.title}
                  </span>
                </div>

                <div className="flex items-center gap-0.5">
                  {activeTab === "read" && (
                    <button
                      type="button"
                      data-testid="open-import-btn"
                      aria-label="导入文章"
                      onClick={() => setImportOpen(true)}
                      className="w-11 h-11 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <Plus className="w-5 h-5" />
                    </button>
                  )}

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
            {renderPageContent()}
          </main>

          {/* Native-Feeling Mobile Bottom Tab Bar (hidden inside full-focus Article Reader) */}
          {!hideMobileChrome && (
            <nav
              aria-label="底部导航"
              data-testid="mobile-bottom-nav"
              className="fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md safe-bottom"
            >
              <div className="grid grid-cols-4 h-14 max-w-lg mx-auto">
                {NAV_TABS.map(({ id, label, Icon }) => {
                  const active = activeTab === id;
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
                      <Icon className="w-5 h-5" strokeWidth={active ? 2.2 : 1.8} />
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
