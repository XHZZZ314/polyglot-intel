import { useMemo, useState } from "react";
import {
  BookMarked,
  BookOpen,
  Check,
  Search,
  Volume2,
  X,
} from "lucide-react";
import type { CoreLang, LexicalLedgerRow } from "@polyglot-intel/contracts";
import { formatLangZh } from "@/features/commute/commuteLabels";
import { DossiersView } from "@/features/dossiers";
import { useAppStore } from "@/store/useAppStore";

export type LibrarySegment = "vocab" | "dossiers";
type LangFilter = "all" | CoreLang;
type FamiliarityFilter = "all" | "unknown" | "learning" | "mastered";

export interface LibraryViewProps {
  initialSegment?: LibrarySegment;
  onJumpToArticle?: () => void;
  onOpenArticle?: (articleId: string) => void;
}

const LANG_OPTIONS: Array<{ id: LangFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "en", label: "英语" },
  { id: "ja", label: "日语" },
  { id: "de", label: "德语" },
];

const FAMILIARITY_OPTIONS: Array<{ id: FamiliarityFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "unknown", label: "生词" },
  { id: "learning", label: "学习中" },
  { id: "mastered", label: "已掌握" },
];

function getFamiliarityMeta(row: LexicalLedgerRow): {
  kind: Exclude<FamiliarityFilter, "all">;
  label: string;
  badgeCls: string;
} {
  if (row.scaffold_tier >= 3) {
    return {
      kind: "mastered",
      label: "已掌握",
      badgeCls: "bg-[var(--success-soft)] text-[var(--success)]",
    };
  }
  if (row.scaffold_tier === 0) {
    return {
      kind: "unknown",
      label: "生词",
      badgeCls: "bg-[var(--highlight-bg)] text-[var(--highlight-ink)]",
    };
  }
  return {
    kind: "learning",
    label: "学习中",
    badgeCls: "bg-[var(--accent-soft)] text-[var(--accent)]",
  };
}

export function LibraryView({
  initialSegment = "vocab",
  onJumpToArticle,
  onOpenArticle,
}: LibraryViewProps = {}) {
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const dossiers = useAppStore((s) => s.dossiers);
  const speakText = useAppStore((s) => s.speakText);
  const slashMastered = useAppStore((s) => s.slashMastered);

  const [segment, setSegment] = useState<LibrarySegment>(initialSegment);
  const [query, setQuery] = useState("");
  const [langFilter, setLangFilter] = useState<LangFilter>("all");
  const [famFilter, setFamFilter] = useState<FamiliarityFilter>("all");

  const filteredWords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return lexicalLedger.filter((row) => {
      if (langFilter !== "all" && row.lang !== langFilter) return false;
      const meta = getFamiliarityMeta(row);
      if (famFilter !== "all" && meta.kind !== famFilter) return false;
      if (!q) return true;
      const haystack = [
        row.lemma,
        ...(row.surface_forms ?? []),
        row.zh_core_gloss,
        row.context_meaning_zh ?? "",
        row.base_meaning_zh ?? "",
        row.context_sentence ?? "",
        row.spoken_counterpart ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [lexicalLedger, query, langFilter, famFilter]);

  return (
    <div
      data-testid="library-view"
      className="max-w-[740px] mx-auto px-4 sm:px-5 py-5 pb-24 space-y-5"
    >
      {/* Clean 2-Segment Switcher: 生词与表达本 + 专题笔记 */}
      <div
        role="tablist"
        aria-label="词库与专题笔记切换"
        className="grid grid-cols-2 gap-1 p-1 rounded-full bg-[var(--bg-subtle)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={segment === "vocab"}
          data-testid="library-tab-vocab"
          onClick={() => setSegment("vocab")}
          className={`py-2 px-3 rounded-full text-[13px] font-medium transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
            segment === "vocab"
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span>生词与表达本</span>
          <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
            {lexicalLedger.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={segment === "dossiers"}
          data-testid="library-tab-dossiers"
          onClick={() => setSegment("dossiers")}
          className={`py-2 px-3 rounded-full text-[13px] font-medium transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
            segment === "dossiers"
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <BookMarked className="w-3.5 h-3.5" />
          <span>专题笔记</span>
          <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
            {dossiers.length}
          </span>
        </button>
      </div>

      {segment === "vocab" ? (
        <section className="space-y-4" aria-label="生词与表达本">
          {/* Search Input */}
          <div className="relative">
            <Search
              className="w-4 h-4 text-[var(--text-tertiary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索单词、表达、原句或中文释义..."
              aria-label="搜索生词与表达"
              data-testid="library-vocab-search"
              className="w-full h-10 pl-10 pr-9 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Language & Familiarity Filters */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {LANG_OPTIONS.map((opt) => {
                const active = langFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLangFilter(opt.id)}
                    data-testid={`library-lang-${opt.id}`}
                    aria-pressed={active}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--text-primary)] text-[var(--text-inverse)]"
                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {FAMILIARITY_OPTIONS.map((opt) => {
                const active = famFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFamFilter(opt.id)}
                    data-testid={`library-fam-${opt.id}`}
                    aria-pressed={active}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]"
                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Vocabulary / Expressions List */}
          {filteredWords.length === 0 ? (
            <div
              data-testid="library-vocab-empty"
              className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-10 text-center text-sm text-[var(--text-tertiary)]"
            >
              没有找到匹配的词条，换个关键词或筛选条件试试。
            </div>
          ) : (
            <div className="space-y-3" data-testid="library-vocab-list">
              {filteredWords.map((row) => {
                const fam = getFamiliarityMeta(row);
                const ctxMeaning =
                  row.context_meaning_zh?.trim() || row.zh_core_gloss;
                const baseMeaning = row.base_meaning_zh?.trim() || "";
                const showDistinctBase =
                  Boolean(baseMeaning) && baseMeaning !== ctxMeaning;

                return (
                  <article
                    key={row.id}
                    data-testid={`library-word-${row.lang}-${row.lemma}`}
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-xs)] space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-base font-semibold text-[var(--text-primary)] break-words">
                          {row.lemma}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
                          {formatLangZh(row.lang)}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${fam.badgeCls}`}
                        >
                          {fam.label}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void speakText(row.lemma, row.lang)}
                          aria-label={`朗读 ${row.lemma}`}
                          data-testid={`library-speak-${row.lemma}`}
                          className="w-8 h-8 rounded-full inline-flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 transition-opacity cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        {row.scaffold_tier < 3 && (
                          <button
                            type="button"
                            onClick={() =>
                              void slashMastered(row.lang, row.lemma)
                            }
                            data-testid={`library-master-${row.lemma}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--success-soft)] border border-[var(--success-border)] text-[var(--success)] text-[11px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                          >
                            <Check className="w-3 h-3" />
                            <span>已掌握</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Contextual meaning vs Base meaning */}
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-[var(--text-primary)] leading-snug">
                        <span className="text-xs font-semibold text-[var(--sem-lang-ink)] mr-1.5">
                          ✦ 语境义
                        </span>
                        {ctxMeaning}
                      </div>
                      {showDistinctBase && (
                        <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          <span className="text-[var(--text-tertiary)] mr-1.5">
                            📖 基础义
                          </span>
                          {baseMeaning}
                        </div>
                      )}
                      {row.nuance_bridge_zh && (
                        <p className="text-xs text-[var(--text-tertiary)] leading-relaxed">
                          {row.nuance_bridge_zh}
                        </p>
                      )}
                    </div>

                    {/* Original Source Sentence */}
                    {row.context_sentence && (
                      <div className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 space-y-1">
                        <p
                          lang={row.lang}
                          style={{ fontFamily: "var(--font-serif)" }}
                          className="text-xs leading-relaxed text-[var(--text-primary)]"
                        >
                          {row.context_sentence}
                        </p>
                        {row.context_translation_zh && (
                          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                            {row.context_translation_zh}
                          </p>
                        )}
                      </div>
                    )}

                    {row.source_article_id && onOpenArticle && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => onOpenArticle(row.source_article_id!)}
                          className="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          查看出处原文
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <div className="-mx-4 sm:-mx-5">
          <DossiersView onJumpToWorkbench={onJumpToArticle} />
        </div>
      )}
    </div>
  );
}
