import { useEffect, useMemo, useState } from "react";
import {
  Eye,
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
import {
  isPlaceholderTranslation,
  registerAndroidBackHandler,
} from "@/features/reader";
import { nativeAudioBridge } from "@/lib/nativeAudioBridge";
import {
  resolveSentenceAndParagraphAtSec,
  useAppStore,
} from "@/store/useAppStore";
import { formatTimeSec } from "./commuteLabels";

export interface CommuteBlindModeProps {
  open: boolean;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.85, 1.0, 1.2, 1.4] as const;

export function CommuteBlindMode({ open, onClose }: CommuteBlindModeProps) {
  const articles = useAppStore((s) => s.articles);
  const bundlesById = useAppStore((s) => s.bundlesById);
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
  const flagMoment = useAppStore((s) => s.flagMoment);
  const startVoiceMemo = useAppStore((s) => s.startVoiceMemo);
  const stopVoiceMemoAndFlag = useAppStore((s) => s.stopVoiceMemoAndFlag);

  const [chapter, setChapter] = useState<"primer" | "narration">("narration");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [peeking, setPeeking] = useState(false);

  const currentArticle =
    articles.find((a) => a.id === (audioState.articleId ?? activeArticleId)) ??
    articles[0] ??
    null;

  const effectiveBundle =
    (currentArticle && bundlesById[currentArticle.id]) || activeBundle || null;

  // Register on LIFO Android hardware/edge-swipe back stack while open
  useEffect(() => {
    if (!open) return;
    return registerAndroidBackHandler(() => {
      onClose();
      return true;
    });
  }, [open, onClose]);

  // Reset peek when closing
  useEffect(() => {
    if (!open) {
      setPeeking(false);
    }
  }, [open]);

  // Register MediaSession lockscreen metadata when available
  useEffect(() => {
    if (
      !open ||
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator)
    ) {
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
        void seekAudio(
          Math.max(0, useAppStore.getState().audioState.positionSec - 10)
        )
      );
      ms.setActionHandler("seekforward", () => {
        const s = useAppStore.getState().audioState;
        void seekAudio(Math.min(s.durationSec || 60, s.positionSec + 10));
      });
    } catch {
      // Ignore browsers without full MediaSession action support
    }
  }, [open, currentArticle, chapter, pauseAudio, resumeAudio, seekAudio]);

  const activeSentence = useMemo(() => {
    if (!effectiveBundle || effectiveBundle.paragraphs.length === 0) return null;
    if (audioState.currentSentenceId) {
      for (const p of effectiveBundle.paragraphs) {
        const hit = p.sentences.find(
          (s) => s.sid === audioState.currentSentenceId
        );
        if (hit) return hit;
      }
    }
    const resolved = resolveSentenceAndParagraphAtSec(
      effectiveBundle,
      audioState.positionSec,
      audioState.paragraphId ?? "p1"
    );
    for (const p of effectiveBundle.paragraphs) {
      if (resolved.sentenceId) {
        const hit = p.sentences.find((s) => s.sid === resolved.sentenceId);
        if (hit) return hit;
      }
    }
    return effectiveBundle.paragraphs[0]?.sentences[0] ?? null;
  }, [
    effectiveBundle,
    audioState.currentSentenceId,
    audioState.positionSec,
    audioState.paragraphId,
  ]);

  if (!open) return null;

  const durationSec = Math.max(
    1,
    audioState.durationSec ||
      effectiveBundle?.audioTrack?.durationSec ||
      currentArticle?.audio_duration_sec ||
      120
  );
  const currentPos = Math.min(durationSec, Math.max(0, audioState.positionSec));
  const primerChapter = effectiveBundle?.audioChapters?.find(
    (c) => c.kind === "primer"
  );
  const primerSummaryText =
    effectiveBundle?.preReadingPrimer?.schemaContextZh ||
    effectiveBundle?.articleOverview?.summaryZh ||
    effectiveBundle?.executivePulse.coreThesis ||
    "";
  const hasPrimer = Boolean(
    primerChapter ||
      effectiveBundle?.preReadingPrimer?.primerTranscriptZh ||
      effectiveBundle?.preReadingPrimer?.schemaContextZh
  );

  const flashFeedback = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => {
      setFeedback((curr) => (curr === msg ? null : curr));
    }, 3500);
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

  // Switch chapter calmly without hijacking active narration with overlapping TTS
  const handleSwitchChapter = async (next: "primer" | "narration") => {
    setChapter(next);
    await nativeAudioBridge.triggerHapticFlagFeedback();
    if (next === "primer") {
      if (primerChapter && currentArticle) {
        flashFeedback("已切换至导听章节");
        await playArticleParagraph(
          currentArticle.id,
          "p1",
          primerChapter.startSec
        );
      } else {
        flashFeedback("已展示本篇导听要点");
      }
    } else if (currentArticle) {
      flashFeedback("已切换至正文朗读");
      await playArticleParagraph(currentArticle.id, "p1", 0);
    }
  };

  const handleBlindFlag = async () => {
    const aid = audioState.articleId ?? activeArticleId ?? currentArticle?.id;
    if (!aid) return;
    await flagMoment({
      articleId: aid,
      paragraphId: audioState.paragraphId ?? "p1",
      sentenceId: activeSentence?.sid ?? null,
      selectedText: activeSentence?.rawText.slice(0, 140) ?? null,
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
        sentenceId: activeSentence?.sid ?? null,
        selectedText: activeSentence?.rawText.slice(0, 140) ?? null,
        trackHint: "both",
      });
      flashFeedback("语音备忘已保存");
    }
  };

  const handleCycleRate = async () => {
    const idx = SPEED_OPTIONS.findIndex(
      (r) => Math.abs(r - playbackRate) < 0.05
    );
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    await setPlaybackRate(next);
    flashFeedback(`语速已切换至 ${next}x`);
  };

  const hasPeekTranslation =
    activeSentence && !isPlaceholderTranslation(activeSentence.zhTranslation);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="通勤盲听模式"
      data-testid="commute-blind-mode"
      className="fixed inset-0 z-[70] bg-[#121316] text-[#F1EFE9] flex flex-col justify-between safe-top safe-bottom px-6 py-5 select-none"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#8EAEEF]">
          <Headphones className="w-4 h-4" />
          <span>盲听通勤模式</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCycleRate()}
            data-testid="blind-speed-btn"
            className="h-11 px-3.5 rounded-full bg-white/10 hover:bg-white/15 text-xs font-semibold tabular-nums text-[#F1EFE9] cursor-pointer"
          >
            {playbackRate}x
          </button>
          <button
            type="button"
            data-back-close=""
            aria-label="退出盲听模式"
            data-testid="blind-close-btn"
            onClick={onClose}
            className="w-11 h-11 rounded-full inline-flex items-center justify-center bg-white/10 hover:bg-white/15 text-[#B4B0A8] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center Track Info + Press-and-Hold Peek Zone + Oversized Transport */}
      <div className="max-w-md w-full mx-auto flex flex-col items-center text-center space-y-5 my-auto">
        {hasPrimer && (
          <div className="inline-flex items-center gap-1 p-1 rounded-full bg-white/8 border border-white/10">
            <button
              type="button"
              data-testid="blind-chapter-primer"
              onClick={() => void handleSwitchChapter("primer")}
              className={`px-4 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                chapter === "primer"
                  ? "bg-white/15 text-white"
                  : "text-[#A7A39B]"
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
                  ? "bg-white/15 text-white"
                  : "text-[#A7A39B]"
              }`}
            >
              正文朗读
            </button>
          </div>
        )}

        <div className="space-y-1.5 px-2">
          <h2
            style={{ fontFamily: "var(--font-serif)" }}
            className="text-lg sm:text-xl font-bold leading-snug text-[#F1EFE9] line-clamp-2"
          >
            {currentArticle?.title ?? "今日精读音频"}
          </h2>
          <p className="text-sm tabular-nums text-[#9B978E]">
            {formatTimeSec(currentPos)} / {formatTimeSec(durationSec)}
          </p>
        </div>

        {/* Press-and-Hold Peek Current Sentence Zone ("按住偷看本句") */}
        <div
          role="button"
          tabIndex={0}
          data-testid="blind-peek-hold-zone"
          aria-label="按住偷看本句"
          onPointerDown={() => setPeeking(true)}
          onPointerUp={() => setPeeking(false)}
          onPointerLeave={() => setPeeking(false)}
          onPointerCancel={() => setPeeking(false)}
          onTouchStart={() => setPeeking(true)}
          onTouchEnd={() => setPeeking(false)}
          onTouchCancel={() => setPeeking(false)}
          onKeyDown={(e) => {
            if (e.key === " " || e.key === "Enter") {
              e.preventDefault();
              setPeeking(true);
            }
          }}
          onKeyUp={(e) => {
            if (e.key === " " || e.key === "Enter") {
              setPeeking(false);
            }
          }}
          className={`w-full min-h-[112px] rounded-2xl border px-4 py-4 flex flex-col items-center justify-center transition-colors cursor-pointer touch-none ${
            peeking
              ? "bg-[#1C1E24] border-[#8EAEEF]/50 text-left items-start"
              : "bg-white/[0.04] border-white/10 hover:bg-white/[0.07]"
          }`}
        >
          {peeking ? (
            <div
              data-testid="blind-peek-sentence"
              className="w-full space-y-2 text-left"
            >
              {chapter === "primer" && primerSummaryText ? (
                <p className="text-sm leading-relaxed text-[#E6E4DF]">
                  {primerSummaryText}
                </p>
              ) : activeSentence ? (
                <>
                  <p
                    style={{ fontFamily: "var(--font-serif)" }}
                    className="text-[15px] leading-relaxed text-white"
                  >
                    {activeSentence.rawText}
                  </p>
                  {hasPeekTranslation && (
                    <p className="text-xs leading-relaxed text-[#B4B0A8]">
                      {activeSentence.zhTranslation}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-xs text-[#9B978E]">当前暂无可预览句子</p>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-[#8E8A82]">
              <Eye className="w-4 h-4" />
              <span className="text-xs font-medium">按住偷看本句</span>
              {chapter === "primer" && primerSummaryText && (
                <span className="text-[11px] text-[#7A766F] line-clamp-1 max-w-[260px]">
                  {primerSummaryText}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Oversized 84px Center Play/Pause + 64px Seek Controls */}
        <div className="flex items-center justify-center gap-7">
          <button
            type="button"
            aria-label="后退 10 秒"
            onClick={() => void seekAudio(Math.max(0, currentPos - 10))}
            className="w-16 h-16 rounded-full bg-white/10 border border-white/10 flex flex-col items-center justify-center text-[#F1EFE9] active:scale-95 transition-transform cursor-pointer"
          >
            <RotateCcw className="w-6 h-6" />
            <span className="text-[10px] font-medium mt-0.5">-10s</span>
          </button>

          <button
            type="button"
            data-testid="blind-play-pause-btn"
            aria-label={audioState.isPlaying ? "暂停" : "播放"}
            onClick={() => void handleTogglePlay()}
            className="w-[84px] h-[84px] rounded-full bg-[#3A68C8] hover:bg-[#4B79D9] text-white shadow-lg flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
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
            onClick={() =>
              void seekAudio(Math.min(durationSec, currentPos + 10))
            }
            className="w-16 h-16 rounded-full bg-white/10 border border-white/10 flex flex-col items-center justify-center text-[#F1EFE9] active:scale-95 transition-transform cursor-pointer"
          >
            <RotateCw className="w-6 h-6" />
            <span className="text-[10px] font-medium mt-0.5">+10s</span>
          </button>
        </div>

        {feedback && (
          <div
            role="status"
            data-testid="blind-mode-feedback"
            className="px-4 py-1.5 rounded-full bg-white/15 text-white text-xs font-medium"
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
          className="h-[76px] rounded-2xl border border-amber-400/30 bg-amber-500/15 text-amber-200 flex flex-col items-center justify-center gap-1 font-semibold text-sm active:scale-[0.98] transition-transform cursor-pointer"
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
              ? "bg-rose-500/20 border-rose-400/40 text-rose-200"
              : "bg-blue-500/15 border-blue-400/30 text-blue-200"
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
