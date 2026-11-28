import { useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Eye,
  RotateCcw,
  Volume2,
} from "lucide-react";
import type {
  CoreLang,
  ErrorCategoryTag,
  FsrsRating,
} from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";
import { formatLangZh } from "./commuteLabels";

type DeckTab = "lexical" | "thesis";

export interface FsrsFastDeckProps {
  controlledTab?: DeckTab;
  onOpenArticle?: (articleId: string) => void;
}

const RATING_BUTTONS: Array<{
  rating: FsrsRating;
  label: string;
  cls: string;
}> = [
  {
    rating: 1,
    label: "忘记",
    cls: "bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)] hover:opacity-90",
  },
  {
    rating: 2,
    label: "模糊",
    cls: "bg-[var(--highlight-bg)] border-[var(--highlight-border)] text-[var(--highlight-ink)] hover:opacity-90",
  },
  {
    rating: 3,
    label: "记得",
    cls: "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] hover:opacity-90",
  },
  {
    rating: 4,
    label: "很熟",
    cls: "bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)] hover:opacity-90",
  },
];

const LAPSE_DIAG_CHIPS: Array<{
  tag: ErrorCategoryTag;
  label: string;
}> = [
  { tag: "morphology", label: "词形/变位？" },
  { tag: "synonym_nuance", label: "近义微差？" },
  { tag: "syntax_structure", label: "句法结构？" },
];

export function FsrsFastDeck({
  controlledTab,
  onOpenArticle,
}: FsrsFastDeckProps = {}) {
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const thesisCards = useAppStore((s) => s.thesisCards);
  const reviewLexicalCard = useAppStore((s) => s.reviewLexicalCard);
  const slashMastered = useAppStore((s) => s.slashMastered);
  const reviewThesisCard = useAppStore((s) => s.reviewThesisCard);
  const speakText = useAppStore((s) => s.speakText);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

  const [internalTab, setInternalTab] = useState<DeckTab>("lexical");
  const tab = controlledTab ?? internalTab;

  const [showAllLexical, setShowAllLexical] = useState(false);
  const [lexIndex, setLexIndex] = useState(0);
  const [lexRevealed, setLexRevealed] = useState(false);
  const [reviewedLexKeys, setReviewedLexKeys] = useState<string[]>([]);
  const [pendingLapseDiag, setPendingLapseDiag] = useState<{
    lang: CoreLang;
    lemma: string;
    tagged?: ErrorCategoryTag;
  } | null>(null);

  const [thesisIndex, setThesisIndex] = useState(0);
  const [thesisRevealed, setThesisRevealed] = useState(false);
  const [reviewedThesisIds, setReviewedThesisIds] = useState<string[]>([]);

  const dueLexicalCards = useMemo(
    () => lexicalLedger.filter((row) => row.scaffold_tier < 3),
    [lexicalLedger]
  );

  const reviewedLexSet = useMemo(
    () => new Set(reviewedLexKeys),
    [reviewedLexKeys]
  );

  const visibleLexicalCards = useMemo(() => {
    const base = showAllLexical ? lexicalLedger : dueLexicalCards;
    return base.filter((row) => !reviewedLexSet.has(`${row.lang}:${row.lemma}`));
  }, [showAllLexical, lexicalLedger, dueLexicalCards, reviewedLexSet]);

  const lexSessionTotal = useMemo(() => {
    const baseCount = showAllLexical
      ? lexicalLedger.length
      : dueLexicalCards.length;
    return Math.max(baseCount, reviewedLexKeys.length + visibleLexicalCards.length);
  }, [
    showAllLexical,
    lexicalLedger.length,
    dueLexicalCards.length,
    reviewedLexKeys.length,
    visibleLexicalCards.length,
  ]);

  const currentLexCard =
    visibleLexicalCards.length > 0
      ? visibleLexicalCards[lexIndex % visibleLexicalCards.length]
      : null;

  const reviewedThesisSet = useMemo(
    () => new Set(reviewedThesisIds),
    [reviewedThesisIds]
  );
  const visibleThesisCards = useMemo(
    () => thesisCards.filter((card) => !reviewedThesisSet.has(card.id)),
    [thesisCards, reviewedThesisSet]
  );
  const currentThesisCard =
    visibleThesisCards.length > 0
      ? visibleThesisCards[thesisIndex % visibleThesisCards.length]
      : null;

  const handleLexReview = async (rating: FsrsRating) => {
    if (!currentLexCard) return;
    const reviewedLang = currentLexCard.lang;
    const reviewedLemma = currentLexCard.lemma;
    const cardKey = `${reviewedLang}:${reviewedLemma}`;

    await reviewLexicalCard(reviewedLang, reviewedLemma, rating);
    if (rating === 1) {
      setPendingLapseDiag({ lang: reviewedLang, lemma: reviewedLemma });
    } else {
      setPendingLapseDiag(null);
    }
    setLexRevealed(false);
    setReviewedLexKeys((prev) =>
      prev.includes(cardKey) ? prev : [...prev, cardKey]
    );
    setLexIndex(0);
  };

  const handleTagLapseDiagnosis = async (tag: ErrorCategoryTag) => {
    if (!pendingLapseDiag) return;
    const { lang, lemma } = pendingLapseDiag;
    setPendingLapseDiag({ lang, lemma, tagged: tag });
    await reviewLexicalCard(lang, lemma, 1, { errorCategoryTag: tag });
  };

  const handleLexSlash = async () => {
    if (!currentLexCard) return;
    const reviewedLang = currentLexCard.lang;
    const reviewedLemma = currentLexCard.lemma;
    const cardKey = `${reviewedLang}:${reviewedLemma}`;

    await slashMastered(reviewedLang, reviewedLemma);
    setLexRevealed(false);
    setReviewedLexKeys((prev) =>
      prev.includes(cardKey) ? prev : [...prev, cardKey]
    );
    setLexIndex(0);
  };

  const handleRestartLexSession = () => {
    setReviewedLexKeys([]);
    setLexIndex(0);
    setLexRevealed(false);
  };

  const handleThesisReview = async (rating: FsrsRating) => {
    if (!currentThesisCard) return;
    const cardId = currentThesisCard.id;
    await reviewThesisCard(cardId, rating);
    setThesisRevealed(false);
    setReviewedThesisIds((prev) =>
      prev.includes(cardId) ? prev : [...prev, cardId]
    );
    setThesisIndex(0);
  };

  const handleRestartThesisSession = () => {
    setReviewedThesisIds([]);
    setThesisIndex(0);
    setThesisRevealed(false);
  };

  const handleJumpToSource = async (articleId: string) => {
    await selectArticle(articleId);
    if (onOpenArticle) {
      onOpenArticle(articleId);
    } else {
      setCommuteSubView("reader");
    }
  };

  const clozeIdx = currentThesisCard
    ? currentThesisCard.causal_dominoes.length >= 3
      ? 1
      : Math.max(0, currentThesisCard.causal_dominoes.length - 1)
    : 0;

  const lexProgressPct =
    lexSessionTotal > 0
      ? Math.min(100, Math.round((reviewedLexKeys.length / lexSessionTotal) * 100))
      : 0;

  const thesisProgressPct =
    thesisCards.length > 0
      ? Math.min(
          100,
          Math.round((reviewedThesisIds.length / thesisCards.length) * 100)
        )
      : 0;

  return (
    <div className="space-y-5 pb-12" data-testid="fsrs-fast-deck">
      {/* Standalone 2-segment switcher (hidden when hosted inside ReviewHub) */}
      {!controlledTab && (
        <div className="grid grid-cols-2 gap-1 p-1 rounded-full bg-[var(--bg-subtle)]">
          <button
            type="button"
            onClick={() => setInternalTab("lexical")}
            data-testid="fast-deck-tab-lexical"
            className={`py-2 px-3 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
              tab === "lexical"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            单词复习 ({dueLexicalCards.length})
          </button>
          <button
            type="button"
            onClick={() => setInternalTab("thesis")}
            data-testid="fast-deck-tab-thesis"
            className={`py-2 px-3 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
              tab === "thesis"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            笔记卡片 ({thesisCards.length})
          </button>
        </div>
      )}

      {tab === "lexical" && (
        <div className="space-y-4">
          <div className="space-y-2 px-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-[var(--text-tertiary)] tabular-nums">
                <span>
                  {showAllLexical
                    ? `全部生词 (${lexicalLedger.length})`
                    : `待复习 (${dueLexicalCards.length})`}
                </span>
                {lexSessionTotal > 0 && (
                  <>
                    <span>·</span>
                    <span data-testid="fast-deck-session-progress">
                      本轮已复习 {reviewedLexKeys.length} / {lexSessionTotal}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowAllLexical((v) => !v);
                  setReviewedLexKeys([]);
                  setLexIndex(0);
                  setLexRevealed(false);
                }}
                data-testid="toggle-show-all-lexical"
                className="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
              >
                {showAllLexical ? "只看待复习" : "查看全部"}
              </button>
            </div>
            {lexSessionTotal > 0 && (
              <div className="h-[2px] w-full rounded-full bg-[var(--bg-muted)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent)] transition-all duration-200"
                  style={{ width: `${lexProgressPct}%` }}
                />
              </div>
            )}
          </div>

          {/* M5: Optional non-blocking 3-chip lapse diagnosis banner after tapping 忘记 */}
          {pendingLapseDiag && (
            <div
              data-testid="lapse-diag-chips"
              className="rounded-xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)]/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="text-[var(--highlight-ink)] font-medium">
                {pendingLapseDiag.tagged
                  ? `已记录「${pendingLapseDiag.lemma}」的错因标签，后续会针对性强化。`
                  : `刚才忘了「${pendingLapseDiag.lemma}」— 卡在哪一步？（可选）`}
              </span>
              {!pendingLapseDiag.tagged && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {LAPSE_DIAG_CHIPS.map((chip) => (
                    <button
                      key={chip.tag}
                      type="button"
                      data-testid={`lapse-chip-${chip.tag}`}
                      onClick={() => void handleTagLapseDiagnosis(chip.tag)}
                      className="px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--highlight-border)] text-[var(--highlight-ink)] hover:bg-[var(--bg-canvas)] text-[11px] font-medium cursor-pointer"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {!currentLexCard ? (
            <div
              data-testid="fast-deck-session-complete"
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center space-y-3 shadow-[var(--shadow-xs)]"
            >
              <CheckCircle2 className="w-8 h-8 text-[var(--success)] mx-auto" />
              <p className="text-base font-semibold text-[var(--text-primary)]">
                {reviewedLexKeys.length > 0 ? "本轮复习完成！" : "今天复习完了"}
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                {reviewedLexKeys.length > 0
                  ? `本轮已巩固 ${reviewedLexKeys.length} 个单词，记忆曲线已更新。`
                  : "可以切换“查看全部”回顾已掌握单词。"}
              </p>
              {(dueLexicalCards.length > 0 ||
                (showAllLexical && lexicalLedger.length > 0)) && (
                <button
                  type="button"
                  onClick={handleRestartLexSession}
                  data-testid="fast-deck-restart-session"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 text-xs font-medium transition-opacity cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  再练一轮
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 sm:p-8 shadow-[var(--shadow-sm)] space-y-6"
                data-testid={`lexical-card-${currentLexCard.lemma}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-secondary)]">
                    {formatLangZh(currentLexCard.lang)}
                  </span>

                  <button
                    type="button"
                    onClick={() => void handleLexSlash()}
                    data-testid="fast-deck-slash-btn"
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--success-soft)] border border-[var(--success-border)] text-[var(--success)] text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    已掌握
                  </button>
                </div>

                <div className="py-5 text-center space-y-2.5">
                  <div className="inline-flex items-center justify-center gap-2.5">
                    <span className="text-[32px] font-bold tracking-tight text-[var(--text-primary)] leading-tight">
                      {currentLexCard.lemma}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void speakText(currentLexCard.lemma, currentLexCard.lang)
                      }
                      data-testid="fast-deck-speak-lemma"
                      aria-label={`朗读 ${currentLexCard.lemma}`}
                      className="w-9 h-9 rounded-full inline-flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  </div>
                  {currentLexCard.surface_forms.length > 0 && (
                    <div className="text-[13px] text-[var(--text-tertiary)]">
                      {currentLexCard.surface_forms.join(" · ")}
                    </div>
                  )}
                </div>

                {!lexRevealed ? (
                  <button
                    type="button"
                    onClick={() => setLexRevealed(true)}
                    data-testid="reveal-lexical-answer"
                    className="w-full py-3 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[14px] font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Eye className="w-4 h-4 text-[var(--text-secondary)]" />
                    查看释义
                  </button>
                ) : (
                  <div className="border-t border-[var(--border-subtle)] pt-5 space-y-3">
                    <div className="text-[18px] font-medium text-[var(--text-primary)] leading-snug">
                      {currentLexCard.zh_core_gloss}
                    </div>
                    {currentLexCard.spoken_counterpart && (
                      <div className="flex items-start justify-between gap-2 text-sm text-[var(--text-secondary)] leading-relaxed">
                        <div>
                          口语表达：
                          <span className="text-[var(--accent)] font-medium">
                            {currentLexCard.spoken_counterpart}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void speakText(
                              currentLexCard.spoken_counterpart!,
                              currentLexCard.lang
                            )
                          }
                          data-testid="fast-deck-speak-spoken"
                          aria-label="朗读口语表达"
                          className="w-7 h-7 rounded-full inline-flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    {currentLexCard.false_friend_note && (
                      <div className="flex items-start gap-2 text-xs text-[var(--danger)] bg-[var(--danger-soft)] border border-[var(--danger-border)] rounded-xl p-3">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{currentLexCard.false_friend_note}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-4 gap-2">
                {RATING_BUTTONS.map((btn) => (
                  <button
                    key={btn.rating}
                    type="button"
                    onClick={() => void handleLexReview(btn.rating)}
                    data-testid={`lex-rate-${btn.rating}`}
                    className={`min-h-[48px] rounded-xl border text-[14px] font-medium transition-opacity cursor-pointer ${btn.cls}`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "thesis" && (
        <div className="space-y-4">
          {thesisCards.length > 0 && (
            <div className="space-y-2 px-1">
              <div className="flex items-center justify-between text-xs text-[var(--text-tertiary)] tabular-nums">
                <span>
                  本轮已复习 {reviewedThesisIds.length} / {thesisCards.length}
                </span>
              </div>
              <div className="h-[2px] w-full rounded-full bg-[var(--bg-muted)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent)] transition-all duration-200"
                  style={{ width: `${thesisProgressPct}%` }}
                />
              </div>
            </div>
          )}

          {thesisCards.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-sm text-[var(--text-secondary)] shadow-[var(--shadow-xs)]">
              还没有笔记卡片，阅读时可将重点保存为卡片。
            </div>
          ) : !currentThesisCard ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center space-y-3 shadow-[var(--shadow-xs)]">
              <CheckCircle2 className="w-8 h-8 text-[var(--success)] mx-auto" />
              <p className="text-base font-semibold text-[var(--text-primary)]">
                本轮笔记复习完成！
              </p>
              <button
                type="button"
                onClick={handleRestartThesisSession}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 text-xs font-medium transition-opacity cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                再练一轮
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-sm)] space-y-5"
                data-testid={`thesis-card-${currentThesisCard.id}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-[var(--highlight-bg)] text-[var(--highlight-ink)] text-xs font-medium">
                    要点回忆
                  </span>

                  {currentThesisCard.source_article_id && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleJumpToSource(
                          currentThesisCard.source_article_id!
                        )
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      查看原文
                    </button>
                  )}
                </div>

                <h3 className="text-[17px] font-semibold text-[var(--text-primary)] leading-relaxed">
                  {currentThesisCard.core_claim}
                </h3>

                {/* Reasoning steps with cloze recall */}
                <div className="space-y-2">
                  <div className="text-xs text-[var(--text-tertiary)]">
                    推理过程
                  </div>
                  <ol className="space-y-2">
                    {currentThesisCard.causal_dominoes.map((step, idx) => {
                      const isCloze = idx === clozeIdx && !thesisRevealed;
                      return (
                        <li
                          key={`${idx}-${step}`}
                          className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                            isCloze
                              ? "border border-[var(--highlight-border)] bg-[var(--highlight-bg)]/70 text-[var(--highlight-ink)] font-medium"
                              : "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                          }`}
                        >
                          <span className="text-[var(--text-tertiary)] mr-2 tabular-nums">
                            {idx + 1}.
                          </span>
                          {isCloze ? "想一想：这里的关键环节是什么？" : step}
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
                    className="w-full py-3 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[14px] font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Eye className="w-4 h-4 text-[var(--text-secondary)]" />
                    查看答案
                  </button>
                ) : (
                  <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    {currentThesisCard.counter_steelman && (
                      <div className="rounded-xl bg-[var(--bg-subtle)] p-3.5 space-y-1">
                        <div className="text-xs font-medium text-[var(--text-tertiary)]">
                          反方观点
                        </div>
                        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                          {currentThesisCard.counter_steelman}
                        </p>
                      </div>
                    )}

                    {currentThesisCard.key_foreign_expressions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {currentThesisCard.key_foreign_expressions.map(
                          (expr) => (
                            <span
                              key={expr}
                              className="px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-medium"
                            >
                              {expr}
                            </span>
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-4 gap-2">
                {RATING_BUTTONS.map((btn) => (
                  <button
                    key={btn.rating}
                    type="button"
                    onClick={() => void handleThesisReview(btn.rating)}
                    data-testid={`thesis-rate-${btn.rating}`}
                    className={`min-h-[48px] rounded-xl border text-[14px] font-medium transition-opacity cursor-pointer ${btn.cls}`}
                  >
                    {btn.label}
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
