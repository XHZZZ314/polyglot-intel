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
import {
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import {
  DE_PHONEMES_24_CATALOG,
  KANA_92_CATALOG,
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

describe("Bloomberg Dashboards, 92 Kana / DE Phonics Matrix & Responsive App (F20)", () => {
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

  it("renders EscapeCurveChart with 95%/98% redlines, interactive point detail, 1-point safety, and cold-start empty state", () => {
    const { rerender } = render(
      <EscapeCurveChart points={SEED_DASHBOARD_METRICS.escape_curve} />
    );

    expect(screen.getByTestId("escape-curve-panel")).toBeInTheDocument();
    expect(screen.getByText(/95% 大意线/)).toBeInTheDocument();
    expect(screen.getByText(/98% 自由阅读红线/)).toBeInTheDocument();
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
      "7.4/1k"
    );
    expect(screen.getByTestId("scissors-wpm-badge")).toHaveTextContent(
      "212 WPM"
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

  it("normalizes sparse ConceptHeatmap into 27 cells, supports domain filtering, and handles zero counts safely", () => {
    const normalizedEmpty = normalizeConceptHeatmap27([]);
    expect(normalizedEmpty).toHaveLength(27);
    expect(normalizedEmpty.every((c) => c.count === 0)).toBe(true);

    const { rerender } = render(
      <ConceptHeatmap cells={SEED_DASHBOARD_METRICS.concept_heatmap} />
    );

    // en-L3 has finance=14 in seedData
    expect(screen.getByTestId("heatmap-cell-en-L3")).toHaveTextContent("14");
    // de-L3 has 0 across all domains
    expect(screen.getByTestId("heatmap-cell-de-L3")).toHaveTextContent("0");

    // Filter to AI only: en-L2 = 11, en-L3 = 0
    fireEvent.click(screen.getByTestId("heatmap-domain-ai"));
    expect(screen.getByTestId("heatmap-cell-en-L2")).toHaveTextContent("11");
    expect(screen.getByTestId("heatmap-cell-en-L3")).toHaveTextContent("0");

    // Empty cells cold start
    rerender(<ConceptHeatmap cells={[]} />);
    expect(screen.getByTestId("heatmap-summary-badge")).toHaveTextContent(
      "累计 0 · 活跃 0/27"
    );
  });

  it("renders TransferAuditPanel KPIs and per-language FSRS table with zero-division safety", () => {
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

  it("renders 92 Kana + 24 DE Phonics matrix with Set deduplication, extra backend phonemes, and interactive toggles", () => {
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

    // 92 Kana buttons + 24 DE Phoneme buttons + 1 extra ("au")
    expect(KANA_92_CATALOG).toHaveLength(92);
    expect(DE_PHONEMES_24_CATALOG).toHaveLength(24);
    for (const ch of KANA_92_CATALOG) {
      expect(screen.getByTestId(`kana-cell-${ch}`)).toBeInTheDocument();
    }
    for (const ph of DE_PHONEMES_24_CATALOG) {
      expect(screen.getByTestId(`phoneme-cell-${ph}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("phoneme-cell-au")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // Deduplicated progress counts
    expect(screen.getByTestId("kana-progress-badge")).toHaveTextContent(
      "日语假名 2 / 92"
    );
    expect(screen.getByTestId("phoneme-progress-badge")).toHaveTextContent(
      "德语拼读 2 / 24 (+1)"
    );

    fireEvent.click(screen.getByTestId("kana-cell-か"));
    expect(onToggleKana).toHaveBeenCalledWith("か");

    fireEvent.click(screen.getByTestId("phoneme-cell-st"));
    expect(onTogglePhoneme).toHaveBeenCalledWith("st");
  });

  it("syncs DashboardView Kana/Phonics toggles directly with Zustand store", async () => {
    await act(async () => {
      render(<DashboardView />);
    });

    expect(screen.getByTestId("dashboard-view")).toBeInTheDocument();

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

    const stBtn = screen.getByTestId("phoneme-cell-st");
    expect(stBtn).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      fireEvent.click(stBtn);
    });
    expect(useAppStore.getState().unlockedPhonemes).not.toContain("st");
  });

  it("routes responsively across <1024px mobile CommuteView and >=1024px desktop 3-tab shell with viewModeOverride", async () => {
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

    // Resize to desktop >= 1024px
    setViewportWidth(1280);
    await waitFor(() => {
      expect(screen.getByTestId("app-root")).toHaveAttribute(
        "data-effective-mode",
        "desktop"
      );
    });
    expect(screen.getByTestId("workbench-view")).toBeInTheDocument();

    // Switch desktop tabs: workbench -> dossiers -> dashboard
    await act(async () => {
      fireEvent.click(screen.getByTestId("desktop-tab-dossiers"));
    });
    expect(screen.getByTestId("dossiers-view")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("desktop-tab-dashboard"));
    });
    expect(screen.getByTestId("dashboard-view")).toBeInTheDocument();

    // Manual preview override to mobile on desktop width still keeps shell bar accessible to switch back
    await act(async () => {
      fireEvent.click(screen.getByTestId("view-mode-mobile"));
    });
    expect(screen.getByTestId("app-root")).toHaveAttribute(
      "data-effective-mode",
      "mobile"
    );
    expect(screen.getByTestId("commute-view")).toBeInTheDocument();
    expect(screen.getByTestId("view-mode-desktop")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("view-mode-desktop"));
    });
    expect(screen.getByTestId("app-root")).toHaveAttribute(
      "data-effective-mode",
      "desktop"
    );
  });

  it("supports Dossier -> Workbench source paragraph jump and Outbox flush controls in App", async () => {
    setViewportWidth(1280);
    await act(async () => {
      render(<App />);
    });

    // Queue an offline lookup event into Outbox
    await act(async () => {
      await useAppStore.getState().recordLookup("en", "tail-risk", "tail risk");
    });
    expect(screen.getByTestId("outbox-badge")).toHaveTextContent("Outbox: 1");

    // Jump from DossiersView back to WorkbenchView source paragraph
    await act(async () => {
      fireEvent.click(screen.getByTestId("desktop-tab-dossiers"));
    });
    const jumpBtn = screen.getByRole("button", { name: /回跳原文/ });
    await act(async () => {
      fireEvent.click(jumpBtn);
    });

    await waitFor(() => {
      expect(screen.getByTestId("workbench-view")).toBeInTheDocument();
    });
    const highlighted = document.querySelector('[data-flag-highlighted="true"]');
    expect(highlighted).not.toBeNull();

    // Go online and verify flush button is enabled and clickable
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
      fireEvent.click(screen.getByTestId("offline-toggle"));
    });
    const flushBtn = screen.getByTestId("flush-outbox-btn");
    expect(flushBtn).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(flushBtn);
    });

    await waitFor(() => {
      expect(screen.getByTestId("outbox-badge")).toHaveTextContent("Outbox: 0");
    });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("renders zero forbidden personal-phase UI strings across mobile and all desktop views", async () => {
    const forbiddenTokens = [
      ["/auth/", "login"].join(""),
      ["/auth/", "signup"].join(""),
      "stripe",
      ["subscription", "_billing"].join(""),
      ["public", "_plaza"].join(""),
      ["SUPABASE_SERVICE_", "ROLE_KEY"].join(""),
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

    assertNoForbidden(container.textContent ?? "");

    setViewportWidth(1280);
    await waitFor(() => {
      expect(screen.getByTestId("workbench-view")).toBeInTheDocument();
    });
    assertNoForbidden(container.textContent ?? "");

    await act(async () => {
      fireEvent.click(screen.getByTestId("desktop-tab-dossiers"));
    });
    assertNoForbidden(container.textContent ?? "");

    await act(async () => {
      fireEvent.click(screen.getByTestId("desktop-tab-dashboard"));
    });
    assertNoForbidden(container.textContent ?? "");
  });

  it("clamps TransferAuditPanel tier3Mastered <= totalLemmas when total_lemmas <= 0 and clamps DashboardView ticker NaN/negative metrics", async () => {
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

    // Pending online fetch with negative & NaN metrics in DashboardView ticker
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
        },
      },
    });

    await act(async () => {
      render(<DashboardView />);
    });

    const dashEl = screen.getByTestId("dashboard-view");
    expect(dashEl.innerHTML).not.toContain("NaN");
    expect(dashEl.innerHTML).not.toContain("Infinity");
    expect(dashEl).toHaveTextContent("裸读: 0.0%");
    expect(dashEl).toHaveTextContent("流速: 0 WPM");
    expect(dashEl).toHaveTextContent("词库: 0");
  });
});
