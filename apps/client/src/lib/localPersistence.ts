import type {
  CommuteFlagRow,
  CoreLang,
  DossierRow,
  LexicalLedgerRow,
  StudyArticleRow,
  StudyBundle,
  ThesisCardRow,
  TrackAResponse,
} from "@polyglot-intel/contracts";
import {
  assertSafeArticleId,
  getMagazineBackend,
  type MagazineStorageBackend,
} from "./offlineMagazine";

export const LOCAL_APP_STATE_PATH = "local_app_state.v1.json";
export const DICT_CACHE_PATH = "dict_cache.v1.json";
const MAX_DICT_CACHE_ENTRIES = 500;

export interface LocalVoiceMemoRecord {
  flagId: string;
  articleId: string;
  base64Data: string;
  mimeType: string;
  durationSec: number;
  createdAt: string;
}

export type DictLookupSource =
  | "ledger"
  | "builtin"
  | "dictionaryapi"
  | "jisho"
  | "wiktionary"
  | "mymemory"
  | "ai"
  | "heuristic";

export interface DictCacheEntry {
  word: string;
  lemma: string;
  lang: CoreLang;
  phonetic?: string;
  reading?: string;
  partOfSpeech?: string;
  zhGloss: string;
  enDef?: string;
  example?: string;
  audioUrl?: string;
  jlpt?: string;
  falseFriendNote?: string | null;
  etymologyOrTransfer?: string | null;
  source: DictLookupSource;
  cachedAt: string;
}

export interface PersistedAppState {
  schemaVersion: 1;
  savedAt: string;
  articles: StudyArticleRow[];
  bundlesById: Record<string, StudyBundle>;
  lexicalLedger: LexicalLedgerRow[];
  dossiers: DossierRow[];
  thesisCards: ThesisCardRow[];
  commuteFlags: CommuteFlagRow[];
  unlockedKana: string[];
  unlockedPhonemes: string[];
  trackAResults: Record<string, TrackAResponse>;
  trackBThreads: Record<string, unknown[]>;
  localVoiceMemos: Record<string, LocalVoiceMemoRecord>;
  dictCache: Record<string, DictCacheEntry>;
}

const persistenceWriteQueues = new WeakMap<
  MagazineStorageBackend,
  Promise<void>
>();

function enqueueBackendWrite<T>(
  backend: MagazineStorageBackend,
  task: () => Promise<T>
): Promise<T> {
  const prev = persistenceWriteQueues.get(backend) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  persistenceWriteQueues.set(
    backend,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  return next;
}

function trimDictCache(
  cache: Record<string, DictCacheEntry>
): Record<string, DictCacheEntry> {
  const entries = Object.entries(cache);
  if (entries.length <= MAX_DICT_CACHE_ENTRIES) {
    return cache;
  }
  entries.sort((a, b) =>
    (b[1]?.cachedAt ?? "").localeCompare(a[1]?.cachedAt ?? "")
  );
  return Object.fromEntries(entries.slice(0, MAX_DICT_CACHE_ENTRIES));
}

function sanitizePersistedState(raw: unknown): PersistedAppState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<PersistedAppState>;
  if (obj.schemaVersion !== 1) return null;

  return {
    schemaVersion: 1,
    savedAt: typeof obj.savedAt === "string" ? obj.savedAt : new Date().toISOString(),
    articles: Array.isArray(obj.articles) ? obj.articles : [],
    bundlesById:
      obj.bundlesById && typeof obj.bundlesById === "object"
        ? obj.bundlesById
        : {},
    lexicalLedger: Array.isArray(obj.lexicalLedger) ? obj.lexicalLedger : [],
    dossiers: Array.isArray(obj.dossiers) ? obj.dossiers : [],
    thesisCards: Array.isArray(obj.thesisCards) ? obj.thesisCards : [],
    commuteFlags: Array.isArray(obj.commuteFlags) ? obj.commuteFlags : [],
    unlockedKana: Array.isArray(obj.unlockedKana)
      ? obj.unlockedKana.filter((x): x is string => typeof x === "string")
      : [],
    unlockedPhonemes: Array.isArray(obj.unlockedPhonemes)
      ? obj.unlockedPhonemes.filter((x): x is string => typeof x === "string")
      : [],
    trackAResults:
      obj.trackAResults && typeof obj.trackAResults === "object"
        ? obj.trackAResults
        : {},
    trackBThreads:
      obj.trackBThreads && typeof obj.trackBThreads === "object"
        ? obj.trackBThreads
        : {},
    localVoiceMemos:
      obj.localVoiceMemos && typeof obj.localVoiceMemos === "object"
        ? obj.localVoiceMemos
        : {},
    dictCache:
      obj.dictCache && typeof obj.dictCache === "object" ? obj.dictCache : {},
  };
}

export async function loadPersistedLocalState(
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<PersistedAppState | null> {
  try {
    const raw = await backend.readText(LOCAL_APP_STATE_PATH);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return sanitizePersistedState(parsed);
  } catch {
    return null;
  }
}

export async function savePersistedLocalState(
  patch: Partial<Omit<PersistedAppState, "schemaVersion" | "savedAt">>,
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<PersistedAppState> {
  return enqueueBackendWrite(backend, async () => {
    const existing = await loadPersistedLocalState(backend);
    const merged: PersistedAppState = {
      schemaVersion: 1,
      savedAt: new Date().toISOString(),
      articles: patch.articles ?? existing?.articles ?? [],
      bundlesById: patch.bundlesById ?? existing?.bundlesById ?? {},
      lexicalLedger: patch.lexicalLedger ?? existing?.lexicalLedger ?? [],
      dossiers: patch.dossiers ?? existing?.dossiers ?? [],
      thesisCards: patch.thesisCards ?? existing?.thesisCards ?? [],
      commuteFlags: patch.commuteFlags ?? existing?.commuteFlags ?? [],
      unlockedKana: patch.unlockedKana ?? existing?.unlockedKana ?? [],
      unlockedPhonemes:
        patch.unlockedPhonemes ?? existing?.unlockedPhonemes ?? [],
      trackAResults: patch.trackAResults ?? existing?.trackAResults ?? {},
      trackBThreads: patch.trackBThreads ?? existing?.trackBThreads ?? {},
      localVoiceMemos:
        patch.localVoiceMemos ?? existing?.localVoiceMemos ?? {},
      dictCache: trimDictCache(patch.dictCache ?? existing?.dictCache ?? {}),
    };
    await backend.writeText(LOCAL_APP_STATE_PATH, JSON.stringify(merged));
    return merged;
  });
}

/**
 * Deletes only `local_app_state.v1.json` and `dict_cache.v1.json`.
 * Deliberately leaves `outbox_events.json` and `pending_status_patches.json` untouched
 * so offline outbox & status-patch deferral invariants remain intact across restarts/tests.
 */
export async function clearPersistedLocalState(
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<void> {
  await enqueueBackendWrite(backend, async () => {
    await backend.deleteFile(LOCAL_APP_STATE_PATH).catch(() => undefined);
    await backend.deleteFile(DICT_CACHE_PATH).catch(() => undefined);
  });
}

export async function saveLocalVoiceMemo(
  memo: LocalVoiceMemoRecord,
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<void> {
  const safeId = assertSafeArticleId(memo.flagId);
  await enqueueBackendWrite(backend, async () => {
    await backend.writeText(`memos/${safeId}.json`, JSON.stringify(memo));
  });
}

export async function loadLocalVoiceMemo(
  flagId: string,
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<LocalVoiceMemoRecord | null> {
  try {
    const safeId = assertSafeArticleId(flagId);
    const raw = await backend.readText(`memos/${safeId}.json`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalVoiceMemoRecord;
    if (!parsed || typeof parsed.base64Data !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function loadDictCache(
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<Record<string, DictCacheEntry>> {
  try {
    const raw = await backend.readText(DICT_CACHE_PATH);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, DictCacheEntry>;
  } catch {
    return {};
  }
}

export async function putDictCacheEntry(
  cacheKey: string,
  entry: DictCacheEntry,
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<void> {
  const normalizedKey = cacheKey.trim().toLowerCase();
  if (!normalizedKey) return;
  await enqueueBackendWrite(backend, async () => {
    const existing = await loadDictCache(backend);
    const next = trimDictCache({
      ...existing,
      [normalizedKey]: entry,
    });
    await backend.writeText(DICT_CACHE_PATH, JSON.stringify(next));
  });
}
