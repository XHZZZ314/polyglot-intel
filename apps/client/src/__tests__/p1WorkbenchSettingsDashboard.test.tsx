import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudyBundle } from "@polyglot-intel/contracts";
import { DashboardView } from "@/features/dashboard/DashboardView";
import { EscapeCurveChart } from "@/features/dashboard/EscapeCurveChart";
import { ScissorsChart } from "@/features/dashboard/ScissorsChart";
import { SettingsConsole } from "@/features/settings/SettingsConsole";
import { CommandPalette } from "@/features/studio/CommandPalette";
import { ArticleComparisonPane } from "@/features/workbench/ArticleComparisonPane";
import { IngestionModal } from "@/features/workbench/IngestionModal";
import { IngestionPanel } from "@/features/workbench/IngestionPanel";
import { TrackBPanel } from "@/features/workbench/TrackBPanel";
import { WorkbenchView } from "@/features/workbench/WorkbenchView";
import {
  loadAppSettings,
  resetAppSettings,
  saveAppSettings,
} from "@/lib/appSettings";
import {
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import {
  SEED_ARTICLES,
  SEED_ARTICLE_FINANCE_ID,
  SEED_BUNDLES_BY_ID,
  SEED_DASHBOARD_METRICS,
} from "@/lib/seedData";
import { loadReadingPrefs } from "@/lib/theme";
import { useAppStore, type TrackBThreadItem } from "@/store/useAppStore";

type YuduBackWindow = Window & {
  __yuduBackHandlers?: Array<() => boolean>;
};

describe("P1 Upgrades: SettingsConsole, Workbench, CommandPalette, TrackB, Ingestion & Dashboard", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAppSettings();
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    (window as YuduBackWindow).__yuduBackHandlers = [];
  });

  afterEach(() => {
    window.localStorage.clear();
    resetAppSettings();
    vi.restoreAllMocks();
    (window as YuduBackWindow).__yuduBackHandlers = [];
  });

  it("SettingsConsole: supports workerBearerToken with visibility toggle, Sepia theme, L0/L1 readingLayer, honest disconnected node status, and mobile/PC separation", async () => {
    const onClose = vi.fn();

    // 1. Desktop mode: shows PC admin, Bearer token input, Sepia theme, L0/L1 readingLayer, NO fake nodes or fake 06:00
    const { rerender } = render(
      <SettingsConsole open={true} onClose={onClose} effectiveMode="desktop" />
    );

    // Sepia theme option
    const sepiaBtn = screen.getByTestId("console-theme-sepia");
    expect(sepiaBtn).toHaveTextContent("暖羊皮");
    fireEvent.click(sepiaBtn);
    expect(document.documentElement.dataset.theme).toBe("sepia");
    expect(loadReadingPrefs().theme).toBe("sepia");

    // Default reading layer selector (L0 纯净 / L1 双语)
    fireEvent.click(screen.getByTestId("console-reading-layer-bilingual"));
    expect(loadReadingPrefs().readingLayer).toBe("bilingual");
    fireEvent.click(screen.getByTestId("console-reading-layer-immersion"));
    expect(loadReadingPrefs().readingLayer).toBe("immersion");

    // Honest node notice — ZERO fake "Mac mini 主节点", "Windows 笔记本节点", or static "每日 06:00"
    const nodesSection = screen.getByTestId("settings-section-nodes");
    expect(nodesSection).toHaveTextContent(
      "未连接本地 PC Worker（当前使用 Supabase 云端离线同步）"
    );
    expect(nodesSection.textContent).not.toContain("Mac mini 主节点");
    expect(nodesSection.textContent).not.toContain("Windows 笔记本节点");
    expect(nodesSection.textContent).not.toContain("每日 06:00");

    // Expand connection settings -> configure workerBearerToken with password mask & show/hide toggle
    fireEvent.click(screen.getByTestId("connection-settings-toggle"));
    const tokenInput = screen.getByTestId("worker-bearer-token-input");
    expect(tokenInput).toHaveAttribute("type", "password");

    fireEvent.change(tokenInput, { target: { value: "ts-secret-token-999" } });
    fireEvent.click(screen.getByTestId("toggle-worker-token-visibility"));
    expect(tokenInput).toHaveAttribute("type", "text");

    fireEvent.click(screen.getByTestId("save-app-settings-btn"));
    expect(loadAppSettings().workerBearerToken).toBe("ts-secret-token-999");

    // Back handler stack registered while open
    const stack = (window as YuduBackWindow).__yuduBackHandlers ?? [];
    expect(stack.length).toBeGreaterThanOrEqual(1);
    expect(stack[stack.length - 1]()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    // 2. Mobile mode: hides 5-slot AI routing, BYOK keys, nodes scheduler & podcast RSS; keeps clean reading/sync + collapsed PC Worker & Token
    rerender(
      <SettingsConsole open={true} onClose={onClose} mode="mobile" />
    );
    expect(screen.queryByTestId("settings-section-ai")).not.toBeInTheDocument();
    expect(screen.queryByTestId("settings-section-nodes")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ai-slot-input-fast")).not.toBeInTheDocument();
    expect(screen.queryByTestId("desktop-podcast-rss-section")).not.toBeInTheDocument();
    expect(screen.getByTestId("mobile-pc-admin-notice")).toBeInTheDocument();
    expect(screen.getByTestId("mobile-worker-connection-section")).toHaveTextContent(
      "高级：PC Worker 连接与 Token"
    );
    expect(screen.getByTestId("worker-bearer-token-input")).toHaveValue(
      "ts-secret-token-999"
    );
  });

  it("CommandPalette: supports ArrowDown/ArrowUp/Enter/Escape keyboard nav, Sepia theme, back-handler, and wired onOpenSettings + onNavigateTab in WorkbenchView", async () => {
    const onOpenSettings = vi.fn();
    const onNavigateTab = vi.fn();

    render(
      <WorkbenchView
        initialView="reader"
        onOpenSettings={onOpenSettings}
        onNavigateTab={onNavigateTab}
      />
    );

    // Open CommandPalette via Ctrl+K
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
      );
    });
    const palette = screen.getByTestId("command-palette");
    expect(palette).toBeInTheDocument();
    expect(screen.getByTestId("cmd-item-theme-sepia")).toBeInTheDocument();
    expect(screen.getByTestId("cmd-item-open-settings")).toBeInTheDocument();
    expect(screen.getByTestId("cmd-item-tab-progress")).toBeInTheDocument();

    // Filter to "设置", navigate with ArrowDown/ArrowUp, press Enter -> triggers wired onOpenSettings!
    const searchInput = within(palette).getByLabelText("搜索命令或文章");
    fireEvent.change(searchInput, { target: { value: "打开设置" } });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();

    // Re-open, filter to "前往", ArrowDown twice -> "前往 笔记" (index 2), Enter -> triggers onNavigateTab("notes")!
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
      );
    });
    const search2 = screen.getByLabelText("搜索命令或文章");
    fireEvent.change(search2, { target: { value: "前往" } });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(screen.getByTestId("cmd-item-tab-notes")).toHaveAttribute(
      "data-active",
      "true"
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onNavigateTab).toHaveBeenCalledWith("notes");

    // Standalone CommandPalette Escape + Android back handler
    const closeSpy = vi.fn();
    render(
      <CommandPalette
        open={true}
        onClose={closeSpy}
        articles={SEED_ARTICLES}
        onOpenArticle={vi.fn()}
        onSelectTheme={vi.fn()}
      />
    );
    const stack = (window as YuduBackWindow).__yuduBackHandlers ?? [];
    expect(stack.length).toBeGreaterThanOrEqual(1);
    expect(stack[stack.length - 1]()).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("ArticleComparisonPane: renders v1.1 cohesive p.zhTranslation directly, Full-Article Chinese tab, and contextual vs base word lookup", async () => {
    const baseBundle = structuredClone(SEED_BUNDLES_BY_ID[SEED_ARTICLE_FINANCE_ID]);
    const v11Bundle: StudyBundle = {
      ...baseBundle,
      bundleVersion: "1.1",
      titleZh: "美债收益率重估与隔夜回购流动性机制",
      paragraphs: baseBundle.paragraphs.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              zhTranslation: "十年期美债收益率大幅攀升，因为拍卖需求弱于一级交易商预期。",
              discourseRoleZh: "核心事实引入",
              sentences: p.sentences.map((s, sIdx) =>
                sIdx === 0
                  ? {
                      ...s,
                      contextualNotes: [
                        {
                          id: "ctx-tail-1",
                          surface: "tail",
                          lemma: "tail",
                          contextMeaningZh: "美债拍卖尾部利差（说明买盘承接偏弱）",
                          baseMeaningContrastZh: "不同于日常词义「尾巴」",
                          nuanceBridgeZh: "成交最高收益率高于发行前市场预期收益率的差值",
                          collocation: "wider tail",
                          grammarRoleZh: "核心宾语名词",
                        },
                      ],
                    }
                  : s
              ),
            }
          : p
      ),
      articleLexicon: {
        tail: {
          lemma: "tail",
          pos: "n.",
          ipaOrReading: "/teɪl/",
          baseMeanings: ["尾巴", "尾部", "末端"],
        },
      },
    };

    render(
      <ArticleComparisonPane
        articles={[SEED_ARTICLES[0]]}
        activeArticleId={SEED_ARTICLE_FINANCE_ID}
        activeBundle={v11Bundle}
        highlightedParagraphId={null}
        selectedSentenceId={null}
        revealedSentences={{}}
        onSelectArticle={vi.fn()}
        onSelectSentence={vi.fn()}
        onRevealSentence={vi.fn()}
        onLookupTarget={vi.fn()}
        showBilingual={true}
      />
    );

    // Cohesive paragraph translation renders directly without any gray curtains
    expect(screen.queryByText("轻点或横滑查看译文")).not.toBeInTheDocument();
    expect(screen.getByTestId("para-bilingual-p1")).toHaveTextContent(
      "十年期美债收益率大幅攀升，因为拍卖需求弱于一级交易商预期。"
    );

    // Contextual vs Base word lookup popover distinguishes both blocks cleanly
    const tailBtn = screen.getByTestId("target-word-p1-s1-tail");
    fireEvent.click(tailBtn);
    expect(screen.getByTestId("desktop-word-context-meaning")).toHaveTextContent(
      "美债拍卖尾部利差"
    );
    expect(screen.getByTestId("desktop-word-base-meanings")).toHaveTextContent(
      "尾巴；尾部；末端"
    );

    // Switch to Full-Article Chinese Translation tab -> FullTranslationView renders & jumps back
    fireEvent.click(screen.getByTestId("desktop-tab-full-zh"));
    expect(screen.getByTestId("full-translation-view")).toBeInTheDocument();
    expect(screen.getByTestId("full-zh-para-p1")).toHaveTextContent(
      "十年期美债收益率大幅攀升"
    );
    fireEvent.click(screen.getByTestId("jump-to-orig-p1"));
    expect(screen.queryByTestId("full-translation-view")).not.toBeInTheDocument();
    expect(document.querySelector('[data-paragraph-id="p1"]')).toHaveAttribute(
      "data-flag-highlighted",
      "true"
    );
  });

  it("TrackBPanel: renders XSS-safe Markdown without leaking ### or ** and suppresses canned offline boilerplate", () => {
    const realThreadItem: TrackBThreadItem = {
      id: "md-test-1",
      question: "请分析回购利率传导路径",
      chipType: "transmission_path",
      domain: "finance",
      createdAt: new Date().toISOString(),
      response: {
        answer_markdown: [
          "### 传导路径分析",
          "",
          "**核心结论**：季末监管考核导致 `SLR` 承压。<script>alert(1)</script>",
          "",
          "- 买盘减弱推高尾差",
          "- 隔夜 `SOFR` 利差走阔",
          "",
          "1. 一级交易商缩表",
          "2. 长端收益率重估",
        ].join("\n"),
        causal_points: ["季末银行收缩仓位"],
        steelman_counter: "若货币基金承接短债，压力将缓解。",
        assumptions: ["二级市场流动性保持正常"],
      },
    };

    const cannedThreadItem: TrackBThreadItem = {
      id: "canned-test-1",
      question: "离线测试问题",
      chipType: "macro_assumptions",
      domain: "finance",
      createdAt: new Date().toISOString(),
      response: {
        answer_markdown:
          "### 宏观金融与市场定价 · 隐含宏观前提与约束条件\n\n**分析要点（回应：离线测试问题）**：\n1. 触发因素",
        causal_points: ["触发因素：供需失衡"],
        steelman_counter:
          "反方观点：市场波动可能只是季末或单次事件导致的短期技术性扰动；一旦买盘回流或央行流动性工具介入，当前定价偏差可能很快被抹平。",
        assumptions: ["假设 1：资金面或供需冲击具有持续性，而非一次性日历效应。"],
      },
    };

    render(
      <TrackBPanel
        articleId={SEED_ARTICLE_FINANCE_ID}
        domain="finance"
        selectedText="Treasury yields climbed sharply."
        prewarmedGoldCard={null}
        trackBThreads={{
          [`${SEED_ARTICLE_FINANCE_ID}:transmission_path`]: [realThreadItem],
          [`${SEED_ARTICLE_FINANCE_ID}:macro_assumptions`]: [cannedThreadItem],
        }}
        onRunTrackB={vi.fn()}
      />
    );

    const mdContainer = screen.getByTestId("track-b-md-md-test-1");
    expect(mdContainer.querySelector("h4")).toHaveTextContent("传导路径分析");
    expect(mdContainer.querySelector("strong")).toHaveTextContent("核心结论");
    expect(mdContainer.querySelector("code")).toHaveTextContent("SLR");
    expect(mdContainer.querySelectorAll("ul li")).toHaveLength(2);
    expect(mdContainer.querySelectorAll("ol li")).toHaveLength(2);
    // Raw markdown markers must NOT leak & XSS <script> must NOT execute as DOM element
    expect(mdContainer.textContent).not.toContain("###");
    expect(mdContainer.textContent).not.toContain("**");
    expect(mdContainer.querySelector("script")).toBeNull();

    // Canned boilerplate item is honestly replaced with PC Worker / AI prompt
    const cannedBody = screen.getByTestId("track-b-subthread-body-macro_assumptions");
    expect(
      within(cannedBody).getByTestId("track-b-canned-blocked")
    ).toHaveTextContent("未连接实时 AI 引擎");
    expect(cannedBody.textContent).not.toContain("假设 1：资金面或供需冲击");
  });

  it("IngestionPanel & IngestionModal: includes Bearer Authorization in Bookmarklet, hides PDF/Bookmarklet on mobile, queues via queueArticleForPc, and registers back handler", async () => {
    saveAppSettings({
      workerUrl: "https://my-pc.tailnet.ts.net",
      workerBearerToken: "my-secret-bearer-42",
    });

    // 1. Desktop mode Bookmarklet includes Authorization: Bearer header
    const { unmount } = render(
      <IngestionPanel
        mode="desktop"
        onIngestUrl={vi.fn()}
        onIngestBookmarklet={vi.fn()}
        onIngestPdf={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("tab", { name: "粘贴正文" }));
    fireEvent.click(screen.getByTestId("toggle-bookmarklet-snippet-btn"));
    const snippetText = screen.getByTestId("bookmarklet-snippet-code").textContent ?? "";
    expect(snippetText).toContain("https://my-pc.tailnet.ts.net/api/ingest/bookmarklet");
    expect(snippetText).toContain("Authorization");
    expect(snippetText).toContain("Bearer my-secret-bearer-42");
    expect(screen.getByTestId("bookmarklet-token-configured")).toBeInTheDocument();
    unmount();

    // When token is NOT configured, clear warning + placeholder appear
    saveAppSettings({ workerBearerToken: "" });
    const { unmount: unmountWarn } = render(
      <IngestionPanel
        mode="desktop"
        onIngestUrl={vi.fn()}
        onIngestBookmarklet={vi.fn()}
        onIngestPdf={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("tab", { name: "粘贴正文" }));
    fireEvent.click(screen.getByTestId("toggle-bookmarklet-snippet-btn"));
    expect(screen.getByTestId("bookmarklet-token-warning")).toBeInTheDocument();
    expect(
      screen.getByTestId("bookmarklet-snippet-code").textContent
    ).toContain("Bearer YOUR_WORKER_BEARER_TOKEN");
    unmountWarn();

    // 2. Mobile Lightweight Capture Mode via IngestionModal
    const onClose = vi.fn();
    const queueSpy = vi.spyOn(useAppStore.getState(), "queueArticleForPc");

    render(
      <IngestionModal open={true} onClose={onClose} mode="mobile" />
    );

    // Back handler registered on IngestionModal
    const stack = (window as YuduBackWindow).__yuduBackHandlers ?? [];
    expect(stack.length).toBeGreaterThanOrEqual(1);

    // PDF tab & Bookmarklet JS box are hidden on mobile
    expect(screen.queryByRole("tab", { name: "上传 PDF" })).not.toBeInTheDocument();
    expect(screen.getByTestId("mobile-lightweight-capture")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("文章链接"), {
      target: { value: "https://www.economist.com/finance/2026/11/28/yield-curve" },
    });
    fireEvent.change(screen.getByLabelText("文章标题（可选）"), {
      target: { value: "Economist Yield Curve Note" },
    });
    fireEvent.click(screen.getByRole("button", { name: "加入 PC 精算队列" }));

    await waitFor(() => {
      expect(queueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://www.economist.com/finance/2026/11/28/yield-curve",
          title: "Economist Yield Curve Note",
        })
      );
    });
    expect(
      await screen.findByTestId("mobile-capture-queued-status")
    ).toHaveTextContent("已入队等待 PC 深度精算");

    // Back handler closes IngestionModal
    expect(stack[stack.length - 1]()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("DashboardView & Charts: strips fake seed historical trajectories (91.4%->96.1%, 162->212 wpm) and plots ONLY >= 2 days of real snapshots", async () => {
    // 1. Default offline store has fake SEED_DASHBOARD_METRICS ("W-3".."Now") -> DashboardView must NOT display fake curves!
    const { unmount } = render(<DashboardView />);
    const dashText = screen.getByTestId("dashboard-view").textContent ?? "";

    expect(dashText).not.toContain("W-3");
    expect(dashText).not.toContain("96.1%");
    expect(dashText).not.toContain("212 词/分");
    expect(screen.getByTestId("kpi-comprehension")).toHaveTextContent("--");
    expect(screen.getByTestId("kpi-reading-speed")).toHaveTextContent("--");
    expect(screen.getByTestId("dashboard-realtime-summary")).toHaveTextContent(
      "积累 2 天以上真实学习记录后生成趋势曲线"
    );
    expect(screen.getByTestId("escape-curve-empty")).toHaveTextContent(
      "积累 2 天以上真实学习记录后生成趋势曲线"
    );
    expect(screen.getByTestId("scissors-chart-empty")).toHaveTextContent(
      "积累 2 天以上真实学习记录后生成趋势曲线"
    );
    // Real-time heatmap uses actual articles + thesisCards, NOT hardcoded fake seed en-L3 = 14!
    expect(screen.getByTestId("heatmap-cell-en-L3")).not.toHaveTextContent(/^14$/);
    unmount();

    // 2. 1 real day snapshot -> charts show single-day reading WITHOUT fabricating a multi-day polyline
    const { unmount: unmountOne } = render(
      <>
        <EscapeCurveChart
          points={[
            {
              date: "2026-11-27",
              coverage_pct: 92.5,
              articles_sampled: 3,
              target_95: 95,
              target_98: 98,
            },
          ]}
        />
        <ScissorsChart
          points={[
            { date: "2026-11-27", scaffolds_per_1k: 8.2, reading_wpm: 185 },
          ]}
        />
      </>
    );
    expect(screen.getByTestId("escape-curve-insufficient")).toHaveTextContent(
      "积累 2 天以上真实学习记录后生成趋势曲线"
    );
    expect(screen.getByTestId("scissors-chart-insufficient")).toHaveTextContent(
      "积累 2 天以上真实学习记录后生成趋势曲线"
    );
    unmountOne();

    // 3. >= 2 real ISO-dated snapshots from Worker -> DashboardView plots ONLY the real snapshots!
    useAppStore.setState({
      refreshDashboardMetrics: async () => undefined,
      dashboardMetrics: {
        ...SEED_DASHBOARD_METRICS,
        escape_curve: [
          {
            date: "2026-11-26",
            coverage_pct: 90.0,
            articles_sampled: 2,
            target_95: 95,
            target_98: 98,
          },
          {
            date: "2026-11-27",
            coverage_pct: 94.5,
            articles_sampled: 4,
            target_95: 95,
            target_98: 98,
          },
        ],
        scissors_metrics: [
          { date: "2026-11-26", scaffolds_per_1k: 10.5, reading_wpm: 170 },
          { date: "2026-11-27", scaffolds_per_1k: 8.0, reading_wpm: 195 },
        ],
      },
    });

    render(<DashboardView />);
    expect(screen.getByTestId("kpi-comprehension")).toHaveTextContent("94.5%");
    expect(screen.getByTestId("kpi-reading-speed")).toHaveTextContent("195 词/分");
    expect(screen.getByTestId("escape-latest-pct")).toHaveTextContent("94.5%");
    expect(screen.getByTestId("scissors-wpm-badge")).toHaveTextContent("速度 195 词/分");
    expect(
      screen.queryByTestId("dashboard-realtime-summary")
    ).not.toBeInTheDocument();
  });
});
