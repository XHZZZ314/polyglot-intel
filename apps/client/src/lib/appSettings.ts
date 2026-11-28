import { useEffect, useState } from "react";
import { Capacitor, CapacitorHttp } from "@capacitor/core";

export const APP_SETTINGS_STORAGE_KEY = "polyglot_intel_app_settings_v1";

export type AiProviderKind = "none" | "gemini" | "openai";

export interface AppSettings {
  workerUrl: string;
  workerBearerToken?: string;
  aiProvider: AiProviderKind;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  workerUrl: "",
  workerBearerToken: "",
  aiProvider: "none",
  aiBaseUrl: "",
  aiApiKey: "",
  aiModel: "",
};

let discoveredWorkerNodeUrl = "";

export function setDiscoveredWorkerUrl(url: string): void {
  discoveredWorkerNodeUrl = normalizeUrlString(url);
}

export function getDiscoveredWorkerUrl(): string {
  return discoveredWorkerNodeUrl;
}

export interface WorkerConnectionTestResult {
  ok: boolean;
  status?: number;
  mode?: string;
  latencyMs: number;
  message: string;
}

const DEFAULT_LOCAL_WORKER = "http://127.0.0.1:8787";

type SettingsListener = (next: AppSettings) => void;
const listeners = new Set<SettingsListener>();

function emitSettings(next: AppSettings): void {
  for (const cb of listeners) {
    try {
      cb(next);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function normalizeUrlString(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "");
}

export function isLoopbackUrl(url: string): boolean {
  const trimmed = normalizeUrlString(url);
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host === "10.0.2.2"
    );
  } catch {
    return /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|10\.0\.2\.2)(:|\/|$)/i.test(
      trimmed
    );
  }
}

function getEnvWorkerUrl(): string {
  return normalizeUrlString(import.meta.env.VITE_WORKER_API_URL);
}

function isLoopbackDevWorkerAllowed(): boolean {
  if (Capacitor.isNativePlatform()) return false;
  if (import.meta.env.MODE === "test") return true;
  if (typeof window === "undefined" || !window.location) return false;
  const host = (window.location.hostname ?? "").toLowerCase();
  const isLocalHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]";
  return isLocalHost && window.location.port === "5173";
}

export function loadAppSettings(): AppSettings {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_APP_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings> | null;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_APP_SETTINGS };
    }
    const aiProvider: AiProviderKind =
      parsed.aiProvider === "gemini" || parsed.aiProvider === "openai"
        ? parsed.aiProvider
        : "none";
    return {
      workerUrl: normalizeUrlString(parsed.workerUrl),
      workerBearerToken:
        typeof parsed.workerBearerToken === "string"
          ? parsed.workerBearerToken.trim()
          : "",
      aiProvider,
      aiBaseUrl: normalizeUrlString(parsed.aiBaseUrl),
      aiApiKey: typeof parsed.aiApiKey === "string" ? parsed.aiApiKey.trim() : "",
      aiModel: typeof parsed.aiModel === "string" ? parsed.aiModel.trim() : "",
    };
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export function saveAppSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadAppSettings();
  const nextProvider: AiProviderKind =
    patch.aiProvider !== undefined
      ? patch.aiProvider === "gemini" || patch.aiProvider === "openai"
        ? patch.aiProvider
        : "none"
      : current.aiProvider;
  const next: AppSettings = {
    workerUrl:
      patch.workerUrl !== undefined
        ? normalizeUrlString(patch.workerUrl)
        : current.workerUrl,
    workerBearerToken:
      patch.workerBearerToken !== undefined
        ? patch.workerBearerToken.trim()
        : current.workerBearerToken ?? "",
    aiProvider: nextProvider,
    aiBaseUrl:
      patch.aiBaseUrl !== undefined
        ? normalizeUrlString(patch.aiBaseUrl)
        : current.aiBaseUrl,
    aiApiKey:
      patch.aiApiKey !== undefined ? patch.aiApiKey.trim() : current.aiApiKey,
    aiModel:
      patch.aiModel !== undefined ? patch.aiModel.trim() : current.aiModel,
  };
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }
  emitSettings(next);
  return next;
}

export function resetAppSettings(): AppSettings {
  const next = { ...DEFAULT_APP_SETTINGS };
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  emitSettings(next);
  return next;
}

/**
 * Resolve the effective worker base URL:
 * 1. Explicit user override in localStorage (`settings.workerUrl`).
 * 2. Non-loopback `VITE_WORKER_API_URL` build variable.
 * 3. Only in Vitest (`MODE === "test"`) or Vite dev server (`localhost:5173`), default to `VITE_WORKER_API_URL || http://127.0.0.1:8787`.
 * 4. On native Android APK, `vite preview`, or standalone web host without an explicit remote URL, return "" (standalone mode).
 */
export function getEffectiveWorkerUrl(settings?: AppSettings): string {
  const resolved = settings ?? loadAppSettings();
  if (resolved.workerUrl) {
    return resolved.workerUrl;
  }
  if (discoveredWorkerNodeUrl) {
    return discoveredWorkerNodeUrl;
  }
  const envUrl = getEnvWorkerUrl();
  if (envUrl && !isLoopbackUrl(envUrl)) {
    return envUrl;
  }
  if (Capacitor.isNativePlatform()) {
    return "";
  }
  if (isLoopbackDevWorkerAllowed()) {
    return envUrl || DEFAULT_LOCAL_WORKER;
  }
  return "";
}

export function getWorkerBearerToken(settings?: AppSettings): string {
  const resolved = settings ?? loadAppSettings();
  return (
    resolved.workerBearerToken?.trim() ||
    import.meta.env.VITE_WORKER_BEARER_TOKEN?.trim() ||
    ""
  );
}

export async function probeBestWorkerNode(
  nodes: Array<{
    node_id: string;
    tailscale_url?: string | null;
    priority: number;
    status?: string;
    last_heartbeat_at?: string;
  }>,
  timeoutMs = 2000
): Promise<{ nodeId: string; url: string; latencyMs: number } | null> {
  const nowMs = Date.now();
  const candidates = [...nodes]
    .filter((n) => {
      if (!n.tailscale_url) return false;
      if (n.status === "offline") return false;
      if (n.last_heartbeat_at) {
        const hb = Date.parse(n.last_heartbeat_at);
        if (Number.isFinite(hb) && nowMs - hb > 10 * 60 * 1000) return false;
      }
      const norm = normalizeUrlString(n.tailscale_url);
      if (Capacitor.isNativePlatform() && !norm.startsWith("https://")) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.priority - b.priority);

  for (const node of candidates) {
    const url = normalizeUrlString(node.tailscale_url);
    const started = Date.now();
    try {
      if (Capacitor.isNativePlatform()) {
        const res = await CapacitorHttp.get({
          url: `${url}/health`,
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
          headers: { Accept: "application/json" },
        });
        if (res.status >= 200 && res.status < 300) {
          setDiscoveredWorkerUrl(url);
          return {
            nodeId: node.node_id,
            url,
            latencyMs: Date.now() - started,
          };
        }
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(`${url}/health`, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: controller.signal,
          });
          if (res.ok) {
            setDiscoveredWorkerUrl(url);
            return {
              nodeId: node.node_id,
              url,
              latencyMs: Date.now() - started,
            };
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      // Silently try next priority node or fall back to cloud standalone mode
    }
  }
  return null;
}

export function isWorkerReachableConfigured(settings?: AppSettings): boolean {
  return getEffectiveWorkerUrl(settings).length > 0;
}

export function isByokAiConfigured(settings?: AppSettings): boolean {
  const resolved = settings ?? loadAppSettings();
  return resolved.aiProvider !== "none" && resolved.aiApiKey.trim().length > 0;
}

export function resolveAiEndpointConfig(settings?: AppSettings): {
  provider: AiProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
} {
  const resolved = settings ?? loadAppSettings();
  if (resolved.aiProvider === "gemini") {
    return {
      provider: "gemini",
      baseUrl:
        resolved.aiBaseUrl ||
        "https://generativelanguage.googleapis.com/v1beta",
      apiKey: resolved.aiApiKey,
      model: resolved.aiModel || "gemini-2.5-flash",
    };
  }
  if (resolved.aiProvider === "openai") {
    return {
      provider: "openai",
      baseUrl: resolved.aiBaseUrl || "https://api.openai.com/v1",
      apiKey: resolved.aiApiKey,
      model: resolved.aiModel || "gpt-4o-mini",
    };
  }
  return {
    provider: "none",
    baseUrl: "",
    apiKey: "",
    model: "",
  };
}

export async function testWorkerConnection(
  url?: string
): Promise<WorkerConnectionTestResult> {
  const targetBase = normalizeUrlString(url ?? getEffectiveWorkerUrl());
  const startedAt = Date.now();

  if (!targetBase) {
    return {
      ok: false,
      latencyMs: 0,
      message: "未配置自定义服务地址（当前运行于独立模式）",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(targetBase);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        latencyMs: 0,
        message: "地址格式无效，请以 https:// 或 http:// 开头",
      };
    }
  } catch {
    return {
      ok: false,
      latencyMs: 0,
      message: "地址格式无效，请检查后重试",
    };
  }

  if (
    Capacitor.isNativePlatform() &&
    parsed.protocol === "http:" &&
    !isLoopbackUrl(targetBase)
  ) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      message:
        "Android 安全策略禁止非本机明文 HTTP，请使用 HTTPS 地址（如 Cloudflare Tunnel / Tailscale）。",
    };
  }

  const healthUrl = `${targetBase}/health`;
  try {
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.get({
        url: healthUrl,
        connectTimeout: 3500,
        readTimeout: 3500,
        headers: { Accept: "application/json" },
      });
      const latencyMs = Date.now() - startedAt;
      if (res.status >= 200 && res.status < 300) {
        const mode =
          res.data && typeof res.data === "object" && "mode" in res.data
            ? String((res.data as { mode?: unknown }).mode ?? "")
            : undefined;
        return {
          ok: true,
          status: res.status,
          mode,
          latencyMs,
          message: `连接成功（${latencyMs}ms${mode ? ` · ${mode}` : ""}）`,
        };
      }
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: `服务返回异常状态码 HTTP ${res.status}`,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(healthUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: `服务返回异常状态码 HTTP ${res.status}`,
        };
      }
      const data = (await res.json().catch(() => null)) as
        | { mode?: string }
        | null;
      return {
        ok: true,
        status: res.status,
        mode: data?.mode,
        latencyMs,
        message: `连接成功（${latencyMs}ms${data?.mode ? ` · ${data.mode}` : ""}）`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const detail = err instanceof Error ? err.message : "网络不可达";
    return {
      ok: false,
      latencyMs,
      message: `无法连接服务（${detail}），应用将继续在独立模式下正常运行`,
    };
  }
}

export function useAppSettings() {
  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());

  useEffect(() => {
    const listener: SettingsListener = (next) => setSettings(next);
    listeners.add(listener);
    const onStorage = (evt: StorageEvent) => {
      if (evt.key === APP_SETTINGS_STORAGE_KEY) {
        setSettings(loadAppSettings());
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("storage", onStorage);
    }
    return () => {
      listeners.delete(listener);
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", onStorage);
      }
    };
  }, []);

  const effectiveWorkerUrl = getEffectiveWorkerUrl(settings);

  return {
    settings,
    updateSettings: saveAppSettings,
    resetSettings: resetAppSettings,
    effectiveWorkerUrl,
    workerConfigured: effectiveWorkerUrl.length > 0,
    aiConfigured: isByokAiConfigured(settings),
  };
}
