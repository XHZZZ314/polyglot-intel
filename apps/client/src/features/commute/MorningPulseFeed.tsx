import { useState } from "react";
import {
  CloudOff,
  HardDrive,
  Pin,
  Play,
  Radio,
  RefreshCw,
  UploadCloud,
  Wifi,
} from "lucide-react";
import type { PulseSummaryZh, StudyArticleRow } from "@polyglot-intel/contracts";
import { useAppStore } from "@/store/useAppStore";

function parsePulseSummary(raw: StudyArticleRow["pulse_summary_zh"]): PulseSummaryZh | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<PulseSummaryZh>;
  if (typeof obj.thesis !== "string") return null;
  return {
    thesis: obj.thesis,
    causal_chain: Array.isArray(obj.causal_chain)
      ? obj.causal_chain.map(String)
      : [],
    worth_reading_reason:
      typeof obj.worth_reading_reason === "string"
        ? obj.worth_reading_reason
        : "",
  };
}

function formatReadStatusLabel(status: StudyArticleRow["read_status"]): string {
  switch (status) {
    case "unread":
      return "未读";
    case "in_progress":
      return "在读";
    case "completed":
      return "已完读";
    case "fluency_loop":
      return "磨耳朵";
  }
}

export function MorningPulseFeed() {
  const articles = useAppStore((s) => s.articles);
  const storageTelemetry = useAppStore((s) => s.storageTelemetry);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const setOfflineSimulated = useAppStore((s) => s.setOfflineSimulated);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const playArticleParagraph = useAppStore((s) => s.playArticleParagraph);
  const syncOfflineMagazine = useAppStore((s) => s.syncOfflineMagazine);
  const flushOutbox = useAppStore((s) => s.flushOutbox);

  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  const activeArticles = articles.filter(
    (a) => a.funnel_stage !== "COLD_ARCHIVE"
  );
  const digests = activeArticles.filter(
    (a) => a.funnel_stage === "MORNING_DIGEST"
  );
  const feedCards = activeArticles.filter(
    (a) => a.funnel_stage === "L1_PULSE" || a.funnel_stage === "L2_BUNDLE"
  );

  const budgetPercent = Math.min(
    100,
    Math.max(
      0,
      Math.round(
        (storageTelemetry.totalMB / Math.max(1, storageTelemetry.budgetMaxMB)) *
          100
      )
    )
  );

  const handleOpenArticle = async (articleId: string) => {
    await selectArticle(articleId);
    setCommuteSubView("reader");
  };

  const handleSync = async () => {
    setIsSyncing(true);
    setSyncNotice(null);
    try {
      await syncOfflineMagazine();
      setSyncNotice("3 天离线弹匣已对账同步");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleFlush = async () => {
    const res = await flushOutbox();
    setSyncNotice(
      res.remainingCount === 0
        ? `已回传 ${res.flushedCount} 条离线交互`
        : `待联网回传 (${res.remainingCount} 条)`
    );
  };

  return (
    <div className="space-y-4 pb-28" data-testid="morning-pulse-feed">
      {/* Offline Magazine Telemetry & Outbox Control Card */}
      <section
        className="rounded-2xl border border-slate-800 bg-slate-900/75 p-3.5 space-y-3"
        aria-label="离线弹匣与队列状态"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-slate-200 font-medium">
            <HardDrive className="w-4 h-4 text-sky-400" />
            <span>
              3天弹匣缓存：{storageTelemetry.totalMB.toFixed(2)} MB /{" "}
              {storageTelemetry.budgetMinMB}–{storageTelemetry.budgetMaxMB} MB
            </span>
          </div>
          <button
            type="button"
            onClick={() => setOfflineSimulated(!isOfflineSimulated)}
            aria-pressed={isOfflineSimulated}
            data-testid="offline-sim-toggle"
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
              isOfflineSimulated
                ? "bg-amber-500/20 border-amber-400/50 text-amber-200"
                : "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
            }`}
          >
            {isOfflineSimulated ? (
              <>
                <CloudOff className="w-3.5 h-3.5" />
                飞行离线模拟
              </>
            ) : (
              <>
                <Wifi className="w-3.5 h-3.5" />
                在线可同步
              </>
            )}
          </button>
        </div>

        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
          <div
            className="h-full bg-sky-400 transition-all"
            style={{ width: `${Math.max(4, budgetPercent)}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSync()}
              disabled={isSyncing}
              data-testid="sync-magazine-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 text-xs font-medium text-sky-200 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`}
              />
              同步 3 天弹匣
            </button>

            <button
              type="button"
              onClick={() => void handleFlush()}
              data-testid="flush-outbox-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200"
            >
              <UploadCloud className="w-3.5 h-3.5 text-amber-300" />
              队列回传 ({pendingOutboxCount})
            </button>
          </div>

          <span className="text-[11px] text-slate-400">
            72h 静默退壳 · 零红点负债
          </span>
        </div>

        {syncNotice && (
          <div className="text-[11px] text-sky-300 font-mono">{syncNotice}</div>
        )}
      </section>

      {/* Pinned Morning Digest Briefing */}
      {digests.map((digest) => {
        const pulse = parsePulseSummary(digest.pulse_summary_zh);
        return (
          <section
            key={digest.id}
            data-testid={`morning-digest-card-${digest.id}`}
            onClick={() => void handleOpenArticle(digest.id)}
            className="rounded-2xl border border-sky-500/50 bg-gradient-to-br from-sky-950/60 via-slate-900/90 to-slate-950 p-4 space-y-3 cursor-pointer hover:border-sky-400 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4 text-sky-400" />
                <span className="text-xs font-mono uppercase tracking-wider text-sky-300">
                  MORNING DIGEST · 今日晨间微简报
                </span>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void playArticleParagraph(digest.id, "p1", 0);
                }}
                data-testid={`play-digest-${digest.id}`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold"
              >
                <Play className="w-3.5 h-3.5" />
                晨间电台
              </button>
            </div>

            <h2 className="text-base font-semibold text-slate-100 leading-snug">
              {digest.title}
            </h2>

            {pulse && (
              <div className="space-y-2 text-xs">
                <p className="text-slate-200 leading-relaxed">{pulse.thesis}</p>
                {pulse.causal_chain.length > 0 && (
                  <ul className="space-y-1 text-slate-300 list-disc list-inside">
                    {pulse.causal_chain.map((c, idx) => (
                      <li key={`${c}-${idx}`}>{c}</li>
                    ))}
                  </ul>
                )}
                {pulse.worth_reading_reason && (
                  <div className="text-sky-300/90">
                    {pulse.worth_reading_reason}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}

      {/* L1 Pulse & L2 Bundle Feed */}
      <section className="space-y-3" aria-label="脉冲与精读弹匣列表">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400">
            L1 脉冲雷达 & L2 离线精读 ({feedCards.length})
          </h3>
        </div>

        {feedCards.length === 0 && digests.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 text-center text-xs text-slate-400">
            当前无活跃弹匣文章（已归档的 COLD_ARCHIVE 不会堆积红点提示）。
          </div>
        ) : (
          feedCards.map((art) => {
            const pulse = parsePulseSummary(art.pulse_summary_zh);
            return (
              <article
                key={art.id}
                data-testid={`feed-card-${art.id}`}
                onClick={() => void handleOpenArticle(art.id)}
                className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 space-y-2.5 cursor-pointer hover:border-slate-600 transition-colors"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      art.funnel_stage === "L2_BUNDLE"
                        ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                        : "bg-indigo-500/15 border-indigo-500/35 text-indigo-300"
                    }`}
                  >
                    {art.funnel_stage === "L2_BUNDLE" ? "L2 精读包" : "L1 脉冲卡"}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    {art.lang.toUpperCase()} · {art.domain.toUpperCase()}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                    {formatReadStatusLabel(art.read_status)}
                  </span>
                  {art.is_pinned && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                      <Pin className="w-3 h-3" />
                      已钉选
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void playArticleParagraph(art.id, "p1", 0);
                    }}
                    aria-label={`播放 ${art.title}`}
                    className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-300"
                  >
                    <Play className="w-3 h-3" />
                    听音
                  </button>
                </div>

                <h4 className="text-sm font-semibold text-slate-100 leading-snug">
                  {art.title}
                </h4>

                {pulse && (
                  <div className="space-y-1.5 text-xs">
                    <p className="text-slate-200 leading-relaxed">
                      {pulse.thesis}
                    </p>
                    {pulse.causal_chain.length > 0 && (
                      <ul className="space-y-0.5 text-slate-400 list-disc list-inside">
                        {pulse.causal_chain.map((step, i) => (
                          <li key={`${step}-${i}`}>{step}</li>
                        ))}
                      </ul>
                    )}
                    {pulse.worth_reading_reason && (
                      <p className="text-[11px] text-sky-300/90">
                        值得精读：{pulse.worth_reading_reason}
                      </p>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
