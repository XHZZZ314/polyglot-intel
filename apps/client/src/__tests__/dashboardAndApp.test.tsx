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
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import {
  DE_PHONEMES_24_CATALOG,
  KANA_92_CATALOG,
  KANA_92_METADATA,
  SEED_DASHBOARD_METRICS,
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
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
    setViewportWidth(1280);
  });

  afterEach(() => {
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
    expect(screen.getByTestId("workbench-view")).toBeInTheDocument();

    // Switch desktop tabs: read -> notes -> progress -> review
    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-notes"));
    });
    expect(screen.getByTestId("dossiers-view")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-progress"));
    });
    expect(screen.getByTestId("dashboard-view")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("nav-tab-read"));
    });
    expect(screen.getByTestId("workbench-view")).toBeInTheDocument();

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
    assertNoForbidden(container.textContent ?? "");
    assertNoJargon(screen.getByTestId("dashboard-view").textContent ?? "");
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
});
