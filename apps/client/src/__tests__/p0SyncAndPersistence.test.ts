import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_USER_ID,
  type LexicalLedgerRow,
  type OutboxEvent,
  type StudyArticleRow,
  type StudyBundle,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { resetAppSettings, saveAppSettings } from "@/lib/appSettings";
import {
  LOCAL_APP_STATE_PATH,
  VOICE_MEMOS_DIR,
  loadLocalVoiceMemo,
  loadPersistedLocalState,
  saveLocalVoiceMemo,
  savePersistedLocalState,
  type LocalVoiceMemoRecord,
} from "@/lib/localPersistence";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  IndexedDBMagazineBackend,
  createMemoryMagazineBackend,
  enqueueOutboxEvent,
  listCachedArticleAssets,
  listOutboxEvents,
  readLocalArticleMeta,
  readLocalBundle,
  resetMagazineBackend,
  setMagazineBackend,
  writeLocalArticleMeta,
  writeLocalBundle,
  type MemoryMagazineBackend,
} from "@/lib/offlineMagazine";
import { SEED_ARTICLES, SEED_BUNDLES_BY_ID } from "@/lib/seedData";
import * as supabaseLib from "@/lib/supabase";
import {
  applyReadingPrefs,
  loadReadingPrefs,
  normalizeTheme,
  saveReadingPrefs,
} from "@/lib/theme";
import {
  resolveSentenceAndParagraphAtSec,
  resolveWordContextLocal,
  useAppStore,
} from "@/store/useAppStore";

function makeArticle(
  id: string,
  overrides: Partial<StudyArticleRow> = {}
): StudyArticleRow {
  const base = SEED_ARTICLES[0];
  return {
    ...base,
    id,
    title: `Article ${id}`,
    is_pinned: false,
    read_status: "unread",
    funnel_stage: "L2_BUNDLE",
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${id}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${id}/narration.opus`,
    published_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeBundle(
  articleId: string,
  overrides: Partial<StudyBundle> = {}
): StudyBundle {
  const tpl = structuredClone(SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id]);
  tpl.articleId = articleId;
  tpl.audioTrack = {
    r2Key: `users/${DEFAULT_USER_ID}/bundles/${articleId}/narration.opus`,
    durationSec: 45,
  };
  return { ...tpl, ...overrides };
}

describe("P0 Storage Sharding, Mobile Sync, FSRS Integrity, Contextual Lookup, Capture Queue & Audio", () => {
  let backend: MemoryMagazineBackend;

  beforeEach(() => {
    window.localStorage.clear();
    resetAppSettings();
    resetMagazineBackend();
    backend = createMemoryMagazineBackend();
    setMagazineBackend(backend);
    useAppStore.getState().resetStoreForTesting();
  });

  afterEach(() => {
    supabaseLib.resetSupabaseClientForTesting();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
    resetAppSettings();
  });

  // -------------------------------------------------------------------------
  // 1. Sharded Client Persistence & Legacy Migration + IDB Connection Reuse
  // -------------------------------------------------------------------------

  it("shards bundles to magazine/{id}/bundle.v1.json and memos to voice_memos/{id}.json, keeping local_app_state.v1.json lean", async () => {
    const customId = "aaaaaaaa-1111-4111-8111-111111111111";
    const bundle = makeBundle(customId, { title: "Sharded Bundle Title" });
    const memo: LocalVoiceMemoRecord = {
      flagId: "flag-shard-1",
      articleId: customId,
      base64Data: "T2dnUwACAAAAAAAAAABPcHVzSGVhZDEyMzQ1Njc4OTA=",
      mimeType: "audio/ogg",
      durationSec: 3.5,
      createdAt: "2026-11-28T08:00:00Z",
    };

    await savePersistedLocalState(
      {
        articles: [makeArticle(customId)],
        bundlesById: { [customId]: bundle },
        localVoiceMemos: { [memo.flagId]: memo },
      },
      backend
    );

    const rawStateJson = await backend.readText(LOCAL_APP_STATE_PATH);
    expect(rawStateJson).not.toBeNull();
    const parsedRaw = JSON.parse(rawStateJson!) as Record<string, unknown>;
    expect(parsedRaw).not.toHaveProperty("bundlesById");
    expect(parsedRaw).not.toHaveProperty("localVoiceMemos");
    expect(rawStateJson).not.toContain(memo.base64Data);

    const shardedBundle = await readLocalBundle(customId, backend);
    expect(shardedBundle?.title).toBe("Sharded Bundle Title");

    const shardedMemoRaw = await backend.readText(
      `${VOICE_MEMOS_DIR}/${memo.flagId}.json`
    );
    expect(shardedMemoRaw).not.toBeNull();
    const loadedMemo = await loadLocalVoiceMemo(memo.flagId, backend);
    expect(loadedMemo?.base64Data).toBe(memo.base64Data);

    // Direct saveLocalVoiceMemo also writes under voice_memos/{id}.json
    const memo2: LocalVoiceMemoRecord = { ...memo, flagId: "flag-shard-2" };
    await saveLocalVoiceMemo(memo2, backend);
    expect(
      await backend.readText(`${VOICE_MEMOS_DIR}/${memo2.flagId}.json`)
    ).not.toBeNull();
  });

  it("auto-migrates legacy monolithic local_app_state.v1.json containing bundlesById and localVoiceMemos on first load", async () => {
    const legacyArticleId = "bbbbbbbb-2222-4222-8222-222222222222";
    const legacyBundle = makeBundle(legacyArticleId, {
      title: "Legacy Migrated Bundle",
    });
    const legacyMemo: LocalVoiceMemoRecord = {
      flagId: "legacy-memo-1",
      articleId: legacyArticleId,
      base64Data: "UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=",
      mimeType: "audio/ogg",
      durationSec: 4.2,
      createdAt: "2026-11-27T10:00:00Z",
    };

    await backend.writeText(
      LOCAL_APP_STATE_PATH,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: "2026-11-27T10:00:00Z",
        articles: [makeArticle(legacyArticleId)],
        bundlesById: { [legacyArticleId]: legacyBundle },
        lexicalLedger: [],
        dossiers: [],
        thesisCards: [],
        commuteFlags: [],
        unlockedKana: ["あ"],
        unlockedPhonemes: ["ch"],
        trackAResults: {},
        trackBThreads: {},
        localVoiceMemos: { [legacyMemo.flagId]: legacyMemo },
        dictCache: {},
      })
    );

    const loaded = await loadPersistedLocalState(backend);
    expect(loaded).not.toBeNull();
    expect(loaded?.unlockedKana).toEqual(["あ"]);

    // Shards were created automatically
    expect((await readLocalBundle(legacyArticleId, backend))?.title).toBe(
      "Legacy Migrated Bundle"
    );
    expect(
      (await loadLocalVoiceMemo(legacyMemo.flagId, backend))?.base64Data
    ).toBe(legacyMemo.base64Data);

    // Monolithic JSON was rewritten lean without inline bundles or memos
    const rewrittenRaw = await backend.readText(LOCAL_APP_STATE_PATH);
    const rewrittenObj = JSON.parse(rewrittenRaw!) as Record<string, unknown>;
    expect(rewrittenObj).not.toHaveProperty("bundlesById");
    expect(rewrittenObj).not.toHaveProperty("localVoiceMemos");

    // Cold initializeApp hydrates migrated sharded bundle + memo + real cachedBundleIds
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().initializeApp();
    expect(useAppStore.getState().bundlesById[legacyArticleId]?.title).toBe(
      "Legacy Migrated Bundle"
    );
    expect(
      useAppStore.getState().localVoiceMemos[legacyMemo.flagId]?.base64Data
    ).toBe(legacyMemo.base64Data);
    expect(useAppStore.getState().cachedBundleIds[legacyArticleId]).toBe(true);
    expect(useAppStore.getState().cachedAudioIds[legacyArticleId]).toBeUndefined();
  });

  it("reuses a single cached IDBDatabase connection in IndexedDBMagazineBackend instead of opening/closing per operation", async () => {
    const storeMap = new Map<string, unknown>();
    const closeSpy = vi.fn();

    const fakeDb = {
      objectStoreNames: { contains: () => true },
      createObjectStore: vi.fn(),
      close: closeSpy,
      onclose: null as (() => void) | null,
      onversionchange: null as (() => void) | null,
      transaction: () => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          error: null;
          objectStore: () => Record<string, unknown>;
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          error: null,
          objectStore: () => ({
            put: (val: unknown, key: string) => {
              storeMap.set(key, val);
              queueMicrotask(() => tx.oncomplete?.());
            },
            get: (key: string) => {
              const req: {
                result: unknown;
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
              } = {
                result: storeMap.get(key),
                onsuccess: null,
                onerror: null,
              };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
            delete: (key: string) => {
              storeMap.delete(key);
              queueMicrotask(() => tx.oncomplete?.());
            },
            getAllKeys: () => {
              const req: {
                result: string[];
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
              } = {
                result: Array.from(storeMap.keys()),
                onsuccess: null,
                onerror: null,
              };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
          }),
        };
        return tx;
      },
    };

    const openSpy = vi.fn(() => {
      const req: {
        result: typeof fakeDb;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
        onblocked: (() => void) | null;
      } = {
        result: fakeDb,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    });

    const origIdb = globalThis.indexedDB;
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: { open: openSpy },
    });

    try {
      const idbBackend = new IndexedDBMagazineBackend();
      await idbBackend.writeText("magazine/a/bundle.v1.json", '{"ok":true}');
      const text = await idbBackend.readText("magazine/a/bundle.v1.json");
      const files = await idbBackend.listFiles("magazine/");
      await idbBackend.deleteFile("magazine/a/bundle.v1.json");

      expect(text).toBe('{"ok":true}');
      expect(files).toEqual(["magazine/a/bundle.v1.json"]);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy).not.toHaveBeenCalled();

      idbBackend.close();
      expect(closeSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        writable: true,
        value: origIdb,
      });
    }
  });

  it("reports honest local cachedBundleIds and cachedAudioIds via listCachedArticleAssets", async () => {
    const idWithBoth = "cccccccc-3333-4333-8333-333333333333";
    const idBundleOnly = "cccccccc-4444-4444-8444-444444444444";
    await writeLocalBundle(idWithBoth, makeBundle(idWithBoth), backend);
    await backend.writeBytes(
      `magazine/${idWithBoth}/narration.opus`,
      new Uint8Array(128).fill(1)
    );
    await writeLocalBundle(idBundleOnly, makeBundle(idBundleOnly), backend);

    const assets = await listCachedArticleAssets(backend);
    expect(assets.cachedBundleIds).toEqual({
      [idWithBoth]: true,
      [idBundleOnly]: true,
    });
    expect(assets.cachedAudioIds).toEqual({
      [idWithBoth]: true,
    });
  });

  // -------------------------------------------------------------------------
  // 2. Fix ALL 5 Fatal Mobile Sync Breaks
  // -------------------------------------------------------------------------

  it("selectArticle falls back disk -> Worker API -> Supabase polyglot-sync and hot-updates stale bundles via bundle_updated_at", async () => {
    const artDiskId = "dddddddd-1111-4111-8111-111111111111";
    const artSupabaseId = "dddddddd-2222-4222-8222-222222222222";
    const artStaleId = "dddddddd-3333-4333-8333-333333333333";

    const diskBundle = makeBundle(artDiskId, { title: "Disk Cached Bundle" });
    await writeLocalBundle(artDiskId, diskBundle, backend);
    await writeLocalArticleMeta(
      artDiskId,
      {
        ...makeArticle(artDiskId, {
          bundle_updated_at: "2026-11-28T08:00:00Z",
        }),
        synced_at: "2026-11-28T08:00:00Z",
      },
      backend
    );

    const staleOldBundle = makeBundle(artStaleId, {
      bundleVersion: "1.0",
      title: "Stale Draft Bundle",
    });
    const freshV11Bundle = makeBundle(artStaleId, {
      bundleVersion: "1.1",
      title: "Fresh PC v1.1 Bundle",
      titleZh: "电脑端精算标题",
    });
    await writeLocalBundle(artStaleId, staleOldBundle, backend);
    await writeLocalArticleMeta(
      artStaleId,
      {
        ...makeArticle(artStaleId, {
          bundle_updated_at: "2026-11-28T06:00:00Z",
        }),
        synced_at: "2026-11-28T06:00:00Z",
      },
      backend
    );

    const supabaseOnlyBundle = makeBundle(artSupabaseId, {
      bundleVersion: "1.1",
      title: "Downloaded From Supabase Sync",
    });

    useAppStore.setState({
      articles: [
        makeArticle(artDiskId, { bundle_updated_at: "2026-11-28T08:00:00Z" }),
        makeArticle(artSupabaseId, {
          bundle_updated_at: "2026-11-28T09:00:00Z",
        }),
        makeArticle(artStaleId, { bundle_updated_at: "2026-11-28T10:00:00Z" }),
      ],
      bundlesById: {
        [artStaleId]: staleOldBundle,
      },
    });

    const workerFetchSpy = vi
      .spyOn(api, "fetchArticleBundle")
      .mockImplementation(async (id) => {
        if (id === artStaleId) return freshV11Bundle;
        throw new api.ApiError("Worker sleeping", 503, true);
      });
    vi.spyOn(supabaseLib, "isSupabaseConfigured").mockReturnValue(true);
    const sbDownloadSpy = vi
      .spyOn(supabaseLib, "downloadActiveBundleFromSupabaseSync")
      .mockImplementation(async (id) => {
        if (id === artSupabaseId) return supabaseOnlyBundle;
        return null;
      });

    // 1. Fresh disk bundle loads with ZERO network calls
    await useAppStore.getState().selectArticle(artDiskId);
    expect(useAppStore.getState().activeBundle?.title).toBe(
      "Disk Cached Bundle"
    );
    expect(workerFetchSpy).not.toHaveBeenCalled();
    expect(sbDownloadSpy).not.toHaveBeenCalled();
    expect(useAppStore.getState().cachedBundleIds[artDiskId]).toBe(true);

    // 2. Missing bundle falls through Worker failure -> Supabase polyglot-sync & persists shard
    await useAppStore.getState().selectArticle(artSupabaseId);
    expect(sbDownloadSpy).toHaveBeenCalledWith(artSupabaseId, DEFAULT_USER_ID);
    expect(useAppStore.getState().activeBundle?.title).toBe(
      "Downloaded From Supabase Sync"
    );
    expect(useAppStore.getState().cachedBundleIds[artSupabaseId]).toBe(true);
    expect((await readLocalBundle(artSupabaseId, backend))?.title).toBe(
      "Downloaded From Supabase Sync"
    );

    // 3. Stale in-memory & disk bundle hot-updates when article.bundle_updated_at is newer
    await useAppStore.getState().selectArticle(artStaleId);
    expect(workerFetchSpy).toHaveBeenCalledWith(artStaleId, DEFAULT_USER_ID);
    expect(useAppStore.getState().activeBundle?.bundleVersion).toBe("1.1");
    expect(useAppStore.getState().activeBundle?.title).toBe(
      "Fresh PC v1.1 Bundle"
    );
    expect((await readLocalBundle(artStaleId, backend))?.bundleVersion).toBe(
      "1.1"
    );
    expect(
      (await readLocalArticleMeta(artStaleId, backend))?.bundle_updated_at
    ).toBe("2026-11-28T10:00:00Z");
  });

  it("syncOfflineMagazine hot-updates bundlesById on newer bundle_updated_at and matches /{articleId}/assets/ .webp files in Supabase mode", async () => {
    const artId = "eeeeeeee-1111-4111-8111-111111111111";
    const oldBundle = makeBundle(artId, {
      bundleVersion: "1.0",
      title: "Old Mobile Draft",
    });
    const newBundle = makeBundle(artId, {
      bundleVersion: "1.1",
      title: "PC Recomputed v1.1",
    });
    newBundle.paragraphs[0].inlineAssets = [
      {
        assetId: "chart_01",
        kind: "figure",
        label: "Chart 1",
        r2ImageKey: `users/${DEFAULT_USER_ID}/articles/${artId}/assets/chart_01.webp`,
        svgFormula: null,
        audioIntuitionZh: "图表解说",
      },
    ];

    // Pre-seed older local disk bundle + meta
    await writeLocalBundle(artId, oldBundle, backend);
    await writeLocalArticleMeta(
      artId,
      {
        ...makeArticle(artId, { bundle_updated_at: "2026-11-28T05:00:00Z" }),
        synced_at: "2026-11-28T05:00:00Z",
      },
      backend
    );

    // Simulate mobile Supabase-only mode (worker fetch throws -> falls back to Supabase polyglot-sync)
    vi.spyOn(api, "fetchArticleBundle").mockRejectedValue(
      new api.ApiError("No worker", 503, true)
    );
    vi.spyOn(api, "fetchMediaBytes").mockRejectedValue(
      new api.ApiError("No worker media", 503, true)
    );
    vi.spyOn(supabaseLib, "isSupabaseConfigured").mockReturnValue(true);
    vi.spyOn(
      supabaseLib,
      "downloadActiveBundleFromSupabaseSync"
    ).mockResolvedValue(newBundle);

    const mediaDownloads: Array<{ aid: string; file: string }> = [];
    vi.spyOn(
      supabaseLib,
      "downloadActiveMediaFromSupabaseSync"
    ).mockImplementation(async (aid, file) => {
      mediaDownloads.push({ aid, file });
      return new Uint8Array(96).fill(4);
    });

    useAppStore.setState({
      articles: [
        makeArticle(artId, {
          bundle_updated_at: "2026-11-28T11:00:00Z",
        }),
      ],
      bundlesById: { [artId]: oldBundle },
      activeArticleId: artId,
      activeBundle: oldBundle,
    });

    await useAppStore.getState().syncOfflineMagazine();

    // Hot-updated Zustand bundlesById + activeBundle + cachedBundleIds + cachedAudioIds
    expect(useAppStore.getState().bundlesById[artId]?.bundleVersion).toBe(
      "1.1"
    );
    expect(useAppStore.getState().activeBundle?.title).toBe(
      "PC Recomputed v1.1"
    );
    expect(useAppStore.getState().cachedBundleIds[artId]).toBe(true);
    expect(useAppStore.getState().cachedAudioIds[artId]).toBe(true);

    // Matched both narration.opus AND /{articleId}/assets/chart_01.webp via Supabase Sync!
    expect(mediaDownloads).toContainEqual({
      aid: artId,
      file: "narration.opus",
    });
    expect(mediaDownloads).toContainEqual({
      aid: artId,
      file: "assets/chart_01.webp",
    });
    expect(
      await backend.getFileSize(`magazine/${artId}/figures/chart_01.webp`)
    ).toBe(96);
  });

  it("auto-syncs and auto-flushes Outbox on initializeApp startup and when window 'online' event fires", async () => {
    vi.useFakeTimers();

    const evt: OutboxEvent = {
      id: "startup-fsrs-1",
      type: "fsrs_event",
      createdAt: "2026-11-28T08:00:00Z",
      payload: {
        event_id: "startup-fsrs-1",
        kind: "lookup",
        lang: "en",
        lemma: "liquidity",
        rating: 1,
      },
    };
    await enqueueOutboxEvent(evt, backend);

    const postFsrsSpy = vi.spyOn(api, "postFsrsEvents").mockResolvedValue({
      applied: 1,
      skipped_duplicates: 0,
      updated_items: [],
    });
    const fetchArticlesSpy = vi
      .spyOn(api, "fetchArticles")
      .mockResolvedValue({ articles: [...SEED_ARTICLES] });

    await useAppStore.getState().initializeApp();
    // Advance past startup background debounce (50ms)
    await vi.advanceTimersByTimeAsync(80);

    expect(postFsrsSpy).toHaveBeenCalledTimes(1);
    expect(await listOutboxEvents(backend)).toHaveLength(0);

    // Queue another event and fire window "online" event
    await enqueueOutboxEvent(
      {
        ...evt,
        id: "online-restore-fsrs-2",
        payload: { ...evt.payload, event_id: "online-restore-fsrs-2" },
      },
      backend
    );
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(20);

    expect(postFsrsSpy).toHaveBeenCalledTimes(2);
    expect(fetchArticlesSpy).toHaveBeenCalled();
    expect(await listOutboxEvents(backend)).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // 3. Eliminate Silent FSRS Data Loss + Contextual Word Capture & Lookup
  // -------------------------------------------------------------------------

  it("upsertLexicalRowToSupabase performs a real REST insert/update with all 9 contextual fields and returns false on error (never fake true)", async () => {
    const sampleRow: LexicalLedgerRow = {
      id: "lex-ctx-1",
      user_id: DEFAULT_USER_ID,
      lang: "en",
      lemma: "tail",
      surface_forms: ["tail", "tailed"],
      pos_or_kind: "vocab",
      zh_core_gloss: "尾部利差",
      spoken_counterpart: "/teɪl/",
      false_friend_note: null,
      scaffold_tier: 0,
      fsrs_state: 1,
      fsrs_stability: 1.0,
      fsrs_difficulty: 5.0,
      reps: 1,
      lapses: 0,
      last_review_at: "2026-11-28T08:00:00Z",
      next_review_at: "2026-11-29T08:00:00Z",
      fsrs_card_raw: {},
      context_sentence: "The 10-year auction posted a 3.2bp tail.",
      context_translation_zh: "十年期国债拍卖出现 3.2 个基点的尾部利差。",
      context_meaning_zh: "（国债招标中标利率高于预期的）尾部利差",
      base_meaning_zh: "尾巴；末端",
      nuance_bridge_zh: "从字面“尾部”引申为拍卖收益率分布的右尾偏离",
      source_article_id: SEED_ARTICLES[0].id,
      audio_r2_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLES[0].id}/narration.opus`,
      audio_clip_start_sec: 1.5,
      audio_clip_end_sec: 7.2,
    };

    // Unconfigured Supabase must return false (NEVER fake true!)
    expect(
      await supabaseLib.upsertLexicalRowToSupabase(sampleRow, DEFAULT_USER_ID)
    ).toBe(false);

    // Mock live Supabase client: 1st call insert succeeds, 2nd call 23505 triggers contextual update, 3rd call 500 returns false
    const insertedPayloads: Record<string, unknown>[] = [];
    const updatedPayloads: Record<string, unknown>[] = [];
    let callIdx = 0;

    const fakeClient = {
      from: (table: string) => {
        if (table === "user_profiles") {
          return { upsert: async () => ({ error: null }) };
        }
        return {
          insert: async (payload: Record<string, unknown>) => {
            callIdx += 1;
            insertedPayloads.push(payload);
            if (callIdx === 1) return { error: null };
            if (callIdx === 2) return { error: { code: "23505" } };
            return { error: { code: "500", message: "DB error" } };
          },
          update: (patch: Record<string, unknown>) => {
            updatedPayloads.push(patch);
            return {
              eq: () => ({
                eq: () => ({
                  eq: async () => ({ error: null }),
                }),
              }),
            };
          },
        };
      },
    };

    supabaseLib.setSupabaseClientForTesting(
      fakeClient as unknown as ReturnType<typeof supabaseLib.getSupabaseClient>
    );

    expect(
      await supabaseLib.upsertLexicalRowToSupabase(sampleRow, DEFAULT_USER_ID)
    ).toBe(true);
    expect(insertedPayloads[0]).toMatchObject({
      lemma: "tail",
      context_sentence: sampleRow.context_sentence,
      context_translation_zh: sampleRow.context_translation_zh,
      context_meaning_zh: sampleRow.context_meaning_zh,
      base_meaning_zh: sampleRow.base_meaning_zh,
      nuance_bridge_zh: sampleRow.nuance_bridge_zh,
      source_article_id: sampleRow.source_article_id,
      audio_r2_key: sampleRow.audio_r2_key,
      audio_clip_start_sec: 1.5,
      audio_clip_end_sec: 7.2,
    });

    // Duplicate key (23505) updates only descriptive/contextual columns (never FSRS scheduling cols)
    expect(
      await supabaseLib.upsertLexicalRowToSupabase(sampleRow, DEFAULT_USER_ID)
    ).toBe(true);
    expect(updatedPayloads[0]).toMatchObject({
      context_meaning_zh: sampleRow.context_meaning_zh,
      nuance_bridge_zh: sampleRow.nuance_bridge_zh,
      audio_clip_start_sec: 1.5,
      audio_clip_end_sec: 7.2,
    });
    expect(updatedPayloads[0]).not.toHaveProperty("fsrs_stability");
    expect(updatedPayloads[0]).not.toHaveProperty("scaffold_tier");

    // Non-23505 server error MUST return false
    expect(
      await supabaseLib.upsertLexicalRowToSupabase(sampleRow, DEFAULT_USER_ID)
    ).toBe(false);
  });

  it("buildSupabaseOutboxSender retains FSRS Outbox events when fsrs_event_inbox fails instead of silently dropping them", async () => {
    // Force Supabase-only mode (no worker URL reachable)
    const isWorkerSpy = vi.spyOn(
      await import("@/lib/appSettings"),
      "isWorkerReachableConfigured"
    );
    isWorkerSpy.mockReturnValue(false);
    vi.spyOn(supabaseLib, "isSupabaseConfigured").mockReturnValue(true);
    vi.spyOn(
      supabaseLib,
      "enqueueFsrsEventsToSupabaseInbox"
    ).mockResolvedValue(false);

    await enqueueOutboxEvent(
      {
        id: "fsrs-must-not-drop",
        type: "fsrs_event",
        createdAt: "2026-11-28T09:00:00Z",
        payload: {
          event_id: "fsrs-must-not-drop",
          kind: "card_review",
          lang: "en",
          lemma: "tail",
          rating: 3,
        },
      },
      backend
    );

    const res = await useAppStore.getState().flushOutbox();
    expect(res.flushedCount).toBe(0);
    expect(res.remainingCount).toBe(1);
    expect(res.failedIds).toEqual(["fsrs-must-not-drop"]);
    expect(await listOutboxEvents(backend)).toHaveLength(1);
  });

  it("flushOutbox does not block concurrent enqueueOutboxEvent during network I/O and preserves newly enqueued events", async () => {
    const evt1: OutboxEvent = {
      id: "inflight-1",
      type: "fsrs_event",
      createdAt: "2026-11-28T09:00:00Z",
      payload: {
        event_id: "inflight-1",
        kind: "lookup",
        lang: "en",
        lemma: "yield",
        rating: 1,
      },
    };
    const evt2: OutboxEvent = {
      id: "inflight-2",
      type: "fsrs_event",
      createdAt: "2026-11-28T09:00:05Z",
      payload: {
        event_id: "inflight-2",
        kind: "card_review",
        lang: "en",
        lemma: "spread",
        rating: 3,
      },
    };
    await enqueueOutboxEvent(evt1, backend);

    let resolveNetwork!: () => void;
    const networkStarted = new Promise<void>((resolve) => {
      vi.spyOn(api, "postFsrsEvents").mockImplementation(async () => {
        resolve();
        await new Promise<void>((r) => {
          resolveNetwork = r;
        });
        return { applied: 1, skipped_duplicates: 0, updated_items: [] };
      });
    });

    const flushPromise = useAppStore.getState().flushOutbox();
    await networkStarted;

    // Must complete immediately even while flushOutbox network call is still in-flight!
    const enqRes = await enqueueOutboxEvent(evt2, backend);
    expect(enqRes.added).toBe(true);

    resolveNetwork();
    const flushRes = await flushPromise;
    expect(flushRes.flushedCount).toBe(1);
    expect(flushRes.remainingCount).toBe(1);
    const remaining = await listOutboxEvents(backend);
    expect(remaining.map((e) => e.payload.event_id)).toEqual(["inflight-2"]);
  });

  it("addWordToLexicalLedger persists contextual metadata, enqueues Outbox event, and triggers background flush (alongside reviewLexicalCard & recordPreTeachSeen)", async () => {
    vi.useFakeTimers();
    const postFsrsSpy = vi.spyOn(api, "postFsrsEvents").mockResolvedValue({
      applied: 1,
      skipped_duplicates: 0,
      updated_items: [],
    });

    await useAppStore.getState().addWordToLexicalLedger({
      lang: "en",
      lemma: "bail out",
      surfaceForm: "bailed out",
      contextSentence: "Regulators bailed out the regional lender over the weekend.",
      contextTranslationZh: "监管机构在周末救助了这家区域性银行。",
      contextMeaningZh: "（政府/央行）紧急纾困、注资救助",
      baseMeaningZh: "舀水；保释",
      nuanceBridgeZh: "从船舱舀水救船引申为金融危机中的紧急注资纾困",
      sourceArticleId: SEED_ARTICLES[0].id,
      audioR2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLES[0].id}/narration.opus`,
      audioClipStartSec: 12.0,
      audioClipEndSec: 16.5,
    });

    const row = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lemma === "bail out");
    expect(row).toBeDefined();
    expect(row?.context_meaning_zh).toBe("（政府/央行）紧急纾困、注资救助");
    expect(row?.base_meaning_zh).toBe("舀水；保释");
    expect(row?.nuance_bridge_zh).toContain("紧急注资纾困");
    expect(row?.audio_clip_start_sec).toBe(12.0);
    expect(row?.audio_clip_end_sec).toBe(16.5);

    // Outbox event carries contextual metadata before flush runs
    const queued = await listOutboxEvents(backend);
    expect(queued).toHaveLength(1);
    expect(queued[0].type).toBe("fsrs_event");
    if (queued[0].type === "fsrs_event") {
      expect(queued[0].payload.context_meaning_zh).toBe(
        "（政府/央行）紧急纾困、注资救助"
      );
      expect(queued[0].payload.audio_clip_start_sec).toBe(12.0);
    }

    // Background flush fires automatically after debounce
    await vi.advanceTimersByTimeAsync(80);
    expect(postFsrsSpy).toHaveBeenCalledTimes(1);
    expect(await listOutboxEvents(backend)).toHaveLength(0);

    // reviewLexicalCard & recordPreTeachSeen also trigger background Outbox flush
    await useAppStore.getState().reviewLexicalCard("en", "bail out", 3);
    await vi.advanceTimersByTimeAsync(80);
    expect(postFsrsSpy).toHaveBeenCalledTimes(2);

    await useAppStore.getState().recordPreTeachSeen("en", "tail");
    await vi.advanceTimersByTimeAsync(80);
    expect(postFsrsSpy).toHaveBeenCalledTimes(3);
  });

  it("resolveWordContextLocal resolves contextualNotes (incl. phrases), targets, articleLexicon, occurrencePids at 0ms; lookupWordInContext caches remote LLM enrichment to disk", async () => {
    const artId = "ffffffff-1111-4111-8111-111111111111";
    const bundle: StudyBundle = {
      ...makeBundle(artId),
      bundleVersion: "1.1",
      articleLexicon: {
        bail: {
          lemma: "bail",
          pos: "v./n.",
          ipaOrReading: "/beɪl/",
          baseMeanings: ["保释", "舀水"],
        },
        resilient: {
          lemma: "resilient",
          pos: "adj.",
          ipaOrReading: "/rɪˈzɪliənt/",
          genderOrPlural: null,
          baseMeanings: ["有弹性的", "能迅速恢复的"],
        },
      },
      paragraphs: [
        {
          pid: "p1",
          isFoldedL1Concept: false,
          foldedSummaryZh: null,
          audioStartSec: 0,
          audioEndSec: 12,
          inlineAssets: [],
          sentences: [
            {
              sid: "s1",
              audioStartSec: 0,
              audioEndSec: 12,
              rawText:
                "Authorities had to bail out the resilient lender during the funding squeeze.",
              zhTranslation: "当局不得不在融资吃紧期间救助这家颇具韧性的银行。",
              xray: {
                subjectRanges: [],
                verbRanges: [],
                objectRanges: [],
                dimClauseRanges: [],
                syntaxArcs: [],
              },
              targets: [
                {
                  lemma: "squeeze",
                  charRange: [65, 72],
                  scaffoldTier: 1,
                  inlineGloss: "流动性挤压",
                  mcqChoices: [],
                  etymologyOrTransfer: null,
                  falseFriendNote: null,
                  contextMeaningZh: "短期资金面紧缩",
                  baseMeaningZh: "挤压",
                },
              ],
              contextualNotes: [
                {
                  id: "note-bail-out",
                  surface: "bail out",
                  lemma: "bail out",
                  isPhrase: true,
                  spanStart: 19,
                  spanEnd: 27,
                  pos: "phr. v.",
                  contextMeaningZh: "紧急注资纾困",
                  baseMeaningContrastZh: "日常含义为“舀水/保释”，此处指金融救助",
                  nuanceBridgeZh: "危机中兜底止血",
                  collocation: "bail out a bank",
                },
              ],
              jaDeMorphology: null,
            },
          ],
        },
        {
          pid: "p2",
          isFoldedL1Concept: false,
          foldedSummaryZh: null,
          audioStartSec: 12,
          audioEndSec: 20,
          inlineAssets: [],
          sentences: [
            {
              sid: "s2",
              audioStartSec: 12,
              audioEndSec: 20,
              rawText:
                "Investors debated whether the resilient balance sheet would require another bail out.",
              zhTranslation: "投资者争论这份韧性资产负债表是否需要再次纾困。",
              xray: {
                subjectRanges: [],
                verbRanges: [],
                objectRanges: [],
                dimClauseRanges: [],
                syntaxArcs: [],
              },
              targets: [],
              contextualNotes: [],
              jaDeMorphology: null,
            },
          ],
        },
      ],
    };

    // 1. Phrase note match when tapping single word "bail" inside "bail out"
    const phraseCtx = resolveWordContextLocal(bundle, "s1", "bail");
    expect(phraseCtx.isPhrase).toBe(true);
    expect(phraseCtx.lemma).toBe("bail out");
    expect(phraseCtx.contextMeaningZh).toBe("紧急注资纾困");
    expect(phraseCtx.source).toBe("bundle");
    expect(phraseCtx.occurrencePids).toEqual(["p1", "p2"]);

    // 2. Target match for "squeeze"
    const targetCtx = resolveWordContextLocal(bundle, "s1", "squeeze");
    expect(targetCtx.contextMeaningZh).toBe("短期资金面紧缩");
    expect(targetCtx.source).toBe("bundle");
    expect(targetCtx.occurrencePids).toEqual(["p1"]);

    // 3. Dictionary-only match in articleLexicon for "resilient" (no contextual meaning yet)
    const dictCtx = resolveWordContextLocal(bundle, "s1", "resilient");
    expect(dictCtx.source).toBe("dict");
    expect(dictCtx.baseMeanings).toEqual(["有弹性的", "能迅速恢复的"]);
    expect(dictCtx.contextMeaningZh).toBeUndefined();
    expect(dictCtx.occurrencePids).toEqual(["p1", "p2"]);

    // 4. lookupWordInContext: 0ms local hit makes ZERO API calls for "bail"
    useAppStore.setState({
      articles: [makeArticle(artId)],
      bundlesById: { [artId]: bundle },
      activeArticleId: artId,
      activeBundle: bundle,
    });
    const lookupApiSpy = vi
      .spyOn(api, "lookupWordInContext")
      .mockResolvedValue({
        surface: "resilient",
        lemma: "resilient",
        pos: "adj.",
        ipaOrReading: "/rɪˈzɪliənt/",
        contextMeaningZh: "（资产负债表）抗冲击能力强的",
        baseMeanings: ["有弹性的", "能迅速恢复的"],
        baseMeaningContrastZh: "本义指物理弹性，金融语境指抗风险韧性",
        nuanceBridgeZh: "面对利率冲击仍能稳健运转",
        grammarRoleZh: "前置定语修饰 lender",
        collocation: "resilient lender",
        source: "llm",
      });

    const instantHit = await useAppStore
      .getState()
      .lookupWordInContext(artId, "s1", "bail");
    expect(instantHit.contextMeaningZh).toBe("紧急注资纾困");
    expect(lookupApiSpy).not.toHaveBeenCalled();

    // 5. Missing contextMeaningZh calls Worker API, merges note into store + sharded disk!
    const enriched = await useAppStore
      .getState()
      .lookupWordInContext(artId, "s1", "resilient");
    expect(lookupApiSpy).toHaveBeenCalledTimes(1);
    expect(enriched.source).toBe("llm");
    expect(enriched.contextMeaningZh).toBe("（资产负债表）抗冲击能力强的");
    expect(enriched.occurrencePids).toEqual(["p1", "p2"]);

    // Persisted into both Zustand bundle and sharded disk bundle
    const diskAfter = await readLocalBundle(artId, backend);
    const savedNotes = diskAfter?.paragraphs[0].sentences[0].contextualNotes;
    expect(savedNotes?.some((n) => n.lemma === "resilient")).toBe(true);

    // Subsequent tap resolves 0ms locally without calling API again
    const cachedHit = await useAppStore
      .getState()
      .lookupWordInContext(artId, "s1", "resilient");
    expect(cachedHit.source).toBe("bundle");
    expect(lookupApiSpy).toHaveBeenCalledTimes(1);
  });

  it("api.ingestPdf includes lang in FormData when provided", async () => {
    const sampleBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id];
    let capturedBody: FormData | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedBody = init?.body as FormData;
      return new Response(
        JSON.stringify({ article: SEED_ARTICLES[0], bundle: sampleBundle }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const pdfBlob = new Blob(["%PDF-1.4\n"], { type: "application/pdf" });
    await api.ingestPdf(pdfBlob, {
      domain: "finance",
      title: "Bundesbank Report",
      lang: "de",
    });

    expect(capturedBody).toBeInstanceOf(FormData);
    expect(capturedBody!.get("lang")).toBe("de");
    expect(capturedBody!.get("domain")).toBe("finance");
    expect(capturedBody!.get("title")).toBe("Bundesbank Report");
  });

  // -------------------------------------------------------------------------
  // 4. Mobile Lightweight Capture Queue
  // -------------------------------------------------------------------------

  it("queueArticleForPc queues cleanly in Supabase-only mode (no MyMemory, no fake MCQs) and uploads via uploadMobileBundleToSupabaseSync", async () => {
    const appSettingsMod = await import("@/lib/appSettings");
    vi.spyOn(appSettingsMod, "isWorkerReachableConfigured").mockReturnValue(
      false
    );
    vi.spyOn(supabaseLib, "isSupabaseConfigured").mockReturnValue(true);
    const uploadSpy = vi
      .spyOn(supabaseLib, "uploadMobileBundleToSupabaseSync")
      .mockResolvedValue(true);
    const upsertArtSpy = vi
      .spyOn(supabaseLib, "upsertArticleToSupabase")
      .mockResolvedValue(true);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await useAppStore.getState().queueArticleForPc({
      url: "https://example.com/macro-note",
      title: "ECB Liquidity Outlook",
      text: "The European Central Bank signaled cautious balance-sheet normalization. Markets priced slower cuts.",
      lang: "en",
    });

    expect(res.queuedForPc).toBe(true);
    expect(res.uploadedToSync).toBe(true);
    expect(res.article.deep_analysis_status).toBe("queued");
    expect(res.article.bundle_updated_at).toBeNull();

    // ZERO fake translations, ZERO fake MCQ distractors, ZERO MyMemory HTTP calls!
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const para of res.bundle.paragraphs) {
      for (const sent of para.sentences) {
        expect(sent.zhTranslation).toBe("");
        expect(sent.translationStatus).toBe("pending");
        expect(sent.targets).toEqual([]);
      }
    }

    expect(uploadSpy).toHaveBeenCalledWith(
      res.article.id,
      res.bundle,
      DEFAULT_USER_ID
    );
    expect(upsertArtSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: res.article.id,
        deep_analysis_status: "queued",
      }),
      DEFAULT_USER_ID
    );
    expect(useAppStore.getState().cachedBundleIds[res.article.id]).toBe(true);
    expect((await readLocalBundle(res.article.id, backend))?.articleId).toBe(
      res.article.id
    );
  });

  it("queueArticleForPc calls Worker api.ingestUrl / api.ingestText directly when Worker is reachable", async () => {
    saveAppSettings({ workerUrl: "https://worker.example.com" });
    const sampleArt = makeArticle("99999999-1111-4111-8111-111111111111", {
      deep_analysis_status: "ready",
      bundle_updated_at: "2026-11-28T12:00:00Z",
    });
    const sampleBundle = makeBundle(sampleArt.id, { bundleVersion: "1.1" });
    const ingestTextSpy = vi
      .spyOn(api, "ingestText")
      .mockResolvedValue({ article: sampleArt, bundle: sampleBundle });
    const ingestUrlSpy = vi
      .spyOn(api, "ingestUrl")
      .mockResolvedValue({ article: sampleArt, bundle: sampleBundle });

    const r1 = await useAppStore.getState().queueArticleForPc({
      text: "Direct text ingest body.",
      title: "Direct Note",
      lang: "en",
    });
    expect(r1.queuedForPc).toBe(false);
    expect(ingestTextSpy).toHaveBeenCalledTimes(1);

    const r2 = await useAppStore.getState().queueArticleForPc({
      url: "https://example.com/direct-url",
      lang: "de",
    });
    expect(r2.queuedForPc).toBe(false);
    expect(ingestUrlSpy).toHaveBeenCalledTimes(1);
  });

  // -------------------------------------------------------------------------
  // 5. Audio Store Sentence-Level Tracking & A-B Loop
  // -------------------------------------------------------------------------

  it("passes sentenceCues into nativeAudioBridge.loadAndPlay, tracks currentSentenceId on progress/seek, and toggles A-B loop cleanly", async () => {
    const seedId = SEED_ARTICLES[0].id;
    const seedBundle = SEED_BUNDLES_BY_ID[seedId];
    const firstSent = seedBundle.paragraphs[0].sentences[0];
    const secondSent = seedBundle.paragraphs[0].sentences[1];

    const loadSpy = vi.spyOn(nativeAudioBridge, "loadAndPlay");
    const setLoopSpy = vi.spyOn(nativeAudioBridge, "setAbLoop");
    const clearLoopSpy = vi.spyOn(nativeAudioBridge, "clearAbLoop");

    await useAppStore.getState().playArticleParagraph(seedId, "p1", 0);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    const loadArg = loadSpy.mock.calls[0][0];
    expect(Array.isArray(loadArg.sentenceCues)).toBe(true);
    expect(loadArg.sentenceCues!.length).toBeGreaterThanOrEqual(2);
    expect(loadArg.sentenceCues![0]).toMatchObject({
      sid: firstSent.sid,
      pid: "p1",
    });

    // Seek into second sentence updates BOTH paragraphId and currentSentenceId
    const midSecond =
      (secondSent.audioStartSec + secondSent.audioEndSec) / 2;
    await useAppStore.getState().seekAudio(midSecond);
    expect(useAppStore.getState().audioState.currentSentenceId).toBe(
      secondSent.sid
    );
    expect(
      resolveSentenceAndParagraphAtSec(seedBundle, midSecond)
    ).toEqual({ paragraphId: "p1", sentenceId: secondSent.sid });

    // Enable sentence A-B loop
    await useAppStore.getState().toggleSentenceAbLoop(secondSent.sid);
    expect(setLoopSpy).toHaveBeenCalledWith({
      startSec: secondSent.audioStartSec,
      endSec: secondSent.audioEndSec,
    });
    expect(useAppStore.getState().audioState.abLoopActive).toBe(true);
    expect(useAppStore.getState().audioState.abLoopSentenceId).toBe(
      secondSent.sid
    );
    expect(useAppStore.getState().audioState.abLoopStartSec).toBe(
      secondSent.audioStartSec
    );
    expect(useAppStore.getState().audioState.abLoopEndSec).toBe(
      secondSent.audioEndSec
    );

    // Toggling the same sentence clears A-B loop
    await useAppStore.getState().toggleSentenceAbLoop(secondSent.sid);
    expect(clearLoopSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().audioState.abLoopActive).toBe(false);
    expect(useAppStore.getState().audioState.abLoopSentenceId).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 6. Theme ("sepia" + readingLayer persistence)
  // -------------------------------------------------------------------------

  it("supports sepia ThemeId and persisted readingLayer without dead readingLens", () => {
    const sysBarSpy = vi
      .spyOn(nativeAudioBridge, "setSystemBarTheme")
      .mockResolvedValue(undefined);

    expect(normalizeTheme("sepia")).toBe("sepia");
    expect(normalizeTheme("light")).toBe("paper");
    expect(normalizeTheme("dark")).toBe("night");

    saveReadingPrefs({
      theme: "sepia",
      fontSize: "lg",
      fontFamily: "serif",
      measure: "standard",
      furiganaMode: "auto",
      readingLayer: "bilingual",
    });

    const loaded = loadReadingPrefs();
    expect(loaded.theme).toBe("sepia");
    expect(loaded.readingLayer).toBe("bilingual");
    expect(document.documentElement.dataset.theme).toBe("sepia");
    expect(document.documentElement.dataset.readingLayer).toBe("bilingual");
    // Sepia maps to light system bar theme ("paper") for native bridge compatibility
    expect(sysBarSpy).toHaveBeenLastCalledWith({ theme: "paper" });

    applyReadingPrefs({ ...loaded, readingLayer: "deep", theme: "night" });
    expect(document.documentElement.dataset.readingLayer).toBe("deep");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });
});
