import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Gem, X } from "lucide-react";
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
  const [newSlug, setNewSlug] = useState("");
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
    setNewSlug("");
    setResult(null);
    setErrorMsg(null);
  }, [isOpen, paragraphAnchor, domain, dossiers, initialDraft]);

  if (!isOpen) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const claim = coreClaim.trim();
    if (!claim) {
      setErrorMsg("请填写核心因果断言 (core_claim)。");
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
        dossier_slug: chosenExisting
          ? chosenExisting.slug
          : newSlug.trim() || undefined,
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
      setErrorMsg(err instanceof Error ? err.message : "提纯入库失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="一键提纯入库 Dossier"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
    >
      <div className="terminal-panel w-full max-w-xl rounded-xl p-4 shadow-2xl border border-amber-500/40 flex flex-col gap-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <Gem className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              💎 一键提纯入库 · Dossier 论点卡
            </h3>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-amber-300">
              {DOMAIN_LABELS[domain]}
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭提纯弹窗"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-200 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {result ? (
          <div className="flex flex-col gap-3 py-2">
            <div className="rounded-md border border-emerald-500/50 bg-emerald-500/10 p-3 text-xs text-emerald-200 space-y-1">
              <div className="font-semibold text-sm">
                已提纯并写入卷宗：{result.dossier.title}
              </div>
              <div>
                论点卡：{result.thesis_card.core_claim}（锚点 #
                {result.thesis_card.paragraph_anchor}）
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600"
              >
                留在工作台
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToDossiers();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs bg-amber-600 hover:bg-amber-500 text-white font-medium"
              >
                <span>前往 Dossiers 卷宗</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-2.5">
            <div className="flex items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                <input
                  type="radio"
                  name="dossierMode"
                  checked={targetMode === "existing"}
                  onChange={() => setTargetMode("existing")}
                  disabled={dossiers.length === 0}
                />
                <span>归入现有母题卷宗</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                <input
                  type="radio"
                  name="dossierMode"
                  checked={targetMode === "new"}
                  onChange={() => setTargetMode("new")}
                />
                <span>新建母题卷宗</span>
              </label>
            </div>

            {targetMode === "existing" && dossiers.length > 0 ? (
              <select
                aria-label="选择目标卷宗"
                value={selectedDossierId}
                onChange={(e) => setSelectedDossierId(e.target.value)}
                className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
              >
                {dossiers.map((d) => (
                  <option key={d.id} value={d.id}>
                    [{DOMAIN_LABELS[d.domain]}] {d.title} ({d.slug})
                  </option>
                ))}
              </select>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="新卷宗名称（如：日银利率转向与全球套息）"
                  aria-label="新卷宗标题"
                  className="rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="卷宗 Slug（如：boj-carry-trade）"
                  aria-label="新卷宗 Slug"
                  className="rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 font-mono"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">
                  核心因果断言 (Core Claim)
                </label>
                <input
                  type="text"
                  value={coreClaim}
                  onChange={(e) => setCoreClaim(e.target.value)}
                  aria-label="核心因果断言"
                  className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  原文段落锚点
                </label>
                <input
                  type="text"
                  value={anchor}
                  onChange={(e) => setAnchor(e.target.value)}
                  aria-label="原文段落锚点"
                  className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                因果骨牌链（每行一环）
              </label>
              <textarea
                rows={3}
                value={dominoesText}
                onChange={(e) => setDominoesText(e.target.value)}
                aria-label="因果骨牌链"
                className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                最强反方 Steelman / 隐含前提漏洞
              </label>
              <textarea
                rows={2}
                value={counterSteelman}
                onChange={(e) => setCounterSteelman(e.target.value)}
                aria-label="最强反方 Steelman"
                className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                绑定核心外语表达（英文逗号分隔）
              </label>
              <input
                type="text"
                value={expressionsText}
                onChange={(e) => setExpressionsText(e.target.value)}
                aria-label="核心外语表达"
                className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </div>

            {errorMsg && (
              <div className="rounded border border-rose-500/50 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300">
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold"
              >
                <Gem className="w-3.5 h-3.5" />
                {isSubmitting ? "正在提纯入库..." : "确认提纯入库"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
