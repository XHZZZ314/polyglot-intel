import type { StoreApi } from "zustand";
import {
  DEFAULT_USER_ID,
  type CommuteFlagRow,
  type CoreLang,
  type DashboardMetricsResponse,
  type DossierPurifyRequest,
  type DossierPurifyResponse,
  type DossierRow,
  type ErrorCategoryTag,
  type FsrsEventItem,
  type FsrsRating,
  type IngestBookmarkletRequest,
  type IngestPdfMeta,
  type IngestUrlRequest,
  type LexicalLedgerRow,
  type OutboxEvent,
  type ReadStatus,
  type ScaffoldTier,
  type StudyArticleRow,
  type StudyBundle,
  type StudySentence,
  type StudyTarget,
  type ThesisCardRow,
  type TrackARequest,
  type TrackAResponse,
  type TrackBRequest,
  type TrackBResponse,
  type TrackHint,
  type TtsLang,
  type TtsPreviewRequest,
  type TtsPreviewResponse,
  type TtsSegment,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import type { WordLookupResult } from "@/lib/localArticleParser";
import {
  savePersistedLocalState,
  type LocalVoiceMemoRecord,
} from "@/lib/localPersistence";
import type { ExportMarkdownResult } from "@/lib/markdownExporter";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  deterministicFlagId,
  enqueueOutboxEvent,
  getStorageTelemetry,
  type FlushOutboxResult,
  type FlushOutboxSender,
  type MagazineTelemetry,
  type PendingStatusPatch,
  type StatusPatchSender,
} from "@/lib/offlineMagazine";
import {
  SEED_ARTICLES,
  SEED_BUNDLES_BY_ID,
  computeDynamicDashboardMetrics,
} from "@/lib/seedData";
import {
  enqueueFsrsEventsToSupabaseInbox,
  updateArticleStatusInSupabase,
  updateCommuteFlagStatusInSupabase,
  uploadMobileMemoToSupabaseSync,
  upsertCommuteFlagToSupabase,
  upsertLexicalRowToSupabase,
  upsertThesisCardToSupabase,
  USER_ID,
} from "@/lib/supabase";

export type ViewModeOverride = "auto" | "mobile" | "desktop";
export type DesktopTab = "workbench" | "dossiers" | "dashboard";
export type CommuteSubView = "feed" | "reader" | "fast_deck" | "fluency_loop";

export interface AudioPlaybackState {
  articleId: string | null;
  paragraphId: string | null;
  positionSec: number;
  isPlaying: boolean;
  durationSec: number;
}

export interface TrackBThreadItem {
  id: string;
  question: string;
  chipType: string | null;
  domain: TrackBRequest["domain"];
  createdAt: string;
  response: TrackBResponse;
}

export interface IngestArticleResult {
  article: StudyArticleRow;
  bundle: StudyBundle;
  fetchWarning?: string;
  pageCount?: number;
}

export interface IngestPdfOptions extends IngestPdfMeta {
  lang?: CoreLang | "auto";
}

export interface ReaderSlice {
  articles: StudyArticleRow[];
  activeArticleId: string | null;
  bundlesById: Record<string, StudyBundle>;
  activeBundle: StudyBundle | null;
  selectArticle: (id: string) => Promise<void>;
  refreshArticles: () => Promise<void>;
  ingestUrl: (req: IngestUrlRequest) => Promise<IngestArticleResult>;
  ingestBookmarklet: (
    req: IngestBookmarkletRequest
  ) => Promise<IngestArticleResult>;
  ingestPdf: (
    file: File | Blob,
    meta?: IngestPdfOptions
  ) => Promise<IngestArticleResult>;
  pullLiveNews: (
    langFilter?: CoreLang | "all"
  ) => Promise<{ addedCount: number; message: string }>;
  translateSentence: (
    articleId: string,
    paragraphId: string,
    sentenceId: string,
    mode?: "fast" | "deep"
  ) => Promise<string | null>;
  setArticleReadStatus: (
    articleId: string,
    readStatus: ReadStatus
  ) => Promise<void>;
  toggleArticleReadStatus: (articleId: string) => Promise<void>;
  toggleArticleFluencyLoop: (articleId: string) => Promise<void>;
}

export interface AudioSlice {
  audioState: AudioPlaybackState;
  playbackRate: number;
  ttsNotice: string | null;
  clearTtsNotice: () => void;
  localVoiceMemos: Record<string, LocalVoiceMemoRecord>;
  playArticleParagraph: (
    articleId: string,
    pid: string,
    startSec?: number
  ) => Promise<void>;
  pauseAudio: () => Promise<void>;
  resumeAudio: () => Promise<void>;
  seekAudio: (sec: number) => Promise<void>;
  setPlaybackRate: (rate: number) => Promise<void>;
  speakText: (text: string, lang: TtsLang, rate?: number) => Promise<void>;
  stopSpeech: () => Promise<void>;
  playVoiceMemo: (flagId: string) => Promise<boolean>;
  stopVoiceMemoPlayback: () => void;
  isRecordingMemo: boolean;
  startVoiceMemo: (flagId?: string) => Promise<boolean>;
  stopVoiceMemoAndFlag: (params: {
    articleId?: string;
    paragraphId?: string;
    sentenceId?: string | null;
    selectedText?: string | null;
    trackHint?: TrackHint;
  }) => Promise<CommuteFlagRow>;
  previewTts: (req: TtsPreviewRequest) => Promise<TtsPreviewResponse>;
}

export interface StudySlice {
  lexicalLedger: LexicalLedgerRow[];
  lookedUpKeysInPass: Record<string, boolean>;
  lookupAnyWord: (rawWord: string, lang: CoreLang) => Promise<WordLookupResult>;
  addWordToLexicalLedger: (params: {
    lang: CoreLang;
    lemma: string;
    surfaceForm?: string;
    meaningZh?: string;
    phonetic?: string;
  }) => Promise<void>;
  recordLookup: (
    lang: CoreLang,
    lemma: string,
    surfaceForm?: string,
    scope?: { articleId?: string; pid?: string }
  ) => Promise<void>;
  recordParagraphPass: (
    articleId: string,
    pid: string,
    targets: StudyTarget[]
  ) => Promise<void>;
  answerMcq: (
    lang: CoreLang,
    lemma: string,
    isCorrect: boolean
  ) => Promise<void>;
  recordSelfInfer: (
    lang: CoreLang,
    lemma: string,
    isCorrect: boolean
  ) => Promise<void>;
  recordPreTeachSeen: (lang: CoreLang, lemma: string) => Promise<void>;
  slashMastered: (lang: CoreLang, lemma: string) => Promise<void>;
  reviewThesisCard: (
    thesisCardId: string,
    rating: FsrsRating
  ) => Promise<void>;
  reviewLexicalCard: (
    lang: CoreLang,
    lemma: string,
    rating: FsrsRating,
    opts?: { errorCategoryTag?: ErrorCategoryTag | null }
  ) => Promise<void>;
  commuteFlags: CommuteFlagRow[];
  flagMoment: (params: {
    articleId: string;
    paragraphId: string;
    sentenceId?: string | null;
    selectedText?: string | null;
    audioSec?: number | null;
    trackHint?: TrackHint;
    voiceMemoBase64?: string | null;
    voiceMemoMimeType?: string | null;
  }) => Promise<CommuteFlagRow>;
  resolveFlag: (flagId: string) => Promise<void>;
  retryFlag: (flagId: string) => Promise<void>;
  trackAResults: Record<string, TrackAResponse>;
  trackBThreads: Record<string, TrackBThreadItem[]>;
  runTrackA: (req: TrackARequest, cacheKey?: string) => Promise<TrackAResponse>;
  runTrackB: (
    req: TrackBRequest,
    threadKey?: string
  ) => Promise<TrackBThreadItem>;
  dossiers: DossierRow[];
  thesisCards: ThesisCardRow[];
  purifyToDossier: (
    req: DossierPurifyRequest
  ) => Promise<DossierPurifyResponse>;
  exportDossierMarkdown: (
    dossierId: string
  ) => Promise<ExportMarkdownResult | null>;
  dashboardMetrics: DashboardMetricsResponse;
  unlockedKana: string[];
  unlockedPhonemes: string[];
  toggleKana: (kana: string) => void;
  togglePhoneme: (phoneme: string) => void;
  refreshDashboardMetrics: () => Promise<void>;
}

export interface SyncSlice {
  outbox: OutboxEvent[];
  pendingOutboxCount: number;
  isOfflineSimulated: boolean;
  storageTelemetry: MagazineTelemetry;
  flushOutbox: () => Promise<FlushOutboxResult>;
  setOfflineSimulated: (offline: boolean) => void;
  syncOfflineMagazine: () => Promise<void>;
  initializeApp: () => Promise<void>;
}

export interface SettingsSlice {
  viewModeOverride: ViewModeOverride;
  desktopTab: DesktopTab;
  commuteSubView: CommuteSubView;
  setViewModeOverride: (mode: ViewModeOverride) => void;
  setDesktopTab: (tab: DesktopTab) => void;
  setCommuteSubView: (view: CommuteSubView) => void;
  resetStoreForTesting: () => void;
}

export type AppState = ReaderSlice &
  AudioSlice &
  StudySlice &
  SyncSlice &
  SettingsSlice;

export type StoreSet = StoreApi<AppState>["setState"];
export type StoreGet = StoreApi<AppState>["getState"];

export interface StoreRuntime {
  bridgeCleanupFns: Array<() => Promise<void>>;
  bridgeListenersInitialized: boolean;
  loadedAudioArticleId: string | null;
  storeResetEpoch: number;
  pendingClearStatePromise: Promise<void> | null;
}

export interface SliceContext {
  runtime: StoreRuntime;
  persistCurrentState: () => Promise<void>;
  buildSupabaseStatusPatchSender: () => StatusPatchSender;
  buildSupabaseOutboxSender: () => FlushOutboxSender;
  ensureBridgeListeners: () => Promise<void>;
  teardownBridgeListeners: () => Promise<void>;
  enqueueFsrsEvent: (item: FsrsEventItem) => Promise<void>;
}

export function stabilityToScaffoldTier(stability: number): ScaffoldTier {
  if (stability < 2.0) return 0;
  if (stability < 10.0) return 1;
  if (stability < 21.0) return 2;
  return 3;
}

export function makeUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor((1 + Math.random()) * 0x10000)
      .toString(16)
      .substring(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  return Math.min(2.0, Math.max(0.5, Number(rate.toFixed(2))));
}

export function formatTtsLangLabel(lang?: TtsLang): string {
  switch (lang) {
    case "ja":
      return "日语";
    case "de":
      return "德语";
    case "zh":
      return "中文";
    case "en":
    default:
      return "英语";
  }
}

export function isPlaceholderTranslation(
  text: string | null | undefined
): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  return (
    trimmed.startsWith("点击句子下方「译文」") ||
    trimmed.startsWith("关键词参考：") ||
    trimmed.startsWith("已保存链接") ||
    trimmed.startsWith("【要点直译】") ||
    trimmed.startsWith("【日语要旨】") ||
    trimmed.startsWith("【德语要旨】")
  );
}

export function createDefaultTelemetry(): MagazineTelemetry {
  return {
    totalBytes: 0,
    totalMB: 0,
    audioBytes: 0,
    bundleBytes: 0,
    assetBytes: 0,
    otherBytes: 0,
    articleCount: SEED_ARTICLES.length,
    audioCount: 0,
    imageCount: 0,
    withinBudget: true,
    budgetMinMB: 150,
    budgetMaxMB: 350,
    status: "below_target",
  };
}

export function cloneSeedBundles(): Record<string, StudyBundle> {
  return JSON.parse(JSON.stringify(SEED_BUNDLES_BY_ID)) as Record<
    string,
    StudyBundle
  >;
}

export function buildDynamicMetricsFromSlice(slice: {
  articles: StudyArticleRow[];
  lexicalLedger: LexicalLedgerRow[];
  dossiers: DossierRow[];
  thesisCards: ThesisCardRow[];
  unlockedKana: string[];
  unlockedPhonemes: string[];
}): DashboardMetricsResponse {
  return computeDynamicDashboardMetrics({
    articles: slice.articles,
    lexicalLedger: slice.lexicalLedger,
    dossiers: slice.dossiers,
    thesisCards: slice.thesisCards,
    unlockedKana: slice.unlockedKana,
    unlockedPhonemes: slice.unlockedPhonemes,
  });
}

export function buildTtsPlaybackPlan(
  bundle: StudyBundle | undefined,
  article: StudyArticleRow | undefined,
  pid: string,
  explicitStartSec?: number
): {
  segments: TtsSegment[];
  lang: TtsLang;
  startSec: number;
  durationSec: number;
  forceDirectTts: boolean;
} {
  if (pid === "p_ja_atomic" && bundle?.triLingualRelayAttach?.jaAtomic) {
    const ja = bundle.triLingualRelayAttach.jaAtomic;
    const startSec = explicitStartSec ?? ja.audioStartSec ?? 0;
    const endSec = Math.max(startSec + 4, ja.audioEndSec ?? startSec + 6);
    return {
      segments: [
        {
          paragraphId: "p_ja_atomic",
          sentenceId: "ja_atomic",
          text: ja.headline,
          lang: "ja",
          startSec,
          endSec,
        },
      ],
      lang: "ja",
      startSec,
      durationSec: endSec,
      forceDirectTts: true,
    };
  }

  if (pid === "p_de_atomic" && bundle?.triLingualRelayAttach?.deAtomic) {
    const de = bundle.triLingualRelayAttach.deAtomic;
    const startSec = explicitStartSec ?? de.audioStartSec ?? 0;
    const endSec = Math.max(startSec + 4, de.audioEndSec ?? startSec + 6);
    return {
      segments: [
        {
          paragraphId: "p_de_atomic",
          sentenceId: "de_atomic",
          text: de.headline,
          lang: "de",
          startSec,
          endSec,
        },
      ],
      lang: "de",
      startSec,
      durationSec: endSec,
      forceDirectTts: true,
    };
  }

  const rawLang = bundle?.lang ?? article?.lang ?? "en";
  const coreLang: TtsLang =
    rawLang === "ja" || rawLang === "de" ? rawLang : "en";

  const segments: TtsSegment[] = [];
  let maxEndSec = 0;

  for (const para of bundle?.paragraphs ?? []) {
    maxEndSec = Math.max(maxEndSec, para.audioEndSec ?? 0);
    for (const sent of para.sentences) {
      const startSec = Number.isFinite(sent.audioStartSec)
        ? sent.audioStartSec
        : para.audioStartSec;
      const endSec = Math.max(
        startSec + 1,
        Number.isFinite(sent.audioEndSec) ? sent.audioEndSec : para.audioEndSec
      );
      maxEndSec = Math.max(maxEndSec, endSec);
      const trimmed = sent.rawText.trim();
      if (trimmed) {
        segments.push({
          paragraphId: para.pid,
          sentenceId: sent.sid,
          text: trimmed,
          lang: coreLang,
          startSec,
          endSec,
        });
      }
    }
  }

  const para = bundle?.paragraphs.find((p) => p.pid === pid);
  const startSec = explicitStartSec ?? para?.audioStartSec ?? 0;
  const durationSec = Math.max(
    1,
    bundle?.audioTrack?.durationSec ??
      article?.audio_duration_sec ??
      (maxEndSec > 0 ? maxEndSec : 45)
  );

  return {
    segments,
    lang: coreLang,
    startSec,
    durationSec,
    forceDirectTts: false,
  };
}

export function updateBundleTargetsForLemma(
  bundlesById: Record<string, StudyBundle>,
  lang: CoreLang,
  lemma: string,
  newTier: ScaffoldTier
): Record<string, StudyBundle> {
  const normalizedLemma = lemma.trim().toLowerCase();
  let changed = false;
  const nextBundles: Record<string, StudyBundle> = { ...bundlesById };

  for (const [aid, bundle] of Object.entries(bundlesById)) {
    if (bundle.lang !== lang && bundle.lang !== "tri_relay") continue;
    let bundleChanged = false;
    const nextParagraphs = bundle.paragraphs.map((para) => {
      let paraChanged = false;
      const nextSentences = para.sentences.map((sent) => {
        let sentChanged = false;
        const nextTargets = sent.targets.map((target) => {
          if (target.lemma.trim().toLowerCase() === normalizedLemma) {
            sentChanged = true;
            return { ...target, scaffoldTier: newTier };
          }
          return target;
        });
        if (!sentChanged) return sent;
        paraChanged = true;
        return { ...sent, targets: nextTargets };
      });
      if (!paraChanged) return para;
      bundleChanged = true;
      return { ...para, sentences: nextSentences };
    });
    if (bundleChanged) {
      changed = true;
      nextBundles[aid] = { ...bundle, paragraphs: nextParagraphs };
    }
  }

  return changed ? nextBundles : bundlesById;
}

export function applyOptimisticLexicalUpdate(
  ledger: LexicalLedgerRow[],
  lang: CoreLang,
  lemma: string,
  opts: {
    rating?: FsrsRating;
    forceTier3Mastered?: boolean;
    surfaceForm?: string;
    isLapse?: boolean;
    meaningZh?: string;
    phonetic?: string;
  }
): {
  nextLedger: LexicalLedgerRow[];
  updatedRow: LexicalLedgerRow;
  newTier: ScaffoldTier;
} {
  const nowIso = new Date().toISOString();
  const normalizedLemma = lemma.trim().toLowerCase();
  const existingIdx = ledger.findIndex(
    (row) =>
      row.lang === lang && row.lemma.trim().toLowerCase() === normalizedLemma
  );

  const base: LexicalLedgerRow =
    existingIdx >= 0
      ? ledger[existingIdx]
      : {
          id: makeUuid(),
          user_id: USER_ID || DEFAULT_USER_ID,
          lang,
          lemma: lemma.trim(),
          surface_forms: opts.surfaceForm ? [opts.surfaceForm] : [lemma.trim()],
          pos_or_kind: "vocab",
          zh_core_gloss: opts.meaningZh?.trim() || lemma.trim(),
          spoken_counterpart: opts.phonetic?.trim() || null,
          false_friend_note: null,
          scaffold_tier: 0,
          fsrs_state: 1,
          fsrs_stability: 1.0,
          fsrs_difficulty: 5.0,
          reps: 0,
          lapses: 0,
          last_review_at: null,
          next_review_at: null,
          fsrs_card_raw: {},
        };

  let newStability = base.fsrs_stability;
  let newDifficulty = base.fsrs_difficulty;
  let newLapses = base.lapses;
  let newState = base.fsrs_state;
  let newTier: ScaffoldTier;

  if (opts.forceTier3Mastered) {
    newStability = 365.0;
    newDifficulty = Math.max(1.0, base.fsrs_difficulty - 1.0);
    newState = 2;
    newTier = 3;
  } else if (opts.isLapse || opts.rating === 1) {
    newStability = Math.max(0.5, Math.min(1.5, base.fsrs_stability * 0.25));
    newDifficulty = Math.min(10.0, base.fsrs_difficulty + 0.6);
    newLapses = base.lapses + 1;
    newState = 3;
    newTier = stabilityToScaffoldTier(newStability);
  } else {
    const rating = opts.rating ?? 3;
    const multiplier = rating === 4 ? 3.2 : rating === 3 ? 2.2 : 1.35;
    const baseS = Math.max(1.0, base.fsrs_stability);
    newStability = Number((baseS * multiplier).toFixed(2));
    newDifficulty = Math.max(
      1.0,
      Math.min(10.0, base.fsrs_difficulty + (rating === 2 ? 0.2 : -0.15))
    );
    newState = 2;
    newTier = stabilityToScaffoldTier(newStability);
  }

  const nextSurfaceForms =
    opts.surfaceForm && !base.surface_forms.includes(opts.surfaceForm)
      ? [...base.surface_forms, opts.surfaceForm]
      : base.surface_forms;

  const nextReviewMs = Date.now() + newStability * 24 * 60 * 60 * 1000;
  const updated: LexicalLedgerRow = {
    ...base,
    zh_core_gloss:
      opts.meaningZh?.trim() &&
      (!base.zh_core_gloss || base.zh_core_gloss === base.lemma)
        ? opts.meaningZh.trim()
        : base.zh_core_gloss,
    spoken_counterpart:
      base.spoken_counterpart ?? opts.phonetic?.trim() ?? null,
    surface_forms: nextSurfaceForms,
    scaffold_tier: newTier,
    fsrs_state: newState,
    fsrs_stability: newStability,
    fsrs_difficulty: Number(newDifficulty.toFixed(2)),
    reps: base.reps + 1,
    lapses: newLapses,
    last_review_at: nowIso,
    next_review_at: new Date(nextReviewMs).toISOString(),
  };

  const nextLedger =
    existingIdx >= 0
      ? ledger.map((row, idx) => (idx === existingIdx ? updated : row))
      : [...ledger, updated];

  return { nextLedger, updatedRow: updated, newTier };
}

export function resolveParagraphIdAtSec(
  bundle: StudyBundle | undefined,
  sec: number,
  fallbackPid = "p1"
): string {
  if (!bundle || bundle.paragraphs.length === 0) return fallbackPid;
  const match = bundle.paragraphs.find(
    (p) => sec >= p.audioStartSec && sec <= p.audioEndSec
  );
  return match?.pid ?? bundle.paragraphs[0]?.pid ?? fallbackPid;
}

export function findSentenceInBundle(
  bundle: StudyBundle | null | undefined,
  sentenceId?: string | null,
  selectedText?: string | null
): StudySentence | null {
  if (!bundle) return null;
  if (sentenceId) {
    for (const para of bundle.paragraphs) {
      const hit = para.sentences.find((s) => s.sid === sentenceId);
      if (hit) return hit;
    }
  }
  const needle = (selectedText ?? "").trim().toLowerCase();
  if (!needle) return null;
  for (const para of bundle.paragraphs) {
    const hit = para.sentences.find(
      (s) =>
        s.rawText.toLowerCase().includes(needle) ||
        needle.includes(s.rawText.toLowerCase())
    );
    if (hit) return hit;
  }
  return null;
}

export function applyPendingArticlePatches(
  articles: StudyArticleRow[],
  patches: PendingStatusPatch[]
): StudyArticleRow[] {
  const byId = new Map<
    string,
    Extract<PendingStatusPatch, { kind: "article_status" }>
  >();
  for (const p of patches) {
    if (p.kind === "article_status") {
      byId.set(p.targetId, p);
    }
  }
  if (byId.size === 0) return articles;
  return articles.map((art) => {
    const patch = byId.get(art.id);
    if (!patch) return art;
    const isPinned =
      patch.payload.is_pinned !== undefined
        ? patch.payload.is_pinned
        : art.is_pinned;
    return {
      ...art,
      read_status: patch.payload.read_status ?? art.read_status,
      is_pinned: isPinned,
      expires_at: isPinned ? null : art.expires_at,
    };
  });
}

export function applyPendingFlagPatches(
  flags: CommuteFlagRow[],
  patches: PendingStatusPatch[]
): CommuteFlagRow[] {
  const byId = new Map<
    string,
    Extract<PendingStatusPatch, { kind: "flag_status" }>
  >();
  for (const p of patches) {
    if (p.kind === "flag_status") {
      byId.set(p.targetId, p);
    }
  }
  if (byId.size === 0) return flags;
  return flags.map((flag) => {
    const patch = byId.get(flag.id);
    if (!patch) return flag;
    return {
      ...flag,
      inbox_status: patch.payload.inbox_status,
    };
  });
}

export function mergeArticlesPreservingLocal(
  primary: StudyArticleRow[],
  secondary: StudyArticleRow[]
): StudyArticleRow[] {
  const seen = new Set<string>();
  const out: StudyArticleRow[] = [];
  for (const art of primary) {
    if (!art?.id || seen.has(art.id)) continue;
    seen.add(art.id);
    out.push(art);
  }
  for (const art of secondary) {
    if (!art?.id || seen.has(art.id)) continue;
    seen.add(art.id);
    out.push(art);
  }
  return out;
}

export function mergeLexicalLedgers(
  remote: LexicalLedgerRow[],
  local: LexicalLedgerRow[]
): LexicalLedgerRow[] {
  const byKey = new Map<string, LexicalLedgerRow>();
  for (const row of local) {
    byKey.set(`${row.lang}:${row.lemma.trim().toLowerCase()}`, row);
  }
  for (const row of remote) {
    const key = `${row.lang}:${row.lemma.trim().toLowerCase()}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, row);
    } else {
      const remoteTs = row.last_review_at ? Date.parse(row.last_review_at) : 0;
      const localTs = existing.last_review_at
        ? Date.parse(existing.last_review_at)
        : 0;
      if (remoteTs >= localTs || row.reps >= existing.reps) {
        byKey.set(key, row);
      }
    }
  }
  return Array.from(byKey.values());
}

export function mergeById<T extends { id: string }>(
  remote: T[],
  local: T[]
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of remote) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  for (const item of local) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

const SEED_ARTICLE_ID_SET = new Set<string>(SEED_ARTICLES.map((a) => a.id));

const SEED_ASSET_KEY_SET = (() => {
  const keys = new Set<string>();
  for (const art of SEED_ARTICLES) {
    if (art.r2_audio_key) keys.add(art.r2_audio_key);
    if (art.r2_bundle_key) keys.add(art.r2_bundle_key);
  }
  for (const bundle of Object.values(SEED_BUNDLES_BY_ID)) {
    if (bundle.audioTrack?.r2Key) keys.add(bundle.audioTrack.r2Key);
    for (const para of bundle.paragraphs) {
      for (const asset of para.inlineAssets) {
        if (asset.r2ImageKey) keys.add(asset.r2ImageKey);
      }
    }
  }
  return keys;
})();

export function isBuiltInSeedArticleId(articleId: string): boolean {
  return SEED_ARTICLE_ID_SET.has(articleId);
}

export function isBuiltInSeedAssetKey(r2Key: string): boolean {
  if (SEED_ASSET_KEY_SET.has(r2Key)) return true;
  for (const seedId of SEED_ARTICLE_ID_SET) {
    if (r2Key.includes(`/articles/${seedId}/`) || r2Key.includes(seedId)) {
      return true;
    }
  }
  return false;
}

export function createSliceContext(
  set: StoreSet,
  get: StoreGet,
  runtime: StoreRuntime
): SliceContext {
  const persistCurrentState = async (): Promise<void> => {
    const epoch = runtime.storeResetEpoch;
    const state = get();
    if (epoch !== runtime.storeResetEpoch) return;
    await savePersistedLocalState({
      articles: state.articles,
      bundlesById: state.bundlesById,
      lexicalLedger: state.lexicalLedger,
      dossiers: state.dossiers,
      thesisCards: state.thesisCards,
      commuteFlags: state.commuteFlags,
      unlockedKana: state.unlockedKana,
      unlockedPhonemes: state.unlockedPhonemes,
      trackAResults: state.trackAResults,
      trackBThreads: state.trackBThreads,
      localVoiceMemos: state.localVoiceMemos,
    }).catch(() => undefined);
  };

  const buildSupabaseStatusPatchSender = (): StatusPatchSender => ({
    updateArticleStatus: async (articleId, patch, userId = USER_ID) => {
      const ok = await updateArticleStatusInSupabase(
        articleId,
        {
          read_status: patch.read_status,
          is_pinned: patch.is_pinned,
        },
        userId
      );
      if (!ok) {
        throw new api.ApiError("Supabase article status update failed", 503, true);
      }
      const art = get().articles.find((a) => a.id === articleId);
      if (!art) {
        throw new api.ApiError("Article not found locally", 404, false);
      }
      return {
        article: {
          ...art,
          read_status: patch.read_status ?? art.read_status,
          is_pinned: patch.is_pinned ?? art.is_pinned,
        },
      };
    },
    updateCommuteFlagStatus: async (flagId, inboxStatus, userId = USER_ID) => {
      const ok = await updateCommuteFlagStatusInSupabase(
        flagId,
        inboxStatus,
        userId
      );
      if (!ok) {
        throw new api.ApiError("Supabase flag status update failed", 503, true);
      }
      const existing = get().commuteFlags.find((f) => f.id === flagId);
      const updatedFlag: CommuteFlagRow = existing
        ? { ...existing, inbox_status: inboxStatus }
        : {
            id: flagId,
            user_id: userId,
            article_id: get().activeArticleId ?? SEED_ARTICLES[0].id,
            paragraph_id: "p1",
            sentence_id: null,
            selected_text: null,
            audio_sec: null,
            track_hint: "both",
            voice_memo_r2_key: null,
            voice_memo_transcript: null,
            prewarmed_blue_card: null,
            prewarmed_gold_card: null,
            inbox_status: inboxStatus,
            created_at: new Date().toISOString(),
          };
      return { flag: updatedFlag };
    },
  });

  const buildSupabaseOutboxSender = (): FlushOutboxSender => ({
    ...buildSupabaseStatusPatchSender(),
    postFsrsEvents: async (events, userId = USER_ID) => {
      // M4: Prefer append-only fsrs_event_inbox so Python FSRS6Engine stays the sole writer of FSRS state
      const enqueuedInbox = await enqueueFsrsEventsToSupabaseInbox(
        events,
        userId
      );
      if (enqueuedInbox) {
        return {
          applied: events.length,
          skipped_duplicates: 0,
          updated_items: [],
        };
      }
      // Fallback for legacy/mocked Supabase clients without fsrs_event_inbox
      const state = get();
      let applied = 0;
      for (const evt of events) {
        if (evt.kind === "thesis_review" && evt.thesis_card_id) {
          const card = state.thesisCards.find(
            (c) => c.id === evt.thesis_card_id
          );
          if (card) {
            const ok = await upsertThesisCardToSupabase(card, userId);
            if (!ok) {
              throw new api.ApiError(
                "Supabase thesis card sync failed",
                503,
                true
              );
            }
          }
          applied += 1;
        } else if (evt.lang && evt.lemma) {
          const row = state.lexicalLedger.find(
            (l) =>
              l.lang === evt.lang &&
              l.lemma.trim().toLowerCase() === evt.lemma!.trim().toLowerCase()
          );
          if (row) {
            const ok = await upsertLexicalRowToSupabase(row, userId);
            if (!ok) {
              throw new api.ApiError(
                "Supabase lexical ledger sync failed",
                503,
                true
              );
            }
          }
          applied += 1;
        } else {
          applied += 1;
        }
      }
      return { applied, skipped_duplicates: 0, updated_items: [] };
    },
    createCommuteFlag: async (req) => {
      const uid = req.user_id ?? USER_ID;
      const fid = req.event_id
        ? deterministicFlagId(uid, req.event_id)
        : makeUuid();
      const existing = get().commuteFlags.find((f) => f.id === fid);
      let stagedMemoRef: string | null = existing?.voice_memo_r2_key ?? null;
      if (req.voice_memo_base64 && !stagedMemoRef) {
        stagedMemoRef = await uploadMobileMemoToSupabaseSync(
          fid,
          req.voice_memo_base64,
          uid,
          req.voice_memo_mime_type
        );
      }
      const flag: CommuteFlagRow = existing
        ? {
            ...existing,
            voice_memo_r2_key: stagedMemoRef ?? existing.voice_memo_r2_key,
          }
        : {
            id: fid,
            user_id: uid,
            article_id: req.article_id,
            paragraph_id: req.paragraph_id,
            sentence_id: req.sentence_id ?? null,
            selected_text: req.selected_text ?? null,
            audio_sec: req.audio_sec ?? null,
            track_hint: req.track_hint ?? "both",
            voice_memo_r2_key: stagedMemoRef,
            voice_memo_transcript: req.voice_memo_base64
              ? "[语音备忘待转写]"
              : null,
            prewarmed_blue_card: null,
            prewarmed_gold_card: null,
            inbox_status: "pending",
            created_at: new Date().toISOString(),
          };
      const ok = await upsertCommuteFlagToSupabase(flag, uid);
      if (!ok) {
        throw new api.ApiError("Supabase commute flag sync failed", 503, true);
      }
      return { flag };
    },
  });

  const teardownBridgeListeners = async (): Promise<void> => {
    const fns = runtime.bridgeCleanupFns;
    runtime.bridgeCleanupFns = [];
    runtime.bridgeListenersInitialized = false;
    for (const fn of fns) {
      await fn().catch(() => undefined);
    }
  };

  const ensureBridgeListeners = async (): Promise<void> => {
    if (runtime.bridgeListenersInitialized) return;
    runtime.bridgeListenersInitialized = true;

    const doubleTapHandle = await nativeAudioBridge.addListener(
      "onDoubleTapFlag",
      (evt) => {
        const state = get();
        const articleId = evt.articleId || state.activeArticleId || "";
        if (!articleId) return;
        const bundle = state.bundlesById[articleId];
        const resolvedPid =
          evt.paragraphId && evt.paragraphId.trim()
            ? evt.paragraphId
            : resolveParagraphIdAtSec(bundle, evt.currentPositionSec);
        void state.flagMoment({
          articleId,
          paragraphId: resolvedPid,
          audioSec: evt.currentPositionSec,
          trackHint: "both",
        });
      }
    );

    const progressHandle = await nativeAudioBridge.addListener(
      "onPlaybackProgress",
      (evt) => {
        const state = get();
        const aid = evt.articleId || state.audioState.articleId || "";
        const bundle = aid ? state.bundlesById[aid] : undefined;
        const resolvedPid =
          evt.paragraphId && evt.paragraphId.trim()
            ? evt.paragraphId
            : resolveParagraphIdAtSec(
                bundle,
                evt.positionSec,
                state.audioState.paragraphId ?? "p1"
              );
        set((prev) => ({
          audioState: {
            ...prev.audioState,
            articleId: evt.articleId || prev.audioState.articleId,
            paragraphId: resolvedPid,
            positionSec: evt.positionSec,
            isPlaying: evt.isPlaying,
            durationSec:
              bundle?.audioTrack?.durationSec ??
              prev.audioState.durationSec,
          },
        }));
      }
    );

    const completeHandle = await nativeAudioBridge.addListener(
      "onPlaybackComplete",
      (evt) => {
        const state = get();
        set((prev) => ({
          audioState: { ...prev.audioState, isPlaying: false },
        }));

        const loopArticles = state.articles.filter(
          (a) =>
            a.read_status === "fluency_loop" &&
            a.funnel_stage !== "COLD_ARCHIVE"
        );
        const curIdx = loopArticles.findIndex((a) => a.id === evt.articleId);
        if (curIdx >= 0 && loopArticles.length > 1) {
          const nextArt = loopArticles[(curIdx + 1) % loopArticles.length];
          if (nextArt) {
            void get().playArticleParagraph(nextArt.id, "p1", 0);
          }
        }
      }
    );

    const ttsStatusHandle = await nativeAudioBridge.addListener(
      "onTtsStatus",
      (evt) => {
        if (evt.available) {
          set({ ttsNotice: null });
          return;
        }
        if (evt.reason === "missing_language_data") {
          const label = formatTtsLangLabel(evt.lang);
          set({
            ttsNotice: `系统缺少${label}离线语音包，请在手机「系统设置 → 文字转语音」中下载${label}语音数据。`,
          });
        } else if (evt.reason === "init_failed") {
          set({
            ttsNotice: "系统语音朗读引擎初始化失败，请检查手机语音设置后重试。",
          });
        }
      }
    );

    runtime.bridgeCleanupFns = [
      doubleTapHandle.remove,
      progressHandle.remove,
      completeHandle.remove,
      ttsStatusHandle.remove,
    ];
  };

  const enqueueFsrsEvent = async (item: FsrsEventItem): Promise<void> => {
    const evt: OutboxEvent = {
      id: item.event_id,
      type: "fsrs_event",
      createdAt: item.created_at ?? new Date().toISOString(),
      payload: item,
    };
    const res = await enqueueOutboxEvent(evt);
    const telemetry = await getStorageTelemetry();
    set({
      outbox: res.events,
      pendingOutboxCount: res.events.length,
      storageTelemetry: telemetry,
    });
  };

  return {
    runtime,
    persistCurrentState,
    buildSupabaseStatusPatchSender,
    buildSupabaseOutboxSender,
    ensureBridgeListeners,
    teardownBridgeListeners,
    enqueueFsrsEvent,
  };
}
