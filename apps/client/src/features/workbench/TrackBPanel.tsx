import { useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, Send } from "lucide-react";
import type {
  Domain,
  TrackBRequest,
  TrackBResponse,
} from "@polyglot-intel/contracts";
import type { TrackBThreadItem } from "@/store/useAppStore";
import { DOMAIN_CHIPS, DOMAIN_LABELS } from "./types";

export interface TrackBPanelProps {
  articleId: string | null;
  dossierId?: string | null;
  domain: Domain;
  selectedText: string;
  prewarmedGoldCard: TrackBResponse | null;
  trackBThreads: Record<string, TrackBThreadItem[]>;
  onRunTrackB: (
    req: TrackBRequest,
    threadKey?: string
  ) => Promise<TrackBThreadItem>;
}

function TrackBThreadCard({ item }: { item: TrackBThreadItem }) {
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
      <div className="text-xs font-medium text-[var(--accent)]">
        {item.question}
      </div>
      <p className="text-[13px] leading-relaxed text-[var(--text-primary)]">
        {item.response.answer_markdown}
      </p>
      {item.response.causal_points.length > 0 && (
        <ul className="text-[13px] leading-relaxed text-[var(--text-secondary)] list-disc list-outside pl-4 space-y-1">
          {item.response.causal_points.map((pt, idx) => (
            <li key={`${item.id}-pt-${idx}`}>{pt}</li>
          ))}
        </ul>
      )}
      {item.response.steelman_counter && (
        <div className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)]">
          <span className="font-semibold text-[var(--danger)]">反方观点：</span>
          {item.response.steelman_counter}
        </div>
      )}
      {item.response.assumptions.length > 0 && (
        <div className="text-xs leading-relaxed text-[var(--text-tertiary)]">
          <span className="font-medium text-[var(--text-secondary)]">
            背后前提：
          </span>
          {item.response.assumptions.join("；")}
        </div>
      )}
    </div>
  );
}

export function TrackBPanel({
  articleId,
  dossierId,
  domain,
  selectedText,
  prewarmedGoldCard,
  trackBThreads,
  onRunTrackB,
}: TrackBPanelProps) {
  const [expandedThreads, setExpandedThreads] = useState<
    Record<string, boolean>
  >({});
  const [followUpInputs, setFollowUpInputs] = useState<Record<string, string>>(
    {}
  );
  const [customQuestion, setCustomQuestion] = useState("");
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);

  const chips = DOMAIN_CHIPS[domain] ?? DOMAIN_CHIPS.finance;
  const scopeId = articleId ?? dossierId ?? "global";
  const customThreadKey = `${scopeId}:custom`;
  const customItems = trackBThreads[customThreadKey] ?? [];

  const handleChipClick = async (chipId: string, prompt: string) => {
    const threadKey = `${scopeId}:${chipId}`;
    setExpandedThreads((prev) => ({ ...prev, [threadKey]: true }));
    setSubmittingKey(threadKey);
    try {
      await onRunTrackB(
        {
          article_id: articleId,
          dossier_id: dossierId ?? null,
          domain,
          chip_type: chipId,
          question: prompt,
          context_text: selectedText || undefined,
        },
        threadKey
      );
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleFollowUpSubmit = async (
    e: FormEvent,
    threadKey: string,
    chipType: string | null
  ) => {
    e.preventDefault();
    const q = (followUpInputs[threadKey] ?? "").trim();
    if (!q) return;
    setSubmittingKey(threadKey);
    try {
      await onRunTrackB(
        {
          article_id: articleId,
          dossier_id: dossierId ?? null,
          domain,
          chip_type: chipType,
          question: q,
          context_text: selectedText || undefined,
        },
        threadKey
      );
      setFollowUpInputs((prev) => ({ ...prev, [threadKey]: "" }));
      setExpandedThreads((prev) => ({ ...prev, [threadKey]: true }));
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleCustomSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const q = customQuestion.trim();
    if (!q) return;
    setSubmittingKey(customThreadKey);
    try {
      await onRunTrackB(
        {
          article_id: articleId,
          dossier_id: dossierId ?? null,
          domain,
          chip_type: "custom",
          question: q,
          context_text: selectedText || undefined,
        },
        customThreadKey
      );
      setCustomQuestion("");
      setExpandedThreads((prev) => ({ ...prev, [customThreadKey]: true }));
    } finally {
      setSubmittingKey(null);
    }
  };

  return (
    <section
      data-testid="track-b-panel"
      className="flex flex-col gap-4"
      aria-label="延伸思考"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--text-secondary)]">
          快捷探讨视角
        </span>
        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
          {DOMAIN_LABELS[domain]}
        </span>
      </div>

      {/* Focused sentence context reminder */}
      {selectedText.trim() && (
        <p className="text-xs leading-relaxed text-[var(--text-tertiary)] border-l-2 border-[var(--border-strong)] pl-3 line-clamp-2">
          围绕句子：“{selectedText.trim()}”
        </p>
      )}

      {/* Prewarmed Insight Card from Flag */}
      {prewarmedGoldCard && (
        <div
          data-testid="prewarmed-gold-card"
          className="rounded-xl border border-[var(--highlight-border)] bg-[var(--highlight-bg)]/35 p-3.5 space-y-2.5"
        >
          <div className="text-xs font-semibold text-[var(--highlight-ink)]">
            预生成分析
          </div>
          <p className="text-[13px] leading-relaxed text-[var(--text-primary)]">
            {prewarmedGoldCard.answer_markdown}
          </p>
          {prewarmedGoldCard.causal_points.length > 0 && (
            <ul className="text-[13px] leading-relaxed text-[var(--text-secondary)] list-disc list-outside pl-4 space-y-1">
              {prewarmedGoldCard.causal_points.map((pt, idx) => (
                <li key={`${pt}-${idx}`}>{pt}</li>
              ))}
            </ul>
          )}
          {prewarmedGoldCard.steelman_counter && (
            <div className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)]">
              <span className="font-semibold text-[var(--danger)]">
                反方观点：
              </span>
              {prewarmedGoldCard.steelman_counter}
            </div>
          )}
          {prewarmedGoldCard.assumptions.length > 0 && (
            <div className="text-xs leading-relaxed text-[var(--text-tertiary)]">
              <span className="font-medium text-[var(--text-secondary)]">
                背后前提：
              </span>
              {prewarmedGoldCard.assumptions.join("；")}
            </div>
          )}
        </div>
      )}

      {/* Quick-Question Chips */}
      <div className="flex flex-wrap gap-2" aria-label="快捷提问">
        {chips.map((chip) => {
          const threadKey = `${scopeId}:${chip.id}`;
          const count = (trackBThreads[threadKey] ?? []).length;
          return (
            <button
              key={chip.id}
              type="button"
              disabled={submittingKey === threadKey}
              onClick={() => void handleChipClick(chip.id, chip.prompt)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] text-[var(--text-primary)] hover:text-[var(--accent)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] transition-colors disabled:opacity-50"
            >
              <span>{chip.label}</span>
              {count > 0 && (
                <span className="text-[11px] px-1.5 rounded-full bg-[var(--bg-surface)] text-[var(--accent)] tabular-nums">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Isolated Collapsible Subthreads per Chip */}
      <div className="flex flex-col gap-3">
        {chips.map((chip) => {
          const threadKey = `${scopeId}:${chip.id}`;
          const items = trackBThreads[threadKey] ?? [];
          if (items.length === 0) return null;
          const isOpen = expandedThreads[threadKey] ?? true;

          return (
            <div
              key={threadKey}
              data-testid={`track-b-subthread-${chip.id}`}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() =>
                  setExpandedThreads((prev) => ({
                    ...prev,
                    [threadKey]: !isOpen,
                  }))
                }
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-left bg-[var(--bg-subtle)]/70 hover:bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-primary)] transition-colors"
              >
                <span className="inline-flex items-center gap-1.5">
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                  )}
                  <span>{chip.label}</span>
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                  {items.length} 条探讨
                </span>
              </button>

              {isOpen && (
                <div
                  data-testid={`track-b-subthread-body-${chip.id}`}
                  className="p-3 flex flex-col gap-2.5"
                >
                  {items.map((item) => (
                    <TrackBThreadCard key={item.id} item={item} />
                  ))}

                  <form
                    onSubmit={(e) =>
                      void handleFollowUpSubmit(e, threadKey, chip.id)
                    }
                    className="flex gap-2"
                  >
                    <input
                      type="text"
                      value={followUpInputs[threadKey] ?? ""}
                      onChange={(e) =>
                        setFollowUpInputs((prev) => ({
                          ...prev,
                          [threadKey]: e.target.value,
                        }))
                      }
                      placeholder={`就「${chip.label}」继续追问...`}
                      aria-label={`${chip.label} 追问`}
                      className="flex-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={submittingKey === threadKey}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-xs font-medium text-white transition-colors"
                    >
                      <Send className="w-3 h-3" />
                      追问
                    </button>
                  </form>
                </div>
              )}
            </div>
          );
        })}

        {/* Custom Freeform Question Thread */}
        {customItems.length > 0 && (
          <div
            data-testid="track-b-subthread-custom"
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden"
          >
            <button
              type="button"
              aria-expanded={expandedThreads[customThreadKey] ?? true}
              onClick={() =>
                setExpandedThreads((prev) => ({
                  ...prev,
                  [customThreadKey]: !(prev[customThreadKey] ?? true),
                }))
              }
              className="w-full flex items-center justify-between px-3.5 py-2.5 text-left bg-[var(--bg-subtle)]/70 hover:bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-primary)] transition-colors"
            >
              <span className="inline-flex items-center gap-1.5">
                {(expandedThreads[customThreadKey] ?? true) ? (
                  <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                )}
                <span>自由提问记录</span>
              </span>
              <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                {customItems.length} 条
              </span>
            </button>
            {(expandedThreads[customThreadKey] ?? true) && (
              <div className="p-3 flex flex-col gap-2.5">
                {customItems.map((item) => (
                  <TrackBThreadCard key={item.id} item={item} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Freeform Custom Question Form */}
      <form
        onSubmit={(e) => void handleCustomSubmit(e)}
        className="flex gap-2 pt-1"
      >
        <input
          type="text"
          value={customQuestion}
          onChange={(e) => setCustomQuestion(e.target.value)}
          placeholder="输入你想进一步了解的问题..."
          aria-label="输入延伸问题"
          className="flex-1 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={submittingKey === customThreadKey || !customQuestion.trim()}
          className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-xs font-medium text-white transition-colors"
        >
          <Send className="w-3.5 h-3.5" />
          提问
        </button>
      </form>
    </section>
  );
}
