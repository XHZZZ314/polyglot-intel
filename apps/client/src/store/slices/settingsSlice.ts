import * as api from "@/lib/api";
import { clearPersistedLocalState } from "@/lib/localPersistence";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  SEED_ARTICLES,
  SEED_COMMUTE_FLAGS,
  SEED_DASHBOARD_METRICS,
  SEED_DOSSIERS,
  SEED_LEXICAL_LEDGER,
  SEED_THESIS_CARDS,
} from "@/lib/seedData";
import {
  cloneSeedBundles,
  createDefaultTelemetry,
  type CommuteSubView,
  type DesktopTab,
  type SettingsSlice,
  type SliceContext,
  type StoreSet,
  type ViewModeOverride,
} from "./types";

export function createSettingsSlice(
  set: StoreSet,
  ctx: SliceContext
): SettingsSlice {
  return {
    viewModeOverride: "auto",
    desktopTab: "workbench",
    commuteSubView: "feed",

    setViewModeOverride: (mode: ViewModeOverride) =>
      set({ viewModeOverride: mode }),
    setDesktopTab: (tab: DesktopTab) => set({ desktopTab: tab }),
    setCommuteSubView: (view: CommuteSubView) => set({ commuteSubView: view }),

    resetStoreForTesting: () => {
      ctx.runtime.storeResetEpoch += 1;
      ctx.runtime.loadedAudioArticleId = null;
      ctx.runtime.pendingClearStatePromise = clearPersistedLocalState().catch(
        () => undefined
      );
      void ctx.teardownBridgeListeners();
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
        playbackRate: 1.0,
        ttsNotice: null,
        localVoiceMemos: {},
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
}
