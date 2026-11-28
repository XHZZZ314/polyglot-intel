import { useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Info, Send } from "lucide-react";
import type {
  Domain,
  TrackBRequest,
  TrackBResponse,
} from "@polyglot-intel/contracts";
import { useAppSettings } from "@/lib/appSettings";
import { useAppStore, type TrackBThreadItem } from "@/store/useAppStore";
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

const CANNED_LOCAL_STEELMAN_PREFIXES = [
  "反方观点：在需要跨多段检索细微事实的复杂推理场景下",
  "反方观点：单边补贴或行政干预容易扭曲市场竞争并加重长期财政负担",
  "反方观点：市场波动可能只是季末或单次事件导致的短期技术性扰动",
];

const CANNED_LOCAL_ASSUMPTION_PREFIXES = [
  "假设 1：路由/筛选模块自身的计算开销远小于节省下来的显存读写时间",
  "假设 1：执政联盟在预算与立法程序中能够维持足够多数支持",
  "假设 1：资金面或供需冲击具有持续性，而非一次性日历效应",
];

function isCannedLocalBoilerplate(response: TrackBResponse): boolean {
  const md = (response.answer_markdown ?? "").trim();
  if (
    /^###\s+(宏观金融与市场定价|AI 与工程架构|公共政策与国际政经)\s+·/.test(md) &&
    md.includes("**分析要点（回应：")
  ) {
    return true;
  }
  const counter = (response.steelman_counter ?? "").trim();
  if (CANNED_LOCAL_STEELMAN_PREFIXES.some((prefix) => counter.startsWith(prefix))) {
    return true;
  }
  if (
    Array.isArray(response.assumptions) &&
    response.assumptions.some((a) =>
      CANNED_LOCAL_ASSUMPTION_PREFIXES.some((prefix) => a.trim().startsWith(prefix))
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Pure React, XSS-safe inline Markdown parser supporting **bold**, *italic*, and `code`.
 * Never uses dangerouslySetInnerHTML so HTML tags / scripts stay harmless escaped text.
 */
function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const raw = match[0];
    if (raw.startsWith("**") && raw.endsWith("**")) {
      nodes.push(
        <strong
          key={`${keyPrefix}-b-${tokenIdx}`}
          className="font-semibold text-[var(--text-primary)]"
        >
          {raw.slice(2, -2)}
        </strong>
      );
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${tokenIdx}`}
          style={{ fontFamily: "var(--font-mono)" }}
          className="px-1 py-0.5 rounded bg-[var(--bg-subtle)] text-[12px] text-[var(--accent)]"
        >
          {raw.slice(1, -1)}
        </code>
      );
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      nodes.push(
        <em key={`${keyPrefix}-i-${tokenIdx}`} className="italic">
          {raw.slice(1, -1)}
        </em>
      );
    } else {
      nodes.push(raw);
    }
    tokenIdx += 1;
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Clean, zero-dependency, XSS-safe Markdown block renderer for Track B analysis.
 */
function SafeMarkdownRenderer({
  content,
  testId,
}: {
  content: string;
  testId?: string;
}) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Headings (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      const cls =
        level <= 2
          ? "text-[14px] font-semibold text-[var(--text-primary)] pt-0.5"
          : "text-[13px] font-semibold text-[var(--text-primary)] pt-0.5";
      blocks.push(
        <h4 key={`md-h-${blockKey++}`} className={cls}>
          {renderInlineMarkdown(headingText, `h-${blockKey}`)}
        </h4>
      );
      i += 1;
      continue;
    }

    // Blockquote (> ...)
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`md-q-${blockKey++}`}
          className="border-l-2 border-[var(--border-strong)] pl-3 text-xs leading-relaxed text-[var(--text-secondary)]"
        >
          {renderInlineMarkdown(quoteLines.join(" "), `q-${blockKey}`)}
        </blockquote>
      );
      continue;
    }

    // Unordered list (- , * , • )
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul
          key={`md-ul-${blockKey++}`}
          className="text-[13px] leading-relaxed text-[var(--text-primary)] list-disc list-outside pl-4 space-y-1"
        >
          {items.map((li, liIdx) => (
            <li key={liIdx}>{renderInlineMarkdown(li, `ul-${blockKey}-${liIdx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (1. , 2. )
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol
          key={`md-ol-${blockKey++}`}
          className="text-[13px] leading-relaxed text-[var(--text-primary)] list-decimal list-outside pl-4 space-y-1"
        >
          {items.map((li, liIdx) => (
            <li key={liIdx}>{renderInlineMarkdown(li, `ol-${blockKey}-${liIdx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p
        key={`md-p-${blockKey++}`}
        className="text-[13px] leading-relaxed text-[var(--text-primary)]"
      >
        {renderInlineMarkdown(paraLines.join(" "), `p-${blockKey}`)}
      </p>
    );
  }

  return (
    <div data-testid={testId} className="space-y-2">
      {blocks}
    </div>
  );
}

function TrackBThreadCard({ item }: { item: TrackBThreadItem }) {
  const isCanned = isCannedLocalBoilerplate(item.response);

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
      <div className="text-xs font-medium text-[var(--accent)]">
        {item.question}
      </div>

      {isCanned ? (
        <div
          data-testid="track-b-canned-blocked"
          className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)] space-y-1"
        >
          <p className="font-medium text-[var(--text-primary)]">
            未连接实时 AI 引擎，暂未生成延伸分析
          </p>
          <p className="text-[var(--text-tertiary)]">
            请在「设置」中连接 PC Worker（并配置访问令牌）或填写自定义 AI 密钥后，再次发起探讨以获得针对本文的真实推演。
          </p>
        </div>
      ) : (
        <>
          <SafeMarkdownRenderer
            content={item.response.answer_markdown}
            testId={`track-b-md-${item.id}`}
          />
          {item.response.causal_points.length > 0 && (
            <ul className="text-[13px] leading-relaxed text-[var(--text-secondary)] list-disc list-outside pl-4 space-y-1">
              {item.response.causal_points.map((pt, idx) => (
                <li key={`${item.id}-pt-${idx}`}>
                  {renderInlineMarkdown(pt, `${item.id}-pt-${idx}`)}
                </li>
              ))}
            </ul>
          )}
          {item.response.steelman_counter && (
            <div className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)]">
              <span className="font-semibold text-[var(--danger)]">反方观点：</span>
              {renderInlineMarkdown(
                item.response.steelman_counter,
                `${item.id}-counter`
              )}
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
        </>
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
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const { workerConfigured, aiConfigured } = useAppSettings();
  const hasRealAiConnection =
    !isOfflineSimulated && (workerConfigured || aiConfigured);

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

      {/* Honest AI Connection Status Banner when no PC Worker / AI engine is available */}
      {!hasRealAiConnection && (
        <div
          data-testid="track-b-no-ai-banner"
          className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"
        >
          <Info className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0 mt-0.5" />
          <span>
            当前处于离线或未连接 PC Worker / AI 引擎状态。已预生成的分析卡片可随时阅读；发起新的深度探讨请先在「设置」中连接 PC Worker 或配置 AI 密钥。
          </span>
        </div>
      )}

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
          <SafeMarkdownRenderer
            content={prewarmedGoldCard.answer_markdown}
            testId="prewarmed-gold-md"
          />
          {prewarmedGoldCard.causal_points.length > 0 && (
            <ul className="text-[13px] leading-relaxed text-[var(--text-secondary)] list-disc list-outside pl-4 space-y-1">
              {prewarmedGoldCard.causal_points.map((pt, idx) => (
                <li key={`${pt}-${idx}`}>
                  {renderInlineMarkdown(pt, `gold-pt-${idx}`)}
                </li>
              ))}
            </ul>
          )}
          {prewarmedGoldCard.steelman_counter && (
            <div className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)]">
              <span className="font-semibold text-[var(--danger)]">
                反方观点：
              </span>
              {renderInlineMarkdown(
                prewarmedGoldCard.steelman_counter,
                "gold-counter"
              )}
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
