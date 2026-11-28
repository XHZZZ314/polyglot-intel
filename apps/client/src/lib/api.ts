import type {
  ArticleBundleResponse,
  ArticleListResponse,
  ArticleResponse,
  BundleLang,
  CommuteInboxResponse,
  CreateCommuteFlagRequest,
  CreateCommuteFlagResponse,
  DailyStudyPlanRow,
  DashboardMetricsResponse,
  Domain,
  DossierListResponse,
  DossierPurifyRequest,
  DossierPurifyResponse,
  ExportMarkdownResponse,
  FsrsEventItem,
  FsrsEventsResponse,
  FunnelStage,
  HealthResponse,
  InboxStatus,
  IngestBookmarkletRequest,
  IngestPdfMeta,
  IngestUrlRequest,
  JobAcceptedResponse,
  LookupWordRequest,
  LookupWordResponse,
  MetabolizeResponse,
  ReadStatus,
  RunFlagPrewarmerResponse,
  RunIngestRequest,
  RunIngestResponse,
  StudyArticleRow,
  StudyBundle,
  StudyPlanMode,
  TrackARequest,
  TrackAResponse,
  TrackBRequest,
  TrackBResponse,
  TranslateSentenceRequest,
  TranslateSentenceResponse,
  TtsPreviewRequest,
  TtsPreviewResponse,
  WorkerJobRunRow,
  WorkerStatusResponse,
} from "@polyglot-intel/contracts";
import {
  getEffectiveWorkerUrl,
  getWorkerBearerToken,
  isWorkerReachableConfigured,
} from "./appSettings";
import { USER_ID } from "./supabase";

export const DEFAULT_WORKER_API_URL = "http://127.0.0.1:8787";

let offlineSimulatedFlag = false;

export function setApiOfflineSimulated(offline: boolean): void {
  offlineSimulatedFlag = offline;
}

export function isApiOfflineSimulated(): boolean {
  return offlineSimulatedFlag;
}

export function getWorkerBaseUrl(): string {
  const effective = getEffectiveWorkerUrl();
  if (effective) return effective;
  const raw = import.meta.env.VITE_WORKER_API_URL?.trim() || DEFAULT_WORKER_API_URL;
  return raw.replace(/\/+$/, "");
}

export class ApiError extends Error {
  readonly status: number | undefined;
  readonly isNetworkError: boolean;
  readonly detail: unknown;

  constructor(
    message: string,
    status?: number,
    isNetworkError = false,
    detail?: unknown
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.isNetworkError = isNetworkError;
    this.detail = detail;
  }
}

export function isSupportedBundleVersion(version: unknown): boolean {
  return version === "1.0" || version === "1.1";
}

export function normalizeBundlePayload(
  payload: StudyBundle | ArticleBundleResponse
): { bundle: StudyBundle; article?: StudyArticleRow } {
  if (
    payload &&
    typeof payload === "object" &&
    "bundle" in payload &&
    payload.bundle &&
    typeof payload.bundle === "object"
  ) {
    const wrapped = payload as ArticleBundleResponse;
    if (!isSupportedBundleVersion(wrapped.bundle.bundleVersion)) {
      throw new ApiError("Invalid StudyBundle version in wrapped response", 422);
    }
    return { bundle: wrapped.bundle, article: wrapped.article };
  }
  if (
    payload &&
    typeof payload === "object" &&
    "bundleVersion" in payload &&
    isSupportedBundleVersion((payload as StudyBundle).bundleVersion)
  ) {
    return { bundle: payload as StudyBundle };
  }
  throw new ApiError("Invalid StudyBundle payload received from worker", 422);
}

interface ApiFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  if (offlineSimulatedFlag) {
    throw new ApiError("Simulated offline mode active", undefined, true);
  }
  if (!isWorkerReachableConfigured()) {
    throw new ApiError(
      "Standalone mode: no worker server configured",
      undefined,
      true
    );
  }

  const method = options.method ?? "GET";
  const isPipeline =
    path.startsWith("/api/ingest/") || path.startsWith("/api/pipelines/");
  const timeoutMs = options.timeoutMs ?? (isPipeline ? 60_000 : 15_000);
  const url = `${getWorkerBaseUrl()}${path}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const isFormData =
      typeof FormData !== "undefined" && options.body instanceof FormData;
    const headers: Record<string, string> = {
      ...(options.headers ?? {}),
    };
    const bearer = getWorkerBearerToken();
    if (bearer && !headers.Authorization && path !== "/health") {
      headers.Authorization = `Bearer ${bearer}`;
    }
    if (!isFormData && options.body !== undefined && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }

    const response = await fetch(url, {
      method,
      headers,
      body:
        options.body === undefined
          ? undefined
          : isFormData
          ? (options.body as FormData)
          : JSON.stringify(options.body),
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") ?? "";
    const isJson = contentType.includes("application/json");
    const parsed = isJson ? await response.json().catch(() => null) : await response.text().catch(() => null);

    if (!response.ok) {
      const msg =
        parsed && typeof parsed === "object" && "detail" in parsed
          ? String((parsed as { detail: unknown }).detail)
          : `HTTP ${response.status} for ${method} ${path}`;
      throw new ApiError(msg, response.status, false, parsed);
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    const message =
      err instanceof Error ? err.message : "Network request failed";
    throw new ApiError(message, undefined, true, err);
  } finally {
    clearTimeout(timer);
  }
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

// 1. GET /health
export function checkHealth(timeoutMs = 3000): Promise<HealthResponse> {
  return apiFetch<HealthResponse>("/health", { timeoutMs });
}

// 2. GET /api/articles
export function fetchArticles(opts?: {
  userId?: string;
  funnelStage?: FunnelStage;
  limit?: number;
}): Promise<ArticleListResponse> {
  const qs = buildQuery({
    user_id: opts?.userId ?? USER_ID,
    funnel_stage: opts?.funnelStage,
    limit: opts?.limit,
  });
  return apiFetch<ArticleListResponse>(`/api/articles${qs}`);
}

// 3. GET /api/articles/{article_id}/bundle
export async function fetchArticleBundle(
  articleId: string,
  userId = USER_ID
): Promise<StudyBundle> {
  const qs = buildQuery({ user_id: userId });
  const raw = await apiFetch<StudyBundle | ArticleBundleResponse>(
    `/api/articles/${encodeURIComponent(articleId)}/bundle${qs}`
  );
  return normalizeBundlePayload(raw).bundle;
}

// 4. POST /api/ingest/url
export async function ingestUrl(
  req: IngestUrlRequest
): Promise<ArticleBundleResponse> {
  const res = await apiFetch<ArticleBundleResponse>("/api/ingest/url", {
    method: "POST",
    body: { ...req, user_id: req.user_id ?? USER_ID },
  });
  normalizeBundlePayload(res);
  return res;
}

// 5. POST /api/ingest/bookmarklet
export async function ingestBookmarklet(
  req: IngestBookmarkletRequest
): Promise<ArticleBundleResponse> {
  const res = await apiFetch<ArticleBundleResponse>("/api/ingest/bookmarklet", {
    method: "POST",
    body: { ...req, user_id: req.user_id ?? USER_ID },
  });
  normalizeBundlePayload(res);
  return res;
}

// 5b. Convenience text capture wrapper -> POST /api/ingest/bookmarklet
export async function ingestText(req: {
  user_id?: string | null;
  url?: string | null;
  title?: string | null;
  text: string;
  domain?: Domain | null;
  lang?: BundleLang | null;
}): Promise<ArticleBundleResponse> {
  return ingestBookmarklet({
    user_id: req.user_id ?? USER_ID,
    url: req.url?.trim() || "local://capture",
    title: req.title ?? null,
    content_text: req.text,
    domain: req.domain ?? null,
    lang: req.lang ?? null,
  });
}

// 6. POST /api/ingest/pdf
export async function ingestPdf(
  file: File | Blob,
  meta?: IngestPdfMeta & { lang?: BundleLang | "auto" | null }
): Promise<ArticleBundleResponse> {
  const form = new FormData();
  const fileName =
    typeof File !== "undefined" && file instanceof File ? file.name : "document.pdf";
  form.append("file", file, fileName);
  form.append("user_id", meta?.user_id ?? USER_ID);
  if (meta?.domain) form.append("domain", meta.domain);
  if (meta?.title) form.append("title", meta.title);
  if (meta?.lang && meta.lang !== "auto") form.append("lang", meta.lang);

  const res = await apiFetch<ArticleBundleResponse>("/api/ingest/pdf", {
    method: "POST",
    body: form,
  });
  normalizeBundlePayload(res);
  return res;
}

// 7. POST /api/pipelines/run-ingest
export function runIngestPipeline(
  req?: RunIngestRequest
): Promise<RunIngestResponse> {
  return apiFetch<RunIngestResponse>("/api/pipelines/run-ingest", {
    method: "POST",
    body: {
      user_id: req?.user_id ?? USER_ID,
      max_l2: req?.max_l2 ?? 3,
    },
  });
}

// 8. POST /api/pipelines/run-morning-digest
export async function runMorningDigest(
  userId = USER_ID
): Promise<ArticleBundleResponse> {
  const res = await apiFetch<ArticleBundleResponse>(
    "/api/pipelines/run-morning-digest",
    {
      method: "POST",
      body: { user_id: userId },
    }
  );
  normalizeBundlePayload(res);
  return res;
}

// 9. POST /api/pipelines/run-flag-prewarmer
export function runFlagPrewarmer(
  userId = USER_ID
): Promise<RunFlagPrewarmerResponse> {
  return apiFetch<RunFlagPrewarmerResponse>(
    "/api/pipelines/run-flag-prewarmer",
    {
      method: "POST",
      body: { user_id: userId },
    }
  );
}

// 10. POST /api/pipelines/metabolize
export function runMetabolize(userId = USER_ID): Promise<MetabolizeResponse> {
  return apiFetch<MetabolizeResponse>("/api/pipelines/metabolize", {
    method: "POST",
    body: { user_id: userId },
  });
}

// 11. GET /api/commute/inbox
export function fetchCommuteInbox(opts?: {
  userId?: string;
  inboxStatus?: InboxStatus;
}): Promise<CommuteInboxResponse> {
  const qs = buildQuery({
    user_id: opts?.userId ?? USER_ID,
    inbox_status: opts?.inboxStatus,
  });
  return apiFetch<CommuteInboxResponse>(`/api/commute/inbox${qs}`);
}

// 12. POST /api/commute/flags
export function createCommuteFlag(
  req: CreateCommuteFlagRequest
): Promise<CreateCommuteFlagResponse> {
  return apiFetch<CreateCommuteFlagResponse>("/api/commute/flags", {
    method: "POST",
    body: {
      ...req,
      user_id: req.user_id ?? USER_ID,
      track_hint: req.track_hint ?? "both",
    },
  });
}

// 12b. PATCH /api/commute/flags/{flag_id}
export function updateCommuteFlagStatus(
  flagId: string,
  inboxStatus: InboxStatus,
  userId = USER_ID
): Promise<CreateCommuteFlagResponse> {
  return apiFetch<CreateCommuteFlagResponse>(
    `/api/commute/flags/${encodeURIComponent(flagId)}`,
    {
      method: "PATCH",
      body: {
        user_id: userId,
        inbox_status: inboxStatus,
      },
    }
  );
}

// 3b. PATCH /api/articles/{article_id}
export function updateArticleStatus(
  articleId: string,
  patch: { read_status?: ReadStatus; is_pinned?: boolean },
  userId = USER_ID
): Promise<ArticleResponse> {
  return apiFetch<ArticleResponse>(
    `/api/articles/${encodeURIComponent(articleId)}`,
    {
      method: "PATCH",
      body: {
        user_id: userId,
        ...patch,
      },
    }
  );
}

// 13. POST /api/fsrs/events
export function postFsrsEvents(
  events: FsrsEventItem[],
  userId = USER_ID
): Promise<FsrsEventsResponse> {
  return apiFetch<FsrsEventsResponse>("/api/fsrs/events", {
    method: "POST",
    body: {
      user_id: userId,
      events,
    },
  });
}

// 14. POST /api/workbench/track-a
export function postTrackA(req: TrackARequest): Promise<TrackAResponse> {
  return apiFetch<TrackAResponse>("/api/workbench/track-a", {
    method: "POST",
    body: { ...req, user_id: req.user_id ?? USER_ID },
  });
}

// 15. POST /api/workbench/track-b
export function postTrackB(req: TrackBRequest): Promise<TrackBResponse> {
  return apiFetch<TrackBResponse>("/api/workbench/track-b", {
    method: "POST",
    body: { ...req, user_id: req.user_id ?? USER_ID },
  });
}

// 16. POST /api/tts/preview
export function postTtsPreview(
  req: TtsPreviewRequest
): Promise<TtsPreviewResponse> {
  return apiFetch<TtsPreviewResponse>("/api/tts/preview", {
    method: "POST",
    body: req,
    timeoutMs: 2500,
  });
}

// 17. GET /api/dossiers
export function fetchDossiers(userId = USER_ID): Promise<DossierListResponse> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch<DossierListResponse>(`/api/dossiers${qs}`);
}

// 18. POST /api/dossiers/purify
export function purifyToDossier(
  req: DossierPurifyRequest
): Promise<DossierPurifyResponse> {
  return apiFetch<DossierPurifyResponse>("/api/dossiers/purify", {
    method: "POST",
    body: { ...req, user_id: req.user_id ?? USER_ID },
  });
}

// 19. POST /api/dossiers/{dossier_id}/export-markdown
export function exportDossierMarkdownApi(
  dossierId: string,
  userId = USER_ID
): Promise<ExportMarkdownResponse> {
  return apiFetch<ExportMarkdownResponse>(
    `/api/dossiers/${encodeURIComponent(dossierId)}/export-markdown`,
    {
      method: "POST",
      body: { user_id: userId },
    }
  );
}

// 20. GET /api/dashboard/metrics
export function fetchDashboardMetrics(
  userId = USER_ID
): Promise<DashboardMetricsResponse> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch<DashboardMetricsResponse>(`/api/dashboard/metrics${qs}`);
}

// 21. GET /api/media/{r2_key}
export function sanitizeR2Key(r2Key: string): string {
  if (typeof r2Key !== "string" || !r2Key) {
    throw new ApiError(`Unsafe R2 key: ${r2Key}`, 400);
  }
  if (/[\u0000-\u001f\u007f]/.test(r2Key)) {
    throw new ApiError(`Control characters in R2 key: ${r2Key}`, 400);
  }
  if (r2Key !== r2Key.trim()) {
    throw new ApiError(`Leading/trailing whitespace in R2 key: ${r2Key}`, 400);
  }
  if (r2Key.includes("\\") || r2Key.startsWith("/") || r2Key.includes("://")) {
    throw new ApiError(`Unsafe R2 key: ${r2Key}`, 400);
  }
  const segments = r2Key.split("/");
  if (segments.length < 3 || segments[0] !== "users") {
    throw new ApiError(`Invalid R2 key scope: ${r2Key}`, 400);
  }
  if (
    segments.some(
      (s) => !s || !s.trim() || s !== s.trim() || s === "." || s === ".."
    )
  ) {
    throw new ApiError(`Invalid R2 key traversal segment: ${r2Key}`, 400);
  }
  return segments.join("/");
}

export function getMediaUrl(r2Key: string): string {
  const cleanKey = sanitizeR2Key(r2Key);
  const r2Endpoint = import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim();
  const encodedPath = cleanKey
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  if (r2Endpoint) {
    return `${r2Endpoint.replace(/\/+$/, "")}/${encodedPath}`;
  }
  return `${getWorkerBaseUrl()}/api/media/${encodedPath}`;
}

export async function fetchMediaBytes(r2Key: string): Promise<Uint8Array> {
  if (offlineSimulatedFlag) {
    throw new ApiError("Simulated offline mode active", undefined, true);
  }
  const r2Endpoint = import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim();
  if (!r2Endpoint && !isWorkerReachableConfigured()) {
    throw new ApiError(
      "Standalone mode: no media endpoint configured",
      undefined,
      true
    );
  }
  const url = getMediaUrl(r2Key);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new ApiError(`Failed media fetch (${res.status}) for ${r2Key}`, res.status);
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      err instanceof Error ? err.message : "Media fetch failed",
      undefined,
      true,
      err
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMediaJson<T = StudyBundle>(r2Key: string): Promise<T> {
  const bytes = await fetchMediaBytes(r2Key);
  const text = new TextDecoder("utf-8").decode(bytes);
  const parsed = JSON.parse(text) as T;
  if (
    parsed &&
    typeof parsed === "object" &&
    "bundleVersion" in (parsed as Record<string, unknown>) &&
    !isSupportedBundleVersion((parsed as { bundleVersion?: unknown }).bundleVersion)
  ) {
    throw new ApiError("Unsupported StudyBundle version in media JSON", 422);
  }
  return parsed;
}

// --- v3.0 M1/M2/M3 Worker Management, Jobs, AI Routing, Plans & Telemetry ---

export function triggerDailyPipeline(
  userId = USER_ID
): Promise<JobAcceptedResponse> {
  return apiFetch<JobAcceptedResponse>("/api/pipelines/run-daily", {
    method: "POST",
    body: { user_id: userId },
  });
}

export function fetchJobStatus(
  jobId: string,
  userId = USER_ID
): Promise<WorkerJobRunRow> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch<WorkerJobRunRow>(`/api/jobs/${encodeURIComponent(jobId)}${qs}`);
}

export function fetchWorkerStatus(
  userId = USER_ID
): Promise<WorkerStatusResponse> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch<WorkerStatusResponse>(`/api/worker/status${qs}`);
}

export function fetchWorkerModels(): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>("/api/worker/models");
}

export function fetchWorkerAiConfig(
  userId = USER_ID
): Promise<Record<string, unknown>> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch<Record<string, unknown>>(`/api/worker/ai-config${qs}`);
}

export function updateWorkerAiConfig(
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>("/api/worker/ai-config", {
    method: "POST",
    body: { user_id: USER_ID, ...body },
  });
}

export function fetchWorkerPodcastUrl(
  userId = USER_ID
): Promise<{ feed_url: string; bucket: string; token_preview: string; r2_lifecycle?: Record<string, unknown> }> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch(`/api/worker/podcast-url${qs}`);
}

export function rotateWorkerPodcastToken(
  userId = USER_ID
): Promise<{ feed_url: string; item_count: number; token_preview: string }> {
  return apiFetch("/api/worker/podcast-token/rotate", {
    method: "POST",
    body: { user_id: userId },
  });
}

export function fetchDailyStudyPlan(
  mode: StudyPlanMode = "FOCUS_20M",
  userId = USER_ID
): Promise<DailyStudyPlanRow> {
  const qs = buildQuery({ user_id: userId, mode });
  return apiFetch<DailyStudyPlanRow>(`/api/plans/today${qs}`);
}

export function postReadingSessionTelemetry(req: {
  article_id: string;
  lang: "en" | "ja" | "de";
  words_read: number;
  active_reading_sec: number;
  audio_playing?: boolean;
  completed?: boolean;
  user_id?: string;
}): Promise<Record<string, unknown>> {
  return apiFetch("/api/telemetry/reading-session", {
    method: "POST",
    body: { user_id: req.user_id ?? USER_ID, ...req },
  });
}

export function postTranslateSentence(
  articleId: string,
  req: TranslateSentenceRequest
): Promise<TranslateSentenceResponse> {
  return apiFetch<TranslateSentenceResponse>(
    `/api/articles/${encodeURIComponent(articleId)}/translate-sentence`,
    {
      method: "POST",
      body: { ...req, user_id: req.user_id ?? USER_ID },
    }
  );
}

export function lookupWordInContext(
  articleId: string,
  req: LookupWordRequest
): Promise<LookupWordResponse> {
  return apiFetch<LookupWordResponse>(
    `/api/articles/${encodeURIComponent(articleId)}/lookup-word`,
    {
      method: "POST",
      body: { ...req, user_id: req.user_id ?? USER_ID },
    }
  );
}

export function fetchErrorProfile(
  userId = USER_ID
): Promise<Record<string, unknown>> {
  const qs = buildQuery({ user_id: userId });
  return apiFetch(`/api/error-profile${qs}`);
}

export function applyErrorProfile(
  action: "accept" | "revert",
  userId = USER_ID
): Promise<Record<string, unknown>> {
  return apiFetch("/api/error-profile/apply", {
    method: "POST",
    body: { user_id: userId, action },
  });
}
