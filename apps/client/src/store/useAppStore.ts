import { create } from "zustand";
import {
  DEFAULT_USER_ID,
  type CommuteFlagRow,
  type CoreLang,
  type DashboardMetricsResponse,
  type DossierPurifyRequest,
  type DossierPurifyResponse,
  type DossierRow,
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
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import {
  extractTextFromPdf,
  fetchAndExtractWebArticle,
  lookupWordDefinition,
  parseLocalArticleToBundle,
  pullLiveRssArticles,
  translateTextOnline,
  type WordLookupResult,
} from "@/lib/localArticleParser";
import {
  clearPersistedLocalState,
  loadLocalVoiceMemo,
  loadPersistedLocalState,
  saveLocalVoiceMemo,
  savePersistedLocalState,
  type LocalVoiceMemoRecord,
} from "@/lib/localPersistence";
import {
  analyzeTrackACascade,
  analyzeTrackBCascade,
} from "@/lib/localStudyAnalyzer";
import {
  exportDossierMarkdown as exportDossierMarkdownLib,
  type ExportMarkdownResult,
} from "@/lib/markdownExporter";
import {
  FALLBACK_OPUS_MEMO_BASE64,
  nativeAudioBridge,
} from "@/lib/nativeAudioBridge";
import {
  deterministicFlagId,
  enqueueOutboxEvent,
  enqueueStatusPatch,
  flushOutbox as flushOutboxLib,
  flushPendingStatusPatches,
  getOutboxEventId,
  getStorageTelemetry,
  isPermanentClientError,
  listOutboxEvents,
  listPendingStatusPatches,
  removePendingStatusPatch,
  syncMagazine,
  updateLocalArticleMeta,
  type FlushOutboxResult,
  type FlushOutboxSender,
  type MagazineTelemetry,
  type PendingStatusPatch,
  type StatusPatchSender,
} from "@/lib/offlineMagazine";
import {
  SEED_ARTICLES,
  SEED_BUNDLES_BY_ID,
  SEED_COMMUTE_FLAGS,
  SEED_DASHBOARD_METRICS,
  SEED_DOSSIERS,
  SEED_LEXICAL_LEDGER,
  SEED_THESIS_CARDS,
  computeDynamicDashboardMetrics,
} from "@/lib/seedData";
import {
  fetchActiveMagazineFromSupabase,
  fetchCommuteFlagsFromSupabase,
  fetchDossiersFromSupabase,
  fetchLexicalLedgerFromSupabase,
  fetchUserKanaPhonicsFromSupabase,
  isSupabaseConfigured,
  syncKanaPhonicsToSupabase,
  updateArticleStatusInSupabase,
  updateCommuteFlagStatusInSupabase,
  upsertArticleToSupabase,
  upsertCommuteFlagToSupabase,
  upsertDossierToSupabase,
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

export interface AppState {
  // Articles & active bundle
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

  // Audio, TTS & NativeBridge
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

  // Dictionary, Translation, FSRS & Outbox
  lexicalLedger: LexicalLedgerRow[];
  outbox: OutboxEvent[];
  pendingOutboxCount: number;
  lookedUpKeysInPass: Record<string, boolean>;
  lookupAnyWord: (rawWord: string, lang: CoreLang) => Promise<WordLookupResult>;
  addWordToLexicalLedger: (params: {
    lang: CoreLang;
    lemma: string;
    surfaceForm?: string;
    meaningZh?: string;
    phonetic?: string;
  }) => Promise<void>;
  translateSentence: (
    articleId: string,
    paragraphId: string,
    sentenceId: string
  ) => Promise<string | null>;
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
  slashMastered: (lang: CoreLang, lemma: string) => Promise<void>;
  reviewThesisCard: (
    thesisCardId: string,
    rating: FsrsRating
  ) => Promise<void>;
  reviewLexicalCard: (
    lang: CoreLang,
    lemma: string,
    rating: FsrsRating
  ) => Promise<void>;
  flushOutbox: () => Promise<FlushOutboxResult>;

  // Commute Flags & Inbox
  commuteFlags: CommuteFlagRow[];
  flagMoment: (params: {
    articleId: string;
    paragraphId: string;
    sentenceId?: string | null;
    selectedText?: string | null;
    audioSec?: number | null;
    trackHint?: TrackHint;
    voiceMemoBase64?: string | null;
  }) => Promise<CommuteFlagRow>;
  resolveFlag: (flagId: string) => Promise<void>;

  // Workbench Dual-Track
  trackAResults: Record<string, TrackAResponse>;
  trackBThreads: Record<string, TrackBThreadItem[]>;
  runTrackA: (req: TrackARequest, cacheKey?: string) => Promise<TrackAResponse>;
  runTrackB: (
    req: TrackBRequest,
    threadKey?: string
  ) => Promise<TrackBThreadItem>;
  previewTts: (req: TtsPreviewRequest) => Promise<TtsPreviewResponse>;

  // Dossiers & Thesis Cards
  dossiers: DossierRow[];
  thesisCards: ThesisCardRow[];
  purifyToDossier: (
    req: DossierPurifyRequest
  ) => Promise<DossierPurifyResponse>;
  exportDossierMarkdown: (
    dossierId: string
  ) => Promise<ExportMarkdownResult | null>;

  // Dashboard & Kana/Phonics Matrix
  dashboardMetrics: DashboardMetricsResponse;
  unlockedKana: string[];
  unlockedPhonemes: string[];
  toggleKana: (kana: string) => void;
  togglePhoneme: (phoneme: string) => void;
  refreshDashboardMetrics: () => Promise<void>;

  // UI Navigation / View Mode & Telemetry
  viewModeOverride: ViewModeOverride;
  desktopTab: DesktopTab;
  commuteSubView: CommuteSubView;
  isOfflineSimulated: boolean;
  storageTelemetry: MagazineTelemetry;
  setViewModeOverride: (mode: ViewModeOverride) => void;
  setDesktopTab: (tab: DesktopTab) => void;
  setCommuteSubView: (view: CommuteSubView) => void;
  setOfflineSimulated: (offline: boolean) => void;
  setArticleReadStatus: (
    articleId: string,
    readStatus: ReadStatus
  ) => Promise<void>;
  toggleArticleReadStatus: (articleId: string) => Promise<void>;
  toggleArticleFluencyLoop: (articleId: string) => Promise<void>;
  syncOfflineMagazine: () => Promise<void>;
  initializeApp: () => Promise<void>;
  resetStoreForTesting: () => void;
}

export function stabilityToScaffoldTier(stability: number): ScaffoldTier {
  if (stability < 2.0) return 0;
  if (stability < 10.0) return 1;
  if (stability < 21.0) return 2;
  return 3;
}

function makeUuid(): string {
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

function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  return Math.min(2.0, Math.max(0.5, Number(rate.toFixed(2))));
}

function formatTtsLangLabel(lang?: TtsLang): string {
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

function isPlaceholderTranslation(text: string | null | undefined): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  return (
    trimmed.startsWith("点击句子下方「译文」") ||
    trimmed.startsWith("关键词参考：") ||
    trimmed.startsWith("已保存链接")
  );
}

function createDefaultTelemetry(): MagazineTelemetry {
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

function cloneSeedBundles(): Record<string, StudyBundle> {
  return JSON.parse(JSON.stringify(SEED_BUNDLES_BY_ID)) as Record<
    string,
    StudyBundle
  >;
}

function buildDynamicMetricsFromSlice(slice: {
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

function buildTtsPlaybackPlan(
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

function updateBundleTargetsForLemma(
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

function applyOptimisticLexicalUpdate(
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

function resolveParagraphIdAtSec(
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

function findSentenceInBundle(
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

function applyPendingArticlePatches(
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

function applyPendingFlagPatches(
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

function mergeArticlesPreservingLocal(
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

function mergeLexicalLedgers(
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

function mergeById<T extends { id: string }>(remote: T[], local: T[]): T[] {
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

function isBuiltInSeedArticleId(articleId: string): boolean {
  return SEED_ARTICLE_ID_SET.has(articleId);
}

function isBuiltInSeedAssetKey(r2Key: string): boolean {
  if (SEED_ASSET_KEY_SET.has(r2Key)) return true;
  for (const seedId of SEED_ARTICLE_ID_SET) {
    if (r2Key.includes(`/articles/${seedId}/`) || r2Key.includes(seedId)) {
      return true;
    }
  }
  return false;
}

let bridgeCleanupFns: Array<() => Promise<void>> = [];
let bridgeListenersInitialized = false;
let loadedAudioArticleId: string | null = null;
let storeResetEpoch = 0;
let pendingClearStatePromise: Promise<void> | null = null;

async function teardownBridgeListeners(): Promise<void> {
  const fns = bridgeCleanupFns;
  bridgeCleanupFns = [];
  bridgeListenersInitialized = false;
  for (const fn of fns) {
    await fn().catch(() => undefined);
  }
}

export const useAppStore = create<AppState>((set, get) => {
  const initialBundles = cloneSeedBundles();
  const initialArticleId = SEED_ARTICLES[0]?.id ?? null;

  const persistCurrentState = async (): Promise<void> => {
    const epoch = storeResetEpoch;
    const state = get();
    if (epoch !== storeResetEpoch) return;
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
      const flag: CommuteFlagRow = existing ?? {
        id: fid,
        user_id: uid,
        article_id: req.article_id,
        paragraph_id: req.paragraph_id,
        sentence_id: req.sentence_id ?? null,
        selected_text: req.selected_text ?? null,
        audio_sec: req.audio_sec ?? null,
        track_hint: req.track_hint ?? "both",
        voice_memo_r2_key: null,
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

  const ensureBridgeListeners = async (): Promise<void> => {
    if (bridgeListenersInitialized) return;
    bridgeListenersInitialized = true;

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

    bridgeCleanupFns = [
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
    articles: [...SEED_ARTICLES],
    activeArticleId: initialArticleId,
    bundlesById: initialBundles,
    activeBundle: initialArticleId ? initialBundles[initialArticleId] ?? null : null,

    audioState: {
      articleId: initialArticleId,
      paragraphId: "p1",
      positionSec: 0,
      isPlaying: false,
      durationSec:
        (initialArticleId &&
          initialBundles[initialArticleId]?.audioTrack?.durationSec) ||
        0,
    },
    playbackRate: 1.0,
    ttsNotice: null,
    clearTtsNotice: () => set({ ttsNotice: null }),
    localVoiceMemos: {},
    isRecordingMemo: false,

    lexicalLedger: [...SEED_LEXICAL_LEDGER],
    outbox: [],
    pendingOutboxCount: 0,
    lookedUpKeysInPass: {},

    commuteFlags: [...SEED_COMMUTE_FLAGS],
    trackAResults: {},
    trackBThreads: {},

    dossiers: [...SEED_DOSSIERS],
    thesisCards: [...SEED_THESIS_CARDS],

    dashboardMetrics: structuredClone(SEED_DASHBOARD_METRICS),
    unlockedKana: [...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_kana],
    unlockedPhonemes: [
      ...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_phonemes,
    ],

    viewModeOverride: "auto",
    desktopTab: "workbench",
    commuteSubView: "feed",
    isOfflineSimulated: false,
    storageTelemetry: createDefaultTelemetry(),

    selectArticle: async (id: string) => {
      const state = get();
      let bundle: StudyBundle | null = state.bundlesById[id] ?? null;

      if (
        !bundle &&
        !state.isOfflineSimulated &&
        isWorkerReachableConfigured()
      ) {
        try {
          bundle = await api.fetchArticleBundle(id, USER_ID);
        } catch {
          bundle = null;
        }
      }

      set((prev) => {
        const nextBundles = bundle
          ? { ...prev.bundlesById, [id]: bundle }
          : prev.bundlesById;
        return {
          activeArticleId: id,
          bundlesById: nextBundles,
          activeBundle: nextBundles[id] ?? null,
          lookedUpKeysInPass:
            prev.activeArticleId !== id ? {} : prev.lookedUpKeysInPass,
        };
      });
    },

    refreshArticles: async () => {
      if (get().isOfflineSimulated) return;

      if (isWorkerReachableConfigured()) {
        await flushPendingStatusPatches(
          {
            updateArticleStatus: api.updateArticleStatus,
            updateCommuteFlagStatus: api.updateCommuteFlagStatus,
          },
          USER_ID
        );
      } else if (isSupabaseConfigured()) {
        await flushPendingStatusPatches(
          buildSupabaseStatusPatchSender(),
          USER_ID
        );
      }

      let remoteArticles: StudyArticleRow[] | null = null;
      if (isWorkerReachableConfigured()) {
        try {
          const res = await api.fetchArticles({ userId: USER_ID });
          remoteArticles = res.articles;
        } catch {
          remoteArticles = await fetchActiveMagazineFromSupabase(USER_ID);
        }
      } else {
        remoteArticles = await fetchActiveMagazineFromSupabase(USER_ID);
      }

      if (remoteArticles && remoteArticles.length > 0) {
        const remainingPatches = await listPendingStatusPatches(
          undefined,
          USER_ID
        );
        const mergedWithLocal = mergeArticlesPreservingLocal(
          remoteArticles,
          get().articles
        );
        const mergedArticles = applyPendingArticlePatches(
          mergedWithLocal,
          remainingPatches
        );

        const currentBundles = { ...get().bundlesById };
        if (isWorkerReachableConfigured()) {
          for (const art of mergedArticles) {
            if (!currentBundles[art.id]) {
              try {
                currentBundles[art.id] = await api.fetchArticleBundle(
                  art.id,
                  USER_ID
                );
              } catch {
                // Skip unreachable individual bundle
              }
            }
          }
        }

        const activeId = get().activeArticleId ?? mergedArticles[0]?.id ?? null;
        set((prev) => ({
          articles: mergedArticles,
          bundlesById: currentBundles,
          activeArticleId: activeId,
          activeBundle: activeId ? currentBundles[activeId] ?? null : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: mergedArticles,
          }),
        }));
        await persistCurrentState();
      }

      await get().syncOfflineMagazine();
    },

    ingestUrl: async (req: IngestUrlRequest): Promise<IngestArticleResult> => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.ingestUrl(req);
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await persistCurrentState();
          void upsertArticleToSupabase(res.article, USER_ID);
          return res;
        } catch {
          // Fall through to client-side direct extractor
        }
      }

      if (!state.isOfflineSimulated) {
        const extracted = await fetchAndExtractWebArticle(req.url);
        if (extracted.ok && extracted.text.trim().length > 0) {
          const parsed = parseLocalArticleToBundle({
            userId: req.user_id ?? USER_ID,
            title: req.title?.trim() || extracted.title,
            rawText: extracted.text,
            originalUrl: req.url,
            publisher: extracted.sourceName,
            lang: req.lang ?? extracted.lang,
            domain: req.domain ?? extracted.domain,
            ingestOrigin: "manual_url",
            isPinned: req.is_pinned ?? true,
            lexicalLedger: get().lexicalLedger,
          });

          set((prev) => {
            const nextArticles = [
              parsed.article,
              ...prev.articles.filter((a) => a.id !== parsed.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [parsed.article.id]: parsed.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: parsed.article.id,
              activeBundle: parsed.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await persistCurrentState();
          void upsertArticleToSupabase(parsed.article, USER_ID);
          return parsed;
        }

        const warning =
          extracted.error ||
          "该网页受付费墙或访问限制，暂无法直接抓取正文，建议使用「粘贴正文」导入全文。";
        const fallbackParsed = parseLocalArticleToBundle({
          userId: req.user_id ?? USER_ID,
          title: req.title?.trim() || extracted.title || `已保存链接：${req.url}`,
          rawText: warning,
          originalUrl: req.url,
          publisher: extracted.sourceName || "手动导入",
          lang: req.lang ?? extracted.lang ?? "en",
          domain: req.domain ?? extracted.domain ?? "finance",
          ingestOrigin: "manual_url",
          isPinned: req.is_pinned ?? true,
          lexicalLedger: get().lexicalLedger,
        });
        set((prev) => {
          const nextArticles = [fallbackParsed.article, ...prev.articles];
          const nextBundles = {
            ...prev.bundlesById,
            [fallbackParsed.article.id]: fallbackParsed.bundle,
          };
          return {
            articles: nextArticles,
            bundlesById: nextBundles,
            activeArticleId: fallbackParsed.article.id,
            activeBundle: fallbackParsed.bundle,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              ...prev,
              articles: nextArticles,
            }),
          };
        });
        await persistCurrentState();
        void upsertArticleToSupabase(fallbackParsed.article, USER_ID);
        return { ...fallbackParsed, fetchWarning: warning };
      }

      // Offline simulated fallback: save bookmark cleanly with honest Chinese notice
      const warning =
        "当前处于离线模式，已先保存原文链接；如需立即精读，请切换「粘贴正文」导入全文。";
      const offlineParsed = parseLocalArticleToBundle({
        userId: req.user_id ?? USER_ID,
        title: req.title?.trim() || `离线链接：${req.url}`,
        rawText: warning,
        originalUrl: req.url,
        publisher: "手动导入",
        lang: req.lang ?? "en",
        domain: req.domain ?? "finance",
        ingestOrigin: "manual_url",
        isPinned: req.is_pinned ?? true,
        lexicalLedger: get().lexicalLedger,
      });

      set((prev) => {
        const nextArticles = [offlineParsed.article, ...prev.articles];
        const nextBundles = {
          ...prev.bundlesById,
          [offlineParsed.article.id]: offlineParsed.bundle,
        };
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          activeArticleId: offlineParsed.article.id,
          activeBundle: offlineParsed.bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await persistCurrentState();
      return { ...offlineParsed, fetchWarning: warning };
    },

    ingestBookmarklet: async (
      req: IngestBookmarkletRequest
    ): Promise<IngestArticleResult> => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.ingestBookmarklet(req);
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await persistCurrentState();
          void upsertArticleToSupabase(res.article, USER_ID);
          return res;
        } catch {
          // Fall through to local multi-paragraph parser
        }
      }

      const contentText = req.content_text?.trim() ?? "";
      if (contentText.length > 0) {
        const parsed = parseLocalArticleToBundle({
          userId: req.user_id ?? USER_ID,
          title: req.title?.trim() || undefined,
          rawText: contentText,
          originalUrl: req.url?.trim() || null,
          lang: req.lang ?? "auto",
          domain: req.domain ?? "auto",
          ingestOrigin: "bookmarklet",
          isPinned: true,
          lexicalLedger: get().lexicalLedger,
        });

        set((prev) => {
          const nextArticles = [
            parsed.article,
            ...prev.articles.filter((a) => a.id !== parsed.article.id),
          ];
          const nextBundles = {
            ...prev.bundlesById,
            [parsed.article.id]: parsed.bundle,
          };
          return {
            articles: nextArticles,
            bundlesById: nextBundles,
            activeArticleId: parsed.article.id,
            activeBundle: parsed.bundle,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              ...prev,
              articles: nextArticles,
            }),
          };
        });
        await persistCurrentState();
        if (!state.isOfflineSimulated) {
          void upsertArticleToSupabase(parsed.article, USER_ID);
        }
        return parsed;
      }

      // Only fall back to URL extraction when content_text was left blank
      if (req.url?.trim()) {
        return get().ingestUrl({
          user_id: req.user_id,
          url: req.url.trim(),
          title: req.title ?? "网页剪藏",
          domain: req.domain,
          lang: req.lang,
          is_pinned: true,
        });
      }

      const emptyParsed = parseLocalArticleToBundle({
        userId: req.user_id ?? USER_ID,
        title: req.title?.trim() || "空白粘贴文章",
        rawText: req.title?.trim() || "请粘贴文章正文内容。",
        originalUrl: null,
        lang: req.lang ?? "auto",
        domain: req.domain ?? "finance",
        ingestOrigin: "bookmarklet",
        isPinned: true,
        lexicalLedger: get().lexicalLedger,
      });
      set((prev) => {
        const nextArticles = [emptyParsed.article, ...prev.articles];
        return {
          articles: nextArticles,
          bundlesById: {
            ...prev.bundlesById,
            [emptyParsed.article.id]: emptyParsed.bundle,
          },
          activeArticleId: emptyParsed.article.id,
          activeBundle: emptyParsed.bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await persistCurrentState();
      return emptyParsed;
    },

    ingestPdf: async (
      file: File | Blob,
      meta?: IngestPdfOptions
    ): Promise<IngestArticleResult> => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.ingestPdf(file, meta);
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await persistCurrentState();
          void upsertArticleToSupabase(res.article, USER_ID);
          return res;
        } catch {
          // Fall through to real client-side PDF text extraction
        }
      }

      const fileName =
        typeof File !== "undefined" && file instanceof File
          ? file.name
          : "uploaded.pdf";
      const extracted = await extractTextFromPdf(file, fileName);
      const explicitTitle = meta?.title?.trim();
      const effectiveTitle =
        explicitTitle || (extracted.ok ? extracted.title : fileName) || fileName;

      const parsed = parseLocalArticleToBundle({
        userId: meta?.user_id ?? USER_ID,
        title: effectiveTitle,
        rawText:
          extracted.ok && extracted.text.trim().length > 0
            ? extracted.text
            : extracted.error ||
              "未能从该 PDF 提取到可选中文字（可能是纯图片扫描件），建议复制文本后使用「粘贴正文」导入。",
        originalUrl: `local-pdf://${fileName}`,
        publisher: extracted.ok
          ? `本地 PDF · 共 ${extracted.pageCount} 页`
          : "本地 PDF",
        lang:
          meta?.lang && meta.lang !== "auto"
            ? meta.lang
            : extracted.ok
            ? extracted.lang
            : "en",
        domain: meta?.domain ?? extracted.domain ?? "ai",
        ingestOrigin: "manual_pdf",
        hasLocalPdf: true,
        isPinned: true,
        lexicalLedger: get().lexicalLedger,
      });

      set((prev) => {
        const nextArticles = [
          parsed.article,
          ...prev.articles.filter((a) => a.id !== parsed.article.id),
        ];
        const nextBundles = {
          ...prev.bundlesById,
          [parsed.article.id]: parsed.bundle,
        };
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          activeArticleId: parsed.article.id,
          activeBundle: parsed.bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await persistCurrentState();
      if (!state.isOfflineSimulated) {
        void upsertArticleToSupabase(parsed.article, USER_ID);
      }

      return {
        ...parsed,
        pageCount: extracted.pageCount,
        fetchWarning: extracted.ok ? undefined : extracted.error,
      };
    },

    pullLiveNews: async (langFilter: CoreLang | "all" = "all") => {
      const state = get();
      if (state.isOfflineSimulated) {
        return {
          addedCount: 0,
          message: "当前处于离线模式，关闭离线模式即可拉取最新外刊。",
        };
      }

      const existingUrls = new Set<string>();
      const existingTitles = new Set<string>();
      for (const art of state.articles) {
        if (art.original_url) existingUrls.add(art.original_url);
        existingTitles.add(art.title.trim().toLowerCase());
      }

      const res = await pullLiveRssArticles({
        langFilter,
        maxItems: 6,
        lexicalLedger: state.lexicalLedger,
        existingUrls,
      });

      const freshItems = res.items.filter(
        (it) => !existingTitles.has(it.article.title.trim().toLowerCase())
      );

      if (freshItems.length === 0) {
        return {
          addedCount: 0,
          message:
            res.error ||
            (res.fetchedFeeds > 0
              ? "已是最新外刊列表，暂无新增文章。"
              : "暂时无法连接外刊订阅源，已保留本地精选文章。"),
        };
      }

      set((prev) => {
        const nextBundles = { ...prev.bundlesById };
        for (const item of freshItems) {
          nextBundles[item.article.id] = item.bundle;
        }
        const nextArticles = [
          ...freshItems.map((it) => it.article),
          ...prev.articles,
        ];
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });

      await persistCurrentState();
      for (const item of freshItems) {
        void upsertArticleToSupabase(item.article, USER_ID);
      }

      return {
        addedCount: freshItems.length,
        message: `已拉取 ${freshItems.length} 篇最新外刊`,
      };
    },

    playArticleParagraph: async (
      articleId: string,
      pid: string,
      startSec?: number
    ) => {
      await ensureBridgeListeners();
      const state = get();
      const bundle = state.bundlesById[articleId];
      const article = state.articles.find((a) => a.id === articleId);
      const plan = buildTtsPlaybackPlan(bundle, article, pid, startSec);

      const r2Key = article?.r2_audio_key ?? bundle?.audioTrack?.r2Key ?? null;
      const isSeedArticle = isBuiltInSeedArticleId(articleId);
      const hasRemoteMediaHost =
        Boolean(import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim()) ||
        isWorkerReachableConfigured();
      const filePath =
        !isSeedArticle &&
        !plan.forceDirectTts &&
        r2Key &&
        !state.isOfflineSimulated &&
        hasRemoteMediaHost
          ? api.getMediaUrl(r2Key)
          : `seed://${articleId}/${plan.forceDirectTts ? pid : "narration.opus"}`;

      loadedAudioArticleId = articleId;

      set({
        audioState: {
          articleId,
          paragraphId: pid,
          positionSec: plan.startSec,
          isPlaying: true,
          durationSec: plan.durationSec,
        },
      });

      await nativeAudioBridge.loadAndPlay({
        articleId,
        paragraphId: pid,
        filePath,
        startSec: plan.startSec,
        title: bundle?.title ?? article?.title,
        lang: plan.lang,
        playbackRate: state.playbackRate,
        ttsSegments: plan.segments,
      });
    },

    pauseAudio: async () => {
      await nativeAudioBridge.pause();
      set((prev) => ({
        audioState: { ...prev.audioState, isPlaying: false },
      }));
    },

    resumeAudio: async () => {
      const state = get();
      const targetArticleId =
        state.audioState.articleId ??
        state.activeArticleId ??
        state.articles[0]?.id ??
        null;

      // Cold-resume guard: if native/web engine hasn't loaded this article yet, load & play it cleanly
      if (targetArticleId && loadedAudioArticleId !== targetArticleId) {
        await get().playArticleParagraph(
          targetArticleId,
          state.audioState.paragraphId ?? "p1",
          state.audioState.positionSec
        );
        return;
      }

      await nativeAudioBridge.resume();
      set((prev) => ({
        audioState: { ...prev.audioState, isPlaying: true },
      }));
    },

    seekAudio: async (sec: number) => {
      const clamped = Math.max(0, sec);
      await nativeAudioBridge.seekTo({ positionSec: clamped });
      set((prev) => {
        const bundle = prev.audioState.articleId
          ? prev.bundlesById[prev.audioState.articleId]
          : undefined;
        return {
          audioState: {
            ...prev.audioState,
            positionSec: clamped,
            paragraphId: resolveParagraphIdAtSec(
              bundle,
              clamped,
              prev.audioState.paragraphId ?? "p1"
            ),
          },
        };
      });
    },

    setPlaybackRate: async (rate: number) => {
      const clamped = clampRate(rate);
      set({ playbackRate: clamped });
      await nativeAudioBridge.setPlaybackRate({ rate: clamped });
    },

    speakText: async (text: string, lang: TtsLang, rate?: number) => {
      const res = await nativeAudioBridge.speakText({
        text,
        lang,
        rate: rate ?? get().playbackRate,
      });
      if (!res.spoken && res.reason === "missing_language_data") {
        const label = formatTtsLangLabel(lang);
        set({
          ttsNotice: `系统缺少${label}离线语音包，请在手机「系统设置 → 文字转语音」中下载${label}语音数据。`,
        });
      } else if (!res.spoken && res.reason === "init_failed") {
        set({
          ttsNotice: "语音朗读引擎暂不可用，请检查设备语音设置。",
        });
      }
    },

    stopSpeech: async () => {
      await nativeAudioBridge.stopSpeech();
    },

    playVoiceMemo: async (flagId: string) => {
      let memo: LocalVoiceMemoRecord | null =
        get().localVoiceMemos[flagId] ?? null;
      if (!memo) {
        memo = await loadLocalVoiceMemo(flagId);
        if (memo) {
          set((prev) => ({
            localVoiceMemos: { ...prev.localVoiceMemos, [flagId]: memo! },
          }));
        }
      }
      if (!memo || !memo.base64Data) return false;
      return nativeAudioBridge.playAudioBase64(memo.base64Data, memo.mimeType);
    },

    stopVoiceMemoPlayback: () => {
      nativeAudioBridge.stopAudioBase64();
    },

    startVoiceMemo: async (flagId?: string) => {
      const id = flagId || makeUuid();
      const res = await nativeAudioBridge.startVoiceMemo({
        flagId: id,
        maxDurationSec: 10,
      });
      set({ isRecordingMemo: res.started });
      return res.started;
    },

    stopVoiceMemoAndFlag: async (params) => {
      const memo = await nativeAudioBridge.stopVoiceMemo();
      set({ isRecordingMemo: false });
      const state = get();
      const articleId =
        params.articleId ??
        state.audioState.articleId ??
        state.activeArticleId ??
        SEED_ARTICLES[0].id;
      const paragraphId =
        params.paragraphId ?? state.audioState.paragraphId ?? "p1";

      const createdFlag = await state.flagMoment({
        articleId,
        paragraphId,
        sentenceId: params.sentenceId ?? null,
        selectedText: params.selectedText ?? null,
        audioSec: state.audioState.positionSec,
        trackHint: params.trackHint ?? "both",
        voiceMemoBase64: memo.base64Data,
      });

      if (
        memo.base64Data &&
        memo.base64Data !== FALLBACK_OPUS_MEMO_BASE64 &&
        memo.base64Data.length > 32
      ) {
        const record: LocalVoiceMemoRecord = {
          flagId: createdFlag.id,
          articleId,
          base64Data: memo.base64Data,
          mimeType: memo.mimeType || "audio/ogg",
          durationSec: memo.durationSec,
          createdAt: new Date().toISOString(),
        };
        await saveLocalVoiceMemo(record).catch(() => undefined);
        set((prev) => ({
          localVoiceMemos: {
            ...prev.localVoiceMemos,
            [createdFlag.id]: record,
          },
        }));
        await persistCurrentState();
      }

      return createdFlag;
    },

    lookupAnyWord: async (rawWord: string, lang: CoreLang) => {
      const state = get();
      return lookupWordDefinition(rawWord, lang, state.lexicalLedger, {
        isOffline: state.isOfflineSimulated,
      });
    },

    addWordToLexicalLedger: async (params) => {
      const lemma = params.lemma.trim();
      if (!lemma) return;
      const nowIso = new Date().toISOString();
      const normalized = lemma.toLowerCase();

      let savedRow: LexicalLedgerRow | null = null;
      set((prev) => {
        const idx = prev.lexicalLedger.findIndex(
          (row) =>
            row.lang === params.lang &&
            row.lemma.trim().toLowerCase() === normalized
        );

        let nextLedger: LexicalLedgerRow[];
        let newTier: ScaffoldTier = 0;

        if (idx >= 0) {
          const existing = prev.lexicalLedger[idx];
          const surfaceForms =
            params.surfaceForm &&
            !existing.surface_forms.includes(params.surfaceForm)
              ? [...existing.surface_forms, params.surfaceForm]
              : existing.surface_forms;
          const updated: LexicalLedgerRow = {
            ...existing,
            surface_forms: surfaceForms,
            zh_core_gloss:
              params.meaningZh?.trim() || existing.zh_core_gloss || lemma,
            spoken_counterpart:
              existing.spoken_counterpart ?? params.phonetic?.trim() ?? null,
          };
          savedRow = updated;
          newTier = updated.scaffold_tier;
          nextLedger = prev.lexicalLedger.map((r, i) =>
            i === idx ? updated : r
          );
        } else {
          const created: LexicalLedgerRow = {
            id: makeUuid(),
            user_id: USER_ID || DEFAULT_USER_ID,
            lang: params.lang,
            lemma,
            surface_forms: params.surfaceForm
              ? Array.from(new Set([lemma, params.surfaceForm]))
              : [lemma],
            pos_or_kind: "vocab",
            zh_core_gloss: params.meaningZh?.trim() || lemma,
            spoken_counterpart: params.phonetic?.trim() || null,
            false_friend_note: null,
            scaffold_tier: 0,
            fsrs_state: 1,
            fsrs_stability: 1.0,
            fsrs_difficulty: 5.0,
            reps: 1,
            lapses: 0,
            last_review_at: nowIso,
            next_review_at: new Date(
              Date.now() + 24 * 3600 * 1000
            ).toISOString(),
            fsrs_card_raw: {},
          };
          savedRow = created;
          newTier = 0;
          nextLedger = [created, ...prev.lexicalLedger];
        }

        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          params.lang,
          lemma,
          newTier
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: nextLedger,
          }),
        };
      });

      await persistCurrentState();
      if (savedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(savedRow, USER_ID);
      }
    },

    translateSentence: async (
      articleId: string,
      paragraphId: string,
      sentenceId: string
    ) => {
      const state = get();
      const bundle = state.bundlesById[articleId];
      if (!bundle) return null;
      const para = bundle.paragraphs.find((p) => p.pid === paragraphId);
      const sent = para?.sentences.find((s) => s.sid === sentenceId);
      if (!sent) return null;

      if (!isPlaceholderTranslation(sent.zhTranslation)) {
        return sent.zhTranslation;
      }
      if (state.isOfflineSimulated) {
        return sent.zhTranslation || null;
      }

      const lang: CoreLang =
        bundle.lang === "ja" || bundle.lang === "de" ? bundle.lang : "en";
      const translated = await translateTextOnline(sent.rawText, lang);
      if (!translated) return null;

      set((prev) => {
        const curBundle = prev.bundlesById[articleId];
        if (!curBundle) return prev;
        const nextBundle: StudyBundle = {
          ...curBundle,
          paragraphs: curBundle.paragraphs.map((p) => {
            if (p.pid !== paragraphId) return p;
            return {
              ...p,
              sentences: p.sentences.map((s) =>
                s.sid === sentenceId ? { ...s, zhTranslation: translated } : s
              ),
            };
          }),
        };
        const nextBundles = { ...prev.bundlesById, [articleId]: nextBundle };
        return {
          bundlesById: nextBundles,
          activeBundle:
            prev.activeArticleId === articleId ? nextBundle : prev.activeBundle,
        };
      });

      await persistCurrentState();
      return translated;
    },

    recordLookup: async (
      lang: CoreLang,
      lemma: string,
      surfaceForm?: string,
      scope?: { articleId?: string; pid?: string }
    ) => {
      const eventId = makeUuid();
      const nowIso = new Date().toISOString();
      const normalizedLemma = lemma.trim().toLowerCase();
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const effectiveArticleId =
          scope?.articleId ?? prev.activeArticleId ?? "global";
        const effectivePid = scope?.pid ?? "*";
        const key = `${effectiveArticleId}:${effectivePid}:${lang}:${normalizedLemma}`;
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating: 1, isLapse: true, surfaceForm }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          lookedUpKeysInPass: { ...prev.lookedUpKeysInPass, [key]: true },
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await enqueueFsrsEvent({
        event_id: eventId,
        kind: "lookup",
        lang,
        lemma,
        rating: 1,
        surface_form: surfaceForm ?? null,
        created_at: nowIso,
      });
      await persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    recordParagraphPass: async (
      articleId: string,
      pid: string,
      targets: StudyTarget[]
    ) => {
      const state = get();
      const bundle = state.bundlesById[articleId];
      const lang: CoreLang =
        bundle?.lang === "ja" || bundle?.lang === "de" ? bundle.lang : "en";
      const nowIso = new Date().toISOString();

      const seenLemmas = new Set<string>();
      const eligible = targets.filter((t) => {
        if (t.scaffoldTier !== 1 && t.scaffoldTier !== 2) return false;
        const normalizedLemma = t.lemma.trim().toLowerCase();
        if (!normalizedLemma || seenLemmas.has(normalizedLemma)) return false;
        const exactKey = `${articleId}:${pid}:${lang}:${normalizedLemma}`;
        const wildcardKey = `${articleId}:*:${lang}:${normalizedLemma}`;
        if (
          state.lookedUpKeysInPass[exactKey] ||
          state.lookedUpKeysInPass[wildcardKey]
        ) {
          return false;
        }
        seenLemmas.add(normalizedLemma);
        return true;
      });

      const updatedRows: LexicalLedgerRow[] = [];

      for (const target of eligible) {
        set((prev) => {
          const res = applyOptimisticLexicalUpdate(
            prev.lexicalLedger,
            lang,
            target.lemma,
            { rating: 3 }
          );
          updatedRows.push(res.updatedRow);
          const nextBundles = updateBundleTargetsForLemma(
            prev.bundlesById,
            lang,
            target.lemma,
            res.newTier
          );
          return {
            lexicalLedger: res.nextLedger,
            bundlesById: nextBundles,
            activeBundle: prev.activeArticleId
              ? nextBundles[prev.activeArticleId] ?? null
              : null,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              ...prev,
              lexicalLedger: res.nextLedger,
            }),
          };
        });

        await enqueueFsrsEvent({
          event_id: `${articleId}:${pid}:pass:${target.lemma.trim().toLowerCase()}:${makeUuid()}`,
          kind: "paragraph_pass",
          lang,
          lemma: target.lemma,
          rating: 3,
          created_at: nowIso,
        });
      }

      set((prev) => {
        const nextLookedUp = { ...prev.lookedUpKeysInPass };
        for (const t of targets) {
          const normalizedLemma = t.lemma.trim().toLowerCase();
          delete nextLookedUp[`${articleId}:${pid}:${lang}:${normalizedLemma}`];
          delete nextLookedUp[`${articleId}:*:${lang}:${normalizedLemma}`];
        }
        return { lookedUpKeysInPass: nextLookedUp };
      });

      await persistCurrentState();
      if (!get().isOfflineSimulated) {
        for (const row of updatedRows) {
          void upsertLexicalRowToSupabase(row, USER_ID);
        }
      }
    },

    answerMcq: async (lang: CoreLang, lemma: string, isCorrect: boolean) => {
      const nowIso = new Date().toISOString();
      const rating: FsrsRating = isCorrect ? 3 : 1;
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: !isCorrect }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "mcq_answer",
        lang,
        lemma,
        rating,
        is_correct: isCorrect,
        created_at: nowIso,
      });
      await persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    slashMastered: async (lang: CoreLang, lemma: string) => {
      const nowIso = new Date().toISOString();
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { forceTier3Mastered: true }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          3
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "slash_mastered",
        lang,
        lemma,
        rating: 4,
        created_at: nowIso,
      });
      await persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    reviewLexicalCard: async (
      lang: CoreLang,
      lemma: string,
      rating: FsrsRating
    ) => {
      const nowIso = new Date().toISOString();
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: rating === 1 }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "card_review",
        lang,
        lemma,
        rating,
        created_at: nowIso,
      });
      await persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    reviewThesisCard: async (thesisCardId: string, rating: FsrsRating) => {
      const nowIso = new Date().toISOString();
      let updatedCard: ThesisCardRow | null = null;

      set((prev) => {
        const nextCards = prev.thesisCards.map((card) => {
          if (card.id !== thesisCardId) return card;
          const mult =
            rating === 1 ? 0.35 : rating === 2 ? 1.3 : rating === 3 ? 2.1 : 3.0;
          const nextStab = Number(
            Math.max(0.8, card.fsrs_stability * mult).toFixed(2)
          );
          const nextReviewAt = new Date(
            Date.now() + nextStab * 24 * 60 * 60 * 1000
          ).toISOString();
          updatedCard = {
            ...card,
            fsrs_stability: nextStab,
            next_review_at: nextReviewAt,
          };
          return updatedCard;
        });
        return {
          thesisCards: nextCards,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            thesisCards: nextCards,
          }),
        };
      });

      await enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "thesis_review",
        thesis_card_id: thesisCardId,
        rating,
        created_at: nowIso,
      });
      await persistCurrentState();
      if (updatedCard && !get().isOfflineSimulated) {
        void upsertThesisCardToSupabase(updatedCard, USER_ID);
      }
    },

    flushOutbox: async () => {
      if (get().isOfflineSimulated) {
        const current = await listOutboxEvents();
        const pendingPatches = await listPendingStatusPatches(
          undefined,
          USER_ID
        );
        return {
          flushedCount: 0,
          remainingCount: current.length,
          failedIds: current.map((e) => e.payload.event_id || e.id),
          quarantinedIds: [],
          remainingEvents: current,
          createdFlags: [],
          updatedFlags: [],
          statusPatchesFlushed: 0,
          statusPatchesRemaining: pendingPatches.length,
          statusPatchFailedIds: pendingPatches.map((p) => p.id),
          statusPatchQuarantinedIds: [],
        };
      }

      const sender: FlushOutboxSender =
        !isWorkerReachableConfigured() && isSupabaseConfigured()
          ? buildSupabaseOutboxSender()
          : {
              postFsrsEvents: api.postFsrsEvents,
              createCommuteFlag: api.createCommuteFlag,
              updateArticleStatus: api.updateArticleStatus,
              updateCommuteFlagStatus: api.updateCommuteFlagStatus,
            };

      const result = await flushOutboxLib(sender, USER_ID);
      const remainingPatches = await listPendingStatusPatches(
        undefined,
        USER_ID
      );
      const telemetry = await getStorageTelemetry();
      set((prev) => {
        const createdFlags = result.createdFlags ?? [];
        const updatedFlags = result.updatedFlags ?? [];
        const reconciledById = new Map<string, CommuteFlagRow>();
        for (const flag of createdFlags) {
          reconciledById.set(flag.id, flag);
        }
        for (const flag of updatedFlags) {
          reconciledById.set(flag.id, flag);
        }

        let nextFlags = prev.commuteFlags;
        if (reconciledById.size > 0) {
          const seenIds = new Set<string>();
          const updatedExisting = prev.commuteFlags.map((existing) => {
            const serverFlag = reconciledById.get(existing.id);
            if (!serverFlag) return existing;
            seenIds.add(existing.id);
            return serverFlag;
          });
          const newlyCreated = createdFlags.filter((f) => !seenIds.has(f.id));
          nextFlags = [
            ...newlyCreated.map((f) => reconciledById.get(f.id) ?? f),
            ...updatedExisting,
          ];
        }
        nextFlags = applyPendingFlagPatches(nextFlags, remainingPatches);

        return {
          outbox: result.remainingEvents,
          pendingOutboxCount: result.remainingCount,
          commuteFlags: nextFlags,
          storageTelemetry: telemetry,
        };
      });
      await persistCurrentState();
      return result;
    },

    flagMoment: async (params) => {
      await nativeAudioBridge.triggerHapticFlagFeedback();

      const eventId = makeUuid();
      const nowIso = new Date().toISOString();
      const trackHint = params.trackHint ?? "both";
      const optimisticFlag: CommuteFlagRow = {
        id: deterministicFlagId(USER_ID, eventId),
        user_id: USER_ID,
        article_id: params.articleId,
        paragraph_id: params.paragraphId,
        sentence_id: params.sentenceId ?? null,
        selected_text: params.selectedText ?? null,
        audio_sec: params.audioSec ?? get().audioState.positionSec,
        track_hint: trackHint,
        voice_memo_r2_key: null,
        voice_memo_transcript: params.voiceMemoBase64
          ? "[语音备忘待转写]"
          : null,
        prewarmed_blue_card: null,
        prewarmed_gold_card: null,
        inbox_status: "pending",
        created_at: nowIso,
      };

      // Pin article immediately & append optimistic flag
      set((prev) => ({
        commuteFlags: [optimisticFlag, ...prev.commuteFlags],
        articles: prev.articles.map((a) =>
          a.id === params.articleId
            ? { ...a, is_pinned: true, expires_at: null }
            : a
        ),
      }));
      await updateLocalArticleMeta(params.articleId, {
        is_pinned: true,
        expires_at: null,
      }).catch(() => null);

      const enqueueFlag = async (): Promise<void> => {
        const evt: OutboxEvent = {
          id: eventId,
          type: "commute_flag",
          createdAt: nowIso,
          payload: {
            event_id: eventId,
            article_id: params.articleId,
            paragraph_id: params.paragraphId,
            sentence_id: params.sentenceId ?? null,
            selected_text: params.selectedText ?? null,
            audio_sec: params.audioSec ?? get().audioState.positionSec,
            track_hint: trackHint,
            voice_memo_base64: params.voiceMemoBase64 ?? null,
          },
        };
        const res = await enqueueOutboxEvent(evt);
        set({
          outbox: res.events,
          pendingOutboxCount: res.events.length,
        });
      };

      if (get().isOfflineSimulated) {
        await enqueueFlag();
        await persistCurrentState();
        return optimisticFlag;
      }

      if (isWorkerReachableConfigured()) {
        try {
          const res = await api.createCommuteFlag({
            user_id: USER_ID,
            event_id: eventId,
            article_id: params.articleId,
            paragraph_id: params.paragraphId,
            sentence_id: params.sentenceId ?? null,
            selected_text: params.selectedText ?? null,
            audio_sec: params.audioSec ?? get().audioState.positionSec,
            track_hint: trackHint,
            voice_memo_base64: params.voiceMemoBase64 ?? null,
          });
          set((prev) => ({
            commuteFlags: prev.commuteFlags.map((f) =>
              f.id === optimisticFlag.id ? res.flag : f
            ),
          }));
          await persistCurrentState();
          return res.flag;
        } catch {
          await enqueueFlag();
          await persistCurrentState();
          return optimisticFlag;
        }
      }

      // Standalone mode: write directly to Supabase if available, else queue
      const synced = await upsertCommuteFlagToSupabase(optimisticFlag, USER_ID);
      if (!synced) {
        await enqueueFlag();
      } else {
        void updateArticleStatusInSupabase(
          params.articleId,
          { is_pinned: true, expires_at: null },
          USER_ID
        );
      }
      await persistCurrentState();
      return optimisticFlag;
    },

    resolveFlag: async (flagId: string) => {
      const nowIso = new Date().toISOString();
      set((prev) => ({
        commuteFlags: prev.commuteFlags.map((f) =>
          f.id === flagId ? { ...f, inbox_status: "resolved" } : f
        ),
      }));
      if (get().isOfflineSimulated) {
        await enqueueStatusPatch({
          userId: USER_ID,
          kind: "flag_status",
          targetId: flagId,
          payload: { inbox_status: "resolved" },
          timestamp: nowIso,
        });
        const telemetry = await getStorageTelemetry();
        set({ storageTelemetry: telemetry });
        await persistCurrentState();
        return;
      }

      const pendingOutbox = await listOutboxEvents();
      const hasPendingFlagCreation = pendingOutbox.some(
        (e) =>
          e.type === "commute_flag" &&
          deterministicFlagId(USER_ID, getOutboxEventId(e)) === flagId
      );
      if (hasPendingFlagCreation) {
        await enqueueStatusPatch({
          userId: USER_ID,
          kind: "flag_status",
          targetId: flagId,
          payload: { inbox_status: "resolved" },
          timestamp: nowIso,
        });
        const telemetry = await getStorageTelemetry();
        set({ storageTelemetry: telemetry });
        await persistCurrentState();
        return;
      }

      if (isWorkerReachableConfigured()) {
        try {
          const res = await api.updateCommuteFlagStatus(
            flagId,
            "resolved",
            USER_ID
          );
          await removePendingStatusPatch(USER_ID, "flag_status", flagId);
          set((prev) => ({
            commuteFlags: prev.commuteFlags.map((f) =>
              f.id === flagId ? res.flag : f
            ),
          }));
        } catch (err) {
          if (!isPermanentClientError(err)) {
            await enqueueStatusPatch({
              userId: USER_ID,
              kind: "flag_status",
              targetId: flagId,
              payload: { inbox_status: "resolved" },
              timestamp: nowIso,
            });
          }
        }
      } else {
        const ok = await updateCommuteFlagStatusInSupabase(
          flagId,
          "resolved",
          USER_ID
        );
        if (ok) {
          await removePendingStatusPatch(USER_ID, "flag_status", flagId);
        } else {
          await enqueueStatusPatch({
            userId: USER_ID,
            kind: "flag_status",
            targetId: flagId,
            payload: { inbox_status: "resolved" },
            timestamp: nowIso,
          });
        }
      }

      const telemetry = await getStorageTelemetry();
      set({ storageTelemetry: telemetry });
      await persistCurrentState();
    },

    runTrackA: async (req: TrackARequest, cacheKey?: string) => {
      const state = get();
      const key =
        cacheKey || `${req.article_id ?? "global"}:${req.selected_text}`;
      const bundle = req.article_id
        ? state.bundlesById[req.article_id] ?? state.activeBundle
        : state.activeBundle;
      const sentence = findSentenceInBundle(
        bundle,
        req.sentence_id,
        req.selected_text
      );

      const result = await analyzeTrackACascade(req, {
        activeBundle: bundle,
        sentence,
        lexicalLedger: state.lexicalLedger,
        isOffline: state.isOfflineSimulated,
      });

      set((prev) => ({
        trackAResults: { ...prev.trackAResults, [key]: result },
      }));
      await persistCurrentState();
      return result;
    },

    runTrackB: async (req: TrackBRequest, threadKey?: string) => {
      const state = get();
      const key =
        threadKey ||
        `${req.article_id ?? req.dossier_id ?? "global"}:${req.chip_type ?? "general"}`;
      const bundle = req.article_id
        ? state.bundlesById[req.article_id] ?? state.activeBundle
        : state.activeBundle;

      const response = await analyzeTrackBCascade(req, {
        activeBundle: bundle,
        thesisCards: state.thesisCards,
        isOffline: state.isOfflineSimulated,
      });

      const item: TrackBThreadItem = {
        id: makeUuid(),
        question: req.question,
        chipType: req.chip_type ?? null,
        domain: req.domain,
        createdAt: new Date().toISOString(),
        response,
      };

      set((prev) => ({
        trackBThreads: {
          ...prev.trackBThreads,
          [key]: [...(prev.trackBThreads[key] ?? []), item],
        },
      }));
      await persistCurrentState();
      return item;
    },

    previewTts: async (req: TtsPreviewRequest) => {
      if (!get().isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          return await api.postTtsPreview(req);
        } catch {
          // Fall through to stub response (TrackAPanel triggers nativeAudioBridge.speakText)
        }
      }
      return {
        mime_type: "audio/ogg",
        audio_base64: FALLBACK_OPUS_MEMO_BASE64,
        duration_sec: Math.max(1.5, Number((req.text.length / 18).toFixed(1))),
      };
    },

    purifyToDossier: async (req: DossierPurifyRequest) => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.purifyToDossier(req);
          set((prev) => {
            const dossierExists = prev.dossiers.some(
              (d) => d.id === res.dossier.id
            );
            const nextDossiers = dossierExists
              ? prev.dossiers.map((d) =>
                  d.id === res.dossier.id ? res.dossier : d
                )
              : [res.dossier, ...prev.dossiers];
            const nextCards = [res.thesis_card, ...prev.thesisCards];
            return {
              dossiers: nextDossiers,
              thesisCards: nextCards,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                dossiers: nextDossiers,
                thesisCards: nextCards,
              }),
            };
          });
          await persistCurrentState();
          void upsertDossierToSupabase(res.dossier, USER_ID);
          void upsertThesisCardToSupabase(res.thesis_card, USER_ID);
          return res;
        } catch {
          // Fall through to local + Supabase creation
        }
      }

      const nowIso = new Date().toISOString();
      const slug =
        req.dossier_slug?.trim() ||
        req.core_claim
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 48) ||
        `dossier-${Date.now()}`;
      const existingDossier = get().dossiers.find((d) => d.slug === slug);
      const dossier: DossierRow = existingDossier
        ? { ...existingDossier, updated_at: nowIso }
        : {
            id: makeUuid(),
            user_id: req.user_id ?? USER_ID,
            slug,
            title: req.dossier_title?.trim() || req.core_claim.slice(0, 40),
            domain: req.domain,
            evolving_synthesis: req.core_claim,
            updated_at: nowIso,
          };

      const thesisCard: ThesisCardRow = {
        id: makeUuid(),
        user_id: req.user_id ?? USER_ID,
        dossier_id: dossier.id,
        source_article_id: req.article_id,
        paragraph_anchor: req.paragraph_anchor,
        core_claim: req.core_claim,
        causal_dominoes: req.causal_dominoes,
        counter_steelman: req.counter_steelman ?? null,
        key_foreign_expressions: req.key_foreign_expressions ?? [],
        fsrs_stability: 1.0,
        next_review_at: new Date(Date.now() + 86400 * 1000).toISOString(),
        fsrs_card_raw: {},
        exported_md_at: null,
        created_at: nowIso,
      };

      set((prev) => {
        const nextDossiers = existingDossier
          ? prev.dossiers.map((d) => (d.id === dossier.id ? dossier : d))
          : [dossier, ...prev.dossiers];
        const nextCards = [thesisCard, ...prev.thesisCards];
        return {
          dossiers: nextDossiers,
          thesisCards: nextCards,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            dossiers: nextDossiers,
            thesisCards: nextCards,
          }),
        };
      });

      await persistCurrentState();
      if (!state.isOfflineSimulated) {
        void upsertDossierToSupabase(dossier, USER_ID).then(() =>
          upsertThesisCardToSupabase(thesisCard, USER_ID)
        );
      }

      return {
        dossier,
        thesis_card: thesisCard,
        lexical_updates: [],
      };
    },

    exportDossierMarkdown: async (dossierId: string) => {
      const state = get();
      const dossier = state.dossiers.find((d) => d.id === dossierId);
      if (!dossier) return null;
      const cards = state.thesisCards.filter((c) => c.dossier_id === dossierId);
      const articlesById: Record<string, StudyArticleRow> = {};
      for (const art of state.articles) {
        articlesById[art.id] = art;
      }

      const result = await exportDossierMarkdownLib(dossier, cards, {
        articlesById,
        userId: USER_ID,
        isOffline: state.isOfflineSimulated || !isWorkerReachableConfigured(),
      });

      set((prev) => ({
        thesisCards: prev.thesisCards.map((c) =>
          c.dossier_id === dossierId
            ? { ...c, exported_md_at: result.exported_md_at }
            : c
        ),
      }));
      await persistCurrentState();

      return result;
    },

    toggleKana: (kana: string) => {
      let nextKanaOut: string[] = [];
      let nextPhonemesOut: string[] = [];
      set((prev) => {
        const exists = prev.unlockedKana.includes(kana);
        const nextKana = exists
          ? prev.unlockedKana.filter((k) => k !== kana)
          : [...prev.unlockedKana, kana];
        nextKanaOut = nextKana;
        nextPhonemesOut = prev.unlockedPhonemes;
        return {
          unlockedKana: nextKana,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            unlockedKana: nextKana,
          }),
        };
      });
      void persistCurrentState();
      if (!get().isOfflineSimulated) {
        void syncKanaPhonicsToSupabase(nextKanaOut, nextPhonemesOut, USER_ID);
      }
    },

    togglePhoneme: (phoneme: string) => {
      let nextKanaOut: string[] = [];
      let nextPhonemesOut: string[] = [];
      set((prev) => {
        const exists = prev.unlockedPhonemes.includes(phoneme);
        const nextPhonemes = exists
          ? prev.unlockedPhonemes.filter((p) => p !== phoneme)
          : [...prev.unlockedPhonemes, phoneme];
        nextKanaOut = prev.unlockedKana;
        nextPhonemesOut = nextPhonemes;
        return {
          unlockedPhonemes: nextPhonemes,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            unlockedPhonemes: nextPhonemes,
          }),
        };
      });
      void persistCurrentState();
      if (!get().isOfflineSimulated) {
        void syncKanaPhonicsToSupabase(nextKanaOut, nextPhonemesOut, USER_ID);
      }
    },

    refreshDashboardMetrics: async () => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const metrics = await api.fetchDashboardMetrics(USER_ID);
          set({
            dashboardMetrics: metrics,
            unlockedKana: metrics.kana_phonics_matrix.unlocked_kana,
            unlockedPhonemes: metrics.kana_phonics_matrix.unlocked_phonemes,
          });
          return;
        } catch {
          // Fall back to local dynamic metrics
        }
      }

      set((prev) => ({
        dashboardMetrics: buildDynamicMetricsFromSlice(prev),
      }));
    },

    setViewModeOverride: (mode: ViewModeOverride) =>
      set({ viewModeOverride: mode }),
    setDesktopTab: (tab: DesktopTab) => set({ desktopTab: tab }),
    setCommuteSubView: (view: CommuteSubView) => set({ commuteSubView: view }),

    setOfflineSimulated: (offline: boolean) => {
      api.setApiOfflineSimulated(offline);
      set({ isOfflineSimulated: offline });
    },

    setArticleReadStatus: async (articleId: string, readStatus: ReadStatus) => {
      const nowIso = new Date().toISOString();
      const completedAt = readStatus === "completed" ? nowIso : null;
      set((prev) => {
        const nextArticles = prev.articles.map((a) =>
          a.id === articleId ? { ...a, read_status: readStatus } : a
        );
        return {
          articles: nextArticles,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await updateLocalArticleMeta(articleId, {
        read_status: readStatus,
        completed_at: completedAt,
      }).catch(() => null);

      if (get().isOfflineSimulated) {
        await enqueueStatusPatch({
          userId: USER_ID,
          kind: "article_status",
          targetId: articleId,
          payload: {
            read_status: readStatus,
            completed_at: completedAt,
          },
          timestamp: nowIso,
        });
      } else if (isWorkerReachableConfigured()) {
        try {
          const res = await api.updateArticleStatus(
            articleId,
            { read_status: readStatus },
            USER_ID
          );
          await removePendingStatusPatch(USER_ID, "article_status", articleId);
          set((prev) => {
            const nextArticles = prev.articles.map((a) =>
              a.id === articleId ? res.article : a
            );
            return {
              articles: nextArticles,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
        } catch (err) {
          if (!isPermanentClientError(err)) {
            await enqueueStatusPatch({
              userId: USER_ID,
              kind: "article_status",
              targetId: articleId,
              payload: {
                read_status: readStatus,
                completed_at: completedAt,
              },
              timestamp: nowIso,
            });
          }
        }
      } else {
        const ok = await updateArticleStatusInSupabase(
          articleId,
          { read_status: readStatus },
          USER_ID
        );
        if (ok) {
          await removePendingStatusPatch(USER_ID, "article_status", articleId);
        } else {
          await enqueueStatusPatch({
            userId: USER_ID,
            kind: "article_status",
            targetId: articleId,
            payload: {
              read_status: readStatus,
              completed_at: completedAt,
            },
            timestamp: nowIso,
          });
        }
      }
      const telemetry = await getStorageTelemetry();
      set({ storageTelemetry: telemetry });
      await persistCurrentState();
    },

    toggleArticleReadStatus: async (articleId: string) => {
      const art = get().articles.find((a) => a.id === articleId);
      const nextStatus: ReadStatus =
        art?.read_status === "completed" ? "unread" : "completed";
      await get().setArticleReadStatus(articleId, nextStatus);
    },

    toggleArticleFluencyLoop: async (articleId: string) => {
      const art = get().articles.find((a) => a.id === articleId);
      const nextStatus: ReadStatus =
        art?.read_status === "fluency_loop" ? "completed" : "fluency_loop";
      await get().setArticleReadStatus(articleId, nextStatus);
    },

    syncOfflineMagazine: async () => {
      if (!get().isOfflineSimulated) {
        if (isWorkerReachableConfigured()) {
          await flushPendingStatusPatches(
            {
              updateArticleStatus: api.updateArticleStatus,
              updateCommuteFlagStatus: api.updateCommuteFlagStatus,
            },
            USER_ID
          );
        } else if (isSupabaseConfigured()) {
          await flushPendingStatusPatches(
            buildSupabaseStatusPatchSender(),
            USER_ID
          );
        }
      }

      const remainingPatches = await listPendingStatusPatches(
        undefined,
        USER_ID
      );
      const state = get();
      const articlesForSync = applyPendingArticlePatches(
        state.articles,
        remainingPatches
      );
      const canFetchRemoteMedia =
        !state.isOfflineSimulated &&
        (isWorkerReachableConfigured() ||
          Boolean(import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim()));

      const result = await syncMagazine(articlesForSync, {
        bundlesById: state.bundlesById,
        fetchBundle:
          !state.isOfflineSimulated && isWorkerReachableConfigured()
            ? (art) =>
                isBuiltInSeedArticleId(art.id)
                  ? Promise.resolve(state.bundlesById[art.id] ?? null)
                  : api.fetchArticleBundle(art.id, USER_ID)
            : undefined,
        fetchAssetBytes: canFetchRemoteMedia
          ? async (r2Key) => {
              if (isBuiltInSeedAssetKey(r2Key)) {
                return null;
              }
              return api.fetchMediaBytes(r2Key);
            }
          : undefined,
        userId: USER_ID,
      });
      set({
        articles: articlesForSync,
        storageTelemetry: result.telemetry,
      });
    },

    initializeApp: async () => {
      if (pendingClearStatePromise) {
        await pendingClearStatePromise.catch(() => undefined);
        pendingClearStatePromise = null;
      }
      await ensureBridgeListeners();

      const [persisted, persistedOutbox, initialPendingPatches, telemetry] =
        await Promise.all([
          loadPersistedLocalState(),
          listOutboxEvents(),
          listPendingStatusPatches(undefined, USER_ID),
          getStorageTelemetry(),
        ]);

      set((prev) => {
        const baseArticles =
          persisted && persisted.articles.length > 0
            ? mergeArticlesPreservingLocal(persisted.articles, prev.articles)
            : prev.articles;
        const baseBundles =
          persisted && Object.keys(persisted.bundlesById).length > 0
            ? { ...prev.bundlesById, ...persisted.bundlesById }
            : prev.bundlesById;
        const baseLedger =
          persisted && persisted.lexicalLedger.length > 0
            ? persisted.lexicalLedger
            : prev.lexicalLedger;
        const baseDossiers =
          persisted && persisted.dossiers.length > 0
            ? persisted.dossiers
            : prev.dossiers;
        const baseCards =
          persisted && persisted.thesisCards.length > 0
            ? persisted.thesisCards
            : prev.thesisCards;
        const baseFlags =
          persisted && persisted.commuteFlags.length > 0
            ? persisted.commuteFlags
            : prev.commuteFlags;
        const baseKana =
          persisted && persisted.unlockedKana.length > 0
            ? persisted.unlockedKana
            : prev.unlockedKana;
        const basePhonemes =
          persisted && persisted.unlockedPhonemes.length > 0
            ? persisted.unlockedPhonemes
            : prev.unlockedPhonemes;
        const baseTrackA =
          persisted && Object.keys(persisted.trackAResults).length > 0
            ? { ...prev.trackAResults, ...persisted.trackAResults }
            : prev.trackAResults;
        const baseTrackB =
          persisted && Object.keys(persisted.trackBThreads).length > 0
            ? ({
                ...prev.trackBThreads,
                ...(persisted.trackBThreads as Record<
                  string,
                  TrackBThreadItem[]
                >),
              } as Record<string, TrackBThreadItem[]>)
            : prev.trackBThreads;
        const baseMemos =
          persisted && Object.keys(persisted.localVoiceMemos).length > 0
            ? { ...prev.localVoiceMemos, ...persisted.localVoiceMemos }
            : prev.localVoiceMemos;

        const patchedArticles = applyPendingArticlePatches(
          baseArticles,
          initialPendingPatches
        );
        const patchedFlags = applyPendingFlagPatches(
          baseFlags,
          initialPendingPatches
        );
        const nextActiveId =
          prev.activeArticleId && baseBundles[prev.activeArticleId]
            ? prev.activeArticleId
            : patchedArticles[0]?.id ?? null;

        return {
          articles: patchedArticles,
          bundlesById: baseBundles,
          activeArticleId: nextActiveId,
          activeBundle: nextActiveId ? baseBundles[nextActiveId] ?? null : null,
          lexicalLedger: baseLedger,
          dossiers: baseDossiers,
          thesisCards: baseCards,
          commuteFlags: patchedFlags,
          unlockedKana: baseKana,
          unlockedPhonemes: basePhonemes,
          trackAResults: baseTrackA,
          trackBThreads: baseTrackB,
          localVoiceMemos: baseMemos,
          outbox: persistedOutbox,
          pendingOutboxCount: persistedOutbox.length,
          storageTelemetry: telemetry,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            articles: patchedArticles,
            lexicalLedger: baseLedger,
            dossiers: baseDossiers,
            thesisCards: baseCards,
            unlockedKana: baseKana,
            unlockedPhonemes: basePhonemes,
          }),
        };
      });

      if (!get().isOfflineSimulated) {
        if (isWorkerReachableConfigured()) {
          await flushPendingStatusPatches(
            {
              updateArticleStatus: api.updateArticleStatus,
              updateCommuteFlagStatus: api.updateCommuteFlagStatus,
            },
            USER_ID
          );
        } else if (isSupabaseConfigured()) {
          await flushPendingStatusPatches(
            buildSupabaseStatusPatchSender(),
            USER_ID
          );
        }

        const [sbLedger, sbFlags, sbDossiers, sbKana] = await Promise.all([
          fetchLexicalLedgerFromSupabase(USER_ID),
          fetchCommuteFlagsFromSupabase(USER_ID),
          fetchDossiersFromSupabase(USER_ID),
          fetchUserKanaPhonicsFromSupabase(USER_ID),
        ]);
        const remainingPatches = await listPendingStatusPatches(
          undefined,
          USER_ID
        );
        const updatedTelemetry = await getStorageTelemetry();
        set((prev) => {
          const nextLedger =
            sbLedger && sbLedger.length > 0
              ? mergeLexicalLedgers(sbLedger, prev.lexicalLedger)
              : prev.lexicalLedger;
          const baseFlags =
            sbFlags && sbFlags.length > 0
              ? mergeById(sbFlags, prev.commuteFlags)
              : prev.commuteFlags;
          const nextFlags = applyPendingFlagPatches(
            baseFlags,
            remainingPatches
          );
          const nextArticles = applyPendingArticlePatches(
            prev.articles,
            remainingPatches
          );
          const nextDossiers = sbDossiers?.dossiers.length
            ? mergeById(sbDossiers.dossiers, prev.dossiers)
            : prev.dossiers;
          const nextCards = sbDossiers?.thesisCards.length
            ? mergeById(sbDossiers.thesisCards, prev.thesisCards)
            : prev.thesisCards;
          const nextKana = sbKana?.unlockedKana.length
            ? Array.from(new Set([...prev.unlockedKana, ...sbKana.unlockedKana]))
            : prev.unlockedKana;
          const nextPhonemes = sbKana?.unlockedPhonemes.length
            ? Array.from(
                new Set([...prev.unlockedPhonemes, ...sbKana.unlockedPhonemes])
              )
            : prev.unlockedPhonemes;

          return {
            lexicalLedger: nextLedger,
            commuteFlags: nextFlags,
            articles: nextArticles,
            dossiers: nextDossiers,
            thesisCards: nextCards,
            unlockedKana: nextKana,
            unlockedPhonemes: nextPhonemes,
            storageTelemetry: updatedTelemetry,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              articles: nextArticles,
              lexicalLedger: nextLedger,
              dossiers: nextDossiers,
              thesisCards: nextCards,
              unlockedKana: nextKana,
              unlockedPhonemes: nextPhonemes,
            }),
          };
        });
      }
    },

    resetStoreForTesting: () => {
      storeResetEpoch += 1;
      loadedAudioArticleId = null;
      pendingClearStatePromise = clearPersistedLocalState().catch(
        () => undefined
      );
      void teardownBridgeListeners();
      nativeAudioBridge.resetForTesting();
      api.setApiOfflineSimulated(false);
      const bundles = cloneSeedBundles();
      const firstId = SEED_ARTICLES[0]?.id ?? null;
      set({
        articles: [...SEED_ARTICLES],
        activeArticleId: firstId,
        bundlesById: bundles,
        activeBundle: firstId ? bundles[firstId] ?? null : null,
        audioState: {
          articleId: firstId,
          paragraphId: "p1",
          positionSec: 0,
          isPlaying: false,
          durationSec:
            (firstId && bundles[firstId]?.audioTrack?.durationSec) || 0,
        },
        playbackRate: 1.0,
        ttsNotice: null,
        localVoiceMemos: {},
        isRecordingMemo: false,
        lexicalLedger: [...SEED_LEXICAL_LEDGER],
        outbox: [],
        pendingOutboxCount: 0,
        lookedUpKeysInPass: {},
        commuteFlags: [...SEED_COMMUTE_FLAGS],
        trackAResults: {},
        trackBThreads: {},
        dossiers: [...SEED_DOSSIERS],
        thesisCards: [...SEED_THESIS_CARDS],
        dashboardMetrics: structuredClone(SEED_DASHBOARD_METRICS),
        unlockedKana: [
          ...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_kana,
        ],
        unlockedPhonemes: [
          ...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_phonemes,
        ],
        viewModeOverride: "auto",
        desktopTab: "workbench",
        commuteSubView: "feed",
        isOfflineSimulated: false,
        storageTelemetry: createDefaultTelemetry(),
      });
    },
  };
});
