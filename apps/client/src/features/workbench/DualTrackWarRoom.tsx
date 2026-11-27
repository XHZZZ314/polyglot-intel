import { useState } from "react";
import { BookmarkPlus, X } from "lucide-react";
import type {
  CommuteFlagRow,
  CoreLang,
  Domain,
  StudyArticleRow,
  TrackARequest,
  TrackAResponse,
  TrackBRequest,
  TrackBResponse,
  TtsPreviewRequest,
  TtsPreviewResponse,
} from "@polyglot-intel/contracts";
import type { TrackBThreadItem } from "@/store/useAppStore";
import { DeepDiveInbox } from "./DeepDiveInbox";
import { TrackAPanel } from "./TrackAPanel";
import { TrackBPanel } from "./TrackBPanel";

export type StudyDrawerTab = "trackA" | "trackB" | "flags";

export interface DualTrackWarRoomProps {
  articleId: string | null;
  lang: CoreLang;
  domain: Domain;
  sentenceId: string | null;
  selectedText: string;
  onChangeSelectedText: (text: string) => void;
  prewarmedBlueCard: TrackAResponse | null;
  prewarmedGoldCard: TrackBResponse | null;
  trackAResults: Record<string, TrackAResponse>;
  trackBThreads: Record<string, TrackBThreadItem[]>;
  onRunTrackA: (
    req: TrackARequest,
    cacheKey?: string
  ) => Promise<TrackAResponse>;
  onRunTrackB: (
    req: TrackBRequest,
    threadKey?: string
  ) => Promise<TrackBThreadItem>;
  onPreviewTts: (req: TtsPreviewRequest) => Promise<TtsPreviewResponse>;
  onOpenPurifyModal: () => void;
  onClose?: () => void;
  activeTab?: StudyDrawerTab;
  onTabChange?: (tab: StudyDrawerTab) => void;
  articleFlags?: CommuteFlagRow[];
  articlesById?: Record<string, StudyArticleRow>;
  activeFlagId?: string | null;
  onSelectFlag?: (flag: CommuteFlagRow) => void | Promise<void>;
  onResolveFlag?: (flagId: string) => void | Promise<void>;
}

export function DualTrackWarRoom({
  articleId,
  lang,
  domain,
  sentenceId,
  selectedText,
  onChangeSelectedText,
  prewarmedBlueCard,
  prewarmedGoldCard,
  trackAResults,
  trackBThreads,
  onRunTrackA,
  onRunTrackB,
  onPreviewTts,
  onOpenPurifyModal,
  onClose,
  activeTab: controlledTab,
  onTabChange,
  articleFlags = [],
  articlesById = {},
  activeFlagId = null,
  onSelectFlag,
  onResolveFlag,
}: DualTrackWarRoomProps) {
  const [internalTab, setInternalTab] = useState<StudyDrawerTab>("trackA");
  const currentTab = controlledTab ?? internalTab;
  const setTab = (next: StudyDrawerTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };

  const hasArticleFlags = articleFlags.length > 0 && Boolean(onSelectFlag && onResolveFlag);

  return (
    <aside
      data-testid="study-drawer"
      aria-label="精读助手"
      className="w-full lg:w-[380px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col lg:sticky lg:top-[52px] lg:h-[calc(100vh-52px)]"
    >
      {/* Clean 2-Tab Header (+ optional 本篇标记) + Close */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--border-subtle)]">
        <div
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]"
          role="tablist"
          aria-label="精读助手标签"
        >
          <button
            type="button"
            role="tab"
            aria-selected={currentTab === "trackA"}
            onClick={() => setTab("trackA")}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              currentTab === "trackA"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            语言解析
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={currentTab === "trackB"}
            onClick={() => setTab("trackB")}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              currentTab === "trackB"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            延伸思考
          </button>
          {hasArticleFlags && (
            <button
              type="button"
              role="tab"
              aria-selected={currentTab === "flags"}
              onClick={() => setTab("flags")}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all ${
                currentTab === "flags"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>本篇标记</span>
              <span className="text-[11px] text-[var(--highlight-ink)] tabular-nums">
                {articleFlags.length}
              </span>
            </button>
          )}
        </div>

        {onClose && (
          <button
            type="button"
            aria-label="关闭精读面板"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {currentTab === "trackA" && (
          <TrackAPanel
            articleId={articleId}
            lang={lang}
            sentenceId={sentenceId}
            selectedText={selectedText}
            onChangeSelectedText={onChangeSelectedText}
            prewarmedBlueCard={prewarmedBlueCard}
            trackAResults={trackAResults}
            onRunTrackA={onRunTrackA}
            onPreviewTts={onPreviewTts}
          />
        )}

        {currentTab === "trackB" && (
          <TrackBPanel
            articleId={articleId}
            domain={domain}
            selectedText={selectedText}
            prewarmedGoldCard={prewarmedGoldCard}
            trackBThreads={trackBThreads}
            onRunTrackB={onRunTrackB}
          />
        )}

        {currentTab === "flags" && hasArticleFlags && onSelectFlag && onResolveFlag && (
          <DeepDiveInbox
            flags={articleFlags}
            articlesById={articlesById}
            activeFlagId={activeFlagId}
            onSelectFlag={onSelectFlag}
            onResolveFlag={onResolveFlag}
            compact
          />
        )}
      </div>

      {/* Sticky Footer Action */}
      <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <button
          type="button"
          disabled={!articleId}
          onClick={onOpenPurifyModal}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] disabled:opacity-45 py-2.5 px-4 text-sm font-medium text-[var(--text-primary)] transition-colors"
        >
          <BookmarkPlus className="w-4 h-4" />
          <span>保存为笔记</span>
        </button>
      </div>
    </aside>
  );
}
