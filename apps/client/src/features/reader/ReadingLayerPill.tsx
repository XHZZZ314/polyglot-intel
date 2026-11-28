import { Headphones } from "lucide-react";

export type ReadingLayer = "immersion" | "bilingual" | "full_zh" | "deep";

export interface ReadingLayerPillProps {
  activeLayer: ReadingLayer;
  onLayerChange: (layer: ReadingLayer) => void;
  onToggleAudio: () => void;
  isAudioPlaying?: boolean;
  hasAudio?: boolean;
  /** Automatically hides pill when WordContextSheet or MiniAudioPill takes bottom focus */
  hidden?: boolean;
  className?: string;
}

const LAYER_ITEMS: Array<{ id: ReadingLayer; label: string; title: string }> = [
  { id: "immersion", label: "纯净", title: "纯净原文阅读 (L0)" },
  { id: "bilingual", label: "双语", title: "段落双语对照 (L1)" },
  { id: "full_zh", label: "全文", title: "全文流畅译文 (L1+)" },
  { id: "deep", label: "精读", title: "长难句结构精读 (L2)" },
];

export function ReadingLayerPill({
  activeLayer,
  onLayerChange,
  onToggleAudio,
  isAudioPlaying = false,
  hasAudio = true,
  hidden = false,
  className = "",
}: ReadingLayerPillProps) {
  if (hidden) {
    return null;
  }

  return (
    <div
      data-testid="reading-layer-pill"
      className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-30 safe-bottom pointer-events-none ${className}`}
    >
      <div
        role="toolbar"
        aria-label="阅读层次与朗读切换"
        className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full bg-[var(--bg-surface)]/95 backdrop-blur-md border border-[var(--border-strong)] shadow-[var(--shadow-md)] px-1.5 py-1.5 max-w-[calc(100vw-24px)]"
      >
        <button
          type="button"
          onClick={onToggleAudio}
          disabled={!hasAudio}
          aria-label={isAudioPlaying ? "打开朗读控制（播放中）" : "打开朗读控制"}
          aria-pressed={isAudioPlaying}
          data-testid="layer-pill-audio-btn"
          title="朗读与精听"
          className={`relative flex items-center justify-center w-9 h-9 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            isAudioPlaying
              ? "bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Headphones className="w-4 h-4" aria-hidden="true" />
          {isAudioPlaying && (
            <span
              className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--sem-lang-solid)] animate-pulse"
              aria-hidden="true"
            />
          )}
        </button>

        <span
          className="w-px h-5 bg-[var(--border-subtle)] mx-0.5 shrink-0"
          aria-hidden="true"
        />

        <div
          role="tablist"
          aria-label="阅读层次"
          className="inline-flex items-center gap-0.5"
        >
          {LAYER_ITEMS.map((item) => {
            const selected = activeLayer === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                title={item.title}
                data-testid={`layer-tab-${item.id}`}
                onClick={() => onLayerChange(item.id)}
                className={`px-3 h-9 rounded-full text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  selected
                    ? "bg-[var(--sem-lang-solid)] text-[var(--text-inverse)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
