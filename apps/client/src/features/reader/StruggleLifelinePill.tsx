import { BookOpen, Headphones, Sparkles, X } from "lucide-react";

export interface StruggleLifelinePillProps {
  visible: boolean;
  plainL2Active: boolean;
  onTogglePlainL2: () => void;
  onOpenWarmup?: () => void;
  onStartListening?: () => void;
  onDismiss: () => void;
}

export function StruggleLifelinePill({
  visible,
  plainL2Active,
  onTogglePlainL2,
  onOpenWarmup,
  onStartListening,
  onDismiss,
}: StruggleLifelinePillProps) {
  if (!visible) return null;

  return (
    <div
      role="region"
      aria-label="阅读难度协助条"
      data-testid="struggle-lifeline-pill"
      className="mt-4 rounded-2xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)]/85 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shadow-[var(--shadow-xs)]"
    >
      <div className="flex items-center gap-1.5 text-[var(--highlight-ink)] font-medium">
        <Sparkles className="w-3.5 h-3.5 shrink-0" />
        <span>这段略难？可以试试减负辅助：</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="lifeline-plain-l2-btn"
          aria-pressed={plainL2Active}
          onClick={onTogglePlainL2}
          className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
            plainL2Active
              ? "bg-[var(--accent-solid)] border-[var(--accent-solid)] text-white"
              : "bg-[var(--bg-surface)] border-[var(--highlight-border)] text-[var(--highlight-ink)] hover:bg-[var(--bg-canvas)]"
          }`}
        >
          {plainL2Active ? "已开启简明改写" : "简明外语改写"}
        </button>

        {onOpenWarmup && (
          <button
            type="button"
            data-testid="lifeline-warmup-btn"
            onClick={onOpenWarmup}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--accent)] cursor-pointer"
          >
            <BookOpen className="w-3 h-3" />
            <span>先看核心词</span>
          </button>
        )}

        {onStartListening && (
          <button
            type="button"
            data-testid="lifeline-audio-btn"
            onClick={onStartListening}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--accent)] cursor-pointer"
          >
            <Headphones className="w-3 h-3" />
            <span>先听一遍</span>
          </button>
        )}

        <button
          type="button"
          aria-label="关闭辅助提示"
          onClick={onDismiss}
          className="p-1 rounded-full text-[var(--highlight-ink)]/75 hover:text-[var(--highlight-ink)] hover:bg-black/5 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
