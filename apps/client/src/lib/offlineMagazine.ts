import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import type {
  ArticleResponse,
  CommuteFlagRow,
  CreateCommuteFlagRequest,
  CreateCommuteFlagResponse,
  FsrsEventItem,
  FsrsEventsResponse,
  FunnelStage,
  InboxStatus,
  OutboxEvent,
  ReadStatus,
  StudyArticleRow,
  StudyBundle,
} from "@polyglot-intel/contracts";
import { USER_ID } from "./supabase";

export const UUID_NAMESPACE_OID = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";

function parseUuidToBytes(uuidStr: string): Uint8Array {
  const hex = uuidStr.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(`Invalid UUID: ${uuidStr}`);
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function sha1Digest(message: Uint8Array): Uint8Array {
  const msgLen = message.length;
  const paddedLen = Math.ceil((msgLen + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(message);
  padded[msgLen] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, msgLen >>> 29, false);
  view.setUint32(paddedLen - 4, (msgLen << 3) >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Int32Array(80);
  const rotl = (n: number, bits: number): number =>
    (n << bits) | (n >>> (32 - bits));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getInt32(offset + t * 4, false);
    }
    for (let t = 16; t < 80; t++) {
      w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let t = 0; t < 80; t++) {
      let f: number;
      let k: number;
      if (t < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (t < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (t < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[t]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setInt32(0, h0, false);
  outView.setInt32(4, h1, false);
  outView.setInt32(8, h2, false);
  outView.setInt32(12, h3, false);
  outView.setInt32(16, h4, false);
  return out;
}

function formatBytesAsUuid(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Pure-TS RFC 4122 UUIDv5 matching Python `supabase_client._deterministic_flag_id`:
 * uuid5(NAMESPACE_OID, `${userId}:commute_flag:${eventId}`).
 */
export function deterministicFlagId(userId: string, eventId: string): string {
  const nsBytes = parseUuidToBytes(UUID_NAMESPACE_OID);
  const nameBytes = new TextEncoder().encode(`${userId}:commute_flag:${eventId}`);
  const payload = new Uint8Array(nsBytes.length + nameBytes.length);
  payload.set(nsBytes, 0);
  payload.set(nameBytes, nsBytes.length);

  const hash = sha1Digest(payload).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return formatBytesAsUuid(hash);
}

export const MAGAZINE_BUDGET_MIN_BYTES = 150 * 1024 * 1024;
export const MAGAZINE_BUDGET_MAX_BYTES = 350 * 1024 * 1024;
export const COMPLETED_AUDIO_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_ROLLING_DAYS = 3;
export const OUTBOX_FILE_PATH = "outbox_events.json";
export const OUTBOX_QUARANTINE_PATH = "outbox_quarantine.json";
export const PENDING_STATUS_PATCHES_PATH = "pending_status_patches.json";
export const STATUS_PATCH_QUARANTINE_PATH = "status_patch_quarantine.json";

export const ACTIVE_MAGAZINE_STAGES = new Set<FunnelStage>([
  "MORNING_DIGEST",
  "L1_PULSE",
  "L2_BUNDLE",
]);

export interface MagazineArticleMeta extends StudyArticleRow {
  synced_at: string;
  completed_at?: string | null;
  updated_at?: string | null;
}

export interface MagazineTelemetry {
  totalBytes: number;
  totalMB: number;
  audioBytes: number;
  bundleBytes: number;
  assetBytes: number;
  otherBytes: number;
  articleCount: number;
  audioCount: number;
  imageCount: number;
  withinBudget: boolean;
  budgetMinMB: number;
  budgetMaxMB: number;
  status: "below_target" | "within_target" | "over_budget";
}

export interface DecayResult {
  purgedColdMedia: string[];
  purged7dAudio: string[];
  evictedBudgetIds: string[];
}

export interface SyncMagazineResult {
  syncedIds: string[];
  skippedIds: string[];
  failedIds: string[];
  decayResult: DecayResult;
  telemetry: MagazineTelemetry;
  updatedBundles?: Record<string, StudyBundle>;
}

export interface CachedArticleAssetsIndex {
  cachedBundleIds: Record<string, boolean>;
  cachedAudioIds: Record<string, boolean>;
}

export interface PendingArticleStatusPatch {
  id: string;
  userId: string;
  kind: "article_status";
  targetId: string;
  payload: {
    read_status?: ReadStatus;
    is_pinned?: boolean;
    completed_at?: string | null;
    expires_at?: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface PendingFlagStatusPatch {
  id: string;
  userId: string;
  kind: "flag_status";
  targetId: string;
  payload: {
    inbox_status: InboxStatus;
  };
  createdAt: string;
  updatedAt: string;
}

export type PendingStatusPatch =
  | PendingArticleStatusPatch
  | PendingFlagStatusPatch;

export interface StatusPatchSender {
  updateArticleStatus?: (
    articleId: string,
    patch: { read_status?: ReadStatus; is_pinned?: boolean },
    userId?: string
  ) => Promise<ArticleResponse>;
  updateCommuteFlagStatus?: (
    flagId: string,
    inboxStatus: InboxStatus,
    userId?: string
  ) => Promise<CreateCommuteFlagResponse>;
}

export interface FlushStatusPatchesResult {
  flushedCount: number;
  remainingCount: number;
  failedIds: string[];
  quarantinedIds: string[];
  remainingPatches: PendingStatusPatch[];
  updatedFlags?: CommuteFlagRow[];
}

export interface FlushOutboxSender extends StatusPatchSender {
  postFsrsEvents(
    events: FsrsEventItem[],
    userId?: string
  ): Promise<FsrsEventsResponse>;
  createCommuteFlag(
    req: CreateCommuteFlagRequest
  ): Promise<CreateCommuteFlagResponse>;
}

export interface FlushOutboxResult {
  flushedCount: number;
  remainingCount: number;
  failedIds: string[];
  quarantinedIds?: string[];
  remainingEvents: OutboxEvent[];
  createdFlags?: CommuteFlagRow[];
  updatedFlags?: CommuteFlagRow[];
  statusPatchesFlushed?: number;
  statusPatchesRemaining?: number;
  statusPatchFailedIds?: string[];
  statusPatchQuarantinedIds?: string[];
}

export interface MagazineStorageBackend {
  readText(relPath: string): Promise<string | null>;
  writeText(relPath: string, content: string): Promise<void>;
  writeBytes(relPath: string, bytes: Uint8Array): Promise<void>;
  readBytes(relPath: string): Promise<Uint8Array | null>;
  deleteFile(relPath: string): Promise<void>;
  listFiles(prefix?: string): Promise<string[]>;
  getFileSize(relPath: string): Promise<number>;
}

export function assertSafeRelativePath(relPath: string): string {
  const trimmed = relPath.trim();
  if (
    !trimmed ||
    trimmed.includes("\0") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/") ||
    trimmed.includes("://")
  ) {
    throw new Error(`Unsafe magazine path: ${relPath}`);
  }
  const segments = trimmed.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`Path traversal segment rejected: ${relPath}`);
  }
  return segments.join("/");
}

export function assertSafePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (!trimmed) return "";
  const withoutTrailing = trimmed.replace(/\/+$/, "");
  if (!withoutTrailing) {
    throw new Error(`Unsafe magazine prefix: ${prefix}`);
  }
  const safe = assertSafeRelativePath(withoutTrailing);
  return trimmed.endsWith("/") ? `${safe}/` : safe;
}

export function assertSafeArticleId(articleId: string): string {
  const trimmed = articleId.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.includes("\0")
  ) {
    throw new Error(`Unsafe articleId: ${articleId}`);
  }
  return trimmed;
}

export function validateR2Key(r2Key: string, userId?: string): string {
  if (typeof r2Key !== "string" || !r2Key) {
    throw new Error(`Invalid R2 key: ${r2Key}`);
  }
  if (/[\u0000-\u001f\u007f]/.test(r2Key)) {
    throw new Error(`Invalid R2 key (control characters): ${r2Key}`);
  }
  if (r2Key !== r2Key.trim()) {
    throw new Error(`Invalid R2 key (leading/trailing whitespace): ${r2Key}`);
  }
  const clean = assertSafeRelativePath(r2Key);
  const segments = clean.split("/");
  if (segments.length < 3 || segments[0] !== "users") {
    throw new Error(
      `Invalid R2 key scope (must be users/{user_id}/...): ${r2Key}`
    );
  }
  if (
    segments.some(
      (s) => !s || !s.trim() || s !== s.trim() || s === "." || s === ".."
    )
  ) {
    throw new Error(`Invalid segment in R2 key: ${r2Key}`);
  }
  if (userId && segments[1] !== userId) {
    throw new Error(`R2 key user scope mismatch: ${r2Key}`);
  }
  return clean;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export class MemoryMagazineBackend implements MagazineStorageBackend {
  private files = new Map<string, Uint8Array>();

  async readText(relPath: string): Promise<string | null> {
    const safe = assertSafeRelativePath(relPath);
    const bytes = this.files.get(safe);
    if (!bytes) return null;
    return new TextDecoder("utf-8").decode(bytes);
  }

  async writeText(relPath: string, content: string): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    this.files.set(safe, new TextEncoder().encode(content));
  }

  async writeBytes(relPath: string, bytes: Uint8Array): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    this.files.set(safe, new Uint8Array(bytes));
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const safe = assertSafeRelativePath(relPath);
    const bytes = this.files.get(safe);
    return bytes ? new Uint8Array(bytes) : null;
  }

  async deleteFile(relPath: string): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    this.files.delete(safe);
  }

  async listFiles(prefix = ""): Promise<string[]> {
    const cleanPrefix = assertSafePrefix(prefix);
    const out: string[] = [];
    for (const key of this.files.keys()) {
      if (!cleanPrefix || key.startsWith(cleanPrefix)) {
        out.push(key);
      }
    }
    return out.sort();
  }

  async getFileSize(relPath: string): Promise<number> {
    const safe = assertSafeRelativePath(relPath);
    return this.files.get(safe)?.byteLength ?? 0;
  }

  clear(): void {
    this.files.clear();
  }
}

export class IndexedDBMagazineBackend implements MagazineStorageBackend {
  private readonly dbName = "polyglot_intel_magazine_v1";
  private readonly storeName = "files";
  private memoryFallback = new MemoryMagazineBackend();
  private dbInstance: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  private resetCachedConnection(): void {
    this.dbInstance = null;
    this.dbPromise = null;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    if (this.dbInstance) {
      return Promise.resolve(this.dbInstance);
    }
    if (this.dbPromise) {
      return this.dbPromise;
    }
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName);
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          this.dbInstance = db;
          db.onclose = () => {
            if (this.dbInstance === db) {
              this.resetCachedConnection();
            }
          };
          db.onversionchange = () => {
            if (this.dbInstance === db) {
              this.resetCachedConnection();
            }
            try {
              db.close();
            } catch {
              // Ignore
            }
          };
          resolve(db);
        };
        req.onerror = () => {
          this.resetCachedConnection();
          resolve(null);
        };
        req.onblocked = () => {
          this.resetCachedConnection();
          resolve(null);
        };
      } catch {
        this.resetCachedConnection();
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  close(): void {
    const db = this.dbInstance;
    this.resetCachedConnection();
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore
      }
    }
  }

  private async withDb<T>(
    operation: (db: IDBDatabase) => Promise<T>,
    fallback: () => Promise<T>
  ): Promise<T> {
    const db = await this.openDb();
    if (!db) {
      return fallback();
    }
    try {
      return await operation(db);
    } catch (err) {
      // Retry once if the cached IDBDatabase was closed externally (InvalidStateError)
      const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
      if (name === "InvalidStateError") {
        this.resetCachedConnection();
        const freshDb = await this.openDb();
        if (freshDb) {
          return operation(freshDb);
        }
        return fallback();
      }
      throw err;
    }
  }

  async readText(relPath: string): Promise<string | null> {
    const bytes = await this.readBytes(relPath);
    return bytes ? new TextDecoder("utf-8").decode(bytes) : null;
  }

  async writeText(relPath: string, content: string): Promise<void> {
    await this.writeBytes(relPath, new TextEncoder().encode(content));
  }

  async writeBytes(relPath: string, bytes: Uint8Array): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    await this.withDb(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(this.storeName, "readwrite");
          tx.objectStore(this.storeName).put(new Uint8Array(bytes), safe);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
        }),
      () => this.memoryFallback.writeBytes(safe, bytes)
    );
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const safe = assertSafeRelativePath(relPath);
    return this.withDb(
      (db) =>
        new Promise<Uint8Array | null>((resolve) => {
          const tx = db.transaction(this.storeName, "readonly");
          const req = tx.objectStore(this.storeName).get(safe);
          req.onsuccess = () => {
            const val = req.result;
            if (val instanceof Uint8Array) resolve(val);
            else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
            else resolve(null);
          };
          req.onerror = () => resolve(null);
        }),
      () => this.memoryFallback.readBytes(safe)
    );
  }

  async deleteFile(relPath: string): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    await this.withDb(
      (db) =>
        new Promise<void>((resolve) => {
          const tx = db.transaction(this.storeName, "readwrite");
          tx.objectStore(this.storeName).delete(safe);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        }),
      () => this.memoryFallback.deleteFile(safe)
    );
  }

  async listFiles(prefix = ""): Promise<string[]> {
    const cleanPrefix = assertSafePrefix(prefix);
    return this.withDb(
      (db) =>
        new Promise<string[]>((resolve) => {
          const tx = db.transaction(this.storeName, "readonly");
          const req = tx.objectStore(this.storeName).getAllKeys();
          req.onsuccess = () => {
            const keys = (req.result as string[]).filter(
              (k) => !cleanPrefix || k.startsWith(cleanPrefix)
            );
            resolve(keys.sort());
          };
          req.onerror = () => resolve([]);
        }),
      () => this.memoryFallback.listFiles(cleanPrefix)
    );
  }

  async getFileSize(relPath: string): Promise<number> {
    const bytes = await this.readBytes(relPath);
    return bytes ? bytes.byteLength : 0;
  }
}

export class CapacitorFilesystemBackend implements MagazineStorageBackend {
  async readText(relPath: string): Promise<string | null> {
    const safe = assertSafeRelativePath(relPath);
    try {
      const res = await Filesystem.readFile({
        path: safe,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      return typeof res.data === "string" ? res.data : null;
    } catch {
      return null;
    }
  }

  async writeText(relPath: string, content: string): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    await Filesystem.writeFile({
      path: safe,
      data: content,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  }

  async writeBytes(relPath: string, bytes: Uint8Array): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    await Filesystem.writeFile({
      path: safe,
      data: uint8ToBase64(bytes),
      directory: Directory.Data,
      recursive: true,
    });
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const safe = assertSafeRelativePath(relPath);
    try {
      const res = await Filesystem.readFile({
        path: safe,
        directory: Directory.Data,
      });
      if (typeof res.data === "string") {
        return base64ToUint8(res.data);
      }
      if (res.data instanceof Blob) {
        return new Uint8Array(await res.data.arrayBuffer());
      }
      return null;
    } catch {
      return null;
    }
  }

  async deleteFile(relPath: string): Promise<void> {
    const safe = assertSafeRelativePath(relPath);
    try {
      await Filesystem.deleteFile({
        path: safe,
        directory: Directory.Data,
      });
    } catch {
      // Ignore missing files
    }
  }

  async listFiles(prefix = ""): Promise<string[]> {
    const cleanPrefix = assertSafePrefix(prefix);
    const seen = new Set<string>();

    const shouldDescendDir = (dirRel: string): boolean => {
      if (!cleanPrefix) return true;
      return (
        dirRel.startsWith(cleanPrefix) ||
        cleanPrefix.startsWith(`${dirRel}/`)
      );
    };

    const walk = async (dirPath: string): Promise<void> => {
      const normalizedDir = dirPath.replace(/\/+$/, "");
      try {
        const res = await Filesystem.readdir({
          path: normalizedDir,
          directory: Directory.Data,
        });
        for (const entry of res.files) {
          const rel = normalizedDir
            ? `${normalizedDir}/${entry.name}`
            : entry.name;
          if (entry.type === "directory") {
            if (shouldDescendDir(rel)) {
              await walk(rel);
            }
          } else if (!cleanPrefix || rel.startsWith(cleanPrefix)) {
            seen.add(rel);
          }
        }
      } catch {
        // Directory may not exist yet
      }
    };

    if (!cleanPrefix || cleanPrefix.endsWith("/")) {
      await walk(cleanPrefix);
    } else {
      const lastSlash = cleanPrefix.lastIndexOf("/");
      const parentDir = lastSlash >= 0 ? cleanPrefix.slice(0, lastSlash) : "";
      await walk(parentDir);
      if (seen.size === 0) {
        await walk(cleanPrefix);
      }
    }

    return Array.from(seen).sort();
  }

  async getFileSize(relPath: string): Promise<number> {
    const safe = assertSafeRelativePath(relPath);
    try {
      const st = await Filesystem.stat({
        path: safe,
        directory: Directory.Data,
      });
      return st.size ?? 0;
    } catch {
      return 0;
    }
  }
}

export function createMemoryMagazineBackend(): MemoryMagazineBackend {
  return new MemoryMagazineBackend();
}

let activeBackend: MagazineStorageBackend | null = null;

export function setMagazineBackend(backend: MagazineStorageBackend): void {
  activeBackend = backend;
}

export function resetMagazineBackend(): void {
  activeBackend = null;
}

export function getMagazineBackend(): MagazineStorageBackend {
  if (activeBackend) return activeBackend;
  if (Capacitor.isNativePlatform()) {
    activeBackend = new CapacitorFilesystemBackend();
  } else if (typeof indexedDB !== "undefined") {
    activeBackend = new IndexedDBMagazineBackend();
  } else {
    activeBackend = new MemoryMagazineBackend();
  }
  return activeBackend;
}

function parseTimestampMs(ts: string | null | undefined): number | null {
  if (!ts) return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

function getArticleDirPrefix(articleId: string): string {
  return `magazine/${assertSafeArticleId(articleId)}`;
}

export function isRemoteBundleNewer(
  remoteBundleUpdatedAt: string | null | undefined,
  localBundleUpdatedAt: string | null | undefined
): boolean {
  const remoteMs = parseTimestampMs(remoteBundleUpdatedAt);
  if (remoteMs === null) return false;
  const localMs = parseTimestampMs(localBundleUpdatedAt);
  if (localMs === null) return true;
  return remoteMs > localMs;
}

export async function readLocalArticleMeta(
  articleId: string,
  backend = getMagazineBackend()
): Promise<MagazineArticleMeta | null> {
  const dir = getArticleDirPrefix(articleId);
  const raw = await backend.readText(`${dir}/meta.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MagazineArticleMeta;
  } catch {
    return null;
  }
}

export async function writeLocalArticleMeta(
  articleId: string,
  meta: MagazineArticleMeta,
  backend = getMagazineBackend()
): Promise<void> {
  const dir = getArticleDirPrefix(articleId);
  await backend.writeText(`${dir}/meta.json`, JSON.stringify(meta));
}

export async function readLocalBundle(
  articleId: string,
  backend = getMagazineBackend()
): Promise<StudyBundle | null> {
  const dir = getArticleDirPrefix(articleId);
  const raw = await backend.readText(`${dir}/bundle.v1.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StudyBundle;
  } catch {
    return null;
  }
}

export async function writeLocalBundle(
  articleId: string,
  bundle: StudyBundle,
  backend = getMagazineBackend()
): Promise<void> {
  const dir = getArticleDirPrefix(articleId);
  await backend.writeText(`${dir}/bundle.v1.json`, JSON.stringify(bundle));
}

export async function listCachedArticleAssets(
  backend = getMagazineBackend()
): Promise<CachedArticleAssetsIndex> {
  const files = await backend.listFiles("magazine/");
  const cachedBundleIds: Record<string, boolean> = {};
  const cachedAudioIds: Record<string, boolean> = {};
  for (const file of files) {
    const parts = file.split("/");
    if (parts.length === 3 && parts[0] === "magazine" && parts[1]) {
      const aid = parts[1];
      if (parts[2] === "bundle.v1.json") {
        cachedBundleIds[aid] = true;
      } else if (parts[2] === "narration.opus") {
        cachedAudioIds[aid] = true;
      }
    }
  }
  return { cachedBundleIds, cachedAudioIds };
}

export async function updateLocalArticleMeta(
  articleId: string,
  patch: Partial<MagazineArticleMeta>,
  backend = getMagazineBackend()
): Promise<MagazineArticleMeta | null> {
  const existing = await readLocalArticleMeta(articleId, backend);
  if (!existing) return null;
  const updated: MagazineArticleMeta = {
    ...existing,
    ...patch,
    updated_at: patch.updated_at ?? new Date().toISOString(),
  };
  await backend.writeText(
    `${getArticleDirPrefix(articleId)}/meta.json`,
    JSON.stringify(updated)
  );
  return updated;
}

export async function listLocalMagazineArticleIds(
  backend = getMagazineBackend()
): Promise<string[]> {
  const files = await backend.listFiles("magazine/");
  const ids = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    if (parts.length >= 3 && parts[0] === "magazine" && parts[1]) {
      ids.add(parts[1]);
    }
  }
  return Array.from(ids).sort();
}

export async function syncMagazine(
  remoteArticles: StudyArticleRow[],
  options: {
    bundlesById?: Record<string, StudyBundle>;
    fetchBundle?: (article: StudyArticleRow) => Promise<StudyBundle | null>;
    fetchAssetBytes?: (r2Key: string) => Promise<Uint8Array | null>;
    userId?: string;
    nowIso?: string;
    rollingDays?: number;
    maxBudgetBytes?: number;
    backend?: MagazineStorageBackend;
  } = {}
): Promise<SyncMagazineResult> {
  const backend = options.backend ?? getMagazineBackend();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = parseTimestampMs(nowIso) ?? Date.now();
  const rollingDays = options.rollingDays ?? DEFAULT_ROLLING_DAYS;
  const rollingMs = rollingDays * 24 * 60 * 60 * 1000;

  const syncedIds: string[] = [];
  const skippedIds: string[] = [];
  const failedIds: string[] = [];
  const remoteColdIds = new Set<string>();
  const updatedBundles: Record<string, StudyBundle> = {};

  const pendingPatches = await listPendingStatusPatches(backend);
  const pendingArticlePatchByKey = new Map<string, PendingArticleStatusPatch>();
  for (const patch of pendingPatches) {
    if (patch.kind !== "article_status") continue;
    try {
      const safeTarget = assertSafeArticleId(patch.targetId);
      pendingArticlePatchByKey.set(`${patch.userId}:${safeTarget}`, patch);
    } catch {
      // Ignore invalid targetId
    }
  }
  const findPendingArticlePatch = (
    art: StudyArticleRow,
    safeId: string
  ): PendingArticleStatusPatch | undefined => {
    if (options.userId) {
      return pendingArticlePatchByKey.get(`${options.userId}:${safeId}`);
    }
    return (
      pendingArticlePatchByKey.get(`${art.user_id}:${safeId}`) ??
      pendingArticlePatchByKey.get(`${USER_ID}:${safeId}`)
    );
  };

  for (const art of remoteArticles) {
    const safeId = assertSafeArticleId(art.id);
    const existingMeta = await readLocalArticleMeta(safeId, backend);
    const pendingPatch = findPendingArticlePatch(art, safeId);
    const preserveLocalPin = existingMeta?.is_pinned === true;
    const effectiveIsPinned =
      pendingPatch?.payload.is_pinned !== undefined
        ? pendingPatch.payload.is_pinned
        : art.is_pinned || preserveLocalPin;
    const effectiveReadStatus =
      pendingPatch?.payload.read_status ?? art.read_status;
    const hasProtectedLocalStatus =
      Boolean(pendingPatch) &&
      (effectiveReadStatus === "fluency_loop" ||
        effectiveReadStatus === "completed" ||
        effectiveIsPinned);
    const effectiveFunnelStage: FunnelStage =
      art.funnel_stage === "COLD_ARCHIVE" && hasProtectedLocalStatus
        ? existingMeta?.funnel_stage &&
          existingMeta.funnel_stage !== "COLD_ARCHIVE"
          ? existingMeta.funnel_stage
          : "L2_BUNDLE"
        : art.funnel_stage;
    const effectiveExpiresAt = effectiveIsPinned
      ? null
      : pendingPatch &&
        "expires_at" in pendingPatch.payload &&
        pendingPatch.payload.expires_at !== undefined
      ? pendingPatch.payload.expires_at
      : art.expires_at;
    const effectiveCompletedAt =
      pendingPatch && "completed_at" in pendingPatch.payload
        ? pendingPatch.payload.completed_at ?? null
        : effectiveReadStatus === "completed"
        ? existingMeta?.completed_at ?? nowIso
        : existingMeta?.completed_at ?? null;

    if (effectiveFunnelStage === "COLD_ARCHIVE") {
      if (!effectiveIsPinned && !hasProtectedLocalStatus) {
        remoteColdIds.add(safeId);
      } else if (existingMeta) {
        await updateLocalArticleMeta(
          safeId,
          {
            read_status: effectiveReadStatus,
            is_pinned: effectiveIsPinned,
            expires_at: effectiveExpiresAt,
            completed_at: effectiveCompletedAt,
          },
          backend
        );
      }
      skippedIds.push(safeId);
      continue;
    }

    if (!ACTIVE_MAGAZINE_STAGES.has(effectiveFunnelStage)) {
      skippedIds.push(safeId);
      continue;
    }

    const refMs =
      parseTimestampMs(art.published_at) ?? parseTimestampMs(art.created_at);
    if (
      refMs !== null &&
      nowMs - refMs > rollingMs &&
      !effectiveIsPinned &&
      effectiveReadStatus !== "fluency_loop"
    ) {
      if (existingMeta) {
        const reconciledMeta: MagazineArticleMeta = {
          ...existingMeta,
          ...art,
          funnel_stage: effectiveFunnelStage,
          read_status: effectiveReadStatus,
          is_pinned: effectiveIsPinned,
          expires_at: effectiveExpiresAt,
          synced_at: existingMeta.synced_at ?? nowIso,
          completed_at: effectiveCompletedAt,
          updated_at: nowIso,
        };
        await backend.writeText(
          `${getArticleDirPrefix(safeId)}/meta.json`,
          JSON.stringify(reconciledMeta)
        );
      }
      skippedIds.push(safeId);
      continue;
    }

    const dir = getArticleDirPrefix(safeId);
    const localDiskBundle = await readLocalBundle(safeId, backend);
    const needsRemoteRefresh =
      Boolean(options.fetchBundle) &&
      isRemoteBundleNewer(
        art.bundle_updated_at,
        existingMeta?.bundle_updated_at
      );

    let articleFailed = false;
    let bundle: StudyBundle | null = needsRemoteRefresh
      ? null
      : options.bundlesById?.[safeId] ?? localDiskBundle ?? null;

    if (!bundle && options.fetchBundle) {
      try {
        if (art.r2_bundle_key) {
          validateR2Key(art.r2_bundle_key, options.userId);
        }
        bundle = await options.fetchBundle(art);
        if (!bundle) {
          articleFailed = true;
          if (!failedIds.includes(safeId)) failedIds.push(safeId);
        }
      } catch {
        articleFailed = true;
        if (!failedIds.includes(safeId)) failedIds.push(safeId);
      }
    }

    const effectiveBundleUpdatedAt =
      articleFailed && needsRemoteRefresh
        ? existingMeta?.bundle_updated_at ?? null
        : art.bundle_updated_at ?? existingMeta?.bundle_updated_at ?? null;

    const meta: MagazineArticleMeta = {
      ...art,
      funnel_stage: effectiveFunnelStage,
      read_status: effectiveReadStatus,
      is_pinned: effectiveIsPinned,
      expires_at: effectiveExpiresAt,
      synced_at: existingMeta?.synced_at ?? nowIso,
      completed_at: effectiveCompletedAt,
      bundle_updated_at: effectiveBundleUpdatedAt,
    };
    await backend.writeText(`${dir}/meta.json`, JSON.stringify(meta));

    if (bundle) {
      await backend.writeText(`${dir}/bundle.v1.json`, JSON.stringify(bundle));
      updatedBundles[safeId] = bundle;

      // Dual R2 key resolution: use exact r2_audio_key or bundle.audioTrack.r2Key
      const audioR2Key = art.r2_audio_key ?? bundle.audioTrack?.r2Key ?? null;
      const existingAudio = await backend.getFileSize(`${dir}/narration.opus`);
      const audioKeyChanged =
        Boolean(audioR2Key) &&
        Boolean(existingMeta?.r2_audio_key) &&
        existingMeta?.r2_audio_key !== audioR2Key;
      if (audioR2Key && (existingAudio === 0 || audioKeyChanged)) {
        try {
          const validAudioKey = validateR2Key(audioR2Key, options.userId);
          if (options.fetchAssetBytes) {
            const bytes = await options.fetchAssetBytes(validAudioKey);
            if (bytes && bytes.byteLength > 0) {
              await backend.writeBytes(`${dir}/narration.opus`, bytes);
            }
          }
        } catch {
          articleFailed = true;
          if (!failedIds.includes(safeId)) failedIds.push(safeId);
        }
      }

      // Download inline assets (.webp) using exact r2ImageKey
      for (const para of bundle.paragraphs) {
        for (const asset of para.inlineAssets) {
          if (!asset.r2ImageKey) continue;
          const safeAssetId = assertSafeArticleId(asset.assetId);
          const localImgPath = `${dir}/figures/${safeAssetId}.webp`;
          const existingImg = await backend.getFileSize(localImgPath);
          if (existingImg > 0) continue;
          try {
            const validImgKey = validateR2Key(asset.r2ImageKey, options.userId);
            if (options.fetchAssetBytes) {
              const imgBytes = await options.fetchAssetBytes(validImgKey);
              if (imgBytes && imgBytes.byteLength > 0) {
                await backend.writeBytes(localImgPath, imgBytes);
              }
            }
          } catch {
            articleFailed = true;
            if (!failedIds.includes(safeId)) failedIds.push(safeId);
          }
        }
      }
    }

    if (!articleFailed) {
      syncedIds.push(safeId);
    }
  }

  const decayResult = await runRollingDecay({
    remoteColdIds,
    nowIso,
    maxBudgetBytes: options.maxBudgetBytes,
    backend,
  });

  const telemetry = await getStorageTelemetry(
    options.maxBudgetBytes ?? MAGAZINE_BUDGET_MAX_BYTES,
    backend
  );

  return {
    syncedIds,
    skippedIds,
    failedIds,
    decayResult,
    telemetry,
    updatedBundles,
  };
}

export async function runRollingDecay(options: {
  remoteColdIds?: Set<string> | string[];
  nowIso?: string;
  maxBudgetBytes?: number;
  backend?: MagazineStorageBackend;
} = {}): Promise<DecayResult> {
  const backend = options.backend ?? getMagazineBackend();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = parseTimestampMs(nowIso) ?? Date.now();
  const maxBudgetBytes = options.maxBudgetBytes ?? MAGAZINE_BUDGET_MAX_BYTES;

  const coldSet =
    options.remoteColdIds instanceof Set
      ? options.remoteColdIds
      : new Set(options.remoteColdIds ?? []);

  const purgedColdMedia: string[] = [];
  const purged7dAudio: string[] = [];
  const evictedBudgetIds: string[] = [];

  const articleIds = await listLocalMagazineArticleIds(backend);

  for (const aid of articleIds) {
    const dir = getArticleDirPrefix(aid);
    const meta = await readLocalArticleMeta(aid, backend);
    const files = await backend.listFiles(`${dir}/`);
    const audioFiles = files.filter((f) => f.endsWith(".opus"));
    const imageFiles = files.filter((f) => f.endsWith(".webp"));

    // Pinned articles are strictly immune to 72h COLD_ARCHIVE purge & 7d decay.
    if (meta?.is_pinned) {
      continue;
    }

    const expiresMs = parseTimestampMs(meta?.expires_at);
    const isExpiredUnread =
      meta?.read_status === "unread" &&
      expiresMs !== null &&
      expiresMs < nowMs;
    const isCold =
      coldSet.has(aid) ||
      meta?.funnel_stage === "COLD_ARCHIVE" ||
      isExpiredUnread;

    if (isCold) {
      for (const f of [...audioFiles, ...imageFiles]) {
        await backend.deleteFile(f);
      }
      if (meta) {
        await backend.writeText(
          `${dir}/meta.json`,
          JSON.stringify({
            ...meta,
            funnel_stage: "COLD_ARCHIVE",
            r2_audio_key: null,
          } satisfies MagazineArticleMeta)
        );
      }
      purgedColdMedia.push(aid);
      continue;
    }

    // 7-day post-completed .opus deletion, explicitly exempting fluency_loop.
    if (meta?.read_status === "completed") {
      const refMs =
        parseTimestampMs(meta.completed_at) ??
        parseTimestampMs(meta.updated_at) ??
        parseTimestampMs(meta.published_at) ??
        parseTimestampMs(meta.created_at) ??
        parseTimestampMs(meta.synced_at);

      if (refMs !== null && nowMs - refMs > COMPLETED_AUDIO_TTL_MS) {
        for (const f of audioFiles) {
          await backend.deleteFile(f);
        }
        if (audioFiles.length > 0) {
          purged7dAudio.push(aid);
        }
      }
    }
  }

  // Enforce max budget (default 350MB) by evicting oldest non-pinned, non-fluency_loop media.
  let telemetry = await getStorageTelemetry(maxBudgetBytes, backend);
  if (telemetry.totalBytes > maxBudgetBytes) {
    interface EvictionCandidate {
      aid: string;
      priority: number;
      refMs: number;
      mediaFiles: string[];
    }
    const candidates: EvictionCandidate[] = [];

    for (const aid of articleIds) {
      const dir = getArticleDirPrefix(aid);
      const meta = await readLocalArticleMeta(aid, backend);
      if (meta?.is_pinned || meta?.read_status === "fluency_loop") {
        continue;
      }
      const files = await backend.listFiles(`${dir}/`);
      const mediaFiles = files.filter(
        (f) => f.endsWith(".opus") || f.endsWith(".webp")
      );
      if (mediaFiles.length === 0) continue;
      const priority = meta?.read_status === "completed" ? 0 : 1;
      const refMs =
        parseTimestampMs(meta?.completed_at) ??
        parseTimestampMs(meta?.published_at) ??
        parseTimestampMs(meta?.created_at) ??
        parseTimestampMs(meta?.synced_at) ??
        0;
      candidates.push({ aid, priority, refMs, mediaFiles });
    }

    candidates.sort((a, b) =>
      a.priority !== b.priority ? a.priority - b.priority : a.refMs - b.refMs
    );

    for (const cand of candidates) {
      if (telemetry.totalBytes <= maxBudgetBytes) break;
      for (const f of cand.mediaFiles) {
        await backend.deleteFile(f);
      }
      evictedBudgetIds.push(cand.aid);
      telemetry = await getStorageTelemetry(maxBudgetBytes, backend);
    }
  }

  return {
    purgedColdMedia,
    purged7dAudio,
    evictedBudgetIds,
  };
}

export async function getStorageTelemetry(
  maxBudgetBytes = MAGAZINE_BUDGET_MAX_BYTES,
  backend = getMagazineBackend()
): Promise<MagazineTelemetry> {
  const allFiles = await backend.listFiles("magazine/");
  let audioBytes = 0;
  let bundleBytes = 0;
  let assetBytes = 0;
  let otherBytes = 0;
  let audioCount = 0;
  let imageCount = 0;
  const articleIds = new Set<string>();

  for (const file of allFiles) {
    const parts = file.split("/");
    if (parts[1]) articleIds.add(parts[1]);
    const size = await backend.getFileSize(file);
    if (file.endsWith(".opus")) {
      audioBytes += size;
      audioCount += 1;
    } else if (file.endsWith("bundle.v1.json") || file.endsWith("meta.json")) {
      bundleBytes += size;
    } else if (file.endsWith(".webp")) {
      assetBytes += size;
      imageCount += 1;
    } else {
      otherBytes += size;
    }
  }

  const outboxSize = await backend.getFileSize(OUTBOX_FILE_PATH);
  const statusPatchSize = await backend.getFileSize(PENDING_STATUS_PATCHES_PATH);
  otherBytes += outboxSize + statusPatchSize;

  const totalBytes = audioBytes + bundleBytes + assetBytes + otherBytes;
  const totalMB = Number((totalBytes / (1024 * 1024)).toFixed(2));
  const status: MagazineTelemetry["status"] =
    totalBytes > maxBudgetBytes
      ? "over_budget"
      : totalBytes >= MAGAZINE_BUDGET_MIN_BYTES
      ? "within_target"
      : "below_target";

  return {
    totalBytes,
    totalMB,
    audioBytes,
    bundleBytes,
    assetBytes,
    otherBytes,
    articleCount: articleIds.size,
    audioCount,
    imageCount,
    withinBudget: totalBytes <= maxBudgetBytes,
    budgetMinMB: Math.round(MAGAZINE_BUDGET_MIN_BYTES / (1024 * 1024)),
    budgetMaxMB: Math.round(maxBudgetBytes / (1024 * 1024)),
    status,
  };
}

const outboxLockChains = new WeakMap<MagazineStorageBackend, Promise<void>>();
const outboxFlushChains = new WeakMap<MagazineStorageBackend, Promise<void>>();

function withOutboxLock<T>(
  backend: MagazineStorageBackend,
  fn: () => Promise<T>
): Promise<T> {
  const prev = outboxLockChains.get(backend) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  outboxLockChains.set(
    backend,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

function withOutboxFlushLock<T>(
  backend: MagazineStorageBackend,
  fn: () => Promise<T>
): Promise<T> {
  const prev = outboxFlushChains.get(backend) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  outboxFlushChains.set(
    backend,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

function isValidOutboxEvent(item: unknown): item is OutboxEvent {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const candidate = item as Record<string, unknown>;
  if (candidate.type !== "fsrs_event" && candidate.type !== "commute_flag") {
    return false;
  }
  if (typeof candidate.id !== "string" || !candidate.id.trim()) {
    return false;
  }
  const payload = candidate.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  const payloadObj = payload as Record<string, unknown>;
  if (
    typeof payloadObj.event_id !== "string" ||
    !payloadObj.event_id.trim()
  ) {
    return false;
  }
  return true;
}

export function getOutboxEventId(event: OutboxEvent): string {
  return event?.payload?.event_id || event?.id || "";
}

export async function listOutboxEvents(
  backend = getMagazineBackend()
): Promise<OutboxEvent[]> {
  const raw = await backend.readText(OUTBOX_FILE_PATH);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isValidOutboxEvent) : [];
  } catch {
    return [];
  }
}

export async function enqueueOutboxEvent(
  event: OutboxEvent,
  backend = getMagazineBackend()
): Promise<{ queuedCount: number; added: boolean; events: OutboxEvent[] }> {
  return withOutboxLock(backend, async () => {
    const existing = await listOutboxEvents(backend);
    const incomingKey = getOutboxEventId(event);

    const duplicate = existing.some(
      (e) => getOutboxEventId(e) === incomingKey || e.id === event.id
    );
    if (duplicate) {
      return {
        queuedCount: existing.length,
        added: false,
        events: existing,
      };
    }

    const next = [...existing, event];
    await backend.writeText(OUTBOX_FILE_PATH, JSON.stringify(next));
    return {
      queuedCount: next.length,
      added: true,
      events: next,
    };
  });
}

export function isPermanentClientError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: unknown }).status;
  return status === 400 || status === 404 || status === 422;
}

const statusPatchLockChains = new WeakMap<
  MagazineStorageBackend,
  Promise<void>
>();
const statusPatchFlushChains = new WeakMap<
  MagazineStorageBackend,
  Promise<void>
>();

function withStatusPatchLock<T>(
  backend: MagazineStorageBackend,
  fn: () => Promise<T>
): Promise<T> {
  const prev = statusPatchLockChains.get(backend) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  statusPatchLockChains.set(
    backend,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

function withStatusPatchFlushLock<T>(
  backend: MagazineStorageBackend,
  fn: () => Promise<T>
): Promise<T> {
  const prev = statusPatchFlushChains.get(backend) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  statusPatchFlushChains.set(
    backend,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

function isValidPendingStatusPatch(item: unknown): item is PendingStatusPatch {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const c = item as Record<string, unknown>;
  if (c.kind !== "article_status" && c.kind !== "flag_status") return false;
  if (typeof c.id !== "string" || !c.id.trim()) return false;
  if (typeof c.userId !== "string" || !c.userId.trim()) return false;
  if (typeof c.targetId !== "string" || !c.targetId.trim()) return false;
  if (!c.payload || typeof c.payload !== "object" || Array.isArray(c.payload)) {
    return false;
  }
  const p = c.payload as Record<string, unknown>;
  if (c.kind === "flag_status") {
    return (
      p.inbox_status === "pending" ||
      p.inbox_status === "prewarmed" ||
      p.inbox_status === "resolved"
    );
  }
  const hasReadStatus =
    p.read_status === "unread" ||
    p.read_status === "in_progress" ||
    p.read_status === "completed" ||
    p.read_status === "fluency_loop";
  const hasPin = typeof p.is_pinned === "boolean";
  return hasReadStatus || hasPin;
}

export async function listPendingStatusPatches(
  backend = getMagazineBackend(),
  userId?: string
): Promise<PendingStatusPatch[]> {
  const raw = await backend.readText(PENDING_STATUS_PATCHES_PATH);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(isValidPendingStatusPatch);
    return userId ? valid.filter((p) => p.userId === userId) : valid;
  } catch {
    return [];
  }
}

export async function enqueueStatusPatch(
  input:
    | {
        userId?: string;
        kind: "article_status";
        targetId: string;
        payload: PendingArticleStatusPatch["payload"];
        timestamp?: string;
      }
    | {
        userId?: string;
        kind: "flag_status";
        targetId: string;
        payload: PendingFlagStatusPatch["payload"];
        timestamp?: string;
      },
  backend = getMagazineBackend()
): Promise<PendingStatusPatch[]> {
  return withStatusPatchLock(backend, async () => {
    const userId = (input.userId ?? USER_ID).trim() || USER_ID;
    const targetId = input.targetId.trim();
    const nowIso = input.timestamp ?? new Date().toISOString();
    const existing = await listPendingStatusPatches(backend);

    const matchIdx = existing.findIndex(
      (p) =>
        p.userId === userId && p.kind === input.kind && p.targetId === targetId
    );

    let next: PendingStatusPatch[];
    if (matchIdx >= 0) {
      const prev = existing[matchIdx];
      const coalesced: PendingStatusPatch =
        input.kind === "article_status" && prev.kind === "article_status"
          ? {
              ...prev,
              payload: { ...prev.payload, ...input.payload },
              updatedAt: nowIso,
            }
          : {
              ...(prev as PendingFlagStatusPatch),
              kind: "flag_status",
              payload: input.payload as PendingFlagStatusPatch["payload"],
              updatedAt: nowIso,
            };
      next = existing.map((item, idx) => (idx === matchIdx ? coalesced : item));
    } else {
      const created: PendingStatusPatch =
        input.kind === "article_status"
          ? {
              id: `${input.kind}:${userId}:${targetId}`,
              userId,
              kind: "article_status",
              targetId,
              payload: { ...input.payload },
              createdAt: nowIso,
              updatedAt: nowIso,
            }
          : {
              id: `${input.kind}:${userId}:${targetId}`,
              userId,
              kind: "flag_status",
              targetId,
              payload: { ...input.payload },
              createdAt: nowIso,
              updatedAt: nowIso,
            };
      next = [...existing, created];
    }

    await backend.writeText(PENDING_STATUS_PATCHES_PATH, JSON.stringify(next));
    return next.filter((p) => p.userId === userId);
  });
}

export async function removePendingStatusPatch(
  userId: string,
  kind: PendingStatusPatch["kind"],
  targetId: string,
  backend = getMagazineBackend()
): Promise<PendingStatusPatch[]> {
  return withStatusPatchLock(backend, async () => {
    const existing = await listPendingStatusPatches(backend);
    const next = existing.filter(
      (p) => !(p.userId === userId && p.kind === kind && p.targetId === targetId)
    );
    if (next.length !== existing.length) {
      await backend.writeText(PENDING_STATUS_PATCHES_PATH, JSON.stringify(next));
    }
    return next.filter((p) => p.userId === userId);
  });
}

export async function flushPendingStatusPatches(
  sender: StatusPatchSender,
  userId = USER_ID,
  backend = getMagazineBackend()
): Promise<FlushStatusPatchesResult> {
  return withStatusPatchFlushLock(backend, async () => {
    const snapshot = await withStatusPatchLock(backend, async () => {
      const allPatches = await listPendingStatusPatches(backend);
      const pendingOutboxEvents = await listOutboxEvents(backend);
      return { allPatches, pendingOutboxEvents };
    });
    const userPatches = snapshot.allPatches.filter((p) => p.userId === userId);
    if (userPatches.length === 0) {
      return {
        flushedCount: 0,
        remainingCount: 0,
        failedIds: [],
        quarantinedIds: [],
        remainingPatches: [],
        updatedFlags: [],
      };
    }

    const sorted = [...userPatches].sort((a, b) => {
      const ta = parseTimestampMs(a.updatedAt) ?? 0;
      const tb = parseTimestampMs(b.updatedAt) ?? 0;
      return ta - tb;
    });

    const pendingOutboxFlagEvents = snapshot.pendingOutboxEvents.filter(
      (e): e is Extract<OutboxEvent, { type: "commute_flag" }> =>
        e.type === "commute_flag"
    );
    const pendingOutboxFlagIdsByUser = new Map<string, Set<string>>();
    const getPendingOutboxFlagIds = (uid: string): Set<string> => {
      let ids = pendingOutboxFlagIdsByUser.get(uid);
      if (!ids) {
        ids = new Set(
          pendingOutboxFlagEvents.map((e) =>
            deterministicFlagId(uid, getOutboxEventId(e))
          )
        );
        pendingOutboxFlagIdsByUser.set(uid, ids);
      }
      return ids;
    };

    const succeededUpdatedAtByKey = new Map<string, string>();
    const quarantinedUpdatedAtByKey = new Map<string, string>();
    const quarantinedPatches: PendingStatusPatch[] = [];
    const failedIds: string[] = [];
    const updatedFlagsById = new Map<string, CommuteFlagRow>();

    for (const patch of sorted) {
      const key = `${patch.kind}:${patch.userId}:${patch.targetId}`;
      if (patch.kind === "article_status") {
        if (!sender.updateArticleStatus) {
          continue;
        }
        try {
          const bodyPatch: { read_status?: ReadStatus; is_pinned?: boolean } = {};
          if (patch.payload.read_status !== undefined) {
            bodyPatch.read_status = patch.payload.read_status;
          }
          if (patch.payload.is_pinned !== undefined) {
            bodyPatch.is_pinned = patch.payload.is_pinned;
          }
          await sender.updateArticleStatus(
            patch.targetId,
            bodyPatch,
            patch.userId
          );
          succeededUpdatedAtByKey.set(key, patch.updatedAt);
        } catch (err) {
          failedIds.push(patch.id);
          if (isPermanentClientError(err)) {
            quarantinedUpdatedAtByKey.set(key, patch.updatedAt);
            quarantinedPatches.push(patch);
          }
        }
      } else {
        if (!sender.updateCommuteFlagStatus) {
          continue;
        }
        if (getPendingOutboxFlagIds(patch.userId).has(patch.targetId)) {
          continue;
        }
        try {
          const res = await sender.updateCommuteFlagStatus(
            patch.targetId,
            patch.payload.inbox_status,
            patch.userId
          );
          if (res?.flag) {
            updatedFlagsById.set(res.flag.id, res.flag);
          }
          succeededUpdatedAtByKey.set(key, patch.updatedAt);
        } catch (err) {
          failedIds.push(patch.id);
          if (isPermanentClientError(err)) {
            quarantinedUpdatedAtByKey.set(key, patch.updatedAt);
            quarantinedPatches.push(patch);
          }
        }
      }
    }

    const remainingUser = await withStatusPatchLock(backend, async () => {
      if (quarantinedPatches.length > 0) {
        let prevQuarantine: PendingStatusPatch[] = [];
        const rawQ = await backend.readText(STATUS_PATCH_QUARANTINE_PATH);
        if (rawQ) {
          try {
            const parsed = JSON.parse(rawQ);
            if (Array.isArray(parsed)) {
              prevQuarantine = parsed.filter(isValidPendingStatusPatch);
            }
          } catch {
            prevQuarantine = [];
          }
        }
        await backend.writeText(
          STATUS_PATCH_QUARANTINE_PATH,
          JSON.stringify([...prevQuarantine, ...quarantinedPatches])
        );
      }

      // Re-read current pending patches so patches enqueued/updated during network I/O are never lost
      const latestAll = await listPendingStatusPatches(backend);
      const nextAll = latestAll.filter((patch) => {
        const key = `${patch.kind}:${patch.userId}:${patch.targetId}`;
        if (succeededUpdatedAtByKey.get(key) === patch.updatedAt) return false;
        if (quarantinedUpdatedAtByKey.get(key) === patch.updatedAt) return false;
        return true;
      });
      await backend.writeText(
        PENDING_STATUS_PATCHES_PATH,
        JSON.stringify(nextAll)
      );
      return nextAll.filter((p) => p.userId === userId);
    });

    return {
      flushedCount: succeededUpdatedAtByKey.size,
      remainingCount: remainingUser.length,
      failedIds,
      quarantinedIds: quarantinedPatches.map((p) => p.id),
      remainingPatches: remainingUser,
      updatedFlags: Array.from(updatedFlagsById.values()),
    };
  });
}

export async function flushOutbox(
  sender: FlushOutboxSender,
  userId = USER_ID,
  backend = getMagazineBackend()
): Promise<FlushOutboxResult> {
  const outboxResult = await withOutboxFlushLock(backend, async () => {
    const events = await withOutboxLock(backend, () => listOutboxEvents(backend));
    if (events.length === 0) {
      return {
        flushedCount: 0,
        remainingCount: 0,
        failedIds: [],
        quarantinedIds: [],
        remainingEvents: [],
        createdFlags: [],
      };
    }

    // Chronological order by createdAt
    const sorted = [...events].sort((a, b) => {
      const ta = parseTimestampMs(a.createdAt) ?? 0;
      const tb = parseTimestampMs(b.createdAt) ?? 0;
      return ta - tb;
    });

    const fsrsEvents = sorted.filter(
      (e): e is Extract<OutboxEvent, { type: "fsrs_event" }> =>
        e.type === "fsrs_event"
    );
    const flagEvents = sorted.filter(
      (e): e is Extract<OutboxEvent, { type: "commute_flag" }> =>
        e.type === "commute_flag"
    );

    const succeededKeys = new Set<string>();
    const quarantinedKeys = new Set<string>();
    const quarantinedEvents: OutboxEvent[] = [];
    const failedIds: string[] = [];
    const createdFlags: CommuteFlagRow[] = [];

    if (fsrsEvents.length > 0) {
      try {
        await sender.postFsrsEvents(
          fsrsEvents.map((e) => e.payload),
          userId
        );
        for (const e of fsrsEvents) {
          succeededKeys.add(getOutboxEventId(e));
        }
      } catch (batchErr) {
        if (fsrsEvents.length > 1) {
          for (const e of fsrsEvents) {
            const key = getOutboxEventId(e);
            try {
              await sender.postFsrsEvents([e.payload], userId);
              succeededKeys.add(key);
            } catch (singleErr) {
              failedIds.push(key);
              if (isPermanentClientError(singleErr)) {
                quarantinedKeys.add(key);
                quarantinedEvents.push(e);
              }
            }
          }
        } else {
          const onlyEvt = fsrsEvents[0];
          const key = getOutboxEventId(onlyEvt);
          failedIds.push(key);
          if (isPermanentClientError(batchErr)) {
            quarantinedKeys.add(key);
            quarantinedEvents.push(onlyEvt);
          }
        }
      }
    }

    for (const flagEvt of flagEvents) {
      const key = getOutboxEventId(flagEvt);
      try {
        const res = await sender.createCommuteFlag({
          ...flagEvt.payload,
          user_id: userId,
        });
        if (res?.flag) {
          createdFlags.push(res.flag);
        }
        succeededKeys.add(key);
      } catch (err) {
        failedIds.push(key);
        if (isPermanentClientError(err)) {
          quarantinedKeys.add(key);
          quarantinedEvents.push(flagEvt);
        }
      }
    }

    const remainingEvents = await withOutboxLock(backend, async () => {
      if (quarantinedEvents.length > 0) {
        let prevQuarantine: OutboxEvent[] = [];
        const rawQ = await backend.readText(OUTBOX_QUARANTINE_PATH);
        if (rawQ) {
          try {
            const parsed = JSON.parse(rawQ);
            if (Array.isArray(parsed)) {
              prevQuarantine = parsed.filter(isValidOutboxEvent);
            }
          } catch {
            prevQuarantine = [];
          }
        }
        await backend.writeText(
          OUTBOX_QUARANTINE_PATH,
          JSON.stringify([...prevQuarantine, ...quarantinedEvents])
        );
      }

      // Re-read latest outbox so events enqueued concurrently while network I/O was in flight are preserved
      const latestEvents = await listOutboxEvents(backend);
      const nextRemaining = latestEvents.filter((e) => {
        const key = getOutboxEventId(e);
        return !succeededKeys.has(key) && !quarantinedKeys.has(key);
      });
      await backend.writeText(OUTBOX_FILE_PATH, JSON.stringify(nextRemaining));
      return nextRemaining;
    });

    return {
      flushedCount: succeededKeys.size,
      remainingCount: remainingEvents.length,
      failedIds,
      quarantinedIds: Array.from(quarantinedKeys),
      remainingEvents,
      createdFlags,
    };
  });

  if (sender.updateArticleStatus || sender.updateCommuteFlagStatus) {
    const patchRes = await flushPendingStatusPatches(sender, userId, backend);
    const updatedFlags = patchRes.updatedFlags ?? [];
    const updatedById = new Map(updatedFlags.map((f) => [f.id, f]));
    const reconciledCreatedFlags = (outboxResult.createdFlags ?? []).map(
      (f) => updatedById.get(f.id) ?? f
    );
    return {
      ...outboxResult,
      createdFlags: reconciledCreatedFlags,
      updatedFlags,
      statusPatchesFlushed: patchRes.flushedCount,
      statusPatchesRemaining: patchRes.remainingCount,
      statusPatchFailedIds: patchRes.failedIds,
      statusPatchQuarantinedIds: patchRes.quarantinedIds,
    };
  }

  return outboxResult;
}
