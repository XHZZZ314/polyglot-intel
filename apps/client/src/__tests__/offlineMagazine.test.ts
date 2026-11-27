import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_USER_ID,
  type StudyArticleRow,
  type StudyBundle,
} from "@polyglot-intel/contracts";

const mockCapFiles = new Map<string, string>();

vi.mock("@capacitor/filesystem", () => {
  const Directory = { Data: "DATA" };
  const Encoding = { UTF8: "utf8" };
  const Filesystem = {
    async readFile({ path }: { path: string; encoding?: string }) {
      if (!mockCapFiles.has(path)) {
        throw new Error(`File does not exist: ${path}`);
      }
      return { data: mockCapFiles.get(path)! };
    },
    async writeFile({ path, data }: { path: string; data: string }) {
      mockCapFiles.set(path, data);
      return { uri: `file://data/${path}` };
    },
    async deleteFile({ path }: { path: string }) {
      mockCapFiles.delete(path);
    },
    async stat({ path }: { path: string }) {
      const val = mockCapFiles.get(path);
      if (val === undefined) {
        throw new Error(`Missing: ${path}`);
      }
      return { size: val.length };
    },
    async readdir({ path }: { path: string }) {
      const prefix = path ? `${path.replace(/\/+$/, "")}/` : "";
      const entries = new Map<string, "file" | "directory">();
      for (const key of mockCapFiles.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (!rest) continue;
        const slashIdx = rest.indexOf("/");
        if (slashIdx >= 0) {
          entries.set(rest.slice(0, slashIdx), "directory");
        } else {
          entries.set(rest, "file");
        }
      }
      if (entries.size === 0 && path !== "") {
        throw new Error(`Directory not found: ${path}`);
      }
      return {
        files: Array.from(entries.entries()).map(([name, type]) => ({
          name,
          type,
        })),
      };
    },
  };
  return { Directory, Encoding, Filesystem };
});

import {
  CapacitorFilesystemBackend,
  assertSafeArticleId,
  assertSafeRelativePath,
  createMemoryMagazineBackend,
  getStorageTelemetry,
  listLocalMagazineArticleIds,
  readLocalArticleMeta,
  readLocalBundle,
  resetMagazineBackend,
  runRollingDecay,
  setMagazineBackend,
  syncMagazine,
  updateLocalArticleMeta,
  validateR2Key,
  type MemoryMagazineBackend,
} from "@/lib/offlineMagazine";
import { SEED_ARTICLES, SEED_BUNDLES_BY_ID } from "@/lib/seedData";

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
    published_at: "2026-11-26T10:00:00Z",
    expires_at: "2026-11-29T10:00:00Z",
    created_at: "2026-11-26T10:00:00Z",
    ...overrides,
  };
}

function makeBundle(articleId: string, withImage = false): StudyBundle {
  const template = structuredClone(SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id]);
  template.articleId = articleId;
  template.audioTrack = {
    r2Key: `users/${DEFAULT_USER_ID}/bundles/${articleId}/narration.opus`,
    durationSec: 40,
  };
  if (withImage) {
    template.paragraphs[0].inlineAssets = [
      {
        assetId: "fig_main",
        kind: "figure",
        label: "Figure 1",
        r2ImageKey: `users/${DEFAULT_USER_ID}/bundles/2026-11-26/assets/fig_main.webp`,
        svgFormula: null,
        audioIntuitionZh: "图表直觉说明",
      },
    ];
  }
  return template;
}

describe("offlineMagazine (F16)", () => {
  let backend: MemoryMagazineBackend;

  beforeEach(() => {
    resetMagazineBackend();
    backend = createMemoryMagazineBackend();
    setMagazineBackend(backend);
  });

  it("syncs 3-day rolling MORNING_DIGEST, L1_PULSE, L2_BUNDLE and skips L0_RAW or stale articles", async () => {
    const nowIso = "2026-11-26T12:00:00Z";
    const freshL2 = makeArticle("10000000-0000-4000-8000-000000000001", {
      funnel_stage: "L2_BUNDLE",
      published_at: "2026-11-25T12:00:00Z",
    });
    const freshDigest = makeArticle("10000000-0000-4000-8000-000000000002", {
      funnel_stage: "MORNING_DIGEST",
      r2_audio_key: `users/${DEFAULT_USER_ID}/briefings/2026-11-26/morning_radio.opus`,
      published_at: "2026-11-26T06:00:00Z",
    });
    const freshPulse = makeArticle("10000000-0000-4000-8000-000000000003", {
      funnel_stage: "L1_PULSE",
      published_at: "2026-11-24T18:00:00Z",
    });
    const rawL0 = makeArticle("10000000-0000-4000-8000-000000000004", {
      funnel_stage: "L0_RAW",
    });
    const staleOld = makeArticle("10000000-0000-4000-8000-000000000005", {
      funnel_stage: "L2_BUNDLE",
      published_at: "2026-11-20T00:00:00Z",
      is_pinned: false,
    });
    const stalePinned = makeArticle("10000000-0000-4000-8000-000000000006", {
      funnel_stage: "L2_BUNDLE",
      published_at: "2026-11-15T00:00:00Z",
      is_pinned: true,
      expires_at: null,
    });

    const fetchedR2Keys: string[] = [];
    const result = await syncMagazine(
      [freshL2, freshDigest, freshPulse, rawL0, staleOld, stalePinned],
      {
        nowIso,
        userId: DEFAULT_USER_ID,
        bundlesById: {
          [freshL2.id]: makeBundle(freshL2.id, true),
          [freshDigest.id]: makeBundle(freshDigest.id),
          [freshPulse.id]: makeBundle(freshPulse.id),
          [stalePinned.id]: makeBundle(stalePinned.id),
        },
        fetchAssetBytes: async (r2Key) => {
          fetchedR2Keys.push(r2Key);
          return new Uint8Array(64).fill(7);
        },
        backend,
      }
    );

    expect(result.syncedIds).toEqual([
      freshL2.id,
      freshDigest.id,
      freshPulse.id,
      stalePinned.id,
    ]);
    expect(result.skippedIds).toContain(rawL0.id);
    expect(result.skippedIds).toContain(staleOld.id);

    // Dual R2 key resolution: literal keys from metadata & bundle are fetched verbatim
    expect(fetchedR2Keys).toContain(
      `users/${DEFAULT_USER_ID}/briefings/2026-11-26/morning_radio.opus`
    );
    expect(fetchedR2Keys).toContain(
      `users/${DEFAULT_USER_ID}/bundles/2026-11-26/assets/fig_main.webp`
    );

    expect(await readLocalBundle(freshL2.id, backend)).not.toBeNull();
    expect(
      await backend.getFileSize(`magazine/${freshL2.id}/figures/fig_main.webp`)
    ).toBe(64);
  });

  it("purges .opus and .webp on COLD_ARCHIVE while preserving JSON and protecting is_pinned articles", async () => {
    const normalId = "20000000-0000-4000-8000-000000000001";
    const pinnedId = "20000000-0000-4000-8000-000000000002";

    const normalArt = makeArticle(normalId, { is_pinned: false });
    const pinnedArt = makeArticle(pinnedId, {
      is_pinned: true,
      expires_at: "2026-11-20T00:00:00Z",
    });

    await syncMagazine([normalArt, pinnedArt], {
      nowIso: "2026-11-26T12:00:00Z",
      userId: DEFAULT_USER_ID,
      bundlesById: {
        [normalId]: makeBundle(normalId, true),
        [pinnedId]: makeBundle(pinnedId, true),
      },
      fetchAssetBytes: async () => new Uint8Array(128).fill(1),
      backend,
    });

    const decay = await runRollingDecay({
      remoteColdIds: new Set([normalId, pinnedId]),
      nowIso: "2026-11-27T12:00:00Z",
      backend,
    });

    expect(decay.purgedColdMedia).toEqual([normalId]);

    // Normal article: audio + webp purged, JSON preserved & marked COLD_ARCHIVE
    expect(await backend.getFileSize(`magazine/${normalId}/narration.opus`)).toBe(0);
    expect(
      await backend.getFileSize(`magazine/${normalId}/figures/fig_main.webp`)
    ).toBe(0);
    expect(await readLocalBundle(normalId, backend)).not.toBeNull();
    expect((await readLocalArticleMeta(normalId, backend))?.funnel_stage).toBe(
      "COLD_ARCHIVE"
    );

    // Pinned article: completely protected
    expect(await backend.getFileSize(`magazine/${pinnedId}/narration.opus`)).toBe(
      128
    );
    expect(
      await backend.getFileSize(`magazine/${pinnedId}/figures/fig_main.webp`)
    ).toBe(128);
  });

  it("deletes .opus 7 days after completed while preserving JSON and explicitly exempting fluency_loop", async () => {
    const completedOldId = "30000000-0000-4000-8000-000000000001";
    const completedRecentId = "30000000-0000-4000-8000-000000000002";
    const fluencyLoopId = "30000000-0000-4000-8000-000000000003";

    const completedOld = makeArticle(completedOldId, {
      read_status: "completed",
      published_at: "2026-11-15T10:00:00Z",
      created_at: "2026-11-15T10:00:00Z",
    });
    const completedRecent = makeArticle(completedRecentId, {
      read_status: "completed",
      published_at: "2026-11-22T10:00:00Z",
      created_at: "2026-11-22T10:00:00Z",
    });
    const fluencyLoop = makeArticle(fluencyLoopId, {
      read_status: "fluency_loop",
      published_at: "2026-11-10T10:00:00Z",
      created_at: "2026-11-10T10:00:00Z",
    });

    await syncMagazine([completedOld, fluencyLoop], {
      nowIso: "2026-11-16T10:00:00Z",
      rollingDays: 30,
      userId: DEFAULT_USER_ID,
      bundlesById: {
        [completedOldId]: makeBundle(completedOldId),
        [fluencyLoopId]: makeBundle(fluencyLoopId),
      },
      fetchAssetBytes: async () => new Uint8Array(256).fill(9),
      backend,
    });

    await syncMagazine([completedRecent], {
      nowIso: "2026-11-22T10:00:00Z",
      rollingDays: 30,
      userId: DEFAULT_USER_ID,
      bundlesById: {
        [completedRecentId]: makeBundle(completedRecentId),
      },
      fetchAssetBytes: async () => new Uint8Array(256).fill(9),
      backend,
    });

    const decay = await runRollingDecay({
      nowIso: "2026-11-26T12:00:00Z",
      backend,
    });

    expect(decay.purged7dAudio).toEqual([completedOldId]);

    // completed > 7d: .opus deleted, bundle JSON preserved
    expect(
      await backend.getFileSize(`magazine/${completedOldId}/narration.opus`)
    ).toBe(0);
    expect(await readLocalBundle(completedOldId, backend)).not.toBeNull();

    // completed <= 7d: .opus kept
    expect(
      await backend.getFileSize(`magazine/${completedRecentId}/narration.opus`)
    ).toBe(256);

    // fluency_loop > 7d: explicitly EXEMPT, .opus kept!
    expect(
      await backend.getFileSize(`magazine/${fluencyLoopId}/narration.opus`)
    ).toBe(256);
  });

  it("reports storage telemetry (150-350MB budget) and evicts oldest non-pinned, non-fluency_loop media when over cap", async () => {
    const oldCompletedId = "40000000-0000-4000-8000-000000000001";
    const newerUnreadId = "40000000-0000-4000-8000-000000000002";
    const fluencyLoopId = "40000000-0000-4000-8000-000000000003";

    await syncMagazine(
      [
        makeArticle(oldCompletedId, {
          read_status: "completed",
          published_at: "2026-11-24T10:00:00Z",
        }),
        makeArticle(newerUnreadId, {
          read_status: "unread",
          published_at: "2026-11-26T10:00:00Z",
        }),
        makeArticle(fluencyLoopId, {
          read_status: "fluency_loop",
          published_at: "2026-11-20T10:00:00Z",
        }),
      ],
      {
        nowIso: "2026-11-26T12:00:00Z",
        rollingDays: 10,
        userId: DEFAULT_USER_ID,
        bundlesById: {
          [oldCompletedId]: makeBundle(oldCompletedId),
          [newerUnreadId]: makeBundle(newerUnreadId),
          [fluencyLoopId]: makeBundle(fluencyLoopId),
        },
        fetchAssetBytes: async () => new Uint8Array(4000).fill(3),
        backend,
      }
    );

    const before = await getStorageTelemetry(undefined, backend);
    expect(before.budgetMinMB).toBe(150);
    expect(before.budgetMaxMB).toBe(350);
    expect(before.audioCount).toBe(3);
    expect(before.audioBytes).toBe(12000);

    // Trigger cap eviction just under totalBytes so only the single oldest completed item is evicted
    const decay = await runRollingDecay({
      nowIso: "2026-11-26T12:00:00Z",
      maxBudgetBytes: before.totalBytes - 2000,
      backend,
    });

    expect(decay.evictedBudgetIds).toEqual([oldCompletedId]);
    expect(
      await backend.getFileSize(`magazine/${oldCompletedId}/narration.opus`)
    ).toBe(0);
    expect(
      await backend.getFileSize(`magazine/${newerUnreadId}/narration.opus`)
    ).toBe(4000);
    expect(
      await backend.getFileSize(`magazine/${fluencyLoopId}/narration.opus`)
    ).toBe(4000);
  });

  it("rejects path traversal and mismatched user-scoped R2 keys", () => {
    expect(() => assertSafeRelativePath("../secret.txt")).toThrow();
    expect(() => assertSafeRelativePath("magazine\\foo")).toThrow();
    expect(() => assertSafeRelativePath("/etc/passwd")).toThrow();
    expect(() => assertSafeRelativePath("magazine/a\0b")).toThrow();
    expect(() => assertSafeArticleId(".")).toThrow();
    expect(() => assertSafeArticleId("..")).toThrow();
    expect(() => assertSafeArticleId(" . ")).toThrow();
    expect(() =>
      validateR2Key("users/other-user/bundles/1/bundle.v1.json", DEFAULT_USER_ID)
    ).toThrow();
    expect(
      validateR2Key(
        `users/${DEFAULT_USER_ID}/bundles/2026-11-26/abc.json`,
        DEFAULT_USER_ID
      )
    ).toBe(`users/${DEFAULT_USER_ID}/bundles/2026-11-26/abc.json`);
  });

  it("lists magazine/ paths cleanly on CapacitorFilesystemBackend without double slashes and runs rolling decay", async () => {
    mockCapFiles.clear();
    const capBackend = new CapacitorFilesystemBackend();

    const expiredId = "51111111-0000-4000-8000-000000000001";
    const pinnedId = "52222222-0000-4000-8000-000000000002";

    await syncMagazine(
      [
        makeArticle(expiredId, {
          is_pinned: false,
          expires_at: "2026-11-25T00:00:00Z",
          published_at: "2026-11-24T00:00:00Z",
        }),
        makeArticle(pinnedId, {
          is_pinned: true,
          expires_at: null,
          published_at: "2026-11-24T00:00:00Z",
        }),
      ],
      {
        nowIso: "2026-11-24T12:00:00Z",
        userId: DEFAULT_USER_ID,
        bundlesById: {
          [expiredId]: makeBundle(expiredId),
          [pinnedId]: makeBundle(pinnedId),
        },
        fetchAssetBytes: async () => new Uint8Array(64).fill(5),
        backend: capBackend,
      }
    );

    const listed = await capBackend.listFiles("magazine/");
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((p) => !p.includes("//"))).toBe(true);
    expect(listed).toContain(`magazine/${expiredId}/meta.json`);
    expect(listed).toContain(`magazine/${pinnedId}/narration.opus`);

    // Partial non-directory prefix filtering
    const partial = await capBackend.listFiles(`magazine/${expiredId.slice(0, 12)}`);
    expect(partial.every((p) => p.startsWith(`magazine/${expiredId}/`))).toBe(true);
    expect(partial).toContain(`magazine/${expiredId}/meta.json`);

    // listLocalMagazineArticleIds works cleanly on CapacitorFilesystemBackend
    const ids = await listLocalMagazineArticleIds(capBackend);
    expect(ids).toEqual([expiredId, pinnedId]);

    // runRollingDecay purges expired unpinned audio while keeping pinned audio
    const decay = await runRollingDecay({
      nowIso: "2026-11-26T12:00:00Z",
      backend: capBackend,
    });
    expect(decay.purgedColdMedia).toEqual([expiredId]);
    expect(await capBackend.getFileSize(`magazine/${expiredId}/narration.opus`)).toBe(0);
    expect(await capBackend.getFileSize(`magazine/${pinnedId}/narration.opus`)).toBeGreaterThan(0);
  });

  it("preserves local is_pinned=true during syncMagazine even when remote sends stale is_pinned=false", async () => {
    const artId = "60000000-0000-4000-8000-000000000001";
    const staleRemote = makeArticle(artId, {
      is_pinned: false,
      expires_at: "2026-11-25T18:00:00Z",
      published_at: "2026-11-25T00:00:00Z",
    });

    await syncMagazine([staleRemote], {
      nowIso: "2026-11-25T10:00:00Z",
      userId: DEFAULT_USER_ID,
      bundlesById: { [artId]: makeBundle(artId, true) },
      fetchAssetBytes: async () => new Uint8Array(512).fill(2),
      backend,
    });
    expect(await backend.getFileSize(`magazine/${artId}/narration.opus`)).toBe(512);

    // User pins locally offline (e.g. via flagMoment) before Outbox flushes
    await updateLocalArticleMeta(
      artId,
      { is_pinned: true, expires_at: null },
      backend
    );

    // Next sync receives stale remote metadata with is_pinned: false & past expires_at
    const res = await syncMagazine([staleRemote], {
      nowIso: "2026-11-26T12:00:00Z",
      userId: DEFAULT_USER_ID,
      bundlesById: { [artId]: makeBundle(artId, true) },
      backend,
    });

    expect(res.decayResult.purgedColdMedia).toEqual([]);
    const metaAfter = await readLocalArticleMeta(artId, backend);
    expect(metaAfter?.is_pinned).toBe(true);
    expect(metaAfter?.expires_at).toBeNull();
    expect(await backend.getFileSize(`magazine/${artId}/narration.opus`)).toBe(512);
    expect(
      await backend.getFileSize(`magazine/${artId}/figures/fig_main.webp`)
    ).toBe(512);
  });
});
