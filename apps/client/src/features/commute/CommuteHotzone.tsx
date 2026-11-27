import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Flag, Mic, Square } from "lucide-react";
import { useAppStore } from "@/store/useAppStore";

export interface CommuteHotzoneProps {
  hidden?: boolean;
}

export function CommuteHotzone({ hidden = false }: CommuteHotzoneProps = {}) {
  const audioState = useAppStore((s) => s.audioState);
  const isRecordingMemo = useAppStore((s) => s.isRecordingMemo);
  const flagMoment = useAppStore((s) => s.flagMoment);
  const startVoiceMemo = useAppStore((s) => s.startVoiceMemo);
  const stopVoiceMemoAndFlag = useAppStore((s) => s.stopVoiceMemoAndFlag);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [countdownSec, setCountdownSec] = useState<number>(10);

  const mountedRef = useRef(true);
  const pointerActiveRef = useRef(false);
  const ignoreNextClickRef = useRef(false);
  const ignoreClickResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const memoSessionIdRef = useRef(0);
  const memoPhaseRef = useRef<"idle" | "starting" | "recording" | "stopping">("idle");
  const cancelPendingStartRef = useRef(false);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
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
      clearMemoTimers();
      setCountdownSec(10);
    }
  }, [isRecordingMemo, clearMemoTimers]);

  useEffect(() => {
    mountedRef.current = true;
    if (useAppStore.getState().isRecordingMemo && memoPhaseRef.current === "idle") {
      memoPhaseRef.current = "recording";
    }
    return () => {
      mountedRef.current = false;
      clearMemoTimers();
      clearIgnoreClickResetTimer();
      ignoreNextClickRef.current = false;
      pointerActiveRef.current = false;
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
      setStatusMessage("当前无可插旗文章");
      return;
    }
    await flagMoment({
      articleId,
      paragraphId,
      audioSec: audioState.positionSec,
      trackHint: "both",
    });
    setStatusMessage(`已插旗 (${paragraphId} · ${Math.round(audioState.positionSec)}s)`);
  };

  const finishRecordingMemo = useCallback(async () => {
    if (memoPhaseRef.current === "starting") {
      cancelPendingStartRef.current = true;
      return;
    }
    if (memoPhaseRef.current === "idle" && useAppStore.getState().isRecordingMemo) {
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
          setStatusMessage("当前无可插旗文章");
        }
        return;
      }
      await stopVoiceMemoAndFlag({
        articleId,
        paragraphId,
        trackHint: "both",
      });
      if (mountedRef.current) {
        setStatusMessage("10秒语音备忘已锚定入队列");
      }
    } finally {
      if (mountedRef.current) {
        setCountdownSec(10);
      }
      memoPhaseRef.current = "idle";
      cancelPendingStartRef.current = false;
    }
  }, [clearMemoTimers, resolveContext, stopVoiceMemoAndFlag]);

  finishRecordingMemoRef.current = finishRecordingMemo;

  const beginRecordingMemo = useCallback(
    async (mode: "hold" | "click") => {
      const { articleId } = resolveContext();
      if (!articleId) {
        pointerActiveRef.current = false;
        memoPhaseRef.current = "idle";
        if (mountedRef.current) {
          setStatusMessage("当前无可插旗文章");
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
      if (mountedRef.current) {
        setCountdownSec(10);
      }

      let started = false;
      try {
        started = await startVoiceMemo();
      } catch {
        started = false;
      }

      if (memoSessionIdRef.current !== sessionId) {
        return;
      }

      if (!started) {
        memoPhaseRef.current = "idle";
        pointerActiveRef.current = false;
        cancelPendingStartRef.current = false;
        return;
      }

      const cancelledBeforeStart =
        !mountedRef.current ||
        cancelPendingStartRef.current ||
        (mode === "hold" && !pointerActiveRef.current);

      if (cancelledBeforeStart) {
        memoPhaseRef.current = "recording";
        await finishRecordingMemo();
        return;
      }

      memoPhaseRef.current = "recording";
      if (mountedRef.current) {
        setStatusMessage("正在录制语音备忘...");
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

  return (
    <div
      hidden={hidden}
      aria-hidden={hidden || undefined}
      className={`fixed bottom-0 left-0 right-0 z-30 border-t border-slate-800 bg-slate-950/95 backdrop-blur px-3 py-2.5${
        hidden ? " hidden" : ""
      }`}
      data-testid="commute-hotzone"
    >
      <div className="max-w-lg mx-auto space-y-1.5">
        {statusMessage && (
          <div
            className="text-center text-[11px] font-mono text-sky-300"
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
            className="flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 active:scale-[0.98] border border-amber-400/50 text-amber-200 text-xs font-semibold transition-all"
          >
            <Flag className="w-4 h-4 shrink-0" />
            <span>🚩 1秒插旗</span>
          </button>

          <button
            type="button"
            onPointerDown={handleMemoPointerDown}
            onPointerUp={handleMemoPointerUp}
            onPointerCancel={handleMemoPointerUp}
            onClick={handleMemoClick}
            data-testid="hotzone-memo-btn"
            aria-pressed={isRecordingMemo}
            className={`flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl border text-xs font-semibold transition-all active:scale-[0.98] ${
              isRecordingMemo
                ? "bg-rose-500/30 border-rose-400 text-rose-100 animate-pulse"
                : "bg-sky-500/20 hover:bg-sky-500/30 border-sky-400/50 text-sky-200"
            }`}
          >
            {isRecordingMemo ? (
              <>
                <Square className="w-4 h-4 shrink-0" />
                <span>松开/点击结束 ({countdownSec}s)</span>
              </>
            ) : (
              <>
                <Mic className="w-4 h-4 shrink-0" />
                <span>🎙️ 按住说10秒备忘</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
