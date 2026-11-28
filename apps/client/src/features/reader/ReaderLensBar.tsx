import { Sparkles } from "lucide-react";
import type { BundleAIMeta } from "@polyglot-intel/contracts";

export type ReaderLens = "clean" | "vocab" | "veil" | "xray";

export interface ReaderLensBarProps {
  activeLens: ReaderLens;
  onChangeLens: (lens: ReaderLens) => void;
  aiMeta?: BundleAIMeta;
  hasPlainL2?: boolean;
  plainL2Active?: boolean;
  onTogglePlainL2?: () => void;
}

const LENS_OPTIONS: Array<{
  id: ReaderLens;
  label: string;
  title: string;
}> = [
  { id: "clean", label: "静读", title: "纯享书刊正文 (快捷键 1)" },
  { id: "vocab", label: "词汇", title: "聚焦生词与上下文猜测提示 (快捷键 2)" },
  { id: "veil", label: "幕布", title: "双语对照译文 (快捷键 3)" },
  { id: "xray", label: "透视", title: "句子结构与成分透视 (快捷键 4)" },
];

export function ReaderLensBar({
  activeLens,
  onChangeLens,
  aiMeta,
  hasPlainL2 = false,
  plainL2Active = false,
  onTogglePlainL2,
}: ReaderLensBarProps) {
  return (
    <div
      data-testid="reader-lens-bar"
      className="mt-4 flex flex-wrap items-center justify-between gap-2"
    >
      <div
        role="tablist"
        aria-label="阅读辅助视图"
        className="inline-flex items-center gap-1 p-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
      >
        {LENS_OPTIONS.map((opt) => {
          const active = activeLens === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={opt.title}
              data-testid={`reader-lens-${opt.id}`}
              onClick={() => onChangeLens(opt.id)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1.5">
        {hasPlainL2 && onTogglePlainL2 && (
          <button
            type="button"
            data-testid="toggle-plain-l2-btn"
            aria-pressed={plainL2Active}
            onClick={onTogglePlainL2}
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
              plainL2Active
                ? "bg-[var(--highlight-bg)] border-[var(--highlight-border)] text-[var(--highlight-ink)]"
                : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            简明改写
          </button>
        )}

        {aiMeta && (
          <span
            data-testid="reader-ai-meta-pill"
            title={
              aiMeta.isFallback
                ? `降级原因：${aiMeta.fallbackReason ?? "离线/兜底"}`
                : `${aiMeta.provider} · ${aiMeta.latencyMs}ms`
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
              aiMeta.isFallback
                ? "bg-[var(--highlight-bg)]/60 border-[var(--highlight-border)] text-[var(--highlight-ink)]"
                : "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-tertiary)]"
            }`}
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>
              {aiMeta.isFallback ? "离线标注" : aiMeta.model}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
