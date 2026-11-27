import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_USER_ID,
  type OutboxEvent,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  OUTBOX_FILE_PATH,
  createMemoryMagazineBackend,
  enqueueOutboxEvent,
  flushOutbox,
  listOutboxEvents,
  resetMagazineBackend,
  setMagazineBackend,
  type MemoryMagazineBackend,
} from "@/lib/offlineMagazine";
import {
  DE_PHONEMES_24_CATALOG,
  KANA_92_CATALOG,
  SEED_ARTICLES,
  SEED_BUNDLES_BY_ID,
  SEED_DASHBOARD_METRICS,
  SEED_LEXICAL_LEDGER,
  computeTransferAudit,
} from "@/lib/seedData";
import {
  isSupabaseConfigured,
  fetchActiveMagazineFromSupabase,
} from "@/lib/supabase";
import { useAppStore } from "@/store/useAppStore";

describe("Outbox, API client, NativeAudioBridge & useAppStore", () => {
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

  it("deduplicates outbox events locally by event_id and recovers safely from corrupted JSON", async () => {
    const evt1: OutboxEvent = {
      id: "evt-1",
      type: "fsrs_event",
      createdAt: "2026-11-26T08:00:00Z",
      payload: {
        event_id: "evt-1",
        kind: "lookup",
        lang: "en",
        lemma: "tail",
        rating: 1,
      },
    };
    const dupEvt1: OutboxEvent = {
      ...evt1,
      id: "evt-1-copy",
    };

    const first = await enqueueOutboxEvent(evt1, backend);
    const second = await enqueueOutboxEvent(dupEvt1, backend);

    expect(first.added).toBe(true);
    expect(first.queuedCount).toBe(1);
    expect(second.added).toBe(false);
    expect(second.queuedCount).toBe(1);

    // Corrupted JSON safety
    await backend.writeText(OUTBOX_FILE_PATH, "{corrupt-json");
    expect(await listOutboxEvents(backend)).toEqual([]);

    // Malformed element safety inside JSON array ([null, {}, invalid])
    await backend.writeText(
      OUTBOX_FILE_PATH,
      JSON.stringify([null, {}, { id: "x", type: "unknown" }, evt1])
    );
    const sanitized = await listOutboxEvents(backend);
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].payload.event_id).toBe("evt-1");

    // Enqueueing after malformed elements succeeds without TypeError
    await backend.writeText(OUTBOX_FILE_PATH, "[null, {}]");
    const afterMalformed = await enqueueOutboxEvent(evt1, backend);
    expect(afterMalformed.added).toBe(true);
    expect(afterMalformed.queuedCount).toBe(1);
  });

  it("serializes concurrent enqueueOutboxEvent calls without losing events", async () => {
    const delayedBackend = createMemoryMagazineBackend();
    const origReadText = delayedBackend.readText.bind(delayedBackend);
    const origWriteText = delayedBackend.writeText.bind(delayedBackend);
    delayedBackend.readText = async (p) => {
      await new Promise((r) => setTimeout(r, 5));
      return origReadText(p);
    };
    delayedBackend.writeText = async (p, c) => {
      await new Promise((r) => setTimeout(r, 5));
      return origWriteText(p, c);
    };

    const events: OutboxEvent[] = Array.from({ length: 5 }, (_, idx) => ({
      id: `concurrent-${idx}`,
      type: "fsrs_event",
      createdAt: `2026-11-26T09:00:0${idx}Z`,
      payload: {
        event_id: `concurrent-${idx}`,
        kind: "lookup",
        lang: "en",
        lemma: `word-${idx}`,
        rating: 1,
      },
    }));

    await Promise.all(
      events.map((evt) => enqueueOutboxEvent(evt, delayedBackend))
    );

    const persisted = await listOutboxEvents(delayedBackend);
    expect(persisted).toHaveLength(5);
    expect(persisted.map((e) => e.payload.event_id).sort()).toEqual([
      "concurrent-0",
      "concurrent-1",
      "concurrent-2",
      "concurrent-3",
      "concurrent-4",
    ]);
  });

  it("flushes outbox chronologically and retains only failed items on partial failure", async () => {
    await enqueueOutboxEvent(
      {
        id: "flag-2",
        type: "commute_flag",
        createdAt: "2026-11-26T08:02:00Z",
        payload: {
          event_id: "flag-2",
          article_id: SEED_ARTICLES[0].id,
          paragraph_id: "p2",
          track_hint: "track_b_domain",
        },
      },
      backend
    );
    await enqueueOutboxEvent(
      {
        id: "fsrs-1",
        type: "fsrs_event",
        createdAt: "2026-11-26T08:00:30Z",
        payload: {
          event_id: "fsrs-1",
          kind: "slash_mastered",
          lang: "en",
          lemma: "tail",
          rating: 4,
        },
      },
      backend
    );
    await enqueueOutboxEvent(
      {
        id: "flag-1",
        type: "commute_flag",
        createdAt: "2026-11-26T08:01:00Z",
        payload: {
          event_id: "flag-1",
          article_id: SEED_ARTICLES[0].id,
          paragraph_id: "p1",
          track_hint: "track_a_lang",
        },
      },
      backend
    );

    const postedFlagOrder: string[] = [];
    const result = await flushOutbox(
      {
        postFsrsEvents: async (events) => ({
          applied: events.length,
          skipped_duplicates: 0,
          updated_items: [],
        }),
        createCommuteFlag: async (req) => {
          postedFlagOrder.push(req.event_id ?? "");
          if (req.event_id === "flag-2") {
            throw new api.ApiError("Transient 503", 503);
          }
          return {
            flag: {
              id: "f-ok",
              user_id: DEFAULT_USER_ID,
              article_id: req.article_id,
              paragraph_id: req.paragraph_id,
              sentence_id: null,
              selected_text: null,
              audio_sec: null,
              track_hint: "track_a_lang",
              voice_memo_r2_key: null,
              voice_memo_transcript: null,
              prewarmed_blue_card: null,
              prewarmed_gold_card: null,
              inbox_status: "pending",
              created_at: "2026-11-26T08:01:00Z",
            },
          };
        },
      },
      DEFAULT_USER_ID,
      backend
    );

    expect(postedFlagOrder).toEqual(["flag-1", "flag-2"]);
    expect(result.flushedCount).toBe(2);
    expect(result.remainingCount).toBe(1);
    expect(result.failedIds).toEqual(["flag-2"]);

    const persisted = await listOutboxEvents(backend);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].payload.event_id).toBe("flag-2");
  });

  it("normalizes both raw StudyBundle and wrapped ArticleBundleResponse in api.ts", async () => {
    const sampleBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id];
    const wrappedPayload = {
      article: SEED_ARTICLES[0],
      bundle: sampleBundle,
    };

    expect(api.normalizeBundlePayload(sampleBundle).bundle.articleId).toBe(
      sampleBundle.articleId
    );
    expect(api.normalizeBundlePayload(wrappedPayload).bundle.articleId).toBe(
      sampleBundle.articleId
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleBundle), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wrappedPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    const b1 = await api.fetchArticleBundle(sampleBundle.articleId);
    const b2 = await api.fetchArticleBundle(sampleBundle.articleId);
    expect(b1.bundleVersion).toBe("1.0");
    expect(b2.bundleVersion).toBe("1.0");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("handles unconfigured Supabase cleanly without throwing", async () => {
    expect(isSupabaseConfigured()).toBe(false);
    expect(await fetchActiveMagazineFromSupabase()).toBeNull();
  });

  it("applies optimistic FSRS updates in useAppStore (slashMastered -> tier 3 S=365, lookup lapse, paragraphPass)", async () => {
    const store = useAppStore.getState();

    // 1. slashMastered forces scaffold_tier=3 and fsrs_stability=365.0
    await store.slashMastered("en", "tail");
    const afterSlash = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "tail");
    expect(afterSlash?.scaffold_tier).toBe(3);
    expect(afterSlash?.fsrs_stability).toBe(365.0);

    // Bundle target for "tail" also updated optimistically to tier 3
    const financeBundle = useAppStore.getState().bundlesById[SEED_ARTICLES[0].id];
    const tailTarget = financeBundle.paragraphs[0].sentences[0].targets.find(
      (t) => t.lemma === "tail"
    );
    expect(tailTarget?.scaffoldTier).toBe(3);

    // 2. recordLookup triggers Lapse/Again (S < 2.0, tier=0, lapses++)
    const prevAnt = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "anticipate");
    expect(prevAnt?.scaffold_tier).toBe(2);

    await useAppStore.getState().recordLookup("en", "anticipate", "anticipated");
    const afterLookup = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "anticipate");
    expect(afterLookup?.lapses).toBe((prevAnt?.lapses ?? 0) + 1);
    expect(afterLookup?.fsrs_stability).toBeLessThan(2.0);
    expect(afterLookup?.scaffold_tier).toBe(0);

    // 3. recordParagraphPass rewards only unclicked Tier 1/2 targets ("pare" is Tier 1, not looked up)
    const p2Targets = financeBundle.paragraphs[1].sentences[0].targets;
    await useAppStore
      .getState()
      .recordParagraphPass(SEED_ARTICLES[0].id, "p2", p2Targets);
    const afterPassPare = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "pare");
    expect(afterPassPare!.fsrs_stability).toBeGreaterThan(4.8);
    expect(afterPassPare!.scaffold_tier).toBe(2);

    // Outbox recorded all three events
    expect(useAppStore.getState().pendingOutboxCount).toBe(3);
  });

  it("wires NativeAudioBridge onDoubleTapFlag to flagMoment + article pinning and produces valid base64 memos", async () => {
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().initializeApp();

    const targetArticleId = SEED_ARTICLES[0].id;
    expect(
      useAppStore.getState().articles.find((a) => a.id === targetArticleId)?.is_pinned
    ).toBe(false);

    nativeAudioBridge.emitSimulatedDoubleTapFlag({
      articleId: targetArticleId,
      paragraphId: "",
      currentPositionSec: 30,
      timestampMs: Date.now(),
    });

    // Wait a microtask tick for async flagMoment
    await vi.waitFor(() => {
      const s = useAppStore.getState();
      expect(s.commuteFlags.length).toBeGreaterThan(1);
    });

    const state = useAppStore.getState();
    const pinnedArticle = state.articles.find((a) => a.id === targetArticleId);
    expect(pinnedArticle?.is_pinned).toBe(true);
    expect(pinnedArticle?.expires_at).toBeNull();
    // Resolved paragraphId from positionSec=30 -> p2 (24..48)
    expect(state.commuteFlags[0].paragraph_id).toBe("p2");

    // Voice memo fallback produces valid ASCII base64
    await state.startVoiceMemo("test-flag-1");
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    const flag = await useAppStore.getState().stopVoiceMemoAndFlag({
      articleId: targetArticleId,
      paragraphId: "p1",
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(flag.voice_memo_transcript).toBe("[语音备忘待转写]");
    const outboxFlags = useAppStore
      .getState()
      .outbox.filter((e) => e.type === "commute_flag");
    const lastMemoB64 =
      outboxFlags[outboxFlags.length - 1]?.type === "commute_flag"
        ? outboxFlags[outboxFlags.length - 1].payload.voice_memo_base64
        : "";
    expect(lastMemoB64).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it("provides exact 92-kana, 24-DE-phoneme catalogs and accurate charRange spans in seed bundles", () => {
    expect(KANA_92_CATALOG).toHaveLength(92);
    expect(new Set(KANA_92_CATALOG).size).toBe(92);
    expect(DE_PHONEMES_24_CATALOG).toHaveLength(24);

    for (const bundle of Object.values(SEED_BUNDLES_BY_ID)) {
      for (const p of bundle.paragraphs) {
        for (const s of p.sentences) {
          for (const t of s.targets) {
            const [start, end] = t.charRange;
            expect(end).toBeGreaterThan(start);
            expect(s.rawText.slice(start, end).length).toBeGreaterThan(0);
            expect([0, 2]).toContain(t.mcqChoices.length);
          }
        }
      }
    }

    // Verify German satzklammerArc and Japanese activatedKana & transfer_audit consistency
    const finBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id];
    const deAtomic = finBundle.triLingualRelayAttach?.deAtomic;
    expect(deAtomic?.satzklammerArc).not.toBeNull();
    const [auxStart, auxEnd] = deAtomic!.satzklammerArc!.auxRange;
    const [verbStart, verbEnd] = deAtomic!.satzklammerArc!.verbEndRange;
    expect(deAtomic!.headline.slice(auxStart, auxEnd)).toBe("sind");
    expect(deAtomic!.headline.slice(verbStart, verbEnd)).toBe("gestiegen");

    const jaAtomic = finBundle.triLingualRelayAttach?.jaAtomic;
    for (const kana of jaAtomic?.activatedKana ?? []) {
      expect(KANA_92_CATALOG).toContain(kana);
    }

    expect(SEED_DASHBOARD_METRICS.transfer_audit).toEqual(
      computeTransferAudit(SEED_LEXICAL_LEDGER)
    );
  });

  it("scopes lookedUpKeysInPass per article/paragraph so a lookup in one article does not block another", async () => {
    const store = useAppStore.getState();
    const artA = SEED_ARTICLES[0].id;
    const artB = SEED_ARTICLES[1].id;

    // Look up "incur" scoped to artA:p1 (even if a target snapshot in artB has scaffoldTier=1)
    const artBTargets = structuredClone(
      store.bundlesById[artB].paragraphs[0].sentences[0].targets
    );
    expect(artBTargets[0].lemma).toBe("incur");
    expect(artBTargets[0].scaffoldTier).toBe(1);

    await store.selectArticle(artA);
    await useAppStore
      .getState()
      .recordLookup("en", "incur", "incurs", { articleId: artA, pid: "p1" });

    expect(
      useAppStore.getState().lookedUpKeysInPass[`${artA}:p1:en:incur`]
    ).toBe(true);

    const stabAfterLookup = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "incur")!
      .fsrs_stability;

    // Passing artB:p1 without switching articles is NOT blocked by artA:p1 lookup
    await useAppStore.getState().recordParagraphPass(artB, "p1", artBTargets);
    const stabAfterArtBPass = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "incur")!
      .fsrs_stability;
    expect(stabAfterArtBPass).toBeGreaterThan(stabAfterLookup);

    // Passing artA:p1 IS blocked by artA:p1 lookup, and clears the key after the pass
    await useAppStore.getState().recordParagraphPass(artA, "p1", artBTargets);
    const stabAfterArtAPass = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "incur")!
      .fsrs_stability;
    expect(stabAfterArtAPass).toBe(stabAfterArtBPass);
    expect(
      useAppStore.getState().lookedUpKeysInPass[`${artA}:p1:en:incur`]
    ).toBeUndefined();

    // selectArticle also clears any pending lookedUpKeysInPass entries
    await useAppStore.getState().recordLookup("en", "pare", "pared");
    expect(Object.keys(useAppStore.getState().lookedUpKeysInPass).length).toBe(1);
    await useAppStore.getState().selectArticle(artB);
    expect(useAppStore.getState().lookedUpKeysInPass).toEqual({});
  });
});
