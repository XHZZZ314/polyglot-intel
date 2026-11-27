import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_USER_ID,
  type CommuteFlagRow,
  type OutboxEvent,
  type StudyArticleRow,
  type StudyBundle,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { sanitizeDossierSlug } from "@/lib/markdownExporter";
import {
  OUTBOX_QUARANTINE_PATH,
  PENDING_STATUS_PATCHES_PATH,
  STATUS_PATCH_QUARANTINE_PATH,
  createMemoryMagazineBackend,
  deterministicFlagId,
  enqueueOutboxEvent,
  flushOutbox,
  flushPendingStatusPatches,
  listOutboxEvents,
  listPendingStatusPatches,
  readLocalArticleMeta,
  resetMagazineBackend,
  runRollingDecay,
  setMagazineBackend,
  syncMagazine,
  validateR2Key,
  type MemoryMagazineBackend,
} from "@/lib/offlineMagazine";
import * as supabaseLib from "@/lib/supabase";
import {
  codePointLength,
  segmentSentenceText,
  sliceByCodePoints,
} from "@/features/commute/sentenceSegmentation";
import { ArticleComparisonPane } from "@/features/workbench/ArticleComparisonPane";
import { WorkbenchView } from "@/features/workbench/WorkbenchView";
import {
  SEED_ARTICLES,
  SEED_BUNDLES_BY_ID,
  SEED_COMMUTE_FLAGS,
} from "@/lib/seedData";
import { useAppStore } from "@/store/useAppStore";

function makeArticle(
  id: string,
  overrides: Partial<StudyArticleRow> = {}
): StudyArticleRow {
  const base = SEED_ARTICLES[0];
  return {
    ...base,
    id,
    title: `Tier5 Article ${id}`,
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

function makeBundle(articleId: string): StudyBundle {
  const tpl = structuredClone(SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id]);
  tpl.articleId = articleId;
  tpl.audioTrack = {
    r2Key: `users/${DEFAULT_USER_ID}/bundles/${articleId}/narration.opus`,
    durationSec: 40,
  };
  return tpl;
}

describe("M6 Tier 5 Adversarial Regression Suite", () => {
  let backend: MemoryMagazineBackend;

  beforeEach(() => {
    resetMagazineBackend();
    backend = createMemoryMagazineBackend();
    setMagazineBackend(backend);
    useAppStore.getState().resetStoreForTesting();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Gap 1: flushOutbox falls back per-event on batch failure, flushes valid events, quarantines 4xx poison pills, and retains 5xx retries", async () => {
    const evtValid: OutboxEvent = {
      id: "e-valid-1",
      type: "fsrs_event",
      createdAt: "2026-11-26T08:00:00Z",
      payload: {
        event_id: "e-valid-1",
        kind: "lookup",
        lang: "en",
        lemma: "tail",
        rating: 1,
      },
    };
    const evtPoison404: OutboxEvent = {
      id: "e-poison-404",
      type: "fsrs_event",
      createdAt: "2026-11-26T08:01:00Z",
      payload: {
        event_id: "e-poison-404",
        kind: "thesis_review",
        thesis_card_id: "99999999-9999-4999-8999-999999999999",
        rating: 3,
      },
    };
    const evtTransient503: OutboxEvent = {
      id: "e-transient-503",
      type: "fsrs_event",
      createdAt: "2026-11-26T08:02:00Z",
      payload: {
        event_id: "e-transient-503",
        kind: "lookup",
        lang: "en",
        lemma: "repo",
        rating: 1,
      },
    };

    await enqueueOutboxEvent(evtValid, backend);
    await enqueueOutboxEvent(evtPoison404, backend);
    await enqueueOutboxEvent(evtTransient503, backend);

    const res = await flushOutbox(
      {
        postFsrsEvents: async (events) => {
          if (events.some((e) => e.event_id === "e-poison-404")) {
            throw new api.ApiError("ThesisCard not found", 404);
          }
          if (events.some((e) => e.event_id === "e-transient-503")) {
            throw new api.ApiError("Service unavailable", 503);
          }
          return {
            applied: events.length,
            skipped_duplicates: 0,
            updated_items: [],
          };
        },
        createCommuteFlag: async () => {
          throw new Error("Unused");
        },
      },
      DEFAULT_USER_ID,
      backend
    );

    expect(res.flushedCount).toBe(1);
    expect(res.remainingCount).toBe(1);
    expect(res.failedIds).toEqual(["e-poison-404", "e-transient-503"]);
    expect(res.quarantinedIds).toEqual(["e-poison-404"]);

    const remaining = await listOutboxEvents(backend);
    expect(remaining.map((e) => e.payload.event_id)).toEqual([
      "e-transient-503",
    ]);

    const quarantineRaw = await backend.readText(OUTBOX_QUARANTINE_PATH);
    expect(quarantineRaw).not.toBeNull();
    const quarantined = JSON.parse(quarantineRaw!);
    expect(quarantined.map((e: OutboxEvent) => e.payload.event_id)).toEqual([
      "e-poison-404",
    ]);
  });

  it("Gap 2a: syncMagazine reconciles existing local meta outside 3-day window before skipping & keeps syncedIds disjoint from failedIds", async () => {
    const completedDay4Id = "11111111-1111-4111-8111-111111111111";
    const failingFetchId = "22222222-2222-4222-8222-222222222222";

    // Day 1 sync: unread with expires_at on Day 4
    await syncMagazine(
      [
        makeArticle(completedDay4Id, {
          read_status: "unread",
          published_at: "2026-11-20T10:00:00Z",
          expires_at: "2026-11-23T10:00:00Z",
        }),
      ],
      {
        nowIso: "2026-11-20T12:00:00Z",
        userId: DEFAULT_USER_ID,
        bundlesById: { [completedDay4Id]: makeBundle(completedDay4Id) },
        fetchAssetBytes: async () => new Uint8Array(64).fill(4),
        backend,
      }
    );

    // Day 4 sync: article is outside 3-day rolling window, remotely marked completed, plus another article whose fetch fails
    const day4Res = await syncMagazine(
      [
        makeArticle(completedDay4Id, {
          read_status: "completed",
          published_at: "2026-11-20T10:00:00Z",
          expires_at: "2026-11-23T10:00:00Z",
        }),
        makeArticle(failingFetchId, {
          published_at: "2026-11-26T08:00:00Z",
        }),
      ],
      {
        nowIso: "2026-11-26T12:00:00Z",
        userId: DEFAULT_USER_ID,
        fetchBundle: async () => {
          throw new api.ApiError("Bundle 500", 500);
        },
        backend,
      }
    );

    expect(day4Res.skippedIds).toContain(completedDay4Id);
    expect(day4Res.decayResult.purgedColdMedia).not.toContain(completedDay4Id);
    const localMeta = await readLocalArticleMeta(completedDay4Id, backend);
    expect(localMeta?.read_status).toBe("completed");
    expect(localMeta?.funnel_stage).toBe("L2_BUNDLE");

    // Failed bundle fetch MUST NOT appear in syncedIds
    expect(day4Res.failedIds).toEqual([failingFetchId]);
    expect(day4Res.syncedIds).not.toContain(failingFetchId);

    // Also verify runRollingDecay directly keeps completed article out of COLD_ARCHIVE
    const decayAfter = await runRollingDecay({
      nowIso: "2026-11-26T13:00:00Z",
      backend,
    });
    expect(decayAfter.purgedColdMedia).not.toContain(completedDay4Id);
  });

  it("Gap 2b: useAppStore resolveFlag and setArticleReadStatus persist via PATCH endpoints when online", async () => {
    const flagId = useAppStore.getState().commuteFlags[0].id;
    const articleId = SEED_ARTICLES[0].id;

    const patchFlagSpy = vi
      .spyOn(api, "updateCommuteFlagStatus")
      .mockResolvedValue({
        flag: {
          ...useAppStore.getState().commuteFlags[0],
          inbox_status: "resolved",
        },
      });
    const patchArticleSpy = vi
      .spyOn(api, "updateArticleStatus")
      .mockResolvedValue({
        article: {
          ...SEED_ARTICLES[0],
          read_status: "completed",
        },
      });

    await useAppStore.getState().resolveFlag(flagId);
    await useAppStore.getState().setArticleReadStatus(articleId, "completed");

    expect(patchFlagSpy).toHaveBeenCalledWith(flagId, "resolved", DEFAULT_USER_ID);
    expect(patchArticleSpy).toHaveBeenCalledWith(
      articleId,
      { read_status: "completed" },
      DEFAULT_USER_ID
    );
    expect(
      useAppStore.getState().commuteFlags.find((f) => f.id === flagId)
        ?.inbox_status
    ).toBe("resolved");
    expect(
      useAppStore.getState().articles.find((a) => a.id === articleId)
        ?.read_status
    ).toBe("completed");
  });

  it("Gap 4: sanitizeDossierSlug distinguishes Windows reserved names CON vs PRN", () => {
    const conSlug = sanitizeDossierSlug("CON");
    const prnSlug = sanitizeDossierSlug("PRN");
    expect(conSlug).toBe("dossier-con");
    expect(prnSlug).toBe("dossier-prn");
    expect(conSlug).not.toBe(prnSlug);
  });

  it("Gap 5: JS consumers slice charRange by Unicode codepoints when non-BMP emojis precede targets", () => {
    const rawText = "📈 Global yields inflation surge";
    // Python codepoint offsets: "📈" is index 0, "inflation" is 16..25
    expect(codePointLength(rawText)).toBe(31);
    expect(sliceByCodePoints(rawText, 16, 25)).toBe("inflation");

    const segments = segmentSentenceText(
      rawText,
      {
        subjectRanges: [[3, 15]],
        verbRanges: [[26, 31]],
        objectRanges: [],
        dimClauseRanges: [],
        syntaxArcs: [],
      },
      [
        {
          lemma: "inflation",
          charRange: [16, 25],
          scaffoldTier: 0,
          inlineGloss: "通胀",
          mcqChoices: [],
          etymologyOrTransfer: null,
          falseFriendNote: null,
        },
      ]
    );
    expect(segments.map((s) => s.text).join("")).toBe(rawText);
    const targetSeg = segments.find((s) => s.target?.lemma === "inflation");
    expect(targetSeg?.text).toBe("inflation");

    // ArticleComparisonPane renders target chip using codepoint slicing
    const bundle: StudyBundle = {
      ...makeBundle(SEED_ARTICLES[0].id),
      paragraphs: [
        {
          pid: "p1",
          isFoldedL1Concept: false,
          foldedSummaryZh: null,
          audioStartSec: 0,
          audioEndSec: 10,
          sentences: [
            {
              sid: "s1",
              audioStartSec: 0,
              audioEndSec: 10,
              rawText,
              zhTranslation: "通胀飙升",
              xray: {
                subjectRanges: [],
                verbRanges: [],
                objectRanges: [],
                dimClauseRanges: [],
                syntaxArcs: [],
              },
              targets: [
                {
                  lemma: "inflation",
                  charRange: [16, 25],
                  scaffoldTier: 0,
                  inlineGloss: "通胀",
                  mcqChoices: [],
                  etymologyOrTransfer: null,
                  falseFriendNote: null,
                },
              ],
              jaDeMorphology: null,
            },
          ],
          inlineAssets: [],
        },
      ],
    };

    const onLookupTarget = vi.fn();
    render(
      <ArticleComparisonPane
        articles={[SEED_ARTICLES[0]]}
        activeArticleId={SEED_ARTICLES[0].id}
        activeBundle={bundle}
        highlightedParagraphId={null}
        selectedSentenceId={null}
        revealedSentences={{}}
        onSelectArticle={vi.fn()}
        onSelectSentence={vi.fn()}
        onRevealSentence={vi.fn()}
        onLookupTarget={onLookupTarget}
      />
    );
    const chipBtn = screen.getByTestId("target-word-p1-s1-inflation");
    expect(chipBtn).toBeInTheDocument();
    expect(chipBtn).toHaveTextContent("inflation");
    act(() => {
      fireEvent.click(chipBtn);
    });
    expect(onLookupTarget).toHaveBeenCalledWith(
      "en",
      "inflation",
      "inflation",
      { articleId: SEED_ARTICLES[0].id, pid: "p1" }
    );
  });

  it("Gap 7: recordParagraphPass deduplicates repeated lemmas in one pass and emits unique event_ids", async () => {
    const articleId = SEED_ARTICLES[0].id;
    const beforePare = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "pare")!;

    await useAppStore.getState().recordParagraphPass(articleId, "p2", [
      {
        lemma: "pare",
        charRange: [0, 4],
        scaffoldTier: 1,
        inlineGloss: "",
        mcqChoices: ["削减", "扩张"],
        etymologyOrTransfer: null,
        falseFriendNote: null,
      },
      {
        lemma: "PARE",
        charRange: [10, 15],
        scaffoldTier: 2,
        inlineGloss: "",
        mcqChoices: [],
        etymologyOrTransfer: null,
        falseFriendNote: null,
      },
    ]);

    const afterPare = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "pare")!;
    expect(afterPare.reps).toBe(beforePare.reps + 1);
    expect(useAppStore.getState().outbox).toHaveLength(1);

    // Calling a second pass in the same millisecond produces a distinct event_id
    await useAppStore.getState().recordParagraphPass(articleId, "p2", [
      {
        lemma: "pare",
        charRange: [0, 4],
        scaffoldTier: 1,
        inlineGloss: "",
        mcqChoices: ["削减", "扩张"],
        etymologyOrTransfer: null,
        falseFriendNote: null,
      },
    ]);
    expect(useAppStore.getState().outbox).toHaveLength(2);
    const ids = useAppStore.getState().outbox.map((e) => e.payload.event_id);
    expect(new Set(ids).size).toBe(2);
  });

  it("Gap 9: validateR2Key and sanitizeR2Key reject 2-segment keys, whitespace padding, and ASCII control chars", () => {
    const invalidKeys = [
      "users/user1",
      "users/user1/",
      `users/${DEFAULT_USER_ID}/bundles/a\nb.json`,
      `users/${DEFAULT_USER_ID}/bundles/a\rb.json`,
      `users/${DEFAULT_USER_ID}/bundles/a\tb.json`,
      `users/${DEFAULT_USER_ID}/bundles/a\x7fb.json`,
      ` users/${DEFAULT_USER_ID}/bundles/a.json`,
      `users/${DEFAULT_USER_ID}/bundles/a.json `,
      `users/${DEFAULT_USER_ID}/ bundles /a.json`,
    ];

    for (const bad of invalidKeys) {
      expect(() => validateR2Key(bad)).toThrow();
      expect(() => api.sanitizeR2Key(bad)).toThrow();
    }

    const valid = `users/${DEFAULT_USER_ID}/bundles/2026-11-26/abc.json`;
    expect(validateR2Key(valid, DEFAULT_USER_ID)).toBe(valid);
    expect(api.sanitizeR2Key(valid)).toBe(valid);
  });

  it("R2 New Gap 1a: offline setArticleReadStatus('fluency_loop') persists patch, survives stale remote syncMagazine without COLD_ARCHIVE purge, and replays on flushOutbox", async () => {
    const expiredId = "33333333-3333-4333-8333-333333333333";
    const remoteUnreadArt = makeArticle(expiredId, {
      read_status: "unread",
      is_pinned: false,
      published_at: "2026-11-25T10:00:00Z",
      expires_at: "2026-11-26T10:00:00Z", // expires before sync nowIso
      created_at: "2026-11-25T10:00:00Z",
    });
    const bundle = makeBundle(expiredId);

    // Seed local magazine initially while online
    await syncMagazine([remoteUnreadArt], {
      nowIso: "2026-11-25T12:00:00Z",
      userId: DEFAULT_USER_ID,
      bundlesById: { [expiredId]: bundle },
      fetchAssetBytes: async () => new Uint8Array(64).fill(7),
      backend,
    });
    expect(
      await backend.getFileSize(`magazine/${expiredId}/narration.opus`)
    ).toBe(64);

    // Go offline and mark as fluency_loop (first completed -> then fluency_loop to test coalescing)
    useAppStore.setState({
      articles: [remoteUnreadArt],
      bundlesById: { [expiredId]: bundle },
      activeArticleId: expiredId,
      activeBundle: bundle,
    });
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().setArticleReadStatus(expiredId, "completed");
    await useAppStore.getState().setArticleReadStatus(expiredId, "fluency_loop");

    // Outbox events JSON must remain free of unknown event types; patch lives in pending_status_patches.json
    expect(await listOutboxEvents(backend)).toEqual([]);
    const patches = await listPendingStatusPatches(backend, DEFAULT_USER_ID);
    expect(patches).toHaveLength(1);
    expect(patches[0].kind).toBe("article_status");
    expect(patches[0].targetId).toBe(expiredId);
    if (patches[0].kind === "article_status") {
      expect(patches[0].payload.read_status).toBe("fluency_loop");
    }

    // Even if syncMagazine runs with stale remote read_status='unread' after expires_at, fluency_loop and audio MUST survive
    const syncRes = await syncMagazine([remoteUnreadArt], {
      nowIso: "2026-11-27T12:00:00Z",
      userId: DEFAULT_USER_ID,
      bundlesById: { [expiredId]: bundle },
      backend,
    });
    expect(syncRes.decayResult.purgedColdMedia).not.toContain(expiredId);
    const localMeta = await readLocalArticleMeta(expiredId, backend);
    expect(localMeta?.read_status).toBe("fluency_loop");
    expect(localMeta?.funnel_stage).toBe("L2_BUNDLE");
    expect(
      await backend.getFileSize(`magazine/${expiredId}/narration.opus`)
    ).toBe(64);

    // Reconnect: flushOutbox replays PATCH /api/articles/{id} and clears pending_status_patches.json
    useAppStore.getState().setOfflineSimulated(false);
    const patchSpy = vi
      .spyOn(api, "updateArticleStatus")
      .mockResolvedValue({
        article: { ...remoteUnreadArt, read_status: "fluency_loop" },
      });
    const flushRes = await useAppStore.getState().flushOutbox();
    expect(patchSpy).toHaveBeenCalledWith(
      expiredId,
      { read_status: "fluency_loop" },
      DEFAULT_USER_ID
    );
    expect(flushRes.statusPatchesFlushed).toBe(1);
    expect(flushRes.statusPatchesRemaining).toBe(0);
    expect(await listPendingStatusPatches(backend, DEFAULT_USER_ID)).toEqual([]);
  });

  it("R2 New Gap 1b: offline resolveFlag persists across reload/initializeApp while un-flushed, quarantines 4xx, and replays on flushOutbox", async () => {
    const flagId = useAppStore.getState().commuteFlags[0].id;
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().resolveFlag(flagId);

    const patches = await listPendingStatusPatches(backend, DEFAULT_USER_ID);
    expect(patches).toHaveLength(1);
    expect(patches[0].kind).toBe("flag_status");
    expect(patches[0].targetId).toBe(flagId);

    // Simulate reload while online, where PATCH fails transiently (503) and Supabase still returns "pending"
    useAppStore.getState().resetStoreForTesting();
    const patchFlagSpy = vi
      .spyOn(api, "updateCommuteFlagStatus")
      .mockRejectedValueOnce(new api.ApiError("Transient 503", 503))
      .mockResolvedValueOnce({
        flag: {
          ...useAppStore.getState().commuteFlags[0],
          inbox_status: "resolved",
        },
      });
    vi.spyOn(supabaseLib, "fetchCommuteFlagsFromSupabase").mockResolvedValue([
      {
        ...useAppStore.getState().commuteFlags[0],
        inbox_status: "pending",
      },
    ]);

    await useAppStore.getState().initializeApp();
    // Un-flushed resolved state MUST be preserved over stale Supabase "pending"
    expect(
      useAppStore
        .getState()
        .commuteFlags.find((f) => f.id === flagId)?.inbox_status
    ).toBe("resolved");
    expect(await listPendingStatusPatches(backend, DEFAULT_USER_ID)).toHaveLength(
      1
    );

    // Now backend succeeds on flushOutbox
    const flushRes = await useAppStore.getState().flushOutbox();
    expect(patchFlagSpy).toHaveBeenCalledTimes(2);
    expect(flushRes.statusPatchesFlushed).toBe(1);
    expect(flushRes.statusPatchesRemaining).toBe(0);

    // Permanent 404 error on a status patch quarantines cleanly without wedging
    await backend.writeText(PENDING_STATUS_PATCHES_PATH, "[]");
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().resolveFlag("missing-flag-404");
    useAppStore.getState().setOfflineSimulated(false);
    const qRes = await flushPendingStatusPatches(
      {
        updateCommuteFlagStatus: async () => {
          throw new api.ApiError("Not found", 404);
        },
      },
      DEFAULT_USER_ID,
      backend
    );
    expect(qRes.quarantinedIds).toEqual([
      `flag_status:${DEFAULT_USER_ID}:missing-flag-404`,
    ]);
    expect(qRes.remainingCount).toBe(0);
    const qRaw = await backend.readText(STATUS_PATCH_QUARANTINE_PATH);
    expect(qRaw).toContain("missing-flag-404");
  });

  it("R2 New Gap 2: WorkbenchView handleRevealSentence slices target charRange by Unicode codepoints", async () => {
    const rawText = "📈 Global yields inflation surge";
    const articleId = SEED_ARTICLES[0].id;
    const bundle: StudyBundle = {
      ...makeBundle(articleId),
      paragraphs: [
        {
          pid: "p1",
          isFoldedL1Concept: false,
          foldedSummaryZh: null,
          audioStartSec: 0,
          audioEndSec: 10,
          sentences: [
            {
              sid: "s1",
              audioStartSec: 0,
              audioEndSec: 10,
              rawText,
              zhTranslation: "全球收益率与通胀飙升",
              xray: {
                subjectRanges: [[3, 15]],
                verbRanges: [[26, 31]],
                objectRanges: [],
                dimClauseRanges: [],
                syntaxArcs: [],
              },
              targets: [
                {
                  lemma: "inflation",
                  charRange: [16, 25],
                  scaffoldTier: 0,
                  inlineGloss: "通胀",
                  mcqChoices: [],
                  etymologyOrTransfer: null,
                  falseFriendNote: null,
                },
              ],
              jaDeMorphology: null,
            },
          ],
          inlineAssets: [],
        },
      ],
    };

    useAppStore.setState({
      articles: [SEED_ARTICLES[0]],
      bundlesById: { [articleId]: bundle },
      activeArticleId: articleId,
      activeBundle: bundle,
    });

    render(<WorkbenchView initialView="reader" />);
    fireEvent.click(screen.getByRole("button", { name: "双语译文" }));
    const revealBtn = screen.getByTestId("glass-compare-p1-s1");
    await act(async () => {
      fireEvent.click(revealBtn);
    });

    const outbox = useAppStore.getState().outbox;
    const lookupEvt = outbox.find(
      (e) => e.type === "fsrs_event" && e.payload.lemma === "inflation"
    );
    expect(lookupEvt).toBeDefined();
    expect(lookupEvt?.type === "fsrs_event" && lookupEvt.payload.surface_form).toBe(
      "inflation"
    );
  });

  it("R3 Gap 1: deterministicFlagId matches Python UUIDv5 and offline flagMoment -> offline resolveFlag -> flushOutbox reconciles without 404 quarantine", async () => {
    expect(
      deterministicFlagId(
        "00000000-0000-0000-0000-000000000001",
        "11111111-1111-4111-8111-111111111111"
      )
    ).toBe("b0fb709b-fc37-56c0-9711-78ee0774a0bd");

    // Verify UTF-8 non-ASCII event_id handling as well
    expect(deterministicFlagId(DEFAULT_USER_ID, "evt-日本語-1")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    const articleId = SEED_ARTICLES[0].id;
    const serverFlags = new Map<string, CommuteFlagRow>();

    useAppStore.getState().setOfflineSimulated(true);
    const createdFlag = await useAppStore.getState().flagMoment({
      articleId,
      paragraphId: "p1",
      sentenceId: "s1",
      selectedText: "rate tightening",
      audioSec: 12.5,
      trackHint: "both",
      voiceMemoBase64: "T2dnUwAC",
    });

    await useAppStore.getState().resolveFlag(createdFlag.id);
    expect(
      useAppStore.getState().commuteFlags[0].inbox_status
    ).toBe("resolved");

    // Reconnect against a mock server enforcing _deterministic_flag_id
    useAppStore.getState().setOfflineSimulated(false);
    vi.spyOn(api, "createCommuteFlag").mockImplementation(async (req) => {
      const uid = req.user_id ?? DEFAULT_USER_ID;
      const fid = deterministicFlagId(uid, req.event_id ?? "");
      const serverFlag: CommuteFlagRow = {
        id: fid,
        user_id: uid,
        article_id: req.article_id,
        paragraph_id: req.paragraph_id,
        sentence_id: req.sentence_id ?? null,
        selected_text: req.selected_text ?? null,
        audio_sec: req.audio_sec ?? null,
        track_hint: req.track_hint ?? "both",
        voice_memo_r2_key: `users/${uid}/memos/${fid}.opus`,
        voice_memo_transcript: "Transcribed memo",
        prewarmed_blue_card: null,
        prewarmed_gold_card: null,
        inbox_status: "pending",
        created_at: "2026-11-26T12:00:00Z",
      };
      serverFlags.set(fid, serverFlag);
      return { flag: serverFlag };
    });

    vi.spyOn(api, "updateCommuteFlagStatus").mockImplementation(
      async (flagId, inboxStatus) => {
        const existing = serverFlags.get(flagId);
        if (!existing) {
          throw new api.ApiError(`Flag ${flagId} not found`, 404);
        }
        const updated: CommuteFlagRow = {
          ...existing,
          inbox_status: inboxStatus,
        };
        serverFlags.set(flagId, updated);
        return { flag: updated };
      }
    );

    const flushRes = await useAppStore.getState().flushOutbox();
    const serverFlag = serverFlags.get(createdFlag.id);

    expect(serverFlag).toBeDefined();
    expect(flushRes.flushedCount).toBe(1);
    expect(flushRes.statusPatchesFlushed).toBe(1);
    expect(flushRes.statusPatchQuarantinedIds).toEqual([]);
    expect(serverFlag?.inbox_status).toBe("resolved");
    expect(useAppStore.getState().commuteFlags[0].id).toBe(serverFlag?.id);
    expect(useAppStore.getState().commuteFlags[0].inbox_status).toBe("resolved");
    expect(useAppStore.getState().commuteFlags[0].voice_memo_r2_key).toBe(
      `users/${DEFAULT_USER_ID}/memos/${serverFlag?.id}.opus`
    );
  });

  it("R3 Gap 1a (restart): offline flagMoment -> offline resolveFlag -> resetStoreForTesting -> online initializeApp -> flushOutbox defers patch without 404 quarantine", async () => {
    const articleId = SEED_ARTICLES[0].id;
    const serverFlags = new Map<string, CommuteFlagRow>();

    useAppStore.getState().setOfflineSimulated(true);
    const createdFlag = await useAppStore.getState().flagMoment({
      articleId,
      paragraphId: "p1",
      sentenceId: "s1",
      selectedText: "quantitative tightening",
      audioSec: 18.0,
      trackHint: "both",
    });
    await useAppStore.getState().resolveFlag(createdFlag.id);

    // Simulate app restart / reload while online before user triggers flushOutbox
    useAppStore.getState().resetStoreForTesting();

    const createSpy = vi
      .spyOn(api, "createCommuteFlag")
      .mockImplementation(async (req) => {
        const uid = req.user_id ?? DEFAULT_USER_ID;
        const fid = deterministicFlagId(uid, req.event_id ?? "");
        const serverFlag: CommuteFlagRow = {
          id: fid,
          user_id: uid,
          article_id: req.article_id,
          paragraph_id: req.paragraph_id,
          sentence_id: req.sentence_id ?? null,
          selected_text: req.selected_text ?? null,
          audio_sec: req.audio_sec ?? null,
          track_hint: req.track_hint ?? "both",
          voice_memo_r2_key: null,
          voice_memo_transcript: null,
          prewarmed_blue_card: null,
          prewarmed_gold_card: null,
          inbox_status: "pending",
          created_at: "2026-11-26T12:10:00Z",
        };
        serverFlags.set(fid, serverFlag);
        return { flag: serverFlag };
      });

    const patchFlagSpy = vi
      .spyOn(api, "updateCommuteFlagStatus")
      .mockImplementation(async (flagId, inboxStatus) => {
        const existing = serverFlags.get(flagId);
        if (!existing) {
          throw new api.ApiError(`Flag ${flagId} not found`, 404);
        }
        const updated: CommuteFlagRow = {
          ...existing,
          inbox_status: inboxStatus,
        };
        serverFlags.set(flagId, updated);
        return { flag: updated };
      });

    vi.spyOn(supabaseLib, "fetchCommuteFlagsFromSupabase").mockResolvedValue([
      ...SEED_COMMUTE_FLAGS,
    ]);

    await useAppStore.getState().initializeApp();

    // Patch must be deferred (not sent, not quarantined) while commute_flag is still in outbox
    expect(patchFlagSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(await backend.readText(STATUS_PATCH_QUARANTINE_PATH)).toBeNull();
    const pendingAfterInit = await listPendingStatusPatches(
      backend,
      DEFAULT_USER_ID
    );
    expect(pendingAfterInit).toHaveLength(1);
    expect(pendingAfterInit[0].targetId).toBe(createdFlag.id);

    // Syncing offline magazine before flushOutbox must also preserve the deferred patch
    await useAppStore.getState().syncOfflineMagazine();
    expect(patchFlagSpy).not.toHaveBeenCalled();
    expect(await backend.readText(STATUS_PATCH_QUARANTINE_PATH)).toBeNull();
    expect(
      await listPendingStatusPatches(backend, DEFAULT_USER_ID)
    ).toHaveLength(1);

    // Now flushOutbox creates the flag first and replays the deferred flag_status patch
    const flushRes = await useAppStore.getState().flushOutbox();
    const serverFlag = serverFlags.get(createdFlag.id);

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(patchFlagSpy).toHaveBeenCalledTimes(1);
    expect(flushRes.flushedCount).toBe(1);
    expect(flushRes.statusPatchesFlushed).toBe(1);
    expect(flushRes.statusPatchesRemaining).toBe(0);
    expect(flushRes.statusPatchQuarantinedIds).toEqual([]);
    expect(await backend.readText(STATUS_PATCH_QUARANTINE_PATH)).toBeNull();
    expect(serverFlag?.inbox_status).toBe("resolved");
    const storeFlag = useAppStore
      .getState()
      .commuteFlags.find((f) => f.id === createdFlag.id);
    expect(storeFlag?.inbox_status).toBe("resolved");
  });

  it("R3 Gap 1b (online resolve before flush): offline flagMoment -> online resolveFlag before flushOutbox -> flushOutbox queues patch instead of 404-dropping", async () => {
    const articleId = SEED_ARTICLES[0].id;
    const serverFlags = new Map<string, CommuteFlagRow>();

    useAppStore.getState().setOfflineSimulated(true);
    const createdFlag = await useAppStore.getState().flagMoment({
      articleId,
      paragraphId: "p1",
      sentenceId: "s1",
      selectedText: "term premium",
      audioSec: 22.0,
      trackHint: "track_b_domain",
    });

    // Reconnect before resolving, with flushOutbox not yet run
    useAppStore.getState().setOfflineSimulated(false);
    vi.spyOn(api, "createCommuteFlag").mockImplementation(async (req) => {
      const uid = req.user_id ?? DEFAULT_USER_ID;
      const fid = deterministicFlagId(uid, req.event_id ?? "");
      const serverFlag: CommuteFlagRow = {
        id: fid,
        user_id: uid,
        article_id: req.article_id,
        paragraph_id: req.paragraph_id,
        sentence_id: req.sentence_id ?? null,
        selected_text: req.selected_text ?? null,
        audio_sec: req.audio_sec ?? null,
        track_hint: req.track_hint ?? "both",
        voice_memo_r2_key: null,
        voice_memo_transcript: null,
        prewarmed_blue_card: null,
        prewarmed_gold_card: null,
        inbox_status: "pending",
        created_at: "2026-11-26T12:15:00Z",
      };
      serverFlags.set(fid, serverFlag);
      return { flag: serverFlag };
    });

    const patchFlagSpy = vi
      .spyOn(api, "updateCommuteFlagStatus")
      .mockImplementation(async (flagId, inboxStatus) => {
        const existing = serverFlags.get(flagId);
        if (!existing) {
          throw new api.ApiError(`Flag ${flagId} not found`, 404);
        }
        const updated: CommuteFlagRow = {
          ...existing,
          inbox_status: inboxStatus,
        };
        serverFlags.set(flagId, updated);
        return { flag: updated };
      });

    await useAppStore.getState().resolveFlag(createdFlag.id);

    // Must enqueue into pending_status_patches.json instead of hitting & dropping a 404
    expect(patchFlagSpy).not.toHaveBeenCalled();
    const pendingPatches = await listPendingStatusPatches(
      backend,
      DEFAULT_USER_ID
    );
    expect(pendingPatches).toHaveLength(1);
    const patch = pendingPatches[0];
    expect(patch.kind).toBe("flag_status");
    expect(patch.targetId).toBe(createdFlag.id);
    if (patch.kind === "flag_status") {
      expect(patch.payload.inbox_status).toBe("resolved");
    }

    const flushRes = await useAppStore.getState().flushOutbox();
    const serverFlag = serverFlags.get(createdFlag.id);

    expect(patchFlagSpy).toHaveBeenCalledTimes(1);
    expect(flushRes.flushedCount).toBe(1);
    expect(flushRes.statusPatchesFlushed).toBe(1);
    expect(flushRes.statusPatchQuarantinedIds).toEqual([]);
    expect(serverFlag?.inbox_status).toBe("resolved");
    expect(
      useAppStore
        .getState()
        .commuteFlags.find((f) => f.id === createdFlag.id)?.inbox_status
    ).toBe("resolved");
  });
});
