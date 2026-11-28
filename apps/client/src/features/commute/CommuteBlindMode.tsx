import { useEffect, useState } from "react";
import {
  Flag,
  Headphones,
  Mic,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import { useAppStore } from "@/store/useAppStore";
import { formatTimeSec } from "./commuteLabels";

export interface CommuteBlindModeProps {
  open: boolean;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.85, 1.0, 1.2, 1.4] as const;

export function CommuteBlindMode({ open, onClose }: CommuteBlindModeProps) {
  const articles = useAppStore((s) => s.articles);
  const activeBundle = useAppStore((s) => s.activeBundle);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const audioState = useAppStore((s) => s.audioState);
  const playbackRate = useAppStore((s) => s.playbackRate);
  const isRecordingMemo = useAppStore((s) => s.isRecordingMemo);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);
  const speakText = useAppStore((s) => s.speakText);
  const flagMoment = useAppStore((s) => s.flagMoment);
  const startVoiceMemo = useAppStore((s) => s.startVoiceMemo);
  const stopVoiceMemoAndFlag = useAppStore((s) => s.stopVoiceMemoAndFlag);

  const [chapter, setChapter] = useState<"primer" | "narration">("narration");
  const [feedback, setFeedback] = useState<string | null>(null);

  const currentArticle =
    articles.find((a) => a.id === (audioState.articleId ?? activeArticleId)) ??
    articles[0] ??
    null;

  // Register MediaSession lockscreen metadata when available
  useEffect(() => {
    if (!open || typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      const ms = navigator.mediaSession;
      if (typeof MediaMetadata !== "undefined" && currentArticle) {
        ms.metadata = new MediaMetadata({
          title: currentArticle.title,
          artist: "语读 · 通勤精听",
          album: chapter === "primer" ? "读前导听" : "正文朗读",
        });
      }
      ms.setActionHandler("play", () => void resumeAudio());
      ms.setActionHandler("pause", () => void pauseAudio());
      ms.setActionHandler("seekbackward", () =>
        void seekAudio(Math.max(0, useAppStore.getState().audioState.positionSec - 10))
      );
      ms.setActionHandler("seekforward", () => {
        const s = useAppStore.getState().audioState;
        void seekAudio(Math.min(s.durationSec || 60, s.positionSec + 10));
      });
    } catch {
      // Ignore browsers without full MediaSession action support
    }
  }, [open, currentArticle, chapter, pauseAudio, resumeAudio, seekAudio]);

  if (!open) return null;

  const durationSec = Math.max(
    1,
    audioState.durationSec ||
      activeBundle?.audioTrack?.durationSec ||
      currentArticle?.audio_duration_sec ||
      120
  );
  const currentPos = Math.min(durationSec, Math.max(0, audioState.positionSec));
  const hasPrimer = Boolean(
    activeBundle?.preReadingPrimer?.primerTranscriptZh ||
      activeBundle?.preReadingPrimer?.schemaContextZh ||
      activeBundle?.audioChapters?.some((c) => c.kind === "primer")
  );

  const flashFeedback = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => {
      setFeedback((curr) => (curr === msg ? null : curr));
    }, 2200);
  };

  const handleTogglePlay = async () => {
    await nativeAudioBridge.triggerHapticFlagFeedback();
    if (audioState.isPlaying) {
      await pauseAudio();
      return;
    }
    if (audioState.articleId) {
      await resumeAudio();
      return;
    }
    if (currentArticle) {
      await playArticleParagraph(currentArticle.id, "p1", 0);
    }
  };

  const handleSwitchChapter = async (next: "primer" | "narration") => {
    setChapter(next);
    await nativeAudioBridge.triggerHapticFlagFeedback();
    if (next === "primer") {
      const text =
        activeBundle?.preReadingPrimer?.primerTranscriptZh ||
        activeBundle?.preReadingPrimer?.schemaContextZh ||
        activeBundle?.executivePulse.coreThesis;
      if (text) {
        flashFeedback("正在播放 40 秒读前导听");
        await speakText(text, "zh");
      }
    } else if (currentArticle) {
      flashFeedback("切换至正文朗读");
      await playArticleParagraph(currentArticle.id, "p1", 0);
    }
  };

  const handleBlindFlag = async () => {
    const aid = audioState.articleId ?? activeArticleId ?? currentArticle?.id;
    if (!aid) return;
    await flagMoment({
      articleId: aid,
      paragraphId: audioState.paragraphId ?? "p1",
      audioSec: currentPos,
      trackHint: "both",
    });
    flashFeedback("已标记当前位置");
  };

  const handleBlindMemo = async () => {
    const aid = audioState.articleId ?? activeArticleId ?? currentArticle?.id;
    if (!aid) return;
    if (!isRecordingMemo) {
      const ok = await startVoiceMemo();
      flashFeedback(ok ? "正在录制 10 秒语音备忘..." : "未获得麦克风权限");
    } else {
      await stopVoiceMemoAndFlag({
        articleId: aid,
        paragraphId: audioState.paragraphId ?? "p1",
        trackHint: "both",
      });
      flashFeedback("语音备忘已保存");
    }
  };

  const handleCycleRate = async () => {
    const idx = SPEED_OPTIONS.findIndex((r) => Math.abs(r - playbackRate) < 0.05);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    await setPlaybackRate(next);
    flashFeedback(`语速已切换至 ${next}x`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="通勤盲听模式"
      data-testid="commute-blind-mode"
      className="fixed inset-0 z-[70] bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col justify-between safe-top safe-bottom px-6 py-5"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--accent)]">
          <Headphones className="w-4 h-4" />
          <span>盲听通勤模式</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCycleRate()}
            data-testid="blind-speed-btn"
            className="h-11 px-3.5 rounded-full bg-[var(--bg-subtle)] text-xs font-semibold tabular-nums text-[var(--text-primary)] cursor-pointer"
          >
            {playbackRate}x
          </button>
          <button
            type="button"
            aria-label="退出盲听模式"
            data-testid="blind-close-btn"
            onClick={onClose}
            className="w-11 h-11 rounded-full inline-flex items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center Track Info + Chapter Toggle + Oversized Transport */}
      <div className="max-w-md w-full mx-auto flex flex-col items-center text-center space-y-6 my-auto">
        {hasPrimer && (
          <div className="inline-flex items-center gap-1 p-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
            <button
              type="button"
              data-testid="blind-chapter-primer"
              onClick={() => void handleSwitchChapter("primer")}
              className={`px-4 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                chapter === "primer"
                  ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              读前导听
            </button>
            <button
              type="button"
              data-testid="blind-chapter-narration"
              onClick={() => void handleSwitchChapter("narration")}
              className={`px-4 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                chapter === "narration"
                  ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              正文朗读
            </button>
          </div>
        )}

        <div className="space-y-2 px-2">
          <h2
            style={{ fontFamily: "var(--font-serif)" }}
            className="text-xl font-bold leading-snug text-[var(--text-primary)] line-clamp-3"
          >
            {currentArticle?.title ?? "今日精读音频"}
          </h2>
          <p className="text-sm tabular-nums text-[var(--text-tertiary)]">
            {formatTimeSec(currentPos)} / {formatTimeSec(durationSec)}
          </p>
        </div>

        {/* Oversized 84px Center Play/Pause + 64px Seek Controls */}
        <div className="flex items-center justify-center gap-7">
          <button
            type="button"
            aria-label="后退 10 秒"
            onClick={() => void seekAudio(Math.max(0, currentPos - 10))}
            className="w-16 h-16 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] flex flex-col items-center justify-center text-[var(--text-primary)] active:scale-95 transition-transform cursor-pointer"
          >
            <RotateCcw className="w-6 h-6" />
            <span className="text-[10px] font-medium mt-0.5">-10s</span>
          </button>

          <button
            type="button"
            data-testid="blind-play-pause-btn"
            aria-label={audioState.isPlaying ? "暂停" : "播放"}
            onClick={() => void handleTogglePlay()}
            className="w-[84px] h-[84px] rounded-full bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white shadow-[var(--shadow-md)] flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
          >
            {audioState.isPlaying ? (
              <Pause className="w-9 h-9" />
            ) : (
              <Play className="w-9 h-9 fill-current translate-x-0.5" />
            )}
          </button>

          <button
            type="button"
            aria-label="前进 10 秒"
            onClick={() => void seekAudio(Math.min(durationSec, currentPos + 10))}
            className="w-16 h-16 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] flex flex-col items-center justify-center text-[var(--text-primary)] active:scale-95 transition-transform cursor-pointer"
          >
            <RotateCw className="w-6 h-6" />
            <span className="text-[10px] font-medium mt-0.5">+10s</span>
          </button>
        </div>

        {feedback && (
          <div
            role="status"
            data-testid="blind-mode-feedback"
            className="px-4 py-1.5 rounded-full bg-[var(--text-primary)] text-[var(--text-inverse)] text-xs font-medium"
          >
            {feedback}
          </div>
        )}
      </div>

      {/* Bottom Oversized 76px Thumb Hotzone */}
      <div className="max-w-md w-full mx-auto grid grid-cols-2 gap-3 pb-2">
        <button
          type="button"
          data-testid="blind-flag-btn"
          onClick={() => void handleBlindFlag()}
          className="h-[76px] rounded-2xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)] text-[var(--highlight-ink)] flex flex-col items-center justify-center gap-1 font-semibold text-sm active:scale-[0.98] transition-transform cursor-pointer"
        >
          <Flag className="w-5 h-5" />
          <span>一键标记</span>
        </button>

        <button
          type="button"
          data-testid="blind-memo-btn"
          onClick={() => void handleBlindMemo()}
          className={`h-[76px] rounded-2xl border flex flex-col items-center justify-center gap-1 font-semibold text-sm active:scale-[0.98] transition-transform cursor-pointer ${
            isRecordingMemo
              ? "bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]"
              : "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
          }`}
        >
          {isRecordingMemo ? (
            <>
              <Square className="w-5 h-5 fill-current" />
              <span>停止并保存</span>
            </>
          ) : (
            <>
              <Mic className="w-5 h-5" />
              <span>10 秒语音备忘</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
