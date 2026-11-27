import { useState } from "react";
import { AlertTriangle, BookOpen, CheckCircle2, Eye, GitBranch, Zap } from "lucide-react";
import type { FsrsRating } from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";

type DeckTab = "lexical" | "thesis";

const RATING_BUTTONS: Array<{
  rating: FsrsRating;
  label: string;
  sub: string;
  cls: string;
}> = [
  {
    rating: 1,
    label: "Again",
    sub: "重来",
    cls: "bg-rose-500/20 border-rose-500/40 text-rose-200 hover:bg-rose-500/30",
  },
  {
    rating: 2,
    label: "Hard",
    sub: "模糊",
    cls: "bg-amber-500/20 border-amber-500/40 text-amber-200 hover:bg-amber-500/30",
  },
  {
    rating: 3,
    label: "Good",
    sub: "记住",
    cls: "bg-sky-500/20 border-sky-500/40 text-sky-200 hover:bg-sky-500/30",
  },
  {
    rating: 4,
    label: "Easy",
    sub: "秒答",
    cls: "bg-emerald-500/20 border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/30",
  },
];

export function FsrsFastDeck() {
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const thesisCards = useAppStore((s) => s.thesisCards);
  const reviewLexicalCard = useAppStore((s) => s.reviewLexicalCard);
  const slashMastered = useAppStore((s) => s.slashMastered);
  const reviewThesisCard = useAppStore((s) => s.reviewThesisCard);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

  const [tab, setTab] = useState<DeckTab>("lexical");
  const [showAllLexical, setShowAllLexical] = useState(false);
  const [lexIndex, setLexIndex] = useState(0);
  const [lexRevealed, setLexRevealed] = useState(false);

  const [thesisIndex, setThesisIndex] = useState(0);
  const [thesisRevealed, setThesisRevealed] = useState(false);

  const dueLexicalCards = lexicalLedger.filter((row) => row.scaffold_tier < 3);
  const visibleLexicalCards = showAllLexical ? lexicalLedger : dueLexicalCards;
  const currentLexCard =
    visibleLexicalCards.length > 0
      ? visibleLexicalCards[lexIndex % visibleLexicalCards.length]
      : null;

  const currentThesisCard =
    thesisCards.length > 0
      ? thesisCards[thesisIndex % thesisCards.length]
      : null;

  const handleLexReview = async (rating: FsrsRating) => {
    if (!currentLexCard) return;
    const prevLen = visibleLexicalCards.length;
    const currentPos = prevLen > 0 ? lexIndex % prevLen : 0;
    const reviewedLang = currentLexCard.lang;
    const reviewedLemma = currentLexCard.lemma;

    await reviewLexicalCard(reviewedLang, reviewedLemma, rating);
    setLexRevealed(false);

    const updatedLedger = useAppStore.getState().lexicalLedger;
    const nextVisible = showAllLexical
      ? updatedLedger
      : updatedLedger.filter((row) => row.scaffold_tier < 3);

    if (nextVisible.length === 0) {
      setLexIndex(0);
      return;
    }

    const stillInList = nextVisible.some(
      (row) => row.lang === reviewedLang && row.lemma === reviewedLemma
    );
    setLexIndex(
      stillInList
        ? (currentPos + 1) % nextVisible.length
        : currentPos % nextVisible.length
    );
  };

  const handleLexSlash = async () => {
    if (!currentLexCard) return;
    const prevLen = visibleLexicalCards.length;
    const currentPos = prevLen > 0 ? lexIndex % prevLen : 0;
    const reviewedLang = currentLexCard.lang;
    const reviewedLemma = currentLexCard.lemma;

    await slashMastered(reviewedLang, reviewedLemma);
    setLexRevealed(false);

    const updatedLedger = useAppStore.getState().lexicalLedger;
    const nextVisible = showAllLexical
      ? updatedLedger
      : updatedLedger.filter((row) => row.scaffold_tier < 3);

    if (nextVisible.length === 0) {
      setLexIndex(0);
      return;
    }

    const stillInList = nextVisible.some(
      (row) => row.lang === reviewedLang && row.lemma === reviewedLemma
    );
    setLexIndex(
      stillInList
        ? (currentPos + 1) % nextVisible.length
        : currentPos % nextVisible.length
    );
  };

  const handleThesisReview = async (rating: FsrsRating) => {
    if (!currentThesisCard) return;
    await reviewThesisCard(currentThesisCard.id, rating);
    setThesisRevealed(false);
    setThesisIndex((i) => i + 1);
  };

  const handleJumpToSource = async (articleId: string) => {
    await selectArticle(articleId);
    setCommuteSubView("reader");
  };

  const clozeIdx = currentThesisCard
    ? currentThesisCard.causal_dominoes.length >= 3
      ? 1
      : Math.max(0, currentThesisCard.causal_dominoes.length - 1)
    : 0;

  return (
    <div className="space-y-4 pb-28" data-testid="fsrs-fast-deck">
      {/* Mode Switcher */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setTab("lexical")}
          data-testid="fast-deck-tab-lexical"
          className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold border transition-colors ${
            tab === "lexical"
              ? "bg-sky-500/20 border-sky-400/60 text-sky-200"
              : "bg-slate-900 border-slate-800 text-slate-400"
          }`}
        >
          语料快刷 ({dueLexicalCards.length}/{lexicalLedger.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("thesis")}
          data-testid="fast-deck-tab-thesis"
          className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold border transition-colors ${
            tab === "thesis"
              ? "bg-amber-500/20 border-amber-400/60 text-amber-200"
              : "bg-slate-900 border-slate-800 text-slate-400"
          }`}
        >
          因果骨牌论点卡 ({thesisCards.length})
        </button>
      </div>

      {tab === "lexical" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-mono text-slate-400">
              {showAllLexical
                ? `全部语料 (${lexicalLedger.length})`
                : `待巩固 Tier 0–2 (${dueLexicalCards.length})`}
            </span>
            <button
              type="button"
              onClick={() => {
                setShowAllLexical((v) => !v);
                setLexIndex(0);
              }}
              data-testid="toggle-show-all-lexical"
              className="text-[11px] text-sky-300 hover:underline"
            >
              {showAllLexical ? "仅看未毕业 (< Tier 3)" : "查看全部 (含 Tier 3)"}
            </button>
          </div>

          {!currentLexCard ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
              <p className="text-sm font-medium text-slate-200">
                当前所有待复习语料已清零
              </p>
              <p className="text-xs text-slate-400">
                可点击右上角查看全部已达到 Tier 3 的记忆资产。
              </p>
            </div>
          ) : (
            <div
              className="rounded-2xl border border-slate-700/80 bg-slate-900/80 p-4 space-y-4"
              data-testid={`lexical-card-${currentLexCard.lemma}`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                <div className="flex items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                    {currentLexCard.lang.toUpperCase()}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    Tier {currentLexCard.scaffold_tier}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                    S={currentLexCard.fsrs_stability.toFixed(1)}d
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleLexSlash()}
                  data-testid="fast-deck-slash-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-semibold"
                >
                  <Zap className="w-3.5 h-3.5" />
                  ⚡ 已熟斩掉
                </button>
              </div>

              <div className="py-4 text-center space-y-2">
                <div className="text-2xl font-bold tracking-tight text-slate-100">
                  {currentLexCard.lemma}
                </div>
                {currentLexCard.surface_forms.length > 0 && (
                  <div className="text-xs text-slate-400 font-mono">
                    {currentLexCard.surface_forms.join(" · ")}
                  </div>
                )}
              </div>

              {!lexRevealed ? (
                <button
                  type="button"
                  onClick={() => setLexRevealed(true)}
                  data-testid="reveal-lexical-answer"
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-sky-300 inline-flex items-center justify-center gap-1.5"
                >
                  <Eye className="w-4 h-4" />
                  点击揭示核心释义与口语对照
                </button>
              ) : (
                <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3 space-y-2 text-xs">
                  <div className="text-sm font-semibold text-emerald-300">
                    {currentLexCard.zh_core_gloss}
                  </div>
                  {currentLexCard.spoken_counterpart && (
                    <div className="text-slate-300">
                      🗣️ 口语地道说法：
                      <span className="text-sky-300 font-medium">
                        {currentLexCard.spoken_counterpart}
                      </span>
                    </div>
                  )}
                  {currentLexCard.false_friend_note && (
                    <div className="flex items-start gap-1.5 text-rose-200 bg-rose-950/40 border border-rose-500/35 rounded-lg p-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                      <span>{currentLexCard.false_friend_note}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-4 gap-2">
                {RATING_BUTTONS.map((btn) => (
                  <button
                    key={btn.rating}
                    type="button"
                    onClick={() => void handleLexReview(btn.rating)}
                    data-testid={`lex-rate-${btn.rating}`}
                    className={`py-2 px-1 rounded-xl border text-center transition-colors ${btn.cls}`}
                  >
                    <div className="text-xs font-semibold">{btn.label}</div>
                    <div className="text-[10px] opacity-80">{btn.sub}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "thesis" && (
        <div className="space-y-3">
          {!currentThesisCard ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center text-xs text-slate-400">
              暂无因果骨牌论点卡，请在桌面研学台提纯入库。
            </div>
          ) : (
            <div
              className="rounded-2xl border border-slate-700/80 bg-slate-900/80 p-4 space-y-4"
              data-testid={`thesis-card-${currentThesisCard.id}`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  <GitBranch className="w-3 h-3" />
                  因果骨牌完形回想 · S={currentThesisCard.fsrs_stability.toFixed(1)}d
                </span>

                {currentThesisCard.source_article_id && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleJumpToSource(
                        currentThesisCard.source_article_id!
                      )
                    }
                    className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    回看原段
                  </button>
                )}
              </div>

              <h3 className="text-sm font-semibold text-slate-100 leading-relaxed">
                {currentThesisCard.core_claim}
              </h3>

              {/* Causal Dominoes with Cloze Mask */}
              <div className="space-y-2">
                <div className="text-[11px] font-mono text-slate-400">
                  因果传导骨牌链
                </div>
                <ol className="space-y-1.5">
                  {currentThesisCard.causal_dominoes.map((step, idx) => {
                    const isCloze = idx === clozeIdx && !thesisRevealed;
                    return (
                      <li
                        key={`${idx}-${step}`}
                        className={`rounded-lg border px-3 py-2 text-xs ${
                          isCloze
                            ? "border-amber-400/60 bg-amber-500/10 text-amber-200 font-mono"
                            : "border-slate-800 bg-slate-950/75 text-slate-200"
                        }`}
                      >
                        <span className="text-slate-500 mr-2">#{idx + 1}</span>
                        {isCloze
                          ? "[______ 请回想此关键因果传导环 ______]"
                          : step}
                      </li>
                    );
                  })}
                </ol>
              </div>

              {!thesisRevealed ? (
                <button
                  type="button"
                  onClick={() => setThesisRevealed(true)}
                  data-testid="reveal-thesis-answer"
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-amber-200 inline-flex items-center justify-center gap-1.5"
                >
                  <Eye className="w-4 h-4" />
                  揭示隐藏骨牌环 & 最强反方 (Steelman)
                </button>
              ) : (
                <div className="space-y-2 text-xs">
                  {currentThesisCard.counter_steelman && (
                    <div className="rounded-xl bg-rose-950/30 border border-rose-500/35 p-3 space-y-1">
                      <div className="font-mono text-[11px] text-rose-300">
                        最强反方钢人论证 (Counter-Steelman)
                      </div>
                      <p className="text-slate-200 leading-relaxed">
                        {currentThesisCard.counter_steelman}
                      </p>
                    </div>
                  )}

                  {currentThesisCard.key_foreign_expressions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {currentThesisCard.key_foreign_expressions.map((expr) => (
                        <span
                          key={expr}
                          className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-sky-300 font-mono text-[11px]"
                        >
                          {expr}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-4 gap-2">
                {RATING_BUTTONS.map((btn) => (
                  <button
                    key={btn.rating}
                    type="button"
                    onClick={() => void handleThesisReview(btn.rating)}
                    data-testid={`thesis-rate-${btn.rating}`}
                    className={`py-2 px-1 rounded-xl border text-center transition-colors ${btn.cls}`}
                  >
                    <div className="text-xs font-semibold">{btn.label}</div>
                    <div className="text-[10px] opacity-80">{btn.sub}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
