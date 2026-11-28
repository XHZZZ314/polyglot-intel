import type {
  CoreLang,
  IngestBookmarkletRequest,
  IngestUrlRequest,
  ReadStatus,
  StudyArticleRow,
  StudyBundle,
} from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";
import {
  buildQueuedCaptureArticleAndBundle,
  extractTextFromPdf,
  fetchAndExtractWebArticle,
  parseLocalArticleToBundle,
  pullLiveRssArticles,
  translateTextOnline,
} from "@/lib/localArticleParser";
import {
  enqueueStatusPatch,
  flushPendingStatusPatches,
  getStorageTelemetry,
  isPermanentClientError,
  isRemoteBundleNewer,
  listPendingStatusPatches,
  readLocalArticleMeta,
  readLocalBundle,
  removePendingStatusPatch,
  updateLocalArticleMeta,
  writeLocalArticleMeta,
  writeLocalBundle,
} from "@/lib/offlineMagazine";
import { SEED_ARTICLES } from "@/lib/seedData";
import {
  downloadActiveBundleFromSupabaseSync,
  fetchActiveMagazineFromSupabase,
  isSupabaseConfigured,
  updateArticleStatusInSupabase,
  uploadMobileBundleToSupabaseSync,
  upsertArticleToSupabase,
  USER_ID,
} from "@/lib/supabase";
import {
  applyPendingArticlePatches,
  buildDynamicMetricsFromSlice,
  cloneSeedBundles,
  isBuiltInSeedArticleId,
  isPlaceholderTranslation,
  mergeArticlesPreservingLocal,
  type IngestArticleResult,
  type IngestPdfOptions,
  type QueueArticleForPcInput,
  type QueueArticleForPcResult,
  type ReaderSlice,
  type SliceContext,
  type StoreGet,
  type StoreSet,
} from "./types";

export function createReaderSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: SliceContext
): ReaderSlice {
  const initialBundles = cloneSeedBundles();
  const initialArticleId = SEED_ARTICLES[0]?.id ?? null;

  return {
    articles: [...SEED_ARTICLES],
    activeArticleId: initialArticleId,
    bundlesById: initialBundles,
    activeBundle: initialArticleId ? initialBundles[initialArticleId] ?? null : null,

    selectArticle: async (id: string) => {
      const state = get();
      const article = state.articles.find((a) => a.id === id);
      const isSeed = isBuiltInSeedArticleId(id);
      let bundle: StudyBundle | null = state.bundlesById[id] ?? null;

      // Fast synchronous path: bundle is already in memory and not stale vs article.bundle_updated_at
      const hasFreshInMemoryBundle =
        Boolean(bundle) &&
        (isSeed ||
          !article?.bundle_updated_at ||
          !isRemoteBundleNewer(
            article.bundle_updated_at,
            ctx.runtime.bundleSyncedAtById[id]
          ));
      if (hasFreshInMemoryBundle) {
        set((prev) => ({
          activeArticleId: id,
          activeBundle: prev.bundlesById[id] ?? bundle,
          lookedUpKeysInPass:
            prev.activeArticleId !== id ? {} : prev.lookedUpKeysInPass,
        }));
        return;
      }

      const localMeta = await readLocalArticleMeta(id).catch(() => null);
      const knownLocalTs =
        ctx.runtime.bundleSyncedAtById[id] ??
        localMeta?.bundle_updated_at ??
        null;
      const isInMemoryStale =
        !isSeed &&
        isRemoteBundleNewer(article?.bundle_updated_at, knownLocalTs);
      const isDiskStale =
        !isSeed &&
        isRemoteBundleNewer(
          article?.bundle_updated_at,
          localMeta?.bundle_updated_at
        );

      let fallbackBundle: StudyBundle | null = bundle;
      let cachedOnDisk = Boolean(state.cachedBundleIds[id]);
      let resolvedRemote = false;

      if (!bundle || isInMemoryStale) {
        // 1. Offline magazine disk shard (`magazine/{id}/bundle.v1.json`)
        const diskBundle = await readLocalBundle(id).catch(() => null);
        if (diskBundle) {
          cachedOnDisk = true;
          fallbackBundle = fallbackBundle ?? diskBundle;
          if (!isDiskStale || state.isOfflineSimulated) {
            bundle = diskBundle;
            if (localMeta?.bundle_updated_at) {
              ctx.runtime.bundleSyncedAtById[id] = localMeta.bundle_updated_at;
            }
          } else {
            bundle = null;
          }
        } else if (isInMemoryStale) {
          bundle = null;
        }

        // 2. Direct Worker API (if reachable & configured)
        if (
          !bundle &&
          !state.isOfflineSimulated &&
          isWorkerReachableConfigured()
        ) {
          try {
            bundle = await api.fetchArticleBundle(id, USER_ID);
            resolvedRemote = Boolean(bundle);
          } catch {
            bundle = null;
          }
        }

        // 3. Supabase `polyglot-sync` active cache (when Supabase is configured)
        if (!bundle && !state.isOfflineSimulated && isSupabaseConfigured()) {
          try {
            bundle = await downloadActiveBundleFromSupabaseSync(id, USER_ID);
            resolvedRemote = Boolean(bundle);
          } catch {
            bundle = null;
          }
        }

        if (bundle && resolvedRemote) {
          const syncedAt =
            article?.bundle_updated_at ?? new Date().toISOString();
          await writeLocalBundle(id, bundle).catch(() => undefined);
          cachedOnDisk = true;
          ctx.runtime.bundleSyncedAtById[id] = syncedAt;
          if (localMeta) {
            await updateLocalArticleMeta(id, {
              bundle_updated_at: syncedAt,
            }).catch(() => undefined);
          } else if (article) {
            await writeLocalArticleMeta(id, {
              ...article,
              synced_at: new Date().toISOString(),
              bundle_updated_at: syncedAt,
            }).catch(() => undefined);
          }
        } else if (!bundle && fallbackBundle) {
          // Retain stale local bundle rather than blanking the reader on transient network failure
          bundle = fallbackBundle;
        }
      }

      set((prev) => {
        const nextBundles = bundle
          ? { ...prev.bundlesById, [id]: bundle }
          : prev.bundlesById;
        const nextCachedBundleIds = cachedOnDisk
          ? { ...prev.cachedBundleIds, [id]: true }
          : prev.cachedBundleIds;
        return {
          activeArticleId: id,
          bundlesById: nextBundles,
          activeBundle: nextBundles[id] ?? null,
          cachedBundleIds: nextCachedBundleIds,
          lookedUpKeysInPass:
            prev.activeArticleId !== id ? {} : prev.lookedUpKeysInPass,
        };
      });
    },

    refreshArticles: async () => {
      if (get().isOfflineSimulated) return;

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

      let remoteArticles: StudyArticleRow[] | null = null;
      if (isWorkerReachableConfigured()) {
        try {
          const res = await api.fetchArticles({ userId: USER_ID });
          remoteArticles = res.articles;
        } catch {
          remoteArticles = await fetchActiveMagazineFromSupabase(USER_ID);
        }
      } else {
        remoteArticles = await fetchActiveMagazineFromSupabase(USER_ID);
      }

      if (remoteArticles && remoteArticles.length > 0) {
        const remainingPatches = await listPendingStatusPatches(
          undefined,
          USER_ID
        );
        const mergedWithLocal = mergeArticlesPreservingLocal(
          remoteArticles,
          get().articles
        );
        const mergedArticles = applyPendingArticlePatches(
          mergedWithLocal,
          remainingPatches
        );

        const currentBundles = { ...get().bundlesById };
        const updatedIds: string[] = [];
        if (isWorkerReachableConfigured()) {
          for (const art of mergedArticles) {
            const isStale =
              !isBuiltInSeedArticleId(art.id) &&
              isRemoteBundleNewer(
                art.bundle_updated_at,
                ctx.runtime.bundleSyncedAtById[art.id]
              );
            if (!currentBundles[art.id] || isStale) {
              try {
                currentBundles[art.id] = await api.fetchArticleBundle(
                  art.id,
                  USER_ID
                );
                updatedIds.push(art.id);
                if (art.bundle_updated_at) {
                  ctx.runtime.bundleSyncedAtById[art.id] =
                    art.bundle_updated_at;
                }
              } catch {
                // Skip unreachable individual bundle
              }
            }
          }
        }

        const activeId = get().activeArticleId ?? mergedArticles[0]?.id ?? null;
        set((prev) => ({
          articles: mergedArticles,
          bundlesById: currentBundles,
          activeArticleId: activeId,
          activeBundle: activeId ? currentBundles[activeId] ?? null : null,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: mergedArticles,
          }),
        }));
        await ctx.persistCurrentState(updatedIds);
      }

      await get().syncOfflineMagazine();
    },

    ingestUrl: async (req: IngestUrlRequest): Promise<IngestArticleResult> => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.ingestUrl(req);
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await ctx.persistCurrentState([res.article.id]);
          void upsertArticleToSupabase(res.article, USER_ID);
          return res;
        } catch {
          // Fall through to client-side direct extractor
        }
      }

      if (!state.isOfflineSimulated) {
        const extracted = await fetchAndExtractWebArticle(req.url);
        if (extracted.ok && extracted.text.trim().length > 0) {
          const parsed = parseLocalArticleToBundle({
            userId: req.user_id ?? USER_ID,
            title: req.title?.trim() || extracted.title,
            rawText: extracted.text,
            originalUrl: req.url,
            publisher: extracted.sourceName,
            lang: req.lang ?? extracted.lang,
            domain: req.domain ?? extracted.domain,
            ingestOrigin: "manual_url",
            isPinned: req.is_pinned ?? true,
            lexicalLedger: get().lexicalLedger,
          });

          set((prev) => {
            const nextArticles = [
              parsed.article,
              ...prev.articles.filter((a) => a.id !== parsed.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [parsed.article.id]: parsed.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: parsed.article.id,
              activeBundle: parsed.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await ctx.persistCurrentState([parsed.article.id]);
          void upsertArticleToSupabase(parsed.article, USER_ID);
          return parsed;
        }

        const warning =
          extracted.error ||
          "该网页受付费墙或访问限制，暂无法直接抓取正文，建议使用「粘贴正文」导入全文。";
        const fallbackParsed = parseLocalArticleToBundle({
          userId: req.user_id ?? USER_ID,
          title:
            req.title?.trim() || extracted.title || `已保存链接：${req.url}`,
          rawText: warning,
          originalUrl: req.url,
          publisher: extracted.sourceName || "手动导入",
          lang: req.lang ?? extracted.lang ?? "en",
          domain: req.domain ?? extracted.domain ?? "finance",
          ingestOrigin: "manual_url",
          isPinned: req.is_pinned ?? true,
          lexicalLedger: get().lexicalLedger,
        });
        set((prev) => {
          const nextArticles = [fallbackParsed.article, ...prev.articles];
          const nextBundles = {
            ...prev.bundlesById,
            [fallbackParsed.article.id]: fallbackParsed.bundle,
          };
          return {
            articles: nextArticles,
            bundlesById: nextBundles,
            activeArticleId: fallbackParsed.article.id,
            activeBundle: fallbackParsed.bundle,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              ...prev,
              articles: nextArticles,
            }),
          };
        });
        await ctx.persistCurrentState([fallbackParsed.article.id]);
        void upsertArticleToSupabase(fallbackParsed.article, USER_ID);
        return { ...fallbackParsed, fetchWarning: warning };
      }

      const warning =
        "当前处于离线模式，已先保存原文链接；如需立即精读，请切换「粘贴正文」导入全文。";
      const offlineParsed = parseLocalArticleToBundle({
        userId: req.user_id ?? USER_ID,
        title: req.title?.trim() || `离线链接：${req.url}`,
        rawText: warning,
        originalUrl: req.url,
        publisher: "手动导入",
        lang: req.lang ?? "en",
        domain: req.domain ?? "finance",
        ingestOrigin: "manual_url",
        isPinned: req.is_pinned ?? true,
        lexicalLedger: get().lexicalLedger,
      });

      set((prev) => {
        const nextArticles = [offlineParsed.article, ...prev.articles];
        const nextBundles = {
          ...prev.bundlesById,
          [offlineParsed.article.id]: offlineParsed.bundle,
        };
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          activeArticleId: offlineParsed.article.id,
          activeBundle: offlineParsed.bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await ctx.persistCurrentState([offlineParsed.article.id]);
      return { ...offlineParsed, fetchWarning: warning };
    },

    ingestBookmarklet: async (
      req: IngestBookmarkletRequest
    ): Promise<IngestArticleResult> => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.ingestBookmarklet(req);
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await ctx.persistCurrentState([res.article.id]);
          void upsertArticleToSupabase(res.article, USER_ID);
          return res;
        } catch {
          // Fall through to local multi-paragraph parser
        }
      }

      const contentText = req.content_text?.trim() ?? "";
      if (contentText.length > 0) {
        const parsed = parseLocalArticleToBundle({
          userId: req.user_id ?? USER_ID,
          title: req.title?.trim() || undefined,
          rawText: contentText,
          originalUrl: req.url?.trim() || null,
          lang: req.lang ?? "auto",
          domain: req.domain ?? "auto",
          ingestOrigin: "bookmarklet",
          isPinned: true,
          lexicalLedger: get().lexicalLedger,
        });

        set((prev) => {
          const nextArticles = [
            parsed.article,
            ...prev.articles.filter((a) => a.id !== parsed.article.id),
          ];
          const nextBundles = {
            ...prev.bundlesById,
            [parsed.article.id]: parsed.bundle,
          };
          return {
            articles: nextArticles,
            bundlesById: nextBundles,
            activeArticleId: parsed.article.id,
            activeBundle: parsed.bundle,
            dashboardMetrics: buildDynamicMetricsFromSlice({
              ...prev,
              articles: nextArticles,
            }),
          };
        });
        await ctx.persistCurrentState([parsed.article.id]);
        if (!state.isOfflineSimulated) {
          void upsertArticleToSupabase(parsed.article, USER_ID);
        }
        return parsed;
      }

      if (req.url?.trim()) {
        return get().ingestUrl({
          user_id: req.user_id,
          url: req.url.trim(),
          title: req.title ?? "网页剪藏",
          domain: req.domain,
          lang: req.lang,
          is_pinned: true,
        });
      }

      const emptyParsed = parseLocalArticleToBundle({
        userId: req.user_id ?? USER_ID,
        title: req.title?.trim() || "空白粘贴文章",
        rawText: req.title?.trim() || "请粘贴文章正文内容。",
        originalUrl: null,
        lang: req.lang ?? "auto",
        domain: req.domain ?? "finance",
        ingestOrigin: "bookmarklet",
        isPinned: true,
        lexicalLedger: get().lexicalLedger,
      });
      set((prev) => {
        const nextArticles = [emptyParsed.article, ...prev.articles];
        return {
          articles: nextArticles,
          bundlesById: {
            ...prev.bundlesById,
            [emptyParsed.article.id]: emptyParsed.bundle,
          },
          activeArticleId: emptyParsed.article.id,
          activeBundle: emptyParsed.bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await ctx.persistCurrentState([emptyParsed.article.id]);
      return emptyParsed;
    },

    ingestPdf: async (
      file: File | Blob,
      meta?: IngestPdfOptions
    ): Promise<IngestArticleResult> => {
      const state = get();
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = await api.ingestPdf(file, meta);
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          await ctx.persistCurrentState([res.article.id]);
          void upsertArticleToSupabase(res.article, USER_ID);
          return res;
        } catch {
          // Fall through to real client-side PDF text extraction
        }
      }

      const fileName =
        typeof File !== "undefined" && file instanceof File
          ? file.name
          : "uploaded.pdf";
      const extracted = await extractTextFromPdf(file, fileName);
      const explicitTitle = meta?.title?.trim();
      const effectiveTitle =
        explicitTitle || (extracted.ok ? extracted.title : fileName) || fileName;

      const parsed = parseLocalArticleToBundle({
        userId: meta?.user_id ?? USER_ID,
        title: effectiveTitle,
        rawText:
          extracted.ok && extracted.text.trim().length > 0
            ? extracted.text
            : extracted.error ||
              "未能从该 PDF 提取到可选中文字（可能是纯图片扫描件），建议复制文本后使用「粘贴正文」导入。",
        originalUrl: `local-pdf://${fileName}`,
        publisher: extracted.ok
          ? `本地 PDF · 共 ${extracted.pageCount} 页`
          : "本地 PDF",
        lang:
          meta?.lang && meta.lang !== "auto"
            ? meta.lang
            : extracted.ok
            ? extracted.lang
            : "en",
        domain: meta?.domain ?? extracted.domain ?? "ai",
        ingestOrigin: "manual_pdf",
        hasLocalPdf: true,
        isPinned: true,
        lexicalLedger: get().lexicalLedger,
      });

      set((prev) => {
        const nextArticles = [
          parsed.article,
          ...prev.articles.filter((a) => a.id !== parsed.article.id),
        ];
        const nextBundles = {
          ...prev.bundlesById,
          [parsed.article.id]: parsed.bundle,
        };
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          activeArticleId: parsed.article.id,
          activeBundle: parsed.bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await ctx.persistCurrentState([parsed.article.id]);
      if (!state.isOfflineSimulated) {
        void upsertArticleToSupabase(parsed.article, USER_ID);
      }

      return {
        ...parsed,
        pageCount: extracted.pageCount,
        fetchWarning: extracted.ok ? undefined : extracted.error,
      };
    },

    queueArticleForPc: async (
      input: QueueArticleForPcInput
    ): Promise<QueueArticleForPcResult> => {
      const state = get();
      const cleanUrl = input.url?.trim() || "";
      const cleanText = input.text?.trim() || "";
      const cleanTitle = input.title?.trim() || undefined;

      // 1. If PC Worker is directly connected, run full pipeline immediately
      if (!state.isOfflineSimulated && isWorkerReachableConfigured()) {
        try {
          const res = cleanText
            ? await api.ingestText({
                user_id: USER_ID,
                url: cleanUrl || undefined,
                title: cleanTitle,
                text: cleanText,
                lang: input.lang,
                domain: input.domain,
              })
            : await api.ingestUrl({
                user_id: USER_ID,
                url: cleanUrl,
                title: cleanTitle,
                lang: input.lang,
                domain: input.domain,
                is_pinned: true,
              });
          set((prev) => {
            const nextArticles = [
              res.article,
              ...prev.articles.filter((a) => a.id !== res.article.id),
            ];
            const nextBundles = {
              ...prev.bundlesById,
              [res.article.id]: res.bundle,
            };
            return {
              articles: nextArticles,
              bundlesById: nextBundles,
              activeArticleId: res.article.id,
              activeBundle: res.bundle,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
          if (res.article.bundle_updated_at) {
            ctx.runtime.bundleSyncedAtById[res.article.id] =
              res.article.bundle_updated_at;
          }
          await ctx.persistCurrentState([res.article.id]);
          void upsertArticleToSupabase(res.article, USER_ID);
          return {
            article: res.article,
            bundle: res.bundle,
            queuedForPc: false,
            uploadedToSync: false,
          };
        } catch {
          // Fall through to lightweight mobile capture queue
        }
      }

      // 2. Lightweight mobile capture queue (NO MyMemory fake translations, NO fake MCQ distractors)
      const { article, bundle } = buildQueuedCaptureArticleAndBundle({
        userId: USER_ID,
        url: cleanUrl || undefined,
        title: cleanTitle,
        text: cleanText || undefined,
        lang: input.lang,
        domain: input.domain,
      });

      set((prev) => {
        const nextArticles = [
          article,
          ...prev.articles.filter((a) => a.id !== article.id),
        ];
        const nextBundles = {
          ...prev.bundlesById,
          [article.id]: bundle,
        };
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          activeArticleId: article.id,
          activeBundle: bundle,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });

      await writeLocalArticleMeta(article.id, {
        ...article,
        synced_at: new Date().toISOString(),
      }).catch(() => undefined);
      await ctx.persistCurrentState([article.id]);

      let uploadedToSync = false;
      if (!state.isOfflineSimulated && isSupabaseConfigured()) {
        const uploadPayload =
          cleanUrl && !cleanText ? { ...bundle, fetch_url: true } : bundle;
        uploadedToSync = await uploadMobileBundleToSupabaseSync(
          article.id,
          uploadPayload,
          USER_ID
        );
        await upsertArticleToSupabase(article, USER_ID);
      }

      return {
        article,
        bundle,
        queuedForPc: true,
        uploadedToSync,
      };
    },

    pullLiveNews: async (langFilter: CoreLang | "all" = "all") => {
      const state = get();
      if (state.isOfflineSimulated) {
        return {
          addedCount: 0,
          message: "当前处于离线模式，关闭离线模式即可拉取最新外刊。",
        };
      }

      const existingUrls = new Set<string>();
      const existingTitles = new Set<string>();
      for (const art of state.articles) {
        if (art.original_url) existingUrls.add(art.original_url);
        existingTitles.add(art.title.trim().toLowerCase());
      }

      const res = await pullLiveRssArticles({
        langFilter,
        maxItems: 6,
        lexicalLedger: state.lexicalLedger,
        existingUrls,
      });

      const freshItems = res.items.filter(
        (it) => !existingTitles.has(it.article.title.trim().toLowerCase())
      );

      if (freshItems.length === 0) {
        return {
          addedCount: 0,
          message:
            res.error ||
            (res.fetchedFeeds > 0
              ? "已是最新外刊列表，暂无新增文章。"
              : "暂时无法连接外刊订阅源，已保留本地精选文章。"),
        };
      }

      set((prev) => {
        const nextBundles = { ...prev.bundlesById };
        for (const item of freshItems) {
          nextBundles[item.article.id] = item.bundle;
        }
        const nextArticles = [
          ...freshItems.map((it) => it.article),
          ...prev.articles,
        ];
        return {
          articles: nextArticles,
          bundlesById: nextBundles,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });

      await ctx.persistCurrentState(freshItems.map((it) => it.article.id));
      for (const item of freshItems) {
        void upsertArticleToSupabase(item.article, USER_ID);
      }

      return {
        addedCount: freshItems.length,
        message: `已拉取 ${freshItems.length} 篇最新外刊`,
      };
    },

    translateSentence: async (
      articleId: string,
      paragraphId: string,
      sentenceId: string,
      mode: "fast" | "deep" = "fast"
    ) => {
      const state = get();
      const bundle = state.bundlesById[articleId];
      if (!bundle) return null;
      const para = bundle.paragraphs.find((p) => p.pid === paragraphId);
      const sent = para?.sentences.find((s) => s.sid === sentenceId);
      if (!sent) return null;

      if (mode === "fast" && !isPlaceholderTranslation(sent.zhTranslation)) {
        return sent.zhTranslation;
      }
      if (state.isOfflineSimulated) {
        return sent.zhTranslation || null;
      }

      let translated: string | null = null;
      let plainParaphrase: string | undefined;

      if (isWorkerReachableConfigured()) {
        try {
          const workerRes = await api.postTranslateSentence(articleId, {
            sentence_id: sentenceId,
            raw_text: sent.rawText,
            mode,
          });
          if (workerRes.zh_translation?.trim()) {
            translated = workerRes.zh_translation.trim();
            if (workerRes.plain_l2_paraphrase?.trim()) {
              plainParaphrase = workerRes.plain_l2_paraphrase.trim();
            }
          }
        } catch {
          // Fall through to standalone online translation
        }
      }

      if (!translated) {
        const articleMeta = state.articles.find((a) => a.id === articleId);
        // Never run deprecated MyMemory translation on PC-queued captures
        if (articleMeta?.deep_analysis_status !== "queued") {
          const lang: CoreLang =
            bundle.lang === "ja" || bundle.lang === "de" ? bundle.lang : "en";
          translated = await translateTextOnline(sent.rawText, lang);
        }
      }
      if (!translated) return null;

      set((prev) => {
        const curBundle = prev.bundlesById[articleId];
        if (!curBundle) return prev;
        const nextBundle: StudyBundle = {
          ...curBundle,
          paragraphs: curBundle.paragraphs.map((p) => {
            if (p.pid !== paragraphId) return p;
            return {
              ...p,
              sentences: p.sentences.map((s) =>
                s.sid === sentenceId
                  ? {
                      ...s,
                      zhTranslation: translated!,
                      translationStatus: "ready",
                      ...(plainParaphrase
                        ? { plainL2Paraphrase: plainParaphrase }
                        : {}),
                    }
                  : s
              ),
            };
          }),
        };
        const nextBundles = { ...prev.bundlesById, [articleId]: nextBundle };
        return {
          bundlesById: nextBundles,
          activeBundle:
            prev.activeArticleId === articleId ? nextBundle : prev.activeBundle,
        };
      });

      await ctx.persistCurrentState([articleId]);
      return translated;
    },

    setArticleReadStatus: async (articleId: string, readStatus: ReadStatus) => {
      const nowIso = new Date().toISOString();
      const completedAt = readStatus === "completed" ? nowIso : null;
      set((prev) => {
        const nextArticles = prev.articles.map((a) =>
          a.id === articleId ? { ...a, read_status: readStatus } : a
        );
        return {
          articles: nextArticles,
          dashboardMetrics: buildDynamicMetricsFromSlice({
            ...prev,
            articles: nextArticles,
          }),
        };
      });
      await updateLocalArticleMeta(articleId, {
        read_status: readStatus,
        completed_at: completedAt,
      }).catch(() => null);

      if (get().isOfflineSimulated) {
        await enqueueStatusPatch({
          userId: USER_ID,
          kind: "article_status",
          targetId: articleId,
          payload: {
            read_status: readStatus,
            completed_at: completedAt,
          },
          timestamp: nowIso,
        });
      } else if (isWorkerReachableConfigured()) {
        try {
          const res = await api.updateArticleStatus(
            articleId,
            { read_status: readStatus },
            USER_ID
          );
          await removePendingStatusPatch(USER_ID, "article_status", articleId);
          set((prev) => {
            const nextArticles = prev.articles.map((a) =>
              a.id === articleId ? res.article : a
            );
            return {
              articles: nextArticles,
              dashboardMetrics: buildDynamicMetricsFromSlice({
                ...prev,
                articles: nextArticles,
              }),
            };
          });
        } catch (err) {
          if (!isPermanentClientError(err)) {
            await enqueueStatusPatch({
              userId: USER_ID,
              kind: "article_status",
              targetId: articleId,
              payload: {
                read_status: readStatus,
                completed_at: completedAt,
              },
              timestamp: nowIso,
            });
          }
        }
      } else {
        const ok = await updateArticleStatusInSupabase(
          articleId,
          { read_status: readStatus },
          USER_ID
        );
        if (ok) {
          await removePendingStatusPatch(USER_ID, "article_status", articleId);
        } else {
          await enqueueStatusPatch({
            userId: USER_ID,
            kind: "article_status",
            targetId: articleId,
            payload: {
              read_status: readStatus,
              completed_at: completedAt,
            },
            timestamp: nowIso,
          });
        }
      }
      const telemetry = await getStorageTelemetry();
      set({ storageTelemetry: telemetry });
      await ctx.persistCurrentState();
    },

    toggleArticleReadStatus: async (articleId: string) => {
      const art = get().articles.find((a) => a.id === articleId);
      const nextStatus: ReadStatus =
        art?.read_status === "completed" ? "unread" : "completed";
      await get().setArticleReadStatus(articleId, nextStatus);
    },

    toggleArticleFluencyLoop: async (articleId: string) => {
      const art = get().articles.find((a) => a.id === articleId);
      const nextStatus: ReadStatus =
        art?.read_status === "fluency_loop" ? "completed" : "fluency_loop";
      await get().setArticleReadStatus(articleId, nextStatus);
    },
  };
}
