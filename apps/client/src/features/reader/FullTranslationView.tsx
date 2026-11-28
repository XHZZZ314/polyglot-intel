import { useMemo, useState } from "react";
import { ArrowUpRight, BookOpen, Compass, Sparkles } from "lucide-react";
import type { StudyBundle } from "@polyglot-intel/contracts";
import {
  getParagraphCohesiveTranslation,
  isPlaceholderTranslation,
} from "./wordLookupHelper";

export type FullTranslationTab = "translation" | "overview";

export interface FullTranslationViewProps {
  bundle: StudyBundle;
  onJumpToParagraph: (pid: string) => void;
  onBackToOriginal?: () => void;
  initialTab?: FullTranslationTab;
  className?: string;
}

interface TranslatedParagraphItem {
  pid: string;
  index: number;
  text: string;
  discourseRoleZh?: string | null;
}

export function FullTranslationView({
  bundle,
  onJumpToParagraph,
  onBackToOriginal,
  initialTab = "translation",
  className = "",
}: FullTranslationViewProps) {
  const [activeTab, setActiveTab] = useState<FullTranslationTab>(initialTab);

  const translatedParagraphs = useMemo<TranslatedParagraphItem[]>(() => {
    const fromParas = bundle.paragraphs.map((p, index) => ({
      pid: p.pid,
      index: index + 1,
      text: getParagraphCohesiveTranslation(p),
      discourseRoleZh: p.discourseRoleZh ?? null,
    }));

    const hasAnyParaTranslation = fromParas.some((item) => item.text.length > 0);
    if (hasAnyParaTranslation) {
      return fromParas;
    }

    if (!isPlaceholderTranslation(bundle.fullTranslationZh)) {
      const blocks = (bundle.fullTranslationZh ?? "")
        .trim()
        .split(/\n{2,}/)
        .map((b) => b.trim())
        .filter(Boolean);

      return blocks.map((text, idx) => ({
        pid: bundle.paragraphs[idx]?.pid ?? bundle.paragraphs[0]?.pid ?? `p${idx + 1}`,
        index: idx + 1,
        text,
        discourseRoleZh: bundle.paragraphs[idx]?.discourseRoleZh ?? null,
      }));
    }

    return fromParas;
  }, [bundle]);

  const overview = bundle.articleOverview;
  const summaryZh =
    overview?.summaryZh?.trim() || bundle.executivePulse?.coreThesis?.trim() || "";
  const outline = overview?.outline ?? [];
  const glossary = overview?.glossary ?? [];
  const causalChain = bundle.executivePulse?.causalChain ?? [];

  return (
    <div
      data-testid="full-translation-view"
      className={`mx-auto w-full max-w-[var(--reader-max-width,65ch)] px-4 sm:px-6 pt-3 pb-28 ${className}`}
    >
      {/* Magazine Segmented Header: [全文译文 | 导读·脉络] */}
      <div className="flex items-center justify-between gap-3 mb-6">
        <div
          role="tablist"
          aria-label="全文译文与导读切换"
          className="inline-flex items-center rounded-full bg-[var(--bg-subtle)] p-1 border border-[var(--border-subtle)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "translation"}
            data-testid="full-zh-tab-translation"
            onClick={() => setActiveTab("translation")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              activeTab === "translation"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
            全文译文
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            data-testid="full-zh-tab-overview"
            onClick={() => setActiveTab("overview")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              activeTab === "overview"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Compass className="w-3.5 h-3.5" aria-hidden="true" />
            导读·脉络
          </button>
        </div>

        {onBackToOriginal && (
          <button
            type="button"
            onClick={onBackToOriginal}
            data-testid="full-zh-back-orig-btn"
            className="text-xs font-medium text-[var(--sem-lang-ink)] hover:underline cursor-pointer"
          >
            返回原文
          </button>
        )}
      </div>

      {/* Magazine Title Header */}
      <header className="mb-7 pb-5 border-b border-[var(--border-subtle)]">
        <h1
          lang="zh-Hans"
          className="text-[22px] sm:text-[26px] font-semibold leading-[1.38] tracking-tight text-[var(--text-primary)]"
          style={{ fontFamily: "var(--font-serif-zh), var(--font-sans-zh)" }}
        >
          {bundle.titleZh?.trim() || bundle.title}
        </h1>
        {bundle.titleZh?.trim() && bundle.titleZh.trim() !== bundle.title && (
          <p className="mt-2 text-xs text-[var(--text-tertiary)] leading-relaxed">
            {bundle.title}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-tertiary)]">
          <span>{bundle.sourceMeta.publisher}</span>
          <span aria-hidden="true">·</span>
          <span>点击任意译文段落可回跳对应原文</span>
        </div>
      </header>

      {activeTab === "translation" ? (
        <div className="space-y-5" lang="zh-Hans">
          {translatedParagraphs.map((item) => (
            <section
              key={item.pid}
              data-zh-pid={item.pid}
              data-testid={`full-zh-para-${item.pid}`}
              onClick={() => onJumpToParagraph(item.pid)}
              className="group rounded-xl px-3.5 py-3 -mx-3.5 transition-colors hover:bg-[var(--bg-subtle)]/70 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-mono font-medium bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
                    P{item.index}
                  </span>
                  {item.discourseRoleZh && (
                    <span className="text-[11px] text-[var(--sem-lang-ink)] font-medium">
                      {item.discourseRoleZh}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  data-testid={`jump-to-orig-${item.pid}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToParagraph(item.pid);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--sem-lang-ink)] opacity-80 group-hover:opacity-100 hover:underline cursor-pointer"
                >
                  <span>回跳原文</span>
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>

              {item.text ? (
                <p
                  className="text-[16px] leading-[1.85] text-[var(--text-primary)]"
                  style={{ fontFamily: "var(--font-sans-zh)" }}
                >
                  {item.text}
                </p>
              ) : (
                <p className="text-sm italic text-[var(--text-tertiary)]">
                  该段落暂无中文译文，点击回跳原文查看。
                </p>
              )}
            </section>
          ))}
        </div>
      ) : (
        <div className="space-y-6" lang="zh-Hans" data-testid="full-zh-overview-panel">
          {/* Summary */}
          {summaryZh && (
            <section className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--sem-lang-ink)] mb-2">
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>全文核心导读</span>
              </div>
              <p className="text-[15px] leading-[1.78] text-[var(--text-primary)]">
                {summaryZh}
              </p>
              {overview?.registerAndToneZh && (
                <p className="mt-2.5 text-xs text-[var(--text-secondary)] bg-[var(--bg-subtle)] rounded-lg px-3 py-2">
                  语体与风格：{overview.registerAndToneZh}
                </p>
              )}
            </section>
          )}

          {/* Logical Outline */}
          {outline.length > 0 ? (
            <section className="space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                全文脉络
              </h2>
              <ol className="space-y-2">
                {outline.map((sec, idx) => {
                  const targetPid = sec.pids[0];
                  return (
                    <li key={`${sec.titleZh}-${idx}`}>
                      <button
                        type="button"
                        disabled={!targetPid}
                        onClick={() => targetPid && onJumpToParagraph(targetPid)}
                        className="w-full text-left rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--sem-lang-border)] px-3.5 py-3 transition-colors flex items-start justify-between gap-3 cursor-pointer disabled:cursor-default"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-mono text-[var(--sem-lang-ink)]">
                              0{idx + 1}
                            </span>
                            <span className="text-sm font-medium text-[var(--text-primary)]">
                              {sec.titleZh}
                            </span>
                          </div>
                          {sec.roleZh && (
                            <p className="mt-1 text-xs text-[var(--text-secondary)]">
                              {sec.roleZh}
                            </p>
                          )}
                        </div>
                        {targetPid && (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-mono text-[var(--sem-lang-ink)] shrink-0 mt-0.5">
                            {sec.pids.join(", ")}
                            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : causalChain.length > 0 ? (
            <section className="space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                核心逻辑链
              </h2>
              <ol className="space-y-2">
                {causalChain.map((step, i) => (
                  <li
                    key={i}
                    className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] flex gap-2.5"
                  >
                    <span className="text-xs font-mono text-[var(--sem-lang-ink)] mt-0.5">
                      {i + 1}.
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {/* Unified Glossary */}
          {glossary.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                本文术语与定译表
              </h2>
              <div className="divide-y divide-[var(--border-subtle)] rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden">
                {glossary.map((item, idx) => (
                  <div key={`${item.term}-${idx}`} className="px-3.5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-semibold text-sm text-[var(--text-primary)]">
                        {item.term}
                      </span>
                      <span className="text-sm font-medium text-[var(--sem-lang-ink)]">
                        {item.articleTranslationZh}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">
                      基础词义：{item.baseMeaningZh}
                    </p>
                    {item.noteZh && (
                      <p className="mt-0.5 text-xs text-[var(--text-tertiary)]">
                        {item.noteZh}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
