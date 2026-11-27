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
  type StudyTarget,
  type ThesisCardRow,
  type TrackARequest,
  type TrackAResponse,
  type TrackBRequest,
  type TrackBResponse,
  type TrackHint,
  type TtsPreviewRequest,
  type TtsPreviewResponse,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import {
  exportDossierMarkdown as exportDossierMarkdownLib,
  type ExportMarkdownResult,
} from "@/lib/markdownExporter";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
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
  type MagazineTelemetry,
  type PendingStatusPatch,
} from "@/lib/offlineMagazine";
import {
  SEED_ARTICLES,
  SEED_BUNDLES_BY_ID,
  SEED_COMMUTE_FLAGS,
  SEED_DASHBOARD_METRICS,
  SEED_DOSSIERS,
  SEED_LEXICAL_LEDGER,
  SEED_THESIS_CARDS,
  computeTransferAudit,
} from "@/lib/seedData";
import {
  fetchActiveMagazineFromSupabase,
  fetchCommuteFlagsFromSupabase,
  fetchDossiersFromSupabase,
  fetchLexicalLedgerFromSupabase,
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

export interface AppState {
  // Articles & active bundle
  articles: StudyArticleRow[];
  activeArticleId: string | null;
  bundlesById: Record<string, StudyBundle>;
  activeBundle: StudyBundle | null;
  selectArticle: (id: string) => Promise<void>;
  refreshArticles: () => Promise<void>;
  ingestUrl: (req: IngestUrlRequest) => Promise<{
    article: StudyArticleRow;
    bundle: StudyBundle;
  }>;
  ingestBookmarklet: (req: IngestBookmarkletRequest) => Promise<{
    article: StudyArticleRow;
    bundle: StudyBundle;
  }>;
  ingestPdf: (
    file: File | Blob,
    meta?: IngestPdfMeta
  ) => Promise<{ article: StudyArticleRow; bundle: StudyBundle }>;

  // Audio & NativeBridge
  audioState: AudioPlaybackState;
  playArticleParagraph: (
    articleId: string,
    pid: string,
    startSec?: number
  ) => Promise<void>;
  pauseAudio: () => Promise<void>;
  resumeAudio: () => Promise<void>;
  seekAudio: (sec: number) => Promise<void>;
  isRecordingMemo: boolean;
  startVoiceMemo: (flagId?: string) => Promise<boolean>;
  stopVoiceMemoAndFlag: (params: {
    articleId?: string;
    paragraphId?: string;
    sentenceId?: string | null;
    selectedText?: string | null;
    trackHint?: TrackHint;
  }) => Promise<CommuteFlagRow>;

  // FSRS & Outbox
  lexicalLedger: LexicalLedgerRow[];
  outbox: OutboxEvent[];
  pendingOutboxCount: number;
  lookedUpKeysInPass: Record<string, boolean>;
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
  }
): { nextLedger: LexicalLedgerRow[]; newTier: ScaffoldTier } {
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
          zh_core_gloss: lemma.trim(),
          spoken_counterpart: null,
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

  return { nextLedger, newTier };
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

function applyPendingArticlePatches(
  articles: StudyArticleRow[],
  patches: PendingStatusPatch[]
): StudyArticleRow[] {
  const byId = new Map<string, Extract<PendingStatusPatch, { kind: "article_status" }>>();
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
      patch.payload.is_pinned !== undefined ? patch.payload.is_pinned : art.is_pinned;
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
  const byId = new Map<string, Extract<PendingStatusPatch, { kind: "flag_status" }>>();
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

let bridgeCleanupFns: Array<() => Promise<void>> = [];
let bridgeListenersInitialized = false;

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
        const bundle = evt.articleId
          ? state.bundlesById[evt.articleId]
          : undefined;
        const resolvedPid = resolveParagraphIdAtSec(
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
              bundle?.audioTrack?.durationSec ?? prev.audioState.durationSec,
          },
        }));
      }
    );

    bridgeCleanupFns = [doubleTapHandle.remove, progressHandle.remove];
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
        (initialArticleId && initialBundles[initialArticleId]?.audioTrack?.durationSec) ||
        0,
    },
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

      if (!bundle && !state.isOfflineSimulated) {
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

      await flushPendingStatusPatches(
        {
          updateArticleStatus: api.updateArticleStatus,
          updateCommuteFlagStatus: api.updateCommuteFlagStatus,
        },
        USER_ID
      );

      let remoteArticles: StudyArticleRow[] | null = null;
      try {
        const res = await api.fetchArticles({ userId: USER_ID });
        remoteArticles = res.articles;
      } catch {
        remoteArticles = await fetchActiveMagazineFromSupabase(USER_ID);
      }

      if (!remoteArticles || remoteArticles.length === 0) return;

      const remainingPatches = await listPendingStatusPatches(undefined, USER_ID);
      const mergedArticles = applyPendingArticlePatches(
        remoteArticles,
        remainingPatches
      );

      const currentBundles = { ...get().bundlesById };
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

      const activeId = get().activeArticleId ?? mergedArticles[0]?.id ?? null;
      set({
        articles: mergedArticles,
        bundlesById: currentBundles,
        activeArticleId: activeId,
        activeBundle: activeId ? currentBundles[activeId] ?? null : null,
      });

      await get().syncOfflineMagazine();
    },

    ingestUrl: async (req: IngestUrlRequest) => {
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
          };
        });
        return res;
      } catch {
        const id = makeUuid();
        const nowIso = new Date().toISOString();
        const title = req.title?.trim() || `Offline URL: ${req.url}`;
        const lang = req.lang ?? "en";
        const domain = req.domain ?? "finance";
        const article: StudyArticleRow = {
          id,
          user_id: req.user_id ?? USER_ID,
          source_id: null,
          same_event_cluster_id: null,
          funnel_stage: "L2_BUNDLE",
          ingest_origin: "manual_url",
          lang,
          domain,
          title,
          original_url: req.url,
          pulse_summary_zh: {
            thesis: `离线队列已收录 URL：${title}`,
            causal_chain: ["等待本地 Worker 上线后补全精读注解"],
            worth_reading_reason: "手动注入置顶文章 (is_pinned=true)",
          },
          r2_bundle_key: `users/${USER_ID}/bundles/${id}/bundle.v1.json`,
          r2_audio_key: null,
          audio_duration_sec: 15,
          is_pinned: req.is_pinned ?? true,
          read_status: "unread",
          published_at: nowIso,
          expires_at: null,
          created_at: nowIso,
        };
        const rawText = `Offline capture queued for ${req.url}.`;
        const bundle: StudyBundle = {
          bundleVersion: "1.0",
          articleId: id,
          lang,
          renderMode: "FULL_ARTICLE",
          domain,
          title,
          sourceMeta: {
            publisher: "Manual URL",
            publishedAt: nowIso,
            originalUrl: req.url,
            hasLocalPdf: false,
          },
          executivePulse: {
            coreThesis: `手动导入：${title}`,
            causalChain: [req.url],
            knownConceptsFolded: [],
          },
          audioTrack: null,
          paragraphs: [
            {
              pid: "p1",
              isFoldedL1Concept: false,
              foldedSummaryZh: null,
              audioStartSec: 0,
              audioEndSec: 15,
              sentences: [
                {
                  sid: "s1",
                  audioStartSec: 0,
                  audioEndSec: 15,
                  rawText,
                  zhTranslation: `已缓存链接 ${req.url}，联网后可由 Python Worker 重新生成全量精读包。`,
                  xray: {
                    subjectRanges: [[0, 15]],
                    verbRanges: [[16, 22]],
                    objectRanges: [],
                    dimClauseRanges: [],
                    syntaxArcs: [],
                  },
                  targets: [],
                  jaDeMorphology: null,
                },
              ],
              inlineAssets: [],
            },
          ],
          triLingualRelayAttach: null,
        };

        set((prev) => ({
          articles: [article, ...prev.articles],
          bundlesById: { ...prev.bundlesById, [id]: bundle },
          activeArticleId: id,
          activeBundle: bundle,
        }));
        return { article, bundle };
      }
    },

    ingestBookmarklet: async (req: IngestBookmarkletRequest) => {
      try {
        const res = await api.ingestBookmarklet(req);
        set((prev) => ({
          articles: [
            res.article,
            ...prev.articles.filter((a) => a.id !== res.article.id),
          ],
          bundlesById: {
            ...prev.bundlesById,
            [res.article.id]: res.bundle,
          },
          activeArticleId: res.article.id,
          activeBundle: res.bundle,
        }));
        return res;
      } catch {
        return get().ingestUrl({
          user_id: req.user_id,
          url: req.url,
          title: req.title ?? "Bookmarklet Clip",
          domain: req.domain,
          lang: req.lang,
          is_pinned: true,
        });
      }
    },

    ingestPdf: async (file: File | Blob, meta?: IngestPdfMeta) => {
      try {
        const res = await api.ingestPdf(file, meta);
        set((prev) => ({
          articles: [
            res.article,
            ...prev.articles.filter((a) => a.id !== res.article.id),
          ],
          bundlesById: {
            ...prev.bundlesById,
            [res.article.id]: res.bundle,
          },
          activeArticleId: res.article.id,
          activeBundle: res.bundle,
        }));
        return res;
      } catch {
        const fileName =
          typeof File !== "undefined" && file instanceof File
            ? file.name
            : "uploaded.pdf";
        return get().ingestUrl({
          user_id: meta?.user_id,
          url: `local-pdf://${fileName}`,
          title: meta?.title ?? fileName,
          domain: meta?.domain ?? "ai",
          lang: "en",
          is_pinned: true,
        });
      }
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
      const para = bundle?.paragraphs.find((p) => p.pid === pid);
      const effectiveStart = startSec ?? para?.audioStartSec ?? 0;
      const r2Key = article?.r2_audio_key ?? bundle?.audioTrack?.r2Key ?? null;
      const filePath =
        r2Key && !state.isOfflineSimulated
          ? api.getMediaUrl(r2Key)
          : `seed://${articleId}/narration.opus`;

      set({
        audioState: {
          articleId,
          paragraphId: pid,
          positionSec: effectiveStart,
          isPlaying: true,
          durationSec: bundle?.audioTrack?.durationSec ?? 45,
        },
      });

      await nativeAudioBridge.loadAndPlay({
        articleId,
        paragraphId: pid,
        filePath,
        startSec: effectiveStart,
        title: bundle?.title ?? article?.title,
      });
    },

    pauseAudio: async () => {
      await nativeAudioBridge.pause();
      set((prev) => ({
        audioState: { ...prev.audioState, isPlaying: false },
      }));
    },

    resumeAudio: async () => {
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

      return state.flagMoment({
        articleId,
        paragraphId,
        sentenceId: params.sentenceId ?? null,
        selectedText: params.selectedText ?? null,
        audioSec: state.audioState.positionSec,
        trackHint: params.trackHint ?? "both",
        voiceMemoBase64: memo.base64Data,
      });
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

      set((prev) => {
        const effectiveArticleId =
          scope?.articleId ?? prev.activeArticleId ?? "global";
        const effectivePid = scope?.pid ?? "*";
        const key = `${effectiveArticleId}:${effectivePid}:${lang}:${normalizedLemma}`;
        const { nextLedger, newTier } = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating: 1, isLapse: true, surfaceForm }
        );
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          newTier
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          lookedUpKeysInPass: { ...prev.lookedUpKeysInPass, [key]: true },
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

      for (const target of eligible) {
        set((prev) => {
          const { nextLedger, newTier } = applyOptimisticLexicalUpdate(
            prev.lexicalLedger,
            lang,
            target.lemma,
            { rating: 3 }
          );
          const nextBundles = updateBundleTargetsForLemma(
            prev.bundlesById,
            lang,
            target.lemma,
            newTier
          );
          return {
            lexicalLedger: nextLedger,
            bundlesById: nextBundles,
            activeBundle: prev.activeArticleId
              ? nextBundles[prev.activeArticleId] ?? null
              : null,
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
    },

    answerMcq: async (lang: CoreLang, lemma: string, isCorrect: boolean) => {
      const nowIso = new Date().toISOString();
      const rating: FsrsRating = isCorrect ? 3 : 1;

      set((prev) => {
        const { nextLedger, newTier } = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: !isCorrect }
        );
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          newTier
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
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
    },

    slashMastered: async (lang: CoreLang, lemma: string) => {
      const nowIso = new Date().toISOString();

      set((prev) => {
        const { nextLedger } = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { forceTier3Mastered: true }
        );
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          3
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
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
    },

    reviewLexicalCard: async (
      lang: CoreLang,
      lemma: string,
      rating: FsrsRating
    ) => {
      const nowIso = new Date().toISOString();

      set((prev) => {
        const { nextLedger, newTier } = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: rating === 1 }
        );
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          newTier
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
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
    },

    reviewThesisCard: async (thesisCardId: string, rating: FsrsRating) => {
      const nowIso = new Date().toISOString();
      set((prev) => ({
        thesisCards: prev.thesisCards.map((card) => {
          if (card.id !== thesisCardId) return card;
          const mult =
            rating === 1 ? 0.35 : rating === 2 ? 1.3 : rating === 3 ? 2.1 : 3.0;
          const nextStab = Number(
            Math.max(0.8, card.fsrs_stability * mult).toFixed(2)
          );
          const nextReviewAt = new Date(
            Date.now() + nextStab * 24 * 60 * 60 * 1000
          ).toISOString();
          return {
            ...card,
            fsrs_stability: nextStab,
            next_review_at: nextReviewAt,
          };
        }),
      }));

      await enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "thesis_review",
        thesis_card_id: thesisCardId,
        rating,
        created_at: nowIso,
      });
    },

    flushOutbox: async () => {
      if (get().isOfflineSimulated) {
        const current = await listOutboxEvents();
        const pendingPatches = await listPendingStatusPatches(undefined, USER_ID);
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

      const result = await flushOutboxLib(
        {
          postFsrsEvents: api.postFsrsEvents,
          createCommuteFlag: api.createCommuteFlag,
          updateArticleStatus: api.updateArticleStatus,
          updateCommuteFlagStatus: api.updateCommuteFlagStatus,
        },
        USER_ID
      );
      const remainingPatches = await listPendingStatusPatches(undefined, USER_ID);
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
        return optimisticFlag;
      }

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
        return res.flag;
      } catch {
        await enqueueFlag();
        return optimisticFlag;
      }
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
        return;
      }

      try {
        const res = await api.updateCommuteFlagStatus(flagId, "resolved", USER_ID);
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
      const telemetry = await getStorageTelemetry();
      set({ storageTelemetry: telemetry });
    },

    runTrackA: async (req: TrackARequest, cacheKey?: string) => {
      const key = cacheKey || `${req.article_id ?? "global"}:${req.selected_text}`;
      try {
        const res = await api.postTrackA(req);
        set((prev) => ({
          trackAResults: { ...prev.trackAResults, [key]: res },
        }));
        return res;
      } catch {
        const fallback: TrackAResponse = {
          syntax_notes: [
            `离线语料解构：${req.selected_text}`,
            "请结合核心谓语动词与修饰从句边界切分语义主干。",
          ],
          written_text: req.selected_text,
          spoken_text: `In plain terms, ${req.selected_text}`,
          false_friends: [],
        };
        set((prev) => ({
          trackAResults: { ...prev.trackAResults, [key]: fallback },
        }));
        return fallback;
      }
    },

    runTrackB: async (req: TrackBRequest, threadKey?: string) => {
      const key =
        threadKey ||
        `${req.article_id ?? req.dossier_id ?? "global"}:${req.chip_type ?? "general"}`;
      let response: TrackBResponse;
      try {
        response = await api.postTrackB(req);
      } catch {
        response = {
          answer_markdown: `**离线领域推演 (${req.domain})**：围绕「${req.question}」，当前处于离线模式，已基于本地上下文生成结构化检验框架。`,
          causal_points: [
            "识别核心驱动变量与传导时滞",
            "区分一阶流动性冲击与二阶基本面重定价",
          ],
          steelman_counter:
            "反向钢人论证：若边际约束条件在下一季度逆转，当前因果链条将失去持续性。",
          assumptions: ["假设市场参与者风险偏好未出现结构性断层"],
        };
      }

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
      return item;
    },

    previewTts: async (req: TtsPreviewRequest) => {
      try {
        return await api.postTtsPreview(req);
      } catch {
        return {
          mime_type: "audio/ogg",
          audio_base64: "T2dnUwACAAAAAAAAAABPcHVzSGVhZA==",
          duration_sec: Math.max(1.5, Number((req.text.length / 18).toFixed(1))),
        };
      }
    },

    purifyToDossier: async (req: DossierPurifyRequest) => {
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
          return {
            dossiers: nextDossiers,
            thesisCards: [res.thesis_card, ...prev.thesisCards],
          };
        });
        return res;
      } catch {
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

        set((prev) => ({
          dossiers: existingDossier
            ? prev.dossiers.map((d) => (d.id === dossier.id ? dossier : d))
            : [dossier, ...prev.dossiers],
          thesisCards: [thesisCard, ...prev.thesisCards],
        }));

        return {
          dossier,
          thesis_card: thesisCard,
          lexical_updates: [],
        };
      }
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
        isOffline: state.isOfflineSimulated,
      });

      set((prev) => ({
        thesisCards: prev.thesisCards.map((c) =>
          c.dossier_id === dossierId
            ? { ...c, exported_md_at: result.exported_md_at }
            : c
        ),
      }));

      return result;
    },

    toggleKana: (kana: string) => {
      set((prev) => {
        const exists = prev.unlockedKana.includes(kana);
        const nextKana = exists
          ? prev.unlockedKana.filter((k) => k !== kana)
          : [...prev.unlockedKana, kana];
        return {
          unlockedKana: nextKana,
          dashboardMetrics: {
            ...prev.dashboardMetrics,
            kana_phonics_matrix: {
              ...prev.dashboardMetrics.kana_phonics_matrix,
              unlocked_kana: nextKana,
            },
          },
        };
      });
    },

    togglePhoneme: (phoneme: string) => {
      set((prev) => {
        const exists = prev.unlockedPhonemes.includes(phoneme);
        const nextPhonemes = exists
          ? prev.unlockedPhonemes.filter((p) => p !== phoneme)
          : [...prev.unlockedPhonemes, phoneme];
        return {
          unlockedPhonemes: nextPhonemes,
          dashboardMetrics: {
            ...prev.dashboardMetrics,
            kana_phonics_matrix: {
              ...prev.dashboardMetrics.kana_phonics_matrix,
              unlocked_phonemes: nextPhonemes,
            },
          },
        };
      });
    },

    refreshDashboardMetrics: async () => {
      const state = get();
      if (!state.isOfflineSimulated) {
        try {
          const metrics = await api.fetchDashboardMetrics(USER_ID);
          set({
            dashboardMetrics: metrics,
            unlockedKana: metrics.kana_phonics_matrix.unlocked_kana,
            unlockedPhonemes: metrics.kana_phonics_matrix.unlocked_phonemes,
          });
          return;
        } catch {
          // Fall back to local computed metrics
        }
      }

      set((prev) => ({
        dashboardMetrics: {
          ...prev.dashboardMetrics,
          transfer_audit: computeTransferAudit(
            prev.lexicalLedger,
            prev.dashboardMetrics.transfer_audit
          ),
          kana_phonics_matrix: {
            ...prev.dashboardMetrics.kana_phonics_matrix,
            unlocked_kana: prev.unlockedKana,
            unlocked_phonemes: prev.unlockedPhonemes,
          },
        },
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
      set((prev) => ({
        articles: prev.articles.map((a) =>
          a.id === articleId ? { ...a, read_status: readStatus } : a
        ),
      }));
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
      } else {
        try {
          const res = await api.updateArticleStatus(
            articleId,
            { read_status: readStatus },
            USER_ID
          );
          await removePendingStatusPatch(USER_ID, "article_status", articleId);
          set((prev) => ({
            articles: prev.articles.map((a) =>
              a.id === articleId ? res.article : a
            ),
          }));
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
      }
      const telemetry = await getStorageTelemetry();
      set({ storageTelemetry: telemetry });
    },

    syncOfflineMagazine: async () => {
      if (!get().isOfflineSimulated) {
        await flushPendingStatusPatches(
          {
            updateArticleStatus: api.updateArticleStatus,
            updateCommuteFlagStatus: api.updateCommuteFlagStatus,
          },
          USER_ID
        );
      }

      const remainingPatches = await listPendingStatusPatches(undefined, USER_ID);
      const state = get();
      const articlesForSync = applyPendingArticlePatches(
        state.articles,
        remainingPatches
      );
      const result = await syncMagazine(articlesForSync, {
        bundlesById: state.bundlesById,
        fetchBundle: state.isOfflineSimulated
          ? undefined
          : (art) => api.fetchArticleBundle(art.id, USER_ID),
        fetchAssetBytes: state.isOfflineSimulated
          ? undefined
          : (r2Key) => api.fetchMediaBytes(r2Key),
        userId: USER_ID,
      });
      set({
        articles: articlesForSync,
        storageTelemetry: result.telemetry,
      });
    },

    initializeApp: async () => {
      await ensureBridgeListeners();
      const persistedOutbox = await listOutboxEvents();
      const initialPendingPatches = await listPendingStatusPatches(
        undefined,
        USER_ID
      );
      const telemetry = await getStorageTelemetry();
      set((prev) => ({
        outbox: persistedOutbox,
        pendingOutboxCount: persistedOutbox.length,
        articles: applyPendingArticlePatches(prev.articles, initialPendingPatches),
        commuteFlags: applyPendingFlagPatches(
          prev.commuteFlags,
          initialPendingPatches
        ),
        storageTelemetry: telemetry,
      }));

      if (!get().isOfflineSimulated) {
        await flushPendingStatusPatches(
          {
            updateArticleStatus: api.updateArticleStatus,
            updateCommuteFlagStatus: api.updateCommuteFlagStatus,
          },
          USER_ID
        );
        const [sbLedger, sbFlags, sbDossiers] = await Promise.all([
          fetchLexicalLedgerFromSupabase(USER_ID),
          fetchCommuteFlagsFromSupabase(USER_ID),
          fetchDossiersFromSupabase(USER_ID),
        ]);
        const remainingPatches = await listPendingStatusPatches(
          undefined,
          USER_ID
        );
        const updatedTelemetry = await getStorageTelemetry();
        set((prev) => {
          const baseFlags =
            sbFlags && sbFlags.length > 0 ? sbFlags : prev.commuteFlags;
          return {
            lexicalLedger:
              sbLedger && sbLedger.length > 0 ? sbLedger : prev.lexicalLedger,
            commuteFlags: applyPendingFlagPatches(baseFlags, remainingPatches),
            articles: applyPendingArticlePatches(prev.articles, remainingPatches),
            dossiers: sbDossiers?.dossiers.length
              ? sbDossiers.dossiers
              : prev.dossiers,
            thesisCards: sbDossiers?.thesisCards.length
              ? sbDossiers.thesisCards
              : prev.thesisCards,
            storageTelemetry: updatedTelemetry,
          };
        });
      }
    },

    resetStoreForTesting: () => {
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
