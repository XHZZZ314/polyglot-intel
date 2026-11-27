import { AlertTriangle, Volume2 } from "lucide-react";
import type { TriLingualRelayAttach } from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";

export type FuriganaDisplayMode = "auto" | "show" | "hide";

export interface TriLingualRelayPanelProps {
  articleId: string;
  relay: TriLingualRelayAttach;
  furiganaMode?: FuriganaDisplayMode;
}

export function TriLingualRelayPanel({
  articleId,
  relay,
  furiganaMode = "auto",
}: TriLingualRelayPanelProps) {
  const unlockedKana = useAppStore((s) => s.unlockedKana);
  const unlockedPhonemes = useAppStore((s) => s.unlockedPhonemes);
  const toggleKana = useAppStore((s) => s.toggleKana);
  const togglePhoneme = useAppStore((s) => s.togglePhoneme);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);

  if (!relay.jaAtomic && !relay.deAtomic) {
    return null;
  }

  return (
    <section
      className="space-y-3 pt-2"
      data-testid="trilingual-relay-panel"
      aria-label="三语同源接力原子解剖"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-mono uppercase tracking-wider text-sky-400">
          三语同源接力 · 原子解剖
        </h3>
        <span className="text-[11px] text-slate-400">
          点击音素/假名即刻点亮矩阵
        </span>
      </div>

      {relay.jaAtomic && (
        <div
          className="rounded-xl border border-slate-700/80 bg-slate-900/75 p-3.5 space-y-3"
          data-testid="ja-atomic-card"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
              JA · 日语原子快讯
            </span>
            <button
              type="button"
              onClick={() =>
                void playArticleParagraph(
                  articleId,
                  "p_ja_atomic",
                  relay.jaAtomic?.audioStartSec ?? 0
                )
              }
              className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 transition-colors"
            >
              <Volume2 className="w-3.5 h-3.5" />
              听日语原声
            </button>
          </div>

          <p className="text-sm font-medium text-slate-100 leading-relaxed">
            {relay.jaAtomic.headline}
          </p>

          {/* Bunsetsu tokens */}
          {relay.jaAtomic.bunsetsuTokens.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-mono text-slate-400">
                文节切分 (Bunsetsu)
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
                      <span className="px-2 py-1 rounded-md bg-slate-800/90 border border-slate-700/80 text-slate-100 inline-flex flex-col items-center">
                        {showReading ? (
                          <ruby>
                            {tok.surface}
                            <rt className="text-[10px] text-sky-300">
                              {tok.reading}
                            </rt>
                          </ruby>
                        ) : (
                          <span>{tok.surface}</span>
                        )}
                        {tok.gloss && (
                          <span className="text-[10px] text-slate-400">
                            {tok.gloss}
                          </span>
                        )}
                      </span>
                      {idx < (relay.jaAtomic?.bunsetsuTokens.length ?? 0) - 1 && (
                        <span className="text-slate-600 font-mono text-xs">|</span>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Verb Lego */}
          {relay.jaAtomic.verbLego.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-mono text-slate-400">
                动词活用乐高 (Verb Lego)
              </div>
              <div className="space-y-1.5">
                {relay.jaAtomic.verbLego.map((vl, idx) => (
                  <div
                    key={`${vl.surface}-${idx}`}
                    className="rounded-lg bg-slate-950/80 border border-slate-800 px-2.5 py-2 flex flex-wrap items-center gap-1.5 text-xs"
                  >
                    <span className="font-semibold text-amber-300">
                      {vl.surface}
                    </span>
                    <span className="text-slate-500">=</span>
                    {vl.bricks.map((b, bi) => (
                      <span
                        key={`${b}-${bi}`}
                        className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-500/30"
                      >
                        {b}
                      </span>
                    ))}
                    <span className="text-slate-300 ml-auto">→ {vl.meaningZh}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* False Friends */}
          {relay.jaAtomic.falseFriends.length > 0 && (
            <div className="space-y-1.5">
              {relay.jaAtomic.falseFriends.map((ff, idx) => (
                <div
                  key={`${ff.term}-${idx}`}
                  className="rounded-lg bg-rose-950/40 border border-rose-500/40 px-2.5 py-2 flex items-start gap-2 text-xs text-rose-200"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">{ff.term}</span> · 假朋友警示：
                    勿误读为「{ff.misleadingZh}」→ 实义「{ff.actualMeaning}」
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Activated Kana */}
          {relay.jaAtomic.activatedKana.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-slate-400 mr-1">假名激活:</span>
              {relay.jaAtomic.activatedKana.map((kana) => {
                const isUnlocked = unlockedKana.includes(kana);
                return (
                  <button
                    key={kana}
                    type="button"
                    onClick={() => toggleKana(kana)}
                    aria-pressed={isUnlocked}
                    className={`px-2 py-0.5 rounded-md text-xs font-medium border transition-colors ${
                      isUnlocked
                        ? "bg-emerald-500/20 border-emerald-400/60 text-emerald-200"
                        : "bg-slate-800 border-slate-700 text-slate-300 hover:border-sky-400/60"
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
          className="rounded-xl border border-slate-700/80 bg-slate-900/75 p-3.5 space-y-3"
          data-testid="de-atomic-card"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
              DE · 德语原子快讯
            </span>
            <button
              type="button"
              onClick={() =>
                void playArticleParagraph(
                  articleId,
                  "p_de_atomic",
                  relay.deAtomic?.audioStartSec ?? 0
                )
              }
              className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 transition-colors"
            >
              <Volume2 className="w-3.5 h-3.5" />
              听德语原声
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
                  stroke="#fbbf24"
                  strokeWidth="1.75"
                  strokeDasharray="4 2"
                />
                <circle cx="70" cy="24" r="3" fill="#fbbf24" />
                <circle cx="290" cy="24" r="3" fill="#fbbf24" />
                <text
                  x="180"
                  y="11"
                  textAnchor="middle"
                  fill="#fde68a"
                  fontSize="10"
                >
                  {relay.deAtomic.satzklammerArc.label}
                </text>
              </svg>
            </div>
          )}

          <p className="text-sm font-medium text-slate-100 leading-relaxed">
            {relay.deAtomic.headline}
          </p>

          {/* Compound Splits */}
          {relay.deAtomic.compoundSplits.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-mono text-slate-400">
                复合词激光切分 (Komposita)
              </div>
              {relay.deAtomic.compoundSplits.map((cs, idx) => (
                <div
                  key={`${cs.word}-${idx}`}
                  className="rounded-lg bg-slate-950/80 border border-slate-800 px-2.5 py-2 flex flex-wrap items-center gap-1.5 text-xs"
                >
                  <span className="font-semibold text-sky-300">{cs.word}</span>
                  <span className="text-slate-500">=</span>
                  <span className="text-slate-200 font-mono">
                    {cs.parts.join(" | ")}
                  </span>
                  <span className="text-slate-400 ml-auto">→ {cs.meaningZh}</span>
                </div>
              ))}
            </div>
          )}

          {/* Activated Phonemes */}
          {relay.deAtomic.activatedPhonemes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-slate-400 mr-1">德语拼读激活:</span>
              {relay.deAtomic.activatedPhonemes.map((ph) => {
                const isUnlocked = unlockedPhonemes.includes(ph);
                return (
                  <button
                    key={ph}
                    type="button"
                    onClick={() => togglePhoneme(ph)}
                    aria-pressed={isUnlocked}
                    className={`px-2 py-0.5 rounded-md text-xs font-mono border transition-colors ${
                      isUnlocked
                        ? "bg-emerald-500/20 border-emerald-400/60 text-emerald-200"
                        : "bg-slate-800 border-slate-700 text-slate-300 hover:border-amber-400/60"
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
    </section>
  );
}
