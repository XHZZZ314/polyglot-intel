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
  listLocalMagazineArticleIds,
  readLocalBundle,
  writeLocalBundle,
  type MagazineStorageBackend,
} from "./offlineMagazine";

export const LOCAL_APP_STATE_PATH = "local_app_state.v1.json";
export const DICT_CACHE_PATH = "dict_cache.v1.json";
export const VOICE_MEMOS_DIR = "voice_memos";
const LEGACY_MEMOS_DIR = "memos";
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

export interface LeanPersistedAppState {
  schemaVersion: 1;
  savedAt: string;
  articles: StudyArticleRow[];
  lexicalLedger: LexicalLedgerRow[];
  dossiers: DossierRow[];
  thesisCards: ThesisCardRow[];
  commuteFlags: CommuteFlagRow[];
  unlockedKana: string[];
  unlockedPhonemes: string[];
  trackAResults: Record<string, TrackAResponse>;
  trackBThreads: Record<string, unknown[]>;
  dictCache: Record<string, DictCacheEntry>;
}

export interface PersistedAppState extends LeanPersistedAppState {
  /**
   * Sharded to `magazine/{id}/bundle.v1.json` — NOT stored inside `local_app_state.v1.json`.
   * Kept optional/empty in memory for backward compatibility with legacy callers.
   */
  bundlesById: Record<string, StudyBundle>;
  /**
   * Sharded to `voice_memos/{id}.json` — NOT stored inside `local_app_state.v1.json`.
   * Kept optional/empty in memory for backward compatibility with legacy callers.
   */
  localVoiceMemos: Record<string, LocalVoiceMemoRecord>;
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

function sanitizeLeanState(raw: unknown): LeanPersistedAppState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<LeanPersistedAppState>;
  if (obj.schemaVersion !== 1) return null;

  return {
    schemaVersion: 1,
    savedAt: typeof obj.savedAt === "string" ? obj.savedAt : new Date().toISOString(),
    articles: Array.isArray(obj.articles) ? obj.articles : [],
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
    dictCache:
      obj.dictCache && typeof obj.dictCache === "object" ? obj.dictCache : {},
  };
}

function getVoiceMemoPath(flagId: string): string {
  return `${VOICE_MEMOS_DIR}/${assertSafeArticleId(flagId)}.json`;
}

async function writeShardedVoiceMemoDirect(
  memo: LocalVoiceMemoRecord,
  backend: MagazineStorageBackend
): Promise<void> {
  const path = getVoiceMemoPath(memo.flagId);
  await backend.writeText(path, JSON.stringify(memo));
}

async function migrateLegacyFieldsIfPresent(
  rawObj: Record<string, unknown>,
  lean: LeanPersistedAppState,
  backend: MagazineStorageBackend
): Promise<{
  migratedBundles: Record<string, StudyBundle>;
  migratedMemos: Record<string, LocalVoiceMemoRecord>;
}> {
  const hasLegacyBundlesKey = "bundlesById" in rawObj;
  const hasLegacyMemosKey = "localVoiceMemos" in rawObj;
  const migratedBundles: Record<string, StudyBundle> = {};
  const migratedMemos: Record<string, LocalVoiceMemoRecord> = {};

  if (!hasLegacyBundlesKey && !hasLegacyMemosKey) {
    return { migratedBundles, migratedMemos };
  }

  const rawBundles = rawObj.bundlesById;
  if (rawBundles && typeof rawBundles === "object" && !Array.isArray(rawBundles)) {
    for (const [aid, bundle] of Object.entries(
      rawBundles as Record<string, StudyBundle>
    )) {
      if (!bundle || typeof bundle !== "object") continue;
      try {
        const safeId = assertSafeArticleId(aid);
        await writeLocalBundle(safeId, bundle, backend);
        migratedBundles[safeId] = bundle;
      } catch {
        // Ignore invalid legacy article IDs
      }
    }
  }

  const rawMemos = rawObj.localVoiceMemos;
  if (rawMemos && typeof rawMemos === "object" && !Array.isArray(rawMemos)) {
    for (const [fid, memo] of Object.entries(
      rawMemos as Record<string, LocalVoiceMemoRecord>
    )) {
      if (!memo || typeof memo !== "object" || typeof memo.base64Data !== "string") {
        continue;
      }
      try {
        const normalizedMemo: LocalVoiceMemoRecord = {
          ...memo,
          flagId: memo.flagId || fid,
        };
        const safeId = assertSafeArticleId(normalizedMemo.flagId);
        await writeShardedVoiceMemoDirect(normalizedMemo, backend);
        migratedMemos[safeId] = normalizedMemo;
      } catch {
        // Ignore invalid legacy memo IDs
      }
    }
  }

  // Rewrite `local_app_state.v1.json` in lean form (without `bundlesById` / `localVoiceMemos`).
  await backend.writeText(LOCAL_APP_STATE_PATH, JSON.stringify(lean));

  return { migratedBundles, migratedMemos };
}

export async function loadPersistedLocalState(
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<PersistedAppState | null> {
  try {
    const raw = await backend.readText(LOCAL_APP_STATE_PATH);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    const lean = sanitizeLeanState(parsed);
    if (!lean) return null;

    const rawObj = parsed as Record<string, unknown>;
    const needsMigration =
      "bundlesById" in rawObj || "localVoiceMemos" in rawObj;

    let migratedBundles: Record<string, StudyBundle> = {};
    let migratedMemos: Record<string, LocalVoiceMemoRecord> = {};
    if (needsMigration) {
      const migrated = await enqueueBackendWrite(backend, () =>
        migrateLegacyFieldsIfPresent(rawObj, lean, backend)
      );
      migratedBundles = migrated.migratedBundles;
      migratedMemos = migrated.migratedMemos;
    }

    return {
      ...lean,
      bundlesById: migratedBundles,
      localVoiceMemos: migratedMemos,
    };
  } catch {
    return null;
  }
}

export async function savePersistedLocalState(
  patch: Partial<Omit<PersistedAppState, "schemaVersion" | "savedAt">>,
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<PersistedAppState> {
  return enqueueBackendWrite(backend, async () => {
    let existingLean: LeanPersistedAppState | null = null;
    try {
      const raw = await backend.readText(LOCAL_APP_STATE_PATH);
      if (raw) {
        existingLean = sanitizeLeanState(JSON.parse(raw));
      }
    } catch {
      existingLean = null;
    }

    // Shard any bundles / voice memos into per-ID files rather than monolithic `local_app_state.v1.json`.
    if (patch.bundlesById && typeof patch.bundlesById === "object") {
      for (const [aid, bundle] of Object.entries(patch.bundlesById)) {
        if (!bundle || typeof bundle !== "object") continue;
        try {
          await writeLocalBundle(aid, bundle, backend);
        } catch {
          // Ignore invalid articleId
        }
      }
    }

    if (patch.localVoiceMemos && typeof patch.localVoiceMemos === "object") {
      for (const [fid, memo] of Object.entries(patch.localVoiceMemos)) {
        if (!memo || typeof memo !== "object" || typeof memo.base64Data !== "string") {
          continue;
        }
        try {
          await writeShardedVoiceMemoDirect(
            { ...memo, flagId: memo.flagId || fid },
            backend
          );
        } catch {
          // Ignore invalid flagId
        }
      }
    }

    const mergedLean: LeanPersistedAppState = {
      schemaVersion: 1,
      savedAt: new Date().toISOString(),
      articles: patch.articles ?? existingLean?.articles ?? [],
      lexicalLedger: patch.lexicalLedger ?? existingLean?.lexicalLedger ?? [],
      dossiers: patch.dossiers ?? existingLean?.dossiers ?? [],
      thesisCards: patch.thesisCards ?? existingLean?.thesisCards ?? [],
      commuteFlags: patch.commuteFlags ?? existingLean?.commuteFlags ?? [],
      unlockedKana: patch.unlockedKana ?? existingLean?.unlockedKana ?? [],
      unlockedPhonemes:
        patch.unlockedPhonemes ?? existingLean?.unlockedPhonemes ?? [],
      trackAResults: patch.trackAResults ?? existingLean?.trackAResults ?? {},
      trackBThreads: patch.trackBThreads ?? existingLean?.trackBThreads ?? {},
      dictCache: trimDictCache(
        patch.dictCache ?? existingLean?.dictCache ?? {}
      ),
    };
    await backend.writeText(LOCAL_APP_STATE_PATH, JSON.stringify(mergedLean));
    return {
      ...mergedLean,
      bundlesById: {},
      localVoiceMemos: {},
    };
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
  assertSafeArticleId(memo.flagId);
  await enqueueBackendWrite(backend, async () => {
    await writeShardedVoiceMemoDirect(memo, backend);
  });
}

export async function loadLocalVoiceMemo(
  flagId: string,
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<LocalVoiceMemoRecord | null> {
  try {
    const safeId = assertSafeArticleId(flagId);
    const primaryPath = `${VOICE_MEMOS_DIR}/${safeId}.json`;
    let raw = await backend.readText(primaryPath);
    let fromLegacy = false;
    if (!raw) {
      raw = await backend.readText(`${LEGACY_MEMOS_DIR}/${safeId}.json`);
      fromLegacy = Boolean(raw);
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalVoiceMemoRecord;
    if (!parsed || typeof parsed.base64Data !== "string") return null;
    if (fromLegacy) {
      await writeShardedVoiceMemoDirect(
        { ...parsed, flagId: parsed.flagId || safeId },
        backend
      ).catch(() => undefined);
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function loadAllShardedVoiceMemos(
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<Record<string, LocalVoiceMemoRecord>> {
  const out: Record<string, LocalVoiceMemoRecord> = {};
  try {
    const [primaryFiles, legacyFiles] = await Promise.all([
      backend.listFiles(`${VOICE_MEMOS_DIR}/`).catch(() => [] as string[]),
      backend.listFiles(`${LEGACY_MEMOS_DIR}/`).catch(() => [] as string[]),
    ]);
    const idSet = new Set<string>();
    for (const file of [...primaryFiles, ...legacyFiles]) {
      if (!file.endsWith(".json")) continue;
      const base = file.split("/").pop()?.replace(/\.json$/, "") ?? "";
      if (base) idSet.add(base);
    }
    for (const fid of idSet) {
      const memo = await loadLocalVoiceMemo(fid, backend);
      if (memo) {
        out[memo.flagId || fid] = memo;
      }
    }
  } catch {
    // Ignore storage enumeration failures
  }
  return out;
}

export async function loadAllShardedBundles(
  backend: MagazineStorageBackend = getMagazineBackend()
): Promise<Record<string, StudyBundle>> {
  const out: Record<string, StudyBundle> = {};
  try {
    const ids = await listLocalMagazineArticleIds(backend);
    for (const aid of ids) {
      const bundle = await readLocalBundle(aid, backend);
      if (bundle) {
        out[aid] = bundle;
      }
    }
  } catch {
    // Ignore storage enumeration failures
  }
  return out;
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
