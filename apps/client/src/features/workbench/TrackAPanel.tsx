import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Sparkles, Volume2 } from "lucide-react";
import type {
  CoreLang,
  TrackARequest,
  TrackAResponse,
  TtsPreviewRequest,
  TtsPreviewResponse,
} from "@polyglot-intel/contracts";

export interface TrackAPanelProps {
  articleId: string | null;
  lang: CoreLang;
  sentenceId: string | null;
  selectedText: string;
  onChangeSelectedText: (text: string) => void;
  prewarmedBlueCard: TrackAResponse | null;
  trackAResults: Record<string, TrackAResponse>;
  onRunTrackA: (
    req: TrackARequest,
    cacheKey?: string
  ) => Promise<TrackAResponse>;
  onPreviewTts: (req: TtsPreviewRequest) => Promise<TtsPreviewResponse>;
}

export function TrackAPanel({
  articleId,
  lang,
  sentenceId,
  selectedText,
  onChangeSelectedText,
  prewarmedBlueCard,
  trackAResults,
  onRunTrackA,
  onPreviewTts,
}: TrackAPanelProps) {
  const [isRunning, setIsRunning] = useState(false);
  const [playingChannel, setPlayingChannel] = useState<
    "written" | "spoken" | null
  >(null);
  const [channelStatus, setChannelStatus] = useState<{
    written?: string;
    spoken?: string;
  }>({});
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        try {
          audioRef.current.pause();
        } catch {
          // Ignore pause errors on cleanup
        }
        audioRef.current = null;
      }
    };
  }, []);

  const cacheKey = `${articleId ?? "global"}:${selectedText.trim()}`;
  const liveCard = trackAResults[cacheKey] ?? null;
  const activeCard = liveCard ?? prewarmedBlueCard;

  const handleAnalyze = async () => {
    const trimmed = selectedText.trim();
    if (!trimmed) return;
    setIsRunning(true);
    try {
      await onRunTrackA(
        {
          article_id: articleId,
          sentence_id: sentenceId,
          selected_text: trimmed,
          lang,
        },
        cacheKey
      );
    } finally {
      setIsRunning(false);
    }
  };

  const handlePlayChannel = async (
    channel: "written" | "spoken",
    text: string
  ) => {
    if (!text.trim()) return;
    setPlayingChannel(channel);
    try {
      const res = await onPreviewTts({
        text,
        lang,
        style: channel,
      });
      setChannelStatus((prev) => ({
        ...prev,
        [channel]: `${res.duration_sec.toFixed(1)}s`,
      }));
      if (typeof Audio !== "undefined") {
        if (audioRef.current) {
          try {
            audioRef.current.pause();
          } catch {
            // Ignore pause errors
          }
        }
        const audio = new Audio(
          `data:${res.mime_type};base64,${res.audio_base64}`
        );
        audioRef.current = audio;
        const playPromise = audio.play?.();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {});
        }
      }
    } finally {
      setPlayingChannel((curr) => (curr === channel ? null : curr));
    }
  };

  return (
    <section
      data-testid="track-a-panel"
      className="rounded-lg border border-sky-500/40 bg-sky-950/20 p-3 flex flex-col gap-2.5"
      aria-label="轨道 A 语言解剖台"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-sky-300">
            🟦 轨道 A · 语言解剖台
          </span>
          {!liveCard && prewarmedBlueCard && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 border border-sky-500/30">
              已加载预热蓝卡
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={isRunning || !selectedText.trim()}
          onClick={() => void handleAnalyze()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-medium transition-colors"
        >
          <Sparkles className="w-3 h-3" />
          {isRunning ? "解剖中..." : "语言解剖"}
        </button>
      </div>

      <textarea
        rows={2}
        value={selectedText}
        onChange={(e) => onChangeSelectedText(e.target.value)}
        placeholder="点击中栏句子“深挖此句”或输入待解剖表达..."
        aria-label="轨道 A 待解剖文本"
        className="w-full rounded bg-slate-950/80 border border-slate-700/80 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-400 focus:outline-none"
      />

      {activeCard ? (
        <div className="flex flex-col gap-2.5">
          {/* Syntax Notes */}
          {activeCard.syntax_notes.length > 0 && (
            <div className="rounded border border-slate-800 bg-slate-950/70 p-2">
              <div className="text-[11px] font-medium text-sky-300 mb-1">
                句法骨架与高价值搭配
              </div>
              <ul className="space-y-1 text-xs text-slate-200 list-disc list-inside">
                {activeCard.syntax_notes.map((note, idx) => (
                  <li key={`${note}-${idx}`}>{note}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Written vs Spoken Register Comparison with Independent Dual TTS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div
              data-testid="track-a-written-card"
              className="rounded border border-slate-700/80 bg-slate-950/80 p-2.5 flex flex-col justify-between gap-2"
            >
              <div>
                <div className="text-[11px] font-semibold text-sky-300 mb-1">
                  📰 新闻书面体
                </div>
                <p className="text-xs text-slate-100 leading-relaxed">
                  {activeCard.written_text}
                </p>
              </div>
              <button
                type="button"
                aria-label="试听新闻书面体"
                onClick={() =>
                  void handlePlayChannel("written", activeCard.written_text)
                }
                className="inline-flex items-center justify-center gap-1.5 px-2 py-1 rounded text-[11px] bg-slate-800 hover:bg-sky-500/20 text-sky-300 border border-slate-600 hover:border-sky-400 transition-colors"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>
                  {playingChannel === "written"
                    ? "合成中..."
                    : channelStatus.written
                    ? `试听书面体 (${channelStatus.written})`
                    : "试听书面体"}
                </span>
              </button>
            </div>

            <div
              data-testid="track-a-spoken-card"
              className="rounded border border-slate-700/80 bg-slate-950/80 p-2.5 flex flex-col justify-between gap-2"
            >
              <div>
                <div className="text-[11px] font-semibold text-emerald-300 mb-1">
                  🗣️ 咖啡馆母语口语体
                </div>
                <p className="text-xs text-slate-100 leading-relaxed">
                  {activeCard.spoken_text}
                </p>
              </div>
              <button
                type="button"
                aria-label="试听咖啡馆母语口语体"
                onClick={() =>
                  void handlePlayChannel("spoken", activeCard.spoken_text)
                }
                className="inline-flex items-center justify-center gap-1.5 px-2 py-1 rounded text-[11px] bg-slate-800 hover:bg-emerald-500/20 text-emerald-300 border border-slate-600 hover:border-emerald-400 transition-colors"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>
                  {playingChannel === "spoken"
                    ? "合成中..."
                    : channelStatus.spoken
                    ? `试听口语体 (${channelStatus.spoken})`
                    : "试听口语体"}
                </span>
              </button>
            </div>
          </div>

          {/* False Friends Red Alert Badges */}
          {activeCard.false_friends.length > 0 && (
            <div
              data-testid="false-friends-alerts"
              className="rounded border border-rose-500/50 bg-rose-950/25 p-2 flex flex-col gap-1.5"
            >
              <div className="flex items-center gap-1 text-[11px] font-semibold text-rose-300">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>假朋友红牌警示</span>
              </div>
              {activeCard.false_friends.map((ff, idx) => (
                <div
                  key={`${ff.term}-${idx}`}
                  className="text-xs text-slate-200 flex flex-wrap items-center gap-1.5"
                >
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-200 font-mono border border-rose-500/40">
                    {ff.term}
                  </span>
                  <span className="text-rose-300/90 line-through text-[11px]">
                    {ff.misleadingZh}
                  </span>
                  <span className="text-emerald-300">→ {ff.actualMeaning}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded border border-dashed border-slate-700/70 p-2.5 text-xs text-slate-400">
          点击左侧预热旗标，或选中句段后点击「语言解剖」，生成书面体与口语体双声道对比。
        </div>
      )}
    </section>
  );
}
