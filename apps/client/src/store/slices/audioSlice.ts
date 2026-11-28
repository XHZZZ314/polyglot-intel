import type { TtsLang, TtsPreviewRequest } from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import {
  loadLocalVoiceMemo,
  saveLocalVoiceMemo,
  type LocalVoiceMemoRecord,
} from "@/lib/localPersistence";
import {
  FALLBACK_OPUS_MEMO_BASE64,
  nativeAudioBridge,
} from "@/lib/nativeAudioBridge";
import { SEED_ARTICLES, SEED_BUNDLES_BY_ID } from "@/lib/seedData";
import {
  buildTtsPlaybackPlan,
  clampRate,
  formatTtsLangLabel,
  isBuiltInSeedArticleId,
  makeUuid,
  resolveParagraphIdAtSec,
  type AudioSlice,
  type SliceContext,
  type StoreGet,
  type StoreSet,
} from "./types";

export function createAudioSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: SliceContext
): AudioSlice {
  const initialArticleId = SEED_ARTICLES[0]?.id ?? null;

  return {
    audioState: {
      articleId: initialArticleId,
      paragraphId: "p1",
      positionSec: 0,
      isPlaying: false,
      durationSec:
        (initialArticleId &&
          SEED_BUNDLES_BY_ID[initialArticleId]?.audioTrack?.durationSec) ||
        0,
    },
    playbackRate: 1.0,
    ttsNotice: null,
    clearTtsNotice: () => set({ ttsNotice: null }),
    localVoiceMemos: {},
    isRecordingMemo: false,

    playArticleParagraph: async (
      articleId: string,
      pid: string,
      startSec?: number
    ) => {
      await ctx.ensureBridgeListeners();
      const state = get();
      const bundle = state.bundlesById[articleId];
      const article = state.articles.find((a) => a.id === articleId);
      const plan = buildTtsPlaybackPlan(bundle, article, pid, startSec);

      const r2Key = article?.r2_audio_key ?? bundle?.audioTrack?.r2Key ?? null;
      const isSeedArticle = isBuiltInSeedArticleId(articleId);
      const hasRemoteMediaHost =
        Boolean(import.meta.env.VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT?.trim()) ||
        isWorkerReachableConfigured();
      const filePath =
        !isSeedArticle &&
        !plan.forceDirectTts &&
        r2Key &&
        !state.isOfflineSimulated &&
        hasRemoteMediaHost
          ? api.getMediaUrl(r2Key)
          : `seed://${articleId}/${plan.forceDirectTts ? pid : "narration.opus"}`;

      ctx.runtime.loadedAudioArticleId = articleId;

      set({
        audioState: {
          articleId,
          paragraphId: pid,
          positionSec: plan.startSec,
          isPlaying: true,
          durationSec: plan.durationSec,
        },
      });

      await nativeAudioBridge.loadAndPlay({
        articleId,
        paragraphId: pid,
        filePath,
        startSec: plan.startSec,
        title: bundle?.title ?? article?.title,
        lang: plan.lang,
        playbackRate: state.playbackRate,
        ttsSegments: plan.segments,
      });
    },

    pauseAudio: async () => {
      await nativeAudioBridge.pause();
      set((prev) => ({
        audioState: { ...prev.audioState, isPlaying: false },
      }));
    },

    resumeAudio: async () => {
      const state = get();
      const targetArticleId =
        state.audioState.articleId ??
        state.activeArticleId ??
        state.articles[0]?.id ??
        null;

      if (
        targetArticleId &&
        ctx.runtime.loadedAudioArticleId !== targetArticleId
      ) {
        await get().playArticleParagraph(
          targetArticleId,
          state.audioState.paragraphId ?? "p1",
          state.audioState.positionSec
        );
        return;
      }

      await nativeAudioBridge.resume();
      set((prev) => ({
        audioState: { ...prev.audioState, isPlaying: true },
      }));
    },

    seekAudio: async (sec: number) => {
      const clamped = Math.max(0, sec);
      await nativeAudioBridge.seekTo({ positionSec: clamped });
      set((prev) => {
        const bundle = prev.audioState.articleId
          ? prev.bundlesById[prev.audioState.articleId]
          : undefined;
        return {
          audioState: {
            ...prev.audioState,
            positionSec: clamped,
            paragraphId: resolveParagraphIdAtSec(
              bundle,
              clamped,
              prev.audioState.paragraphId ?? "p1"
            ),
          },
        };
      });
    },

    setPlaybackRate: async (rate: number) => {
      const clamped = clampRate(rate);
      set({ playbackRate: clamped });
      await nativeAudioBridge.setPlaybackRate({ rate: clamped });
    },

    speakText: async (text: string, lang: TtsLang, rate?: number) => {
      const res = await nativeAudioBridge.speakText({
        text,
        lang,
        rate: rate ?? get().playbackRate,
      });
      if (!res.spoken && res.reason === "missing_language_data") {
        const label = formatTtsLangLabel(lang);
        set({
          ttsNotice: `系统缺少${label}离线语音包，请在手机「系统设置 → 文字转语音」中下载${label}语音数据。`,
        });
      } else if (!res.spoken && res.reason === "init_failed") {
        set({
          ttsNotice: "语音朗读引擎暂不可用，请检查设备语音设置。",
        });
      }
    },

    stopSpeech: async () => {
      await nativeAudioBridge.stopSpeech();
    },

    playVoiceMemo: async (flagId: string) => {
      let memo: LocalVoiceMemoRecord | null =
        get().localVoiceMemos[flagId] ?? null;
      if (!memo) {
        memo = await loadLocalVoiceMemo(flagId);
        if (memo) {
          set((prev) => ({
            localVoiceMemos: { ...prev.localVoiceMemos, [flagId]: memo! },
          }));
        }
      }
      if (!memo || !memo.base64Data) return false;
      return nativeAudioBridge.playAudioBase64(memo.base64Data, memo.mimeType);
    },

    stopVoiceMemoPlayback: () => {
      nativeAudioBridge.stopAudioBase64();
    },

    startVoiceMemo: async (flagId?: string) => {
      const id = flagId || makeUuid();
      const res = await nativeAudioBridge.startVoiceMemo({
        flagId: id,
        maxDurationSec: 10,
      });
      set({ isRecordingMemo: res.started });
      return res.started;
    },

    stopVoiceMemoAndFlag: async (params) => {
      const memo = await nativeAudioBridge.stopVoiceMemo();
      set({ isRecordingMemo: false });
      const state = get();
      const articleId =
        params.articleId ??
        state.audioState.articleId ??
        state.activeArticleId ??
        SEED_ARTICLES[0].id;
      const paragraphId =
        params.paragraphId ?? state.audioState.paragraphId ?? "p1";

      const createdFlag = await state.flagMoment({
        articleId,
        paragraphId,
        sentenceId: params.sentenceId ?? null,
        selectedText: params.selectedText ?? null,
        audioSec: state.audioState.positionSec,
        trackHint: params.trackHint ?? "both",
        voiceMemoBase64: memo.base64Data,
        voiceMemoMimeType: memo.mimeType || "audio/ogg",
      });

      if (
        memo.base64Data &&
        memo.base64Data !== FALLBACK_OPUS_MEMO_BASE64 &&
        memo.base64Data.length > 32
      ) {
        const record: LocalVoiceMemoRecord = {
          flagId: createdFlag.id,
          articleId,
          base64Data: memo.base64Data,
          mimeType: memo.mimeType || "audio/ogg",
          durationSec: memo.durationSec,
          createdAt: new Date().toISOString(),
        };
        await saveLocalVoiceMemo(record).catch(() => undefined);
        set((prev) => ({
          localVoiceMemos: {
            ...prev.localVoiceMemos,
            [createdFlag.id]: record,
          },
        }));
        await ctx.persistCurrentState();
      }

      return createdFlag;
    },

    previewTts: async (req: TtsPreviewRequest) => {
      if (!get().isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          return await api.postTtsPreview(req);
        } catch {
          // Fall through to stub response
        }
      }
      return {
        mime_type: "audio/ogg",
        audio_base64: FALLBACK_OPUS_MEMO_BASE64,
        duration_sec: Math.max(1.5, Number((req.text.length / 18).toFixed(1))),
      };
    },
  };
}
