import { useCallback, useEffect, useState } from "react";

export type ReadingTheme = "light" | "dark";
export type ReaderFontSize = "sm" | "md" | "lg";
export type ReaderFontFamily = "sans" | "serif";

export interface ReadingPrefs {
  theme: ReadingTheme;
  fontSize: ReaderFontSize;
  fontFamily: ReaderFontFamily;
}

const PREFS_STORAGE_KEY = "app-reading-prefs";
const THEME_STORAGE_KEY = "app-reading-theme";

const DEFAULT_PREFS: ReadingPrefs = {
  theme: "light",
  fontSize: "md",
  fontFamily: "sans",
};

const FONT_SIZE_PX: Record<ReaderFontSize, string> = {
  sm: "15px",
  md: "17px",
  lg: "19px",
};

const LINE_HEIGHT_BY_SIZE: Record<ReaderFontSize, string> = {
  sm: "1.75",
  md: "1.8",
  lg: "1.85",
};

const listeners = new Set<(prefs: ReadingPrefs) => void>();

function isValidTheme(v: unknown): v is ReadingTheme {
  return v === "light" || v === "dark";
}

function isValidFontSize(v: unknown): v is ReaderFontSize {
  return v === "sm" || v === "md" || v === "lg";
}

function isValidFontFamily(v: unknown): v is ReaderFontFamily {
  return v === "sans" || v === "serif";
}

function sanitizePrefs(raw: Partial<ReadingPrefs> | null | undefined): ReadingPrefs {
  return {
    theme: isValidTheme(raw?.theme) ? raw.theme : DEFAULT_PREFS.theme,
    fontSize: isValidFontSize(raw?.fontSize) ? raw.fontSize : DEFAULT_PREFS.fontSize,
    fontFamily: isValidFontFamily(raw?.fontFamily)
      ? raw.fontFamily
      : DEFAULT_PREFS.fontFamily,
  };
}

export function loadReadingPrefs(): ReadingPrefs {
  if (typeof window === "undefined") {
    return { ...DEFAULT_PREFS };
  }

  try {
    const rawJson = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (rawJson) {
      const parsed = JSON.parse(rawJson) as Partial<ReadingPrefs>;
      return sanitizePrefs(parsed);
    }

    const legacyTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidTheme(legacyTheme)) {
      return { ...DEFAULT_PREFS, theme: legacyTheme };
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

  root.dataset.theme = clean.theme;
  root.dataset.readerSize = clean.fontSize;
  root.dataset.readerFont = clean.fontFamily;
  root.classList.toggle("dark", clean.theme === "dark");

  root.style.setProperty("--reader-font-size", FONT_SIZE_PX[clean.fontSize]);
  root.style.setProperty(
    "--reader-line-height",
    LINE_HEIGHT_BY_SIZE[clean.fontSize]
  );
  root.style.setProperty(
    "--reader-font-family",
    clean.fontFamily === "serif" ? "var(--font-serif)" : "var(--font-sans)"
  );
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
    (theme: ReadingTheme) => {
      updatePrefs((curr) => ({ ...curr, theme }));
    },
    [updatePrefs]
  );

  const toggleTheme = useCallback(() => {
    updatePrefs((curr) => ({
      ...curr,
      theme: curr.theme === "light" ? "dark" : "light",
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

  return {
    prefs,
    setTheme,
    toggleTheme,
    setFontSize,
    setFontFamily,
  };
}
