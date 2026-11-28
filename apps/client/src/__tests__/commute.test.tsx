import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommuteHotzone,
  CommuteView,
  InlinePeekCapsule,
  ReviewHub,
  deduplicateSyntaxArcs,
  getDeterministicMcqOptions,
  sanitizeSvgFormula,
  segmentSentenceText,
} from "@/features/commute";
import {
  clearPendingWorkbenchAnchor,
  writePendingWorkbenchAnchor,
} from "@/features/workbench/types";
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

describe("M4.2 Reading, Review & Listening Experience (F17)", () => {
  beforeEach(() => {
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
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

  it("renders calm editorial MorningPulseFeed without telemetry clutter, filters by language, excludes COLD_ARCHIVE, and opens audio/reader cleanly", async () => {
    const coldArticle = {
      ...useAppStore.getState().articles[0],
      id: "99999999-9999-4999-8999-999999999999",
      funnel_stage: "COLD_ARCHIVE" as const,
      title: "Archived Old Story Should Not Appear",
    };
    useAppStore.setState((s) => ({
      articles: [...s.articles, coldArticle],
    }));

    render(<CommuteView />);

    expect(
      screen.getByTestId(`morning-digest-card-${SEED_ARTICLE_DIGEST_ID}`)
    ).toBeInTheDocument();
    expect(
      screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Archived Old Story Should Not Appear")
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/999\+/)).not.toBeInTheDocument();

    // No duplicate telemetry card or banned jargon on feed
    expect(screen.queryByTestId("offline-sim-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sync-magazine-btn")).not.toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(BANNED_JARGON_RE);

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

    // Play morning digest -> audio starts and floating mini-player appears
    await act(async () => {
      fireEvent.click(
        screen.getByTestId(`play-digest-${SEED_ARTICLE_DIGEST_ID}`)
      );
    });
    expect(useAppStore.getState().audioState.articleId).toBe(
      SEED_ARTICLE_DIGEST_ID
    );
    expect(screen.getByTestId("commute-hotzone")).not.toHaveAttribute("hidden");

    // Click Finance card -> opens reader
    await act(async () => {
      fireEvent.click(
        screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
      );
    });
    expect(useAppStore.getState().commuteSubView).toBe("reader");
    expect(useAppStore.getState().activeArticleId).toBe(
      SEED_ARTICLE_FINANCE_ID
    );
  });

  it("syncs paragraph spotlight and auto-scroll on audio seek, and handles folded L1 concepts & Inline Peek", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_AI_ID);
    useAppStore.getState().setCommuteSubView("reader");
    useAppStore.getState().setOfflineSimulated(true);

    render(<CommuteView />);

    // Folded background concept p1 is collapsed initially
    const foldedBtn = screen.getByTestId("folded-concept-p1");
    expect(foldedBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByTestId("sentence-card-s1")
    ).not.toBeInTheDocument();

    fireEvent.click(foldedBtn);
    expect(foldedBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("sentence-card-s1")).toBeInTheDocument();

    // Audio play + seek to p2 (26s)
    await act(async () => {
      await useAppStore
        .getState()
        .playArticleParagraph(SEED_ARTICLE_AI_ID, "p1", 0);
      await useAppStore.getState().seekAudio(26);
    });

    const p2El = document.querySelector('[data-pid="p2"]');
    expect(p2El).toHaveAttribute("data-active-audio", "true");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();

    // Inline Peek capsules collapsed by default -> expand formula & figure
    const formulaCapsule = screen.getByTestId("inline-peek-eq_sparse_attn");
    expect(
      screen.queryByTestId("inline-svg-eq_sparse_attn")
    ).not.toBeInTheDocument();
    fireEvent.click(within(formulaCapsule).getByRole("button"));
    expect(screen.getByTestId("inline-svg-eq_sparse_attn")).toBeInTheDocument();
    expect(
      screen.getByText(/筛选后的子集 K_B 替代全量序列 K/)
    ).toBeInTheDocument();

    const figCapsule = screen.getByTestId("inline-peek-fig_sparse_router");
    await act(async () => {
      fireEvent.click(within(figCapsule).getByRole("button"));
    });
    expect(
      screen.getByTestId("inline-svg-fig_sparse_router")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("inline-img-fallback-fig_sparse_router")
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/图1展示路由头先对KV块做粗粒度打分/)
    ).toBeInTheDocument();
  });

  it("uses progressive-disclosure sentence strip for syntax highlighting (45% dimmed clause + SVG arc), LingQ word underlines, MCQ, Slash Mastered, and Paragraph Pass", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    // Zero resting micro-toolbar clutter before tapping a sentence
    expect(
      screen.queryByTestId("sentence-actions-s1")
    ).not.toBeInTheDocument();

    // Tap s1 -> shows compact inline micro-strip -> tap 句法 -> enables syntax view & SVG arc
    const s1Card = screen.getByTestId("sentence-card-s1");
    fireEvent.click(s1Card);
    expect(screen.getByTestId("sentence-actions-s1")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("toggle-xray-s1"));
    expect(s1Card).toHaveAttribute("data-xray-active", "true");
    expect(screen.getByTestId("satzklammer-svg")).toBeInTheDocument();

    // Verify 45% opacity dim class present in s1 while targets remain intact
    const s1Html = screen.getByTestId("sentence-raw-s1").innerHTML;
    expect(s1Html).toContain("opacity-45");

    // Tier 0 (tail): subtle dotted underline, NEVER injects bulky inline gloss box mid-sentence
    expect(screen.queryByTestId("tier0-gloss-tail")).not.toBeInTheDocument();
    const tailEl = document.querySelector('[data-target-lemma="tail"]')!;
    expect(tailEl).toHaveAttribute("data-scaffold-tier", "0");
    expect(tailEl.className).toContain("decoration-dotted");

    // Tier 1 (pare) -> 2-option context check
    const pareEl = document.querySelector('[data-target-lemma="pare"]')!;
    expect(pareEl).toHaveAttribute("data-scaffold-tier", "1");
    fireEvent.click(pareEl);
    const popoverPare = screen.getByTestId("target-popover-pare");
    expect(popoverPare).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(popoverPare).getByText("削减仓位"));
    });
    expect(
      within(popoverPare).getByText(/答对了，已记录/)
    ).toBeInTheDocument();

    // Tier 2 (anticipate) -> subtle tint bg-amber-400/12
    const anticipateEl = document.querySelector(
      '[data-target-lemma="anticipate"]'
    )!;
    expect(anticipateEl.className).toContain("bg-amber-400/12");

    // Tier 3 (repo) -> completely clean plain text, clickable for silent lookup
    const repoEl = document.querySelector('[data-target-lemma="repo"]')!;
    expect(repoEl.className).not.toContain("bg-amber-400/12");
    expect(repoEl.className).not.toContain("underline");
    await act(async () => {
      fireEvent.click(repoEl);
    });
    expect(
      useAppStore
        .getState()
        .lexicalLedger.find((r) => r.lemma === "repo")?.lapses
    ).toBeGreaterThanOrEqual(1);

    // Slash Mastered on tail -> tier=3, S=365
    fireEvent.click(tailEl);
    await act(async () => {
      fireEvent.click(screen.getByTestId("slash-mastered-tail"));
    });
    const tailRow = useAppStore
      .getState()
      .lexicalLedger.find((r) => r.lemma === "tail");
    expect(tailRow?.scaffold_tier).toBe(3);
    expect(tailRow?.fsrs_stability).toBe(365);

    // Paragraph pass on p1 without clicking anticipate -> anticipate upgrades
    const antBefore =
      useAppStore
        .getState()
        .lexicalLedger.find((r) => r.lemma === "anticipate")?.reps ?? 0;
    await act(async () => {
      fireEvent.click(screen.getByTestId("pass-paragraph-p1"));
    });
    const antAfter =
      useAppStore
        .getState()
        .lexicalLedger.find((r) => r.lemma === "anticipate")?.reps ?? 0;
    expect(antAfter).toBe(antBefore + 1);
  });

  it("reveals single-sentence zhTranslation via toggle, long-press, and swipe-right, triggers lookup Lapse, and auto-collapses on scroll/switch", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    // 1. Swipe-right on s1 reveals translation & triggers silent lookup for Tier 2 'anticipate'
    const s1Card = screen.getByTestId("sentence-card-s1");
    await act(async () => {
      fireEvent.pointerDown(s1Card, { clientX: 20, clientY: 50, button: 0 });
      fireEvent.pointerUp(s1Card, { clientX: 90, clientY: 52, button: 0 });
    });
    expect(
      screen.getByTestId("sentence-translation-s1")
    ).toBeInTheDocument();
    expect(
      useAppStore
        .getState()
        .lexicalLedger.find((r) => r.lemma === "anticipate")?.lapses
    ).toBeGreaterThanOrEqual(1);

    // 2. Focus s2 and open s2 translation -> auto-collapses s1
    fireEvent.click(screen.getByTestId("sentence-card-s2"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("toggle-translation-s2"));
    });
    expect(
      screen.queryByTestId("sentence-translation-s1")
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("sentence-translation-s2")
    ).toBeInTheDocument();

    // 3. Scrolling reader auto-collapses translation
    fireEvent.scroll(screen.getByTestId("syntax-xray-reader"));
    expect(
      screen.queryByTestId("sentence-translation-s2")
    ).not.toBeInTheDocument();

    // 4. Long-press (>=450ms) reveals translation
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.pointerDown(s1Card, { clientX: 40, clientY: 40, button: 0 });
      vi.advanceTimersByTime(500);
      fireEvent.pointerUp(s1Card, { clientX: 40, clientY: 40, button: 0 });
    });
    expect(
      screen.getByTestId("sentence-translation-s1")
    ).toBeInTheDocument();
  });

  it("renders collapsible TriLingualRelayPanel (JA hideFurigana, verbLego, falseFriends, DE compoundSplits, DiglotWeave) and toggles kana/phonemes & Aa furigana", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    // Collapsible by default -> expand
    const relayToggle = screen.getByTestId("trilingual-relay-toggle");
    expect(relayToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(relayToggle);
    expect(relayToggle).toHaveAttribute("aria-expanded", "true");

    const jaCard = screen.getByTestId("ja-atomic-card");
    expect(jaCard).toBeInTheDocument();
    expect(within(jaCard).getByText("意識された")).toBeInTheDocument();
    expect(within(jaCard).getAllByText(/不調/).length).toBeGreaterThanOrEqual(1);
    // hideFurigana: false -> reading shown
    expect(within(jaCard).getByText("べいちょうききんり")).toBeInTheDocument();

    // Click kana chip 'ゆ'
    const yuBtn = within(jaCard).getByRole("button", { name: "ゆ" });
    expect(useAppStore.getState().unlockedKana).not.toContain("ゆ");
    fireEvent.click(yuBtn);
    expect(useAppStore.getState().unlockedKana).toContain("ゆ");

    // Click DE phoneme 'st' -> toggles off
    const deCard = screen.getByTestId("de-atomic-card");
    expect(within(deCard).getByText("Anleiherenditen")).toBeInTheDocument();
    const stBtn = within(deCard).getByRole("button", { name: "st" });
    fireEvent.click(stBtn);
    expect(useAppStore.getState().unlockedPhonemes).not.toContain("st");

    // Switch to MORNING_DIGEST -> verify DIGLOT_WEAVE + jaAtomic hideFurigana
    await act(async () => {
      await useAppStore.getState().selectArticle(SEED_ARTICLE_DIGEST_ID);
    });
    expect(screen.getByTestId("diglot-weave-s1")).toBeInTheDocument();
    const digestJaCard = screen.getByTestId("ja-atomic-card");
    // 日銀 has hideFurigana: true -> reading 'にちぎん' hidden in auto mode
    expect(
      within(digestJaCard).queryByText("にちぎん")
    ).not.toBeInTheDocument();

    // Open Aa Appearance popover and switch furigana to 'show' -> 'にちぎん' appears
    fireEvent.click(screen.getByTestId("reader-appearance-btn"));
    fireEvent.click(screen.getByTestId("furigana-mode-show"));
    expect(within(digestJaCard).getByText("にちぎん")).toBeInTheDocument();

    // Switch to German L1_PULSE -> focus sentence and toggle 句法 -> verify Satzklammer SVG on DE_S1
    await act(async () => {
      await useAppStore.getState().selectArticle(SEED_ARTICLE_DE_ID);
    });
    fireEvent.click(screen.getByTestId("sentence-card-s1"));
    fireEvent.click(screen.getByTestId("toggle-xray-s1"));
    expect(screen.getByTestId("satzklammer-svg")).toBeInTheDocument();
  });

  it("handles integrated floating audio mini-player Flag & 10s Voice Memo (hold + release and offline outbox)", async () => {
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    // Open floating audio mini-player via reader top bar audio button
    await act(async () => {
      fireEvent.click(screen.getByTestId("reader-audio-toggle-btn"));
    });
    expect(screen.getByTestId("commute-hotzone")).not.toHaveAttribute("hidden");

    const initialFlagCount = useAppStore.getState().commuteFlags.length;
    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-flag-btn"));
    });
    expect(useAppStore.getState().commuteFlags.length).toBe(
      initialFlagCount + 1
    );
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLE_FINANCE_ID)?.is_pinned
    ).toBe(true);
    expect(useAppStore.getState().pendingOutboxCount).toBeGreaterThanOrEqual(1);

    // 10s Voice Memo pointerDown -> pointerUp
    const memoBtn = screen.getByTestId("hotzone-memo-btn");
    await act(async () => {
      fireEvent.pointerDown(memoBtn, { button: 0 });
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    await act(async () => {
      fireEvent.pointerUp(memoBtn);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags[0].voice_memo_transcript).toBe(
      "[语音备忘待转写]"
    );
  });

  it("supports FsrsFastDeck (lexical review, 已掌握, and thesis cards) & FluencyLoopPlayer + Plain-Chinese & Personal-Phase Compliance", async () => {
    render(<CommuteView />);

    // 1. Fast Deck
    fireEvent.click(screen.getByTestId("commute-tab-fast_deck"));
    expect(screen.getByTestId("fsrs-fast-deck")).toBeInTheDocument();
    expect(screen.getByTestId("lexical-card-tail")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("reveal-lexical-answer"));
    expect(
      screen.getByText(/missed by a couple basis points/)
    ).toBeInTheDocument();

    // Slash Mastered on 'tail' -> S=365, tier=3
    await act(async () => {
      fireEvent.click(screen.getByTestId("fast-deck-slash-btn"));
    });
    const tailRow = useAppStore
      .getState()
      .lexicalLedger.find((r) => r.lemma === "tail");
    expect(tailRow?.scaffold_tier).toBe(3);
    expect(tailRow?.fsrs_stability).toBe(365);

    // Review next lexical card ('pare') with 记得 (3)
    const pareBefore =
      useAppStore.getState().lexicalLedger.find((r) => r.lemma === "pare")
        ?.fsrs_stability ?? 0;
    await act(async () => {
      fireEvent.click(screen.getByTestId("lex-rate-3"));
    });
    const pareAfter =
      useAppStore.getState().lexicalLedger.find((r) => r.lemma === "pare")
        ?.fsrs_stability ?? 0;
    expect(pareAfter).toBeGreaterThan(pareBefore);

    // Switch to thesis cards (笔记卡片)
    fireEvent.click(screen.getByTestId("fast-deck-tab-thesis"));
    expect(
      screen.getByText(/想一想：这里的关键环节是什么？/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("reveal-thesis-answer"));
    expect(screen.getByText(/反方观点/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId("thesis-rate-4"));
    });
    expect(useAppStore.getState().pendingOutboxCount).toBeGreaterThanOrEqual(3);

    // 2. Fluency Loop
    fireEvent.click(screen.getByTestId("commute-tab-fluency_loop"));
    expect(screen.getByTestId("fluency-loop-player")).toBeInTheDocument();
    expect(screen.getAllByText(/已保留音频/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/三语/).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/tri_relay/)).not.toBeInTheDocument();
    expect(
      screen.getByTestId(`fluency-item-${SEED_ARTICLE_DIGEST_ID}`)
    ).toBeInTheDocument();

    // Promote finance article into fluency_loop
    await act(async () => {
      fireEvent.click(
        screen.getByTestId(`promote-fluency-${SEED_ARTICLE_FINANCE_ID}`)
      );
    });
    expect(
      screen.getByTestId(`fluency-item-${SEED_ARTICLE_FINANCE_ID}`)
    ).toBeInTheDocument();

    // Play fluency track
    await act(async () => {
      fireEvent.click(screen.getByTestId("fluency-play-pause-btn"));
    });
    expect(useAppStore.getState().audioState.isPlaying).toBe(true);

    // Plain-Chinese & Personal-phase compliance
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).not.toMatch(BANNED_JARGON_RE);
    expect(bodyText).not.toMatch(FORBIDDEN_PHASE_RE);
  });

  it("handles Tier 1 wrong MCQ lapse, cached InlinePeek image bytes, 10s memo auto-stop, and fluency track removal", async () => {
    // 1. Cached .webp image in InlinePeekCapsule
    const backend = createMemoryMagazineBackend();
    setMagazineBackend(backend);
    await backend.writeBytes(
      `magazine/${SEED_ARTICLE_AI_ID}/figures/fig_sparse_router.webp`,
      new Uint8Array([82, 73, 70, 70])
    );

    await useAppStore.getState().selectArticle(SEED_ARTICLE_AI_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    // Wrong MCQ answer on p2 'prune' (Tier 1)
    const pruneEl = document.querySelector('[data-target-lemma="prune"]')!;
    fireEvent.click(pruneEl);
    const popoverPrune = screen.getByTestId("target-popover-prune");
    await act(async () => {
      fireEvent.click(within(popoverPrune).getByText("预先填充"));
    });
    expect(
      within(popoverPrune).getByText(/答错了，稍后会再复习/)
    ).toBeInTheDocument();

    // Expand cached InlinePeek figure -> renders <img> instead of fallback
    const figCapsule = screen.getByTestId("inline-peek-fig_sparse_router");
    await act(async () => {
      fireEvent.click(within(figCapsule).getByRole("button"));
    });
    expect(
      screen.getByAltText("Figure 1: Block-Sparse KV Router Architecture")
    ).toBeInTheDocument();

    // 2. Open floating audio mini-player -> 10s Voice Memo auto-stop at 10s
    await act(async () => {
      fireEvent.click(screen.getByTestId("reader-audio-toggle-btn"));
    });
    vi.useFakeTimers();
    const memoBtn = screen.getByTestId("hotzone-memo-btn");
    await act(async () => {
      fireEvent.click(memoBtn);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags[0].voice_memo_transcript).toBe(
      "[语音备忘待转写]"
    );

    // 3. Remove from Fluency Loop
    vi.useRealTimers();
    fireEvent.click(screen.getByTestId("commute-tab-fluency_loop"));
    await act(async () => {
      fireEvent.click(
        screen.getByTestId(`remove-fluency-${SEED_ARTICLE_DIGEST_ID}`)
      );
    });
    expect(
      screen.queryByTestId(`fluency-item-${SEED_ARTICLE_DIGEST_ID}`)
    ).not.toBeInTheDocument();
  });

  it("sanitizes XSS vectors in SVG formulas with DOM allowlist and upgrades satzklammer arc kind on collision", () => {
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

    const legitimateSvg =
      '<svg viewBox="0 0 120 40"><defs><linearGradient id="grad" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/></linearGradient></defs><text x="10" y="24" fill="url(#grad)">E=mc^2</text></svg>';
    const cleanLegit = sanitizeSvgFormula(legitimateSvg);
    expect(cleanLegit).toContain("<svg");
    expect(cleanLegit).toContain("linearGradient");
    expect(cleanLegit).toContain("E=mc^2");

    // deduplicateSyntaxArcs upgrades kind to "satzklammer" on collision with untyped xray arc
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

  it("auto-collapses sentence translation on window scroll and uses single clean sticky reader top bar without overlap", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    const topBar = screen.getByTestId("reader-top-bar");
    expect(topBar.style.top).toContain("--commute-header-offset");

    fireEvent.click(screen.getByTestId("sentence-card-s1"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("toggle-translation-s1"));
    });
    expect(screen.getByTestId("sentence-translation-s1")).toBeInTheDocument();

    fireEvent.scroll(window);
    expect(
      screen.queryByTestId("sentence-translation-s1")
    ).not.toBeInTheDocument();
  });

  it("prevents stuck voice memo on empty store and prevents duplicate flags on rapid pointerDown + pointerUp + 10s timer", async () => {
    // Empty store check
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

    // Rapid pointerDown + pointerUp + 10s timer advance -> exactly 1 flag
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    vi.useFakeTimers();

    render(<CommuteHotzone />);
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
  });

  it("does not skip next lexical card in FsrsFastDeck when current card graduates to Tier 3", async () => {
    const baseRow = useAppStore.getState().lexicalLedger[0];
    useAppStore.setState({
      lexicalLedger: [
        {
          ...baseRow,
          id: "lex-alpha",
          lemma: "alpha",
          scaffold_tier: 2,
          fsrs_stability: 15,
        },
        {
          ...baseRow,
          id: "lex-beta",
          lemma: "beta",
          scaffold_tier: 1,
          fsrs_stability: 5,
        },
        {
          ...baseRow,
          id: "lex-gamma",
          lemma: "gamma",
          scaffold_tier: 0,
          fsrs_stability: 1,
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

  it("disables Tier 1 MCQ option buttons after first selection to prevent duplicate answerMcq", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    render(<CommuteView />);

    const pareEl = document.querySelector('[data-target-lemma="pare"]')!;
    fireEvent.click(pareEl);

    const popoverPare = screen.getByTestId("target-popover-pare");
    const opt1 = within(popoverPare).getByRole("button", { name: "削减仓位" });
    const opt2 = within(popoverPare).getByRole("button", { name: "成对匹配" });

    await act(async () => {
      fireEvent.click(opt1);
    });

    expect(opt1).toBeDisabled();
    expect(opt2).toBeDisabled();

    const mcqCountBefore = useAppStore
      .getState()
      .outbox.filter(
        (e) => e.type === "fsrs_event" && e.payload.kind === "mcq_answer"
      ).length;

    await act(async () => {
      fireEvent.click(opt2);
    });

    const mcqCountAfter = useAppStore
      .getState()
      .outbox.filter(
        (e) => e.type === "fsrs_event" && e.payload.kind === "mcq_answer"
      ).length;

    expect(mcqCountBefore).toBe(1);
    expect(mcqCountAfter).toBe(1);
  });

  it("preserves active voice memo across fast_deck tab switch and stops cleanly via click or 10s timer", async () => {
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    // 1. Start in reader -> switch to fast_deck -> switch back to reader -> click stop
    render(<CommuteView />);
    const flagsBefore = useAppStore.getState().commuteFlags.length;

    await act(async () => {
      fireEvent.click(screen.getByTestId("reader-audio-toggle-btn"));
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);

    fireEvent.click(screen.getByTestId("commute-tab-fast_deck"));
    expect(screen.getByTestId("fsrs-fast-deck")).toBeInTheDocument();
    expect(screen.getByTestId("commute-hotzone")).toHaveAttribute("hidden");
    expect(useAppStore.getState().isRecordingMemo).toBe(true);

    fireEvent.click(screen.getByTestId("commute-tab-reader"));
    expect(screen.getByTestId("commute-hotzone")).not.toHaveAttribute("hidden");

    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 1);
    expect(useAppStore.getState().commuteFlags[0].voice_memo_transcript).toBe(
      "[语音备忘待转写]"
    );

    // 2. Start in reader -> switch to fast_deck -> switch back to reader -> 10s auto-stop timer
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);

    fireEvent.click(screen.getByTestId("commute-tab-fast_deck"));
    fireEvent.click(screen.getByTestId("commute-tab-reader"));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 2);
  });

  it("recovers cleanly when standalone CommuteHotzone mounts with isRecordingMemo=true or unmounts mid-recording", async () => {
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);

    // 1. Mount while store is already recording -> click stops cleanly
    await act(async () => {
      await useAppStore.getState().startVoiceMemo();
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);

    const flagsBefore = useAppStore.getState().commuteFlags.length;
    const { unmount } = render(<CommuteHotzone />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 1);
    unmount();

    // 2. Mount while store is already recording -> pointerDown stops cleanly without restarting
    await act(async () => {
      await useAppStore.getState().startVoiceMemo();
    });
    const view2 = render(<CommuteHotzone />);
    await act(async () => {
      fireEvent.pointerDown(screen.getByTestId("hotzone-memo-btn"), {
        button: 0,
      });
      fireEvent.pointerUp(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 2);
    view2.unmount();

    // 3. Unmount while recording -> finalizes recording so store is not wedged on remount
    const view3 = render(<CommuteHotzone />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    await act(async () => {
      view3.unmount();
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(flagsBefore + 3);
  });

  it("strips unclosed and external CSS url(...) in SVG attributes across DOMParser, template, and non-DOM fallback paths", () => {
    const unclosedVectors = [
      '<svg><path style="background:url(https://evil.com/unclosed"/></svg>',
      '<svg><path d="M0 0" fill="url(https://evil.com/unclosed"/></svg>',
      '<svg><path style="fill:url(#grad1); background:url(https://evil.com/unclosed"/></svg>',
    ];
    const safeSvg =
      '<svg viewBox="0 0 10 10"><path d="M0 0" fill="url(#grad1)"/></svg>';

    const assertSanitized = () => {
      for (const vec of unclosedVectors) {
        const clean = sanitizeSvgFormula(vec);
        expect(clean.toLowerCase()).not.toContain("evil.com");
        expect(clean.toLowerCase()).not.toContain("style=");
        expect(clean.toLowerCase()).not.toContain("fill=");
      }
      const cleanSafe = sanitizeSvgFormula(safeSvg);
      expect(cleanSafe).toContain("url(#grad1)");
      expect(cleanSafe).toContain('d="M0 0"');
    };

    // 1. Default DOMParser path
    assertSanitized();

    // 2. <template> fallback path (DOMParser unavailable)
    const origDOMParser = globalThis.DOMParser;
    vi.stubGlobal("DOMParser", undefined);
    try {
      assertSanitized();
    } finally {
      vi.stubGlobal("DOMParser", origDOMParser);
    }

    // 3. Non-DOM regex/allowlist fallback path (DOMParser and document unavailable)
    const origDocument = globalThis.document;
    vi.stubGlobal("DOMParser", undefined);
    vi.stubGlobal("document", undefined);
    try {
      assertSanitized();
    } finally {
      vi.stubGlobal("DOMParser", origDOMParser);
      vi.stubGlobal("document", origDocument);
    }
  });

  it("handles unmount while startVoiceMemo is pending with immediate remount, external stop on standalone CommuteHotzone, and slow >300ms stop tap", async () => {
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    // 1. Unmount while startVoiceMemo is pending -> immediate remount BEFORE resolve -> resolve -> click on remount starts cleanly
    const origStartVoiceMemo = useAppStore.getState().startVoiceMemo;
    let resolvePendingStart!: (val: boolean) => void;
    let startCallCount = 0;
    const startSpy = vi.fn(async (flagId?: string) => {
      startCallCount += 1;
      if (startCallCount === 1) {
        return await new Promise<boolean>((resolve) => {
          resolvePendingStart = (ok: boolean) => {
            useAppStore.setState({ isRecordingMemo: ok });
            resolve(ok);
          };
        });
      }
      return origStartVoiceMemo(flagId);
    });
    useAppStore.setState({ startVoiceMemo: startSpy });

    try {
      const viewA = render(<CommuteView />);
      await act(async () => {
        fireEvent.click(screen.getByTestId("reader-audio-toggle-btn"));
      });
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
      expect(startSpy).toHaveBeenCalledTimes(1);

      // Unmount and immediately remount BEFORE startVoiceMemo resolves
      viewA.unmount();
      const viewB = render(<CommuteView />);

      await act(async () => {
        resolvePendingStart(true);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(useAppStore.getState().isRecordingMemo).toBe(false);

      await act(async () => {
        fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
      });
      expect(startSpy).toHaveBeenCalledTimes(2);
      expect(useAppStore.getState().isRecordingMemo).toBe(true);

      // Stop cleanly and restore store
      await act(async () => {
        fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
      });
      expect(useAppStore.getState().isRecordingMemo).toBe(false);
      viewB.unmount();
    } finally {
      useAppStore.setState({ startVoiceMemo: origStartVoiceMemo });
    }

    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);

    // 2. Standalone CommuteHotzone mounted with isRecordingMemo=true -> stopped externally -> click starts new recording
    await act(async () => {
      await useAppStore.getState().startVoiceMemo();
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);

    const standalone = render(<CommuteHotzone />);
    const flagsBeforeExternalStop = useAppStore.getState().commuteFlags.length;
    await act(async () => {
      await useAppStore.getState().stopVoiceMemoAndFlag({
        articleId: SEED_ARTICLE_FINANCE_ID,
        paragraphId: "p1",
        trackHint: "both",
      });
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);
    expect(useAppStore.getState().commuteFlags).toHaveLength(
      flagsBeforeExternalStop + 1
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("hotzone-memo-btn"));
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    expect(useAppStore.getState().commuteFlags).toHaveLength(
      flagsBeforeExternalStop + 1
    );
    standalone.unmount();

    // 3. Slow >300ms stop tap (pointerDown -> advanceTimersByTime(350) -> pointerUp -> click) does not restart recording
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    vi.useFakeTimers();

    const slowTapView = render(<CommuteHotzone />);
    const memoBtn = screen.getByTestId("hotzone-memo-btn");
    await act(async () => {
      fireEvent.click(memoBtn);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);

    await act(async () => {
      fireEvent.pointerDown(memoBtn, { button: 0 });
      await vi.advanceTimersByTimeAsync(350);
      fireEvent.pointerUp(memoBtn);
      fireEvent.click(memoBtn);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(false);

    // Also verify a subsequent standalone click (after fallback timer clears) starts a new recording cleanly
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      fireEvent.click(memoBtn);
    });
    expect(useAppStore.getState().isRecordingMemo).toBe(true);
    slowTapView.unmount();
  });

  it("neutralizes CSS hex escapes, HTML entity url(, and quoted '>' attributes across DOMParser, template, and non-DOM fallback", () => {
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
      const quotedGtClean = sanitizeSvgFormula(cssEscapeVectors[3]);
      expect(quotedGtClean).toContain('aria-label="a&gt;b"');
    };

    // 1. DOMParser path
    assertVectorsStripped();

    // 2. <template> fallback path (DOMParser unavailable)
    const origDOMParser = globalThis.DOMParser;
    vi.stubGlobal("DOMParser", undefined);
    try {
      assertVectorsStripped();
    } finally {
      vi.stubGlobal("DOMParser", origDOMParser);
    }

    // 3. Non-DOM regex/allowlist fallback path (DOMParser and document unavailable)
    const origDocument = globalThis.document;
    vi.stubGlobal("DOMParser", undefined);
    vi.stubGlobal("document", undefined);
    try {
      assertVectorsStripped();
    } finally {
      vi.stubGlobal("DOMParser", origDOMParser);
      vi.stubGlobal("document", origDocument);
    }
  });

  it("supports ReviewHub 3-segment switching, CommuteView embeddedMode='read' with onReaderModeChange, and Aa reading prefs", async () => {
    // 1. ReviewHub 3-segment tabs
    const reviewView = render(<ReviewHub />);
    expect(screen.getByTestId("review-hub")).toBeInTheDocument();
    expect(screen.getByTestId("lexical-card-tail")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("review-tab-thesis"));
    expect(screen.getByText(/要点回忆/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("review-tab-fluency"));
    expect(screen.getByTestId("fluency-loop-player")).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(BANNED_JARGON_RE);
    reviewView.unmount();

    // 2. CommuteView embeddedMode="read" notifies shell when entering/exiting reader & hides standalone tab bar
    const onReaderModeChange = vi.fn();
    render(
      <CommuteView
        embeddedMode="read"
        onReaderModeChange={onReaderModeChange}
      />
    );
    expect(screen.queryByTestId("commute-tab-feed")).not.toBeInTheDocument();
    expect(onReaderModeChange).toHaveBeenLastCalledWith(false);

    await act(async () => {
      fireEvent.click(
        screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
      );
    });
    expect(onReaderModeChange).toHaveBeenLastCalledWith(true);
    // Opening an article at rest (audio idle) must NOT auto-scroll the header offscreen
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();

    // 3. Aa Appearance popover updates reading preferences (3 book themes, font size, font family)
    fireEvent.click(screen.getByTestId("reader-appearance-btn"));
    fireEvent.click(screen.getByTestId("theme-opt-night"));
    expect(document.documentElement.dataset.theme).toBe("night");
    fireEvent.click(screen.getByTestId("fontsize-opt-lg"));
    expect(
      document.documentElement.style.getPropertyValue("--reader-font-size")
    ).toBe("19px");
    fireEvent.click(screen.getByTestId("theme-opt-ink"));
    expect(document.documentElement.dataset.theme).toBe("ink");
    fireEvent.click(screen.getByTestId("theme-opt-paper"));
    expect(document.documentElement.dataset.theme).toBe("paper");

    // Exit reader -> notifies false
    fireEvent.click(screen.getByTestId("reader-back-btn"));
    expect(onReaderModeChange).toHaveBeenLastCalledWith(false);
  });

  it("supports Mobile Study Bottom Sheet, PurifyModal note saving, safe local-pdf URL badge, pending anchor jump, toggleable read/fluency status, and TTS notice", async () => {
    clearPendingWorkbenchAnchor();
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    // 1. Notes -> 查看原文 anchor (no openStudySheet) highlights & scrolls WITHOUT blocking reader with study sheet
    const financeFlag = useAppStore
      .getState()
      .commuteFlags.find((f) => f.article_id === SEED_ARTICLE_FINANCE_ID);
    expect(financeFlag).toBeDefined();
    writePendingWorkbenchAnchor({
      articleId: SEED_ARTICLE_FINANCE_ID,
      paragraphId: financeFlag!.paragraph_id,
    });

    const onNavigateNotes = vi.fn();
    useAppStore.setState({
      ttsNotice: "系统缺少日语离线语音包，请在设置中下载。",
    });

    const notesJumpView = render(
      <CommuteView onNavigateNotes={onNavigateNotes} />
    );
    expect(
      document.querySelector(`[data-pid="${financeFlag!.paragraph_id}"]`)
    ).toHaveAttribute("data-flag-highlighted", "true");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
    expect(screen.queryByTestId("mobile-study-sheet")).not.toBeInTheDocument();
    notesJumpView.unmount();

    // 2. 待回顾 flag anchor (openStudySheet: true) highlights p2 AND auto-opens mobile study sheet
    writePendingWorkbenchAnchor({
      articleId: SEED_ARTICLE_FINANCE_ID,
      paragraphId: financeFlag!.paragraph_id,
      openStudySheet: true,
    });

    const view = render(<CommuteView onNavigateNotes={onNavigateNotes} />);

    // TTS notice displays and dismisses cleanly
    const notice = screen.getByTestId("reader-tts-notice");
    expect(notice).toHaveTextContent("系统缺少日语离线语音包");
    fireEvent.click(within(notice).getByRole("button", { name: "关闭语音提示" }));
    expect(screen.queryByTestId("reader-tts-notice")).not.toBeInTheDocument();

    // Pending flag anchor highlighted target paragraph & auto-opened mobile study sheet (prewarmed card exists)
    const anchoredPara = document.querySelector(
      `[data-pid="${financeFlag!.paragraph_id}"]`
    );
    expect(anchoredPara).toHaveAttribute("data-flag-highlighted", "true");
    expect(screen.getByTestId("mobile-study-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("study-drawer")).toBeInTheDocument();

    // Close study sheet, verify compliance, then re-open via top bar 精讲 button
    fireEvent.click(screen.getByRole("button", { name: "关闭精读面板" }));
    expect(screen.queryByTestId("mobile-study-sheet")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("reader-study-btn"));
    expect(screen.getByTestId("mobile-study-sheet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭精读面板" }));

    // Toggle 标为已读 <-> 已读完 and 加入听单 <-> 已在听单
    await act(async () => {
      fireEvent.click(screen.getByTestId("footer-mark-completed"));
    });
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLE_FINANCE_ID)?.read_status
    ).toBe("completed");
    await act(async () => {
      fireEvent.click(screen.getByTestId("footer-mark-completed"));
    });
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLE_FINANCE_ID)?.read_status
    ).toBe("unread");

    await act(async () => {
      fireEvent.click(screen.getByTestId("footer-add-fluency"));
    });
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLE_FINANCE_ID)?.read_status
    ).toBe("fluency_loop");
    await act(async () => {
      fireEvent.click(screen.getByTestId("footer-add-fluency"));
    });
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLE_FINANCE_ID)?.read_status
    ).toBe("completed");

    // Open PurifyModal from footer 保存为笔记 and verify dialog renders + saving works
    fireEvent.click(screen.getByTestId("footer-save-note"));
    const purifyDialog = screen.getByRole("dialog", { name: "保存为笔记卡片" });
    expect(purifyDialog).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(purifyDialog).getByRole("button", { name: /保存/ }));
      await Promise.resolve();
    });
    const gotoNotesBtn = within(purifyDialog).queryByRole("button", {
      name: /查看笔记|前往笔记/,
    });
    if (gotoNotesBtn) {
      fireEvent.click(gotoNotesBtn);
      expect(onNavigateNotes).toHaveBeenCalledTimes(1);
    } else {
      fireEvent.click(screen.getByRole("button", { name: "关闭笔记弹窗" }));
    }

    // Verify local-pdf:// is NEVER rendered as clickable <a href>
    const curBundle = useAppStore.getState().activeBundle!;
    const pdfBundle = {
      ...curBundle,
      sourceMeta: {
        ...curBundle.sourceMeta,
        originalUrl: "local-pdf://quarterly-report.pdf",
        hasLocalPdf: true,
      },
    };
    act(() => {
      useAppStore.setState((prev) => ({
        activeBundle: pdfBundle,
        bundlesById: { ...prev.bundlesById, [pdfBundle.articleId]: pdfBundle },
      }));
    });
    expect(document.querySelector('a[href^="local-pdf://"]')).toBeNull();
    expect(screen.getByText("本地 PDF")).toBeInTheDocument();

    const bodyText = document.body.textContent ?? "";
    expect(bodyText).not.toMatch(BANNED_JARGON_RE);
    expect(bodyText).not.toMatch(FORBIDDEN_PHASE_RE);
    view.unmount();
  });

  it("supports any-word lookup, pronunciation, adding to lexical ledger, sentence audioStartSec playback, and on-demand sentence translation", async () => {
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    // Patch s1 to have placeholder translation so clicking 译文 calls translateSentence
    const bundle = useAppStore.getState().activeBundle!;
    const p1 = bundle.paragraphs[0];
    const s1 = p1.sentences[0];
    const patchedBundle = {
      ...bundle,
      paragraphs: bundle.paragraphs.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              audioStartSec: 0,
              sentences: p.sentences.map((s, sIdx) =>
                sIdx === 0
                  ? { ...s, audioStartSec: 7, zhTranslation: "" }
                  : s
              ),
            }
          : p
      ),
    };
    useAppStore.setState((prev) => ({
      activeBundle: patchedBundle,
      bundlesById: {
        ...prev.bundlesById,
        [patchedBundle.articleId]: patchedBundle,
      },
    }));

    const speakSpy = vi.fn(async () => {});
    const playSpy = vi.fn(async () => {});
    const translateSpy = vi.fn(async () => "模拟自动生成的中文译文");
    const lookupSpy = vi.fn(async (raw: string, lang: "en" | "ja" | "de") => ({
      word: raw,
      lemma: raw.toLowerCase(),
      lang,
      phonetic: "/ˈtrɛʒəri/",
      zhGloss: "国债；财政部",
      inLedger: false,
      source: "heuristic" as const,
    }));

    const orig = {
      speakText: useAppStore.getState().speakText,
      playArticleParagraph: useAppStore.getState().playArticleParagraph,
      translateSentence: useAppStore.getState().translateSentence,
      lookupAnyWord: useAppStore.getState().lookupAnyWord,
    };
    useAppStore.setState({
      speakText: speakSpy,
      playArticleParagraph: playSpy,
      translateSentence: translateSpy,
      lookupAnyWord: lookupSpy,
    });

    let view: ReturnType<typeof render> | null = null;
    try {
      view = render(<CommuteView />);

      // 1. Tap a non-target word -> calls lookupAnyWord, opens popover, speaks word, adds to ledger
      const anyWordEl = document.querySelector("[data-any-word]") as HTMLElement;
      expect(anyWordEl).not.toBeNull();
      const tappedWord = anyWordEl.getAttribute("data-any-word")!;

      await act(async () => {
        fireEvent.click(anyWordEl);
      });
      expect(lookupSpy).toHaveBeenCalledWith(tappedWord, "en");
      const popover = screen.getByTestId("any-word-popover");
      expect(within(popover).getByText("国债；财政部")).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(within(popover).getByTestId("popover-speak-word-btn"));
      });
      expect(speakSpy).toHaveBeenCalledWith(tappedWord.toLowerCase(), "en");

      await act(async () => {
        fireEvent.click(within(popover).getByTestId("add-word-ledger-btn"));
        await Promise.resolve();
      });
      expect(
        useAppStore
          .getState()
          .lexicalLedger.some(
            (r) => r.lemma.toLowerCase() === tappedWord.toLowerCase()
          )
      ).toBe(true);
      expect(
        within(popover).getByText("已加入生词本复习计划")
      ).toBeInTheDocument();

      // 2. Focus s1 -> 朗读 passes sentence.audioStartSec (7), NOT paragraphAudioStartSec (0)
      fireEvent.click(screen.getByTestId(`sentence-card-${s1.sid}`));
      await act(async () => {
        fireEvent.click(screen.getByTestId(`play-sentence-${s1.sid}`));
        await Promise.resolve();
      });
      expect(playSpy).toHaveBeenCalledWith(
        SEED_ARTICLE_FINANCE_ID,
        p1.pid,
        7
      );

      // 3. Clicking 译文 on empty/placeholder translation invokes translateSentence
      await act(async () => {
        fireEvent.click(screen.getByTestId(`toggle-translation-${s1.sid}`));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(translateSpy).toHaveBeenCalledWith(
        SEED_ARTICLE_FINANCE_ID,
        p1.pid,
        s1.sid
      );

      // 4. Clicking 精讲 on focused sentence opens mobile study sheet
      fireEvent.click(screen.getByTestId(`study-sentence-${s1.sid}`));
      expect(screen.getByTestId("mobile-study-sheet")).toBeInTheDocument();
    } finally {
      view?.unmount();
      useAppStore.setState(orig);
    }
  });

  it("supports MorningPulseFeed live news pull, local voice memo playback on flags, and auto-return when last flag is resolved", async () => {
    const pullSpy = vi.fn(async () => ({
      addedCount: 2,
      message: "已拉取 2 篇最新外刊",
    }));
    const playMemoSpy = vi.fn(async () => true);

    const existingFlags = useAppStore.getState().commuteFlags;
    const singleFlag = {
      ...existingFlags[0],
      inbox_status: "pending" as const,
    };

    const origPull = useAppStore.getState().pullLiveNews;
    const origPlayMemo = useAppStore.getState().playVoiceMemo;
    useAppStore.setState({
      pullLiveNews: pullSpy,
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

    let view: ReturnType<typeof render> | null = null;
    try {
      view = render(<CommuteView />);

      // 1. Live news pull button
      await act(async () => {
        fireEvent.click(screen.getByTestId("pull-live-news-btn"));
      });
      expect(pullSpy).toHaveBeenCalledWith("all");
      expect(screen.getByTestId("pull-news-feedback")).toHaveTextContent(
        "已拉取 2 篇最新外刊"
      );

      // 2. Open 待回顾 -> play local voice memo -> resolve last flag -> auto-returns to feed
      fireEvent.click(screen.getByTestId("feed-filter-flags"));
      expect(screen.getByTestId("feed-flags-list")).toBeInTheDocument();

      const memoPlayBtn = screen.getByTestId(`play-flag-memo-${singleFlag.id}`);
      await act(async () => {
        fireEvent.click(memoPlayBtn);
      });
      expect(playMemoSpy).toHaveBeenCalledWith(singleFlag.id);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "标为完成" }));
      });
      expect(screen.queryByTestId("feed-flags-list")).not.toBeInTheDocument();
      expect(
        screen.getByTestId(`feed-card-${SEED_ARTICLE_FINANCE_ID}`)
      ).toBeInTheDocument();
    } finally {
      view?.unmount();
      useAppStore.setState({
        pullLiveNews: origPull,
        playVoiceMemo: origPlayMemo,
      });
    }
  });

  it("supports playback speed cycling, Android pointerCancel resilience during memo permission dialog, mic denial error toast, and TriLingualRelay atomic audio", async () => {
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    useAppStore.getState().setCommuteSubView("reader");

    // 1. Speed cycling in CommuteHotzone & Android pointerCancel while starting
    const origStartVoiceMemo = useAppStore.getState().startVoiceMemo;
    let resolveStart!: (ok: boolean) => void;
    let callCount = 0;
    const controlledStart = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return await new Promise<boolean>((resolve) => {
          resolveStart = (ok: boolean) => {
            useAppStore.setState({ isRecordingMemo: ok });
            resolve(ok);
          };
        });
      }
      // Second call simulates mic permission denied
      useAppStore.setState({ isRecordingMemo: false });
      return false;
    });
    useAppStore.setState({ startVoiceMemo: controlledStart });

    try {
      const view = render(<CommuteView />);
      await act(async () => {
        fireEvent.click(screen.getByTestId("reader-audio-toggle-btn"));
      });

      const speedBtn = screen.getByTestId("hotzone-speed-btn");
      expect(speedBtn).toHaveTextContent("1x");
      await act(async () => {
        fireEvent.click(speedBtn);
      });
      expect(useAppStore.getState().playbackRate).toBe(1.25);
      expect(speedBtn).toHaveTextContent("1.25x");

      // Simulate Android permission dialog triggering pointerCancel while startVoiceMemo is pending
      const memoBtn = screen.getByTestId("hotzone-memo-btn");
      fireEvent.pointerDown(memoBtn, { button: 0 });
      fireEvent.pointerCancel(memoBtn);
      await act(async () => {
        resolveStart(true);
        await Promise.resolve();
      });
      // Must remain recording rather than immediately aborting!
      expect(useAppStore.getState().isRecordingMemo).toBe(true);

      // Tap once to finish cleanly
      await act(async () => {
        fireEvent.click(memoBtn);
      });
      expect(useAppStore.getState().isRecordingMemo).toBe(false);

      // Second attempt: mic denied -> shows friendly Chinese permission message
      await act(async () => {
        fireEvent.click(memoBtn);
      });
      expect(screen.getByTestId("hotzone-feedback")).toHaveTextContent(
        "需要麦克风权限"
      );

      // 2. TriLingualRelayPanel JA/DE atomic playback buttons
      const playSpy = vi.fn(async () => {});
      const origPlay = useAppStore.getState().playArticleParagraph;
      act(() => {
        useAppStore.setState({ playArticleParagraph: playSpy });
      });
      try {
        fireEvent.click(screen.getByTestId("trilingual-relay-toggle"));
        fireEvent.click(screen.getByTestId("play-ja-atomic-btn"));
        expect(playSpy).toHaveBeenCalledWith(
          SEED_ARTICLE_FINANCE_ID,
          "p_ja_atomic",
          expect.any(Number)
        );
        fireEvent.click(screen.getByTestId("play-de-atomic-btn"));
        expect(playSpy).toHaveBeenCalledWith(
          SEED_ARTICLE_FINANCE_ID,
          "p_de_atomic",
          expect.any(Number)
        );
      } finally {
        act(() => {
          useAppStore.setState({ playArticleParagraph: origPlay });
        });
      }

      // 3. FluencyLoopPlayer speed cycling
      fireEvent.click(screen.getByTestId("commute-tab-fluency_loop"));
      const fluencySpeedBtn = screen.getByTestId("fluency-speed-btn");
      expect(fluencySpeedBtn).toHaveTextContent("1.25x");
      await act(async () => {
        fireEvent.click(fluencySpeedBtn);
      });
      expect(useAppStore.getState().playbackRate).toBe(1.5);
      view.unmount();
    } finally {
      useAppStore.setState({ startVoiceMemo: origStartVoiceMemo });
    }
  });

  it("supports FsrsFastDeck pronunciation, session progress/completion/restart, and ReviewHub onOpenArticle forwarding", async () => {
    const baseRow = useAppStore.getState().lexicalLedger[0];
    useAppStore.setState({
      lexicalLedger: [
        {
          ...baseRow,
          id: "lex-one",
          lemma: "tail",
          spoken_counterpart: "missed the mark",
          scaffold_tier: 1,
          fsrs_stability: 3,
        },
        {
          ...baseRow,
          id: "lex-two",
          lemma: "pare",
          spoken_counterpart: "trim down",
          scaffold_tier: 1,
          fsrs_stability: 3,
        },
      ],
    });

    const speakSpy = vi.fn(async () => {});
    const origSpeak = useAppStore.getState().speakText;
    useAppStore.setState({ speakText: speakSpy });

    const onOpenArticle = vi.fn();

    let view: ReturnType<typeof render> | null = null;
    try {
      view = render(<ReviewHub onOpenArticle={onOpenArticle} />);

      expect(screen.getByTestId("fast-deck-session-progress")).toHaveTextContent(
        "本轮已复习 0 / 2"
      );

      // Pronunciation for lemma & spoken counterpart
      fireEvent.click(screen.getByTestId("fast-deck-speak-lemma"));
      expect(speakSpy).toHaveBeenCalledWith("tail", baseRow.lang);
      fireEvent.click(screen.getByTestId("reveal-lexical-answer"));
      fireEvent.click(screen.getByTestId("fast-deck-speak-spoken"));
      expect(speakSpy).toHaveBeenCalledWith("missed the mark", baseRow.lang);

      // Complete both cards -> shows completion card -> restart works
      await act(async () => {
        fireEvent.click(screen.getByTestId("lex-rate-3"));
      });
      expect(screen.getByTestId("fast-deck-session-progress")).toHaveTextContent(
        "本轮已复习 1 / 2"
      );
      await act(async () => {
        fireEvent.click(screen.getByTestId("lex-rate-3"));
      });
      expect(screen.getByTestId("fast-deck-session-complete")).toHaveTextContent(
        "本轮复习完成"
      );

      fireEvent.click(screen.getByTestId("fast-deck-restart-session"));
      expect(screen.getByTestId("lexical-card-tail")).toBeInTheDocument();

      // ReviewHub forwards onOpenArticle to Thesis tab (查看原文)
      fireEvent.click(screen.getByTestId("review-tab-thesis"));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "查看原文" }));
      });
      expect(onOpenArticle).toHaveBeenCalledTimes(1);

      // ReviewHub forwards onOpenArticle to FluencyLoopPlayer (track click)
      fireEvent.click(screen.getByTestId("review-tab-fluency"));
      const digestArt = useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLE_DIGEST_ID)!;
      const fluencyRow = screen.getByTestId(
        `fluency-item-${SEED_ARTICLE_DIGEST_ID}`
      );
      await act(async () => {
        fireEvent.click(within(fluencyRow).getByText(digestArt.title));
      });
      expect(onOpenArticle).toHaveBeenCalledWith(SEED_ARTICLE_DIGEST_ID);
    } finally {
      view?.unmount();
      useAppStore.setState({ speakText: origSpeak });
    }
  });
});
