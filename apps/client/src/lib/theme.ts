import { useCallback, useEffect, useState } from "react";
import { nativeAudioBridge } from "./nativeAudioBridge";

export type ThemeId = "paper" | "sepia" | "ink" | "night";
export type ReadingTheme = ThemeId;
export type LegacyReadingTheme = ThemeId | "light" | "dark";
export type ReaderFontSize = "sm" | "md" | "lg";
export type ReaderFontFamily = "sans" | "serif";
export type ReaderMeasure = "narrow" | "standard" | "wide";
export type FuriganaMode = "auto" | "show" | "hide";
export type ReadingLayer = "immersion" | "bilingual" | "full_zh" | "deep";

export interface ReadingPrefs {
  theme: ThemeId;
  fontSize: ReaderFontSize;
  fontFamily: ReaderFontFamily;
  measure: ReaderMeasure;
  furiganaMode: FuriganaMode;
  readingLayer: ReadingLayer;
}

const PREFS_STORAGE_KEY = "app-reading-prefs";
const THEME_STORAGE_KEY = "app-reading-theme";

const DEFAULT_PREFS: ReadingPrefs = {
  theme: "paper",
  fontSize: "md",
  fontFamily: "serif",
  measure: "standard",
  furiganaMode: "auto",
  readingLayer: "immersion",
};

const FONT_SIZE_PX: Record<ReaderFontSize, string> = {
  sm: "15px",
  md: "17px",
  lg: "19px",
};

const LINE_HEIGHT_BY_SIZE: Record<ReaderFontSize, string> = {
  sm: "1.75",
  md: "1.82",
  lg: "1.88",
};

const MEASURE_CH: Record<ReaderMeasure, string> = {
  narrow: "58ch",
  standard: "65ch",
  wide: "74ch",
};

const listeners = new Set<(prefs: ReadingPrefs) => void>();

export function normalizeTheme(v: unknown): ThemeId {
  if (v === "paper" || v === "light") return "paper";
  if (v === "sepia") return "sepia";
  if (v === "ink") return "ink";
  if (v === "night" || v === "dark") return "night";
  return DEFAULT_PREFS.theme;
}

function isValidFontSize(v: unknown): v is ReaderFontSize {
  return v === "sm" || v === "md" || v === "lg";
}

function isValidFontFamily(v: unknown): v is ReaderFontFamily {
  return v === "sans" || v === "serif";
}

function isValidMeasure(v: unknown): v is ReaderMeasure {
  return v === "narrow" || v === "standard" || v === "wide";
}

function isValidFuriganaMode(v: unknown): v is FuriganaMode {
  return v === "auto" || v === "show" || v === "hide";
}

function isValidReadingLayer(v: unknown): v is ReadingLayer {
  return (
    v === "immersion" ||
    v === "bilingual" ||
    v === "full_zh" ||
    v === "deep"
  );
}

function sanitizePrefs(
  raw: Partial<Record<keyof ReadingPrefs, unknown>> | null | undefined
): ReadingPrefs {
  return {
    theme: normalizeTheme(raw?.theme),
    fontSize: isValidFontSize(raw?.fontSize)
      ? raw.fontSize
      : DEFAULT_PREFS.fontSize,
    fontFamily: isValidFontFamily(raw?.fontFamily)
      ? raw.fontFamily
      : DEFAULT_PREFS.fontFamily,
    measure: isValidMeasure(raw?.measure) ? raw.measure : DEFAULT_PREFS.measure,
    furiganaMode: isValidFuriganaMode(raw?.furiganaMode)
      ? raw.furiganaMode
      : DEFAULT_PREFS.furiganaMode,
    readingLayer: isValidReadingLayer(raw?.readingLayer)
      ? raw.readingLayer
      : DEFAULT_PREFS.readingLayer,
  };
}

export function loadReadingPrefs(): ReadingPrefs {
  if (typeof window === "undefined") {
    return { ...DEFAULT_PREFS };
  }

  try {
    const rawJson = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (rawJson) {
      const parsed = JSON.parse(rawJson) as Partial<
        Record<keyof ReadingPrefs, unknown>
      >;
      return sanitizePrefs(parsed);
    }

    const legacyTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (legacyTheme) {
      return { ...DEFAULT_PREFS, theme: normalizeTheme(legacyTheme) };
    }
  } catch {
    // Ignore storage read restrictions (e.g. private mode / jsdom edge cases)
  }

  return { ...DEFAULT_PREFS };
}

export function applyReadingPrefs(prefs: ReadingPrefs): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  const clean = sanitizePrefs(prefs);
  const themeChanged = Boolean(root.dataset.theme && root.dataset.theme !== clean.theme);

  if (themeChanged) {
    root.classList.add("theme-switching");
  }

  root.dataset.theme = clean.theme;
  root.dataset.readerSize = clean.fontSize;
  root.dataset.readerFont = clean.fontFamily;
  root.dataset.readerMeasure = clean.measure;
  root.dataset.furiganaMode = clean.furiganaMode;
  root.dataset.readingLayer = clean.readingLayer;
  root.classList.toggle("dark", clean.theme === "night");

  root.style.setProperty("--reader-font-size", FONT_SIZE_PX[clean.fontSize]);
  root.style.setProperty(
    "--reader-line-height",
    LINE_HEIGHT_BY_SIZE[clean.fontSize]
  );
  root.style.setProperty("--reader-max-width", MEASURE_CH[clean.measure]);
  root.style.setProperty(
    "--reader-font-family",
    clean.fontFamily === "serif" ? "var(--font-serif)" : "var(--font-sans)"
  );

  if (themeChanged) {
    // Force synchronous style flush with transitions disabled so theme switch is instant
    void root.offsetHeight;
    root.classList.remove("theme-switching");
  }

  const nativeBarTheme: "paper" | "ink" | "night" =
    clean.theme === "sepia" ? "paper" : clean.theme;
  void nativeAudioBridge.setSystemBarTheme({ theme: nativeBarTheme });
}

export function saveReadingPrefs(prefs: ReadingPrefs): void {
  const clean = sanitizePrefs(prefs);

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(clean));
      window.localStorage.setItem(THEME_STORAGE_KEY, clean.theme);
    } catch {
      // Ignore storage quota / security errors
    }
  }

  applyReadingPrefs(clean);

  for (const listener of listeners) {
    listener(clean);
  }
}

export function useReadingPrefs() {
  const [prefs, setPrefsState] = useState<ReadingPrefs>(() => loadReadingPrefs());

  useEffect(() => {
    applyReadingPrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    const handleUpdate = (next: ReadingPrefs) => {
      setPrefsState(next);
    };
    listeners.add(handleUpdate);

    const handleStorage = (e: StorageEvent) => {
      if (e.key === PREFS_STORAGE_KEY || e.key === THEME_STORAGE_KEY) {
        const loaded = loadReadingPrefs();
        applyReadingPrefs(loaded);
        setPrefsState(loaded);
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("storage", handleStorage);
    }

    return () => {
      listeners.delete(handleUpdate);
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", handleStorage);
      }
    };
  }, []);

  const updatePrefs = useCallback(
    (updater: (current: ReadingPrefs) => ReadingPrefs) => {
      const next = sanitizePrefs(updater(loadReadingPrefs()));
      saveReadingPrefs(next);
    },
    []
  );

  const setTheme = useCallback(
    (theme: LegacyReadingTheme) => {
      updatePrefs((curr) => ({ ...curr, theme: normalizeTheme(theme) }));
    },
    [updatePrefs]
  );

  const toggleTheme = useCallback(() => {
    updatePrefs((curr) => ({
      ...curr,
      theme: curr.theme === "night" ? "paper" : "night",
    }));
  }, [updatePrefs]);

  const setFontSize = useCallback(
    (fontSize: ReaderFontSize) => {
      updatePrefs((curr) => ({ ...curr, fontSize }));
    },
    [updatePrefs]
  );

  const setFontFamily = useCallback(
    (fontFamily: ReaderFontFamily) => {
      updatePrefs((curr) => ({ ...curr, fontFamily }));
    },
    [updatePrefs]
  );

  const setMeasure = useCallback(
    (measure: ReaderMeasure) => {
      updatePrefs((curr) => ({ ...curr, measure }));
    },
    [updatePrefs]
  );

  const setFuriganaMode = useCallback(
    (furiganaMode: FuriganaMode) => {
      updatePrefs((curr) => ({ ...curr, furiganaMode }));
    },
    [updatePrefs]
  );

  const setReadingLayer = useCallback(
    (readingLayer: ReadingLayer) => {
      updatePrefs((curr) => ({ ...curr, readingLayer }));
    },
    [updatePrefs]
  );

  return {
    prefs,
    setTheme,
    toggleTheme,
    setFontSize,
    setFontFamily,
    setMeasure,
    setFuriganaMode,
    setReadingLayer,
  };
}
