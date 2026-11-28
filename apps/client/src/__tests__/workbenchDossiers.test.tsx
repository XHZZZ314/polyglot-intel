import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
  SEED_COMMUTE_FLAGS,
} from "@/lib/seedData";
import { useAppStore } from "@/store/useAppStore";
import { WorkbenchView } from "@/features/workbench";
import { IngestionPanel } from "@/features/workbench/IngestionPanel";
import { sanitizeSvgFormula } from "@/features/workbench/types";
import { DossiersView } from "@/features/dossiers";

describe("M4.3 Desktop Reading Workbench & Knowledge Dossiers (F18, F19)", () => {
  let audioInstances: Array<{
    src: string;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
  }> = [];

  beforeEach(() => {
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    sessionStorage.clear();

    audioInstances = [];
    class MockAudio {
      src: string;
      play = vi.fn().mockResolvedValue(undefined);
      pause = vi.fn();
      constructor(src = "") {
        this.src = src;
        audioInstances.push(this);
      }
    }
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("jumps to flagged article & paragraph, hydrates prewarmed Blue/Gold cards, and resolves flags (F18)", async () => {
    render(<WorkbenchView initialView="reader" />);

    // First switch away to AI article
    const articleSelect = screen.getByLabelText("切换文章");
    fireEvent.change(articleSelect, { target: { value: SEED_ARTICLE_AI_ID } });
    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_AI_ID);
    });

    // Return to Reading Home and open the pending flags list
    fireEvent.click(screen.getByRole("button", { name: /文章列表/ }));
    fireEvent.click(screen.getByTestId("toggle-inbox-pill"));

    // Click the prewarmed Finance flag in DeepDiveInbox
    const flagItem = screen.getByTestId(
      `inbox-flag-${SEED_COMMUTE_FLAGS[0].id}`
    );
    expect(
      within(flagItem).getByText(/wider tail 是供给过剩还是交易商故意压价/)
    ).toBeInTheDocument();
    fireEvent.click(within(flagItem).getByRole("button", { name: "查看原文" }));

    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(
        SEED_ARTICLE_FINANCE_ID
      );
    });

    // Auto-entered reader with paragraph p1 highlighted & Study Drawer open
    const p1El = document.querySelector('[data-paragraph-id="p1"]');
    expect(p1El).toHaveAttribute("data-flag-highlighted", "true");

    // Prewarmed Track A Blue Card & False Friends rendered
    const trackAPanel = screen.getByTestId("track-a-panel");
    expect(
      within(trackAPanel).getByText(
        "The 10-year auction cleared with a 2.8bp tail."
      )
    ).toBeInTheDocument();
    expect(
      within(trackAPanel).getByText(/The 10-year sale tailed badly/)
    ).toBeInTheDocument();
    expect(
      within(trackAPanel).getByTestId("false-friends-alerts")
    ).toHaveTextContent("tail");

    // Switch drawer tab to 延伸思考 -> Prewarmed Track B Gold Card rendered
    fireEvent.click(screen.getByRole("tab", { name: "延伸思考" }));
    const prewarmedGold = screen.getByTestId("prewarmed-gold-card");
    expect(prewarmedGold).toHaveTextContent(
      "一级交易商受 SLR 与季末资产负债表约束"
    );
    expect(prewarmedGold).toHaveTextContent("若后续非农走弱");

    // Switch drawer tab to 本篇标记 and resolve the flag
    fireEvent.click(screen.getByRole("tab", { name: /本篇标记/ }));
    const drawerFlagItem = screen.getByTestId(
      `inbox-flag-${SEED_COMMUTE_FLAGS[0].id}`
    );
    fireEvent.click(
      within(drawerFlagItem).getByRole("button", { name: "标为完成" })
    );
    await waitFor(() => {
      expect(
        useAppStore
          .getState()
          .commuteFlags.find((f) => f.id === SEED_COMMUTE_FLAGS[0].id)
          ?.inbox_status
      ).toBe("resolved");
    });
    expect(
      screen.getByTestId(`flag-status-${SEED_COMMUTE_FLAGS[0].id}`)
    ).toHaveTextContent("已完成");

    // Filter tabs work
    fireEvent.click(screen.getByRole("tab", { name: "待整理" }));
    expect(
      screen.queryByTestId(`inbox-flag-${SEED_COMMUTE_FLAGS[0].id}`)
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "已完成" }));
    expect(
      screen.getByTestId(`inbox-flag-${SEED_COMMUTE_FLAGS[0].id}`)
    ).toBeInTheDocument();
  });

  it("supports URL, Bookmarklet, and validated drag-and-drop PDF ingestion (F18)", async () => {
    render(<WorkbenchView />);
    const initialCount = useAppStore.getState().articles.length;

    // 1. URL ingestion via Import Modal
    fireEvent.click(screen.getByRole("button", { name: "导入文章" }));
    let modal = screen.getByRole("dialog", { name: "导入文章" });
    fireEvent.change(within(modal).getByLabelText("文章链接"), {
      target: { value: "https://bis.org/speeches/sp2611.htm" },
    });
    fireEvent.change(within(modal).getByLabelText("文章标题（可选）"), {
      target: { value: "BIS Liquidity Speech" },
    });
    fireEvent.click(within(modal).getByRole("button", { name: "导入并阅读" }));

    await waitFor(() => {
      expect(useAppStore.getState().articles.length).toBe(initialCount + 1);
    });
    expect(useAppStore.getState().articles[0].title).toBe(
      "BIS Liquidity Speech"
    );
    expect(useAppStore.getState().articles[0].is_pinned).toBe(true);
    // Auto-switched to Full-Focus Reader
    expect(screen.getByTestId("full-focus-reader")).toBeInTheDocument();

    // 2. Bookmarklet / paste ingestion
    fireEvent.click(screen.getByRole("button", { name: /文章列表/ }));
    fireEvent.click(screen.getByRole("button", { name: "导入文章" }));
    modal = screen.getByRole("dialog", { name: "导入文章" });
    fireEvent.click(within(modal).getByRole("tab", { name: "粘贴正文" }));
    fireEvent.change(within(modal).getByLabelText("原文链接"), {
      target: { value: "https://ft.com/content/test-clip" },
    });
    fireEvent.change(within(modal).getByLabelText("粘贴标题"), {
      target: { value: "FT Repo Clip" },
    });
    fireEvent.change(within(modal).getByLabelText("粘贴正文内容"), {
      target: { value: "Repo rates spiked at quarter-end." },
    });
    fireEvent.click(within(modal).getByRole("button", { name: "导入正文" }));

    await waitFor(() => {
      expect(useAppStore.getState().articles.length).toBe(initialCount + 2);
    });
    expect(useAppStore.getState().articles[0].title).toBe("FT Repo Clip");

    // 3. PDF drag-and-drop validation (reject non-PDF, accept .pdf)
    fireEvent.click(screen.getByRole("button", { name: /文章列表/ }));
    fireEvent.click(screen.getByRole("button", { name: "导入文章" }));
    modal = screen.getByRole("dialog", { name: "导入文章" });
    fireEvent.click(within(modal).getByRole("tab", { name: "上传 PDF" }));
    const dropzone = within(modal).getByTestId("pdf-dropzone");

    const badFile = new File(["plain text"], "notes.txt", {
      type: "text/plain",
    });
    fireEvent.drop(dropzone, { dataTransfer: { files: [badFile] } });
    expect(await within(modal).findByRole("alert")).toHaveTextContent(
      "仅支持 .pdf 文件"
    );
    expect(useAppStore.getState().articles.length).toBe(initialCount + 2);

    const pdfFile = new File(["%PDF-1.4 mock"], "sparse-routing.pdf", {
      type: "",
    });
    fireEvent.drop(dropzone, { dataTransfer: { files: [pdfFile] } });
    await waitFor(() => {
      expect(useAppStore.getState().articles.length).toBe(initialCount + 3);
    });
    expect(useAppStore.getState().articles[0].title).toBe("sparse-routing.pdf");
    expect(useAppStore.getState().articles[0].original_url).toBe(
      "local-pdf://sparse-routing.pdf"
    );
  });

  it("replaces fake PDF panel with honest metadata badge + external link, renders folded L1 concept, SVG formula, and sentence selection (F18)", async () => {
    render(<WorkbenchView initialView="reader" />);

    // Study drawer is CLOSED by default on entry
    expect(screen.queryByTestId("study-drawer")).not.toBeInTheDocument();

    // Fake 查看原 PDF menu item must NEVER render
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    expect(
      screen.queryByRole("menuitem", { name: /查看原 PDF/ })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));

    // Switch to AI article (hasLocalPdf=true with external arXiv URL)
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_AI_ID },
    });
    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_AI_ID);
    });

    // Honest metadata badge & direct external source link replace fake PDF panel
    expect(screen.getByTestId("pdf-source-meta-badge")).toHaveTextContent(
      "PDF 已提取文本"
    );
    expect(screen.getByTestId("article-original-source-link")).toHaveAttribute(
      "href",
      "https://arxiv.org/abs/2601.04192"
    );
    expect(screen.queryByTestId("pdf-comparison-panel")).not.toBeInTheDocument();

    // Expand folded L1 concept banner in p1
    const foldedBtn = screen.getByRole("button", { name: /展开背景/ });
    fireEvent.click(foldedBtn);
    expect(screen.getByTestId("folded-l1-detail-p1")).toHaveTextContent(
      "scaled_dot_product_attention"
    );

    // SVG formula asset rendered safely
    const formulaBox = screen.getByTestId("svg-formula-eq_sparse_attn");
    expect(formulaBox.querySelector("svg")).not.toBeNull();
    expect(formulaBox.querySelector("script")).toBeNull();

    // Tap sentence s2 -> inline action bar -> click 精讲 to send to Track A/B drawer
    const s2Span = document.querySelector('[data-sentence-id="s2"]');
    expect(s2Span).not.toBeNull();
    fireEvent.click(s2Span!);
    const actionBar = screen.getByTestId("sentence-action-bar");
    fireEvent.click(within(actionBar).getByRole("button", { name: "精讲" }));

    expect(screen.getByTestId("study-drawer")).toBeInTheDocument();
    expect(screen.getByLabelText("待解析句子")).toHaveValue(
      "Block-sparse routing prunes low-salience key-value blocks before softmax normalization."
    );
  });

  it("shows direct paragraph-level cohesive bilingual translation without gray curtains and records FSRS lookup idempotently (F18)", async () => {
    render(<WorkbenchView initialView="reader" />);

    // Enable bilingual translation mode via top-bar 译 toggle
    fireEvent.click(screen.getByRole("button", { name: "双语译文" }));

    // Zero gray "轻点或横滑查看译文" curtains should be rendered
    expect(screen.queryByText("轻点或横滑查看译文")).not.toBeInTheDocument();
    expect(screen.getByTestId("para-bilingual-p1")).toBeInTheDocument();

    const s1Card = screen.getByTestId("glass-compare-p1-s1");
    const s2Card = screen.getByTestId("glass-compare-p2-s2");

    // Actual Chinese translations are immediately visible
    expect(s1Card.textContent?.trim().length).toBeGreaterThan(5);
    expect(s2Card.textContent?.trim().length).toBeGreaterThan(5);

    const beforeAnticipate = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "anticipate")!;
    expect(beforeAnticipate.scaffold_tier).toBe(2);
    const initialLapses = beforeAnticipate.lapses;

    // Click p1:s1 translation to log FSRS lookup once
    fireEvent.click(s1Card);

    await waitFor(() => {
      expect(s1Card).toHaveAttribute("data-revealed", "true");
    });
    expect(s2Card).toHaveAttribute("data-revealed", "false");

    const afterAnticipate = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "anticipate")!;
    expect(afterAnticipate.lapses).toBe(initialLapses + 1);
    expect(afterAnticipate.scaffold_tier).toBe(0);
    const outboxAfterFirst = useAppStore.getState().pendingOutboxCount;
    expect(outboxAfterFirst).toBeGreaterThanOrEqual(2); // tail + anticipate

    // Re-clicking already recorded p1:s1 must NOT duplicate lapses
    fireEvent.click(s1Card);
    expect(useAppStore.getState().pendingOutboxCount).toBe(outboxAfterFirst);

    // Clicking p2:s2 records p2:s2 once
    fireEvent.click(s2Card);

    await waitFor(() => {
      expect(s2Card).toHaveAttribute("data-revealed", "true");
    });
    expect(useAppStore.getState().pendingOutboxCount).toBeGreaterThan(
      outboxAfterFirst
    );

    // Switching to tri_relay digest normalizes "tri_relay" -> "en" on lookup
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_DIGEST_ID },
    });
    const digestCard = await screen.findByTestId("glass-compare-p1-s1");
    expect(digestCard).toHaveAttribute("data-revealed", "false");
    const lapsesBeforeDigest =
      useAppStore
        .getState()
        .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "entrench")
        ?.lapses ?? 0;
    fireEvent.click(digestCard);
    await waitFor(() => {
      expect(digestCard).toHaveAttribute("data-revealed", "true");
    });
    const entryAfterDigest = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "entrench");
    expect(entryAfterDigest).toBeDefined();
    expect(entryAfterDigest!.lapses).toBe(lapsesBeforeDigest + 1);
  });

  it("separates Track A dual TTS channels from Track B isolated collapsible subthreads (F18)", async () => {
    const previewSpy = vi.spyOn(useAppStore.getState(), "previewTts");
    render(<WorkbenchView initialView="reader" />);

    // Select first sentence -> open Study Drawer -> trigger Track A
    const s1Span = document.querySelector('[data-sentence-id="s1"]');
    expect(s1Span).not.toBeNull();
    fireEvent.click(s1Span!);
    fireEvent.click(
      within(screen.getByTestId("sentence-action-bar")).getByRole("button", {
        name: "精讲",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "分析表达" }));

    await waitFor(() => {
      expect(Object.keys(useAppStore.getState().trackAResults)).toHaveLength(1);
    });

    // Click independent Written & Spoken TTS preview buttons
    fireEvent.click(screen.getByRole("button", { name: "朗读书面表达" }));
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledWith(
        expect.objectContaining({ lang: "en", style: "written" })
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "朗读地道口语" }));
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledWith(
        expect.objectContaining({ lang: "en", style: "spoken" })
      );
    });
    expect(audioInstances).toHaveLength(2);
    expect(audioInstances[0].play).toHaveBeenCalledTimes(1);
    expect(audioInstances[1].play).toHaveBeenCalledTimes(1);

    // Switch to 延伸思考 (Track B) tab -> Finance quick-question chips
    fireEvent.click(screen.getByRole("tab", { name: "延伸思考" }));
    expect(screen.getByRole("button", { name: "影响路径" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "前提假设" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "历史对照" })).toBeInTheDocument();

    // Trigger two separate Track B chips -> two isolated subthreads
    fireEvent.click(screen.getByRole("button", { name: "影响路径" }));
    fireEvent.click(screen.getByRole("button", { name: "前提假设" }));

    await waitFor(() => {
      const threads = useAppStore.getState().trackBThreads;
      expect(
        threads[`${SEED_ARTICLE_FINANCE_ID}:transmission_path`]
      ).toHaveLength(1);
      expect(
        threads[`${SEED_ARTICLE_FINANCE_ID}:macro_assumptions`]
      ).toHaveLength(1);
    });

    // Track A results stay strictly untouched
    expect(Object.keys(useAppStore.getState().trackAResults)).toHaveLength(1);

    // Follow-up in chip 1 only appends to chip 1
    fireEvent.change(screen.getByLabelText("影响路径 追问"), {
      target: { value: "对隔夜回购有何滞后影响？" },
    });
    const subthread1 = screen.getByTestId("track-b-subthread-transmission_path");
    fireEvent.click(within(subthread1).getByRole("button", { name: "追问" }));

    await waitFor(() => {
      const threads = useAppStore.getState().trackBThreads;
      expect(
        threads[`${SEED_ARTICLE_FINANCE_ID}:transmission_path`]
      ).toHaveLength(2);
      expect(
        threads[`${SEED_ARTICLE_FINANCE_ID}:macro_assumptions`]
      ).toHaveLength(1);
    });

    // Collapsing chip 1 does NOT collapse chip 2
    fireEvent.click(
      within(subthread1).getByRole("button", { name: /影响路径/ })
    );
    expect(
      screen.queryByTestId("track-b-subthread-body-transmission_path")
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("track-b-subthread-body-macro_assumptions")
    ).toBeInTheDocument();

    // Switching to AI & Politics updates domain chips
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_AI_ID },
    });
    expect(
      await screen.findByRole("button", { name: "核心创新" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "局限与问题" })
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_DE_ID },
    });
    expect(
      await screen.findByRole("button", { name: "各方利弊" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "反方观点" })
    ).toBeInTheDocument();
  });

  it("saves note card into Dossiers, renders Timeline & Pro/Con comparison, updates FSRS, exports [[wikilink]] MD, and jumps back (F18, F19)", async () => {
    const initialCardCount = useAppStore.getState().thesisCards.length;
    const { unmount } = render(<WorkbenchView initialView="reader" />);

    // Open Study Drawer and click 保存为笔记
    fireEvent.click(screen.getByRole("button", { name: "精讲助手" }));
    fireEvent.click(
      within(screen.getByTestId("study-drawer")).getByRole("button", {
        name: "保存为笔记",
      })
    );
    const dialog = screen.getByRole("dialog", { name: "保存为笔记卡片" });

    fireEvent.change(within(dialog).getByLabelText("核心观点"), {
      target: { value: "季末一级交易商资本充足率制约拍卖承接深度。" },
    });
    fireEvent.change(within(dialog).getByLabelText("反方观点"), {
      target: { value: "美联储常备回购便利工具 (SRF) 可封顶隔夜利率上行风险。" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存笔记" }));

    await waitFor(() => {
      expect(useAppStore.getState().thesisCards.length).toBe(
        initialCardCount + 1
      );
    });

    // Navigate to Dossiers via confirmation CTA
    fireEvent.click(within(dialog).getByRole("button", { name: /查看笔记/ }));
    expect(useAppStore.getState().desktopTab).toBe("dossiers");
    unmount();

    // Render DossiersView standalone with zero required props
    const dossiersView = render(<DossiersView />);
    const timeline = screen.getByTestId("dossier-timeline");
    expect(timeline).toHaveTextContent(
      "季末一级交易商资本充足率制约拍卖承接深度。"
    );

    // Toggle 正反对比 (Steelman Wall)
    fireEvent.click(screen.getByRole("tab", { name: "正反对比" }));
    const wall = screen.getByTestId("steelman-wall");
    expect(wall).toHaveTextContent("主要观点");
    expect(wall).toHaveTextContent("反方观点");
    expect(wall).toHaveTextContent(
      "美联储常备回购便利工具 (SRF) 可封顶隔夜利率上行风险。"
    );

    // Return to 时间线 and rate FSRS Good (3 -> 记得)
    fireEvent.click(screen.getByRole("tab", { name: "时间线" }));
    const financeCard = useAppStore.getState().thesisCards[0];
    const prevStab = financeCard.fsrs_stability;
    const cardEl = screen.getByTestId(`thesis-card-${financeCard.id}`);
    fireEvent.click(within(cardEl).getByRole("button", { name: "记得" }));

    await waitFor(() => {
      const updated = useAppStore
        .getState()
        .thesisCards.find((c) => c.id === financeCard.id)!;
      expect(updated.fsrs_stability).toBeGreaterThan(prevStab);
    });
    expect(
      useAppStore
        .getState()
        .outbox.some(
          (e) => e.type === "fsrs_event" && e.payload.kind === "thesis_review"
        )
    ).toBe(true);

    // One-click Markdown export preserving [[wikilink]] in exported content
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL");
    fireEvent.click(screen.getByTestId("export-markdown-btn"));

    const exportStatus = await screen.findByTestId("markdown-export-status");
    expect(exportStatus).toHaveTextContent(
      "vault_export/us-treasury-liquidity-plumbing.md"
    );
    expect(exportStatus).toHaveTextContent("offline_download");
    const preview = screen.getByTestId("markdown-preview");
    expect(preview).toHaveTextContent("[[us-treasury-liquidity-plumbing]]");
    expect(preview).toHaveTextContent(`[[${SEED_ARTICLE_FINANCE_ID}#p1]]`);
    expect(createObjectUrlSpy).toHaveBeenCalled();

    // Exported badge stamped on card
    expect(
      screen.getByTestId(`exported-badge-${financeCard.id}`)
    ).toBeInTheDocument();

    // Jump back to Workbench from AI dossier card
    fireEvent.click(
      screen.getByTestId("dossier-item-long-context-sparse-attention")
    );
    const aiCardEl = await screen.findByTestId(
      "thesis-card-55555555-5555-4555-8555-555555555502"
    );
    fireEvent.click(within(aiCardEl).getByRole("button", { name: /查看原文/ }));

    await waitFor(() => {
      expect(useAppStore.getState().desktopTab).toBe("workbench");
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_AI_ID);
    });

    dossiersView.unmount();

    // Re-mounting WorkbenchView consumes pending anchor, auto-enters reader, and highlights p2
    render(<WorkbenchView />);
    await waitFor(() => {
      const p2El = document.querySelector('[data-paragraph-id="p2"]');
      expect(p2El).toHaveAttribute("data-flag-highlighted", "true");
    });
  });

  it("enforces personal-phase guardrails (zero login, signup, billing, or public plaza UI)", () => {
    const wbFeed = render(<WorkbenchView />);
    const wbFeedText = wbFeed.container.textContent ?? "";
    wbFeed.unmount();

    const wbReader = render(<WorkbenchView initialView="reader" />);
    const wbReaderText = wbReader.container.textContent ?? "";
    wbReader.unmount();

    const dv = render(<DossiersView />);
    const dvText = dv.container.textContent ?? "";
    dv.unmount();

    const combined = `${wbFeedText}\n${wbReaderText}\n${dvText}`.toLowerCase();
    const forbidden = [
      "/auth/login",
      "/auth/signup",
      "stripe",
      "subscription_billing",
      "public_plaza",
      "登录",
      "注册",
      "计费",
      "内容广场",
    ];
    for (const term of forbidden) {
      expect(combined).not.toContain(term);
    }
  });

  it("sanitizes SVG formulas with strict DOMParser allowlist (Probe 1D XSS regression)", () => {
    const vectors = [
      '<svg/onload=alert(1) viewBox="0 0 10 10"><text x="1" y="5">x</text></svg>',
      '<svg></svg><img/onerror=alert(1) src=x>',
      '<img/onerror=alert(1) src=x>',
      '<svg><script>alert(1)</script ></svg>',
      '<svg><iframe src="https://evil.example"></iframe></svg>',
      '<svg><a href="java&#x09;script:alert(1)"><text>x</text></a></svg>',
      '<svg><foreignObject><div>xss</div></foreignObject><object data="x"></object><embed src="x"/><style>body{}</style><use href="data:text/html,x"/></svg>',
    ];

    for (const payload of vectors) {
      const cleaned = sanitizeSvgFormula(payload);
      expect(cleaned.toLowerCase()).not.toContain("onload");
      expect(cleaned.toLowerCase()).not.toContain("onerror");
      expect(cleaned.toLowerCase()).not.toContain("<img");
      expect(cleaned.toLowerCase()).not.toContain("<script");
      expect(cleaned.toLowerCase()).not.toContain("<iframe");
      expect(cleaned.toLowerCase()).not.toContain("<foreignobject");
      expect(cleaned.toLowerCase()).not.toContain("<object");
      expect(cleaned.toLowerCase()).not.toContain("<embed");
      expect(cleaned.toLowerCase()).not.toContain("<style");
      expect(cleaned.toLowerCase()).not.toContain("<a");
      expect(cleaned.toLowerCase()).not.toContain("<use");
      expect(cleaned.toLowerCase()).not.toContain("javascript:");
      expect(cleaned.toLowerCase()).not.toContain("alert(1)");
    }

    // No <svg> element yields empty string
    expect(sanitizeSvgFormula('<img/onerror=alert(1) src=x>')).toBe("");

    // Safe SVG elements & geometry attributes are preserved
    const safe =
      '<svg viewBox="0 0 100 40" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop offset="0%" stop-color="#38bdf8"/></linearGradient></defs><path d="M0 0 L10 10" stroke="#38bdf8" stroke-width="2"/><text x="10" y="20" fill="url(#g)">Attn</text></svg>';
    const cleanedSafe = sanitizeSvgFormula(safe);
    expect(cleanedSafe).toContain("<svg");
    expect(cleanedSafe).toContain("viewBox=");
    expect(cleanedSafe).toContain("<linearGradient");
    expect(cleanedSafe).toContain("<path");
    expect(cleanedSafe).toContain("<text");
    expect(cleanedSafe).toContain("Attn");
  });

  it("prevents duplicate recordLookup lapses on same-tick double-click and swipe+click (Probe 3A regression)", async () => {
    render(<WorkbenchView initialView="reader" />);
    fireEvent.click(screen.getByRole("button", { name: "双语译文" }));

    const s1Card = screen.getByTestId("glass-compare-p1-s1");
    const s2Card = screen.getByTestId("glass-compare-p2-s2");

    const beforeAnticipate = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "anticipate")!;
    const initialAnticipateLapses = beforeAnticipate.lapses;

    // 1. Dispatch two synchronous native clicks in the same tick before React re-renders
    act(() => {
      s1Card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      s1Card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      expect(s1Card).toHaveAttribute("data-revealed", "true");
    });

    const afterAnticipate = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "anticipate")!;
    expect(afterAnticipate.lapses).toBe(initialAnticipateLapses + 1);
    expect(useAppStore.getState().pendingOutboxCount).toBe(2); // tail + anticipate once

    // 2. Swipe (>= 24px) followed immediately in same tick by synthesized click on p2:s2
    const beforePare = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "pare")!;
    const initialPareLapses = beforePare.lapses;

    act(() => {
      fireEvent.pointerDown(s2Card, { clientX: 10 });
      fireEvent.pointerUp(s2Card, { clientX: 60 });
      s2Card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      expect(s2Card).toHaveAttribute("data-revealed", "true");
    });

    const afterPare = useAppStore
      .getState()
      .lexicalLedger.find((l) => l.lang === "en" && l.lemma === "pare")!;
    expect(afterPare.lapses).toBe(initialPareLapses + 1);
    expect(useAppStore.getState().pendingOutboxCount).toBe(4); // 2 + (pare + repo once)
  });

  it("consumes initialAnchor once and allows switching articles afterwards (Probe 4B regression)", async () => {
    const { rerender } = render(
      <WorkbenchView
        initialAnchor={{ articleId: SEED_ARTICLE_AI_ID, paragraphId: "p2" }}
      />
    );

    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_AI_ID);
    });
    expect(document.querySelector('[data-paragraph-id="p2"]')).toHaveAttribute(
      "data-flag-highlighted",
      "true"
    );

    // Switch article via reader switcher
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_DE_ID },
    });

    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_DE_ID);
    });

    // Re-rendering with equivalent initialAnchor object must NOT snap back
    rerender(
      <WorkbenchView
        initialAnchor={{ articleId: SEED_ARTICLE_AI_ID, paragraphId: "p2" }}
      />
    );
    expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_DE_ID);
  });

  it("isolates selectedText and activeFlagId across null-text flags, sentence selection, and article switches (Probes 2A, 2B, 2C)", async () => {
    const nullFlagId = "44444444-4444-4444-8444-444444444499";
    useAppStore.setState((s) => ({
      commuteFlags: [
        ...s.commuteFlags,
        {
          id: nullFlagId,
          user_id: s.commuteFlags[0].user_id,
          article_id: SEED_ARTICLE_FINANCE_ID,
          paragraph_id: "p2",
          sentence_id: "s2",
          selected_text: null,
          audio_sec: 28,
          voice_memo_r2_key: null,
          voice_memo_transcript: "仅语音备忘",
          track_hint: "track_b_domain",
          prewarmed_blue_card: null,
          prewarmed_gold_card: null,
          inbox_status: "pending",
          created_at: new Date().toISOString(),
        },
      ],
    }));

    render(<WorkbenchView />);

    // Open flags list on Reading Home and select first flag with selected_text + prewarmed cards
    fireEvent.click(screen.getByTestId("toggle-inbox-pill"));
    const firstFlagEl = screen.getByTestId(
      `inbox-flag-${SEED_COMMUTE_FLAGS[0].id}`
    );
    fireEvent.click(within(firstFlagEl).getByRole("button", { name: "查看原文" }));

    await waitFor(() => {
      expect(screen.getByLabelText("待解析句子")).toHaveValue(
        SEED_COMMUTE_FLAGS[0].selected_text!
      );
    });
    fireEvent.click(screen.getByRole("tab", { name: "延伸思考" }));
    expect(screen.getByTestId("prewarmed-gold-card")).toBeInTheDocument();

    // Probe 2A: Clicking a flag with selected_text: null clears selectedText
    fireEvent.click(screen.getByRole("tab", { name: /本篇标记/ }));
    const nullFlagEl = screen.getByTestId(`inbox-flag-${nullFlagId}`);
    fireEvent.click(within(nullFlagEl).getByRole("button", { name: "查看原文" }));
    fireEvent.click(screen.getByRole("tab", { name: "语言解析" }));
    await waitFor(() => {
      expect(screen.getByLabelText("待解析句子")).toHaveValue("");
    });

    // Re-select first flag so prewarmed cards show again
    fireEvent.click(screen.getByRole("tab", { name: /本篇标记/ }));
    fireEvent.click(
      within(
        screen.getByTestId(`inbox-flag-${SEED_COMMUTE_FLAGS[0].id}`)
      ).getByRole("button", { name: "查看原文" })
    );
    fireEvent.click(screen.getByRole("tab", { name: "延伸思考" }));
    await waitFor(() => {
      expect(screen.getByTestId("prewarmed-gold-card")).toBeInTheDocument();
    });

    // Probe 2B: Clicking sentence 精讲 clears activeFlagId & stale prewarmed cards
    const s2Span = document.querySelector('[data-sentence-id="s2"]');
    expect(s2Span).not.toBeNull();
    fireEvent.click(s2Span!);
    fireEvent.click(
      within(screen.getByTestId("sentence-action-bar")).getByRole("button", {
        name: "精讲",
      })
    );
    expect(screen.getByLabelText("待解析句子")).not.toHaveValue("");
    fireEvent.click(screen.getByRole("tab", { name: "延伸思考" }));
    expect(screen.queryByTestId("prewarmed-gold-card")).not.toBeInTheDocument();

    // Probe 2C: Switching article via reader switcher clears selectedText
    fireEvent.click(screen.getByRole("tab", { name: "语言解析" }));
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_AI_ID },
    });
    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_AI_ID);
    });
    expect(screen.getByLabelText("待解析句子")).toHaveValue("");
  });

  it("preserves PurifyModal user edits across store dossier updates, renders custom Track B details, and handles empty store + duplicate expressions cleanly", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1. Custom Track B thread shows honest no-AI fallback when offline (no canned boilerplate)
    //    AND renders rich Markdown + 反方观点 + 背后前提 when real AI analysis is returned
    const wb = render(<WorkbenchView initialView="reader" />);
    fireEvent.click(screen.getByRole("button", { name: "精讲助手" }));
    fireEvent.click(screen.getByRole("tab", { name: "延伸思考" }));

    expect(screen.getByTestId("track-b-no-ai-banner")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("输入延伸问题"), {
      target: { value: "央行流动性工具能否覆盖非银机构？" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提问" }));

    const customThread = await screen.findByTestId("track-b-subthread-custom");
    expect(
      within(customThread).getByTestId("track-b-canned-blocked")
    ).toHaveTextContent("未连接实时 AI 引擎");

    // Inject a genuine AI Track B item into the custom thread -> renders Markdown + 反方观点 + 背后前提
    act(() => {
      const scopeKey = `${SEED_ARTICLE_FINANCE_ID}:custom`;
      useAppStore.setState((s) => ({
        trackBThreads: {
          ...s.trackBThreads,
          [scopeKey]: [
            {
              id: "real-ai-track-b-1",
              question: "SRF 机制如何覆盖非银机构？",
              chipType: "custom",
              domain: "finance",
              createdAt: new Date().toISOString(),
              response: {
                answer_markdown:
                  "### SRF 覆盖范围\n\n**核心机制**：通过一级交易商间接传导至 `repo` 市场。",
                causal_points: ["一级交易商可抵押美债换取隔夜流动性"],
                steelman_counter: "非银机构无法直接接入美联储窗口，季末仍可能出现短暂溢价。",
                assumptions: ["交易商资产负债表仍有边际中介意愿"],
              },
            },
          ],
        },
      }));
    });

    expect(customThread).toHaveTextContent("反方观点");
    expect(customThread).toHaveTextContent("背后前提");
    expect(customThread.textContent).not.toContain("###");
    expect(customThread.textContent).not.toContain("**");

    // Open PurifyModal, edit coreClaim, and mutate dossiers in store while open
    fireEvent.click(
      within(screen.getByTestId("study-drawer")).getByRole("button", {
        name: "保存为笔记",
      })
    );
    const dialog = screen.getByRole("dialog", { name: "保存为笔记卡片" });
    const claimInput = within(dialog).getByLabelText("核心观点");
    fireEvent.change(claimInput, { target: { value: "用户未提交的草稿修改" } });

    act(() => {
      useAppStore.setState((s) => ({
        dossiers: [...s.dossiers],
      }));
    });
    expect(claimInput).toHaveValue("用户未提交的草稿修改");
    wb.unmount();

    // 2. Duplicate key_foreign_expressions in DossierTimeline / SteelmanWall emit zero React key warnings
    act(() => {
      useAppStore.setState((s) => ({
        thesisCards: s.thesisCards.map((c, idx) =>
          idx === 0
            ? { ...c, key_foreign_expressions: ["dup_expr", "dup_expr"] }
            : c
        ),
      }));
    });
    const dv = render(<DossiersView />);
    fireEvent.click(screen.getByRole("tab", { name: "正反对比" }));
    dv.unmount();
    expect(errorSpy).not.toHaveBeenCalled();

    // 3. Empty store renders WorkbenchView & DossiersView without crashing
    useAppStore.setState({
      articles: [],
      activeArticleId: null,
      activeBundle: null,
      bundlesById: {},
      commuteFlags: [],
      dossiers: [],
      thesisCards: [],
    });
    const emptyWb = render(<WorkbenchView />);
    expect(emptyWb.container.textContent).toContain("暂无待读文章");
    emptyWb.unmount();

    const emptyDv = render(<DossiersView />);
    expect(emptyDv.container.textContent).toContain("该分类暂无笔记");
    emptyDv.unmount();
  });

  it("allows pasting multi-paragraph content without a URL and offers 1-tap paste fallback on URL failure", async () => {
    // 1. Paste content without URL in WorkbenchView modal
    const wb = render(<WorkbenchView />);
    const initialCount = useAppStore.getState().articles.length;

    fireEvent.click(screen.getByRole("button", { name: "导入文章" }));
    const modal = screen.getByRole("dialog", { name: "导入文章" });
    fireEvent.click(within(modal).getByRole("tab", { name: "粘贴正文" }));
    fireEvent.change(within(modal).getByLabelText("粘贴正文内容"), {
      target: {
        value:
          "Liquidity conditions tightened sharply across repo desks.\n\nDealers trimmed balance sheet exposure ahead of quarter-end.",
      },
    });
    fireEvent.click(within(modal).getByRole("button", { name: "导入正文" }));

    await waitFor(() => {
      expect(useAppStore.getState().articles.length).toBe(initialCount + 1);
    });
    expect(useAppStore.getState().activeBundle?.paragraphs.length).toBe(2);
    wb.unmount();

    // 2. Standalone IngestionPanel URL failure -> 1-tap 改为粘贴正文 pre-fills URL
    const failingUrl = vi
      .fn()
      .mockRejectedValue(new Error("目标网页存在付费墙，无法自动抓取。"));
    const noopBookmarklet = vi.fn();
    const noopPdf = vi.fn();
    render(
      <IngestionPanel
        onIngestUrl={failingUrl}
        onIngestBookmarklet={noopBookmarklet}
        onIngestPdf={noopPdf}
      />
    );
    fireEvent.change(screen.getByLabelText("文章链接"), {
      target: { value: "https://www.ft.com/content/paywalled-demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入并阅读" }));

    const fallbackBtn = await screen.findByTestId("fallback-to-paste-btn");
    fireEvent.click(fallbackBtn);
    expect(screen.getByLabelText("原文链接")).toHaveValue(
      "https://www.ft.com/content/paywalled-demo"
    );
  });

  it("supports desktop any-word lookup, add-to-ledger, offline figure SVG, Satzklammer SVG, relay audio, and non-link local-pdf badge", async () => {
    render(<WorkbenchView initialView="reader" />);

    // 1. Click a non-target word in Finance sentence s1 -> Word Popover + add to ledger
    const ledgerBefore = useAppStore.getState().lexicalLedger.length;
    const anyWordBtn = screen.getByTestId("any-word-p1-s1-Treasury");
    fireEvent.click(anyWordBtn);

    const addBtn = await screen.findByTestId("add-to-ledger-btn");
    expect(screen.getByTestId("popover-speak-word-btn")).toBeInTheDocument();
    fireEvent.click(addBtn);

    await waitFor(() => {
      expect(useAppStore.getState().lexicalLedger.length).toBeGreaterThanOrEqual(
        ledgerBefore + 1
      );
    });

    // 2. AI article renders offline figure SVG fallback cleanly
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_AI_ID },
    });
    const figSvg = await screen.findByTestId("svg-figure-fig_sparse_router");
    expect(figSvg.querySelector("svg")).not.toBeNull();

    // 3. German article with 句法 active renders Satzklammer SVG & compound splits
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_DE_ID },
    });
    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(SEED_ARTICLE_DE_ID);
    });
    fireEvent.click(screen.getByRole("button", { name: "阅读设置" }));
    fireEvent.click(screen.getByRole("switch"));
    expect(
      await screen.findByTestId("desktop-morphology-p1")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("desktop-satzklammer-svg-p1")
    ).toBeInTheDocument();

    // 4. Finance article exposes 朗读 buttons on both JA & DE relay cards
    fireEvent.change(screen.getByLabelText("切换文章"), {
      target: { value: SEED_ARTICLE_FINANCE_ID },
    });
    await waitFor(() => {
      expect(useAppStore.getState().activeArticleId).toBe(
        SEED_ARTICLE_FINANCE_ID
      );
    });
    fireEvent.click(screen.getByRole("button", { name: /相关外语报道/ }));
    const relayJaBtn = screen.getByTestId("play-relay-ja-btn");
    const relayDeBtn = screen.getByTestId("play-relay-de-btn");
    expect(relayJaBtn).toBeInTheDocument();
    expect(relayDeBtn).toBeInTheDocument();
    fireEvent.click(relayJaBtn);
    await waitFor(() => {
      expect(useAppStore.getState().audioState.paragraphId).toBe("p_ja_atomic");
    });

    // 5. Local PDF article shows non-link 本地 PDF badge (zero <a href="local-pdf://">)
    const pdfFile = new File(["%PDF-1.4 mock"], "local-note.pdf", {
      type: "application/pdf",
    });
    await act(async () => {
      await useAppStore
        .getState()
        .ingestPdf(pdfFile, { domain: "ai", title: "Local Note PDF" });
    });
    expect(await screen.findByTestId("local-pdf-badge")).toHaveTextContent(
      "本地 PDF"
    );
    expect(
      document.querySelector('a[href^="local-pdf://"]')
    ).toBeNull();
  });

  it("keeps floating mini-player visible when paused with speed toggle, plays voice memos in DeepDiveInbox, and creates/copies notes in DossiersView", async () => {
    const playMemoSpy = vi
      .spyOn(useAppStore.getState(), "playVoiceMemo")
      .mockResolvedValue(true);

    // Seed a local voice memo for the first commute flag
    act(() => {
      useAppStore.setState({
        localVoiceMemos: {
          [SEED_COMMUTE_FLAGS[0].id]: {
            flagId: SEED_COMMUTE_FLAGS[0].id,
            articleId: SEED_ARTICLE_FINANCE_ID,
            mimeType: "audio/webm",
            base64Data: "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
            durationSec: 4,
            createdAt: new Date().toISOString(),
          },
        },
      });
    });

    const wb = render(<WorkbenchView />);
    expect(screen.getByTestId("pull-live-news-btn")).toBeInTheDocument();

    // DeepDiveInbox displays ▶ 播放语音 button for recorded memo
    fireEvent.click(screen.getByTestId("toggle-inbox-pill"));
    const memoPlayBtn = screen.getByTestId(
      `play-voice-memo-${SEED_COMMUTE_FLAGS[0].id}`
    );
    fireEvent.click(memoPlayBtn);
    expect(playMemoSpy).toHaveBeenCalledWith(SEED_COMMUTE_FLAGS[0].id);

    // Start playback -> mini-player appears -> Pause keeps it visible -> Speed cycles -> Close hides it
    await act(async () => {
      await useAppStore
        .getState()
        .playArticleParagraph(SEED_ARTICLE_FINANCE_ID, "p1", 0);
    });
    const player = await screen.findByTestId("floating-audio-player");
    expect(player).toBeInTheDocument();

    fireEvent.click(within(player).getByRole("button", { name: "暂停" }));
    await waitFor(() => {
      expect(useAppStore.getState().audioState.isPlaying).toBe(false);
    });
    // Still visible after pause with 继续播放 control
    expect(screen.getByTestId("floating-audio-player")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("floating-audio-player")).getByRole("button", {
        name: "继续播放",
      })
    ).toBeInTheDocument();

    // Cycle playback speed 1x -> 1.25x
    fireEvent.click(screen.getByTestId("mini-player-speed-btn"));
    await waitFor(() => {
      expect(useAppStore.getState().playbackRate).toBe(1.25);
    });

    // Dismiss via × button
    fireEvent.click(screen.getByRole("button", { name: "关闭播放器" }));
    expect(
      screen.queryByTestId("floating-audio-player")
    ).not.toBeInTheDocument();
    wb.unmount();

    // DossiersView: + 新建笔记 opens PurifyModal & 复制 Markdown copies cleanly
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const beforeCards = useAppStore.getState().thesisCards.length;
    render(<DossiersView />);

    fireEvent.click(screen.getByTestId("copy-markdown-btn"));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId("create-note-btn"));
    const noteDialog = screen.getByRole("dialog", { name: "保存为笔记卡片" });
    fireEvent.change(within(noteDialog).getByLabelText("核心观点"), {
      target: { value: "直接在专题笔记页创建的新卡片。" },
    });
    fireEvent.click(within(noteDialog).getByRole("button", { name: "保存笔记" }));

    await waitFor(() => {
      expect(useAppStore.getState().thesisCards.length).toBe(beforeCards + 1);
    });
  });
});
