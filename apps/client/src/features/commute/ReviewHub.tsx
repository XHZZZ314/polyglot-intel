import { useState } from "react";
import { useAppStore } from "@/store/useAppStore";
import { FluencyLoopPlayer } from "./FluencyLoopPlayer";
import { FsrsFastDeck } from "./FsrsFastDeck";

type ReviewSegment = "lexical" | "thesis" | "fluency";

export interface ReviewHubProps {
  onOpenArticle?: (articleId: string) => void;
}

export function ReviewHub({ onOpenArticle }: ReviewHubProps = {}) {
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const thesisCards = useAppStore((s) => s.thesisCards);
  const articles = useAppStore((s) => s.articles);

  const [segment, setSegment] = useState<ReviewSegment>("lexical");

  const dueLexCount = lexicalLedger.filter((r) => r.scaffold_tier < 3).length;
  const loopCount = articles.filter(
    (a) => a.read_status === "fluency_loop" && a.funnel_stage !== "COLD_ARCHIVE"
  ).length;

  const segments: Array<{
    id: ReviewSegment;
    label: string;
    count: number;
  }> = [
    { id: "lexical", label: "单词复习", count: dueLexCount },
    { id: "thesis", label: "笔记卡片", count: thesisCards.length },
    { id: "fluency", label: "听读循环", count: loopCount },
  ];

  return (
    <div
      className="max-w-[580px] mx-auto px-5 py-6 space-y-5"
      data-testid="review-hub"
    >
      {/* Clean 3-segment pill */}
      <div
        className="grid grid-cols-3 gap-1 p-1 rounded-full bg-[var(--bg-subtle)]"
        role="tablist"
        aria-label="复习方式切换"
      >
        {segments.map((item) => {
          const active = segment === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`review-tab-${item.id}`}
              onClick={() => setSegment(item.id)}
              className={`py-2 px-2 rounded-full text-[13px] font-medium transition-colors flex items-center justify-center gap-1 cursor-pointer ${
                active
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{item.label}</span>
              <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                {item.count}
              </span>
            </button>
          );
        })}
      </div>

      {segment === "lexical" && (
        <FsrsFastDeck controlledTab="lexical" onOpenArticle={onOpenArticle} />
      )}
      {segment === "thesis" && (
        <FsrsFastDeck controlledTab="thesis" onOpenArticle={onOpenArticle} />
      )}
      {segment === "fluency" && (
        <FluencyLoopPlayer onOpenArticle={onOpenArticle} />
      )}
    </div>
  );
}
