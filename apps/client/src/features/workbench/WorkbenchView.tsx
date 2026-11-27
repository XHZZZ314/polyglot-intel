import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CommuteFlagRow,
  CoreLang,
  StudyArticleRow,
  StudySentence,
} from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";
import { sliceByCodePoints } from "@/features/commute/sentenceSegmentation";
import { ArticleComparisonPane } from "./ArticleComparisonPane";
import { DeepDiveInbox } from "./DeepDiveInbox";
import { DualTrackWarRoom } from "./DualTrackWarRoom";
import { IngestionPanel } from "./IngestionPanel";
import { PurifyModal } from "./PurifyModal";
import {
  clearPendingWorkbenchAnchor,
  normalizeCoreLang,
  parsePrewarmedBlueCard,
  parsePrewarmedGoldCard,
  readPendingWorkbenchAnchor,
} from "./types";

export interface WorkbenchViewProps {
  initialAnchor?: { articleId: string; paragraphId: string } | null;
}

export function WorkbenchView({ initialAnchor = null }: WorkbenchViewProps) {
  const articles = useAppStore((s) => s.articles);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const activeBundle = useAppStore((s) => s.activeBundle);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const ingestUrl = useAppStore((s) => s.ingestUrl);
  const ingestBookmarklet = useAppStore((s) => s.ingestBookmarklet);
  const ingestPdf = useAppStore((s) => s.ingestPdf);

  const commuteFlags = useAppStore((s) => s.commuteFlags);
  const resolveFlag = useAppStore((s) => s.resolveFlag);
  const recordLookup = useAppStore((s) => s.recordLookup);

  const trackAResults = useAppStore((s) => s.trackAResults);
  const trackBThreads = useAppStore((s) => s.trackBThreads);
  const runTrackA = useAppStore((s) => s.runTrackA);
  const runTrackB = useAppStore((s) => s.runTrackB);
  const previewTts = useAppStore((s) => s.previewTts);

  const dossiers = useAppStore((s) => s.dossiers);
  const purifyToDossier = useAppStore((s) => s.purifyToDossier);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);

  const [activeFlagId, setActiveFlagId] = useState<string | null>(null);
  const [highlightedParagraphId, setHighlightedParagraphId] = useState<
    string | null
  >(null);
  const [selectedSentenceId, setSelectedSentenceId] = useState<string | null>(
    null
  );
  const [selectedText, setSelectedText] = useState<string>("");
  const [revealedSentences, setRevealedSentences] = useState<
    Record<string, boolean>
  >({});
  const [isPurifyOpen, setIsPurifyOpen] = useState(false);
  const revealedRef = useRef<Record<string, boolean>>({});
  const lastAppliedAnchorKeyRef = useRef<string | null>(null);

  // Consume initialAnchor prop (once per anchor change) or pending Dossier jump-back anchor from sessionStorage
  useEffect(() => {
    if (initialAnchor) {
      const anchorKey = `${initialAnchor.articleId}:${initialAnchor.paragraphId}`;
      if (lastAppliedAnchorKeyRef.current === anchorKey) return;
      lastAppliedAnchorKeyRef.current = anchorKey;
      clearPendingWorkbenchAnchor();
      setHighlightedParagraphId(initialAnchor.paragraphId);
      if (
        initialAnchor.articleId &&
        initialAnchor.articleId !== useAppStore.getState().activeArticleId
      ) {
        void selectArticle(initialAnchor.articleId);
      }
      return;
    }

    lastAppliedAnchorKeyRef.current = null;
    const pending = readPendingWorkbenchAnchor();
    if (!pending) return;
    clearPendingWorkbenchAnchor();
    setHighlightedParagraphId(pending.paragraphId);
    if (
      pending.articleId &&
      pending.articleId !== useAppStore.getState().activeArticleId
    ) {
      void selectArticle(pending.articleId);
    }
  }, [initialAnchor, selectArticle]);

  const articlesById = useMemo(() => {
    const map: Record<string, StudyArticleRow> = {};
    for (const art of articles) {
      map[art.id] = art;
    }
    return map;
  }, [articles]);

  const activeFlag = useMemo(
    () => commuteFlags.find((f) => f.id === activeFlagId) ?? null,
    [commuteFlags, activeFlagId]
  );

  const prewarmedBlueCard = useMemo(
    () => parsePrewarmedBlueCard(activeFlag?.prewarmed_blue_card),
    [activeFlag]
  );
  const prewarmedGoldCard = useMemo(
    () => parsePrewarmedGoldCard(activeFlag?.prewarmed_gold_card),
    [activeFlag]
  );

  const activeArticle = activeArticleId ? articlesById[activeArticleId] : null;
  const activeDomain =
    activeBundle?.domain ?? activeArticle?.domain ?? "finance";
  const activeCoreLang = normalizeCoreLang(
    activeBundle?.lang ?? activeArticle?.lang ?? "en"
  );

  const handleSelectFlag = async (flag: CommuteFlagRow) => {
    setActiveFlagId(flag.id);
    setHighlightedParagraphId(flag.paragraph_id);
    setSelectedSentenceId(flag.sentence_id ?? null);
    setSelectedText(flag.selected_text ?? "");
    await selectArticle(flag.article_id);
  };

  const handleSelectArticle = async (articleId: string) => {
    setActiveFlagId(null);
    setHighlightedParagraphId(null);
    setSelectedSentenceId(null);
    setSelectedText("");
    await selectArticle(articleId);
  };

  const handleRevealSentence = async (params: {
    articleId: string;
    paragraphId: string;
    sentence: StudySentence;
    coreLang: CoreLang;
  }) => {
    const key = `${params.articleId}:${params.paragraphId}:${params.sentence.sid}`;
    if (revealedRef.current[key] || revealedSentences[key]) return;
    revealedRef.current[key] = true;

    setRevealedSentences((prev) => ({ ...prev, [key]: true }));

    for (const target of params.sentence.targets) {
      const [start, end] = target.charRange;
      const surface =
        end > start
          ? sliceByCodePoints(params.sentence.rawText, start, end)
          : target.lemma;
      await recordLookup(params.coreLang, target.lemma, surface, {
        articleId: params.articleId,
        pid: params.paragraphId,
      });
    }
  };

  const purifyDraft = useMemo(() => {
    const scopeId = activeBundle?.articleId ?? activeArticleId ?? "global";
    const threadEntries = Object.entries(trackBThreads)
      .filter(([k]) => k.startsWith(`${scopeId}:`))
      .flatMap(([, items]) => items);
    const latestTrackB = threadEntries[threadEntries.length - 1]?.response;

    const goldSource = latestTrackB ?? prewarmedGoldCard;
    const activePara =
      activeBundle?.paragraphs.find((p) => p.pid === highlightedParagraphId) ??
      activeBundle?.paragraphs[0];
    const targetLemmas =
      activePara?.sentences.flatMap((s) => s.targets.map((t) => t.lemma)) ?? [];

    const exprs = new Set<string>();
    if (selectedText.trim()) exprs.add(selectedText.trim());
    if (prewarmedBlueCard?.written_text) {
      exprs.add(prewarmedBlueCard.written_text);
    }
    for (const lemma of targetLemmas.slice(0, 3)) {
      exprs.add(lemma);
    }

    return {
      coreClaim:
        activeBundle?.executivePulse.coreThesis ??
        activeArticle?.title ??
        "",
      causalDominoes:
        goldSource?.causal_points.length
          ? goldSource.causal_points
          : activeBundle?.executivePulse.causalChain ?? [],
      counterSteelman: goldSource?.steelman_counter ?? "",
      keyForeignExpressions: Array.from(exprs),
      lemmas: targetLemmas,
    };
  }, [
    activeBundle,
    activeArticleId,
    activeArticle,
    highlightedParagraphId,
    trackBThreads,
    prewarmedGoldCard,
    prewarmedBlueCard,
    selectedText,
  ]);

  return (
    <div
      data-testid="workbench-view"
      className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start"
    >
      {/* Column 1: Deep-Dive Inbox & Ingestion */}
      <div className="lg:col-span-3 flex flex-col gap-3">
        <DeepDiveInbox
          flags={commuteFlags}
          articlesById={articlesById}
          activeFlagId={activeFlagId}
          onSelectFlag={handleSelectFlag}
          onResolveFlag={resolveFlag}
        />
        <IngestionPanel
          onIngestUrl={ingestUrl}
          onIngestBookmarklet={ingestBookmarklet}
          onIngestPdf={ingestPdf}
        />
      </div>

      {/* Column 2: Original Text & Gaussian-Blur Comparison */}
      <div className="lg:col-span-5">
        <ArticleComparisonPane
          articles={articles}
          activeArticleId={activeArticleId}
          activeBundle={activeBundle}
          highlightedParagraphId={highlightedParagraphId}
          selectedSentenceId={selectedSentenceId}
          revealedSentences={revealedSentences}
          onSelectArticle={handleSelectArticle}
          onSelectSentence={({ paragraphId, sentenceId, rawText }) => {
            setActiveFlagId(null);
            setHighlightedParagraphId(paragraphId);
            setSelectedSentenceId(sentenceId);
            setSelectedText(rawText);
          }}
          onRevealSentence={handleRevealSentence}
          onLookupTarget={(lang, lemma, surface, scope) =>
            recordLookup(lang, lemma, surface, scope)
          }
        />
      </div>

      {/* Column 3: Blue/Gold Dual-Track War Room */}
      <div className="lg:col-span-4">
        <DualTrackWarRoom
          articleId={activeBundle?.articleId ?? activeArticleId}
          lang={activeCoreLang}
          domain={activeDomain}
          sentenceId={selectedSentenceId}
          selectedText={selectedText}
          onChangeSelectedText={setSelectedText}
          prewarmedBlueCard={prewarmedBlueCard}
          prewarmedGoldCard={prewarmedGoldCard}
          trackAResults={trackAResults}
          trackBThreads={trackBThreads}
          onRunTrackA={runTrackA}
          onRunTrackB={runTrackB}
          onPreviewTts={previewTts}
          onOpenPurifyModal={() => setIsPurifyOpen(true)}
        />
      </div>

      {(activeBundle?.articleId ?? activeArticleId) && (
        <PurifyModal
          isOpen={isPurifyOpen}
          articleId={(activeBundle?.articleId ?? activeArticleId)!}
          paragraphAnchor={highlightedParagraphId ?? "p1"}
          domain={activeDomain}
          dossiers={dossiers}
          initialDraft={purifyDraft}
          onPurify={purifyToDossier}
          onClose={() => setIsPurifyOpen(false)}
          onGoToDossiers={() => setDesktopTab("dossiers")}
        />
      )}
    </div>
  );
}
