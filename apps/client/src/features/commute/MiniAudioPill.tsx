import { useEffect, useState } from "react";
import {
  ChevronDown,
  Flag,
  Headphones,
  Mic,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Square,
  X,
} from "lucide-react";
import { registerAndroidBackHandler } from "@/features/reader/wordLookupHelper";

export type AudioListeningMode = "continuous" | "sentence_loop" | "shadow_pause";

export interface MiniAudioTopDotProps {
  isPlaying: boolean;
  onTogglePlay: () => void;
  onExpandAudio?: () => void;
  sentenceLabel?: string;
  className?: string;
}

/**
 * Tiny 32dp pulsing play/pause dot placed in the top bar whenever WordContextSheet
 * owns the bottom focus while audio is active — guarantees bottom bars NEVER collide.
 */
export function MiniAudioTopDot({
  isPlaying,
  onTogglePlay,
  onExpandAudio,
  sentenceLabel,
  className = "",
}: MiniAudioTopDotProps) {
  return (
    <button
      type="button"
      onClick={onTogglePlay}
      onContextMenu={(e) => {
        if (onExpandAudio) {
          e.preventDefault();
          onExpandAudio();
        }
      }}
      data-testid="mini-audio-top-dot"
      aria-label={
        isPlaying
          ? `暂停朗读${sentenceLabel ? ` (${sentenceLabel})` : ""}`
          : `继续朗读${sentenceLabel ? ` (${sentenceLabel})` : ""}`
      }
      title={isPlaying ? "点击暂停朗读" : "点击继续朗读"}
      className={`relative w-8 h-8 rounded-full inline-flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
        isPlaying
          ? "bg-[var(--sem-lang-soft)] border-[var(--sem-lang-border)] text-[var(--sem-lang-ink)]"
          : "bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
      } ${className}`}
    >
      {isPlaying ? (
        <Pause className="w-3.5 h-3.5" aria-hidden="true" />
      ) : (
        <Play className="w-3.5 h-3.5 ml-0.5" aria-hidden="true" />
      )}
      {isPlaying && (
        <span
          className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[var(--sem-lang-solid)] ring-2 ring-[var(--bg-surface)] animate-pulse"
          aria-hidden="true"
        />
      )}
    </button>
  );
}

export interface MiniAudioPillProps {
  visible: boolean;
  /** Hides bottom bar when WordContextSheet owns bottom focus (pair with MiniAudioTopDot in header) */
  hiddenBySheet?: boolean;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  playbackRate: number;
  activeSentenceIndex?: number;
  totalSentences?: number;
  activeSentenceId?: string | null;
  isAbLoopActive: boolean;
  listeningMode?: AudioListeningMode;
  isRecordingMemo?: boolean;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onPrevSentence?: () => void;
  onNextSentence?: () => void;
  onSkipBackward?: (sec?: number) => void;
  onSkipForward?: (sec?: number) => void;
  onPlaybackRateChange: (rate: number) => void;
  onToggleAbLoop: () => void;
  onListeningModeChange?: (mode: AudioListeningMode) => void;
  onOpenBlindMode?: () => void;
  onFlagSentence?: () => void;
  onToggleVoiceMemo?: () => void;
  onCloseDock?: () => void;
  onExpandedChange?: (expanded: boolean) => void;
  className?: string;
}

const SPEED_STEPS = [0.75, 0.85, 1.0, 1.2] as const;

const LISTENING_MODES: Array<{ id: AudioListeningMode; label: string }> = [
  { id: "continuous", label: "连播" },
  { id: "sentence_loop", label: "单句循环" },
  { id: "shadow_pause", label: "亮屏跟读留白" },
];

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

function formatRateLabel(rate: number): string {
  const clean = Number(rate.toFixed(2));
  if (clean === 1) return "1.0×";
  return `${clean}×`;
}

function getNextSpeed(current: number): number {
  const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - current) < 0.03);
  if (idx < 0) return 1.0;
  return SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
}

export function MiniAudioPill({
  visible,
  hiddenBySheet = false,
  isPlaying,
  positionSec,
  durationSec,
  playbackRate,
  activeSentenceIndex,
  totalSentences,
  activeSentenceId,
  isAbLoopActive,
  listeningMode: controlledMode,
  isRecordingMemo = false,
  onTogglePlay,
  onSeek,
  onPrevSentence,
  onNextSentence,
  onSkipBackward,
  onSkipForward,
  onPlaybackRateChange,
  onToggleAbLoop,
  onListeningModeChange,
  onOpenBlindMode,
  onFlagSentence,
  onToggleVoiceMemo,
  onCloseDock,
  onExpandedChange,
  className = "",
}: MiniAudioPillProps) {
  const [expanded, setExpanded] = useState(false);
  const [uncontrolledMode, setUncontrolledMode] =
    useState<AudioListeningMode>("continuous");

  const listeningMode = controlledMode ?? uncontrolledMode;

  const setExpandedState = (next: boolean) => {
    setExpanded(next);
    onExpandedChange?.(next);
  };

  // Android hardware back collapses expanded audio control sheet first
  useEffect(() => {
    if (!visible || hiddenBySheet || !expanded) return;
    return registerAndroidBackHandler(() => {
      setExpanded(false);
      onExpandedChange?.(false);
      return true;
    });
  }, [visible, hiddenBySheet, expanded, onExpandedChange]);

  useEffect(() => {
    if (hiddenBySheet && expanded) {
      setExpanded(false);
      onExpandedChange?.(false);
    }
  }, [hiddenBySheet, expanded, onExpandedChange]);

  if (!visible || hiddenBySheet) {
    return null;
  }

  const safeDuration = Math.max(1, Number.isFinite(durationSec) ? durationSec : 1);
  const clampedPos = Math.max(0, Math.min(safeDuration, positionSec));
  const progressPct = Math.min(100, Math.max(0, (clampedPos / safeDuration) * 100));

  const sentenceBadge =
    typeof activeSentenceIndex === "number" && activeSentenceIndex >= 0
      ? `S${String(activeSentenceIndex + 1).padStart(2, "0")}`
      : activeSentenceId
      ? activeSentenceId.toUpperCase()
      : "S01";

  const handleModeSelect = (mode: AudioListeningMode) => {
    setUncontrolledMode(mode);
    if (onListeningModeChange) {
      onListeningModeChange(mode);
      return;
    }
    if (mode === "sentence_loop" && !isAbLoopActive) {
      onToggleAbLoop();
    } else if (mode !== "sentence_loop" && isAbLoopActive) {
      onToggleAbLoop();
    }
  };

  const handleSkipBack = () => {
    if (onSkipBackward) {
      onSkipBackward(5);
    } else {
      onSeek(Math.max(0, clampedPos - 5));
    }
  };

  const handleSkipFwd = () => {
    if (onSkipForward) {
      onSkipForward(5);
    } else {
      onSeek(Math.min(safeDuration, clampedPos + 5));
    }
  };

  if (expanded) {
    return (
      <div
        data-testid="mini-audio-expanded-backdrop"
        className="fixed inset-0 z-40 flex items-end justify-center bg-[var(--bg-overlay)]"
        onClick={() => setExpandedState(false)}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="精听音频控制面板"
          data-testid="mini-audio-expanded-sheet"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-2xl rounded-t-2xl bg-[var(--bg-surface)] border-t border-x border-[var(--border-strong)] shadow-[var(--shadow-sheet)] px-4 pt-2.5 pb-4 safe-bottom space-y-4"
        >
          {/* Header */}
          <div>
            <div className="mx-auto w-10 h-1 rounded-full bg-[var(--border-strong)] mb-2.5" />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Headphones className="w-4 h-4 text-[var(--sem-lang-ink)]" aria-hidden="true" />
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  朗读与精听控制
                </span>
                <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  {sentenceBadge}
                  {totalSentences ? ` / ${totalSentences}` : ""}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setExpandedState(false)}
                  data-back-close="true"
                  data-testid="mini-audio-collapse-btn"
                  aria-label="折叠音频条"
                  className="p-1.5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronDown className="w-4 h-4" aria-hidden="true" />
                </button>
                {onCloseDock && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedState(false);
                      onCloseDock();
                    }}
                    data-testid="mini-audio-close-dock-btn"
                    aria-label="返回阅读工具栏"
                    title="返回阅读工具栏"
                    className="p-1.5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Scrubbable Progress Bar */}
          <div className="space-y-1.5">
            <input
              type="range"
              min={0}
              max={safeDuration}
              step={0.5}
              value={clampedPos}
              onChange={(e) => onSeek(Number(e.target.value))}
              data-testid="mini-audio-scrubber"
              aria-label="音频播放进度"
              className="w-full h-1.5 accent-[var(--sem-lang-solid)] cursor-pointer"
            />
            <div className="flex items-center justify-between text-[11px] font-mono text-[var(--text-tertiary)]">
              <span>{formatClock(clampedPos)}</span>
              <span>{formatClock(safeDuration)}</span>
            </div>
          </div>

          {/* Transport Row: [⏮ 上句] [-5s] [▶/⏸] [+5s] [下句 ⏭] */}
          <div className="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={onPrevSentence}
              disabled={!onPrevSentence}
              data-testid="mini-audio-prev-sent"
              className="inline-flex flex-col items-center gap-0.5 px-2.5 py-1.5 rounded-xl text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-40 cursor-pointer"
            >
              <SkipBack className="w-4 h-4" aria-hidden="true" />
              <span>上句</span>
            </button>

            <button
              type="button"
              onClick={handleSkipBack}
              data-testid="mini-audio-back-5s"
              className="inline-flex flex-col items-center gap-0.5 px-2.5 py-1.5 rounded-xl text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>-5s</span>
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              data-testid="mini-audio-expanded-play-btn"
              aria-label={isPlaying ? "暂停播放" : "开始播放"}
              className="w-12 h-12 rounded-full bg-[var(--sem-lang-solid)] text-[var(--text-inverse)] hover:bg-[var(--sem-lang-solid-hover)] shadow-[var(--shadow-sm)] inline-flex items-center justify-center cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Play className="w-5 h-5 ml-0.5" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={handleSkipFwd}
              data-testid="mini-audio-fwd-5s"
              className="inline-flex flex-col items-center gap-0.5 px-2.5 py-1.5 rounded-xl text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <RotateCw className="w-4 h-4" aria-hidden="true" />
              <span>+5s</span>
            </button>

            <button
              type="button"
              onClick={onNextSentence}
              disabled={!onNextSentence}
              data-testid="mini-audio-next-sent"
              className="inline-flex flex-col items-center gap-0.5 px-2.5 py-1.5 rounded-xl text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-40 cursor-pointer"
            >
              <SkipForward className="w-4 h-4" aria-hidden="true" />
              <span>下句</span>
            </button>
          </div>

          {/* Listening Modes */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
              精听模式
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {LISTENING_MODES.map((m) => {
                const active = listeningMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleModeSelect(m.id)}
                    data-testid={`mini-audio-mode-${m.id}`}
                    aria-pressed={active}
                    className={`py-2 px-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--sem-lang-soft)] border-[var(--sem-lang-border)] text-[var(--sem-lang-ink)]"
                        : "bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Speed Pills */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
              倍速
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {SPEED_STEPS.map((rate) => {
                const active = Math.abs(playbackRate - rate) < 0.03;
                return (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => onPlaybackRateChange(rate)}
                    data-testid={`mini-audio-rate-${rate}`}
                    aria-pressed={active}
                    className={`py-1.5 rounded-xl text-xs font-mono font-medium border transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--sem-lang-solid)] border-[var(--sem-lang-solid)] text-[var(--text-inverse)]"
                        : "bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {formatRateLabel(rate)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Commute Tools: [盲听模式 ↗] [🚩 标记此句] [🎙 10s 语音笔记] */}
          <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => {
                setExpandedState(false);
                onOpenBlindMode?.();
              }}
              data-testid="mini-audio-blind-mode-btn"
              className="py-2 px-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)] text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Headphones className="w-3.5 h-3.5 text-[var(--sem-lang-ink)] shrink-0" aria-hidden="true" />
              <span className="truncate">盲听模式 ↗</span>
            </button>

            <button
              type="button"
              onClick={onFlagSentence}
              data-testid="mini-audio-flag-btn"
              className="py-2 px-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)] text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Flag className="w-3.5 h-3.5 text-[var(--sem-learn-ink)] shrink-0" aria-hidden="true" />
              <span className="truncate">标记此句</span>
            </button>

            <button
              type="button"
              onClick={onToggleVoiceMemo}
              data-testid="mini-audio-voice-memo-btn"
              className={`py-2 px-2 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                isRecordingMemo
                  ? "bg-[var(--sem-friction-soft)] text-[var(--sem-friction-ink)] border border-[var(--sem-friction-border)]"
                  : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
              }`}
            >
              {isRecordingMemo ? (
                <Square className="w-3.5 h-3.5 shrink-0 fill-current" aria-hidden="true" />
              ) : (
                <Mic className="w-3.5 h-3.5 text-[var(--sem-lang-ink)] shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">
                {isRecordingMemo ? "停止录音" : "10s 语音笔记"}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* Collapsed 52dp Pill — STRICTLY 4 breathing controls for 360px portrait comfort */
  return (
    <div
      data-testid="mini-audio-pill"
      className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-30 safe-bottom w-[calc(100vw-24px)] max-w-[380px] ${className}`}
    >
      <div className="relative h-[52px] rounded-full bg-[var(--bg-surface)]/95 backdrop-blur-md border border-[var(--border-strong)] shadow-[var(--shadow-md)] px-2 flex items-center justify-between gap-1.5 overflow-hidden">
        {/* Hairline playback progress indicator along bottom edge */}
        <div
          className="absolute inset-x-4 bottom-0 h-[2px] bg-[var(--border-subtle)] rounded-full overflow-hidden pointer-events-none"
          aria-hidden="true"
        >
          <div
            className="h-full bg-[var(--sem-lang-solid)] transition-[width] duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Control 1: [▶/⏸] */}
        <button
          type="button"
          onClick={onTogglePlay}
          data-testid="mini-audio-play-btn"
          aria-label={isPlaying ? "暂停朗读" : "开始朗读"}
          className="w-9 h-9 rounded-full bg-[var(--sem-lang-solid)] text-[var(--text-inverse)] hover:bg-[var(--sem-lang-solid-hover)] inline-flex items-center justify-center shrink-0 cursor-pointer"
        >
          {isPlaying ? (
            <Pause className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4 ml-0.5" aria-hidden="true" />
          )}
        </button>

        {/* Control 2: Clickable progress / sentence indicator -> opens expanded sheet */}
        <button
          type="button"
          onClick={() => setExpandedState(true)}
          data-testid="mini-audio-progress-trigger"
          aria-label="展开音频精听控制"
          className="flex-1 min-w-0 h-9 px-2 rounded-full hover:bg-[var(--bg-subtle)]/80 inline-flex items-center justify-center gap-1.5 text-xs font-mono text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <span className="font-semibold text-[var(--sem-lang-ink)] shrink-0">
            {sentenceBadge}
          </span>
          <span className="text-[var(--text-tertiary)] shrink-0" aria-hidden="true">
            ·
          </span>
          <span className="truncate text-[var(--text-secondary)]">
            {formatClock(clampedPos)}/{formatClock(safeDuration)}
          </span>
        </button>

        {/* Control 3: [1.0× speed cycle] */}
        <button
          type="button"
          onClick={() => onPlaybackRateChange(getNextSpeed(playbackRate))}
          data-testid="mini-audio-speed-btn"
          aria-label={`切换语速（当前 ${formatRateLabel(playbackRate)}）`}
          title="切换朗读倍速"
          className="h-9 px-2.5 rounded-full text-xs font-mono font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
        >
          {formatRateLabel(playbackRate)}
        </button>

        {/* Control 4: [🔁 A-B single-sentence loop toggle] */}
        <button
          type="button"
          onClick={onToggleAbLoop}
          data-testid="mini-audio-ab-loop-btn"
          aria-pressed={isAbLoopActive}
          aria-label={isAbLoopActive ? "关闭单句 A-B 循环" : "开启单句 A-B 循环"}
          title="单句 A-B 循环"
          className={`w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
            isAbLoopActive
              ? "bg-[var(--sem-lang-soft)] text-[var(--sem-lang-ink)] ring-1 ring-[var(--sem-lang-border)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Repeat className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
