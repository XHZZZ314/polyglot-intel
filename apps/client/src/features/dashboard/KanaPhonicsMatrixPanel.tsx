import { useMemo, useState } from "react";
import {
  DE_PHONEMES_24_CATALOG,
  KANA_92_CATALOG,
  KANA_92_METADATA,
} from "@/lib/seedData";

export interface KanaPhonicsMatrixPanelProps {
  unlockedKana: string[];
  unlockedPhonemes: string[];
  onToggleKana: (kana: string) => void;
  onTogglePhoneme: (phoneme: string) => void;
}

type KanaScriptFilter = "all" | "hiragana" | "katakana";

const DE_PHONEME_HINTS: Record<string, string> = {
  ie: "[iː] 长音 i",
  ei: "[aɪ] 双元音 ai",
  eu: "[ɔʏ] 双元音 oi",
  äu: "[ɔʏ] 变音 oi",
  ch: "[ç/x] 软/硬摩擦音",
  sch: "[ʃ] 清龈腭擦音",
  sp: "[ʃp] 词首 shp",
  st: "[ʃt] 词首 sht",
  ä: "[ɛː] 变音 ä",
  ö: "[øː] 圆唇 ö",
  ü: "[yː] 圆唇 ü",
  ß: "[s] 清 s (ss)",
  z: "[ts] 破擦音 ts",
  v: "[f] 清唇齿音 f",
  w: "[v] 浊唇齿音 v",
  qu: "[kv] 复合音 kv",
  pf: "[pf] 唇齿破擦",
  tz: "[ts] 短音后 ts",
  ck: "[k] 短音后 k",
  ng: "[ŋ] 鼻音 ng",
  ig: "[ɪç] 词尾 ich",
  tion: "[tsi̯oːn] 词尾 tsion",
  ung: "[ʊŋ] 名词后缀",
  heit: "[haɪt] 名词后缀",
  au: "[aʊ] 双元音 au",
  nk: "[ŋk] 鼻音+k",
  j: "[j] 半元音 y",
};

export function KanaPhonicsMatrixPanel({
  unlockedKana,
  unlockedPhonemes,
  onToggleKana,
  onTogglePhoneme,
}: KanaPhonicsMatrixPanelProps) {
  const [scriptFilter, setScriptFilter] = useState<KanaScriptFilter>("all");

  const unlockedKanaSet = useMemo(
    () => new Set<string>(unlockedKana),
    [unlockedKana]
  );
  const unlockedPhonemeSet = useMemo(
    () => new Set<string>(unlockedPhonemes),
    [unlockedPhonemes]
  );

  const kanaKnownSet = useMemo(
    () => new Set<string>(KANA_92_CATALOG),
    []
  );
  const unlockedKanaCount = useMemo(() => {
    let count = 0;
    for (const ch of unlockedKanaSet) {
      if (kanaKnownSet.has(ch)) count += 1;
    }
    return count;
  }, [unlockedKanaSet, kanaKnownSet]);

  const deKnownSet = useMemo(
    () => new Set<string>(DE_PHONEMES_24_CATALOG),
    []
  );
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
        row: entry.row,
        script: "hiragana" as const,
      })),
    []
  );

  const katakanaEntries = useMemo(
    () =>
      KANA_92_METADATA.map((entry) => ({
        char: entry.katakana,
        romaji: entry.romaji,
        row: entry.row,
        script: "katakana" as const,
      })),
    []
  );

  const showHiragana = scriptFilter === "all" || scriptFilter === "hiragana";
  const showKatakana = scriptFilter === "all" || scriptFilter === "katakana";

  return (
    <section
      data-testid="kana-phonics-matrix"
      className="terminal-panel rounded-xl p-4 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-wider text-sky-400">
            ON-DEMAND PHONICS MATRIX · 语境按需点亮矩阵
          </p>
          <h3 className="text-sm font-semibold text-slate-100">
            日语 92 假名（46 平假名 + 46 片假名）与德语 24 拼读组合交互点亮面板
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <span
            data-testid="kana-progress-badge"
            className="px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-300 border border-sky-500/30"
          >
            日语假名 {unlockedKanaCount} / 92
          </span>
          <span
            data-testid="phoneme-progress-badge"
            className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
          >
            德语拼读 {unlockedBasePhonemeCount} / 24
            {extraPhonemes.length > 0 ? ` (+${extraPhonemes.length})` : ""}
          </span>
        </div>
      </div>

      {/* 92 Kana Grid */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-300">
            五十音图全集（点击任意假名可手动点亮/熄灭，与阅读器内嵌芯片双向同步）
          </span>
          <div className="flex items-center gap-1 text-xs">
            {(
              [
                { id: "all", label: "全部 92" },
                { id: "hiragana", label: "平假名 46" },
                { id: "katakana", label: "片假名 46" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`kana-filter-${tab.id}`}
                onClick={() => setScriptFilter(tab.id)}
                className={`px-2 py-1 rounded-md border font-mono text-[11px] transition-colors ${
                  scriptFilter === tab.id
                    ? "bg-sky-500/20 border-sky-400/60 text-sky-200"
                    : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {showHiragana && (
          <div className="space-y-1.5">
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              平假名 · Hiragana (46)
            </p>
            <div className="grid grid-cols-5 sm:grid-cols-10 lg:grid-cols-12 gap-1.5">
              {hiraganaEntries.map((item) => {
                const isUnlocked = unlockedKanaSet.has(item.char);
                return (
                  <button
                    key={item.char}
                    type="button"
                    data-testid={`kana-cell-${item.char}`}
                    aria-pressed={isUnlocked}
                    onClick={() => onToggleKana(item.char)}
                    className={`rounded-lg border px-1.5 py-1.5 flex flex-col items-center justify-center transition-colors ${
                      isUnlocked
                        ? "bg-sky-500/25 border-sky-400/70 text-sky-100 shadow-sm shadow-sky-500/20"
                        : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    <span className="text-base font-medium leading-none">
                      {item.char}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 mt-1">
                      {item.romaji}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {showKatakana && (
          <div className="space-y-1.5">
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              片假名 · Katakana (46)
            </p>
            <div className="grid grid-cols-5 sm:grid-cols-10 lg:grid-cols-12 gap-1.5">
              {katakanaEntries.map((item) => {
                const isUnlocked = unlockedKanaSet.has(item.char);
                return (
                  <button
                    key={item.char}
                    type="button"
                    data-testid={`kana-cell-${item.char}`}
                    aria-pressed={isUnlocked}
                    onClick={() => onToggleKana(item.char)}
                    className={`rounded-lg border px-1.5 py-1.5 flex flex-col items-center justify-center transition-colors ${
                      isUnlocked
                        ? "bg-amber-500/25 border-amber-400/70 text-amber-100 shadow-sm shadow-amber-500/20"
                        : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    <span className="text-base font-medium leading-none">
                      {item.char}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 mt-1">
                      {item.romaji}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 24 German Phonemes Grid */}
      <div className="space-y-2 border-t border-slate-800 pt-3">
        <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
          德语拼读组合 · German Phonics Matrix (24)
        </p>
        <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-8 gap-1.5">
          {DE_PHONEMES_24_CATALOG.map((phoneme) => {
            const isUnlocked = unlockedPhonemeSet.has(phoneme);
            return (
              <button
                key={phoneme}
                type="button"
                data-testid={`phoneme-cell-${phoneme}`}
                aria-pressed={isUnlocked}
                onClick={() => onTogglePhoneme(phoneme)}
                className={`rounded-lg border px-2 py-2 flex flex-col items-start justify-between text-left transition-colors ${
                  isUnlocked
                    ? "bg-emerald-500/25 border-emerald-400/70 text-emerald-100"
                    : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                }`}
              >
                <span className="text-sm font-mono font-semibold">
                  {phoneme}
                </span>
                <span className="text-[10px] text-slate-400 truncate max-w-full mt-0.5">
                  {DE_PHONEME_HINTS[phoneme] ?? "DE 拼读"}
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
              onClick={() => onTogglePhoneme(phoneme)}
              className="rounded-lg border px-2 py-2 flex flex-col items-start justify-between text-left bg-emerald-500/20 border-emerald-400/60 text-emerald-100"
            >
              <span className="text-sm font-mono font-semibold">
                {phoneme}
              </span>
              <span className="text-[10px] text-emerald-300/80 truncate max-w-full mt-0.5">
                {DE_PHONEME_HINTS[phoneme] ?? "扩展拼读"}
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
