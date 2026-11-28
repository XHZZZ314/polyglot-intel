import type { CommuteFlagRow } from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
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
  fetchCommuteFlagsFromSupabase,
  fetchDossiersFromSupabase,
  fetchLexicalLedgerFromSupabase,
  fetchUserKanaPhonicsFromSupabase,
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
            ctx.buildSupabaseStatusPatchSender(),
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
  };
}
