import { useMemo, useState } from "react";
import { CheckCircle2, Clock, Flag, Mic, Sparkles } from "lucide-react";
import type {
  CommuteFlagRow,
  InboxStatus,
  StudyArticleRow,
  TrackHint,
} from "@polyglot-intel/contracts";

export interface DeepDiveInboxProps {
  flags: CommuteFlagRow[];
  articlesById: Record<string, StudyArticleRow>;
  activeFlagId: string | null;
  onSelectFlag: (flag: CommuteFlagRow) => void | Promise<void>;
  onResolveFlag: (flagId: string) => void | Promise<void>;
}

type FilterOption = "all" | InboxStatus;

const FILTER_LABELS: Array<{ value: FilterOption; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待处理" },
  { value: "prewarmed", label: "已预热" },
  { value: "resolved", label: "已解决" },
];

const STATUS_STYLE: Record<InboxStatus, { label: string; cls: string }> = {
  pending: {
    label: "待预热",
    cls: "bg-slate-800 text-slate-300 border-slate-600/70",
  },
  prewarmed: {
    label: "双轨已预热",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  },
  resolved: {
    label: "已解决",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  },
};

const TRACK_HINT_LABELS: Record<TrackHint, string> = {
  both: "蓝金双轨",
  track_a_lang: "轨道 A · 语言",
  track_b_domain: "轨道 B · 领域",
};

export function DeepDiveInbox({
  flags,
  articlesById,
  activeFlagId,
  onSelectFlag,
  onResolveFlag,
}: DeepDiveInboxProps) {
  const [filter, setFilter] = useState<FilterOption>("all");

  const filteredFlags = useMemo(() => {
    if (filter === "all") return flags;
    return flags.filter((f) => f.inbox_status === filter);
  }, [flags, filter]);

  return (
    <section
      className="terminal-panel rounded-lg p-3 flex flex-col gap-2.5"
      aria-label="Deep-Dive Inbox 收件箱"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flag className="w-4 h-4 text-amber-400" />
          <h2 className="text-sm font-semibold tracking-wide text-slate-100">
            Deep-Dive Inbox
          </h2>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
            {filteredFlags.length}/{flags.length}
          </span>
        </div>
        <span className="text-[11px] text-slate-400">地铁插旗回流</span>
      </div>

      <div className="flex flex-wrap gap-1" role="tablist" aria-label="收件箱状态筛选">
        {FILTER_LABELS.map((opt) => {
          const isActive = filter === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setFilter(opt.value)}
              className={`px-2 py-1 text-[11px] rounded border transition-colors ${
                isActive
                  ? "bg-sky-500/20 text-sky-300 border-sky-500/50"
                  : "bg-slate-900/60 text-slate-400 border-slate-700/60 hover:text-slate-200"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {filteredFlags.length === 0 ? (
        <div className="rounded border border-dashed border-slate-700/80 bg-slate-900/40 p-4 text-center text-xs text-slate-400">
          当前筛选下暂无待深挖锚点。可在右侧直接阅读或投喂新情报。
        </div>
      ) : (
        <ul className="flex flex-col gap-2 max-h-[340px] overflow-y-auto pr-0.5">
          {filteredFlags.map((flag) => {
            const article = articlesById[flag.article_id];
            const statusMeta = STATUS_STYLE[flag.inbox_status];
            const isSelected = activeFlagId === flag.id;

            return (
              <li
                key={flag.id}
                data-testid={`inbox-flag-${flag.id}`}
                className={`rounded-md border p-2.5 transition-all ${
                  isSelected
                    ? "border-amber-400/80 bg-amber-500/10 shadow-[0_0_0_1px_rgba(251,191,36,0.25)]"
                    : "border-slate-700/70 bg-slate-900/70 hover:border-slate-500/80"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void onSelectFlag(flag)}
                    className="flex-1 text-left focus:outline-none"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <span
                        data-testid={`flag-status-${flag.id}`}
                        className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${statusMeta.cls}`}
                      >
                        {statusMeta.label}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 border border-slate-700">
                        {TRACK_HINT_LABELS[flag.track_hint]}
                      </span>
                      {flag.audio_sec !== null && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-mono text-slate-400">
                          <Clock className="w-3 h-3" />
                          {flag.audio_sec.toFixed(1)}s
                        </span>
                      )}
                    </div>

                    <div className="text-xs font-medium text-slate-100 line-clamp-1">
                      {article?.title ?? `文章 ${flag.article_id.slice(0, 8)}`}
                    </div>

                    <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono text-amber-300/90">
                      <span>锚点 #{flag.paragraph_id}</span>
                      {flag.sentence_id && (
                        <span className="text-slate-400">· {flag.sentence_id}</span>
                      )}
                      {(flag.prewarmed_blue_card || flag.prewarmed_gold_card) && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300">
                          <Sparkles className="w-3 h-3" />
                          预热就绪
                        </span>
                      )}
                    </div>

                    {flag.selected_text && (
                      <p className="mt-1.5 text-xs text-slate-300 line-clamp-2 border-l-2 border-sky-500/60 pl-2">
                        “{flag.selected_text}”
                      </p>
                    )}

                    {flag.voice_memo_transcript && (
                      <div className="mt-1.5 flex items-start gap-1.5 rounded bg-slate-950/70 px-2 py-1 text-[11px] text-amber-200/90 border border-slate-800">
                        <Mic className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-400" />
                        <span>{flag.voice_memo_transcript}</span>
                      </div>
                    )}
                  </button>
                </div>

                <div className="mt-2 flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => void onSelectFlag(flag)}
                    className="text-[11px] text-sky-400 hover:text-sky-300 font-medium"
                  >
                    定位原文与双轨卡 →
                  </button>
                  <button
                    type="button"
                    disabled={flag.inbox_status === "resolved"}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onResolveFlag(flag.id);
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border transition-colors ${
                      flag.inbox_status === "resolved"
                        ? "bg-emerald-950/40 text-emerald-400/70 border-emerald-800/50 cursor-default"
                        : "bg-slate-800 text-slate-200 border-slate-600 hover:bg-emerald-500/20 hover:text-emerald-300 hover:border-emerald-500/50"
                    }`}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    {flag.inbox_status === "resolved" ? "已解决" : "标记已解决"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
