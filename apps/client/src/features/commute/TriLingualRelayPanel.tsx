import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Volume2 } from "lucide-react";
import type { TriLingualRelayAttach } from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";

export type FuriganaDisplayMode = "auto" | "show" | "hide";

export interface TriLingualRelayPanelProps {
  articleId: string;
  relay: TriLingualRelayAttach;
  furiganaMode?: FuriganaDisplayMode;
  defaultExpanded?: boolean;
}

export const DE_PHONEME_SAMPLES: Record<string, string> = {
  ie: "Biene",
  ei: "Zeit",
  eu: "Euro",
  äu: "Häuser",
  ch: "Buch",
  sch: "Schule",
  sp: "Sprache",
  st: "Stadt",
  ä: "März",
  ö: "Öl",
  ü: "über",
  ß: "Straße",
  z: "Zins",
  v: "Vater",
  w: "Welt",
  qu: "Quelle",
  pf: "Pflicht",
  tz: "Satz",
  ck: "Druck",
  ng: "Banken",
  ig: "wichtig",
  tion: "Inflation",
  ung: "Währung",
  heit: "Freiheit",
};

export function TriLingualRelayPanel({
  articleId,
  relay,
  furiganaMode = "auto",
  defaultExpanded = false,
}: TriLingualRelayPanelProps) {
  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const speakText = useAppStore((s) => s.speakText);

  const [expanded, setExpanded] = useState(defaultExpanded);

  if (!relay.jaAtomic && !relay.deAtomic) {
    return null;
  }

  return (
    <section
      className="border-t border-[var(--border-subtle)] pt-5 mt-8"
      data-testid="trilingual-relay-panel"
      aria-label="拓展阅读（日/德语）"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        data-testid="trilingual-relay-toggle"
        className="w-full flex items-center justify-between gap-2 py-2 text-left rounded-xl hover:bg-[var(--bg-subtle)]/60 px-2 -mx-2 transition-colors cursor-pointer"
      >
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            拓展阅读（日/德语）
          </h3>
          <p className="text-xs text-[var(--text-tertiary)]">
            点击可跟读并记录已学发音
          </p>
        </div>
        <span className="inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] shrink-0">
          {expanded ? "收起" : "展开查看"}
          {expanded ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
        </span>
      </button>

      {expanded && (
        <div className="mt-4 space-y-4">
          {relay.jaAtomic && (
            <div
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3.5 shadow-[var(--shadow-xs)]"
              data-testid="ja-atomic-card"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  日语延伸
                </span>
                <button
                  type="button"
                  data-testid="play-ja-atomic-btn"
                  onClick={() =>
                    void playArticleParagraph(
                      articleId,
                      "p_ja_atomic",
                      relay.jaAtomic?.audioStartSec ?? 0
                    )
                  }
                  className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 font-medium transition-opacity cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  朗读
                </button>
              </div>

              <p className="text-[16px] font-medium text-[var(--text-primary)] leading-relaxed">
                {relay.jaAtomic.headline}
              </p>

              {/* Word Splits */}
              {relay.jaAtomic.bunsetsuTokens.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs text-[var(--text-tertiary)]">
                    词语拆分
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-sm">
                    {relay.jaAtomic.bunsetsuTokens.map((tok, idx) => {
                      const showReading =
                        Boolean(tok.reading) &&
                        (furiganaMode === "show" ||
                          (furiganaMode === "auto" && !tok.hideFurigana));
                      return (
                        <span
                          key={`${tok.surface}-${idx}`}
                          className="inline-flex items-center gap-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => void speakText(tok.surface, "ja")}
                            title="点击朗读词语"
                            className="px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] text-[var(--text-primary)] inline-flex flex-col items-center transition-colors cursor-pointer"
                          >
                            {showReading ? (
                              <ruby>
                                {tok.surface}
                                <rt className="text-[10px] text-[var(--accent)]">
                                  {tok.reading}
                                </rt>
                              </ruby>
                            ) : (
                              <span>{tok.surface}</span>
                            )}
                            {tok.gloss && (
                              <span className="text-[11px] text-[var(--text-tertiary)]">
                                {tok.gloss}
                              </span>
                            )}
                          </button>
                          {idx <
                            (relay.jaAtomic?.bunsetsuTokens.length ?? 0) - 1 && (
                            <span className="text-[var(--border-strong)] text-xs">
                              /
                            </span>
                          )}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Verb Conjugation */}
              {relay.jaAtomic.verbLego.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs text-[var(--text-tertiary)]">
                    动词变形
                  </div>
                  <div className="space-y-1.5">
                    {relay.jaAtomic.verbLego.map((vl, idx) => (
                      <div
                        key={`${vl.surface}-${idx}`}
                        className="rounded-lg bg-[var(--bg-subtle)]/75 px-3 py-2 flex flex-wrap items-center gap-1.5 text-xs"
                      >
                        <span className="font-semibold text-[var(--highlight-ink)]">
                          {vl.surface}
                        </span>
                        <span className="text-[var(--text-tertiary)]">=</span>
                        {vl.bricks.map((b, bi) => (
                          <span
                            key={`${b}-${bi}`}
                            className="px-2 py-0.5 rounded bg-[var(--highlight-bg)] text-[var(--highlight-ink)]"
                          >
                            {b}
                          </span>
                        ))}
                        <span className="text-[var(--text-secondary)] ml-auto">
                          → {vl.meaningZh}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Confusable Words */}
              {relay.jaAtomic.falseFriends.length > 0 && (
                <div className="space-y-1.5">
                  {relay.jaAtomic.falseFriends.map((ff, idx) => (
                    <div
                      key={`${ff.term}-${idx}`}
                      className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 flex items-start gap-2 text-xs text-[var(--danger)]"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold">{ff.term}</span>{" "}
                        · 易混词：并非「{ff.misleadingZh}」，实际含义为「
                        {ff.actualMeaning}」
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Kana Chips */}
              {relay.jaAtomic.activatedKana.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-xs text-[var(--text-tertiary)] mr-1">
                    涉及假名：
                  </span>
                  {relay.jaAtomic.activatedKana.map((kana) => {
                    const isUnlocked = unlockedKana.includes(kana);
                    return (
                      <button
                        key={kana}
                        type="button"
                        onClick={() => {
                          toggleKana(kana);
                          void speakText(kana, "ja");
                        }}
                        aria-pressed={isUnlocked}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          isUnlocked
                            ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                            : "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        {kana}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {relay.deAtomic && (
            <div
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3.5 shadow-[var(--shadow-xs)]"
              data-testid="de-atomic-card"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  德语延伸
                </span>
                <button
                  type="button"
                  data-testid="play-de-atomic-btn"
                  onClick={() =>
                    void playArticleParagraph(
                      articleId,
                      "p_de_atomic",
                      relay.deAtomic?.audioStartSec ?? 0
                    )
                  }
                  className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 font-medium transition-opacity cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  朗读
                </button>
              </div>

              {relay.deAtomic.satzklammerArc && (
                <div className="space-y-1">
                  <svg
                    viewBox="0 0 360 28"
                    className="w-full h-6 overflow-visible"
                    data-testid="de-atomic-satzklammer-svg"
                    aria-label={relay.deAtomic.satzklammerArc.label}
                  >
                    <path
                      d="M 70 24 Q 180 2 290 24"
                      fill="none"
                      stroke="var(--highlight-ink)"
                      strokeWidth="1.75"
                      strokeDasharray="4 2"
                    />
                    <circle cx="70" cy="24" r="3" fill="var(--highlight-ink)" />
                    <circle cx="290" cy="24" r="3" fill="var(--highlight-ink)" />
                    <text
                      x="180"
                      y="11"
                      textAnchor="middle"
                      fill="var(--highlight-ink)"
                      fontSize="10"
                    >
                      {relay.deAtomic.satzklammerArc.label}
                    </text>
                  </svg>
                </div>
              )}

              <p className="text-[16px] font-medium text-[var(--text-primary)] leading-relaxed">
                {relay.deAtomic.headline}
              </p>

              {/* Compound Splits */}
              {relay.deAtomic.compoundSplits.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs text-[var(--text-tertiary)]">
                    复合词拆分
                  </div>
                  {relay.deAtomic.compoundSplits.map((cs, idx) => (
                    <div
                      key={`${cs.word}-${idx}`}
                      className="rounded-lg bg-[var(--bg-subtle)]/75 px-3 py-2 flex flex-wrap items-center gap-1.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => void speakText(cs.word, "de")}
                        className="font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        {cs.word}
                      </button>
                      <span className="text-[var(--text-tertiary)]">=</span>
                      <span className="text-[var(--text-primary)]">
                        {cs.parts.join(" · ")}
                      </span>
                      <span className="text-[var(--text-secondary)] ml-auto">
                        → {cs.meaningZh}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Activated Phonemes */}
              {relay.deAtomic.activatedPhonemes.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-xs text-[var(--text-tertiary)] mr-1">
                    涉及发音：
                  </span>
                  {relay.deAtomic.activatedPhonemes.map((ph) => {
                    const isUnlocked = unlockedPhonemes.includes(ph);
                    return (
                      <button
                        key={ph}
                        type="button"
                        onClick={() => {
                          togglePhoneme(ph);
                          void speakText(DE_PHONEME_SAMPLES[ph] ?? ph, "de");
                        }}
                        aria-pressed={isUnlocked}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          isUnlocked
                            ? "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]"
                            : "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        {ph}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
