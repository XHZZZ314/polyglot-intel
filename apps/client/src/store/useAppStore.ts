import { create } from "zustand";
import { createAudioSlice } from "./slices/audioSlice";
import { createReaderSlice } from "./slices/readerSlice";
import { createSettingsSlice } from "./slices/settingsSlice";
import { createStudySlice } from "./slices/studySlice";
import { createSyncSlice } from "./slices/syncSlice";
import {
  buildSentenceCues,
  createSliceContext,
  resolveSentenceAndParagraphAtSec,
  resolveWordContextLocal,
  stabilityToScaffoldTier,
  type AddWordToLexicalLedgerParams,
  type AppState,
  type AudioPlaybackState,
  type CommuteSubView,
  type DesktopTab,
  type IngestArticleResult,
  type IngestPdfOptions,
  type LangCode,
  type LookupWordInContextOptions,
  type QueueArticleForPcInput,
  type QueueArticleForPcResult,
  type ResolvedWordContext,
  type StoreRuntime,
  type TrackBThreadItem,
  type ViewModeOverride,
} from "./slices/types";

export {
  buildSentenceCues,
  resolveSentenceAndParagraphAtSec,
  resolveWordContextLocal,
  stabilityToScaffoldTier,
  type AddWordToLexicalLedgerParams,
  type AppState,
  type AudioPlaybackState,
  type CommuteSubView,
  type DesktopTab,
  type IngestArticleResult,
  type IngestPdfOptions,
  type LangCode,
  type LookupWordInContextOptions,
  type QueueArticleForPcInput,
  type QueueArticleForPcResult,
  type ResolvedWordContext,
  type TrackBThreadItem,
  type ViewModeOverride,
};

const sharedRuntime: StoreRuntime = {
  bridgeCleanupFns: [],
  bridgeListenersInitialized: false,
  onlineListenerCleanup: null,
  loadedAudioArticleId: null,
  storeResetEpoch: 0,
  pendingClearStatePromise: null,
  bundleSyncedAtById: {},
  startupSyncTimer: null,
  outboxFlushTimer: null,
};

export const useAppStore = create<AppState>((set, get) => {
  const ctx = createSliceContext(set, get, sharedRuntime);
  return {
    ...createReaderSlice(set, get, ctx),
    ...createAudioSlice(set, get, ctx),
    ...createStudySlice(set, get, ctx),
    ...createSyncSlice(set, get, ctx),
    ...createSettingsSlice(set, ctx),
  };
});
