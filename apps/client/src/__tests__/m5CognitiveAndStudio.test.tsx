import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommuteBlindMode } from "@/features/commute/CommuteBlindMode";
import { FsrsFastDeck } from "@/features/commute/FsrsFastDeck";
import { SyntaxXRayReader } from "@/features/commute/SyntaxXRayReader";
import { DashboardView } from "@/features/dashboard/DashboardView";
import { TodayPlanBar } from "@/features/home/TodayPlanBar";
import { WorkbenchView } from "@/features/workbench/WorkbenchView";
import { resetAppSettings } from "@/lib/appSettings";
import {
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import { SEED_ARTICLE_FINANCE_ID, SEED_DASHBOARD_METRICS } from "@/lib/seedData";
import { useAppStore } from "@/store/useAppStore";

describe("M5 Cognitive Scaffolding, TodayHub, Blind Commute & Desktop Studio", () => {
  beforeEach(() => {
    resetAppSettings();
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
  });

  afterEach(() => {
    resetAppSettings();
    vi.restoreAllMocks();
  });

  it("renders TodayPlanBar defaulting to FOCUS_20M (20分精读) and switches modes cleanly", () => {
    const onOpenArticle = vi.fn();
    const onOpenBlindCommute = vi.fn();
    render(
      <TodayPlanBar
        onOpenArticle={onOpenArticle}
        onOpenBlindCommute={onOpenBlindCommute}
      />
    );

    expect(screen.getByTestId("today-plan-bar")).toBeInTheDocument();
    expect(screen.getByTestId("plan-mode-FOCUS_20M")).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(screen.getByTestId("plan-mode-COMMUTE_10M")).toHaveAttribute(
      "aria-selected",
      "false"
    );

    fireEvent.click(screen.getByTestId("plan-mode-COMMUTE_10M"));
    expect(screen.getByTestId("plan-mode-COMMUTE_10M")).toHaveAttribute(
      "aria-selected",
      "true"
    );

    fireEvent.click(screen.getByTestId("open-blind-commute-btn"));
    expect(onOpenBlindCommute).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("today-plan-start-btn"));
    expect(onOpenArticle).toHaveBeenCalledTimes(1);
  });

  it("renders 5-zone cognitive scaffolding in SyntaxXRayReader: PreReadWarmup, LensBar, SELF_INFER guess-first, StruggleLifeline, and PostReadConsolidation", async () => {
    await act(async () => {
      await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    });

    render(<SyntaxXRayReader />);

    // 1. ReaderLensBar + AI provenance pill
    expect(screen.getByTestId("reader-lens-bar")).toBeInTheDocument();
    expect(screen.getByTestId("reader-ai-meta-pill")).toHaveTextContent(
      "gemini-3.5-flash"
    );

    // 2. PreReadWarmupSheet with continuity diff & coverage pill
    expect(screen.getByTestId("pre-read-warmup-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("continuity-diff-badge")).toBeInTheDocument();
    expect(screen.getByTestId("coverage-summary-pill")).toHaveTextContent(
      /覆盖 95%.*估算值/
    );
    fireEvent.click(screen.getByTestId("pre-read-warmup-toggle"));
    expect(screen.getByTestId("pre-read-warmup-body")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId("pre-teach-ack-tail"));
    });
    expect(screen.getByTestId("pre-teach-ack-tail")).toHaveTextContent("已记下");

    // 3. SELF_INFER guess-first on "basis point" (s4) shows inferHint BEFORE gloss
    const basisSpan = document.querySelector(
      '[data-target-lemma="basis point"]'
    ) as HTMLElement;
    expect(basisSpan).not.toBeNull();
    fireEvent.click(basisSpan);
    expect(
      screen.getByTestId("self-infer-box-basis point")
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId("self-infer-correct-basis point"));
    });
    expect(
      screen.queryByTestId("self-infer-box-basis point")
    ).not.toBeInTheDocument();

    // 4. Second struggle signal triggers StruggleLifelinePill -> toggle Plain L2 paraphrase
    const tailSpan = document.querySelector(
      '[data-target-lemma="tail"]'
    ) as HTMLElement;
    fireEvent.click(tailSpan);
    expect(screen.getByTestId("struggle-lifeline-pill")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("lifeline-plain-l2-btn"));
    expect(screen.getByTestId("sentence-plain-l2-s1")).toBeInTheDocument();

    // 5. PostReadConsolidationCard comprehension check + ephemeral glossary
    expect(screen.getByTestId("post-read-consolidation-card")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("post-read-opt-0-1"));
    expect(screen.getByTestId("post-read-feedback-0")).toHaveTextContent(
      "理解准确"
    );
    expect(screen.getByTestId("ephemeral-glossary-card")).toBeInTheDocument();
  });

  it("renders CommuteBlindMode oversized controls, chapter switcher, and flag action", async () => {
    const onClose = vi.fn();
    render(<CommuteBlindMode open={true} onClose={onClose} />);

    expect(screen.getByTestId("commute-blind-mode")).toBeInTheDocument();
    expect(screen.getByTestId("blind-play-pause-btn")).toBeInTheDocument();
    expect(screen.getByTestId("blind-chapter-primer")).toBeInTheDocument();

    const prevFlagCount = useAppStore.getState().commuteFlags.length;
    await act(async () => {
      fireEvent.click(screen.getByTestId("blind-flag-btn"));
    });
    expect(useAppStore.getState().commuteFlags.length).toBe(prevFlagCount + 1);
    expect(screen.getByTestId("blind-mode-feedback")).toHaveTextContent(
      "已标记当前位置"
    );
  });

  it("supports IME-safe keyboard shortcuts and Cmd/Ctrl+K CommandPalette in Desktop Studio WorkbenchView", async () => {
    await act(async () => {
      await useAppStore.getState().selectArticle(SEED_ARTICLE_FINANCE_ID);
    });
    render(<WorkbenchView initialView="reader" />);

    expect(screen.getByTestId("desktop-left-article-rail")).toBeInTheDocument();

    // IME composing keydown must be ignored
    const composingEvent = new KeyboardEvent("keydown", {
      key: "3",
      bubbles: true,
    });
    Object.defineProperty(composingEvent, "isComposing", { value: true });
    act(() => {
      window.dispatchEvent(composingEvent);
    });
    expect(screen.getByTestId("reader-lens-clean")).toHaveAttribute(
      "aria-selected",
      "true"
    );

    // Non-composing "4" switches to xray lens
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }));
    });
    expect(screen.getByTestId("reader-lens-xray")).toHaveAttribute(
      "aria-selected",
      "true"
    );

    // Ctrl+K opens CommandPalette
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
      );
    });
    expect(screen.getByTestId("command-palette")).toBeInTheDocument();
  });

  it("shows 3-chip lapse diagnosis banner after rating 1 (忘记) in FsrsFastDeck and records error_category_tag", async () => {
    render(<FsrsFastDeck />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("lex-rate-1"));
    });

    expect(screen.getByTestId("lapse-diag-chips")).toBeInTheDocument();
    expect(screen.getByTestId("lapse-chip-morphology")).toBeInTheDocument();
    expect(screen.getByTestId("lapse-chip-synonym_nuance")).toBeInTheDocument();
    expect(screen.getByTestId("lapse-chip-syntax_structure")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("lapse-chip-morphology"));
    });

    const outbox = useAppStore.getState().outbox;
    const taggedEvt = outbox.find(
      (e) =>
        e.type === "fsrs_event" &&
        e.payload.error_category_tag === "morphology"
    );
    expect(taggedEvt).toBeDefined();
  });

  it("displays honest 估算基线 badge in DashboardView when coverage_is_estimated is true", async () => {
    useAppStore.setState({
      refreshDashboardMetrics: async () => undefined,
      dashboardMetrics: {
        ...SEED_DASHBOARD_METRICS,
        escape_curve: [
          {
            date: "2026-11-27",
            coverage_pct: 93.2,
            articles_sampled: 2,
            coverage_is_estimated: true,
            target_95: 95,
            target_98: 98,
          },
        ],
      },
    });

    await act(async () => {
      render(<DashboardView />);
    });

    expect(
      screen.getByTestId("kpi-coverage-estimated-badge")
    ).toHaveTextContent("估算基线");
  });
});
