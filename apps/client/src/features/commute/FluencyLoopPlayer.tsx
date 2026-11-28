import {
  Headphones,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "@/store/useAppStore";
import {
  formatDomainZh,
  formatLangZh,
  formatReadStatusZh,
  formatTimeSec,
} from "./commuteLabels";

export interface FluencyLoopPlayerProps {
  onOpenArticle?: (articleId: string) => void;
}

const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5] as const;

function nextPlaybackSpeed(current: number): number {
  const idx = SPEED_PRESETS.findIndex((r) => Math.abs(r - current) < 0.05);
  return SPEED_PRESETS[(idx + 1) % SPEED_PRESETS.length];
}

function formatSpeedLabel(rate: number): string {
  return `${rate}x`;
}

export function FluencyLoopPlayer({
  onOpenArticle,
}: FluencyLoopPlayerProps = {}) {
  const articles = useAppStore((s) => s.articles);
  const cachedAudioIds = useAppStore((s) => s.cachedAudioIds);
  const audioState = useAppStore((s) => s.audioState);
  const playbackRate = useAppStore((s) => s.playbackRate);
  const ttsNotice = useAppStore((s) => s.ttsNotice);
  const clearTtsNotice = useAppStore((s) => s.clearTtsNotice);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
  const setPlaybackRate = useAppStore((s) => s.setPlaybackRate);
  const setArticleReadStatus = useAppStore((s) => s.setArticleReadStatus);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

  const loopArticles = articles.filter(
    (a) => a.read_status === "fluency_loop" && a.funnel_stage !== "COLD_ARCHIVE"
  );
  const promotableArticles = articles.filter(
    (a) => a.read_status !== "fluency_loop" && a.funnel_stage !== "COLD_ARCHIVE"
  );

  const currentIdx = loopArticles.findIndex(
    (a) => a.id === audioState.articleId
  );
  const activeTrack =
    currentIdx >= 0 ? loopArticles[currentIdx] : loopArticles[0] ?? null;

  const isPlayingActiveTrack =
    Boolean(activeTrack) &&
    audioState.articleId === activeTrack?.id &&
    audioState.isPlaying;

  const activeTrackOfflineAudio = Boolean(
    activeTrack && cachedAudioIds[activeTrack.id]
  );

  const durationSec = Math.max(
    1,
    activeTrack?.audio_duration_sec ?? audioState.durationSec ?? 36
  );
  const currentPos =
    activeTrack && audioState.articleId === activeTrack.id
      ? audioState.positionSec
      : 0;

  const handleTogglePlay = () => {
    if (!activeTrack) return;
    if (audioState.articleId === activeTrack.id) {
      if (audioState.isPlaying) {
        void pauseAudio();
      } else {
        void resumeAudio();
      }
    } else {
      void playArticleParagraph(activeTrack.id, "p1", 0);
    }
  };

  const handleStepTrack = (delta: number) => {
    if (loopArticles.length === 0) return;
    const base = currentIdx >= 0 ? currentIdx : 0;
    const nextIdx =
      (base + delta + loopArticles.length) % loopArticles.length;
    const nextArt = loopArticles[nextIdx];
    if (nextArt) {
      void playArticleParagraph(nextArt.id, "p1", 0);
    }
  };

  const handleCycleSpeed = () => {
    void setPlaybackRate(nextPlaybackSpeed(playbackRate));
  };

  const handleOpenArticle = async (articleId: string) => {
    await selectArticle(articleId);
    if (onOpenArticle) {
      onOpenArticle(articleId);
    } else {
      setCommuteSubView("reader");
    }
  };

  return (
    <div className="space-y-6 pb-12" data-testid="fluency-loop-player">
      {ttsNotice && (
        <div
          role="status"
          data-testid="fluency-tts-notice"
          className="rounded-xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--highlight-ink)]"
        >
          <span>{ttsNotice}</span>
          <button
            type="button"
            onClick={clearTtsNotice}
            aria-label="关闭语音提示"
            className="p-1 rounded-md hover:bg-[var(--bg-surface)]/50 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Podcast-Style Now Playing Card */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
            <Headphones className="w-4 h-4 text-[var(--accent)]" />
            <span>精听播放列表</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCycleSpeed}
              data-testid="fluency-speed-btn"
              aria-label="切换语速"
              className="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] text-[11px] font-medium tabular-nums transition-colors cursor-pointer"
            >
              {formatSpeedLabel(playbackRate)}
            </button>
            {activeTrack && (
              <span
                data-testid="fluency-active-audio-badge"
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                  activeTrackOfflineAudio
                    ? "bg-[var(--success-soft)] text-[var(--success)]"
                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                }`}
              >
                {activeTrackOfflineAudio ? "已离线原声" : "在线/语音合成"}
              </span>
            )}
          </div>
        </div>

        {activeTrack ? (
          <div className="space-y-4">
            <div
              className="space-y-1 cursor-pointer"
              onClick={() => void handleOpenArticle(activeTrack.id)}
            >
              <div className="text-xs text-[var(--text-tertiary)]">
                {formatLangZh(activeTrack.lang)} ·{" "}
                {formatDomainZh(activeTrack.domain)}
              </div>
              <div className="text-[17px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] leading-snug transition-colors">
                {activeTrack.title}
              </div>
            </div>

            <div className="space-y-1.5">
              <input
                type="range"
                min={0}
                max={durationSec}
                step={1}
                value={Math.min(durationSec, Math.floor(currentPos))}
                onChange={(e) => void seekAudio(Number(e.target.value))}
                aria-label="听读播放进度"
                className="w-full h-1.5 accent-[var(--accent)] cursor-pointer"
              />
              <div className="flex justify-between text-xs text-[var(--text-tertiary)] tabular-nums">
                <span>{formatTimeSec(currentPos)}</span>
                <span>{formatTimeSec(durationSec)}</span>
              </div>
            </div>

            <div className="flex items-center justify-center gap-4 pt-1">
              <button
                type="button"
                onClick={() => handleStepTrack(-1)}
                aria-label="上一篇"
                className="w-10 h-10 rounded-full flex items-center justify-center bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleTogglePlay}
                data-testid="fluency-play-pause-btn"
                className="h-11 px-6 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium inline-flex items-center gap-2 text-sm transition-colors cursor-pointer"
              >
                {isPlayingActiveTrack ? (
                  <>
                    <Pause className="w-4 h-4" />
                    暂停
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    播放
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleStepTrack(1)}
                aria-label="下一篇"
                className="w-10 h-10 rounded-full flex items-center justify-center bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="text-sm text-[var(--text-secondary)] py-6 text-center">
            听单里还没有文章，从下方添加一篇吧。
          </div>
        )}
      </section>

      {/* Playlist Rows */}
      <section className="space-y-2">
        <h3 className="text-xs font-medium text-[var(--text-tertiary)] px-1">
          播放列表 ({loopArticles.length})
        </h3>

        <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          {loopArticles.map((art) => {
            const isCurrent = audioState.articleId === art.id;
            const hasOfflineAudio = Boolean(cachedAudioIds[art.id]);
            return (
              <div
                key={art.id}
                data-testid={`fluency-item-${art.id}`}
                className={`px-4 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                  isCurrent ? "bg-[var(--accent-soft)]/60" : ""
                }`}
              >
                <div
                  className="min-w-0 flex-1 cursor-pointer"
                  onClick={() => void handleOpenArticle(art.id)}
                >
                  <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)] tabular-nums">
                    <span>{formatLangZh(art.lang)}</span>
                    <span>·</span>
                    <span
                      data-testid={`fluency-audio-badge-${art.id}`}
                      className={
                        hasOfflineAudio ? "text-[var(--success)] font-medium" : ""
                      }
                    >
                      {hasOfflineAudio ? "已离线原声" : "在线/语音合成"}
                    </span>
                    {art.audio_duration_sec && (
                      <span>· {formatTimeSec(art.audio_duration_sec)}</span>
                    )}
                  </div>
                  <div className="text-sm font-medium text-[var(--text-primary)] truncate mt-0.5">
                    {art.title}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void playArticleParagraph(art.id, "p1", 0)}
                    aria-label={`播放 ${art.title}`}
                    className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void setArticleReadStatus(art.id, "completed")
                    }
                    aria-label={`移出听单 ${art.title}`}
                    data-testid={`remove-fluency-${art.id}`}
                    className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Add Articles to Playlist */}
      {promotableArticles.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-medium text-[var(--text-tertiary)] px-1">
            添加文章到听单
          </h3>
          <div className="divide-y divide-[var(--border-subtle)]">
            {promotableArticles.map((art) => (
              <div
                key={art.id}
                className="py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                    {art.title}
                  </div>
                  <div className="text-xs text-[var(--text-tertiary)] mt-0.5">
                    {formatLangZh(art.lang)} ·{" "}
                    {formatReadStatusZh(art.read_status)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void setArticleReadStatus(art.id, "fluency_loop")
                  }
                  data-testid={`promote-fluency-${art.id}`}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-xs font-medium text-[var(--text-primary)] shrink-0 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  加入听单
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
