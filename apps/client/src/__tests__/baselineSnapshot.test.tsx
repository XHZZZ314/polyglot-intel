import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { resetAppSettings } from "@/lib/appSettings";
import {
  createMemoryMagazineBackend,
  resetMagazineBackend,
  setMagazineBackend,
} from "@/lib/offlineMagazine";
import { SEED_ARTICLES } from "@/lib/seedData";
import { loadReadingPrefs, normalizeTheme } from "@/lib/theme";
import { useAppStore } from "@/store/useAppStore";

function setViewport(width: number) {
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: width,
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

describe("M0 Baseline Parity, 5-Slice Store & Book-Editorial Shell Contract", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAppSettings();
    resetMagazineBackend();
    setMagazineBackend(createMemoryMagazineBackend());
    useAppStore.getState().resetStoreForTesting();
    useAppStore.getState().setOfflineSimulated(true);
  });

  afterEach(() => {
    window.localStorage.clear();
    resetAppSettings();
    vi.restoreAllMocks();
  });

  it("renders same seed bundle cleanly on mobile (390px) and desktop (1280px) with notch-safe header and 56px rail", async () => {
    const targetArticle = SEED_ARTICLES[0];
    setViewport(390);

    await act(async () => {
      render(<App />);
    });

    expect(screen.getByTestId("app-root")).toHaveAttribute(
      "data-effective-mode",
      "mobile"
    );
    expect(screen.getByTestId("commute-view")).toBeInTheDocument();
    expect(screen.getByTestId("morning-pulse-feed")).toBeInTheDocument();

    // Verify notch-safe mobile header: outer has safe-top WITHOUT h-[52px], inner carries h-[52px]
    const mobileHeader = screen.getByTestId("app-shell-bar");
    expect(mobileHeader.className).toContain("safe-top");
    expect(mobileHeader.className).not.toContain("h-[52px]");
    expect(mobileHeader.querySelector(".h-\\[52px\\]")).not.toBeNull();

    // Open active seed article on mobile
    await act(async () => {
      await useAppStore.getState().selectArticle(targetArticle.id);
      useAppStore.getState().setCommuteSubView("reader");
    });
    expect(screen.getByTestId("syntax-xray-reader")).toBeInTheDocument();
    expect(screen.getByText(targetArticle.title)).toBeInTheDocument();

    // Switch to desktop 1280px and verify slim 56px icon rail + Workbench
    setViewport(1280);
    await waitFor(() => {
      expect(screen.getByTestId("app-root")).toHaveAttribute(
        "data-effective-mode",
        "desktop"
      );
    });
    expect(screen.getByTestId("workbench-view")).toBeInTheDocument();
    expect(screen.getByTestId("app-shell-bar").className).toContain("w-[56px]");
  });

  it("coordinates all 5 store slices (reader, audio, study, sync, settings) cleanly", async () => {
    const store = useAppStore.getState();

    // Settings slice
    store.setViewModeOverride("mobile");
    expect(useAppStore.getState().viewModeOverride).toBe("mobile");

    // Study slice + Sync slice outbox
    await store.recordLookup("en", "liquidity", "liquidity");
    expect(useAppStore.getState().pendingOutboxCount).toBeGreaterThanOrEqual(1);
    expect(
      useAppStore
        .getState()
        .lexicalLedger.some((row) => row.lemma.toLowerCase() === "liquidity")
    ).toBe(true);

    // Reader slice
    await store.toggleArticleReadStatus(SEED_ARTICLES[0].id);
    expect(
      useAppStore
        .getState()
        .articles.find((a) => a.id === SEED_ARTICLES[0].id)?.read_status
    ).toBe("completed");

    // Audio slice
    await store.setPlaybackRate(1.25);
    expect(useAppStore.getState().playbackRate).toBe(1.25);

    // Reset works cleanly across all 5 slices
    store.resetStoreForTesting();
    expect(useAppStore.getState().viewModeOverride).toBe("auto");
    expect(useAppStore.getState().playbackRate).toBe(1.0);
    expect(useAppStore.getState().pendingOutboxCount).toBe(0);
  });

  it("migrates legacy light/dark themes to paper/night and exposes 4-section SettingsConsole with 3 tactile themes", async () => {
    expect(normalizeTheme("light")).toBe("paper");
    expect(normalizeTheme("dark")).toBe("night");
    expect(normalizeTheme("ink")).toBe("ink");

    window.localStorage.setItem(
      "app-reading-prefs",
      JSON.stringify({ theme: "dark", fontSize: "md", fontFamily: "sans" })
    );
    expect(loadReadingPrefs().theme).toBe("night");

    window.localStorage.clear();
    expect(loadReadingPrefs().theme).toBe("paper");
    expect(loadReadingPrefs().fontFamily).toBe("serif");
    expect(loadReadingPrefs().measure).toBe("standard");

    setViewport(1280);
    await act(async () => {
      render(<App />);
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("sync-settings-btn"));
    });
    expect(screen.getByTestId("sync-settings-popover")).toBeInTheDocument();
    expect(screen.getByTestId("settings-section-appearance")).toBeInTheDocument();
    expect(screen.getByTestId("settings-section-sync")).toBeInTheDocument();
    expect(screen.getByTestId("settings-section-ai")).toBeInTheDocument();
    expect(screen.getByTestId("settings-section-nodes")).toBeInTheDocument();
    expect(screen.getByTestId("key-target-node-badge")).toBeInTheDocument();

    // Switch through all 3 book themes inside SettingsConsole
    fireEvent.click(screen.getByTestId("console-theme-night"));
    expect(document.documentElement.dataset.theme).toBe("night");
    fireEvent.click(screen.getByTestId("console-theme-ink"));
    expect(document.documentElement.dataset.theme).toBe("ink");
    fireEvent.click(screen.getByTestId("console-theme-paper"));
    expect(document.documentElement.dataset.theme).toBe("paper");
  });
});
