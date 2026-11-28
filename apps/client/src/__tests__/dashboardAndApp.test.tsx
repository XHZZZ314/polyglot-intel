import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import {
  ConceptHeatmap,
  DashboardView,
  EscapeCurveChart,
  KanaPhonicsMatrixPanel,
  ScissorsChart,
  TransferAuditPanel,
  normalizeConceptHeatmap27,
} from "@/features/dashboard";
import { DossiersView } from "@/features/dossiers";
import {
  loadAppSettings,
  resetAppSettings,
} from "@/lib/appSettings";
import {
  loadPersistedLocalState,
} from "@/lib/localPersistence";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import {
  DE_PHONEMES_24_CATALOG,
  KANA_92_CATALOG,
  KANA_92_METADATA,
  SEED_ARTICLES,
  SEED_BUNDLES_BY_ID,
  SEED_COMMUTE_FLAGS,
  SEED_DASHBOARD_METRICS,
  SEED_DOSSIERS,
  SEED_LEXICAL_LEDGER,
  SEED_THESIS_CARDS,
} from "@/lib/seedData";
import { useAppStore } from "@/store/useAppStore";

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: width,
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

describe("Learning Progress Dashboard, 92 Kana / DE Phonics Matrix & Responsive App (F20)", () => {
  beforeEach(() => {
    resetAppSettings();
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    setViewportWidth(1280);
  });

  afterEach(() => {
    resetAppSettings();
    vi.restoreAllMocks();
  });

  it("renders EscapeCurveChart with left-anchored 95%/98% thresholds, interactive point detail, 1-point safety, and cold-start empty state", () => {
    const { rerender } = render(
      <EscapeCurveChart points={SEED_DASHBOARD_METRICS.escape_curve} />
    );

    expect(screen.getByTestId("escape-curve-panel")).toBeInTheDocument();
    const label95 = screen.getByText(/95% 读懂线/);
    const label98 = screen.getByText(/98% 无障碍线/);
    expect(label95).toBeInTheDocument();
    expect(label98).toBeInTheDocument();
    // Threshold labels are anchored on the left side so they never collide with the curve endpoint
    expect(label95).toHaveAttribute("text-anchor", "start");
    expect(label98).toHaveAttribute("text-anchor", "start");
    expect(screen.getByTestId("escape-latest-pct")).toHaveTextContent("96.1%");

    // Click first point ("W-3", 91.4%)
    const circles = screen
      .getByTestId("escape-curve-panel")
      .querySelectorAll("circle");
    expect(circles.length).toBe(4);
    fireEvent.click(circles[0]);
    expect(screen.getByTestId("escape-selected-detail")).toHaveTextContent(
      "W-3"
    );
    expect(screen.getByTestId("escape-selected-detail")).toHaveTextContent(
      "91.4%"
    );

    // 1-point series (live server.py initial shape) should not produce NaN
    rerender(
      <EscapeCurveChart
        points={[
          {
            date: "2026-11-26",
            coverage_pct: 88.5,
            articles_sampled: 1,
            target_95: 95,
            target_98: 98,
          },
        ]}
      />
    );
    const svgHtml = screen.getByTestId("escape-curve-panel").innerHTML;
    expect(svgHtml).not.toContain("NaN");
    expect(svgHtml).not.toContain("Infinity");

    // Empty cold-start array
    rerender(<EscapeCurveChart points={[]} />);
    expect(screen.getByTestId("escape-curve-empty")).toBeInTheDocument();
    expect(screen.getByTestId("escape-curve-panel")).toHaveTextContent("0.0%");
  });

  it("renders ScissorsChart dual-axis metrics, flat/1-point zero-division safety, and empty state", () => {
    const { rerender } = render(
      <ScissorsChart points={SEED_DASHBOARD_METRICS.scissors_metrics} />
    );

    expect(screen.getByTestId("scissors-chart-panel")).toBeInTheDocument();
    expect(screen.getByTestId("scissors-scaffolds-badge")).toHaveTextContent(
      "提示词 7.4/千词"
    );
    expect(screen.getByTestId("scissors-wpm-badge")).toHaveTextContent(
      "速度 212 词/分"
    );

    // Flat max === min & 1-point safety
    rerender(
      <ScissorsChart
        points={[{ date: "2026-11-26", scaffolds_per_1k: 9.0, reading_wpm: 180 }]}
      />
    );
    const panelHtml = screen.getByTestId("scissors-chart-panel").innerHTML;
    expect(panelHtml).not.toContain("NaN");
    expect(panelHtml).not.toContain("Infinity");

    // Empty state
    rerender(<ScissorsChart points={[]} />);
    expect(screen.getByTestId("scissors-chart-empty")).toBeInTheDocument();
  });

  it("normalizes sparse ConceptHeatmap into 27 cells, supports domain filtering and cell click detail, and handles zero counts safely", () => {
    const normalizedEmpty = normalizeConceptHeatmap27([]);
    expect(normalizedEmpty).toHaveLength(27);
    expect(normalizedEmpty.every((c) => c.count === 0)).toBe(true);

    const { rerender } = render(
      <ConceptHeatmap cells={SEED_DASHBOARD_METRICS.concept_heatmap} />
    );

    // en-L3 has finance=14 in seedData, displaying ONLY the clean number (no cramped F: P: A: text)
    const enL3 = screen.getByTestId("heatmap-cell-en-L3");
    expect(enL3).toHaveTextContent(/^14$/);
    expect(enL3.getAttribute("title")).toContain("金融 14");

    // Clicking a cell reveals the clean domain breakdown below the matrix
    fireEvent.click(enL3);
    expect(screen.getByTestId("heatmap-selected-detail")).toHaveTextContent(
      "英语 · 精通"
    );
    expect(screen.getByTestId("heatmap-selected-detail")).toHaveTextContent(
      "金融 14"
    );

    // de-L3 has 0 across all domains
    expect(screen.getByTestId("heatmap-cell-de-L3")).toHaveTextContent(/^0$/);

    // Filter to AI only: en-L2 = 11, en-L3 = 0
    fireEvent.click(screen.getByTestId("heatmap-domain-ai"));
    expect(screen.getByTestId("heatmap-cell-en-L2")).toHaveTextContent(/^11$/);
    expect(screen.getByTestId("heatmap-cell-en-L3")).toHaveTextContent(/^0$/);

    // Empty cells cold start
    rerender(<ConceptHeatmap cells={[]} />);
    expect(screen.getByTestId("heatmap-summary-badge")).toHaveTextContent(
      "共 0 项 · 已覆盖 0/27"
    );
  });

  it("renders TransferAuditPanel KPIs and per-language mastery table with zero-division safety", () => {
    const { rerender } = render(
      <TransferAuditPanel
        audit={SEED_DASHBOARD_METRICS.transfer_audit}
        lexicalLedger={useAppStore.getState().lexicalLedger}
      />
    );

    expect(screen.getByTestId("transfer-audit-panel")).toBeInTheDocument();
    expect(screen.getByTestId("audit-row-en")).toBeInTheDocument();
    expect(screen.getByTestId("audit-row-ja")).toBeInTheDocument();
    expect(screen.getByTestId("audit-row-de")).toBeInTheDocument();
    expect(screen.getByTestId("audit-row-total")).toBeInTheDocument();

    // Zero-division cold start
    rerender(
      <TransferAuditPanel
        audit={{
          total_lemmas: 0,
          tier3_mastered: 0,
          median_half_life_days: 0,
          cross_lingual_leverage_pct: 0,
        }}
        lexicalLedger={[]}
      />
    );
    expect(screen.getByTestId("audit-total-lemmas")).toHaveTextContent("0");
    expect(screen.getByTestId("audit-tier3-mastered")).toHaveTextContent(
      "0 (0.0%)"
    );
    expect(screen.getByTestId("audit-median-halflife")).toHaveTextContent(
      "0.0 天"
    );
    expect(screen.getByTestId("audit-leverage-pct")).toHaveTextContent("0.0%");
    expect(screen.getByTestId("transfer-audit-panel").innerHTML).not.toContain(
      "NaN"
    );
  });

  it("renders KanaPhonicsMatrixPanel collapsed by default and exposes 92 Kana + 24 DE Phonics across segmented tabs when expanded", () => {
    const onToggleKana = vi.fn();
    const onTogglePhoneme = vi.fn();

    render(
      <KanaPhonicsMatrixPanel
        unlockedKana={["あ", "あ", "ア"]}
        unlockedPhonemes={["ei", "ei", "sch", "au"]}
        onToggleKana={onToggleKana}
        onTogglePhoneme={onTogglePhoneme}
      />
    );

    // Collapsed by default so Progress page stays calm
    const toggleBtn = screen.getByTestId("kana-phonics-toggle");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("kana-phonics-body")).not.toBeInTheDocument();

    // Deduplicated progress counts are visible in the collapsed accordion header
    expect(screen.getByTestId("kana-progress-badge")).toHaveTextContent(
      "日语 2 / 92"
    );
    expect(screen.getByTestId("phoneme-progress-badge")).toHaveTextContent(
      "德语 2 / 24 (+1)"
    );

    // Expand accordion -> Hiragana tab (46 tiles) active by default
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(KANA_92_CATALOG).toHaveLength(92);
    expect(DE_PHONEMES_24_CATALOG).toHaveLength(24);

    for (const entry of KANA_92_METADATA) {
      expect(screen.getByTestId(`kana-cell-${entry.kana}`)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId("kana-cell-か"));
    expect(onToggleKana).toHaveBeenCalledWith("か");

    // Switch to Katakana tab (46 tiles)
    fireEvent.click(screen.getByTestId("phonics-tab-katakana"));
    for (const entry of KANA_92_METADATA) {
      expect(
        screen.getByTestId(`kana-cell-${entry.katakana}`)
      ).toBeInTheDocument();
    }

    // Switch to German Phonics tab (24 base + 1 extra "au")
    fireEvent.click(screen.getByTestId("phonics-tab-german"));
    for (const ph of DE_PHONEMES_24_CATALOG) {
      expect(screen.getByTestId(`phoneme-cell-${ph}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("phoneme-cell-au")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    fireEvent.click(screen.getByTestId("phoneme-cell-st"));
    expect(onTogglePhoneme).toHaveBeenCalledWith("st");
  });

  it("syncs DashboardView Kana/Phonics accordion toggles directly with Zustand store", async () => {
    await act(async () => {
      render(<DashboardView />);
    });

    expect(screen.getByTestId("dashboard-view")).toBeInTheDocument();
    // Collapsed initially
    expect(screen.queryByTestId("kana-cell-か")).not.toBeInTheDocument();

    // Expand accordion
    fireEvent.click(screen.getByTestId("kana-phonics-toggle"));

    const kaBtn = screen.getByTestId("kana-cell-か");
    expect(kaBtn).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      fireEvent.click(kaBtn);
    });
    expect(useAppStore.getState().unlockedKana).not.toContain("か");

    await act(async () => {
      fireEvent.click(kaBtn);
    });
    expect(useAppStore.getState().unlockedKana).toContain("か");

    // Switch to German tab and toggle "st"
    fireEvent.click(screen.getByTestId("phonics-tab-german"));
    const stBtn = screen.getByTestId("phoneme-cell-st");
    expect(stBtn).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      fireEvent.click(stBtn);
    });
    expect(useAppStore.getState().unlockedPhonemes).not.toContain("st");
  });

  it("routes responsively across <1024px mobile and >=1024px desktop unified 4-tab shell with viewModeOverride", async () => {
    setViewportWidth(390);
    await act(async () => {
      render(<App />);
    });

    expect(screen.getByTestId("app-root")).toHaveAttribute(
      "data-effective-mode",
      "mobile"
    );
    expect(screen.getByTestId("commute-view")).toBeInTheDocument();
    expect(screen.getByTestId("app-shell-bar")).toBeInTheDocument();
    expect(screen.getByTestId("mobile-bottom-nav")).toBeInTheDocument();

    // Resize to desktop >= 1024px
    setViewportWidth(1280);
    await waitFor(() => {
      expect(screen.getByTestId("app-root")).toHaveAttribute(
        "data-effective-mode",
        "desktop"
      );
    });
    expect(await screen.findByTestId("workbench-view")).toBeInTheDocument();

    // Switch desktop tabs: read -> notes -> progress -> read
    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-notes"));
    });
    expect(screen.getByTestId("dossiers-view")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-progress"));
    });
    expect(await screen.findByTestId("dashboard-view")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-read"));
    });
    expect(await screen.findByTestId("workbench-view")).toBeInTheDocument();

    // Manual preview override to mobile via Sync & Settings Popover
    await act(async () => {
      fireEvent.click(screen.getByTestId("sync-settings-btn"));
    });
    expect(screen.getByTestId("sync-settings-popover")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("view-mode-mobile"));
    });
    expect(screen.getByTestId("app-root")).toHaveAttribute(
      "data-effective-mode",
      "mobile"
    );
    expect(screen.getByTestId("commute-view")).toBeInTheDocument();

    // Switch back to desktop via Sync & Settings Popover
    expect(screen.getByTestId("view-mode-desktop")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId("view-mode-desktop"));
    });
    expect(screen.getByTestId("app-root")).toHaveAttribute(
      "data-effective-mode",
      "desktop"
    );
  });

  it("supports Notes -> Reading source paragraph jump and Sync Popover Outbox flush controls in App", async () => {
    setViewportWidth(1280);
    await act(async () => {
      render(<App />);
    });

    // Queue an offline lookup event into Outbox
    await act(async () => {
      await useAppStore.getState().recordLookup("en", "tail-risk", "tail risk");
    });

    // Open Sync & Settings Popover to inspect pending count
    await act(async () => {
      fireEvent.click(screen.getByTestId("sync-settings-btn"));
    });
    expect(screen.getByTestId("outbox-badge")).toHaveTextContent("待同步 1 条");
    // Close popover before switching tabs
    await act(async () => {
      fireEvent.click(screen.getByTestId("sync-settings-btn"));
    });

    // Jump from DossiersView back to WorkbenchView source paragraph
    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-notes"));
    });
    const jumpBtn = screen.getByRole("button", { name: /查看原文/ });
    await act(async () => {
      fireEvent.click(jumpBtn);
    });

    await waitFor(() => {
      expect(screen.getByTestId("workbench-view")).toBeInTheDocument();
    });
    await waitFor(() => {
      const highlighted = document.querySelector(
        '[data-flag-highlighted="true"]'
      );
      expect(highlighted).not.toBeNull();
    });

    // Go online via Sync Popover and verify flush button is enabled and clickable
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            applied: 1,
            skipped_duplicates: 0,
            updated_items: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    await act(async () => {
      fireEvent.click(screen.getByTestId("sync-settings-btn"));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("offline-toggle"));
    });
    const flushBtn = screen.getByTestId("flush-outbox-btn");
    expect(flushBtn).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(flushBtn);
    });

    await waitFor(() => {
      expect(screen.getByTestId("outbox-badge")).toHaveTextContent(
        "待同步 0 条"
      );
    });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("renders zero forbidden personal-phase UI strings across mobile and all desktop views, and zero banned jargon in Notes & Progress", async () => {
    const forbiddenTokens = [
      ["/auth/", "login"].join(""),
      ["/auth/", "signup"].join(""),
      "stripe",
      ["subscription", "_billing"].join(""),
      ["public", "_plaza"].join(""),
      ["SUPABASE_SERVICE_", "ROLE_KEY"].join(""),
      "登录",
      "注册",
      "计费",
      "内容广场",
    ];
    const bannedJargon = [
      "彭博复利",
      "逃逸曲线",
      "剪刀差",
      "活卷宗",
      "steelman",
      "钢人",
      "因果骨牌",
      "拓扑单元",
    ];

    setViewportWidth(390);
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<App />));
    });

    const assertNoForbidden = (text: string) => {
      const lower = text.toLowerCase();
      for (const token of forbiddenTokens) {
        expect(lower).not.toContain(token.toLowerCase());
      }
    };

    const assertNoJargon = (text: string) => {
      const lower = text.toLowerCase();
      for (const word of bannedJargon) {
        expect(lower).not.toContain(word.toLowerCase());
      }
    };

    assertNoForbidden(container.textContent ?? "");

    setViewportWidth(1280);
    await waitFor(() => {
      expect(screen.getByTestId("workbench-view")).toBeInTheDocument();
    });
    assertNoForbidden(container.textContent ?? "");

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-review"));
    });
    assertNoForbidden(container.textContent ?? "");

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-notes"));
    });
    assertNoForbidden(container.textContent ?? "");
    assertNoJargon(screen.getByTestId("dossiers-view").textContent ?? "");

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-progress"));
    });
    const dashView = await screen.findByTestId("dashboard-view");
    assertNoForbidden(container.textContent ?? "");
    assertNoJargon(dashView.textContent ?? "");
  });

  it("supports DossiersView mobile back navigation toggle and clean plain-Chinese copy", () => {
    render(<DossiersView />);

    const listPane = screen.getByTestId("dossiers-list-pane");
    const detailPane = screen.getByTestId("dossiers-detail-pane");
    // Initially on mobile, list pane is shown and detail pane is hidden until a topic is tapped
    expect(listPane.className).not.toContain("hidden lg:flex");
    expect(detailPane.className).toContain("hidden lg:flex");

    // Tap a topic -> drills into detail view
    fireEvent.click(
      screen.getByTestId("dossier-item-us-treasury-liquidity-plumbing")
    );
    expect(listPane.className).toContain("hidden lg:flex");
    expect(detailPane.className).not.toContain("hidden lg:flex");

    // Tap "返回专题列表" -> returns to topic list
    fireEvent.click(screen.getByTestId("dossiers-mobile-back"));
    expect(listPane.className).not.toContain("hidden lg:flex");
    expect(detailPane.className).toContain("hidden lg:flex");
  });

  it("clamps TransferAuditPanel tier3Mastered <= totalLemmas when total_lemmas <= 0 and clamps DashboardView KPI NaN/negative metrics", async () => {
    const { rerender, unmount } = render(
      <TransferAuditPanel
        audit={{
          total_lemmas: 0,
          tier3_mastered: 5,
          median_half_life_days: -12,
          cross_lingual_leverage_pct: 250,
        }}
        lexicalLedger={[]}
      />
    );
    expect(screen.getByTestId("audit-total-lemmas")).toHaveTextContent("0");
    expect(screen.getByTestId("audit-tier3-mastered")).toHaveTextContent(
      "0 (0.0%)"
    );
    expect(screen.getByTestId("audit-median-halflife")).toHaveTextContent(
      "0.0 天"
    );
    expect(screen.getByTestId("audit-leverage-pct")).toHaveTextContent(
      "100.0%"
    );

    rerender(
      <TransferAuditPanel
        audit={{
          total_lemmas: -5,
          tier3_mastered: 5,
          median_half_life_days: Number.NaN,
          cross_lingual_leverage_pct: Number.NaN,
        }}
        lexicalLedger={[]}
      />
    );
    expect(screen.getByTestId("audit-total-lemmas")).toHaveTextContent("0");
    expect(screen.getByTestId("audit-tier3-mastered")).toHaveTextContent(
      "0 (0.0%)"
    );
    unmount();

    // Pending online fetch with negative & NaN metrics in DashboardView KPI cards
    vi.spyOn(globalThis, "fetch").mockImplementation(
      () => new Promise<Response>(() => {})
    );
    useAppStore.getState().setOfflineSimulated(false);
    useAppStore.setState({
      dashboardMetrics: {
        ...SEED_DASHBOARD_METRICS,
        escape_curve: [
          {
            date: "2026-11-26",
            coverage_pct: -15,
            articles_sampled: 1,
            target_95: 95,
            target_98: 98,
          },
        ],
        scissors_metrics: [
          {
            date: "2026-11-26",
            scaffolds_per_1k: -4,
            reading_wpm: -50,
          },
        ],
        transfer_audit: {
          ...SEED_DASHBOARD_METRICS.transfer_audit,
          total_lemmas: Number.NaN,
          tier3_mastered: 5,
          median_half_life_days: Number.NaN,
          cross_lingual_leverage_pct: -10,
        },
      },
    });

    await act(async () => {
      render(<DashboardView />);
    });

    const dashEl = screen.getByTestId("dashboard-view");
    expect(dashEl.innerHTML).not.toContain("NaN");
    expect(dashEl.innerHTML).not.toContain("Infinity");
    expect(screen.getByTestId("kpi-comprehension")).toHaveTextContent("0.0%");
    expect(screen.getByTestId("kpi-reading-speed")).toHaveTextContent("0 词/分");
    expect(screen.getByTestId("kpi-mastered-vocab")).toHaveTextContent("0 / 0");
    expect(screen.getByTestId("kpi-memory-days")).toHaveTextContent("0.0 天");
  });

  it("navigates cleanly from ReviewHub 查看原文 to Reading reader on both desktop and mobile", async () => {
    setViewportWidth(1280);
    await act(async () => {
      render(<App />);
    });

    // Desktop: Review tab -> 待回顾标记 -> 查看原文 -> opens Workbench reader
    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-review"));
    });
    expect(screen.getByTestId("review-hub")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("review-tab-flags"));
    });
    const sourceBtnDesktop = screen.getByRole("button", { name: /查看原文/ });
    await act(async () => {
      fireEvent.click(sourceBtnDesktop);
    });

    await waitFor(() => {
      expect(screen.getByTestId("app-root")).toHaveAttribute(
        "data-active-tab",
        "read"
      );
      expect(screen.getByTestId("workbench-view")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("review-hub")).not.toBeInTheDocument();

    // Mobile: Review tab -> 待回顾标记 -> 查看原文 -> opens Commute EditorialProseReader directly
    setViewportWidth(390);
    await waitFor(() => {
      expect(screen.getByTestId("app-root")).toHaveAttribute(
        "data-effective-mode",
        "mobile"
      );
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-review"));
    });
    expect(screen.getByTestId("review-hub")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("review-tab-flags"));
    });
    const sourceBtnMobile = screen.getByRole("button", { name: /查看原文/ });
    await act(async () => {
      fireEvent.click(sourceBtnMobile);
    });

    await waitFor(() => {
      expect(screen.getByTestId("app-root")).toHaveAttribute(
        "data-active-tab",
        "read"
      );
      expect(screen.getByTestId("commute-view")).toBeInTheDocument();
      expect(screen.getByTestId("editorial-prose-reader")).toBeInTheDocument();
    });
    expect(useAppStore.getState().commuteSubView).toBe("reader");
  });

  it("renders clean 4-tab mobile IA (今日阅读 / 复习精听 / 词库笔记 / 我的), LibraryView search/filter, MeView 3-metric progress & Sepia theme, and DossiersView single-dossier SteelmanWall + Android back", async () => {
    setViewportWidth(390);
    await act(async () => {
      render(<App />);
    });

    // Mobile bottom nav has strictly 4 tabs without DashboardView
    const bottomNav = screen.getByTestId("mobile-bottom-nav");
    expect(bottomNav.querySelectorAll("button")).toHaveLength(4);
    expect(screen.queryByTestId("nav-tab-progress")).not.toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-view")).not.toBeInTheDocument();

    // 1. Switch to 词库笔记 (LibraryView) -> search & filter vocab, switch to Dossiers
    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-library"));
    });
    expect(screen.getByTestId("library-view")).toBeInTheDocument();
    expect(screen.getByTestId("library-vocab-list")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("library-vocab-search"), {
      target: { value: "tail" },
    });
    expect(screen.getByTestId("library-word-en-tail")).toBeInTheDocument();
    expect(screen.queryByTestId("library-word-en-pare")).not.toBeInTheDocument();

    // Clear search and filter mastered
    fireEvent.change(screen.getByTestId("library-vocab-search"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("library-fam-mastered"));
    expect(screen.getByTestId("library-word-en-repo")).toBeInTheDocument();
    expect(screen.queryByTestId("library-word-en-tail")).not.toBeInTheDocument();

    // Switch to 专题笔记 (DossiersView) inside LibraryView
    fireEvent.click(screen.getByTestId("library-tab-dossiers"));
    expect(screen.getByTestId("dossiers-view")).toBeInTheDocument();

    // Drill into first dossier -> verify SteelmanWall filters strictly to selected dossier
    fireEvent.click(
      screen.getByTestId("dossier-item-us-treasury-liquidity-plumbing")
    );
    fireEvent.click(screen.getByRole("tab", { name: "正反对比" }));
    const wall = screen.getByTestId("steelman-wall");
    expect(wall).toHaveTextContent("共 1 组");
    expect(
      screen.getByTestId("steelman-row-55555555-5555-4555-8555-555555555501")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("steelman-row-55555555-5555-4555-8555-555555555502")
    ).not.toBeInTheDocument();

    // Android hardware back handler registered on window.__yuduBackHandlers returns to dossier list
    const backStack = (window as Window & { __yuduBackHandlers?: Array<() => boolean> })
      .__yuduBackHandlers;
    expect(Array.isArray(backStack) && backStack.length > 0).toBe(true);
    act(() => {
      const handled = backStack![backStack!.length - 1]();
      expect(handled).toBe(true);
    });
    expect(screen.getByTestId("dossiers-list-pane").className).not.toContain(
      "hidden lg:flex"
    );

    // 2. Switch to 我的 (MeView) -> verify real 3-metric progress, Sepia theme & full settings trigger
    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-me"));
    });
    expect(screen.getByTestId("me-view")).toBeInTheDocument();
    expect(screen.getByTestId("me-progress-card")).toBeInTheDocument();
    expect(screen.getByTestId("me-metric-articles")).toBeInTheDocument();
    expect(screen.getByTestId("me-metric-vocab")).toBeInTheDocument();
    expect(screen.getByTestId("me-metric-due")).toBeInTheDocument();
    expect(screen.getByTestId("me-sync-card")).toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-view")).not.toBeInTheDocument();

    // Toggle Sepia (暖羊皮) theme
    fireEvent.click(screen.getByTestId("me-theme-sepia"));
    expect(document.documentElement.dataset.theme).toBe("sepia");

    // Open full SettingsConsole from MeView
    await act(async () => {
      fireEvent.click(screen.getByTestId("me-open-settings-btn"));
    });
    expect(screen.getByTestId("sync-settings-popover")).toBeInTheDocument();
  });

  it("exposes collapsible Connection & AI Settings in Sync Popover, persists locally, tests Worker connection, and emits zero forbidden copy", async () => {
    setViewportWidth(1280);
    await act(async () => {
      render(<App />);
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("sync-settings-btn"));
    });
    expect(screen.getByTestId("sync-settings-popover")).toBeInTheDocument();
    expect(
      screen.queryByTestId("connection-settings-body")
    ).not.toBeInTheDocument();

    // Expand Connection & AI Settings
    await act(async () => {
      fireEvent.click(screen.getByTestId("connection-settings-toggle"));
    });
    const settingsBody = screen.getByTestId("connection-settings-body");
    expect(settingsBody).toBeInTheDocument();
    expect(screen.getByTestId("connection-mode-badge")).toBeInTheDocument();

    // Verify zero forbidden strings or banned jargon in expanded settings popover
    const popoverText = (
      screen.getByTestId("sync-settings-popover").textContent ?? ""
    ).toLowerCase();
    for (const bad of ["登录", "注册", "计费", "内容广场", "stripe", "作战室", "活卷宗"]) {
      expect(popoverText).not.toContain(bad);
    }

    // Configure Worker URL + Gemini AI provider and save
    const urlInput = screen.getByLabelText("自定义服务地址");
    fireEvent.change(urlInput, {
      target: { value: "https://worker.example.com/" },
    });

    const providerSelect = screen.getByLabelText("AI 解析引擎");
    fireEvent.change(providerSelect, { target: { value: "gemini" } });

    const byokModelSelect = screen.getByTestId("byok-model-select");
    expect(byokModelSelect.tagName).toBe("SELECT");
    expect(byokModelSelect.querySelectorAll("option").length).toBeGreaterThan(2);
    fireEvent.change(byokModelSelect, { target: { value: "gemini-2.5-pro" } });

    // Verify 5-slot model route uses native <select> with multiple models + custom option
    const fastSlotSelect = screen.getByTestId("ai-slot-input-fast");
    expect(fastSlotSelect.tagName).toBe("SELECT");
    expect(fastSlotSelect.querySelectorAll("option").length).toBeGreaterThan(4);
    fireEvent.change(fastSlotSelect, { target: { value: "__custom__" } });
    expect(screen.getByTestId("ai-slot-custom-input-fast")).toBeInTheDocument();

    const keyInput = screen.getByLabelText("AI 密钥");
    fireEvent.change(keyInput, { target: { value: "test-local-key-123" } });

    await act(async () => {
      fireEvent.click(screen.getByTestId("save-app-settings-btn"));
    });

    const saved = loadAppSettings();
    expect(saved.workerUrl).toBe("https://worker.example.com");
    expect(saved.aiProvider).toBe("gemini");
    expect(saved.aiApiKey).toBe("test-local-key-123");
    expect(saved.aiModel).toBe("gemini-2.5-pro");

    // Test Worker connection against mocked /health response
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("test-worker-btn"));
    });
    await waitFor(() => {
      expect(screen.getByTestId("worker-test-result")).toHaveTextContent(
        /连接成功/
      );
    });
  });

  it("speaks Japanese Kana and German phoneme sample words via TTS on click and renders dismissible ttsNotice in DashboardView", async () => {
    const speakSpy = vi
      .spyOn(nativeAudioBridge, "speakText")
      .mockResolvedValue({ spoken: true });

    await act(async () => {
      render(<DashboardView />);
    });

    // Expand Kana/Phonics accordion
    fireEvent.click(screen.getByTestId("kana-phonics-toggle"));

    // Click Hiragana "か" -> speaks "か" in "ja"
    await act(async () => {
      fireEvent.click(screen.getByTestId("kana-cell-か"));
    });
    expect(speakSpy).toHaveBeenCalledWith(
      expect.objectContaining({ text: "か", lang: "ja" })
    );

    // Switch to Katakana and click "カ" -> speaks "カ" in "ja"
    fireEvent.click(screen.getByTestId("phonics-tab-katakana"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("kana-cell-カ"));
    });
    expect(speakSpy).toHaveBeenCalledWith(
      expect.objectContaining({ text: "カ", lang: "ja" })
    );

    // Switch to German Phonics and click "sch" -> speaks example word "Schule" in "de"
    fireEvent.click(screen.getByTestId("phonics-tab-german"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("phoneme-cell-sch"));
    });
    expect(speakSpy).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Schule", lang: "de" })
    );

    // Dismissible TTS notice banner appears when ttsNotice is set
    act(() => {
      useAppStore.setState({
        ttsNotice: "系统缺少日语离线语音包，请在系统设置中下载。",
      });
    });
    expect(screen.getByTestId("dashboard-tts-notice")).toHaveTextContent(
      "系统缺少日语离线语音包"
    );
    fireEvent.click(screen.getByLabelText("关闭语音提示"));
    expect(screen.queryByTestId("dashboard-tts-notice")).not.toBeInTheDocument();
  });

  it("persists local mutations across simulated app restarts and reactively updates DashboardView metrics", async () => {
    const backend = createMemoryMagazineBackend();
    setMagazineBackend(backend);
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    await useAppStore.getState().initializeApp();

    const baselineTotalLemmas =
      useAppStore.getState().dashboardMetrics.transfer_audit.total_lemmas;
    const baselineMastered =
      useAppStore.getState().dashboardMetrics.transfer_audit.tier3_mastered;

    // 1. Multi-paragraph bookmarklet import creates real paragraphs/sentences locally
    const imported = await useAppStore.getState().ingestBookmarklet({
      url: "https://example.com/treasury-liquidity",
      title: "Treasury Liquidity Deep Dive",
      content_text:
        "Primary dealers faced tightening collateral constraints this quarter. Repo rates widened across overnight tenors.\n\nCentral bank liquidity facilities stepped in to stabilize funding markets. Market depth recovered steadily after auction settlement.",
      lang: "en",
      domain: "finance",
    });
    expect(imported.bundle.paragraphs.length).toBeGreaterThanOrEqual(2);
    expect(
      imported.bundle.paragraphs.reduce((acc, p) => acc + p.sentences.length, 0)
    ).toBeGreaterThanOrEqual(4);

    // 2. Toggle read status & fluency loop cleanly
    await useAppStore
      .getState()
      .toggleArticleReadStatus(imported.article.id);
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === imported.article.id)?.read_status
    ).toBe("completed");
    await useAppStore
      .getState()
      .toggleArticleFluencyLoop(imported.article.id);
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === imported.article.id)?.read_status
    ).toBe("fluency_loop");

    // 3. Add a new word and master it -> dynamic dashboard metrics update immediately
    await useAppStore.getState().addWordToLexicalLedger({
      lang: "de",
      lemma: "Zinswende",
      surfaceForm: "Zinswende",
      meaningZh: "利率转向",
    });
    await useAppStore.getState().slashMastered("de", "Zinswende");
    useAppStore.getState().toggleKana("ん");

    const updatedAudit = useAppStore.getState().dashboardMetrics.transfer_audit;
    expect(updatedAudit.total_lemmas).toBeGreaterThan(baselineTotalLemmas);
    expect(updatedAudit.tier3_mastered).toBeGreaterThan(baselineMastered);

    // Verify snapshot was persisted to local_app_state.v1.json (toggleKana persists asynchronously)
    await waitFor(async () => {
      const persisted = await loadPersistedLocalState(backend);
      expect(persisted).not.toBeNull();
      expect(persisted?.articles.some((a) => a.id === imported.article.id)).toBe(
        true
      );
      expect(
        persisted?.lexicalLedger.some(
          (row) => row.lemma === "Zinswende" && row.scaffold_tier === 3
        )
      ).toBe(true);
      expect(persisted?.unlockedKana).toContain("ん");
    });

    // 4. Simulate full cold restart (wipe in-memory Zustand store to seeds WITHOUT wiping filesystem backend)
    useAppStore.setState({
      articles: [...SEED_ARTICLES],
      activeArticleId: SEED_ARTICLES[0]?.id ?? null,
      bundlesById: structuredClone(SEED_BUNDLES_BY_ID),
      activeBundle: structuredClone(SEED_BUNDLES_BY_ID[SEED_ARTICLES[0].id]),
      lexicalLedger: [...SEED_LEXICAL_LEDGER],
      dossiers: [...SEED_DOSSIERS],
      thesisCards: [...SEED_THESIS_CARDS],
      commuteFlags: [...SEED_COMMUTE_FLAGS],
      unlockedKana: [...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_kana],
      unlockedPhonemes: [
        ...SEED_DASHBOARD_METRICS.kana_phonics_matrix.unlocked_phonemes,
      ],
      dashboardMetrics: structuredClone(SEED_DASHBOARD_METRICS),
    });

    await useAppStore.getState().initializeApp();

    const restored = useAppStore.getState();
    expect(
      restored.articles.find((a) => a.id === imported.article.id)?.read_status
    ).toBe("fluency_loop");
    expect(restored.bundlesById[imported.article.id]?.paragraphs.length).toBe(
      imported.bundle.paragraphs.length
    );
    expect(
      restored.lexicalLedger.find((r) => r.lemma === "Zinswende")?.scaffold_tier
    ).toBe(3);
    expect(restored.unlockedKana).toContain("ん");
    expect(restored.dashboardMetrics.transfer_audit.tier3_mastered).toBe(
      updatedAudit.tier3_mastered
    );
  });

  it("uses instant seed:// TTS playback and skips nonexistent remote R2 asset fetches for built-in seed articles when online", async () => {
    const loadAndPlaySpy = vi
      .spyOn(nativeAudioBridge, "loadAndPlay")
      .mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    useAppStore.getState().setOfflineSimulated(false);

    // 1. Playing a built-in seed article always passes seed:// even when online (zero R2 404 stall)
    const seedArticle = SEED_ARTICLES[0];
    await useAppStore.getState().playArticleParagraph(seedArticle.id, "p1", 0);
    expect(loadAndPlaySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        articleId: seedArticle.id,
        filePath: `seed://${seedArticle.id}/narration.opus`,
      })
    );

    // 2. Non-seed articles with real r2_audio_key still receive the remote media URL when online
    const customArticleId = "99999999-9999-4999-8999-999999999999";
    const customR2Key = `users/00000000-0000-0000-0000-000000000001/articles/${customArticleId}/narration.opus`;
    useAppStore.setState((prev) => ({
      articles: [
        {
          ...seedArticle,
          id: customArticleId,
          r2_audio_key: customR2Key,
        },
        ...prev.articles,
      ],
      bundlesById: {
        ...prev.bundlesById,
        [customArticleId]: {
          ...SEED_BUNDLES_BY_ID[seedArticle.id],
          articleId: customArticleId,
        },
      },
    }));
    await useAppStore
      .getState()
      .playArticleParagraph(customArticleId, "p1", 0);
    const secondCallArg = loadAndPlaySpy.mock.calls[1]?.[0];
    expect(secondCallArg?.filePath).toContain(customR2Key);
    expect(secondCallArg?.filePath.startsWith("seed://")).toBe(false);

    // 3. syncOfflineMagazine skips remote R2 media fetches for built-in seed articles (zero 404/CORS spam)
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(false);
    fetchSpy.mockClear();
    await useAppStore.getState().syncOfflineMagazine();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useAppStore.getState().storageTelemetry.articleCount).toBeGreaterThan(
      0
    );
  });
});
