import {
  DEFAULT_USER_ID,
  type CommuteFlagRow,
  type ContextualNote,
  type CoreLang,
  type DossierPurifyRequest,
  type DossierRow,
  type ErrorCategoryTag,
  type FsrsRating,
  type LexicalLedgerRow,
  type OutboxEvent,
  type ScaffoldTier,
  type StudyArticleRow,
  type StudyBundle,
  type StudyTarget,
  type ThesisCardRow,
  type TrackARequest,
  type TrackBRequest,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import { lookupWordDefinition } from "@/lib/localArticleParser";
import {
  analyzeTrackACascade,
  analyzeTrackBCascade,
} from "@/lib/localStudyAnalyzer";
import { exportDossierMarkdown as exportDossierMarkdownLib } from "@/lib/markdownExporter";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  deterministicFlagId,
  enqueueOutboxEvent,
  enqueueStatusPatch,
  getOutboxEventId,
  getStorageTelemetry,
  isPermanentClientError,
  listOutboxEvents,
  removePendingStatusPatch,
  updateLocalArticleMeta,
} from "@/lib/offlineMagazine";
import {
  SEED_COMMUTE_FLAGS,
  SEED_DASHBOARD_METRICS,
  SEED_DOSSIERS,
  SEED_LEXICAL_LEDGER,
  SEED_THESIS_CARDS,
} from "@/lib/seedData";
import {
  isSupabaseConfigured,
  syncKanaPhonicsToSupabase,
  updateArticleStatusInSupabase,
  updateCommuteFlagStatusInSupabase,
  uploadMobileMemoToSupabaseSync,
  upsertCommuteFlagToSupabase,
  upsertDossierToSupabase,
  upsertLexicalRowToSupabase,
  upsertThesisCardToSupabase,
  USER_ID,
} from "@/lib/supabase";
import {
  applyOptimisticLexicalUpdate,
  buildDynamicMetricsFromSlice,
  findSentenceInBundle,
  makeUuid,
  resolveWordContextLocal,
  updateBundleTargetsForLemma,
  type AddWordToLexicalLedgerParams,
  type LookupWordInContextOptions,
  type ResolvedWordContext,
  type SliceContext,
  type StoreGet,
  type StoreSet,
  type StudySlice,
  type TrackBThreadItem,
} from "./types";

export function createStudySlice(
  set: StoreSet,
  get: StoreGet,
  ctx: SliceContext
): StudySlice {
  return {
    lexicalLedger: [...SEED_LEXICAL_LEDGER],
    lookedUpKeysInPass: {},
    commuteFlags: [...SEED_COMMUTE_FLAGS],
    trackAResults: {},
    trackBThreads: {},
    dossiers: [...SEED_DOSSIERS],
    thesisCards: [...SEED_THESIS_CARDS],
    dashboardMetrics: structuredClone(SEED_DASHBOARD_METRICS),
    unlockedKana: [...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_kana],
    unlockedPhonemes: [
      ...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_phonemes,
    ],

    lookupAnyWord: async (rawWord: string, lang: CoreLang) => {
      const state = get();
      return lookupWordDefinition(rawWord, lang, state.lexicalLedger, {
        isOffline: state.isOfflineSimulated,
      });
    },

    lookupWordInContext: async (
      articleId: string,
      sentenceId: string,
      surface: string,
      options?: LookupWordInContextOptions
    ): Promise<ResolvedWordContext> => {
      const state = get();
      const bundle = state.bundlesById[articleId] ?? state.activeBundle ?? null;
      const local = resolveWordContextLocal(
        bundle,
        sentenceId,
        surface,
        options?.lemma
      );

      if (local.contextMeaningZh && !options?.forceRemote) {
        return local;
      }

      if (state.isOfflineSimulated || !isWorkerReachableConfigured()) {
        return local;
      }

      let paragraphId = options?.paragraphId;
      let sentenceText: string | undefined;
      if (bundle) {
        for (const para of bundle.paragraphs) {
          const hit = para.sentences.find((s) => s.sid === sentenceId);
          if (hit) {
            paragraphId = paragraphId ?? para.pid;
            sentenceText = hit.rawText;
            break;
          }
        }
      }

      try {
        const res = await api.lookupWordInContext(articleId, {
          user_id: USER_ID,
          surface: local.surface || surface,
          lemma: options?.lemma ?? local.lemma,
          paragraphId: paragraphId ?? null,
          sentenceId,
          sentenceText: sentenceText ?? null,
          phraseContext: options?.phraseContext ?? null,
        });

        const mergedBaseMeanings =
          Array.isArray(res.baseMeanings) && res.baseMeanings.length > 0
            ? res.baseMeanings
            : local.baseMeanings;
        const resolvedLemma = res.lemma?.trim() || local.lemma;
        const resolvedSurface = res.surface?.trim() || local.surface;
        const isPhrase =
          local.isPhrase ||
          resolvedSurface.includes(" ") ||
          resolvedLemma.includes(" ");

        const newNote: ContextualNote = {
          id: `ctx_${sentenceId}_${resolvedLemma.toLowerCase().replace(/\s+/g, "_")}`,
          surface: resolvedSurface,
          lemma: resolvedLemma,
          isPhrase,
          pos: res.pos ?? local.pos ?? null,
          ipaOrReading: res.ipaOrReading ?? local.ipaOrReading ?? null,
          contextMeaningZh: res.contextMeaningZh,
          baseMeaningContrastZh: res.baseMeaningContrastZh ?? null,
          nuanceBridgeZh: res.nuanceBridgeZh ?? null,
          grammarRoleZh: res.grammarRoleZh ?? null,
          collocation: res.collocation ?? null,
          occurrencePids: local.occurrencePids,
          isHighlightTarget: false,
          isEphemeral: local.isEphemeral ?? false,
        };

        if (bundle && state.bundlesById[articleId]) {
          set((prev) => {
            const curBundle = prev.bundlesById[articleId];
            if (!curBundle) return prev;
            let touched = false;
            const nextBundle: StudyBundle = {
              ...curBundle,
              paragraphs: curBundle.paragraphs.map((para) => ({
                ...para,
                sentences: para.sentences.map((sent) => {
                  if (sent.sid !== sentenceId) return sent;
                  touched = true;
                  const existingNotes = Array.isArray(sent.contextualNotes)
                    ? sent.contextualNotes
                    : [];
                  const filtered = existingNotes.filter(
                    (n) =>
                      n.id !== newNote.id &&
                      !(
                        n.lemma.toLowerCase() === newNote.lemma.toLowerCase() &&
                        n.surface.toLowerCase() === newNote.surface.toLowerCase()
                      )
                  );
                  return {
                    ...sent,
                    contextualNotes: [...filtered, newNote],
                  };
                }),
              })),
            };
            if (!touched) return prev;
            const nextBundles = {
              ...prev.bundlesById,
              [articleId]: nextBundle,
            };
            return {
              bundlesById: nextBundles,
              activeBundle:
                prev.activeArticleId === articleId
                  ? nextBundle
                  : prev.activeBundle,
            };
          });
          await ctx.persistCurrentState([articleId]);
        }

        return {
          ...local,
          surface: resolvedSurface,
          lemma: resolvedLemma,
          pos: res.pos ?? local.pos,
          ipaOrReading: res.ipaOrReading ?? local.ipaOrReading,
          contextMeaningZh: res.contextMeaningZh || local.contextMeaningZh,
          baseMeanings: mergedBaseMeanings,
          baseMeaningContrastZh:
            res.baseMeaningContrastZh ?? local.baseMeaningContrastZh,
          nuanceBridgeZh: res.nuanceBridgeZh ?? local.nuanceBridgeZh,
          grammarRoleZh: res.grammarRoleZh ?? local.grammarRoleZh,
          collocation: res.collocation ?? local.collocation,
          isPhrase,
          source: res.source,
          loading: false,
        };
      } catch {
        return local;
      }
    },

    addWordToLexicalLedger: async (params: AddWordToLexicalLedgerParams) => {
      const lemma = params.lemma.trim();
      if (!lemma) return;
      const nowIso = new Date().toISOString();
      const normalized = lemma.toLowerCase();
      const eventId = makeUuid();
      const preferredGloss =
        params.meaningZh?.trim() ||
        params.contextMeaningZh?.trim() ||
        params.baseMeaningZh?.trim() ||
        "";

      let savedRow: LexicalLedgerRow | null = null;
      let changedBundleIds: string[] = [];
      set((prev) => {
        const idx = prev.lexicalLedger.findIndex(
          (row) =>
            row.lang === params.lang &&
            row.lemma.trim().toLowerCase() === normalized
        );

        let nextLedger: LexicalLedgerRow[];
        let newTier: ScaffoldTier = 0;

        if (idx >= 0) {
          const existing = prev.lexicalLedger[idx];
          const surfaceForms =
            params.surfaceForm &&
            !existing.surface_forms.includes(params.surfaceForm)
              ? [...existing.surface_forms, params.surfaceForm]
              : existing.surface_forms;
          const updated: LexicalLedgerRow = {
            ...existing,
            surface_forms: surfaceForms,
            zh_core_gloss: preferredGloss || existing.zh_core_gloss || lemma,
            spoken_counterpart:
              existing.spoken_counterpart ?? params.phonetic?.trim() ?? null,
            context_sentence:
              params.contextSentence !== undefined
                ? params.contextSentence
                : existing.context_sentence ?? null,
            context_translation_zh:
              params.contextTranslationZh !== undefined
                ? params.contextTranslationZh
                : existing.context_translation_zh ?? null,
            context_meaning_zh:
              params.contextMeaningZh !== undefined
                ? params.contextMeaningZh
                : existing.context_meaning_zh ?? null,
            base_meaning_zh:
              params.baseMeaningZh !== undefined
                ? params.baseMeaningZh
                : existing.base_meaning_zh ?? null,
            nuance_bridge_zh:
              params.nuanceBridgeZh !== undefined
                ? params.nuanceBridgeZh
                : existing.nuance_bridge_zh ?? null,
            source_article_id:
              params.sourceArticleId !== undefined
                ? params.sourceArticleId
                : existing.source_article_id ?? null,
            audio_r2_key:
              params.audioR2Key !== undefined
                ? params.audioR2Key
                : existing.audio_r2_key ?? null,
            audio_clip_start_sec:
              params.audioClipStartSec !== undefined
                ? params.audioClipStartSec
                : existing.audio_clip_start_sec ?? null,
            audio_clip_end_sec:
              params.audioClipEndSec !== undefined
                ? params.audioClipEndSec
                : existing.audio_clip_end_sec ?? null,
          };
          savedRow = updated;
          newTier = updated.scaffold_tier;
          nextLedger = prev.lexicalLedger.map((r, i) =>
            i === idx ? updated : r
          );
        } else {
          const created: LexicalLedgerRow = {
            id: makeUuid(),
            user_id: USER_ID || DEFAULT_USER_ID,
            lang: params.lang,
            lemma,
            surface_forms: params.surfaceForm
              ? Array.from(new Set([lemma, params.surfaceForm]))
              : [lemma],
            pos_or_kind: "vocab",
            zh_core_gloss: preferredGloss || lemma,
            spoken_counterpart: params.phonetic?.trim() || null,
            false_friend_note: null,
            scaffold_tier: 0,
            fsrs_state: 1,
            fsrs_stability: 1.0,
            fsrs_difficulty: 5.0,
            reps: 1,
            lapses: 0,
            last_review_at: nowIso,
            next_review_at: new Date(
              Date.now() + 24 * 3600 * 1000
            ).toISOString(),
            fsrs_card_raw: {},
            context_sentence: params.contextSentence ?? null,
            context_translation_zh: params.contextTranslationZh ?? null,
            context_meaning_zh: params.contextMeaningZh ?? null,
            base_meaning_zh: params.baseMeaningZh ?? null,
            nuance_bridge_zh: params.nuanceBridgeZh ?? null,
            source_article_id: params.sourceArticleId ?? null,
            audio_r2_key: params.audioR2Key ?? null,
            audio_clip_start_sec: params.audioClipStartSec ?? null,
            audio_clip_end_sec: params.audioClipEndSec ?? null,
          };
          savedRow = created;
          newTier = 0;
          nextLedger = [created, ...prev.lexicalLedger];
        }

        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          params.lang,
          lemma,
          newTier
        );
        changedBundleIds = Object.keys(nextBundles).filter(
          (aid) => nextBundles[aid] !== prev.bundlesById[aid]
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: nextLedger,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: eventId,
        kind: "lookup",
        lang: params.lang,
        lemma,
        rating: 1,
        surface_form: params.surfaceForm ?? null,
        created_at: nowIso,
        context_sentence: params.contextSentence ?? null,
        context_translation_zh: params.contextTranslationZh ?? null,
        context_meaning_zh: params.contextMeaningZh ?? null,
        base_meaning_zh: params.baseMeaningZh ?? null,
        nuance_bridge_zh: params.nuanceBridgeZh ?? null,
        source_article_id: params.sourceArticleId ?? null,
        audio_r2_key: params.audioR2Key ?? null,
        audio_clip_start_sec: params.audioClipStartSec ?? null,
        audio_clip_end_sec: params.audioClipEndSec ?? null,
      });
      await ctx.persistCurrentState(changedBundleIds);
      if (savedRow && !get().isOfflineSimulated && isSupabaseConfigured()) {
        void upsertLexicalRowToSupabase(savedRow, USER_ID);
      }
      ctx.scheduleBackgroundOutboxFlush();
    },

    recordLookup: async (
      lang: CoreLang,
      lemma: string,
      surfaceForm?: string,
      scope?: { articleId?: string; pid?: string }
    ) => {
      const eventId = makeUuid();
      const nowIso = new Date().toISOString();
      const normalizedLemma = lemma.trim().toLowerCase();
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const effectiveArticleId =
          scope?.articleId ?? prev.activeArticleId ?? "global";
        const effectivePid = scope?.pid ?? "*";
        const key = `${effectiveArticleId}:${effectivePid}:${lang}:${normalizedLemma}`;
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating: 1, isLapse: true, surfaceForm }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          lookedUpKeysInPass: { ...prev.lookedUpKeysInPass, [key]: true },
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: eventId,
        kind: "lookup",
        lang,
        lemma,
        rating: 1,
        surface_form: surfaceForm ?? null,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    recordParagraphPass: async (
      articleId: string,
      pid: string,
      targets: StudyTarget[]
    ) => {
      const state = get();
      const bundle = state.bundlesById[articleId];
      const lang: CoreLang =
        bundle?.lang === "ja" || bundle?.lang === "de" ? bundle.lang : "en";
      const nowIso = new Date().toISOString();

      const seenLemmas = new Set<string>();
      const eligible = targets.filter((t) => {
        if (t.scaffoldTier !== 1 && t.scaffoldTier !== 2) return false;
        const normalizedLemma = t.lemma.trim().toLowerCase();
        if (!normalizedLemma || seenLemmas.has(normalizedLemma)) return false;
        const exactKey = `${articleId}:${pid}:${lang}:${normalizedLemma}`;
        const wildcardKey = `${articleId}:*:${lang}:${normalizedLemma}`;
        if (
          state.lookedUpKeysInPass[exactKey] ||
          state.lookedUpKeysInPass[wildcardKey]
        ) {
          return false;
        }
        seenLemmas.add(normalizedLemma);
        return true;
      });

      const updatedRows: LexicalLedgerRow[] = [];

      for (const target of eligible) {
        set((prev) => {
          const res = applyOptimisticLexicalUpdate(
            prev.lexicalLedger,
            lang,
            target.lemma,
            { rating: 3 }
          );
          updatedRows.push(res.updatedRow);
          const nextBundles = updateBundleTargetsForLemma(
            prev.bundlesById,
            lang,
            target.lemma,
            res.newTier
          );
          return {
            lexicalLedger: res.nextLedger,
            bundlesById: nextBundles,
            activeBundle: prev.activeArticleId
              ? nextBundles[prev.activeArticleId] ?? null
              : null,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              ...prev,
              lexicalLedger: res.nextLedger,
            }),
          };
        });

        await ctx.enqueueFsrsEvent({
          event_id: `${articleId}:${pid}:pass:${target.lemma.trim().toLowerCase()}:${makeUuid()}`,
          kind: "paragraph_pass",
          lang,
          lemma: target.lemma,
          rating: 3,
          created_at: nowIso,
        });
      }

      set((prev) => {
        const nextLookedUp = { ...prev.lookedUpKeysInPass };
        for (const t of targets) {
          const normalizedLemma = t.lemma.trim().toLowerCase();
          delete nextLookedUp[`${articleId}:${pid}:${lang}:${normalizedLemma}`];
          delete nextLookedUp[`${articleId}:*:${lang}:${normalizedLemma}`];
        }
        return { lookedUpKeysInPass: nextLookedUp };
      });

      await ctx.persistCurrentState();
      if (!get().isOfflineSimulated) {
        for (const row of updatedRows) {
          void upsertLexicalRowToSupabase(row, USER_ID);
        }
      }
    },

    answerMcq: async (lang: CoreLang, lemma: string, isCorrect: boolean) => {
      const nowIso = new Date().toISOString();
      const rating: FsrsRating = isCorrect ? 3 : 1;
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: !isCorrect }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "mcq_answer",
        lang,
        lemma,
        rating,
        is_correct: isCorrect,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    recordSelfInfer: async (
      lang: CoreLang,
      lemma: string,
      isCorrect: boolean
    ) => {
      const nowIso = new Date().toISOString();
      const rating: FsrsRating = isCorrect ? 3 : 1;
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: !isCorrect }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: isCorrect ? "self_infer_correct" : "self_infer_wrong",
        lang,
        lemma,
        rating,
        is_correct: isCorrect,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    recordPreTeachSeen: async (lang: CoreLang, lemma: string) => {
      const nowIso = new Date().toISOString();
      await ctx.enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "pre_teach_seen",
        lang,
        lemma,
        same_day_pre_taught: true,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      ctx.scheduleBackgroundOutboxFlush();
    },

    slashMastered: async (lang: CoreLang, lemma: string) => {
      const nowIso = new Date().toISOString();
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { forceTier3Mastered: true }
        );
        updatedRow = res.updatedRow;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          3
        );
        return {
          lexicalLedger: res.nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: res.nextLedger,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "slash_mastered",
        lang,
        lemma,
        rating: 4,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
    },

    reviewLexicalCard: async (
      lang: CoreLang,
      lemma: string,
      rating: FsrsRating,
      opts?: { errorCategoryTag?: ErrorCategoryTag | null }
    ) => {
      const nowIso = new Date().toISOString();
      let updatedRow: LexicalLedgerRow | null = null;

      set((prev) => {
        const res = applyOptimisticLexicalUpdate(
          prev.lexicalLedger,
          lang,
          lemma,
          { rating, isLapse: rating === 1 }
        );
        updatedRow = opts?.errorCategoryTag
          ? { ...res.updatedRow, error_category_tag: opts.errorCategoryTag }
          : res.updatedRow;
        const nextLedger = opts?.errorCategoryTag
          ? res.nextLedger.map((r) =>
              r.id === updatedRow!.id ? updatedRow! : r
            )
          : res.nextLedger;
        const nextBundles = updateBundleTargetsForLemma(
          prev.bundlesById,
          lang,
          lemma,
          res.newTier
        );
        return {
          lexicalLedger: nextLedger,
          bundlesById: nextBundles,
          activeBundle: prev.activeArticleId
            ? nextBundles[prev.activeArticleId] ?? null
            : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            lexicalLedger: nextLedger,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "card_review",
        lang,
        lemma,
        rating,
        error_category_tag: opts?.errorCategoryTag ?? null,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      if (updatedRow && !get().isOfflineSimulated && isSupabaseConfigured()) {
        void upsertLexicalRowToSupabase(updatedRow, USER_ID);
      }
      ctx.scheduleBackgroundOutboxFlush();
    },

    reviewThesisCard: async (thesisCardId: string, rating: FsrsRating) => {
      const nowIso = new Date().toISOString();
      let updatedCard: ThesisCardRow | null = null;

      set((prev) => {
        const nextCards = prev.thesisCards.map((card) => {
          if (card.id !== thesisCardId) return card;
          const mult =
            rating === 1 ? 0.35 : rating === 2 ? 1.3 : rating === 3 ? 2.1 : 3.0;
          const nextStab = Number(
            Math.max(0.8, card.fsrs_stability * mult).toFixed(2)
          );
          const nextReviewAt = new Date(
            Date.now() + nextStab * 24 * 60 * 60 * 1000
          ).toISOString();
          updatedCard = {
            ...card,
            fsrs_stability: nextStab,
            next_review_at: nextReviewAt,
          };
          return updatedCard;
        });
        return {
          thesisCards: nextCards,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            thesisCards: nextCards,
          }),
        };
      });

      await ctx.enqueueFsrsEvent({
        event_id: makeUuid(),
        kind: "thesis_review",
        thesis_card_id: thesisCardId,
        rating,
        created_at: nowIso,
      });
      await ctx.persistCurrentState();
      if (updatedCard && !get().isOfflineSimulated) {
        void upsertThesisCardToSupabase(updatedCard, USER_ID);
      }
    },

    flagMoment: async (params) => {
      await nativeAudioBridge.triggerHapticFlagFeedback();

      const eventId = makeUuid();
      const nowIso = new Date().toISOString();
      const trackHint = params.trackHint ?? "both";
      const optimisticFlag: CommuteFlagRow = {
        id: deterministicFlagId(USER_ID, eventId),
        user_id: USER_ID,
        article_id: params.articleId,
        paragraph_id: params.paragraphId,
        sentence_id: params.sentenceId ?? null,
        selected_text: params.selectedText ?? null,
        audio_sec: params.audioSec ?? get().audioState.positionSec,
        track_hint: trackHint,
        voice_memo_r2_key: null,
        voice_memo_transcript: params.voiceMemoBase64
          ? "[语音备忘待转写]"
          : null,
        prewarmed_blue_card: null,
        prewarmed_gold_card: null,
        inbox_status: "pending",
        created_at: nowIso,
      };

      set((prev) => ({
        commuteFlags: [optimisticFlag, ...prev.commuteFlags],
        articles: prev.articles.map((a) =>
          a.id === params.articleId
            ? { ...a, is_pinned: true, expires_at: null }
            : a
        ),
      }));
      await updateLocalArticleMeta(params.articleId, {
        is_pinned: true,
        expires_at: null,
      }).catch(() => null);

      const enqueueFlag = async (): Promise<void> => {
        const evt: OutboxEvent = {
          id: eventId,
          type: "commute_flag",
          createdAt: nowIso,
          payload: {
            event_id: eventId,
            article_id: params.articleId,
            paragraph_id: params.paragraphId,
            sentence_id: params.sentenceId ?? null,
            selected_text: params.selectedText ?? null,
            audio_sec: params.audioSec ?? get().audioState.positionSec,
            track_hint: trackHint,
            voice_memo_base64: params.voiceMemoBase64 ?? null,
            voice_memo_mime_type: params.voiceMemoMimeType ?? null,
          },
        };
        const res = await enqueueOutboxEvent(evt);
        set({
          outbox: res.events,
          pendingOutboxCount: res.events.length,
        });
      };

      if (get().isOfflineSimulated) {
        await enqueueFlag();
        await ctx.persistCurrentState();
        return optimisticFlag;
      }

      if (isWorkerReachableConfigured()) {
        try {
          const res = await api.createCommuteFlag({
            user_id: USER_ID,
            event_id: eventId,
            article_id: params.articleId,
            paragraph_id: params.paragraphId,
            sentence_id: params.sentenceId ?? null,
            selected_text: params.selectedText ?? null,
            audio_sec: params.audioSec ?? get().audioState.positionSec,
            track_hint: trackHint,
            voice_memo_base64: params.voiceMemoBase64 ?? null,
            voice_memo_mime_type: params.voiceMemoMimeType ?? null,
          });
          set((prev) => ({
            commuteFlags: prev.commuteFlags.map((f) =>
              f.id === optimisticFlag.id ? res.flag : f
            ),
          }));
          await ctx.persistCurrentState();
          return res.flag;
        } catch {
          await enqueueFlag();
          await ctx.persistCurrentState();
          return optimisticFlag;
        }
      }

      let flagToSync = optimisticFlag;
      if (params.voiceMemoBase64) {
        const stagedMemoRef = await uploadMobileMemoToSupabaseSync(
          optimisticFlag.id,
          params.voiceMemoBase64,
          USER_ID,
          params.voiceMemoMimeType
        );
        if (stagedMemoRef) {
          flagToSync = {
            ...optimisticFlag,
            voice_memo_r2_key: stagedMemoRef,
          };
          set((prev) => ({
            commuteFlags: prev.commuteFlags.map((f) =>
              f.id === optimisticFlag.id ? flagToSync : f
            ),
          }));
        }
      }

      const synced = await upsertCommuteFlagToSupabase(flagToSync, USER_ID);
      if (!synced) {
        await enqueueFlag();
      } else {
        void updateArticleStatusInSupabase(
          params.articleId,
          { is_pinned: true },
          USER_ID
        );
      }
      await ctx.persistCurrentState();
      return flagToSync;
    },

    resolveFlag: async (flagId: string) => {
      const nowIso = new Date().toISOString();
      set((prev) => ({
        commuteFlags: prev.commuteFlags.map((f) =>
          f.id === flagId ? { ...f, inbox_status: "resolved" } : f
        ),
      }));
      if (get().isOfflineSimulated) {
        await enqueueStatusPatch({
          userId: USER_ID,
          kind: "flag_status",
          targetId: flagId,
          payload: { inbox_status: "resolved" },
          timestamp: nowIso,
        });
        const telemetry = await getStorageTelemetry();
        set({ storageTelemetry: telemetry });
        await ctx.persistCurrentState();
        return;
      }

      const pendingOutbox = await listOutboxEvents();
      const hasPendingFlagCreation = pendingOutbox.some(
        (e) =>
          e.type === "commute_flag" &&
          deterministicFlagId(USER_ID, getOutboxEventId(e)) === flagId
      );
      if (hasPendingFlagCreation) {
        await enqueueStatusPatch({
          userId: USER_ID,
          kind: "flag_status",
          targetId: flagId,
          payload: { inbox_status: "resolved" },
          timestamp: nowIso,
        });
        const telemetry = await getStorageTelemetry();
        set({ storageTelemetry: telemetry });
        await ctx.persistCurrentState();
        return;
      }

      if (isWorkerReachableConfigured()) {
        try {
          const res = await api.updateCommuteFlagStatus(
            flagId,
            "resolved",
            USER_ID
          );
          await removePendingStatusPatch(USER_ID, "flag_status", flagId);
          set((prev) => ({
            commuteFlags: prev.commuteFlags.map((f) =>
              f.id === flagId ? res.flag : f
            ),
          }));
        } catch (err) {
          if (!isPermanentClientError(err)) {
            await enqueueStatusPatch({
              userId: USER_ID,
              kind: "flag_status",
              targetId: flagId,
              payload: { inbox_status: "resolved" },
              timestamp: nowIso,
            });
          }
        }
      } else {
        const ok = await updateCommuteFlagStatusInSupabase(
          flagId,
          "resolved",
          USER_ID
        );
        if (ok) {
          await removePendingStatusPatch(USER_ID, "flag_status", flagId);
        } else {
          await enqueueStatusPatch({
            userId: USER_ID,
            kind: "flag_status",
            targetId: flagId,
            payload: { inbox_status: "resolved" },
            timestamp: nowIso,
          });
        }
      }

      const telemetry = await getStorageTelemetry();
      set({ storageTelemetry: telemetry });
      await ctx.persistCurrentState();
    },

    retryFlag: async (flagId: string) => {
      set((prev) => ({
        commuteFlags: prev.commuteFlags.map((f) =>
          f.id === flagId
            ? { ...f, inbox_status: "pending", last_error: null }
            : f
        ),
      }));
      if (!get().isOfflineSimulated) {
        if (isWorkerReachableConfigured()) {
          await api
            .updateCommuteFlagStatus(flagId, "pending", USER_ID)
            .catch(() => undefined);
          void api.runFlagPrewarmer(USER_ID).catch(() => undefined);
        } else {
          await updateCommuteFlagStatusInSupabase(
            flagId,
            "pending",
            USER_ID
          ).catch(() => undefined);
        }
      }
      await ctx.persistCurrentState();
    },

    runTrackA: async (req: TrackARequest, cacheKey?: string) => {
      const state = get();
      const key =
        cacheKey || `${req.article_id ?? "global"}:${req.selected_text}`;
      const bundle = req.article_id
        ? state.bundlesById[req.article_id] ?? state.activeBundle
        : state.activeBundle;
      const sentence = findSentenceInBundle(
        bundle,
        req.sentence_id,
        req.selected_text
      );

      const result = await analyzeTrackACascade(req, {
        activeBundle: bundle,
        sentence,
        lexicalLedger: state.lexicalLedger,
        isOffline: state.isOfflineSimulated,
      });

      set((prev) => ({
        trackAResults: { ...prev.trackAResults, [key]: result },
      }));
      await ctx.persistCurrentState();
      return result;
    },

    runTrackB: async (req: TrackBRequest, threadKey?: string) => {
      const state = get();
      const key =
        threadKey ||
        `${req.article_id ?? req.dossier_id ?? "global"}:${req.chip_type ?? "general"}`;
      const bundle = req.article_id
        ? state.bundlesById[req.article_id] ?? state.activeBundle
        : state.activeBundle;

      const response = await analyzeTrackBCascade(req, {
        activeBundle: bundle,
        thesisCards: state.thesisCards,
        isOffline: state.isOfflineSimulated,
      });

      const item: TrackBThreadItem = {
        id: makeUuid(),
        question: req.question,
        chipType: req.chip_type ?? null,
        domain: req.domain,
        createdAt: new Date().toISOString(),
        response,
      };

      set((prev) => ({
        trackBThreads: {
          ...prev.trackBThreads,
          [key]: [...(prev.trackBThreads[key] ?? []), item],
        },
      }));
      await ctx.persistCurrentState();
      return item;
    },

    purifyToDossier: async (req: DossierPurifyRequest) => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.purifyToDossier(req);
          set((prev) => {
            const dossierExists = prev.dossiers.some(
              (d) => d.id === res.dossier.id
            );
            const nextDossiers = dossierExists
              ? prev.dossiers.map((d) =>
                  d.id === res.dossier.id ? res.dossier : d
                )
              : [res.dossier, ...prev.dossiers];
            const nextCards = [res.thesis_card, ...prev.thesisCards];
            return {
              dossiers: nextDossiers,
              thesisCards: nextCards,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                dossiers: nextDossiers,
                thesisCards: nextCards,
              }),
            };
          });
          await ctx.persistCurrentState();
          void upsertDossierToSupabase(res.dossier, USER_ID);
          void upsertThesisCardToSupabase(res.thesis_card, USER_ID);
          return res;
        } catch {
          // Fall through to local + Supabase creation
        }
      }

      const nowIso = new Date().toISOString();
      const slug =
        req.dossier_slug?.trim() ||
        req.core_claim
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 48) ||
        `dossier-${Date.now()}`;
      const existingDossier = get().dossiers.find((d) => d.slug === slug);
      const dossier: DossierRow = existingDossier
        ? { ...existingDossier, updated_at: nowIso }
        : {
            id: makeUuid(),
            user_id: req.user_id ?? USER_ID,
            slug,
            title: req.dossier_title?.trim() || req.core_claim.slice(0, 40),
            domain: req.domain,
            evolving_synthesis: req.core_claim,
            updated_at: nowIso,
          };

      const thesisCard: ThesisCardRow = {
        id: makeUuid(),
        user_id: req.user_id ?? USER_ID,
        dossier_id: dossier.id,
        source_article_id: req.article_id,
        paragraph_anchor: req.paragraph_anchor,
        core_claim: req.core_claim,
        causal_dominoes: req.causal_dominoes,
        counter_steelman: req.counter_steelman ?? null,
        key_foreign_expressions: req.key_foreign_expressions ?? [],
        fsrs_stability: 1.0,
        next_review_at: new Date(Date.now() + 86400 * 1000).toISOString(),
        fsrs_card_raw: {},
        exported_md_at: null,
        created_at: nowIso,
      };

      set((prev) => {
        const nextDossiers = existingDossier
          ? prev.dossiers.map((d) => (d.id === dossier.id ? dossier : d))
          : [dossier, ...prev.dossiers];
        const nextCards = [thesisCard, ...prev.thesisCards];
        return {
          dossiers: nextDossiers,
          thesisCards: nextCards,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            dossiers: nextDossiers,
            thesisCards: nextCards,
          }),
        };
      });

      await ctx.persistCurrentState();
      if (!state.isOfflineSimulated) {
        void upsertDossierToSupabase(dossier, USER_ID).then(() =>
          upsertThesisCardToSupabase(thesisCard, USER_ID)
        );
      }

      return {
        dossier,
        thesis_card: thesisCard,
        lexical_updates: [],
      };
    },

    exportDossierMarkdown: async (dossierId: string) => {
      const state = get();
      const dossier = state.dossiers.find((d) => d.id === dossierId);
      if (!dossier) return null;
      const cards = state.thesisCards.filter((c) => c.dossier_id === dossierId);
      const articlesById: Record<string, StudyArticleRow> = {};
      for (const art of state.articles) {
        articlesById[art.id] = art;
      }

      const result = await exportDossierMarkdownLib(dossier, cards, {
        articlesById,
        userId: USER_ID,
        isOffline: state.isOfflineSimulated || !isWorkerReachableConfigured(),
      });

      set((prev) => ({
        thesisCards: prev.thesisCards.map((c) =>
          c.dossier_id === dossierId
            ? { ...c, exported_md_at: result.exported_md_at }
            : c
        ),
      }));
      await ctx.persistCurrentState();

      return result;
    },

    toggleKana: (kana: string) => {
      let nextKanaOut: string[] = [];
      let nextPhonemesOut: string[] = [];
      set((prev) => {
        const exists = prev.unlockedKana.includes(kana);
        const nextKana = exists
          ? prev.unlockedKana.filter((k) => k !== kana)
          : [...prev.unlockedKana, kana];
        nextKanaOut = nextKana;
        nextPhonemesOut = prev.unlockedPhonemes;
        return {
          unlockedKana: nextKana,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            unlockedKana: nextKana,
          }),
        };
      });
      void ctx.persistCurrentState();
      if (!get().isOfflineSimulated) {
        void syncKanaPhonicsToSupabase(nextKanaOut, nextPhonemesOut, USER_ID);
      }
    },

    togglePhoneme: (phoneme: string) => {
      let nextKanaOut: string[] = [];
      let nextPhonemesOut: string[] = [];
      set((prev) => {
        const exists = prev.unlockedPhonemes.includes(phoneme);
        const nextPhonemes = exists
          ? prev.unlockedPhonemes.filter((p) => p !== phoneme)
          : [...prev.unlockedPhonemes, phoneme];
        nextKanaOut = prev.unlockedKana;
        nextPhonemesOut = nextPhonemes;
        return {
          unlockedPhonemes: nextPhonemes,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            unlockedPhonemes: nextPhonemes,
          }),
        };
      });
      void ctx.persistCurrentState();
      if (!get().isOfflineSimulated) {
        void syncKanaPhonicsToSupabase(nextKanaOut, nextPhonemesOut, USER_ID);
      }
    },

    refreshDashboardMetrics: async () => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const metrics = await api.fetchDashboardMetrics(USER_ID);
          set({
            dashboardMetrics: metrics,
            unlockedKana: metrics.kana_phonics_matrix.unlocked_kana,
            unlockedPhonemes: metrics.kana_phonics_matrix.unlocked_phonemes,
          });
          return;
        } catch {
          // Fall back to local dynamic metrics
        }
      }

      set((prev) => ({
        dashboardMetrics: buildDynamicMetricsFromSlice(prev),
      }));
    },
  };
}
