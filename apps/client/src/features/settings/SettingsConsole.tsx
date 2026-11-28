import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Play,
  Radio,
  RefreshCw,
  Server,
  Sparkles,
  Type,
  UploadCloud,
  Volume2,
  X,
} from "lucide-react";
import type { WorkerStatusResponse } from "@polyglot-intel/contracts";
import { registerAndroidBackHandler } from "@/features/reader/wordLookupHelper";
import * as api from "@/lib/api";
import {
  testWorkerConnection,
  useAppSettings,
  type AiProviderKind,
  type WorkerConnectionTestResult,
} from "@/lib/appSettings";
import { isSupabaseConfigured } from "@/lib/supabase";
import {
  useReadingPrefs,
  type FuriganaMode,
  type ReaderFontFamily,
  type ReaderFontSize,
  type ReaderMeasure,
  type ReadingLayer,
  type ReadingTheme,
} from "@/lib/theme";
import { useAppStore, type ViewModeOverride } from "@/store/useAppStore";

export interface SettingsConsoleProps {
  open: boolean;
  onClose: () => void;
  effectiveMode?: "mobile" | "desktop";
  mode?: "mobile" | "desktop";
}

function detectMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > 0 && window.innerWidth < 768;
}

const VIEW_MODES: Array<{ id: ViewModeOverride; label: string }> = [
  { id: "auto", label: "自动" },
  { id: "mobile", label: "移动" },
  { id: "desktop", label: "桌面" },
];

const THEME_OPTIONS: Array<{
  id: ReadingTheme;
  label: string;
  swatch: string;
  ring: string;
}> = [
  { id: "paper", label: "宣纸", swatch: "#F7F4EE", ring: "#CEC5B6" },
  { id: "sepia", label: "暖羊皮 Sepia", swatch: "#F3E9D2", ring: "#CBB896" },
  { id: "ink", label: "纯白", swatch: "#FFFFFF", ring: "#D4D4D8" },
  { id: "night", label: "暗夜", swatch: "#121316", ring: "#3C404C" },
];

const READING_LAYER_OPTIONS: Array<{ id: ReadingLayer; label: string }> = [
  { id: "immersion", label: "L0 纯净" },
  { id: "bilingual", label: "L1 双语" },
];

const AUDIO_RATE_OPTIONS = [0.75, 1.0, 1.25, 1.5] as const;

const FONT_SIZE_OPTIONS: Array<{ id: ReaderFontSize; label: string }> = [
  { id: "sm", label: "小" },
  { id: "md", label: "中" },
  { id: "lg", label: "大" },
];

const FONT_FAMILY_OPTIONS: Array<{ id: ReaderFontFamily; label: string }> = [
  { id: "serif", label: "衬线体" },
  { id: "sans", label: "无衬线" },
];

const MEASURE_OPTIONS: Array<{ id: ReaderMeasure; label: string }> = [
  { id: "narrow", label: "窄栏" },
  { id: "standard", label: "标准 65ch" },
  { id: "wide", label: "宽栏" },
];

const FURIGANA_OPTIONS: Array<{ id: FuriganaMode; label: string }> = [
  { id: "auto", label: "智能" },
  { id: "show", label: "常显" },
  { id: "hide", label: "隐藏" },
];

interface ModelOptionItem {
  id: string;
  label: string;
  provider?: string;
}

const CUSTOM_MODEL_SENTINEL = "__custom__";

const DEFAULT_SLOT_MODEL_CATALOG: Record<string, ModelOptionItem[]> = {
  fast: [
    { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", provider: "antigravity" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", provider: "antigravity" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (API)", provider: "gemini_api" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (API)", provider: "gemini_api" },
    { id: "gpt-4o-mini", label: "GPT-4o mini (OpenAI 兼容)", provider: "openai_compat" },
    { id: "gpt-4o", label: "GPT-4o (OpenAI 兼容)", provider: "openai_compat" },
    { id: "deepseek-chat", label: "DeepSeek Chat (OpenAI 兼容)", provider: "openai_compat" },
    { id: "deepseek-reasoner", label: "DeepSeek Reasoner (OpenAI 兼容)", provider: "openai_compat" },
  ],
  batch: [
    { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", provider: "antigravity" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", provider: "antigravity" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (API)", provider: "gemini_api" },
    { id: "gpt-4o-mini", label: "GPT-4o mini (OpenAI 兼容)", provider: "openai_compat" },
    { id: "gpt-4o", label: "GPT-4o (OpenAI 兼容)", provider: "openai_compat" },
    { id: "deepseek-chat", label: "DeepSeek Chat (OpenAI 兼容)", provider: "openai_compat" },
  ],
  deep: [
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", provider: "antigravity" },
    { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", provider: "antigravity" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (API)", provider: "gemini_api" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (API)", provider: "gemini_api" },
    { id: "gpt-4o", label: "GPT-4o (OpenAI 兼容)", provider: "openai_compat" },
    { id: "deepseek-reasoner", label: "DeepSeek Reasoner (OpenAI 兼容)", provider: "openai_compat" },
    { id: "deepseek-chat", label: "DeepSeek Chat (OpenAI 兼容)", provider: "openai_compat" },
  ],
  tts: [
    { id: "gemini-3.8-flash-tts", label: "Gemini 3.8 Flash TTS", provider: "gemini_api" },
    { id: "gemini-2.5-flash-preview-tts", label: "Gemini 2.5 Flash TTS", provider: "gemini_api" },
    { id: "edge-tts", label: "Edge TTS（免费兜底）", provider: "edge_tts" },
  ],
  transcribe: [
    { id: "gemini-3.5-transcribe", label: "Gemini 3.5 Transcribe", provider: "gemini_api" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash 语音", provider: "gemini_api" },
    { id: "whisper-1", label: "Whisper-1 (OpenAI 兼容)", provider: "openai_compat" },
  ],
};

const BYOK_MODEL_PRESETS: Record<Exclude<AiProviderKind, "none">, ModelOptionItem[]> = {
  gemini: [
    { id: "gemini-2.5-flash", label: "gemini-2.5-flash（默认推荐）" },
    { id: "gemini-2.5-pro", label: "gemini-2.5-pro" },
    { id: "gemini-3.5-flash", label: "gemini-3.5-flash" },
    { id: "gemini-4-hydrogen", label: "gemini-4-hydrogen" },
  ],
  openai: [
    { id: "gpt-4o-mini", label: "gpt-4o-mini（默认推荐）" },
    { id: "gpt-4o", label: "gpt-4o" },
    { id: "deepseek-chat", label: "deepseek-chat" },
    { id: "deepseek-reasoner", label: "deepseek-reasoner" },
  ],
};

const MODEL_ROUTE_SLOTS: Array<{
  slot: string;
  label: string;
  defaultModel: string;
  note: string;
}> = [
  {
    slot: "fast",
    label: "速查 / 实时翻译",
    defaultModel: "gemini-3.5-flash",
    note: "15s 超时 · 自由切换",
  },
  {
    slot: "batch",
    label: "每日筛选 / 导读",
    defaultModel: "gemini-3.5-flash",
    note: "60s 超时 · 自由切换",
  },
  {
    slot: "deep",
    label: "深度精析 / 图表视觉",
    defaultModel: "gemini-4-hydrogen",
    note: "60-120s · 自由切换",
  },
  {
    slot: "tts",
    label: "三语朗读 / 点火音频",
    defaultModel: "gemini-3.8-flash-tts",
    note: "整篇音色一致",
  },
  {
    slot: "transcribe",
    label: "10秒语音转写",
    defaultModel: "gemini-3.5-transcribe",
    note: "自动回传解析",
  },
];

export function SettingsConsole({
  open,
  onClose,
  effectiveMode,
  mode,
}: SettingsConsoleProps) {
  const viewModeOverride = useAppStore((s) => s.viewModeOverride);
  const setViewModeOverride = useAppStore((s) => s.setViewModeOverride);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const setOfflineSimulated = useAppStore((s) => s.setOfflineSimulated);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const flushOutbox = useAppStore((s) => s.flushOutbox);
  const storageTelemetry = useAppStore((s) => s.storageTelemetry);
  const syncOfflineMagazine = useAppStore((s) => s.syncOfflineMagazine);
  const refreshArticles = useAppStore((s) => s.refreshArticles);
  const playbackRate = useAppStore((s) => s.playbackRate);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);

  const {
    prefs,
    setTheme,
    setFontSize,
    setFontFamily,
    setMeasure,
    setFuriganaMode,
    setReadingLayer,
  } = useReadingPrefs();

  const {
    settings: appSettings,
    updateSettings: updateAppSettings,
    resetSettings: resetAppSettings,
    workerConfigured,
    aiConfigured,
  } = useAppSettings();

  const supabaseReady = isSupabaseConfigured();

  const [autoMobile, setAutoMobile] = useState<boolean>(() =>
    detectMobileViewport()
  );

  useEffect(() => {
    if (typeof window === "undefined" || mode || effectiveMode) return;
    const onResize = () => setAutoMobile(detectMobileViewport());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [mode, effectiveMode]);

  const resolvedMode: "mobile" | "desktop" =
    mode ?? effectiveMode ?? (autoMobile ? "mobile" : "desktop");
  const isDesktop = resolvedMode === "desktop";

  const [connectionPanelOpen, setConnectionPanelOpen] = useState(false);
  const [pcAdminOpen, setPcAdminOpen] = useState(true);
  const [isFlushing, setIsFlushing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  const [draftWorkerUrl, setDraftWorkerUrl] = useState(appSettings.workerUrl);
  const [draftWorkerBearerToken, setDraftWorkerBearerToken] = useState(
    appSettings.workerBearerToken ?? ""
  );
  const [showWorkerBearerToken, setShowWorkerBearerToken] = useState(false);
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

  // Live Worker AI Routing, Nodes, Jobs & Private Podcast RSS state (desktop admin only)
  const [slotModels, setSlotModels] = useState<Record<string, string>>({
    fast: "gemini-3.5-flash",
    batch: "gemini-3.5-flash",
    deep: "gemini-4-hydrogen",
    tts: "gemini-3.8-flash-tts",
    transcribe: "gemini-3.5-transcribe",
  });
  const [slotProviders, setSlotProviders] = useState<Record<string, string>>({
    fast: "antigravity",
    batch: "antigravity",
    deep: "antigravity",
    tts: "gemini_api",
    transcribe: "gemini_api",
  });
  const [discoveredCatalog, setDiscoveredCatalog] = useState<
    Record<string, ModelOptionItem[]>
  >(DEFAULT_SLOT_MODEL_CATALOG);
  const [customSlotMode, setCustomSlotMode] = useState<Record<string, boolean>>({});
  const [customByokModelMode, setCustomByokModelMode] = useState<boolean>(false);
  const [workerOpenAiBaseUrl, setWorkerOpenAiBaseUrl] = useState("");
  const [approveOpenAiBaseUrl, setApproveOpenAiBaseUrl] = useState(false);
  const [isSavingRoutes, setIsSavingRoutes] = useState(false);
  const [routeSaveFeedback, setRouteSaveFeedback] = useState<string | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatusResponse | null>(null);
  const [dailyJobMessage, setDailyJobMessage] = useState<string | null>(null);
  const [isTriggeringDaily, setIsTriggeringDaily] = useState(false);
  const [podcastInfo, setPodcastInfo] = useState<{
    feed_url: string;
    token_preview: string;
  } | null>(null);
  const [podcastCopied, setPodcastCopied] = useState(false);
  const [isRotatingPodcast, setIsRotatingPodcast] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraftWorkerUrl(appSettings.workerUrl);
    setDraftWorkerBearerToken(appSettings.workerBearerToken ?? "");
    setDraftAiProvider(appSettings.aiProvider);
    setDraftAiBaseUrl(appSettings.aiBaseUrl);
    setDraftAiApiKey(appSettings.aiApiKey);
    setDraftAiModel(appSettings.aiModel);
  }, [appSettings]);

  // Fetch live Worker AI config, discovered models, node status & podcast URL ONLY on desktop when open & connected
  useEffect(() => {
    if (!open || !isDesktop || !workerConfigured || isOfflineSimulated) return;
    let cancelled = false;

    void Promise.allSettled([
      api.fetchWorkerAiConfig(),
      api.fetchWorkerModels(),
      api.fetchWorkerStatus(),
      api.fetchWorkerPodcastUrl(),
    ]).then(([cfgRes, modRes, statusRes, podRes]) => {
      if (cancelled) return;
      if (cfgRes.status === "fulfilled" && cfgRes.value) {
        const routing = (cfgRes.value.routing ?? cfgRes.value.routes) as
          | Record<string, { model?: string; provider?: string }>
          | undefined;
        if (routing && typeof routing === "object") {
          setSlotModels((prev) => {
            const next = { ...prev };
            for (const slot of ["fast", "batch", "deep", "tts", "transcribe"]) {
              const m = routing[slot]?.model;
              if (typeof m === "string" && m.trim()) next[slot] = m.trim();
            }
            return next;
          });
          setSlotProviders((prev) => {
            const next = { ...prev };
            for (const slot of ["fast", "batch", "deep", "tts", "transcribe"]) {
              const p = routing[slot]?.provider;
              if (typeof p === "string" && p.trim()) next[slot] = p.trim();
            }
            return next;
          });
          const oaiUrl = (routing as { openai_compat_base_url?: string })
            .openai_compat_base_url;
          if (typeof oaiUrl === "string" && oaiUrl.trim()) {
            setWorkerOpenAiBaseUrl(oaiUrl.trim());
          }
        }
      }
      if (modRes.status === "fulfilled" && modRes.value) {
        const nextCatalog: Record<string, ModelOptionItem[]> = {
          fast: [...DEFAULT_SLOT_MODEL_CATALOG.fast],
          batch: [...DEFAULT_SLOT_MODEL_CATALOG.batch],
          deep: [...DEFAULT_SLOT_MODEL_CATALOG.deep],
          tts: [...DEFAULT_SLOT_MODEL_CATALOG.tts],
          transcribe: [...DEFAULT_SLOT_MODEL_CATALOG.transcribe],
        };
        const appendUnique = (slot: string, item: ModelOptionItem) => {
          const list = nextCatalog[slot];
          if (!list) return;
          if (!list.some((existing) => existing.id === item.id)) {
            list.push(item);
          }
        };
        const providers = modRes.value.providers as
          | Record<
              string,
              Array<{ id?: string; label?: string; slots?: string[] }>
            >
          | undefined;
        if (providers && typeof providers === "object") {
          for (const [providerKey, entries] of Object.entries(providers)) {
            if (!Array.isArray(entries)) continue;
            for (const entry of entries) {
              const id = typeof entry?.id === "string" ? entry.id.trim() : "";
              if (!id) continue;
              const label =
                typeof entry?.label === "string" && entry.label.trim()
                  ? entry.label.trim()
                  : id;
              const slots =
                Array.isArray(entry?.slots) && entry.slots.length > 0
                  ? entry.slots
                  : ["fast", "batch", "deep"];
              for (const s of slots) {
                appendUnique(s, { id, label, provider: providerKey });
              }
            }
          }
        }
        const custom = modRes.value.custom_models;
        if (Array.isArray(custom)) {
          for (const m of custom) {
            if (typeof m === "string" && m.trim()) {
              const id = m.trim();
              for (const s of ["fast", "batch", "deep", "tts", "transcribe"]) {
                appendUnique(s, { id, label: `${id}（自定义）` });
              }
            }
          }
        }
        setDiscoveredCatalog(nextCatalog);
      }
      if (statusRes.status === "fulfilled" && statusRes.value) {
        setWorkerStatus(statusRes.value);
      }
      if (podRes.status === "fulfilled" && podRes.value?.feed_url) {
        setPodcastInfo({
          feed_url: podRes.value.feed_url,
          token_preview: podRes.value.token_preview,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open, isDesktop, workerConfigured, isOfflineSimulated]);

  // Register Android back handler + Escape + outside click
  useEffect(() => {
    if (!open) return;

    const unregisterBack = registerAndroidBackHandler(() => {
      onClose();
      return true;
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (dialogRef.current?.contains(target)) return;
      if (target.closest('[data-testid="sync-settings-btn"]')) return;
      onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      unregisterBack();
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const connectionStatusLabel = workerConfigured
    ? "已配置 PC Worker"
    : supabaseReady
    ? "云端离线同步模式"
    : "本地独立模式";

  const targetNodeLabel = workerStatus?.display_name
    ? workerStatus.display_name
    : workerConfigured
    ? "已连接 PC Worker"
    : "本机设备";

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
    updateAppSettings(
      isDesktop
        ? {
            workerUrl: draftWorkerUrl,
            workerBearerToken: draftWorkerBearerToken,
            aiProvider: draftAiProvider,
            aiBaseUrl: draftAiBaseUrl,
            aiApiKey: draftAiApiKey,
            aiModel: draftAiModel,
          }
        : {
            workerUrl: draftWorkerUrl,
            workerBearerToken: draftWorkerBearerToken,
          }
    );
    setWorkerTestResult(null);
    setSettingsSavedMsg("连接设置已保存在本机");
    setTimeout(() => {
      setSettingsSavedMsg((curr) =>
        curr === "连接设置已保存在本机" ? null : curr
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

  const handleSaveWorkerAiRoutes = async () => {
    if (!workerConfigured || isOfflineSimulated) {
      setRouteSaveFeedback("请先连接 PC Worker 后再写入路由配置。");
      return;
    }
    setIsSavingRoutes(true);
    setRouteSaveFeedback(null);
    try {
      const routing: Record<string, unknown> = Object.fromEntries(
        Object.entries(slotModels).map(([slot, model]) => [
          slot,
          {
            provider: slotProviders[slot] ?? "antigravity",
            model: model.trim(),
          },
        ])
      );
      if (workerOpenAiBaseUrl.trim()) {
        routing.openai_compat_base_url = workerOpenAiBaseUrl.trim();
      }
      const payload: Record<string, unknown> = {
        routing,
        approve_openai_base_url: approveOpenAiBaseUrl,
      };
      await api.updateWorkerAiConfig(payload);
      setRouteSaveFeedback("5 个模型路由槽位已更新到 PC Worker");
    } catch (err) {
      setRouteSaveFeedback(
        err instanceof Error ? err.message : "保存模型路由失败"
      );
    } finally {
      setIsSavingRoutes(false);
    }
  };

  const handleTriggerDailyPipeline = async () => {
    if (!workerConfigured || isOfflineSimulated) return;
    setIsTriggeringDaily(true);
    setDailyJobMessage(null);
    try {
      const accepted = await api.triggerDailyPipeline();
      setDailyJobMessage(
        accepted.already_running
          ? `今日采集已在运行中 (${accepted.job_id.slice(0, 8)})`
          : `已启动今日采集任务 (${accepted.job_id.slice(0, 8)})`
      );
      const refreshed = await api.fetchWorkerStatus().catch(() => null);
      if (refreshed) setWorkerStatus(refreshed);
    } catch (err) {
      setDailyJobMessage(
        err instanceof Error ? err.message : "触发今日采集失败"
      );
    } finally {
      setIsTriggeringDaily(false);
    }
  };

  const handleCopyPodcastUrl = async () => {
    if (!podcastInfo?.feed_url) return;
    try {
      await navigator.clipboard?.writeText(podcastInfo.feed_url);
      setPodcastCopied(true);
      setTimeout(() => setPodcastCopied(false), 2000);
    } catch {
      setPodcastCopied(false);
    }
  };

  const handleRotatePodcastToken = async () => {
    if (!workerConfigured || isOfflineSimulated) return;
    setIsRotatingPodcast(true);
    try {
      const res = await api.rotateWorkerPodcastToken();
      setPodcastInfo({
        feed_url: res.feed_url,
        token_preview: res.token_preview,
      });
    } finally {
      setIsRotatingPodcast(false);
    }
  };

  const renderBearerTokenField = () => (
    <div className="space-y-1.5">
      <label
        htmlFor="worker-bearer-token-field"
        className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]"
      >
        <KeyRound className="w-3 h-3 text-[var(--text-tertiary)]" />
        <span>Worker 访问令牌（Bearer Token，可选）</span>
      </label>
      <div className="flex items-center gap-1.5">
        <input
          id="worker-bearer-token-field"
          type={showWorkerBearerToken ? "text" : "password"}
          aria-label="Worker 访问令牌"
          data-testid="worker-bearer-token-input"
          autoComplete="off"
          value={draftWorkerBearerToken}
          onChange={(e) => setDraftWorkerBearerToken(e.target.value)}
          placeholder="Tailscale HTTPS 远程连接时填写"
          className="flex-1 min-w-0 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
        />
        <button
          type="button"
          data-testid="toggle-worker-token-visibility"
          aria-label={showWorkerBearerToken ? "隐藏访问令牌" : "显示访问令牌"}
          onClick={() => setShowWorkerBearerToken((v) => !v)}
          className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          {showWorkerBearerToken ? (
            <EyeOff className="w-3.5 h-3.5" />
          ) : (
            <Eye className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
      <p className="text-[10px] text-[var(--text-tertiary)] leading-relaxed">
        仅保存在本机浏览器/设备中，访问非本机 PC Worker 时自动附带 Authorization Header。
      </p>
    </div>
  );

  return (
    <div
      className={`fixed inset-0 z-[60] bg-[var(--bg-overlay)] flex ${
        isDesktop ? "items-center justify-center p-4" : "items-end justify-center"
      }`}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="同步与界面设置"
        data-testid="sync-settings-popover"
        data-settings-mode={resolvedMode}
        className={`flex flex-col border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-md)] overflow-hidden ${
          isDesktop
            ? "w-[min(92vw,780px)] max-h-[min(88vh,680px)] rounded-2xl"
            : "w-full max-h-[90vh] rounded-t-3xl safe-bottom"
        }`}
      >
        {/* Top Modal / Sheet Bar */}
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-[15px] font-semibold tracking-tight">
              {isDesktop ? "设置与控制台" : "阅读与同步设置"}
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isOfflineSimulated
                    ? "bg-[var(--highlight-ink)]"
                    : "bg-[var(--success)]"
                }`}
              />
              {connectionStatusLabel}
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭设置面板"
            onClick={onClose}
            className="w-9 h-9 rounded-xl inline-flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Responsive Settings Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          <div
            className={`grid grid-cols-1 ${
              isDesktop ? "md:grid-cols-2" : ""
            } gap-4`}
          >
            {/* Section 1: Reading Appearance, Typography & Audio Defaults */}
            <section
              aria-label="阅读外观与偏好"
              data-testid="settings-section-appearance"
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 space-y-3.5"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <Type className="w-4 h-4 text-[var(--accent)]" />
                <span>阅读外观与排印</span>
              </div>

              {/* 4 Tactile Book Themes (paper, sepia, ink, night) */}
              <div className="space-y-1.5">
                <span className="block text-[11px] text-[var(--text-secondary)]">
                  书刊护眼主题
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {THEME_OPTIONS.map((opt) => {
                    const active = prefs.theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`console-theme-${opt.id}`}
                        aria-pressed={active}
                        onClick={() => setTheme(opt.id)}
                        className={`flex items-center justify-center gap-1.5 min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                          active
                            ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]"
                            : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <span
                          className="w-3.5 h-3.5 rounded-full shrink-0 border"
                          style={{
                            backgroundColor: opt.swatch,
                            borderColor: opt.ring,
                          }}
                        />
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Default Reading Layer (L0 纯净 / L1 双语) */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  默认阅读层级
                </span>
                <div
                  role="group"
                  aria-label="默认阅读层级"
                  className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]"
                >
                  {READING_LAYER_OPTIONS.map((opt) => {
                    const active =
                      prefs.readingLayer === opt.id ||
                      (opt.id === "immersion" &&
                        prefs.readingLayer !== "bilingual");
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`console-reading-layer-${opt.id}`}
                        aria-pressed={active}
                        onClick={() => setReadingLayer(opt.id)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                            : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Font Family & Font Size */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <span className="block text-[11px] text-[var(--text-secondary)]">
                    正文字体
                  </span>
                  <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    {FONT_FAMILY_OPTIONS.map((opt) => {
                      const active = prefs.fontFamily === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setFontFamily(opt.id)}
                          className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] text-[var(--text-secondary)]">
                    字号
                  </span>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    {FONT_SIZE_OPTIONS.map((opt) => {
                      const active = prefs.fontSize === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setFontSize(opt.id)}
                          className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Measure & Furigana */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <span className="block text-[11px] text-[var(--text-secondary)]">
                    版心栏宽
                  </span>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    {MEASURE_OPTIONS.map((opt) => {
                      const active = prefs.measure === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setMeasure(opt.id)}
                          className={`py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label.split(" ")[0]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] text-[var(--text-secondary)]">
                    日语假名
                  </span>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    {FURIGANA_OPTIONS.map((opt) => {
                      const active = prefs.furiganaMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setFuriganaMode(opt.id)}
                          className={`py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Audio Default Playback Speed */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <Volume2 className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                  默认朗读语速
                </span>
                <div
                  role="group"
                  aria-label="默认朗读语速"
                  className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] tabular-nums"
                >
                  {AUDIO_RATE_OPTIONS.map((rate) => {
                    const active = Math.abs(playbackRate - rate) < 0.05;
                    return (
                      <button
                        key={rate}
                        type="button"
                        data-testid={`console-audio-rate-${rate}`}
                        aria-pressed={active}
                        onClick={() => void setPlaybackRate(rate)}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          active
                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                            : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {rate === 1 ? "1x" : `${rate}x`}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Viewport Mode Override */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <span className="text-xs text-[var(--text-secondary)]">
                  界面视图
                </span>
                <div
                  role="group"
                  aria-label="界面视图切换"
                  className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]"
                >
                  {VIEW_MODES.map((m) => {
                    const active = viewModeOverride === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={`view-mode-${m.id}`}
                        aria-pressed={active}
                        onClick={() => setViewModeOverride(m.id)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                            : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Section 2: Offline Cache & Sync (+ Private Podcast RSS on Desktop only) */}
            <section
              aria-label={isDesktop ? "播客 RSS 与离线缓存" : "离线缓存与同步"}
              data-testid="settings-section-sync"
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <Radio className="w-4 h-4 text-[var(--accent)]" />
                <span>{isDesktop ? "离线缓存与播客同步" : "离线缓存与云端同步"}</span>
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
                  className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                    isOfflineSimulated
                      ? "bg-[var(--highlight-bg)] border-[var(--highlight-border)] text-[var(--highlight-ink)]"
                      : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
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
                  disabled={
                    isOfflineSimulated || pendingOutboxCount === 0 || isFlushing
                  }
                  onClick={() => void handleFlushOutbox()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  立即同步
                </button>
              </div>

              {/* Offline Cache Telemetry & Manual Pull */}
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
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent-soft)] hover:bg-[var(--accent-border)]/40 text-[var(--accent)] disabled:opacity-50 transition-colors cursor-pointer"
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

              {/* Mobile: Collapsed Advanced PC Worker Connection & Token + PC-only notice */}
              {!isDesktop && (
                <div
                  data-testid="mobile-worker-connection-section"
                  className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5"
                >
                  <button
                    type="button"
                    data-testid="connection-settings-toggle"
                    aria-expanded={connectionPanelOpen}
                    onClick={() => setConnectionPanelOpen((prev) => !prev)}
                    className="w-full flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Server className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                      <span>高级：PC Worker 连接与 Token</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
                      <span>{workerConfigured ? "已配置" : "可选"}</span>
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
                      className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 space-y-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-tertiary)]">
                          连接状态
                        </span>
                        <span
                          data-testid="connection-mode-badge"
                          className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                          {connectionStatusLabel}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                          PC Worker 服务地址（可选，如 Tailscale Serve HTTPS）
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="url"
                            aria-label="自定义服务地址"
                            value={draftWorkerUrl}
                            onChange={(e) => setDraftWorkerUrl(e.target.value)}
                            placeholder="https://your-pc.tailnet.ts.net"
                            className="flex-1 min-w-0 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                          <button
                            type="button"
                            data-testid="test-worker-btn"
                            disabled={isTestingWorker}
                            onClick={() => void handleTestWorker()}
                            className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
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

                      {renderBearerTokenField()}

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

                  <p
                    data-testid="mobile-pc-admin-notice"
                    className="text-[11px] leading-relaxed text-[var(--text-tertiary)] bg-[var(--bg-surface)]/75 border border-[var(--border-subtle)] rounded-xl px-3 py-2"
                  >
                    AI 模型路由、BYOK 密钥、节点调度与私有播客令牌管理仅在桌面端「PC 运维配置」中提供；移动端保持轻量阅读与云端离线同步。
                  </p>
                </div>
              )}

              {/* Desktop Only: Private Podcast RSS Info & Live Token Controls */}
              {isDesktop && (
                <div
                  data-testid="desktop-podcast-rss-section"
                  className="pt-2 border-t border-[var(--border-subtle)] space-y-2"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[var(--text-secondary)]">
                      私有播客 RSS（近 72h 音频）
                    </span>
                    <span className="text-[var(--text-tertiary)]">
                      独立公开桶隔离
                    </span>
                  </div>
                  {podcastInfo ? (
                    <div className="space-y-1.5">
                      <div
                        data-testid="podcast-feed-url"
                        className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--text-secondary)] truncate"
                      >
                        {podcastInfo.feed_url}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="copy-podcast-url-btn"
                          onClick={() => void handleCopyPodcastUrl()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium cursor-pointer"
                        >
                          {podcastCopied ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{podcastCopied ? "已复制" : "复制订阅链接"}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="rotate-podcast-token-btn"
                          disabled={isRotatingPodcast}
                          onClick={() => void handleRotatePodcastToken()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${isRotatingPodcast ? "animate-spin" : ""}`}
                          />
                          <span>轮换私有令牌</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                      连接 PC Worker 后可一键复制或轮换专属订阅链接，支持 Apple
                      Podcasts / Pocket Casts 通勤订阅。
                    </p>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Desktop Only: PC Admin Configuration (5-slot AI routing, BYOK, Compute Nodes) */}
          {isDesktop && (
            <div className="space-y-3">
              <button
                type="button"
                data-testid="pc-admin-section-toggle"
                aria-expanded={pcAdminOpen}
                onClick={() => setPcAdminOpen((v) => !v)}
                className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>PC 运维配置（AI 路由 · 节点调度 · BYOK）</span>
                </span>
                {pcAdminOpen ? (
                  <ChevronDown className="w-4 h-4 text-[var(--text-tertiary)]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)]" />
                )}
              </button>

              {pcAdminOpen && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Section 3: AI Model Routing & Collapsible Local Connection Settings */}
                  <section
                    aria-label="AI 模型路由与连接设置"
                    data-testid="settings-section-ai"
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                        <Sparkles className="w-4 h-4 text-[var(--accent)]" />
                        <span>AI 模型路由</span>
                      </div>
                      <span
                        data-testid="key-target-node-badge"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)]" />
                        密钥写入：{targetNodeLabel}
                      </span>
                    </div>

                    {/* 5 Purpose Slots */}
                    <div className="space-y-1.5">
                      {MODEL_ROUTE_SLOTS.map((item) => {
                        const options =
                          discoveredCatalog[item.slot] ??
                          DEFAULT_SLOT_MODEL_CATALOG[item.slot] ??
                          [];
                        const currentVal = slotModels[item.slot] ?? item.defaultModel;
                        const inPresetList = options.some(
                          (opt) => opt.id === currentVal
                        );
                        const isCustom =
                          Boolean(customSlotMode[item.slot]) || !inPresetList;
                        return (
                          <div
                            key={item.slot}
                            className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text-primary)] truncate">
                                  {item.label}
                                </div>
                                <div className="text-[10px] text-[var(--text-tertiary)]">
                                  {item.note}
                                </div>
                              </div>
                              <select
                                aria-label={`${item.label}模型`}
                                data-testid={`ai-slot-input-${item.slot}`}
                                value={isCustom ? CUSTOM_MODEL_SENTINEL : currentVal}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val === CUSTOM_MODEL_SENTINEL) {
                                    setCustomSlotMode((prev) => ({
                                      ...prev,
                                      [item.slot]: true,
                                    }));
                                    return;
                                  }
                                  setCustomSlotMode((prev) => ({
                                    ...prev,
                                    [item.slot]: false,
                                  }));
                                  setSlotModels((prev) => ({
                                    ...prev,
                                    [item.slot]: val,
                                  }));
                                  const matched = options.find(
                                    (opt) => opt.id === val
                                  );
                                  if (matched?.provider) {
                                    setSlotProviders((prev) => ({
                                      ...prev,
                                      [item.slot]: matched.provider!,
                                    }));
                                  }
                                }}
                                className="w-[162px] shrink-0 font-mono text-[10px] px-2 py-1.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                              >
                                {options.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                                <option value={CUSTOM_MODEL_SENTINEL}>
                                  自定义模型 ID...
                                </option>
                              </select>
                            </div>
                            {isCustom && (
                              <input
                                type="text"
                                aria-label={`${item.label}自定义模型 ID`}
                                data-testid={`ai-slot-custom-input-${item.slot}`}
                                value={currentVal}
                                onChange={(e) =>
                                  setSlotModels((prev) => ({
                                    ...prev,
                                    [item.slot]: e.target.value,
                                  }))
                                }
                                placeholder="输入任意自定义模型 ID"
                                className="w-full font-mono text-[10px] px-2 py-1 rounded-md bg-[var(--bg-canvas)] border border-[var(--accent-border)] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                              />
                            )}
                          </div>
                        );
                      })}

                      {workerConfigured && !isOfflineSimulated && (
                        <div className="pt-1 space-y-2">
                          <input
                            type="url"
                            aria-label="节点 OpenAI 兼容地址"
                            value={workerOpenAiBaseUrl}
                            onChange={(e) => setWorkerOpenAiBaseUrl(e.target.value)}
                            placeholder="可选：节点级 OpenAI 兼容 base_url"
                            className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                          {workerOpenAiBaseUrl.trim() && (
                            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={approveOpenAiBaseUrl}
                                onChange={(e) =>
                                  setApproveOpenAiBaseUrl(e.target.checked)
                                }
                              />
                              <span>我确认将此接口加入本机可信地址白名单</span>
                            </label>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            {routeSaveFeedback ? (
                              <span className="text-[11px] text-[var(--accent)] truncate">
                                {routeSaveFeedback}
                              </span>
                            ) : (
                              <span className="text-[10px] text-[var(--text-tertiary)]">
                                支持选择已发现模型或手填任意模型 ID
                              </span>
                            )}
                            <button
                              type="button"
                              data-testid="save-worker-routes-btn"
                              disabled={isSavingRoutes}
                              onClick={() => void handleSaveWorkerAiRoutes()}
                              className="shrink-0 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                            >
                              {isSavingRoutes ? "保存中..." : "应用 5 槽位"}
                            </button>
                          </div>
                        </div>
                      )}

                      {(!workerConfigured || isOfflineSimulated) && (
                        <p className="text-[10px] leading-relaxed text-[var(--text-tertiary)] pt-0.5">
                          以上 5 个槽位用于 PC Worker 后台精算；直连 AI 或填写 Worker Token 请在下方「连接与 AI 设置」配置。
                        </p>
                      )}
                    </div>

                    {/* Collapsible Connection, Bearer Token & Local Fallback AI Settings */}
                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2.5">
                      <button
                        type="button"
                        data-testid="connection-settings-toggle"
                        aria-expanded={connectionPanelOpen}
                        onClick={() => setConnectionPanelOpen((prev) => !prev)}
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
                          className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 space-y-3 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[var(--text-tertiary)]">
                              运行状态
                            </span>
                            <span
                              data-testid="connection-mode-badge"
                              className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)]"
                            >
                              {connectionStatusLabel}
                            </span>
                          </div>

                          {/* Optional Custom Worker URL */}
                          <div className="space-y-1.5">
                            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                              PC Worker 地址（可选，留空独立运行）
                            </label>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="url"
                                aria-label="自定义服务地址"
                                value={draftWorkerUrl}
                                onChange={(e) => setDraftWorkerUrl(e.target.value)}
                                placeholder="https://worker.example.com"
                                className="flex-1 min-w-0 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                              />
                              <button
                                type="button"
                                data-testid="test-worker-btn"
                                disabled={isTestingWorker}
                                onClick={() => void handleTestWorker()}
                                className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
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

                          {/* Worker Bearer Token Input */}
                          {renderBearerTokenField()}

                          {/* Optional Direct AI Fallback (BYOK stored locally only) */}
                          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                              离家直连兜底通道（可选 · 密钥仅存本机）
                            </label>
                            <select
                              aria-label="AI 解析引擎"
                              value={draftAiProvider}
                              onChange={(e) => {
                                const nextProvider = e.target.value as AiProviderKind;
                                setDraftAiProvider(nextProvider);
                                setCustomByokModelMode(false);
                                if (nextProvider === "none") {
                                  setDraftAiModel("");
                                } else {
                                  const nextPresets =
                                    BYOK_MODEL_PRESETS[nextProvider];
                                  if (
                                    draftAiModel.trim() &&
                                    !nextPresets.some(
                                      (p) => p.id === draftAiModel.trim()
                                    )
                                  ) {
                                    setDraftAiModel(nextPresets[0]?.id ?? "");
                                  }
                                }
                              }}
                              className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            >
                              <option value="none">
                                不使用（优先走个人节点或离线）
                              </option>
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
                                  className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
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
                                  className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                {(() => {
                                  const presets =
                                    BYOK_MODEL_PRESETS[
                                      draftAiProvider as Exclude<
                                        AiProviderKind,
                                        "none"
                                      >
                                    ] ?? [];
                                  const trimmedDraft = draftAiModel.trim();
                                  const matchesPreset =
                                    !trimmedDraft ||
                                    presets.some((p) => p.id === trimmedDraft);
                                  const showCustomByok =
                                    customByokModelMode || !matchesPreset;
                                  const selectVal = showCustomByok
                                    ? CUSTOM_MODEL_SENTINEL
                                    : trimmedDraft || presets[0]?.id || "";
                                  return (
                                    <div className="space-y-1.5">
                                      <select
                                        aria-label="AI 模型选择"
                                        data-testid="byok-model-select"
                                        value={selectVal}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          if (val === CUSTOM_MODEL_SENTINEL) {
                                            setCustomByokModelMode(true);
                                            return;
                                          }
                                          setCustomByokModelMode(false);
                                          setDraftAiModel(val);
                                        }}
                                        className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                      >
                                        {presets.map((p) => (
                                          <option key={p.id} value={p.id}>
                                            {p.label}
                                          </option>
                                        ))}
                                        <option value={CUSTOM_MODEL_SENTINEL}>
                                          自定义模型 ID...
                                        </option>
                                      </select>
                                      {showCustomByok && (
                                        <input
                                          type="text"
                                          aria-label="AI 模型名称"
                                          data-testid="byok-model-custom-input"
                                          value={draftAiModel}
                                          onChange={(e) =>
                                            setDraftAiModel(e.target.value)
                                          }
                                          placeholder={
                                            draftAiProvider === "gemini"
                                              ? "输入自定义 Gemini 模型 ID（如 gemini-2.5-flash）"
                                              : "输入自定义模型 ID（如 deepseek-chat / gpt-4o-mini）"
                                          }
                                          className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--accent-border)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                                        />
                                      )}
                                    </div>
                                  );
                                })()}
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
                  </section>

                  {/* Section 4: Compute Nodes & Honest Worker Status (NO fake nodes or fake static 06:00!) */}
                  <section
                    aria-label="计算节点与后台任务"
                    data-testid="settings-section-nodes"
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 space-y-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                      <Cpu className="w-4 h-4 text-[var(--accent)]" />
                      <span>计算节点与后台任务</span>
                    </div>

                    <div className="space-y-2 text-xs">
                      {workerStatus?.nodes && workerStatus.nodes.length > 0 ? (
                        workerStatus.nodes.map((node) => (
                          <div
                            key={node.node_id}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Laptop className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text-primary)] truncate">
                                  {node.display_name}
                                </div>
                                <div className="text-[10px] text-[var(--text-tertiary)]">
                                  优先级 {node.priority} · {node.node_id}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`shrink-0 text-[10px] px-2 py-0.5 rounded-full ${
                                node.status === "online" || node.status === "busy"
                                  ? "bg-[var(--success-soft)] text-[var(--success)]"
                                  : "bg-[var(--bg-subtle)] text-[var(--text-tertiary)]"
                              }`}
                            >
                              {node.status === "online"
                                ? "在线"
                                : node.status === "busy"
                                ? "运行中"
                                : "离线"}
                            </span>
                          </div>
                        ))
                      ) : (
                        <div
                          data-testid="worker-disconnected-notice"
                          className="rounded-xl bg-[var(--bg-surface)] border border-dashed border-[var(--border-subtle)] px-3 py-3 space-y-1.5"
                        >
                          <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                            <Server className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
                            <span>
                              未连接本地 PC Worker（当前使用 Supabase 云端离线同步）
                            </span>
                          </div>
                          <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                            启动本机 Worker 并在左侧「连接与 AI 设置」填写地址与访问令牌后，这里会自动展示实时在线节点与任务状态。
                          </p>
                        </div>
                      )}
                    </div>

                    {workerConfigured && !isOfflineSimulated && (
                      <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            活跃任务：{workerStatus?.active_jobs?.length ?? 0} 个
                          </span>
                          <button
                            type="button"
                            data-testid="trigger-daily-pipeline-btn"
                            disabled={isTriggeringDaily}
                            onClick={() => void handleTriggerDailyPipeline()}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>
                              {isTriggeringDaily ? "启动中..." : "立即运行今日采集"}
                            </span>
                          </button>
                        </div>
                        {dailyJobMessage && (
                          <p
                            data-testid="daily-job-feedback"
                            className="text-[11px] text-[var(--accent)] bg-[var(--accent-soft)] rounded-lg px-2.5 py-1"
                          >
                            {dailyJobMessage}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5 text-[11px] text-[var(--text-secondary)]">
                      {workerStatus ? (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-tertiary)]">
                            Worker 调度时区
                          </span>
                          <span className="font-medium tabular-nums">
                            {workerStatus.timezone || "本机时区"}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-tertiary)]">
                            后台精算调度
                          </span>
                          <span className="text-[var(--text-tertiary)]">
                            未接入 Worker 节点
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--text-tertiary)]">
                          同步后端
                        </span>
                        <span className="font-medium">
                          {supabaseReady ? "Supabase 云端 + 本机缓存" : "纯本机离线缓存"}
                        </span>
                      </div>
                    </div>
                  </section>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
