import { useEffect, useRef, useState, type TouchEvent } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Loader2,
  MapPin,
  Plus,
  Scissors,
  Sparkles,
  Star,
  Volume2,
  X,
} from "lucide-react";
import type { CoreLang } from "@polyglot-intel/contracts";
import {
  registerAndroidBackHandler,
  type WordFamiliarity,
  type WordSheetEntry,
} from "./wordLookupHelper";

export type WordSheetHeight = "peek" | "expanded";

export interface WordContextSheetProps {
  open: boolean;
  entry: WordSheetEntry | null;
  lang: CoreLang;
  familiarity?: WordFamiliarity;
  isInReviewDeck?: boolean;
  isCollocationSaved?: boolean;
  canExpandLeft?: boolean;
  canExpandRight?: boolean;
  isOnline?: boolean;
  onClose: () => void;
  onSpeak?: (text: string, lang: CoreLang) => void;
  onExpandLeft?: () => void;
  onExpandRight?: () => void;
  onFetchOnlineContext?: (entry: WordSheetEntry) => void;
  onAddToReview?: (entry: WordSheetEntry) => void;
  onMarkMastered?: (entry: WordSheetEntry) => void;
  onSaveCollocation?: (entry: WordSheetEntry) => void;
  onDeconstructSentence?: (paragraphId: string, sentenceId: string) => void;
  onJumpToOccurrence?: (paragraphId: string, sentenceId: string) => void;
}

export function WordContextSheet({
  open,
  entry,
  lang,
  familiarity = "neutral",
  isInReviewDeck = false,
  isCollocationSaved = false,
  canExpandLeft = false,
  canExpandRight = false,
  isOnline = false,
  onClose,
  onSpeak,
  onExpandLeft,
  onExpandRight,
  onFetchOnlineContext,
  onAddToReview,
  onMarkMastered,
  onSaveCollocation,
  onDeconstructSentence,
  onJumpToOccurrence,
}: WordContextSheetProps) {
  const [heightMode, setHeightMode] = useState<WordSheetHeight>("peek");
  const touchStartYRef = useRef<number | null>(null);

  // Register with Android hardware/edge-swipe back stack while open
  useEffect(() => {
    if (!open || !entry) return;
    return registerAndroidBackHandler(() => {
      onClose();
      return true;
    });
  }, [open, entry, onClose]);

  useEffect(() => {
    if (!open || !entry) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [open, entry, onClose]);

  if (!open || !entry) {
    return null;
  }

  const isInflected =
    Boolean(entry.lemma) &&
    entry.lemma.trim().toLowerCase() !== entry.surface.trim().toLowerCase();

  const isLearning = isInReviewDeck || familiarity === "learning";
  const isMastered = familiarity === "mastered";

  const otherOccurrences = entry.occurrences.filter(
    (occ) => occ.sid !== entry.sentenceId
  );

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const startY = touchStartYRef.current;
    touchStartYRef.current = null;
    if (startY === null) return;
    const endY = e.changedTouches[0]?.clientY ?? startY;
    const deltaY = endY - startY;
    if (deltaY < -36) {
      setHeightMode("expanded");
    } else if (deltaY > 48) {
      if (heightMode === "expanded") {
        setHeightMode("peek");
      } else {
        onClose();
      }
    }
  };

  return (
    /* Non-blocking container: NO full-screen backdrop so user can tap any other word in prose! */
    <div
      data-testid="word-context-sheet"
      data-sheet-height={heightMode}
      role="region"
      aria-label="词义语境解析面板"
      className="fixed inset-x-0 bottom-0 z-40 pointer-events-none flex justify-center"
    >
      <div
        className={`pointer-events-auto w-full max-w-2xl flex flex-col rounded-t-2xl bg-[var(--bg-surface)] border-t border-x border-[var(--border-strong)] shadow-[var(--shadow-sheet)] transition-[max-height] duration-200 ease-out overflow-hidden ${
          heightMode === "expanded" ? "max-h-[75vh]" : "max-h-[44vh]"
        }`}
      >
        {/* Drag Handle + Height Toggle */}
        <div
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className="px-4 pt-2 pb-1.5 shrink-0 select-none"
        >
          <button
            type="button"
            onClick={() =>
              setHeightMode((m) => (m === "peek" ? "expanded" : "peek"))
            }
            data-testid="word-sheet-height-toggle"
            aria-label={heightMode === "peek" ? "展开词卡" : "收起到半屏"}
            className="w-full flex flex-col items-center justify-center py-0.5 cursor-pointer group"
          >
            <span className="w-10 h-1 rounded-full bg-[var(--border-strong)] group-hover:bg-[var(--text-tertiary)] transition-colors" />
          </button>

          {/* 1. Header: surface + lemma + pos/ipa/gender + speak + phrase expand + close */}
          <div className="mt-1.5 flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h3
                  data-testid="word-sheet-surface"
                  className="text-lg font-semibold leading-tight text-[var(--text-primary)] break-words"
                >
                  {entry.surface}
                </h3>
                {isInflected && (
                  <span
                    data-testid="word-sheet-lemma"
                    className="text-xs font-medium text-[var(--text-tertiary)]"
                  >
                    ← {entry.lemma}
                  </span>
                )}
                {entry.isPhrase && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)]">
                    词组
                  </span>
                )}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)]">
                {entry.pos && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[11px] font-mono text-[var(--text-secondary)]">
                    {entry.pos}
                  </span>
                )}
                {entry.ipaOrReading && (
                  <span
                    data-testid="word-sheet-ipa"
                    className="font-mono text-[12px] text-[var(--text-secondary)]"
                  >
                    {entry.ipaOrReading}
                  </span>
                )}
                {entry.genderOrPlural && (
                  <span
                    data-testid="word-sheet-gender"
                    className="text-[11px] text-[var(--sem-lang-ink)] font-medium"
                  >
                    {entry.genderOrPlural}
                  </span>
                )}
              </div>
            </div>

            {/* Header action buttons */}
            <div className="flex items-center gap-1 shrink-0">
              {onSpeak && (
                <button
                  type="button"
                  onClick={() => onSpeak(entry.surface, lang)}
                  data-testid="word-sheet-speak-btn"
                  aria-label="朗读此词"
                  title="发音"
                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-full text-xs font-medium bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)] cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5 text-[var(--sem-lang-ink)]" aria-hidden="true" />
                  <span className="hidden sm:inline">发音</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  setHeightMode((m) => (m === "peek" ? "expanded" : "peek"))
                }
                aria-label={heightMode === "peek" ? "展开更多" : "收起面板"}
                title={heightMode === "peek" ? "展开" : "收起"}
                className="p-1.5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {heightMode === "peek" ? (
                  <ChevronUp className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                onClick={onClose}
                data-back-close="true"
                data-testid="word-sheet-close-btn"
                aria-label="关闭词义面板"
                className="p-1.5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Phrase Expansion Strip: [← 扩选] [扩选 →] */}
          {(onExpandLeft || onExpandRight) && (
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canExpandLeft}
                onClick={onExpandLeft}
                data-testid="word-sheet-expand-left"
                className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--sem-lang-border)] hover:text-[var(--sem-lang-ink)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="w-3 h-3" aria-hidden="true" />
                <span>扩选</span>
              </button>
              <button
                type="button"
                disabled={!canExpandRight}
                onClick={onExpandRight}
                data-testid="word-sheet-expand-right"
                className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--sem-lang-border)] hover:text-[var(--sem-lang-ink)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <span>扩选</span>
                <ChevronRight className="w-3 h-3" aria-hidden="true" />
              </button>
              <span className="text-[11px] text-[var(--text-tertiary)] ml-1 truncate">
                点击正文其他词可即时切换
              </span>
            </div>
          )}
        </div>

        {/* Scrollable Body */}
        <div
          className="flex-1 overflow-y-auto px-4 pb-3 pt-1.5 space-y-3"
          lang="zh-Hans"
        >
          {/* 2. Primary Visual Block — ✦ 本文语境义 (In This Article) */}
          <section
            data-testid="word-sheet-context-block"
            className="rounded-xl bg-[var(--sem-lang-soft)]/70 border border-[var(--sem-lang-border)] p-3 space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--sem-lang-ink)]">
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>本文语境义</span>
              </div>
              {entry.isLoading && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--sem-lang-ink)]">
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  <span>正在向 PC 获取精解…</span>
                </span>
              )}
            </div>

            {entry.contextMeaningZh ? (
              <>
                <p
                  data-testid="word-sheet-context-meaning"
                  className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]"
                >
                  {entry.contextMeaningZh}
                </p>
                {entry.nuanceBridgeZh && (
                  <p
                    data-testid="word-sheet-nuance-bridge"
                    className="text-xs leading-relaxed text-[var(--text-secondary)]"
                  >
                    {entry.nuanceBridgeZh}
                  </p>
                )}
                {(entry.collocation || entry.grammarRoleZh) && (
                  <div className="pt-1 flex flex-wrap gap-1.5">
                    {entry.collocation && (
                      <span
                        data-testid="word-sheet-collocation"
                        className="inline-flex items-center rounded-md bg-[var(--bg-surface)]/90 border border-[var(--sem-lang-border)] px-2 py-0.5 text-[11px] text-[var(--text-primary)]"
                      >
                        搭配：{entry.collocation}
                      </span>
                    )}
                    {entry.grammarRoleZh && (
                      <span
                        data-testid="word-sheet-grammar-role"
                        className="inline-flex items-center rounded-md bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                      >
                        句中作用：{entry.grammarRoleZh}
                      </span>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-[var(--text-secondary)]">
                  离线文章包暂未预置该词在本句的专属语境精解。
                </p>
                {isOnline && onFetchOnlineContext && !entry.isLoading && (
                  <button
                    type="button"
                    onClick={() => onFetchOnlineContext(entry)}
                    data-testid="word-sheet-fetch-online-btn"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--sem-lang-solid)] text-[var(--text-inverse)] hover:bg-[var(--sem-lang-solid-hover)] cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>连 PC 获取语境精解</span>
                  </button>
                )}
              </div>
            )}
          </section>

          {/* 3. Secondary Visual Block — 📖 基础词典义 (Core Dictionary) */}
          <section
            data-testid="word-sheet-base-block"
            className="rounded-xl bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)] p-3 space-y-2"
          >
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
              <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
              <span>基础词典义</span>
            </div>

            {entry.baseMeanings.length > 0 ? (
              <ol
                data-testid="word-sheet-base-meanings"
                className="space-y-1 text-[13px] leading-relaxed text-[var(--text-primary)]"
              >
                {entry.baseMeanings.map((meaning, idx) => (
                  <li key={idx} className="flex items-baseline gap-1.5">
                    <span className="text-[11px] font-mono text-[var(--text-tertiary)] shrink-0">
                      {idx + 1}.
                    </span>
                    <span>{meaning}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-xs text-[var(--text-tertiary)]">
                暂无离线基础词典义
              </p>
            )}

            {entry.baseMeaningContrastZh && (
              <div
                data-testid="word-sheet-contrast"
                className="flex items-start gap-1.5 rounded-lg bg-[var(--sem-learn-bg)]/65 border border-[var(--sem-learn-border)] px-2.5 py-1.5 text-xs text-[var(--sem-learn-ink)]"
              >
                <ArrowRight
                  className="w-3.5 h-3.5 mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{entry.baseMeaningContrastZh}</span>
              </div>
            )}
          </section>

          {/* 4. Expanded Drawer Section — Ephemeral hint + Occurrences in this article */}
          {entry.isEphemeral && (
            <div
              data-testid="word-sheet-ephemeral-hint"
              className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-tertiary)]"
            >
              该词为本文专有名词或偶现背景词，随文理解即可，无需加入长期复习。
            </div>
          )}

          {entry.occurrences.length > 0 && (
            <section
              data-testid="word-sheet-occurrences"
              className="space-y-1.5 pt-0.5"
            >
              <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[var(--text-tertiary)]" aria-hidden="true" />
                  <span>
                    本文其他出现位置（共 {entry.occurrences.length} 处）
                  </span>
                </span>
                {heightMode === "peek" && otherOccurrences.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHeightMode("expanded")}
                    className="text-[11px] text-[var(--sem-lang-ink)] hover:underline cursor-pointer"
                  >
                    展开查看
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                {entry.occurrences.map((occ) => {
                  const isCurrent = occ.sid === entry.sentenceId;
                  return (
                    <button
                      key={`${occ.pid}-${occ.sid}`}
                      type="button"
                      disabled={isCurrent || !onJumpToOccurrence}
                      data-testid={`word-sheet-occ-${occ.pid}`}
                      onClick={() => onJumpToOccurrence?.(occ.pid, occ.sid)}
                      className={`w-full text-left rounded-lg border px-2.5 py-2 text-xs transition-colors flex items-start gap-2 ${
                        isCurrent
                          ? "border-[var(--sem-lang-border)] bg-[var(--sem-lang-soft)]/40 text-[var(--text-secondary)] cursor-default"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--sem-lang-border)] text-[var(--text-primary)] cursor-pointer"
                      }`}
                    >
                      <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-tertiary)] shrink-0 mt-0.5">
                        {occ.pid}
                      </span>
                      <span className="flex-1 leading-relaxed line-clamp-2">
                        {occ.snippet}
                      </span>
                      {isCurrent && (
                        <span className="text-[10px] text-[var(--sem-lang-ink)] shrink-0 mt-0.5">
                          当前
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* 5. Fixed 48dp Bottom Thumb Action Bar */}
        <div
          data-testid="word-sheet-action-bar"
          className="min-h-[48px] px-3 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 safe-bottom grid grid-cols-4 gap-1.5"
        >
          <button
            type="button"
            onClick={() => onAddToReview?.(entry)}
            data-testid="word-sheet-review-btn"
            className={`min-h-[40px] px-1.5 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer ${
              isLearning
                ? "bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)] border border-[var(--sem-lang-border)]"
                : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            }`}
          >
            {isLearning ? (
              <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">{isLearning ? "学习中" : "加入复习"}</span>
          </button>

          <button
            type="button"
            onClick={() => onMarkMastered?.(entry)}
            data-testid="word-sheet-master-btn"
            className={`min-h-[40px] px-1.5 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer ${
              isMastered
                ? "bg-[var(--sem-master-soft)] text-[var(--sem-master-ink)] border border-[var(--sem-master-border)]"
                : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            }`}
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">已掌握</span>
          </button>

          <button
            type="button"
            onClick={() => onSaveCollocation?.(entry)}
            data-testid="word-sheet-collocation-btn"
            className={`min-h-[40px] px-1.5 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer ${
              isCollocationSaved
                ? "bg-[var(--sem-learn-bg)] text-[var(--sem-learn-ink)] border border-[var(--sem-learn-border)]"
                : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            }`}
          >
            <Star
              className={`w-3.5 h-3.5 shrink-0 ${isCollocationSaved ? "fill-current" : ""}`}
              aria-hidden="true"
            />
            <span className="truncate">收藏搭配</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onDeconstructSentence?.(entry.paragraphId, entry.sentenceId)
            }
            data-testid="word-sheet-deconstruct-btn"
            className="min-h-[40px] px-1.5 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--sem-lang-solid)] text-[var(--text-inverse)] hover:bg-[var(--sem-lang-solid-hover)] transition-colors cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">拆解本句</span>
          </button>
        </div>
      </div>
    </div>
  );
}
