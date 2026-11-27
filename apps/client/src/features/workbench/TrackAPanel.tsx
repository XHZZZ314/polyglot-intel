import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Sparkles, Volume2 } from "lucide-react";
import type {
  CoreLang,
  TrackARequest,
  TrackAResponse,
  TtsPreviewRequest,
  TtsPreviewResponse,
} from "@polyglot-intel/contracts";
import {
  FALLBACK_OPUS_MEMO_BASE64,
  nativeAudioBridge,
} from "@/lib/nativeAudioBridge";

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
  const [ttsHint, setTtsHint] = useState<string | null>(null);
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
      void nativeAudioBridge.stopSpeech?.();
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

  const speakWithDeviceTts = async (
    text: string,
    channel: "written" | "spoken"
  ) => {
    const rate = channel === "spoken" ? 1.05 : 0.95;
    const result = await nativeAudioBridge.speakText({
      text,
      lang,
      rate,
    });
    if (!result.spoken && result.reason === "missing_language_data") {
      setTtsHint("当前设备尚未安装该语种的离线语音包，请在系统文字转语音设置中下载。");
    }
  };

  const handlePlayChannel = async (
    channel: "written" | "spoken",
    text: string
  ) => {
    if (!text.trim()) return;
    setPlayingChannel(channel);
    setTtsHint(null);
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

      if (audioRef.current) {
        try {
          audioRef.current.pause();
        } catch {
          // Ignore pause errors
        }
        audioRef.current = null;
      }
      void nativeAudioBridge.stopSpeech?.();

      const hasRealAudio = Boolean(
        res.audio_base64 &&
          res.audio_base64 !== FALLBACK_OPUS_MEMO_BASE64 &&
          res.audio_base64.length > 64
      );
      const ttsAvailable = nativeAudioBridge.isTtsAvailable();

      if (hasRealAudio && typeof Audio !== "undefined") {
        const audio = new Audio(
          `data:${res.mime_type};base64,${res.audio_base64}`
        );
        audioRef.current = audio;
        audio.onerror = () => {
          if (ttsAvailable) {
            void speakWithDeviceTts(text, channel);
          }
        };
        const playPromise = audio.play?.();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            if (ttsAvailable) {
              void speakWithDeviceTts(text, channel);
            }
          });
        }
      } else if (ttsAvailable) {
        await speakWithDeviceTts(text, channel);
      } else if (typeof Audio !== "undefined") {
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
      className="flex flex-col gap-4"
      aria-label="语言解析"
    >
      {/* Selected Sentence Input */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              选中句子
            </span>
            {!liveCard && prewarmedBlueCard && (
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium">
                已有解析
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={isRunning || !selectedText.trim()}
            onClick={() => void handleAnalyze()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isRunning ? "分析中..." : "分析表达"}
          </button>
        </div>

        <textarea
          rows={3}
          value={selectedText}
          onChange={(e) => onChangeSelectedText(e.target.value)}
          placeholder="轻点文章中的句子，或在此输入想解析的表达..."
          aria-label="待解析句子"
          className="w-full rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none resize-none transition-colors"
        />
      </div>

      {activeCard ? (
        <div className="flex flex-col gap-3.5">
          {/* Syntax & Collocations */}
          {activeCard.syntax_notes.length > 0 && (
            <div className="rounded-xl bg-[var(--bg-subtle)]/80 border border-[var(--border-subtle)] p-3.5 space-y-2">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                句型与搭配
              </div>
              <ul className="space-y-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)] list-disc list-outside pl-4">
                {activeCard.syntax_notes.map((note, idx) => (
                  <li key={`${note}-${idx}`}>{note}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Written vs Spoken Register Cards with Independent Dual TTS */}
          <div className="flex flex-col gap-3">
            <div
              data-testid="track-a-written-card"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--accent)]">
                  书面表达
                </span>
                <button
                  type="button"
                  aria-label="朗读书面表达"
                  onClick={() =>
                    void handlePlayChannel("written", activeCard.written_text)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--accent-soft)] text-[var(--text-secondary)] hover:text-[var(--accent)] border border-[var(--border-subtle)] transition-colors"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>
                    {playingChannel === "written"
                      ? "合成中..."
                      : channelStatus.written
                      ? `朗读 (${channelStatus.written})`
                      : "朗读"}
                  </span>
                </button>
              </div>
              <p className="text-sm leading-relaxed text-[var(--text-primary)]">
                {activeCard.written_text}
              </p>
            </div>

            <div
              data-testid="track-a-spoken-card"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--success)]">
                  地道口语
                </span>
                <button
                  type="button"
                  aria-label="朗读地道口语"
                  onClick={() =>
                    void handlePlayChannel("spoken", activeCard.spoken_text)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--success-soft)] text-[var(--text-secondary)] hover:text-[var(--success)] border border-[var(--border-subtle)] transition-colors"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>
                    {playingChannel === "spoken"
                      ? "合成中..."
                      : channelStatus.spoken
                      ? `朗读 (${channelStatus.spoken})`
                      : "朗读"}
                  </span>
                </button>
              </div>
              <p className="text-sm leading-relaxed text-[var(--text-primary)]">
                {activeCard.spoken_text}
              </p>
            </div>
          </div>

          {ttsHint && (
            <div className="rounded-xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)]/70 px-3 py-2 text-xs text-[var(--highlight-ink)]">
              {ttsHint}
            </div>
          )}

          {/* Confusable Words / False Friends */}
          {activeCard.false_friends.length > 0 && (
            <div
              data-testid="false-friends-alerts"
              className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3.5 space-y-2"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--danger)]">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>易混词提醒</span>
              </div>
              <div className="space-y-1.5">
                {activeCard.false_friends.map((ff, idx) => (
                  <div
                    key={`${ff.term}-${idx}`}
                    className="text-[13px] text-[var(--text-primary)] flex flex-wrap items-center gap-1.5"
                  >
                    <span className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--danger-border)] font-semibold text-xs text-[var(--danger)]">
                      {ff.term}
                    </span>
                    <span className="text-xs text-[var(--text-tertiary)] line-through">
                      {ff.misleadingZh}
                    </span>
                    <span className="text-xs font-medium text-[var(--success)]">
                      → {ff.actualMeaning}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-6 text-center text-xs leading-relaxed text-[var(--text-tertiary)]">
          轻点文章中的任意句子并点击「分析表达」，即可查看句型搭配与书面/口语对照。
        </div>
      )}
    </section>
  );
}
