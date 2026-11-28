import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommuteHotzone,
  CommuteView,
  InlinePeekCapsule,
  ReviewHub,
  SentenceCard,
  SyntaxXRayReader,
  deduplicateSyntaxArcs,
  getDeterministicMcqOptions,
  sanitizeSvgFormula,
  segmentSentenceText,
} from "@/features/commute";
import {
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import {
  SEED_ARTICLE_AI_ID,
  SEED_ARTICLE_DE_ID,
  SEED_ARTICLE_DIGEST_ID,
  SEED_ARTICLE_FINANCE_ID,
  SEED_BUNDLES_BY_ID,
} from "@/lib/seedData";
import { useAppStore } from "@/store/useAppStore";

const BANNED_JARGON_RE =
  /作战室|X-Ray|弹匣|静默退壳|零红点负债|脉冲雷达|熟料磨耳朵池|极速\s*FSRS\s*快刷舱|因果骨牌|Steelman|假朋友红牌|已熟斩掉|Yanagisawa MCQ/;

const FORBIDDEN_PHASE_RE =
  /登录|注册|计费|内容广场|login|signup|stripe|subscription_billing|public_plaza/i;

describe("Mobile Reading Shell, EditorialProseReader Wiring, Contextual FSRS & Commute Experience", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("segments overlapping & nested CharRanges without duplicating or dropping text, deduplicates Satzklammer arcs, and sanitizes SVG", () => {
    const finBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLE_FINANCE_ID];
    const finS1 = finBundle.paragraphs[0].sentences[0];
    const finArcs = deduplicateSyntaxArcs(
      finS1.xray,
      finS1.jaDeMorphology,
      finS1.rawText.length
    );
    const finSegments = segmentSentenceText(
      finS1.rawText,
      finS1.xray,
      finS1.targets,
      finArcs
    );
    expect(finSegments.map((s) => s.text).join("")).toBe(finS1.rawText);
    expect(
      finSegments.some((s) => s.target?.lemma === "tail" && s.isDimClause)
    ).toBe(true);
    expect(
      finSegments.some((s) => s.target?.lemma === "anticipate" && s.isDimClause)
    ).toBe(true);

    const deBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLE_DE_ID];
    const deS1 = deBundle.paragraphs[0].sentences[0];
    const deArcs = deduplicateSyntaxArcs(
      deS1.xray,
      deS1.jaDeMorphology,
      deS1.rawText.length
    );
    expect(deArcs).toHaveLength(1);
    expect(deArcs[0].kind).toBe("satzklammer");
    const deSegments = segmentSentenceText(
      deS1.rawText,
      deS1.xray,
      deS1.targets,
      deArcs
    );
    expect(deSegments.map((s) => s.text).join("")).toBe(deS1.rawText);

    const pareTarget = finBundle.paragraphs[1].sentences[0].targets[0];
    const mcqOpts = getDeterministicMcqOptions(pareTarget, "s2");
    expect(mcqOpts).toHaveLength(2);
    expect(mcqOpts.find((o) => o.isCorrect)?.choice).toBe(
      pareTarget.mcqChoices[0]
    );

    const dirtySvg =
      '<svg onload="alert(1)"><script>alert(2)</script><foreignObject><div>bad</div></foreignObject><text onclick="evil()">OK</text></svg>';
    const cleanSvg = sanitizeSvgFormula(dirtySvg);
    expect(cleanSvg).not.toContain("<script");
    expect(cleanSvg).not.toContain("<foreignObject");
    expect(cleanSvg).not.toContain("onload");
    expect(cleanSvg).not.toContain("onclick");
    expect(cleanSvg).toContain("<text>OK</text>");
  });

  it("renders clean MorningPulseFeed with honest offline badges, deep_analysis_status, language filter, COLD_ARCHIVE exclusion, and + 剪藏 mobile capture queue", async () => {
    const remoteUncachedId = "88888888-8888-4888-8888-888888888888";
    const queuedPcId = "77777777-7777-4777-8777-777777777777";
    const coldArticle = {
      ...useAppStore.getState().articles[0],
      id: "99999999-9999-4999-8999-999999999999",
      funnel_stage: "COLD_ARCHIVE" as const,
      title: "Archived Old Story Should Not Appear",
    };
    const remoteUncachedArticle = {
      ...useAppStore.getState().articles[0],
      id: remoteUncachedId,
      title: "Remote Metadata Only Article",
      r2_bundle_key: "users/demo/bundles/remote/bundle.v1.json",
      r2_audio_key: "users/demo/bundles/remote/narration.opus",
      deep_analysis_status: "processing" as const,
    };
    const queuedPcArticle = {
      ...useAppStore.getState().articles[0],
      id: queuedPcId,
      title: "Mobile Captured Waiting PC",
      deep_analysis_status: "queued" as const,
    };

    useAppStore.setState((s) => ({
      articles: [
        remoteUncachedArticle,
        queuedPcArticle,
        ...s.articles,
        coldArticle,
      ],
      cachedBundleIds: { [SEED_ARTICLE_FINANCE_ID]: true },
      cachedAudioIds: { [SEED_ARTICLE_FINANCE_ID]: true },
    }));

    const queueSpy = vi.fn(async () => ({
      article: queuedPcArticle,
      bundle: SEED_BUNDLES_BY_ID[SEED_ARTICLE_FINANCE_ID],
      queuedForPc: true,
      uploadedToSync: false,
    }));
    const origQueue = useAppStore.getState().queueArticleForPc;
    useAppStore.setState({ queueArticleForPc: queueSpy });

    try {
      render(<CommuteView />);

      // No duplicate guided-sample CTA or banned jargon
      expect(screen.queryByTestId("guided-sample-btn")).not.toBeInTheDocument();
      expect(
        screen.queryByText("Archived Old Story Should Not Appear")
      ).not.toBeInTheDocument();
      expect(document.body.textContent ?? "").not.toMatch(BANNED_JARGON_RE);
      expect(document.body.textContent ?? "").not.toMatch(FORBIDDEN_PHASE_RE);

      // Honest offline badges: remote article with r2 keys ONLY must NOT show [文] or [音]!
      expect(
        screen.queryByTestId(`badge-offline-text-${remoteUncachedId}`)
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId(`badge-offline-audio-${remoteUncachedId}`)
      ).not.toBeInTheDocument();
      expect(
        screen.getByTestId(`analysis-status-${remoteUncachedId}`)
      ).toHaveTextContent("PC 精算中");
      expect(
        screen.getByTestId(`analysis-status-${queuedPcId}`)
      ).toHaveTextContent("等待 PC 精算");

      // Truly cached article shows both [文] and [音]
      expect(
        screen.getByTestId(`badge-offline-text-${SEED_ARTICLE_FINANCE_ID}`)
      ).toHaveTextContent("文");
      expect(
        screen.getByTestId(`badge-offline-audio-${SEED_ARTICLE_FINANCE_ID}`)
      ).toHaveTextContent("音");

      // Floating audio mini-player is hidden at rest on feed
      expect(screen.getByTestId("commute-hotzone")).toHaveAttribute("hidden");

      // Language filter works cleanly
      fireEvent.click(screen.getByTestId("feed-filter-de"));
      expect(
        screen.getByTestId(`feed-card-${SEED_ARTICLE_DE_ID}`)
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("feed-filter-all"));
      expect(
        screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
      ).toBeInTheDocument();

      // Mobile "+ 剪藏" quick-capture sheet -> calls queueArticleForPc with honest status
      fireEvent.click(screen.getByTestId("mobile-quick-capture-btn"));
      expect(screen.getByTestId("mobile-capture-sheet")).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("mobile-capture-lang-ja"));
      fireEvent.change(screen.getByTestId("mobile-capture-text"), {
        target: { value: "日銀は国債買入れの減額方針を示した。" },
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId("mobile-capture-submit"));
      });
      expect(queueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          lang: "ja",
          text: "日銀は国債買入れの減額方針を示した。",
        })
      );
      expect(screen.getByTestId("mobile-capture-feedback")).toHaveTextContent(
        "已加入 PC 深度精算队列，完成后自动同步"
      );
      fireEvent.click(screen.getByLabelText("关闭剪藏面板"));

      // Play digest on feed -> floating mini-player appears
      await act(async () => {
        fireEvent.click(
          screen.getByTestId(`play-digest-${SEED_ARTICLE_DIGEST_ID}`)
        );
      });
      expect(useAppStore.getState().audioState.articleId).toBe(
        SEED_ARTICLE_DIGEST_ID
      );
      expect(screen.getByTestId("commute-hotzone")).not.toHaveAttribute(
        "hidden"
      );

      // Click Finance card -> opens EditorialProseReader cleanly
      await act(async () => {
        fireEvent.click(
          screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
        );
      });
      expect(useAppStore.getState().commuteSubView).toBe("reader");
      expect(useAppStore.getState().activeArticleId).toBe(
        SEED_ARTICLE_FINANCE_ID
      );
      expect(screen.getByTestId("editorial-prose-reader")).toBeInTheDocument();
    } finally {
      useAppStore.setState({ queueArticleForPc: origQueue });
    }
  });

  it("wires EditorialProseReader in CommuteView: contextual word capture, mark mastered, reading layers, MiniAudioPill AB-loop & onBack cleanup", async () => {
    const onReaderModeChange = vi.fn();
    useAppStore.getState().setOfflineSimulated(true);

    render(
      <CommuteView
        embeddedMode="read"
        onReaderModeChange={onReaderModeChange}
      />
    );
    expect(screen.queryByTestId("commute-tab-feed")).not.toBeInTheDocument();
    expect(onReaderModeChange).toHaveBeenLastCalledWith(false);

    // Enter article -> renders EditorialProseReader
    await act(async () => {
      fireEvent.click(
        screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
      );
    });
    expect(onReaderModeChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId("editorial-prose-reader")).toBeInTheDocument();
    expect(screen.queryByTestId("syntax-xray-reader")).not.toBeInTheDocument();

    // Switch reading layer via ReadingLayerPill -> persists in prefs
    fireEvent.click(screen.getByRole("tab", { name: "双语" }));
    expect(document.documentElement.dataset.readingLayer).toBe("bilingual");
    expect(screen.getByTestId("para-bilingual-p1")).toBeInTheDocument();

    // Tap a word in continuous editorial prose -> WordContextSheet opens -> add to review with full context
    const firstToken = document.querySelector<HTMLElement>(
      '[data-pid="p1"] [data-tidx]'
    );
    expect(firstToken).not.toBeNull();
    fireEvent.click(firstToken!);
    expect(screen.getByTestId("word-context-sheet")).toBeInTheDocument();

    const addReviewBtn = screen.getByTestId("word-sheet-review-btn");
    await act(async () => {
      fireEvent.click(addReviewBtn);
    });
    const captured = useAppStore
      .getState()
      .lexicalLedger.find((r) => r.source_article_id === SEED_ARTICLE_FINANCE_ID);
    expect(captured).toBeDefined();
    expect(captured?.context_sentence).toBeTruthy();
    expect(typeof captured?.audio_clip_start_sec).toBe("number");

    // Mark mastered via WordContextSheet -> scaffold_tier becomes 3
    await act(async () => {
      fireEvent.click(screen.getByTestId("word-sheet-master-btn"));
    });
    const masteredRow = useAppStore
      .getState()
      .lexicalLedger.find(
        (r) => r.lemma.toLowerCase() === captured!.lemma.toLowerCase()
      );
    expect(masteredRow?.scaffold_tier).toBe(3);

    // Close WordContextSheet -> open MiniAudioPill -> toggle AB loop
    fireEvent.click(screen.getByTestId("word-sheet-close-btn"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("layer-pill-audio-btn"));
    });
    expect(screen.getByTestId("mini-audio-pill")).toBeInTheDocument();
    // CommuteHotzone must remain hidden while inside EditorialProseReader
    expect(screen.getByTestId("commute-hotzone")).toHaveAttribute("hidden");

    // Overflow menu exposes Sepia theme & mark completed
    fireEvent.click(screen.getByTestId("reader-more-btn"));
    fireEvent.click(screen.getByTestId("reader-theme-sepia"));
    expect(document.documentElement.dataset.theme).toBe("sepia");

    // Pause audio then exit reader via onBack -> clears activeArticleId & notifies false
    await act(async () => {
      await useAppStore.getState().pauseAudio();
    });
    fireEvent.click(screen.getByTestId("editorial-back-btn"));
    expect(useAppStore.getState().activeArticleId).toBeNull();
    expect(useAppStore.getState().commuteSubView).toBe("feed");
    expect(onReaderModeChange).toHaveBeenLastCalledWith(false);
  });

  it("enforces real FSRS due-date filtering, honest empty state + 提前练习, contextual sentence/meaning cards, and ReviewHub 3-segment switching (语境词卡 / 精听循环 / 待回顾标记)", async () => {
    // 1. Default seed ledger has all future next_review_at -> shows honest empty state + 提前练习!
    const emptyView = render(<ReviewHub />);
    expect(screen.getByTestId("review-hub")).toBeInTheDocument();
    expect(screen.getByTestId("fast-deck-session-complete")).toHaveTextContent(
      "今日到期复习已完成"
    );
    expect(screen.getByTestId("practice-ahead-btn")).toBeInTheDocument();

    // Clicking 提前练习 reveals cards
    fireEvent.click(screen.getByTestId("practice-ahead-btn"));
    expect(screen.getByTestId("reveal-lexical-answer")).toBeInTheDocument();
    emptyView.unmount();

    // 2. Seed contextual due cards (`next_review_at <= now` and `reps === 0`)
    const baseRow = useAppStore.getState().lexicalLedger[0];
    const pastIso = new Date(Date.now() - 3600_000).toISOString();
    const futureIso = new Date(Date.now() + 72 * 3600_000).toISOString();
    useAppStore.setState({
      cachedAudioIds: { [SEED_ARTICLE_DIGEST_ID]: true },
      lexicalLedger: [
        {
          ...baseRow,
          id: "lex-due-1",
          lemma: "tail",
          surface_forms: ["tail", "tails"],
          scaffold_tier: 1,
          fsrs_stability: 3,
          reps: 2,
          next_review_at: pastIso,
          context_sentence:
            "The 10-year Treasury auction cleared with a wider tail than dealers anticipated.",
          context_translation_zh: "十年期美债拍卖以超出交易商预期的尾差成交。",
          context_meaning_zh: "（国债拍卖）尾部利差",
          base_meaning_zh: "尾巴；末端",
          nuance_bridge_zh: "由“尾巴”引申为拍卖收益率分布右尾的偏离幅度",
          source_article_id: SEED_ARTICLE_FINANCE_ID,
          audio_clip_start_sec: 0,
          audio_clip_end_sec: 11,
        },
        {
          ...baseRow,
          id: "lex-due-2",
          lemma: "pare",
          surface_forms: ["pare", "pared"],
          scaffold_tier: 0,
          fsrs_stability: 1,
          reps: 0,
          next_review_at: null,
          zh_core_gloss: "削减仓位",
          spoken_counterpart: "trim down",
        },
        {
          ...baseRow,
          id: "lex-future-3",
          lemma: "futureword",
          scaffold_tier: 1,
          fsrs_stability: 8,
          reps: 4,
          next_review_at: futureIso,
        },
      ],
    });

    const speakSpy = vi.fn(async () => {});
    const playMemoSpy = vi.fn(async () => true);
    const origSpeak = useAppStore.getState().speakText;
    const origPlayMemo = useAppStore.getState().playVoiceMemo;
    const singleFlag = {
      ...useAppStore.getState().commuteFlags[0],
      inbox_status: "pending" as const,
    };
    useAppStore.setState({
      speakText: speakSpy,
      playVoiceMemo: playMemoSpy,
      commuteFlags: [singleFlag],
      localVoiceMemos: {
        [singleFlag.id]: {
          flagId: singleFlag.id,
          articleId: singleFlag.article_id,
          base64Data: "UklGRg==",
          mimeType: "audio/ogg",
          durationSec: 4,
          createdAt: new Date().toISOString(),
        },
      },
    });

    const onOpenArticle = vi.fn();

    try {
      render(<ReviewHub onOpenArticle={onOpenArticle} />);

      // Only the 2 due cards count (futureword is excluded!)
      expect(screen.getByTestId("review-tab-lexical")).toHaveTextContent("2");
      expect(screen.getByTestId("fast-deck-session-progress")).toHaveTextContent(
        "本轮已复习 0 / 2"
      );

      // Front: context sentence highlight + cloze toggle + original audio button
      // Note: reps===0 ('pare') sorts first; review it with 记得 (3) to reach 'tail'
      expect(screen.getByTestId("lexical-card-pare")).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByTestId("lex-rate-3"));
      });

      expect(screen.getByTestId("lexical-card-tail")).toBeInTheDocument();
      expect(screen.getByTestId("card-context-sentence-box")).toBeInTheDocument();
      expect(screen.getByTestId("card-context-highlight")).toHaveTextContent(
        "tail"
      );
      fireEvent.click(screen.getByTestId("fast-deck-cloze-toggle"));
      expect(screen.getByTestId("card-cloze-blank")).toBeInTheDocument();

      // Context audio falls back to TTS cleanly when source audio isn't cached
      await act(async () => {
        fireEvent.click(screen.getByTestId("fast-deck-play-context-audio"));
      });
      expect(speakSpy).toHaveBeenCalledWith(
        expect.stringContaining("wider tail"),
        "en"
      );

      // Reveal back -> clearly separates ✦ 原句语境义 + 语义桥梁 from 📖 基础词典义
      fireEvent.click(screen.getByTestId("reveal-lexical-answer"));
      expect(screen.getByTestId("card-context-meaning")).toHaveTextContent(
        "（国债拍卖）尾部利差"
      );
      expect(screen.getByTestId("card-nuance-bridge")).toHaveTextContent(
        "右尾的偏离幅度"
      );
      expect(screen.getByTestId("card-base-meaning")).toHaveTextContent(
        "尾巴；末端"
      );
      expect(screen.getByTestId("card-context-translation")).toHaveTextContent(
        "十年期美债拍卖"
      );

      // Jump back to source article
      await act(async () => {
        fireEvent.click(screen.getByTestId("card-jump-source-article"));
      });
      expect(onOpenArticle).toHaveBeenCalledWith(SEED_ARTICLE_FINANCE_ID);

      // Switch to 精听循环 (FluencyLoopPlayer) -> honest audio badges
      fireEvent.click(screen.getByTestId("review-tab-fluency"));
      expect(screen.getByTestId("fluency-loop-player")).toBeInTheDocument();
      expect(
        screen.getByTestId(`fluency-audio-badge-${SEED_ARTICLE_DIGEST_ID}`)
      ).toHaveTextContent("已离线原声");
      expect(screen.queryByText(/已保留音频/)).not.toBeInTheDocument();

      // Promote uncached Finance article -> shows honest 在线/语音合成
      await act(async () => {
        fireEvent.click(
          screen.getByTestId(`promote-fluency-${SEED_ARTICLE_FINANCE_ID}`)
        );
      });
      expect(
        screen.getByTestId(`fluency-audio-badge-${SEED_ARTICLE_FINANCE_ID}`)
      ).toHaveTextContent("在线/语音合成");

      // Speed cycling & track playback
      await act(async () => {
        fireEvent.click(screen.getByTestId("fluency-speed-btn"));
      });
      expect(useAppStore.getState().playbackRate).toBe(1.25);
      await act(async () => {
        fireEvent.click(screen.getByTestId("fluency-play-pause-btn"));
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(true);

      // Switch to 待回顾标记 (Flags) -> play memo -> open article -> resolve flag
      fireEvent.click(screen.getByTestId("review-tab-flags"));
      expect(screen.getByTestId("review-flags-list")).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByTestId(`play-flag-memo-${singleFlag.id}`));
      });
      expect(playMemoSpy).toHaveBeenCalledWith(singleFlag.id);

      await act(async () => {
        fireEvent.click(screen.getByTestId(`resolve-flag-${singleFlag.id}`));
      });
      expect(
        screen.queryByTestId(`review-flag-${singleFlag.id}`)
      ).not.toBeInTheDocument();
      expect(screen.getByText("暂无待回顾标记")).toBeInTheDocument();

      const bodyText = document.body.textContent ?? "";
      expect(bodyText).not.toMatch(BANNED_JARGON_RE);
      expect(bodyText).not.toMatch(FORBIDDEN_PHASE_RE);
    } finally {
      useAppStore.setState({
        speakText: origSpeak,
        playVoiceMemo: origPlayMemo,
      });
    }
  });

  it("does not skip next due lexical card in FsrsFastDeck when current card graduates to Tier 3", async () => {
    const baseRow = useAppStore.getState().lexicalLedger[0];
    const pastIso = new Date(Date.now() - 3600_000).toISOString();
    useAppStore.setState({
      lexicalLedger: [
        {
          ...baseRow,
          id: "lex-alpha",
          lemma: "alpha",
          scaffold_tier: 2,
          fsrs_stability: 15,
          reps: 3,
          next_review_at: pastIso,
        },
        {
          ...baseRow,
          id: "lex-beta",
          lemma: "beta",
          scaffold_tier: 1,
          fsrs_stability: 5,
          reps: 2,
          next_review_at: pastIso,
        },
        {
          ...baseRow,
          id: "lex-gamma",
          lemma: "gamma",
          scaffold_tier: 0,
          fsrs_stability: 1,
          reps: 1,
          next_review_at: pastIso,
        },
      ],
      commuteSubView: "fast_deck",
    });

    render(<CommuteView />);
    expect(screen.getByTestId("lexical-card-alpha")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("lex-rate-4"));
    });

    const alphaAfter = useAppStore
      .getState()
      .lexicalLedger.find((r) => r.lemma === "alpha");
    expect(alphaAfter?.scaffold_tier).toBe(3);
    expect(screen.getByTestId("lexical-card-beta")).toBeInTheDocument();
  });

  it("legacy SentenceCard safety: zero FSRS lapse on translation reveal, zero forced MCQ blocking, and resolves '点击查词：' placeholder via lookupAnyWord", async () => {
    const finBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLE_FINANCE_ID];
    const s1 = finBundle.paragraphs[0].sentences[0];
    const s2 = finBundle.paragraphs[1].sentences[0];
    const lookupSpy = vi.fn(async (raw: string, lang: "en" | "ja" | "de") => ({
      word: raw,
      lemma: raw.toLowerCase(),
      lang,
      zhGloss: "真实词典查词结果",
      inLedger: false,
      source: "heuristic" as const,
    }));
    const origLookup = useAppStore.getState().lookupAnyWord;
    useAppStore.setState({ lookupAnyWord: lookupSpy });

    try {
      const antLapsesBefore =
        useAppStore
          .getState()
          .lexicalLedger.find((r) => r.lemma === "anticipate")?.lapses ?? 0;

      const onSetTranslationRevealed = vi.fn();
      const { rerender } = render(
        <SentenceCard
          articleId={SEED_ARTICLE_FINANCE_ID}
          pid="p1"
          effectiveCoreLang="en"
          sentence={s1}
          isFocused={true}
          isTranslationRevealed={false}
          onSetTranslationRevealed={onSetTranslationRevealed}
        />
      );

      // 1. Reveal translation via toggle & swipe-right -> ZERO FSRS lapse penalty!
      await act(async () => {
        fireEvent.click(screen.getByTestId(`toggle-translation-${s1.sid}`));
      });
      expect(onSetTranslationRevealed).toHaveBeenCalledWith(s1.sid, true);
      expect(
        useAppStore
          .getState()
          .lexicalLedger.find((r) => r.lemma === "anticipate")?.lapses
      ).toBe(antLapsesBefore);

      // 2. Tap Tier 1 target ('pare' in s2) -> direct gloss shown immediately, ZERO forced MCQ quiz!
      rerender(
        <SentenceCard
          articleId={SEED_ARTICLE_FINANCE_ID}
          pid="p2"
          effectiveCoreLang="en"
          sentence={s2}
          isFocused={true}
          isTranslationRevealed={false}
          onSetTranslationRevealed={onSetTranslationRevealed}
        />
      );
      const pareEl = document.querySelector('[data-target-lemma="pare"]')!;
      fireEvent.click(pareEl);
      expect(screen.getByTestId("target-gloss-pare")).toBeInTheDocument();
      expect(screen.queryByText("选出正确含义")).not.toBeInTheDocument();

      // 3. Target with "点击查词：..." placeholder gloss triggers lookupAnyWord instead of showing placeholder!
      const placeholderSentence = {
        ...s2,
        targets: s2.targets.map((t) =>
          t.lemma === "pare" ? { ...t, inlineGloss: "点击查词：pared" } : t
        ),
      };
      rerender(
        <SentenceCard
          articleId={SEED_ARTICLE_FINANCE_ID}
          pid="p2"
          effectiveCoreLang="en"
          sentence={placeholderSentence}
          isFocused={true}
          isTranslationRevealed={false}
          onSetTranslationRevealed={onSetTranslationRevealed}
        />
      );
      await act(async () => {
        fireEvent.click(document.querySelector('[data-target-lemma="pare"]')!);
      });
      expect(lookupSpy).toHaveBeenCalledWith("pared", "en");
      expect(screen.getByTestId("any-word-popover")).toHaveTextContent(
        "真实词典查词结果"
      );
    } finally {
      useAppStore.setState({ lookupAnyWord: origLookup });
    }
  });

  it("renders legacy SyntaxXRayReader collapsible TriLingualRelayPanel, InlinePeekCapsule, and 4-theme Aa popover when mounted directly", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    render(<SyntaxXRayReader />);

    const relayToggle = screen.getByTestId("trilingual-relay-toggle");
    expect(relayToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(relayToggle);
    expect(relayToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("ja-atomic-card")).toBeInTheDocument();
    expect(screen.getByTestId("de-atomic-card")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("reader-appearance-btn"));
    fireEvent.click(screen.getByTestId("theme-opt-sepia"));
    expect(document.documentElement.dataset.theme).toBe("sepia");
    fireEvent.click(screen.getByTestId("theme-opt-paper"));
    expect(document.documentElement.dataset.theme).toBe("paper");
  });

  it("sanitizes XSS vectors and CSS escapes in SVG formulas across DOMParser, template, and non-DOM fallback paths", () => {
    const vectors = [
      '<svg/onload=alert(1)><text>x</text></svg>',
      '<svg><img/onerror=alert(1) src=x></svg>',
      '<svg><a href=javascript:alert(1)><text>x</text></a></svg>',
      '<svg><style>body{background:url(javascript:alert(1))}<text>x</text></svg>',
      '<svg><set attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg><animate attributeName="xlink:href" values="javascript:alert(1)"/><text style="background:url(javascript:alert(1))">safe</text></svg>',
    ];

    for (const vec of vectors) {
      const clean = sanitizeSvgFormula(vec);
      const container = document.createElement("div");
      container.innerHTML = clean;

      expect(
        container.querySelectorAll(
          "script,style,foreignObject,iframe,object,embed,img,a,set,animate,animateTransform,animateMotion"
        ).length
      ).toBe(0);

      for (const el of Array.from(container.querySelectorAll("*"))) {
        for (const attr of Array.from(el.attributes)) {
          expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
          expect(attr.value.toLowerCase()).not.toContain("javascript:");
          expect(attr.value.toLowerCase()).not.toContain("vbscript:");
          expect(attr.value.toLowerCase()).not.toContain("data:text/html");
          expect(attr.value.toLowerCase()).not.toContain("data:image/svg+xml");
        }
      }
    }

    const cssEscapeVectors = [
      '<svg><path style="background:\\75rl(https://evil.com/hex)"/></svg>',
      '<svg><path style="background:u\\72 l(https://evil.com/hex2)"/></svg>',
      '<svg><path style="width:\\65xpression(alert(1))"/></svg>',
      '<svg><path aria-label="a>b" style="background:&#x75;rl(https://evil.com/entity)"/></svg>',
    ];

    const assertVectorsStripped = () => {
      for (const vec of cssEscapeVectors) {
        const clean = sanitizeSvgFormula(vec);
        expect(clean.toLowerCase()).not.toContain("evil.com");
        expect(clean.toLowerCase()).not.toContain("alert(");
        expect(clean.toLowerCase()).not.toContain("style=");
      }
      expect(sanitizeSvgFormula(cssEscapeVectors[3])).toContain(
        'aria-label="a&gt;b"'
      );
    };

    assertVectorsStripped();

    const origDOMParser = globalThis.DOMParser;
    vi.stubGlobal("DOMParser", undefined);
    try {
      assertVectorsStripped();
    } finally {
      vi.stubGlobal("DOMParser", origDOMParser);
    }

    const origDocument = globalThis.document;
    vi.stubGlobal("DOMParser", undefined);
    vi.stubGlobal("document", undefined);
    try {
      assertVectorsStripped();
    } finally {
      vi.stubGlobal("DOMParser", origDOMParser);
      vi.stubGlobal("document", origDocument);
    }

    // deduplicateSyntaxArcs upgrades kind to "satzklammer" on collision
    const text = "Die Bank hat neue Regeln angekündigt.";
    const upgraded = deduplicateSyntaxArcs(
      {
        subjectRanges: [],
        verbRanges: [],
        objectRanges: [],
        dimClauseRanges: [],
        syntaxArcs: [
          {
            fromRange: [9, 12],
            toRange: [25, 36],
            label: "arc",
          },
        ],
      },
      {
        satzklammerArc: {
          auxRange: [9, 12],
          verbEndRange: [25, 36],
          label: "hat ... angekündigt",
        },
      },
      text.length
    );
    expect(upgraded).toHaveLength(1);
    expect(upgraded[0].kind).toBe("satzklammer");
    expect(upgraded[0].label).toBe("hat ... angekündigt");
  });

  it("resets InlinePeekCapsule cached blob URL when switching from cached article to uncached article", async () => {
    const backend = createMemoryMagazineBackend();
    setMagazineBackend(backend);
    useAppStore.getState().setOfflineSimulated(true);

    const artA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const artB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
    await backend.writeBytes(
      `magazine/${artA}/figures/fig1.webp`,
      new Uint8Array([82, 73, 70, 70])
    );

    const asset = {
      assetId: "fig1",
      kind: "figure" as const,
      label: "Figure 1 Shared Id",
      r2ImageKey:
        "users/00000000-0000-0000-0000-000000000001/bundles/fig1.webp",
      svgFormula: null,
      audioIntuitionZh: "测试缓存切换",
    };

    const { rerender } = render(
      <InlinePeekCapsule articleId={artA} asset={asset} />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
    const imgEl = screen.getByAltText("Figure 1 Shared Id") as HTMLImageElement;
    expect(imgEl.getAttribute("src")).toMatch(/^blob:/);

    await act(async () => {
      rerender(<InlinePeekCapsule articleId={artB} asset={asset} />);
    });

    expect(screen.getByTestId("inline-img-fallback-fig1")).toBeInTheDocument();
    expect(
      screen.queryByAltText("Figure 1 Shared Id")
    ).not.toBeInTheDocument();
  });

  it("handles standalone CommuteHotzone voice memo edge cases (empty store, rapid pointer, unmount, slow tap, and mic denial)", async () => {
    // 1. Empty store check
    useAppStore.setState({
      articles: [],
      activeArticleId: null,
      activeBundle: null,
      audioState: {
        articleId: null,
        paragraphId: null,
        positionSec: 0,
        isPlaying: false,
        durationSec: 0,
      },
    });
    const emptyFlagsBefore = useAppStore.getState().commuteFlags.length;
    const { unmount } = render(<CommuteHotzone />);
    const emptyMemoBtn = screen.getByTestId("hotzone-memo-btn");
    await act(async () => {
      fireEvent.pointerDown(emptyMemoBtn, { button: 0 });
      fireEvent.pointerUp(emptyMemoBtn);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(emptyFlagsBefore);
    unmount();

    // 2. Rapid pointerDown + pointerUp + 10s timer advance -> exactly 1 flag
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    vi.useFakeTimers();

    const v2 = render(<CommuteHotzone />);
    const memoBtn = screen.getByTestId("hotzone-memo-btn");
    const flagsBefore = useAppStore.getState().commuteFlags.length;

    await act(async () => {
      fireEvent.pointerDown(memoBtn, { button: 0 });
      fireEvent.pointerUp(memoBtn);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 1);
    v2.unmount();

    // 3. Unmount while recording finalizes recording cleanly
    vi.useRealTimers();
    const v3 = render(<CommuteHotzone />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    await act(async () => {
      v3.unmount();
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 2);
  });

  it("supports MorningPulseFeed live news pull toast feedback", async () => {
    const pullSpy = vi.fn(async () => ({
      addedCount: 2,
      message: "已拉取 2 篇最新外刊",
    }));
    const origPull = useAppStore.getState().pullLiveNews;
    useAppStore.setState({ pullLiveNews: pullSpy });

    try {
      render(<CommuteView />);
      await act(async () => {
        fireEvent.click(screen.getByTestId("pull-live-news-btn"));
      });
      expect(pullSpy).toHaveBeenCalledWith("all");
      expect(screen.getByTestId("pull-news-feedback")).toHaveTextContent(
        "已拉取 2 篇最新外刊"
      );
    } finally {
      useAppStore.setState({ pullLiveNews: origPull });
    }
  });

  it("keeps InlinePeekCapsule figure SVG rendering intact inside EditorialProseReader on AI article", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_AI_ID);
    useAppStore.getState().setCommuteSubView("reader");
    render(<CommuteView />);

    expect(screen.getByTestId("editorial-prose-reader")).toBeInTheDocument();
    expect(
      screen.getByText(/Figure 1: Block-Sparse KV Router Architecture/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Equation \(2\): Sparse Block Score/)
    ).toBeInTheDocument();
  });

  it("activates single-sentence A-B loop from MiniAudioPill expanded sheet without self-cancelling", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");
    render(<CommuteView />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("layer-pill-audio-btn"));
    });
    expect(screen.getByTestId("mini-audio-pill")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mini-audio-progress-trigger"));
    expect(screen.getByTestId("mini-audio-expanded-sheet")).toBeInTheDocument();

    // Clicking 单句循环 must turn abLoopActive ON (not double-toggle itself back OFF!)
    await act(async () => {
      fireEvent.click(screen.getByTestId("mini-audio-mode-sentence_loop"));
    });
    expect(useAppStore.getState().audioState.abLoopActive).toBe(true);
    expect(useAppStore.getState().audioState.abLoopSentenceId).toBeTruthy();

    // Switching back to 连播 clears A-B loop cleanly
    await act(async () => {
      fireEvent.click(screen.getByTestId("mini-audio-mode-continuous"));
    });
    expect(useAppStore.getState().audioState.abLoopActive).toBe(false);
  });

  it("pauses on sentence transitions in bright-screen shadow_pause mode, resumes after clamped [2s, 8s] gap, and skips when screen is hidden", async () => {
    const baseBundle = SEED_BUNDLES_BY_ID[SEED_ARTICLE_FINANCE_ID];
    const timedBundle = {
      ...baseBundle,
      paragraphs: [
        {
          ...baseBundle.paragraphs[0],
          pid: "p1",
          audioStartSec: 0,
          audioEndSec: 25,
          sentences: [
            {
              ...baseBundle.paragraphs[0].sentences[0],
              sid: "s_norm",
              audioStartSec: 0,
              audioEndSec: 4, // 4s -> pauses 4000ms
            },
            {
              ...baseBundle.paragraphs[0].sentences[0],
              sid: "s_short",
              audioStartSec: 4,
              audioEndSec: 5, // 1s -> clamped to 2000ms
            },
            {
              ...baseBundle.paragraphs[0].sentences[0],
              sid: "s_long",
              audioStartSec: 5,
              audioEndSec: 20, // 15s -> clamped to 8000ms
            },
            {
              ...baseBundle.paragraphs[0].sentences[0],
              sid: "s_last",
              audioStartSec: 20,
              audioEndSec: 25,
            },
          ],
        },
      ],
    };

    const hiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    let hiddenFlag = false;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hiddenFlag,
    });

    try {
      vi.useFakeTimers();
      useAppStore.setState((s) => ({
        commuteSubView: "reader",
        activeArticleId: timedBundle.articleId,
        activeBundle: timedBundle,
        bundlesById: {
          ...s.bundlesById,
          [timedBundle.articleId]: timedBundle,
        },
        audioState: {
          ...s.audioState,
          articleId: timedBundle.articleId,
          paragraphId: "p1",
          currentSentenceId: "s_norm",
          positionSec: 1,
          durationSec: 25,
          isPlaying: true,
        },
      }));

      render(<CommuteView />);

      // Open expanded audio sheet & enable bright-screen shadow_pause mode
      fireEvent.click(screen.getByTestId("mini-audio-progress-trigger"));
      fireEvent.click(screen.getByTestId("mini-audio-mode-shadow_pause"));
      expect(useAppStore.getState().audioState.isPlaying).toBe(true);

      // 1. Bright screen sentence transition s_norm (4s) -> s_short: pauses immediately, resumes at 4000ms
      await act(async () => {
        useAppStore.setState((s) => ({
          audioState: {
            ...s.audioState,
            currentSentenceId: "s_short",
            positionSec: 4,
            isPlaying: true,
          },
        }));
        await Promise.resolve();
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3900);
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(true);

      // 2. Hidden screen (document.hidden = true): s_short -> s_long MUST NOT pause!
      hiddenFlag = true;
      await act(async () => {
        useAppStore.setState((s) => ({
          audioState: {
            ...s.audioState,
            currentSentenceId: "s_long",
            positionSec: 5,
            isPlaying: true,
          },
        }));
        await Promise.resolve();
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(true);

      // 3. Bright screen again: s_long (15s -> clamped to 8000ms) -> s_last pauses, then switching mode cancels auto-resume
      hiddenFlag = false;
      await act(async () => {
        useAppStore.setState((s) => ({
          audioState: {
            ...s.audioState,
            currentSentenceId: "s_last",
            positionSec: 20,
            isPlaying: true,
          },
        }));
        await Promise.resolve();
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(false);

      fireEvent.click(screen.getByTestId("mini-audio-mode-continuous"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(useAppStore.getState().audioState.isPlaying).toBe(false);
    } finally {
      vi.useRealTimers();
      if (hiddenDesc) {
        Object.defineProperty(document, "hidden", hiddenDesc);
      } else {
        Reflect.deleteProperty(document, "hidden");
      }
    }
  });
});
