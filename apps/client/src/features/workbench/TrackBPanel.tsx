import { useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, MessageSquarePlus, Send } from "lucide-react";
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
    <div className="rounded border border-slate-800 bg-slate-900/70 p-2 flex flex-col gap-1.5">
      <div className="text-[11px] font-medium text-amber-300">
        Q: {item.question}
      </div>
      <p className="text-xs text-slate-100 leading-relaxed">
        {item.response.answer_markdown}
      </p>
      {item.response.causal_points.length > 0 && (
        <ul className="text-[11px] text-slate-300 list-disc list-inside space-y-0.5">
          {item.response.causal_points.map((pt, idx) => (
            <li key={`${item.id}-pt-${idx}`}>{pt}</li>
          ))}
        </ul>
      )}
      {item.response.steelman_counter && (
        <div className="rounded bg-rose-950/25 border border-rose-500/30 px-2 py-1 text-[11px] text-rose-200">
          <span className="font-semibold">Steelman 反方：</span>
          {item.response.steelman_counter}
        </div>
      )}
      {item.response.assumptions.length > 0 && (
        <div className="text-[11px] text-slate-400">
          隐含假设：{item.response.assumptions.join("；")}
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
      className="rounded-lg border border-amber-500/40 bg-amber-950/15 p-3 flex flex-col gap-2.5"
      aria-label="轨道 B 领域批判推演室"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-amber-300">
          🟨 轨道 B · 领域批判推演室
        </span>
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-500/30">
          {DOMAIN_LABELS[domain]}
        </span>
      </div>

      {/* Prewarmed Gold Card from Selected Flag */}
      {prewarmedGoldCard && (
        <div
          data-testid="prewarmed-gold-card"
          className="rounded border border-amber-500/40 bg-slate-950/80 p-2.5 flex flex-col gap-1.5"
        >
          <div className="text-[11px] font-semibold text-amber-300">
            预热金卡初稿
          </div>
          <p className="text-xs text-slate-100 leading-relaxed">
            {prewarmedGoldCard.answer_markdown}
          </p>
          {prewarmedGoldCard.causal_points.length > 0 && (
            <ul className="text-[11px] text-slate-300 list-disc list-inside space-y-0.5">
              {prewarmedGoldCard.causal_points.map((pt, idx) => (
                <li key={`${pt}-${idx}`}>{pt}</li>
              ))}
            </ul>
          )}
          {prewarmedGoldCard.steelman_counter && (
            <div className="rounded bg-rose-950/25 border border-rose-500/30 px-2 py-1 text-[11px] text-rose-200">
              <span className="font-semibold">最强反方：</span>
              {prewarmedGoldCard.steelman_counter}
            </div>
          )}
          {prewarmedGoldCard.assumptions.length > 0 && (
            <div className="text-[11px] text-slate-400">
              隐含前提：{prewarmedGoldCard.assumptions.join("；")}
            </div>
          )}
        </div>
      )}

      {/* Domain Prompt Chips */}
      <div className="flex flex-wrap gap-1.5" aria-label="领域追问芯片">
        {chips.map((chip) => {
          const threadKey = `${scopeId}:${chip.id}`;
          const count = (trackBThreads[threadKey] ?? []).length;
          return (
            <button
              key={chip.id}
              type="button"
              disabled={submittingKey === threadKey}
              onClick={() => void handleChipClick(chip.id, chip.prompt)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/40 transition-colors disabled:opacity-50"
            >
              <span>{chip.label}</span>
              {count > 0 && (
                <span className="text-[10px] font-mono px-1 rounded-full bg-amber-400/20 text-amber-300">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Isolated Collapsible Subthreads per Chip */}
      <div className="flex flex-col gap-2">
        {chips.map((chip) => {
          const threadKey = `${scopeId}:${chip.id}`;
          const items = trackBThreads[threadKey] ?? [];
          if (items.length === 0) return null;
          const isOpen = expandedThreads[threadKey] ?? true;

          return (
            <div
              key={threadKey}
              data-testid={`track-b-subthread-${chip.id}`}
              className="rounded-md border border-amber-500/30 bg-slate-950/75 overflow-hidden"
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
                className="w-full flex items-center justify-between px-2.5 py-2 text-left bg-amber-500/10 hover:bg-amber-500/15 text-xs font-medium text-amber-200"
              >
                <span className="inline-flex items-center gap-1.5">
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>{chip.label}</span>
                </span>
                <span className="text-[10px] font-mono text-amber-300/80">
                  {items.length} 轮推演
                </span>
              </button>

              {isOpen && (
                <div
                  data-testid={`track-b-subthread-body-${chip.id}`}
                  className="p-2.5 flex flex-col gap-2.5"
                >
                  {items.map((item) => (
                    <TrackBThreadCard key={item.id} item={item} />
                  ))}

                  <form
                    onSubmit={(e) =>
                      void handleFollowUpSubmit(e, threadKey, chip.id)
                    }
                    className="flex gap-1.5"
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
                      placeholder={`在「${chip.label}」子线程继续追问...`}
                      aria-label={`${chip.label} 子线程追问`}
                      className="flex-1 rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={submittingKey === threadKey}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-xs text-white"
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
            className="rounded-md border border-amber-500/30 bg-slate-950/75 overflow-hidden"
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
              className="w-full flex items-center justify-between px-2.5 py-2 text-left bg-amber-500/10 text-xs font-medium text-amber-200"
            >
              <span>自定义领域推演子线程</span>
              <span className="text-[10px] font-mono">
                {customItems.length} 轮
              </span>
            </button>
            {(expandedThreads[customThreadKey] ?? true) && (
              <div className="p-2.5 flex flex-col gap-2">
                {customItems.map((item) => (
                  <TrackBThreadCard key={item.id} item={item} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Freeform Custom Question Form */}
      <form onSubmit={(e) => void handleCustomSubmit(e)} className="flex gap-1.5">
        <input
          type="text"
          value={customQuestion}
          onChange={(e) => setCustomQuestion(e.target.value)}
          placeholder="输入自定义领域批判追问（不混入轨道 A 语法）..."
          aria-label="自定义领域批判追问"
          className="flex-1 rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={submittingKey === customThreadKey || !customQuestion.trim()}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-xs font-medium text-white"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          发问
        </button>
      </form>
    </section>
  );
}
