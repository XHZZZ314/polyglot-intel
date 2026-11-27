import { Gem } from "lucide-react";
import type {
  CoreLang,
  Domain,
  TrackARequest,
  TrackAResponse,
  TrackBRequest,
  TrackBResponse,
  TtsPreviewRequest,
  TtsPreviewResponse,
} from "@polyglot-intel/contracts";
import type { TrackBThreadItem } from "@/store/useAppStore";
import { TrackAPanel } from "./TrackAPanel";
import { TrackBPanel } from "./TrackBPanel";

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
}: DualTrackWarRoomProps) {
  return (
    <aside
      className="terminal-panel rounded-lg p-3 flex flex-col gap-3"
      aria-label="蓝金双轨作战室"
    >
      <div className="flex items-center justify-between border-b border-slate-800 pb-2">
        <h2 className="text-sm font-semibold text-slate-100">
          蓝金双轨作战室
        </h2>
        <span className="text-[11px] text-slate-400">
          语言解剖 × 领域推演严格分离
        </span>
      </div>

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

      <TrackBPanel
        articleId={articleId}
        domain={domain}
        selectedText={selectedText}
        prewarmedGoldCard={prewarmedGoldCard}
        trackBThreads={trackBThreads}
        onRunTrackB={onRunTrackB}
      />

      <button
        type="button"
        disabled={!articleId}
        onClick={onOpenPurifyModal}
        className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-600 via-amber-600 to-amber-500 hover:brightness-110 disabled:opacity-50 py-2.5 px-3 text-xs font-semibold text-white shadow-lg transition-all"
      >
        <Gem className="w-4 h-4" />
        <span>💎 一键提纯入库</span>
      </button>
    </aside>
  );
}
