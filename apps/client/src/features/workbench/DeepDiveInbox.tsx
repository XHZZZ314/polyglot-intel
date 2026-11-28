import { useMemo, useState } from "react";
import { Check, Clock, Flag, Mic, Play, RefreshCw, Sparkles } from "lucide-react";
import type {
  CommuteFlagRow,
  InboxStatus,
  StudyArticleRow,
  TrackHint,
} from "@polyglot-intel/contracts";
import type { LocalVoiceMemoRecord } from "@/lib/localPersistence";
import { useAppStore } from "@/store/useAppStore";
import { formatParagraphNumber, formatTimeSec } from "./types";

export interface DeepDiveInboxProps {
  flags: CommuteFlagRow[];
  articlesById: Record<string, StudyArticleRow>;
  activeFlagId: string | null;
  onSelectFlag: (flag: CommuteFlagRow) => void | Promise<void>;
  onResolveFlag: (flagId: string) => void | Promise<void>;
  localVoiceMemos?: Record<string, LocalVoiceMemoRecord>;
  onPlayVoiceMemo?: (flagId: string) => void | Promise<boolean>;
  compact?: boolean;
}

type FilterOption = "all" | InboxStatus;

const FILTER_LABELS: Array<{ value: FilterOption; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待整理" },
  { value: "processing", label: "解析中" },
  { value: "prewarmed", label: "已有解析" },
  { value: "failed", label: "需重试" },
  { value: "resolved", label: "已完成" },
];

const STATUS_META: Record<InboxStatus, { label: string; className: string }> = {
  pending: {
    label: "待整理",
    className:
      "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
  },
  processing: {
    label: "解析中",
    className:
      "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
  prewarmed: {
    label: "已有解析",
    className:
      "bg-[var(--highlight-bg)] text-[var(--highlight-ink)] border-[var(--highlight-border)]",
  },
  failed: {
    label: "解析失败",
    className:
      "bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger-border)]",
  },
  resolved: {
    label: "已完成",
    className:
      "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]",
  },
};

const TRACK_HINT_LABELS: Record<TrackHint, string> = {
  both: "语言与观点",
  track_a_lang: "语言",
  track_b_domain: "观点",
};

export function DeepDiveInbox({
  flags,
  articlesById,
  activeFlagId,
  onSelectFlag,
  onResolveFlag,
  localVoiceMemos: propLocalVoiceMemos,
  onPlayVoiceMemo: propOnPlayVoiceMemo,
  compact = false,
}: DeepDiveInboxProps) {
  const storeLocalVoiceMemos = useAppStore((s) => s.localVoiceMemos);
  const storePlayVoiceMemo = useAppStore((s) => s.playVoiceMemo);
  const retryFlag = useAppStore((s) => s.retryFlag);
  const localVoiceMemos = propLocalVoiceMemos ?? storeLocalVoiceMemos;
  const onPlayVoiceMemo = propOnPlayVoiceMemo ?? storePlayVoiceMemo;

  const [filter, setFilter] = useState<FilterOption>("all");
  const [playingMemoFlagId, setPlayingMemoFlagId] = useState<string | null>(
    null
  );

  const filteredFlags = useMemo(() => {
    if (filter === "all") return flags;
    return flags.filter((f) => f.inbox_status === filter);
  }, [flags, filter]);

  const handlePlayMemo = async (flagId: string) => {
    setPlayingMemoFlagId(flagId);
    try {
      await onPlayVoiceMemo(flagId);
    } finally {
      setPlayingMemoFlagId((curr) => (curr === flagId ? null : curr));
    }
  };

  return (
    <section
      className="flex flex-col gap-4"
      aria-label="我的标记"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flag className="w-4 h-4 text-[var(--highlight-ink)]" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            我的标记
          </h2>
          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
            {filteredFlags.length}/{flags.length}
          </span>
        </div>

        <div
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label="标记状态筛选"
        >
          {FILTER_LABELS.map((opt) => {
            const isActive = filter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setFilter(opt.value)}
                className={`px-2.5 py-1 text-xs rounded-full transition-colors ${
                  isActive
                    ? "bg-[var(--text-primary)] text-[var(--text-inverse)] font-medium"
                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {filteredFlags.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center text-sm text-[var(--text-tertiary)]">
          暂无标记内容，阅读时可随时收藏重点段落。
        </div>
      ) : (
        <ul
          className={`divide-y divide-[var(--border-subtle)] ${
            compact ? "" : "rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden"
          }`}
        >
          {filteredFlags.map((flag) => {
            const article = articlesById[flag.article_id];
            const statusMeta = STATUS_META[flag.inbox_status];
            const isSelected = activeFlagId === flag.id;

            return (
              <li
                key={flag.id}
                data-testid={`inbox-flag-${flag.id}`}
                className={`p-4 transition-colors ${
                  isSelected
                    ? "bg-[var(--highlight-bg)]/35"
                    : "hover:bg-[var(--bg-subtle)]/50"
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => void onSelectFlag(flag)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void onSelectFlag(flag);
                    }
                  }}
                  className="cursor-pointer focus:outline-none space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      data-testid={`flag-status-${flag.id}`}
                      className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${statusMeta.className}`}
                    >
                      {statusMeta.label}
                    </span>
                    <span className="text-[var(--text-tertiary)]">
                      {TRACK_HINT_LABELS[flag.track_hint]}
                    </span>
                    <span className="text-[var(--text-tertiary)]">·</span>
                    <span className="text-[var(--text-tertiary)]">
                      {formatParagraphNumber(flag.paragraph_id)}
                    </span>
                    {flag.audio_sec !== null && (
                      <span className="inline-flex items-center gap-1 text-[var(--text-tertiary)] tabular-nums">
                        <Clock className="w-3 h-3" />
                        {formatTimeSec(flag.audio_sec)}
                      </span>
                    )}
                    {(flag.prewarmed_blue_card || flag.prewarmed_gold_card) && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)]">
                        <Sparkles className="w-3 h-3" />
                        已生成解析
                      </span>
                    )}
                  </div>

                  <div className="text-sm font-semibold text-[var(--text-primary)] line-clamp-1">
                    {article?.title ?? "收藏文章"}
                  </div>

                  {flag.selected_text && (
                    <p className="text-sm leading-relaxed text-[var(--text-secondary)] border-l-2 border-[var(--accent)] pl-3 line-clamp-2">
                      “{flag.selected_text}”
                    </p>
                  )}

                  {(flag.voice_memo_transcript || localVoiceMemos?.[flag.id]) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {flag.voice_memo_transcript && (
                        <div className="inline-flex items-start gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                          <Mic className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--highlight-ink)]" />
                          <span>{flag.voice_memo_transcript}</span>
                        </div>
                      )}
                      {localVoiceMemos?.[flag.id] && (
                        <button
                          type="button"
                          data-testid={`play-voice-memo-${flag.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePlayMemo(flag.id);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] hover:brightness-95 transition-all cursor-pointer"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>
                            {playingMemoFlagId === flag.id
                              ? "正在播放..."
                              : `播放语音 (${Math.max(
                                  1,
                                  Math.round(
                                    localVoiceMemos[flag.id].durationSec || 1
                                  )
                                )}s)`}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void onSelectFlag(flag)}
                    className="text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] transition-colors"
                  >
                    查看原文
                  </button>
                  <div className="flex items-center gap-1.5">
                    {flag.inbox_status === "failed" && (
                      <button
                        type="button"
                        data-testid={`retry-flag-${flag.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void retryFlag(flag.id);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)] hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        重试解析
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={flag.inbox_status === "resolved"}
                      onClick={(e) => {
                        e.stopPropagation();
                        void onResolveFlag(flag.id);
                      }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                        flag.inbox_status === "resolved"
                          ? "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)] cursor-default"
                          : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--success)] hover:border-[var(--success-border)] hover:bg-[var(--success-soft)]"
                      }`}
                    >
                      <Check className="w-3 h-3" />
                      {flag.inbox_status === "resolved" ? "已完成" : "标为完成"}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
