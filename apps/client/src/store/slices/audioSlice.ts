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
  type AudioSentenceCue,
} from "@/lib/nativeAudioBridge";
import { SEED_ARTICLES, SEED_BUNDLES_BY_ID } from "@/lib/seedData";
import {
  buildSentenceCues,
  buildTtsPlaybackPlan,
  clampRate,
  formatTtsLangLabel,
  isBuiltInSeedArticleId,
  makeUuid,
  resolveSentenceAndParagraphAtSec,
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
  const initialBundle = initialArticleId
    ? SEED_BUNDLES_BY_ID[initialArticleId]
    : undefined;

  return {
    audioState: {
      articleId: initialArticleId,
      paragraphId: "p1",
      currentSentenceId: initialBundle?.paragraphs[0]?.sentences[0]?.sid ?? null,
      positionSec: 0,
      isPlaying: false,
      durationSec: initialBundle?.audioTrack?.durationSec || 0,
      abLoopActive: false,
      abLoopSentenceId: null,
      abLoopStartSec: null,
      abLoopEndSec: null,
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
      const sentenceCues: AudioSentenceCue[] = plan.forceDirectTts
        ? plan.segments.map((seg) => ({
            sid: seg.sentenceId ?? pid,
            pid: seg.paragraphId,
            startSec: seg.startSec,
            endSec: seg.endSec,
          }))
        : buildSentenceCues(bundle);
      const resolvedStart = plan.forceDirectTts
        ? {
            paragraphId: pid,
            sentenceId: plan.segments[0]?.sentenceId ?? null,
          }
        : resolveSentenceAndParagraphAtSec(bundle, plan.startSec, pid);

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

      const switchedArticle =
        Boolean(state.audioState.articleId) &&
        state.audioState.articleId !== articleId;
      ctx.runtime.loadedAudioArticleId = articleId;

      set((prev) => ({
        audioState: {
          articleId,
          paragraphId: pid,
          currentSentenceId: resolvedStart.sentenceId,
          positionSec: plan.startSec,
          isPlaying: true,
          durationSec: plan.durationSec,
          abLoopActive: switchedArticle
            ? false
            : prev.audioState.abLoopActive ?? false,
          abLoopSentenceId: switchedArticle
            ? null
            : prev.audioState.abLoopSentenceId ?? null,
          abLoopStartSec: switchedArticle
            ? null
            : prev.audioState.abLoopStartSec ?? null,
          abLoopEndSec: switchedArticle
            ? null
            : prev.audioState.abLoopEndSec ?? null,
        },
      }));

      await nativeAudioBridge.loadAndPlay({
        articleId,
        paragraphId: pid,
        filePath,
        startSec: plan.startSec,
        title: bundle?.title ?? article?.title,
        lang: plan.lang,
        playbackRate: state.playbackRate,
        ttsSegments: plan.segments,
        sentenceCues,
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
        const resolved = resolveSentenceAndParagraphAtSec(
          bundle,
          clamped,
          prev.audioState.paragraphId ?? "p1"
        );
        return {
          audioState: {
            ...prev.audioState,
            positionSec: clamped,
            paragraphId: resolved.paragraphId,
            currentSentenceId: resolved.sentenceId,
          },
        };
      });
    },

    toggleSentenceAbLoop: async (sentenceId: string) => {
      const state = get();
      if (
        state.audioState.abLoopActive &&
        state.audioState.abLoopSentenceId === sentenceId
      ) {
        await get().clearAbLoop();
        return;
      }

      const candidateArticleIds = [
        state.activeArticleId,
        state.audioState.articleId,
      ].filter((id): id is string => Boolean(id));

      let foundArticleId: string | null = null;
      let foundPid: string | null = null;
      let startSec = 0;
      let endSec = 0;

      for (const aid of candidateArticleIds) {
        const bundle = state.bundlesById[aid];
        if (!bundle) continue;
        for (const para of bundle.paragraphs) {
          const sent = para.sentences.find((s) => s.sid === sentenceId);
          if (sent) {
            foundArticleId = aid;
            foundPid = para.pid;
            startSec = Number.isFinite(sent.audioStartSec)
              ? Math.max(0, sent.audioStartSec)
              : Math.max(0, para.audioStartSec ?? 0);
            const rawEnd = Number.isFinite(sent.audioEndSec)
              ? sent.audioEndSec
              : para.audioEndSec ?? startSec + 1;
            endSec = rawEnd > startSec + 0.06 ? rawEnd : startSec + 1.0;
            break;
          }
        }
        if (foundArticleId) break;
      }

      if (!foundArticleId || !foundPid) {
        return;
      }

      await ctx.ensureBridgeListeners();
      if (ctx.runtime.loadedAudioArticleId !== foundArticleId) {
        await get().playArticleParagraph(foundArticleId, foundPid, startSec);
      }

      await nativeAudioBridge.setAbLoop({ startSec, endSec });
      set((prev) => ({
        audioState: {
          ...prev.audioState,
          articleId: foundArticleId,
          paragraphId: foundPid,
          currentSentenceId: sentenceId,
          abLoopActive: true,
          abLoopSentenceId: sentenceId,
          abLoopStartSec: startSec,
          abLoopEndSec: endSec,
        },
      }));
    },

    clearAbLoop: async () => {
      await nativeAudioBridge.clearAbLoop();
      set((prev) => ({
        audioState: {
          ...prev.audioState,
          abLoopActive: false,
          abLoopSentenceId: null,
          abLoopStartSec: null,
          abLoopEndSec: null,
        },
      }));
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
