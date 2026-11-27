import { useMemo, useState } from "react";
import { ChevronRight, Volume2 } from "lucide-react";
import {
  DE_PHONEMES_24_CATALOG,
  KANA_92_CATALOG,
  KANA_92_METADATA,
} from "@/lib/seedData";
import { useAppStore } from "@/store/useAppStore";

export interface KanaPhonicsMatrixPanelProps {
  unlockedKana: string[];
  unlockedPhonemes: string[];
  onToggleKana: (kana: string) => void;
  onTogglePhoneme: (phoneme: string) => void;
  defaultExpanded?: boolean;
}

type PhonicsTab = "hiragana" | "katakana" | "german";

const DE_PHONEME_HINTS: Record<string, string> = {
  ie: "长音 i · Biene",
  ei: "双元音 ai · Zeit",
  eu: "双元音 oi · Euro",
  äu: "变音 oi · Häuser",
  ch: "轻摩擦音 · Buch",
  sch: "读作 sh · Schule",
  sp: "词首 shp · Sprache",
  st: "词首 sht · Stadt",
  ä: "变音 ä · Märkte",
  ö: "圆唇 ö · Ökonomie",
  ü: "圆唇 ü · München",
  ß: "清音 s · Straße",
  z: "读作 ts · Zins",
  v: "读作 f · Vater",
  w: "读作 v · Wirtschaft",
  qu: "读作 kv · Quelle",
  pf: "连读 pf · Pferd",
  tz: "短音后 ts · Satz",
  ck: "短音后 k · Brücke",
  ng: "鼻音 ng · Zeitung",
  ig: "词尾 ich · wichtig",
  tion: "词尾 tsion · Inflation",
  ung: "名词后缀 · Regierung",
  heit: "名词后缀 · Freiheit",
  au: "双元音 au · Haus",
  nk: "鼻音 + k · Bank",
  j: "读作 y · Jahr",
};

const DE_PHONEME_SPEECH_WORDS: Record<string, string> = {
  ie: "Biene",
  ei: "Zeit",
  eu: "Euro",
  äu: "Häuser",
  ch: "Buch",
  sch: "Schule",
  sp: "Sprache",
  st: "Stadt",
  ä: "Märkte",
  ö: "Ökonomie",
  ü: "München",
  ß: "Straße",
  z: "Zins",
  v: "Vater",
  w: "Wirtschaft",
  qu: "Quelle",
  pf: "Pferd",
  tz: "Satz",
  ck: "Brücke",
  ng: "Zeitung",
  ig: "wichtig",
  tion: "Inflation",
  ung: "Regierung",
  heit: "Freiheit",
  au: "Haus",
  nk: "Bank",
  j: "Jahr",
};

const PHONICS_TABS: Array<{ id: PhonicsTab; label: string }> = [
  { id: "hiragana", label: "平假名" },
  { id: "katakana", label: "片假名" },
  { id: "german", label: "德语拼读" },
];

export function KanaPhonicsMatrixPanel({
  unlockedKana,
  unlockedPhonemes,
  onToggleKana,
  onTogglePhoneme,
  defaultExpanded = false,
}: KanaPhonicsMatrixPanelProps) {
  const speakText = useAppStore((s) => s.speakText);
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [activeTab, setActiveTab] = useState<PhonicsTab>("hiragana");

  const unlockedKanaSet = useMemo(
    () => new Set<string>(unlockedKana),
    [unlockedKana]
  );
  const unlockedPhonemeSet = useMemo(
    () => new Set<string>(unlockedPhonemes),
    [unlockedPhonemes]
  );

  const kanaKnownSet = useMemo(() => new Set<string>(KANA_92_CATALOG), []);
  const unlockedKanaCount = useMemo(() => {
    let count = 0;
    for (const ch of unlockedKanaSet) {
      if (kanaKnownSet.has(ch)) count += 1;
    }
    return count;
  }, [unlockedKanaSet, kanaKnownSet]);

  const deKnownSet = useMemo(() => new Set<string>(DE_PHONEMES_24_CATALOG), []);
  const extraPhonemes = useMemo(
    () =>
      Array.from(unlockedPhonemeSet).filter((token) => !deKnownSet.has(token)),
    [unlockedPhonemeSet, deKnownSet]
  );
  const unlockedBasePhonemeCount = useMemo(() => {
    let count = 0;
    for (const ph of unlockedPhonemeSet) {
      if (deKnownSet.has(ph)) count += 1;
    }
    return count;
  }, [unlockedPhonemeSet, deKnownSet]);

  const hiraganaEntries = useMemo(
    () =>
      KANA_92_METADATA.map((entry) => ({
        char: entry.kana,
        romaji: entry.romaji,
      })),
    []
  );

  const katakanaEntries = useMemo(
    () =>
      KANA_92_METADATA.map((entry) => ({
        char: entry.katakana,
        romaji: entry.romaji,
      })),
    []
  );

  const handleKanaClick = (char: string) => {
    void speakText(char, "ja", 0.9);
    onToggleKana(char);
  };

  const handlePhonemeClick = (phoneme: string) => {
    const sampleWord = DE_PHONEME_SPEECH_WORDS[phoneme] ?? phoneme;
    void speakText(sampleWord, "de", 0.9);
    onTogglePhoneme(phoneme);
  };

  return (
    <section
      data-testid="kana-phonics-matrix"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] overflow-hidden"
    >
      {/* Collapsed-by-default Accordion Header */}
      <button
        type="button"
        data-testid="kana-phonics-toggle"
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded((open) => !open)}
        className="w-full px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-[var(--bg-subtle)]/60 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          <ChevronRight
            className={`w-4 h-4 text-[var(--text-tertiary)] transition-transform ${
              isExpanded ? "rotate-90" : ""
            }`}
          />
          <span className="text-base font-semibold text-[var(--text-primary)]">
            五十音与德语发音表
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span
            data-testid="kana-progress-badge"
            className="px-2.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
          >
            日语 {unlockedKanaCount} / 92
          </span>
          <span
            data-testid="phoneme-progress-badge"
            className="px-2.5 py-0.5 rounded-full bg-[var(--success-soft)] text-[var(--success)] font-medium"
          >
            德语 {unlockedBasePhonemeCount} / 24
            {extraPhonemes.length > 0 ? ` (+${extraPhonemes.length})` : ""}
          </span>
        </div>
      </button>

      {isExpanded && (
        <div
          data-testid="kana-phonics-body"
          className="border-t border-[var(--border-subtle)] px-5 pb-5 pt-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="inline-flex items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
              <Volume2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>点击朗读发音并标记已掌握状态</span>
            </p>

            <div
              className="inline-flex items-center rounded-full bg-[var(--bg-subtle)] p-1 gap-1"
              role="tablist"
              aria-label="发音表分类"
            >
              {PHONICS_TABS.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`phonics-tab-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {activeTab === "hiragana" && (
            <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-2">
              {hiraganaEntries.map((item) => {
                const isUnlocked = unlockedKanaSet.has(item.char);
                return (
                  <button
                    key={item.char}
                    type="button"
                    data-testid={`kana-cell-${item.char}`}
                    aria-pressed={isUnlocked}
                    onClick={() => handleKanaClick(item.char)}
                    className={`min-h-[48px] rounded-xl border px-2 py-2 flex flex-col items-center justify-center transition-colors cursor-pointer ${
                      isUnlocked
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                        : "bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="text-base font-medium leading-none">
                      {item.char}
                    </span>
                    <span className="text-[11px] text-[var(--text-tertiary)] mt-1">
                      {item.romaji}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === "katakana" && (
            <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-2">
              {katakanaEntries.map((item) => {
                const isUnlocked = unlockedKanaSet.has(item.char);
                return (
                  <button
                    key={item.char}
                    type="button"
                    data-testid={`kana-cell-${item.char}`}
                    aria-pressed={isUnlocked}
                    onClick={() => handleKanaClick(item.char)}
                    className={`min-h-[48px] rounded-xl border px-2 py-2 flex flex-col items-center justify-center transition-colors cursor-pointer ${
                      isUnlocked
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                        : "bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="text-base font-medium leading-none">
                      {item.char}
                    </span>
                    <span className="text-[11px] text-[var(--text-tertiary)] mt-1">
                      {item.romaji}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === "german" && (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
              {DE_PHONEMES_24_CATALOG.map((phoneme) => {
                const isUnlocked = unlockedPhonemeSet.has(phoneme);
                return (
                  <button
                    key={phoneme}
                    type="button"
                    data-testid={`phoneme-cell-${phoneme}`}
                    aria-pressed={isUnlocked}
                    onClick={() => handlePhonemeClick(phoneme)}
                    className={`min-h-[52px] rounded-xl border px-3 py-2 flex flex-col items-start justify-center text-left transition-colors cursor-pointer ${
                      isUnlocked
                        ? "bg-[var(--success-soft)] border-[var(--success)] text-[var(--success)]"
                        : "bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="text-sm font-semibold leading-tight">
                      {phoneme}
                    </span>
                    <span className="text-[11px] text-[var(--text-tertiary)] truncate max-w-full mt-0.5">
                      {DE_PHONEME_HINTS[phoneme] ?? "德语拼读"}
                    </span>
                  </button>
                );
              })}
              {extraPhonemes.map((phoneme) => (
                <button
                  key={`extra-${phoneme}`}
                  type="button"
                  data-testid={`phoneme-cell-${phoneme}`}
                  aria-pressed={true}
                  onClick={() => handlePhonemeClick(phoneme)}
                  className="min-h-[52px] rounded-xl border px-3 py-2 flex flex-col items-start justify-center text-left bg-[var(--success-soft)] border-[var(--success)] text-[var(--success)] cursor-pointer"
                >
                  <span className="text-sm font-semibold leading-tight">
                    {phoneme}
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)] truncate max-w-full mt-0.5">
                    {DE_PHONEME_HINTS[phoneme] ?? "扩展发音"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
