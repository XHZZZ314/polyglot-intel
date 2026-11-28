import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  Flag,
  Maximize2,
  Mic,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { useAppStore } from "@/store/useAppStore";
import { formatTimeSec } from "./commuteLabels";

export interface CommuteHotzoneProps {
  hidden?: boolean;
  mode?: "standalone" | "audio-player";
  bottomOffsetClass?: string;
  onOpenReader?: () => void;
  onOpenBlindCommute?: () => void;
  onClose?: () => void;
}

const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5] as const;

function nextPlaybackSpeed(current: number): number {
  const idx = SPEED_PRESETS.findIndex((r) => Math.abs(r - current) < 0.05);
  return SPEED_PRESETS[(idx + 1) % SPEED_PRESETS.length];
}

function formatSpeedLabel(rate: number): string {
  return `${rate}x`;
}

export function CommuteHotzone({
  hidden = false,
  mode = "standalone",
  bottomOffsetClass = "bottom-3",
  onOpenReader,
  onOpenBlindCommute,
  onClose,
}: CommuteHotzoneProps = {}) {
  const activeBundle = useAppStore((s) => s.activeBundle);
  const articles = useAppStore((s) => s.articles);
  const audioState = useAppStore((s) => s.audioState);
  const playbackRate = useAppStore((s) => s.playbackRate);
  const ttsNotice = useAppStore((s) => s.ttsNotice);
  const clearTtsNotice = useAppStore((s) => s.clearTtsNotice);
  const isRecordingMemo = useAppStore((s) => s.isRecordingMemo);
  const flagMoment = useAppStore((s) => s.flagMoment);
  const startVoiceMemo = useAppStore((s) => s.startVoiceMemo);
  const stopVoiceMemoAndFlag = useAppStore((s) => s.stopVoiceMemoAndFlag);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [countdownSec, setCountdownSec] = useState<number>(10);

  const mountedRef = useRef(true);
  const pointerActiveRef = useRef(false);
  const permissionDialogFallbackRef = useRef(false);
  const ignoreNextClickRef = useRef(false);
  const ignoreClickResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const memoSessionIdRef = useRef(0);
  const memoPhaseRef = useRef<"idle" | "starting" | "recording" | "stopping">(
    "idle"
  );
  const cancelPendingStartRef = useRef(false);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );
  const autoStopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishRecordingMemoRef = useRef<() => Promise<void>>(async () => {});

  const resolveContext = useCallback(() => {
    const s = useAppStore.getState();
    const articleId =
      s.activeArticleId ?? s.audioState.articleId ?? s.articles[0]?.id ?? "";
    const paragraphId =
      s.audioState.paragraphId ?? s.activeBundle?.paragraphs[0]?.pid ?? "p1";
    return { articleId, paragraphId };
  }, []);

  const clearMemoTimers = useCallback(() => {
    if (countdownIntervalRef.current !== null) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    if (autoStopTimeoutRef.current !== null) {
      clearTimeout(autoStopTimeoutRef.current);
      autoStopTimeoutRef.current = null;
    }
  }, []);

  const clearIgnoreClickResetTimer = useCallback(() => {
    if (ignoreClickResetTimerRef.current !== null) {
      clearTimeout(ignoreClickResetTimerRef.current);
      ignoreClickResetTimerRef.current = null;
    }
  }, []);

  const scheduleIgnoreClickReset = useCallback(() => {
    clearIgnoreClickResetTimer();
    ignoreClickResetTimerRef.current = setTimeout(() => {
      ignoreNextClickRef.current = false;
      ignoreClickResetTimerRef.current = null;
    }, 50);
  }, [clearIgnoreClickResetTimer]);

  useEffect(() => {
    if (isRecordingMemo) {
      if (memoPhaseRef.current === "idle") {
        memoPhaseRef.current = "recording";
      }
    } else if (memoPhaseRef.current === "recording") {
      memoPhaseRef.current = "idle";
      pointerActiveRef.current = false;
      permissionDialogFallbackRef.current = false;
      clearMemoTimers();
      setCountdownSec(10);
    }
  }, [isRecordingMemo, clearMemoTimers]);

  useEffect(() => {
    mountedRef.current = true;
    if (
      useAppStore.getState().isRecordingMemo &&
      memoPhaseRef.current === "idle"
    ) {
      memoPhaseRef.current = "recording";
    }
    return () => {
      mountedRef.current = false;
      clearMemoTimers();
      clearIgnoreClickResetTimer();
      ignoreNextClickRef.current = false;
      pointerActiveRef.current = false;
      permissionDialogFallbackRef.current = false;
      if (memoPhaseRef.current === "starting") {
        cancelPendingStartRef.current = true;
      } else if (
        memoPhaseRef.current === "recording" ||
        useAppStore.getState().isRecordingMemo
      ) {
        if (memoPhaseRef.current === "idle") {
          memoPhaseRef.current = "recording";
        }
        void finishRecordingMemoRef.current();
      } else {
        memoSessionIdRef.current += 1;
        cancelPendingStartRef.current = true;
        memoPhaseRef.current = "idle";
      }
    };
  }, [clearMemoTimers, clearIgnoreClickResetTimer]);

  const handleOneTapFlag = async () => {
    const { articleId, paragraphId } = resolveContext();
    if (!articleId) {
      setStatusMessage("请先打开文章");
      return;
    }
    await flagMoment({
      articleId,
      paragraphId,
      audioSec: audioState.positionSec,
      trackHint: "both",
    });
    setStatusMessage("已标记当前段落");
  };

  const finishRecordingMemo = useCallback(async () => {
    if (memoPhaseRef.current === "starting") {
      cancelPendingStartRef.current = true;
      return;
    }
    if (
      memoPhaseRef.current === "idle" &&
      useAppStore.getState().isRecordingMemo
    ) {
      memoPhaseRef.current = "recording";
    }
    if (memoPhaseRef.current !== "recording") {
      return;
    }

    memoPhaseRef.current = "stopping";
    clearMemoTimers();

    try {
      const { articleId, paragraphId } = resolveContext();
      if (!articleId) {
        if (mountedRef.current) {
          setStatusMessage("请先打开文章");
        }
        return;
      }
      await stopVoiceMemoAndFlag({
        articleId,
        paragraphId,
        trackHint: "both",
      });
      if (mountedRef.current) {
        setStatusMessage("语音笔记已保存");
      }
    } finally {
      if (mountedRef.current) {
        setCountdownSec(10);
      }
      memoPhaseRef.current = "idle";
      cancelPendingStartRef.current = false;
      permissionDialogFallbackRef.current = false;
    }
  }, [clearMemoTimers, resolveContext, stopVoiceMemoAndFlag]);

  finishRecordingMemoRef.current = finishRecordingMemo;

  const beginRecordingMemo = useCallback(
    async (triggerMode: "hold" | "click") => {
      const { articleId } = resolveContext();
      if (!articleId) {
        pointerActiveRef.current = false;
        permissionDialogFallbackRef.current = false;
        memoPhaseRef.current = "idle";
        if (mountedRef.current) {
          setStatusMessage("请先打开文章");
        }
        return;
      }

      if (memoPhaseRef.current !== "idle") {
        return;
      }

      clearMemoTimers();
      const sessionId = ++memoSessionIdRef.current;
      memoPhaseRef.current = "starting";
      cancelPendingStartRef.current = false;
      permissionDialogFallbackRef.current = false;
      if (mountedRef.current) {
        setCountdownSec(10);
      }

      let started = false;
      let startError: string | null = null;
      try {
        started = await startVoiceMemo();
      } catch (err) {
        started = false;
        startError =
          err instanceof Error && err.message
            ? err.message
            : "需要麦克风权限才能录制语音笔记";
      }

      if (memoSessionIdRef.current !== sessionId) {
        return;
      }

      if (!started) {
        memoPhaseRef.current = "idle";
        pointerActiveRef.current = false;
        permissionDialogFallbackRef.current = false;
        cancelPendingStartRef.current = false;
        if (mountedRef.current) {
          setStatusMessage(startError ?? "需要麦克风权限才能录制语音笔记");
        }
        return;
      }

      const cancelledBeforeStart =
        !mountedRef.current ||
        cancelPendingStartRef.current ||
        (triggerMode === "hold" &&
          !pointerActiveRef.current &&
          !permissionDialogFallbackRef.current);

      if (cancelledBeforeStart) {
        memoPhaseRef.current = "recording";
        await finishRecordingMemo();
        return;
      }

      memoPhaseRef.current = "recording";
      if (mountedRef.current) {
        setStatusMessage("正在录音，再次点击结束...");
      }
      countdownIntervalRef.current = setInterval(() => {
        if (mountedRef.current) {
          setCountdownSec((prev) => Math.max(0, prev - 1));
        }
      }, 1000);

      autoStopTimeoutRef.current = setTimeout(() => {
        pointerActiveRef.current = false;
        void finishRecordingMemo();
      }, 10_000);
    },
    [clearMemoTimers, finishRecordingMemo, resolveContext, startVoiceMemo]
  );

  const handleMemoPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    clearIgnoreClickResetTimer();
    ignoreNextClickRef.current = false;

    const storeRecording = useAppStore.getState().isRecordingMemo;
    if (!storeRecording && memoPhaseRef.current === "recording") {
      memoPhaseRef.current = "idle";
      clearMemoTimers();
    }

    if (
      storeRecording ||
      memoPhaseRef.current === "recording" ||
      memoPhaseRef.current === "starting"
    ) {
      ignoreNextClickRef.current = true;
      if (memoPhaseRef.current === "idle" && storeRecording) {
        memoPhaseRef.current = "recording";
      }
      void finishRecordingMemo();
      return;
    }
    if (memoPhaseRef.current !== "idle") return;
    pointerActiveRef.current = true;
    void beginRecordingMemo("hold");
  };

  const handleMemoPointerUp = () => {
    if (ignoreNextClickRef.current) {
      scheduleIgnoreClickReset();
    }
    if (!pointerActiveRef.current) return;
    pointerActiveRef.current = false;
    ignoreNextClickRef.current = true;
    scheduleIgnoreClickReset();
    void finishRecordingMemo();
  };

  // On Android, the RECORD_AUDIO system permission dialog fires pointerCancel while starting:
  // convert to tap-to-stop instead of aborting the recording right after user grants permission!
  const handleMemoPointerCancel = () => {
    if (memoPhaseRef.current === "starting") {
      pointerActiveRef.current = false;
      permissionDialogFallbackRef.current = true;
      return;
    }
    handleMemoPointerUp();
  };

  const handleMemoClick = () => {
    if (ignoreNextClickRef.current) {
      clearIgnoreClickResetTimer();
      ignoreNextClickRef.current = false;
      return;
    }
    const storeRecording = useAppStore.getState().isRecordingMemo;
    if (!storeRecording && memoPhaseRef.current === "recording") {
      memoPhaseRef.current = "idle";
      clearMemoTimers();
    }
    if (!storeRecording && memoPhaseRef.current === "idle") {
      void beginRecordingMemo("click");
    } else if (
      storeRecording ||
      memoPhaseRef.current === "recording" ||
      memoPhaseRef.current === "starting"
    ) {
      if (memoPhaseRef.current === "idle" && storeRecording) {
        memoPhaseRef.current = "recording";
      }
      void finishRecordingMemo();
    }
  };

  // Audio player helpers for mode="audio-player"
  const playingArticle =
    articles.find((a) => a.id === audioState.articleId) ?? null;
  const targetArticleId =
    audioState.articleId ?? activeBundle?.articleId ?? articles[0]?.id ?? null;
  const durationSec = Math.max(
    1,
    audioState.durationSec ||
      activeBundle?.audioTrack?.durationSec ||
      playingArticle?.audio_duration_sec ||
      45
  );
  const currentPos = Math.min(durationSec, Math.max(0, audioState.positionSec));

  const handlePrimaryPlayPause = () => {
    if (audioState.articleId) {
      if (audioState.isPlaying) {
        void pauseAudio();
      } else {
        void resumeAudio();
      }
      return;
    }
    if (targetArticleId) {
      const firstPid = activeBundle?.paragraphs[0]?.pid ?? "p1";
      const startSec = activeBundle?.paragraphs[0]?.audioStartSec ?? 0;
      void playArticleParagraph(targetArticleId, firstPid, startSec);
    }
  };

  const handleCycleSpeed = () => {
    void setPlaybackRate(nextPlaybackSpeed(playbackRate));
  };

  const handleCloseAudioPlayer = () => {
    if (audioState.isPlaying) {
      void pauseAudio();
    }
    onClose?.();
  };

  if (mode === "audio-player") {
    return (
      <div
        hidden={hidden}
        aria-hidden={hidden || undefined}
        className={`fixed left-0 right-0 z-30 px-3 pointer-events-none ${bottomOffsetClass}${
          hidden ? " hidden" : ""
        }`}
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        data-testid="commute-hotzone"
      >
        <div className="max-w-[680px] mx-auto space-y-1.5 pointer-events-auto">
          {ttsNotice && (
            <div
              role="status"
              data-testid="hotzone-tts-notice"
              className="mx-auto max-w-full px-3 py-1.5 rounded-xl bg-[var(--highlight-bg)] border border-[var(--highlight-border)] text-[var(--highlight-ink)] text-xs shadow-[var(--shadow-sm)] flex items-center justify-between gap-2"
            >
              <span>{ttsNotice}</span>
              <button
                type="button"
                onClick={clearTtsNotice}
                aria-label="关闭语音提示"
                className="p-0.5 rounded hover:bg-[var(--bg-surface)]/50 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {statusMessage && (
            <div
              className="mx-auto w-fit max-w-full px-3 py-1 rounded-full bg-[var(--text-primary)] text-[var(--text-inverse)] text-xs shadow-[var(--shadow-sm)] flex items-center gap-2"
              data-testid="hotzone-feedback"
            >
              <span>{statusMessage}</span>
              <button
                type="button"
                onClick={() => setStatusMessage(null)}
                aria-label="关闭提示"
                className="opacity-75 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <div
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur shadow-[var(--shadow-sheet)] overflow-hidden"
            data-testid="floating-audio-player"
          >
            {/* Slim top scrubber */}
            <div className="px-3 pt-1.5">
              <input
                type="range"
                min={0}
                max={durationSec}
                step={1}
                value={Math.floor(currentPos)}
                onChange={(e) => void seekAudio(Number(e.target.value))}
                aria-label="音频进度条"
                className="w-full h-1 accent-[var(--accent)] cursor-pointer block"
              />
            </div>

            {/* Touch-safe >=44px compact control bar */}
            <div className="min-h-[56px] px-2 sm:px-3 py-1 flex items-center justify-between gap-1">
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => void seekAudio(Math.max(0, currentPos - 10))}
                  aria-label="后退10秒"
                  className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handlePrimaryPlayPause}
                  aria-label={audioState.isPlaying ? "暂停播放" : "开始播放"}
                  data-testid="reader-play-pause-btn"
                  className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-white transition-colors cursor-pointer"
                >
                  {audioState.isPlaying ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void seekAudio(Math.min(durationSec, currentPos + 10))
                  }
                  aria-label="前进10秒"
                  className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </div>

              <div className="min-w-0 flex-1 flex items-center justify-center gap-1.5">
                {onOpenReader ? (
                  <button
                    type="button"
                    onClick={onOpenReader}
                    className="min-h-[44px] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--accent)] truncate max-w-[140px] cursor-pointer"
                  >
                    正在播放 · 返回正文
                  </button>
                ) : (
                  <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                    {formatTimeSec(currentPos)} / {formatTimeSec(durationSec)}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCycleSpeed}
                  data-testid="hotzone-speed-btn"
                  aria-label="切换语速"
                  title="切换朗读语速"
                  className="min-w-[44px] min-h-[44px] px-2 rounded-full text-[11px] font-medium tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  {formatSpeedLabel(playbackRate)}
                </button>

                <button
                  type="button"
                  onClick={() => void handleOneTapFlag()}
                  data-testid="hotzone-flag-btn"
                  aria-label="收藏标记"
                  title="收藏此处"
                  className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[var(--highlight-ink)] hover:bg-[var(--highlight-bg)] transition-colors cursor-pointer"
                >
                  <Flag className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onPointerDown={handleMemoPointerDown}
                  onPointerUp={handleMemoPointerUp}
                  onPointerCancel={handleMemoPointerCancel}
                  onClick={handleMemoClick}
                  data-testid="hotzone-memo-btn"
                  aria-label={
                    isRecordingMemo
                      ? `松开结束 (${countdownSec}s)`
                      : "语音笔记"
                  }
                  aria-pressed={isRecordingMemo}
                  title="语音笔记"
                  className={`min-h-[44px] rounded-full flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                    isRecordingMemo
                      ? "px-3 bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]"
                      : "w-11 min-w-[44px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                  }`}
                >
                  {isRecordingMemo ? (
                    <>
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span className="text-xs font-medium tabular-nums">
                        {countdownSec}s
                      </span>
                    </>
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>

                {onOpenBlindCommute && (
                  <button
                    type="button"
                    onClick={onOpenBlindCommute}
                    data-testid="hotzone-blind-mode-btn"
                    aria-label="进入盲听通勤模式"
                    title="盲听大按键模式"
                    className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                  >
                    <Maximize2 className="w-4 h-4" />
                  </button>
                )}

                {onClose && (
                  <button
                    type="button"
                    onClick={handleCloseAudioPlayer}
                    aria-label="关闭播放器"
                    className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      hidden={hidden}
      aria-hidden={hidden || undefined}
      className={`fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur px-4 py-2.5 shadow-[var(--shadow-sheet)]${
        hidden ? " hidden" : ""
      }`}
      style={{ paddingBottom: "calc(0.625rem + env(safe-area-inset-bottom))" }}
      data-testid="commute-hotzone"
    >
      <div className="max-w-[680px] mx-auto space-y-1.5">
        {statusMessage && (
          <div
            className="text-center text-xs text-[var(--accent)]"
            data-testid="hotzone-feedback"
          >
            {statusMessage}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void handleOneTapFlag()}
            data-testid="hotzone-flag-btn"
            className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-[var(--highlight-bg)] hover:opacity-90 border border-[var(--highlight-border)] text-[var(--highlight-ink)] text-xs font-medium transition-opacity cursor-pointer"
          >
            <Flag className="w-4 h-4 shrink-0" />
            <span>收藏标记</span>
          </button>

          <button
            type="button"
            onPointerDown={handleMemoPointerDown}
            onPointerUp={handleMemoPointerUp}
            onPointerCancel={handleMemoPointerCancel}
            onClick={handleMemoClick}
            data-testid="hotzone-memo-btn"
            aria-pressed={isRecordingMemo}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
              isRecordingMemo
                ? "bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]"
                : "bg-[var(--accent-soft)] hover:opacity-90 border-[var(--accent-border)] text-[var(--accent)]"
            }`}
          >
            {isRecordingMemo ? (
              <>
                <Square className="w-3.5 h-3.5 shrink-0 fill-current" />
                <span>松开结束 ({countdownSec}s)</span>
              </>
            ) : (
              <>
                <Mic className="w-4 h-4 shrink-0" />
                <span>语音笔记</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
