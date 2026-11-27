import {
  Headphones,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Trash2,
} from "lucide-react";
import { useAppStore } from "@/store/useAppStore";

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function FluencyLoopPlayer() {
  const articles = useAppStore((s) => s.articles);
  const audioState = useAppStore((s) => s.audioState);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const pauseAudio = useAppStore((s) => s.pauseAudio);
  const resumeAudio = useAppStore((s) => s.resumeAudio);
  const seekAudio = useAppStore((s) => s.seekAudio);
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

  return (
    <div className="space-y-4 pb-28" data-testid="fluency-loop-player">
      {/* Player Deck */}
      <section className="rounded-2xl border border-violet-500/40 bg-gradient-to-br from-violet-950/40 via-slate-900 to-slate-950 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-mono text-violet-300">
            <Headphones className="w-4 h-4" />
            <span>🎧 熟料磨耳朵池 · 0 支架听力流</span>
          </div>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[11px] text-emerald-300">
            <ShieldCheck className="w-3 h-3" />
            7天清理豁免
          </span>
        </div>

        {activeTrack ? (
          <div className="space-y-3">
            <div>
              <div className="text-[11px] font-mono text-slate-400">
                {activeTrack.lang.toUpperCase()} · {activeTrack.domain.toUpperCase()}
              </div>
              <div className="text-sm font-semibold text-slate-100 mt-0.5">
                {activeTrack.title}
              </div>
            </div>

            <div className="space-y-1">
              <input
                type="range"
                min={0}
                max={durationSec}
                step={1}
                value={Math.min(durationSec, Math.floor(currentPos))}
                onChange={(e) => void seekAudio(Number(e.target.value))}
                aria-label="磨耳朵播放进度"
                className="w-full h-1.5 accent-violet-400 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono text-slate-400">
                <span>{formatDuration(currentPos)}</span>
                <span>{formatDuration(durationSec)}</span>
              </div>
            </div>

            <div className="flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => handleStepTrack(-1)}
                aria-label="上一篇熟料"
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleTogglePlay}
                data-testid="fluency-play-pause-btn"
                className="px-5 py-2.5 rounded-xl bg-violet-500 hover:bg-violet-400 text-slate-950 font-semibold inline-flex items-center gap-1.5 text-xs"
              >
                {isPlayingActiveTrack ? (
                  <>
                    <Pause className="w-4 h-4" />
                    暂停磨耳朵
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4" />
                    连续盲听
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleStepTrack(1)}
                aria-label="下一篇熟料"
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="text-xs text-slate-400 py-3 text-center">
            当前磨耳朵池为空，可从下方挑选已读文章加入循环池。
          </div>
        )}
      </section>

      {/* Fluency Pool List */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400 px-1">
          循环队列 ({loopArticles.length})
        </h3>

        {loopArticles.map((art) => {
          const isCurrent = audioState.articleId === art.id;
          return (
            <div
              key={art.id}
              data-testid={`fluency-item-${art.id}`}
              className={`rounded-xl border p-3 flex items-center justify-between gap-2 ${
                isCurrent
                  ? "border-violet-400/60 bg-violet-950/25"
                  : "border-slate-800 bg-slate-900/70"
              }`}
            >
              <div
                className="min-w-0 flex-1 cursor-pointer"
                onClick={() => {
                  void selectArticle(art.id);
                  setCommuteSubView("reader");
                }}
              >
                <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400">
                  <span>{art.lang.toUpperCase()}</span>
                  <span>·</span>
                  <span>7天清理豁免</span>
                  {art.audio_duration_sec && (
                    <span>· {formatDuration(art.audio_duration_sec)}</span>
                  )}
                </div>
                <div className="text-xs font-medium text-slate-100 truncate mt-0.5">
                  {art.title}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void playArticleParagraph(art.id, "p1", 0)}
                  aria-label={`播放 ${art.title}`}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-violet-300"
                >
                  <Play className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void setArticleReadStatus(art.id, "completed")}
                  aria-label={`移出磨耳朵 ${art.title}`}
                  data-testid={`remove-fluency-${art.id}`}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-950/60 text-slate-400 hover:text-rose-300"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </section>

      {/* Promote Completed / Active Articles */}
      {promotableArticles.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400 px-1">
            将已读或熟料文章加入磨耳朵池
          </h3>
          {promotableArticles.map((art) => (
            <div
              key={art.id}
              className="rounded-xl border border-slate-800/80 bg-slate-900/50 px-3 py-2.5 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200 truncate">
                  {art.title}
                </div>
                <div className="text-[10px] font-mono text-slate-400">
                  {art.lang.toUpperCase()} · {art.read_status}
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  void setArticleReadStatus(art.id, "fluency_loop")
                }
                data-testid={`promote-fluency-${art.id}`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-[11px] font-medium text-violet-200 shrink-0"
              >
                <Plus className="w-3 h-3" />
                加入磨耳朵池
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
