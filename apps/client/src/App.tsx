import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart2,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Layers,
  Moon,
  Plus,
  RefreshCw,
  Server,
  Sun,
  UploadCloud,
  X,
} from "lucide-react";
import { CommuteView, ReviewHub } from "@/features/commute";
import { DashboardView } from "@/features/dashboard";
import { DossiersView } from "@/features/dossiers";
import { IngestionModal, WorkbenchView } from "@/features/workbench";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import {
  testWorkerConnection,
  useAppSettings,
  type AiProviderKind,
  type WorkerConnectionTestResult,
} from "@/lib/appSettings";
import { isSupabaseConfigured } from "@/lib/supabase";
import { useReadingPrefs } from "@/lib/theme";
import {
  useAppStore,
  type DesktopTab,
  type ViewModeOverride,
} from "@/store/useAppStore";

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

const VIEW_MODES: Array<{ id: ViewModeOverride; label: string }> = [
  { id: "auto", label: "自动" },
  { id: "mobile", label: "移动" },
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
  const setViewModeOverride = useAppStore((s) => s.setViewModeOverride);
  const desktopTab = useAppStore((s) => s.desktopTab);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const setOfflineSimulated = useAppStore((s) => s.setOfflineSimulated);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const flushOutbox = useAppStore((s) => s.flushOutbox);
  const storageTelemetry = useAppStore((s) => s.storageTelemetry);
  const syncOfflineMagazine = useAppStore((s) => s.syncOfflineMagazine);
  const refreshArticles = useAppStore((s) => s.refreshArticles);
  const initializeApp = useAppStore((s) => s.initializeApp);

  const { prefs, setTheme, toggleTheme } = useReadingPrefs();
  const {
    settings: appSettings,
    updateSettings: updateAppSettings,
    resetSettings: resetAppSettings,
    workerConfigured,
    aiConfigured,
  } = useAppSettings();
  const supabaseReady = isSupabaseConfigured();

  const [activeTab, setActiveTab] = useState<AppTab>(() =>
    desktopTabToAppTab(desktopTab)
  );
  const [mobileInReader, setMobileInReader] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [connectionPanelOpen, setConnectionPanelOpen] = useState(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    detectNarrowViewport()
  );
  const [isFlushing, setIsFlushing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  // Draft inputs for Connection & AI Settings
  const [draftWorkerUrl, setDraftWorkerUrl] = useState(appSettings.workerUrl);
  const [draftAiProvider, setDraftAiProvider] = useState<AiProviderKind>(
    appSettings.aiProvider
  );
  const [draftAiBaseUrl, setDraftAiBaseUrl] = useState(appSettings.aiBaseUrl);
  const [draftAiApiKey, setDraftAiApiKey] = useState(appSettings.aiApiKey);
  const [draftAiModel, setDraftAiModel] = useState(appSettings.aiModel);
  const [isTestingWorker, setIsTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] =
    useState<WorkerConnectionTestResult | null>(null);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);

  const prevDesktopTabRef = useRef<DesktopTab>(desktopTab);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void initializeApp();
  }, [initializeApp]);

  useEffect(() => {
    setDraftWorkerUrl(appSettings.workerUrl);
    setDraftAiProvider(appSettings.aiProvider);
    setDraftAiBaseUrl(appSettings.aiBaseUrl);
    setDraftAiApiKey(appSettings.aiApiKey);
    setDraftAiModel(appSettings.aiModel);
  }, [appSettings]);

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

  // Close Sync & Settings popover on Escape or outside click
  useEffect(() => {
    if (!syncPopoverOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSyncPopoverOpen(false);
      }
    };

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest('[data-testid="sync-settings-btn"]')) return;
      setSyncPopoverOpen(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [syncPopoverOpen]);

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

  const handleFlushOutbox = async () => {
    setIsFlushing(true);
    setSyncFeedback(null);
    try {
      const res = await flushOutbox();
      if (res.remainingCount === 0) {
        setSyncFeedback(`已同步 ${res.flushedCount} 条记录`);
      } else if (!workerConfigured && !supabaseReady) {
        setSyncFeedback(
          `当前为本地独立模式，${res.remainingCount} 条记录已安全保存在本机`
        );
      } else {
        setSyncFeedback(`仍有 ${res.remainingCount} 条待联网同步`);
      }
    } finally {
      setIsFlushing(false);
    }
  };

  const handleSyncOffline = async () => {
    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      if (isOfflineSimulated) {
        await syncOfflineMagazine();
        setSyncFeedback("离线内容已更新");
      } else {
        await refreshArticles();
        setSyncFeedback(
          workerConfigured ? "文章列表与离线缓存已刷新" : "离线内容已更新到本地缓存"
        );
      }
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSaveConnectionSettings = () => {
    updateAppSettings({
      workerUrl: draftWorkerUrl,
      aiProvider: draftAiProvider,
      aiBaseUrl: draftAiBaseUrl,
      aiApiKey: draftAiApiKey,
      aiModel: draftAiModel,
    });
    setWorkerTestResult(null);
    setSettingsSavedMsg("连接与 AI 设置已保存在本机");
    setTimeout(() => {
      setSettingsSavedMsg((curr) =>
        curr === "连接与 AI 设置已保存在本机" ? null : curr
      );
    }, 2400);
  };

  const handleResetConnectionSettings = () => {
    resetAppSettings();
    setWorkerTestResult(null);
    setSettingsSavedMsg("已恢复为默认独立模式");
    setTimeout(() => {
      setSettingsSavedMsg((curr) =>
        curr === "已恢复为默认独立模式" ? null : curr
      );
    }, 2400);
  };

  const handleTestWorker = async () => {
    setIsTestingWorker(true);
    setWorkerTestResult(null);
    try {
      const result = await testWorkerConnection(
        draftWorkerUrl.trim() || undefined
      );
      setWorkerTestResult(result);
    } finally {
      setIsTestingWorker(false);
    }
  };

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

  const currentTabMeta =
    NAV_TABS.find((t) => t.id === activeTab) ?? NAV_TABS[0];

  const hideMobileChrome =
    effectiveMode === "mobile" && activeTab === "read" && mobileInReader;

  const hasSyncAttention = isOfflineSimulated || pendingOutboxCount > 0;

  const connectionStatusLabel = workerConfigured
    ? "已配置个人服务"
    : supabaseReady
    ? "独立模式 · 云端同步就绪"
    : "本地独立模式";

  const renderSyncPopover = () => {
    if (!syncPopoverOpen) return null;

    return (
      <div
        ref={popoverRef}
        role="dialog"
        aria-label="同步与界面设置"
        data-testid="sync-settings-popover"
        className={`fixed z-50 w-80 max-w-[calc(100vw-1.5rem)] max-h-[82vh] overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-[var(--text-primary)] shadow-[var(--shadow-md)] space-y-3.5 ${
          effectiveMode === "desktop"
            ? "bottom-16 left-4"
            : "top-14 right-3"
        }`}
      >
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold">同步与设置</span>
          <button
            type="button"
            aria-label="关闭设置面板"
            onClick={() => setSyncPopoverOpen(false)}
            className="rounded-lg p-1 text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Offline Mode Switch */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            {isOfflineSimulated ? (
              <CloudOff className="w-4 h-4 text-[var(--highlight-ink)]" />
            ) : (
              <Cloud className="w-4 h-4 text-[var(--success)]" />
            )}
            <span>离线模式</span>
          </div>
          <button
            type="button"
            data-testid="offline-toggle"
            aria-pressed={isOfflineSimulated}
            onClick={() => setOfflineSimulated(!isOfflineSimulated)}
            className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
              isOfflineSimulated
                ? "bg-[var(--highlight-bg)] border-[var(--highlight-border)] text-[var(--highlight-ink)]"
                : "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {isOfflineSimulated ? "已开启" : "已关闭"}
          </button>
        </div>

        {/* Pending Outbox & Flush */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <span
            data-testid="outbox-badge"
            className="text-xs text-[var(--text-secondary)] tabular-nums"
          >
            待同步 {pendingOutboxCount} 条
          </span>
          <button
            type="button"
            data-testid="flush-outbox-btn"
            disabled={isOfflineSimulated || pendingOutboxCount === 0 || isFlushing}
            onClick={() => void handleFlushOutbox()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            <UploadCloud className="w-3.5 h-3.5" />
            立即同步
          </button>
        </div>

        {/* Offline Cache & Update */}
        <div className="flex items-center justify-between gap-2">
          <span
            data-testid="magazine-telemetry"
            className="text-xs text-[var(--text-tertiary)] tabular-nums"
          >
            缓存 {storageTelemetry.totalMB.toFixed(1)} MB ·{" "}
            {storageTelemetry.articleCount} 篇
          </span>
          <button
            type="button"
            data-testid="sync-magazine-btn"
            disabled={isSyncing}
            onClick={() => void handleSyncOffline()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--accent-soft)] hover:bg-[var(--accent-border)]/40 text-[var(--accent)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`}
            />
            更新离线内容
          </button>
        </div>

        {syncFeedback && (
          <p className="text-xs text-[var(--accent)] bg-[var(--accent-soft)] rounded-lg px-2.5 py-1.5">
            {syncFeedback}
          </p>
        )}

        {/* Collapsible Connection & AI Settings */}
        <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2.5">
          <button
            type="button"
            data-testid="connection-settings-toggle"
            aria-expanded={connectionPanelOpen}
            onClick={() => setConnectionPanelOpen((open) => !open)}
            className="w-full flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Server className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
              <span>连接与 AI 设置</span>
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
              <span>{aiConfigured ? "已配 AI" : "可选"}</span>
              {connectionPanelOpen ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </span>
          </button>

          {connectionPanelOpen && (
            <div
              data-testid="connection-settings-body"
              className="rounded-xl bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)] p-3 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">运行状态</span>
                <span
                  data-testid="connection-mode-badge"
                  className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  {connectionStatusLabel}
                </span>
              </div>

              {/* Optional Custom Worker URL */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                  个人服务地址（可选，留空独立运行）
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="url"
                    aria-label="自定义服务地址"
                    value={draftWorkerUrl}
                    onChange={(e) => setDraftWorkerUrl(e.target.value)}
                    placeholder="https://worker.example.com"
                    className="flex-1 min-w-0 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="test-worker-btn"
                    disabled={isTestingWorker}
                    onClick={() => void handleTestWorker()}
                    className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {isTestingWorker ? "测试中" : "测试连接"}
                  </button>
                </div>
                {workerTestResult && (
                  <p
                    data-testid="worker-test-result"
                    className={`text-[11px] rounded-lg px-2 py-1 ${
                      workerTestResult.ok
                        ? "bg-[var(--success-soft)] text-[var(--success)]"
                        : "bg-[var(--highlight-bg)] text-[var(--highlight-ink)]"
                    }`}
                  >
                    {workerTestResult.message}
                  </p>
                )}
              </div>

              {/* Optional Direct AI Provider (BYOK stored locally only) */}
              <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                  精讲 AI 引擎（密钥仅存本机）
                </label>
                <select
                  aria-label="AI 解析引擎"
                  value={draftAiProvider}
                  onChange={(e) =>
                    setDraftAiProvider(e.target.value as AiProviderKind)
                  }
                  className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="none">不使用（本地离线解析）</option>
                  <option value="gemini">Gemini</option>
                  <option value="openai">OpenAI 兼容接口</option>
                </select>

                {draftAiProvider !== "none" && (
                  <div className="space-y-2">
                    <input
                      type="password"
                      aria-label="AI 密钥"
                      value={draftAiApiKey}
                      onChange={(e) => setDraftAiApiKey(e.target.value)}
                      placeholder="输入 API Key（仅保存在本机）"
                      className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <input
                      type="url"
                      aria-label="AI 接口地址"
                      value={draftAiBaseUrl}
                      onChange={(e) => setDraftAiBaseUrl(e.target.value)}
                      placeholder={
                        draftAiProvider === "gemini"
                          ? "接口地址（可选，默认官方地址）"
                          : "接口地址（如 https://api.openai.com/v1）"
                      }
                      className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <input
                      type="text"
                      aria-label="AI 模型名称"
                      value={draftAiModel}
                      onChange={(e) => setDraftAiModel(e.target.value)}
                      placeholder={
                        draftAiProvider === "gemini"
                          ? "模型（可选，默认 gemini-2.5-flash）"
                          : "模型（可选，默认 gpt-4o-mini）"
                      }
                      className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleResetConnectionSettings}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] transition-colors cursor-pointer"
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  data-testid="save-app-settings-btn"
                  onClick={handleSaveConnectionSettings}
                  className="px-3 py-1 rounded-lg bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white text-[11px] font-medium transition-colors cursor-pointer"
                >
                  保存设置
                </button>
              </div>

              {settingsSavedMsg && (
                <p className="text-[11px] text-[var(--success)] bg-[var(--success-soft)] rounded-lg px-2 py-1">
                  {settingsSavedMsg}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Reading Theme */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <span className="text-xs text-[var(--text-secondary)]">阅读主题</span>
          <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setTheme("light")}
              aria-pressed={prefs.theme === "light"}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                prefs.theme === "light"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              }`}
            >
              浅色
            </button>
            <button
              type="button"
              onClick={() => setTheme("dark")}
              aria-pressed={prefs.theme === "dark"}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                prefs.theme === "dark"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              }`}
            >
              深色
            </button>
          </div>
        </div>

        {/* Viewport Override */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--text-secondary)]">界面视图</span>
          <div
            role="group"
            aria-label="界面视图切换"
            className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]"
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
                  className={`px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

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
          {/* Desktop Slim Left Navigation Rail (220px) */}
          <aside
            data-testid="app-shell-bar"
            aria-label="主导航栏"
            className="w-[220px] shrink-0 sticky top-0 h-screen flex flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-5"
          >
            <div className="space-y-5">
              {/* Brand */}
              <div className="px-2.5 flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-[var(--accent-solid)] text-white inline-flex items-center justify-center text-sm font-semibold shadow-[var(--shadow-xs)]">
                  语
                </span>
                <span className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                  语读
                </span>
              </div>

              {/* Primary Import Action */}
              <button
                type="button"
                data-testid="open-import-btn"
                onClick={() => setImportOpen(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white px-3 py-2.5 text-sm font-medium shadow-[var(--shadow-xs)] transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>导入文章</span>
              </button>

              {/* 4 Unified Primary Tabs */}
              <nav aria-label="主功能导航" className="space-y-1">
                {NAV_TABS.map(({ id, label, Icon }) => {
                  const active = activeTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`nav-tab-${id}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => handleSelectTab(id)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-semibold"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/60 hover:text-[var(--text-primary)] font-medium"
                      }`}
                    >
                      <Icon
                        className={`w-[18px] h-[18px] shrink-0 ${
                          active
                            ? "text-[var(--accent)]"
                            : "text-[var(--text-tertiary)]"
                        }`}
                      />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Quiet Bottom Utility Footer */}
            <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-1.5">
              <button
                type="button"
                data-testid="sync-settings-btn"
                aria-expanded={syncPopoverOpen}
                aria-label="同步与设置"
                onClick={() => setSyncPopoverOpen((v) => !v)}
                className="flex-1 min-w-0 inline-flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isOfflineSimulated
                      ? "bg-[var(--highlight-ink)]"
                      : pendingOutboxCount > 0
                      ? "bg-[var(--accent)]"
                      : "bg-[var(--success)]"
                  }`}
                />
                <span className="truncate">
                  {isOfflineSimulated
                    ? "离线模式"
                    : pendingOutboxCount > 0
                    ? `待同步 ${pendingOutboxCount}`
                    : "已同步"}
                </span>
              </button>

              <button
                type="button"
                data-testid="theme-toggle-btn"
                aria-label={
                  prefs.theme === "light" ? "切换深色主题" : "切换浅色主题"
                }
                onClick={toggleTheme}
                className="p-2 rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                {prefs.theme === "light" ? (
                  <Moon className="w-4 h-4" />
                ) : (
                  <Sun className="w-4 h-4" />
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
          {/* Minimal 52px Mobile Top Bar (hidden when reading an article full-screen) */}
          {!hideMobileChrome && (
            <header
              data-testid="app-shell-bar"
              className="sticky top-0 z-30 h-[52px] safe-top border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/92 backdrop-blur-md px-4 flex items-center justify-between"
            >
              <div className="flex items-center gap-2">
                <span className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)]">
                  {currentTabMeta.title}
                </span>
              </div>

              <div className="flex items-center gap-1">
                {activeTab === "read" && (
                  <button
                    type="button"
                    data-testid="open-import-btn"
                    aria-label="导入文章"
                    onClick={() => setImportOpen(true)}
                    className="w-9 h-9 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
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
                  className="relative w-9 h-9 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  {isOfflineSimulated ? (
                    <CloudOff className="w-[18px] h-[18px] text-[var(--highlight-ink)]" />
                  ) : (
                    <Cloud className="w-[18px] h-[18px]" />
                  )}
                  {hasSyncAttention && (
                    <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[var(--highlight-ink)]" />
                  )}
                </button>
              </div>
            </header>
          )}

          {/* Mobile Main Content */}
          <main
            className={`flex-1 min-w-0 ${
              hideMobileChrome ? "" : "pb-20"
            }`}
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

      {/* Sync & Settings Popover */}
      {renderSyncPopover()}

      {/* On-Demand Article Import Modal */}
      <IngestionModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImported}
      />
    </div>
  );
}
