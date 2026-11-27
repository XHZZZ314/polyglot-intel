import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, BookmarkPlus, CheckCircle2, X } from "lucide-react";
import type {
  Domain,
  DossierPurifyRequest,
  DossierPurifyResponse,
  DossierRow,
} from "@polyglot-intel/contracts";
import { DOMAIN_LABELS } from "./types";

export interface PurifyModalProps {
  isOpen: boolean;
  articleId: string;
  paragraphAnchor: string;
  domain: Domain;
  dossiers: DossierRow[];
  initialDraft: {
    coreClaim: string;
    causalDominoes: string[];
    counterSteelman: string;
    keyForeignExpressions: string[];
    lemmas: string[];
  };
  onPurify: (req: DossierPurifyRequest) => Promise<DossierPurifyResponse>;
  onClose: () => void;
  onGoToDossiers: () => void;
}

const INPUT_CLASS =
  "w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none transition-colors";

export function PurifyModal({
  isOpen,
  articleId,
  paragraphAnchor,
  domain,
  dossiers,
  initialDraft,
  onPurify,
  onClose,
  onGoToDossiers,
}: PurifyModalProps) {
  const [targetMode, setTargetMode] = useState<"existing" | "new">(
    dossiers.length > 0 ? "existing" : "new"
  );
  const [selectedDossierId, setSelectedDossierId] = useState<string>(
    dossiers.find((d) => d.domain === domain)?.id ?? dossiers[0]?.id ?? ""
  );
  const [newTitle, setNewTitle] = useState("");
  const [anchor, setAnchor] = useState(paragraphAnchor);
  const [coreClaim, setCoreClaim] = useState(initialDraft.coreClaim);
  const [dominoesText, setDominoesText] = useState(
    initialDraft.causalDominoes.join("\n")
  );
  const [counterSteelman, setCounterSteelman] = useState(
    initialDraft.counterSteelman
  );
  const [expressionsText, setExpressionsText] = useState(
    initialDraft.keyForeignExpressions.join(", ")
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<DossierPurifyResponse | null>(null);
  const prevOpenRef = useRef(false);

  // Initialize form fields ONLY on closed -> open transition to preserve user edits across store updates
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (!isOpen || wasOpen) return;

    setTargetMode(dossiers.length > 0 ? "existing" : "new");
    setAnchor(paragraphAnchor || "p1");
    setCoreClaim(initialDraft.coreClaim);
    setDominoesText(initialDraft.causalDominoes.join("\n"));
    setCounterSteelman(initialDraft.counterSteelman);
    setExpressionsText(initialDraft.keyForeignExpressions.join(", "));
    const matching = dossiers.find((d) => d.domain === domain) ?? dossiers[0];
    setSelectedDossierId(matching?.id ?? "");
    setNewTitle("");
    setResult(null);
    setErrorMsg(null);
  }, [isOpen, paragraphAnchor, domain, dossiers, initialDraft]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const claim = coreClaim.trim();
    if (!claim) {
      setErrorMsg("请填写核心观点。");
      return;
    }
    setErrorMsg(null);
    setIsSubmitting(true);

    const chosenExisting =
      targetMode === "existing"
        ? dossiers.find((d) => d.id === selectedDossierId)
        : undefined;

    const causalDominoes = dominoesText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const keyExpressions = expressionsText
      .split(",")
      .map((expr) => expr.trim())
      .filter((expr) => expr.length > 0);

    try {
      const res = await onPurify({
        article_id: articleId,
        paragraph_anchor: anchor.trim() || "p1",
        dossier_slug: chosenExisting ? chosenExisting.slug : undefined,
        dossier_title: chosenExisting
          ? chosenExisting.title
          : newTitle.trim() || undefined,
        domain,
        core_claim: claim,
        causal_dominoes:
          causalDominoes.length > 0 ? causalDominoes : [claim],
        counter_steelman: counterSteelman.trim() || null,
        key_foreign_expressions: keyExpressions,
        lemmas: initialDraft.lemmas.map((lemma) => ({ lemma })),
      });
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存笔记失败，请稍后重试。");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="保存为笔记卡片"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-[2px] p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-md)] overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <BookmarkPlus className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              保存为笔记卡片
            </h3>
            <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              {DOMAIN_LABELS[domain]}
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭笔记弹窗"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto">
          {result ? (
            <div className="flex flex-col gap-5 py-2">
              <div className="rounded-xl border border-[var(--success-border)] bg-[var(--success-soft)] p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--success)]">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>已保存到专题：{result.dossier.title}</span>
                </div>
                <p className="text-sm text-[var(--text-primary)] leading-relaxed">
                  {result.thesis_card.core_claim}
                </p>
              </div>
              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-sm font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] transition-colors"
                >
                  继续阅读
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onGoToDossiers();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors"
                >
                  <span>查看笔记</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="flex flex-col gap-4"
            >
              {/* Topic Destination */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-4 text-sm">
                  <label className="inline-flex items-center gap-2 text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="radio"
                      name="dossierMode"
                      checked={targetMode === "existing"}
                      onChange={() => setTargetMode("existing")}
                      disabled={dossiers.length === 0}
                      className="accent-[var(--accent)]"
                    />
                    <span>添加到已有专题</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="radio"
                      name="dossierMode"
                      checked={targetMode === "new"}
                      onChange={() => setTargetMode("new")}
                      className="accent-[var(--accent)]"
                    />
                    <span>新建专题</span>
                  </label>
                </div>

                {targetMode === "existing" && dossiers.length > 0 ? (
                  <select
                    aria-label="选择目标专题"
                    value={selectedDossierId}
                    onChange={(e) => setSelectedDossierId(e.target.value)}
                    className={INPUT_CLASS}
                  >
                    {dossiers.map((d) => (
                      <option key={d.id} value={d.id}>
                        [{DOMAIN_LABELS[d.domain]}] {d.title}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="输入专题名称，例如：美联储利率与流动性"
                    aria-label="新专题标题"
                    className={INPUT_CLASS}
                  />
                )}
              </div>

              {/* Core Claim & Source Paragraph */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-3 space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    核心观点
                  </label>
                  <input
                    type="text"
                    value={coreClaim}
                    onChange={(e) => setCoreClaim(e.target.value)}
                    aria-label="核心观点"
                    placeholder="用一句话概括核心观点"
                    className={INPUT_CLASS}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    来源段落
                  </label>
                  <input
                    type="text"
                    value={anchor}
                    onChange={(e) => setAnchor(e.target.value)}
                    aria-label="来源段落"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              {/* Key Points */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  逻辑要点（每行一条）
                </label>
                <textarea
                  rows={3}
                  value={dominoesText}
                  onChange={(e) => setDominoesText(e.target.value)}
                  aria-label="逻辑要点"
                  className={`${INPUT_CLASS} resize-y`}
                />
              </div>

              {/* Counter Argument */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  反方观点 / 局限（可选）
                </label>
                <textarea
                  rows={2}
                  value={counterSteelman}
                  onChange={(e) => setCounterSteelman(e.target.value)}
                  aria-label="反方观点"
                  placeholder="记录可能的反方看法或前提局限"
                  className={`${INPUT_CLASS} resize-y`}
                />
              </div>

              {/* Foreign Expressions */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  重点外语表达（逗号分隔）
                </label>
                <input
                  type="text"
                  value={expressionsText}
                  onChange={(e) => setExpressionsText(e.target.value)}
                  aria-label="重点外语表达"
                  className={INPUT_CLASS}
                />
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2 text-xs text-[var(--danger)]"
                >
                  {errorMsg}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-sm font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors"
                >
                  <BookmarkPlus className="w-4 h-4" />
                  {isSubmitting ? "正在保存..." : "保存笔记"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
