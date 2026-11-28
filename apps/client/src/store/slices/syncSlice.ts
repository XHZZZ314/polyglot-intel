import type { CommuteFlagRow, StudyBundle } from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import {
  isWorkerReachableConfigured,
  probeBestWorkerNode,
} from "@/lib/appSettings";
import { loadPersistedLocalState } from "@/lib/localPersistence";
import {
  flushOutbox as flushOutboxLib,
  flushPendingStatusPatches,
  getStorageTelemetry,
  listOutboxEvents,
  listPendingStatusPatches,
  syncMagazine,
  type FlushOutboxSender,
} from "@/lib/offlineMagazine";
import {
  downloadActiveBundleFromSupabaseSync,
  downloadActiveMediaFromSupabaseSync,
  fetchActiveMagazineFromSupabase,
  fetchCommuteFlagsFromSupabase,
  fetchDossiersFromSupabase,
  fetchLexicalLedgerFromSupabase,
  fetchUserKanaPhonicsFromSupabase,
  fetchWorkerNodesFromSupabase,
  isSupabaseConfigured,
  USER_ID,
} from "@/lib/supabase";
import {
  applyPendingArticlePatches,
  applyPendingFlagPatches,
  buildDynamicMetricsFromSlice,
  createDefaultTelemetry,
  isBuiltInSeedArticleId,
  isBuiltInSeedAssetKey,
  mergeArticlesPreservingLocal,
  mergeById,
  mergeLexicalLedgers,
  type SliceContext,
  type StoreGet,
  type StoreSet,
  type SyncSlice,
  type TrackBThreadItem,
} from "./types";

function hydrateSeedBundleWithV3Fields(
  freshSeed: StudyBundle,
  cached: StudyBundle
): StudyBundle {
  const freshParaMap = new Map(freshSeed.paragraphs.map((p) => [p.pid, p]));
  const mergedParagraphs = cached.paragraphs.map((para) => {
    const freshPara = freshParaMap.get(para.pid);
    if (!freshPara) return para;
    const freshSentMap = new Map(freshPara.sentences.map((s) => [s.sid, s]));
    return {
      ...para,
      sentences: para.sentences.map((sent) => {
        const freshSent = freshSentMap.get(sent.sid);
        if (!freshSent) return sent;
        const freshTargetMap = new Map(
          freshSent.targets.map((t) => [t.lemma.toLowerCase(), t])
        );
        return {
          ...sent,
          plainL2Paraphrase:
            sent.plainL2Paraphrase ?? freshSent.plainL2Paraphrase,
          rhetoricRole: sent.rhetoricRole ?? freshSent.rhetoricRole,
          hedgingNoteZh: sent.hedgingNoteZh ?? freshSent.hedgingNoteZh,
          translationStatus:
            sent.translationStatus ?? freshSent.translationStatus,
          targets: sent.targets.map((t) => {
            const ft = freshTargetMap.get(t.lemma.toLowerCase());
            if (!ft) return t;
            return {
              ...t,
              triageRole: t.triageRole ?? ft.triageRole,
              inferHint: t.inferHint ?? ft.inferHint,
              polysemyWarning: t.polysemyWarning ?? ft.polysemyWarning,
            };
          }),
        };
      }),
    };
  });
  return {
    ...cached,
    aiMeta: cached.aiMeta ?? freshSeed.aiMeta,
    preReadingPrimer: cached.preReadingPrimer ?? freshSeed.preReadingPrimer,
    continuityDiff: cached.continuityDiff ?? freshSeed.continuityDiff,
    postReadingLoop: cached.postReadingLoop ?? freshSeed.postReadingLoop,
    audioChapters: cached.audioChapters ?? freshSeed.audioChapters,
    ephemeralGlossary: cached.ephemeralGlossary ?? freshSeed.ephemeralGlossary,
    coverageSummary: cached.coverageSummary ?? freshSeed.coverageSummary,
    paragraphs: mergedParagraphs,
  };
}

export function createSyncSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: SliceContext
): SyncSlice {
  return {
    outbox: [],
    pendingOutboxCount: 0,
    isOfflineSimulated: false,
    storageTelemetry: createDefaultTelemetry(),

    setOfflineSimulated: (offline: boolean) => {
      api.setApiOfflineSimulated(offline);
      set({ isOfflineSimulated: offline });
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
          ? ctx.buildSupabaseOutboxSender()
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
      await ctx.persistCurrentState();
      return result;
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
            ctx.buildSupabaseStatusPatchSender(),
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
          isSupabaseConfigured() ||
          Boolean(import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim()));

      const result = await syncMagazine(articlesForSync, {
        bundlesById: state.bundlesById,
        fetchBundle: !state.isOfflineSimulated
          ? async (art) => {
              if (isBuiltInSeedArticleId(art.id)) {
                return state.bundlesById[art.id] ?? null;
              }
              if (isWorkerReachableConfigured()) {
                try {
                  return await api.fetchArticleBundle(art.id, USER_ID);
                } catch {
                  // Fall through to polyglot-sync active cache if Worker is temporarily asleep
                }
              }
              if (isSupabaseConfigured()) {
                return downloadActiveBundleFromSupabaseSync(art.id, USER_ID);
              }
              return null;
            }
          : undefined,
        fetchAssetBytes: canFetchRemoteMedia
          ? async (r2Key) => {
              if (isBuiltInSeedAssetKey(r2Key)) {
                return null;
              }
              if (
                isWorkerReachableConfigured() ||
                Boolean(import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim())
              ) {
                try {
                  return await api.fetchMediaBytes(r2Key);
                } catch {
                  // Fall through to polyglot-sync active mirror
                }
              }
              if (isSupabaseConfigured()) {
                const matchedArt = articlesForSync.find(
                  (a) =>
                    a.r2_audio_key === r2Key ||
                    r2Key.includes(`/${a.id}.opus`) ||
                    r2Key.includes(`/${a.id}_primer.opus`)
                );
                if (matchedArt) {
                  const file = r2Key.endsWith("_primer.opus")
                    ? "primer.opus"
                    : r2Key.endsWith(".opus")
                    ? "narration.opus"
                    : `assets/${r2Key.split("/").pop() ?? ""}`;
                  return downloadActiveMediaFromSupabaseSync(
                    matchedArt.id,
                    file,
                    USER_ID
                  );
                }
              }
              return null;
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
      if (ctx.runtime.pendingClearStatePromise) {
        await ctx.runtime.pendingClearStatePromise.catch(() => undefined);
        ctx.runtime.pendingClearStatePromise = null;
      }
      await ctx.ensureBridgeListeners();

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
        const baseBundles: Record<string, StudyBundle> =
          persisted && Object.keys(persisted.bundlesById).length > 0
            ? { ...prev.bundlesById, ...persisted.bundlesById }
            : { ...prev.bundlesById };
        for (const [aid, freshBundle] of Object.entries(prev.bundlesById)) {
          if (isBuiltInSeedArticleId(aid) && baseBundles[aid]) {
            baseBundles[aid] = hydrateSeedBundleWithV3Fields(
              freshBundle,
              baseBundles[aid]
            );
          }
        }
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
        // M4: Silently probe online worker_nodes sorted by priority (Mac mini -> Windows laptop -> cloud)
        if (!isWorkerReachableConfigured() && isSupabaseConfigured()) {
          const nodes = await fetchWorkerNodesFromSupabase(USER_ID).catch(
            () => []
          );
          if (nodes.length > 0) {
            await probeBestWorkerNode(nodes, 2000).catch(() => null);
          }
        }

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
            ctx.buildSupabaseStatusPatchSender(),
            USER_ID
          );
        }

        const [sbArticles, sbLedger, sbFlags, sbDossiers, sbKana] =
          await Promise.all([
            fetchActiveMagazineFromSupabase(USER_ID),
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
          const mergedArticles =
            sbArticles && sbArticles.length > 0
              ? mergeArticlesPreservingLocal(sbArticles, prev.articles)
              : prev.articles;
          const nextArticles = applyPendingArticlePatches(
            mergedArticles,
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
  };
}
