import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  BookMarked,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  Plus,
  Scale,
  X,
} from "lucide-react";
import type {
  Domain,
  DossierRow,
  StudyArticleRow,
} from "@polyglot-intel/contracts";
import {
  buildDossierMarkdown,
  copyMarkdownToClipboard,
  type ExportMarkdownResult,
} from "@/lib/markdownExporter";
import { useAppStore } from "@/store/useAppStore";
import { registerAndroidBackHandler } from "@/features/reader";
import { PurifyModal } from "@/features/workbench/PurifyModal";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import { DossierTimeline } from "./DossierTimeline";
import { SteelmanWall } from "./SteelmanWall";

const EMPTY_NOTE_DRAFT = {
  coreClaim: "",
  causalDominoes: [] as string[],
  counterSteelman: "",
  keyForeignExpressions: [] as string[],
  lemmas: [] as string[],
};

export interface DossiersViewProps {
  onJumpToParagraph?: (articleId: string, paragraphId: string) => void;
  onJumpToWorkbench?: () => void;
}

type DomainFilter = "all" | Domain;
type ViewMode = "timeline" | "steelman";

const DOMAIN_FILTERS: Array<{ value: DomainFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "finance", label: "金融" },
  { value: "politics", label: "政治" },
  { value: "ai", label: "AI" },
];

const DOMAIN_LABEL: Record<Domain, string> = {
  finance: "金融",
  politics: "政治",
  ai: "AI",
};

export function DossiersView({
  onJumpToParagraph,
  onJumpToWorkbench,
}: DossiersViewProps) {
  const dossiers = useAppStore((s) => s.dossiers);
  const thesisCards = useAppStore((s) => s.thesisCards);
  const articles = useAppStore((s) => s.articles);
  const activeArticleId = useAppStore((s) => s.activeArticleId);
  const purifyToDossier = useAppStore((s) => s.purifyToDossier);
  const exportDossierMarkdown = useAppStore((s) => s.exportDossierMarkdown);
  const reviewThesisCard = useAppStore((s) => s.reviewThesisCard);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);

  const [domainFilter, setDomainFilter] = useState<DomainFilter>("all");
  const [selectedDossierId, setSelectedDossierId] = useState<string | null>(
    dossiers[0]?.id ?? null
  );
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("timeline");
  const [isExporting, setIsExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ExportMarkdownResult | null>(
    null
  );
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

  const filteredDossiers = useMemo(() => {
    if (domainFilter === "all") return dossiers;
    return dossiers.filter((d) => d.domain === domainFilter);
  }, [dossiers, domainFilter]);

  useEffect(() => {
    if (filteredDossiers.length === 0) {
      setSelectedDossierId(null);
      setMobileShowDetail(false);
      return;
    }
    const stillVisible = filteredDossiers.some(
      (d) => d.id === selectedDossierId
    );
    if (!stillVisible) {
      setSelectedDossierId(filteredDossiers[0].id);
      setExportResult(null);
      setShowMarkdownPreview(false);
    }
  }, [filteredDossiers, selectedDossierId]);

  const activeDossier = useMemo(
    () =>
      filteredDossiers.find((d) => d.id === selectedDossierId) ??
      filteredDossiers[0] ??
      null,
    [filteredDossiers, selectedDossierId]
  );

  const dossiersById = useMemo(() => {
    const map: Record<string, DossierRow> = {};
    for (const d of dossiers) {
      map[d.id] = d;
    }
    return map;
  }, [dossiers]);

  const articlesById = useMemo(() => {
    const map: Record<string, StudyArticleRow> = {};
    for (const a of articles) {
      map[a.id] = a;
    }
    return map;
  }, [articles]);

  const activeCards = useMemo(() => {
    if (!activeDossier) return [];
    return thesisCards.filter((c) => c.dossier_id === activeDossier.id);
  }, [thesisCards, activeDossier]);

  // Register Android back handler when mobile detail pane is open so hardware back returns to dossier list
  useEffect(() => {
    if (!mobileShowDetail) return;
    return registerAndroidBackHandler(() => {
      setMobileShowDetail(false);
      return true;
    });
  }, [mobileShowDetail]);

  const handleExport = async () => {
    if (!activeDossier) return;
    setIsExporting(true);
    try {
      const res = await exportDossierMarkdown(activeDossier.id);
      if (res) {
        setExportResult(res);
        setShowMarkdownPreview(true);
      }
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyMarkdown = async (markdownOverride?: string) => {
    const content =
      markdownOverride ??
      exportResult?.markdown ??
      (activeDossier
        ? buildDossierMarkdown(activeDossier, activeCards, articlesById)
        : "");
    if (!content) return;
    await copyMarkdownToClipboard(content);
    setCopiedMarkdown(true);
    setTimeout(() => setCopiedMarkdown(false), 1800);
  };

  const handleJumpToSource = async (
    articleId: string,
    paragraphAnchor: string
  ) => {
    writePendingWorkbenchAnchor({ articleId, paragraphId: paragraphAnchor });
    await selectArticle(articleId);
    setCommuteSubView("reader");
    onJumpToParagraph?.(articleId, paragraphAnchor);
    onJumpToWorkbench?.();
    setDesktopTab("workbench");
  };

  const handleSelectDossier = (dossierId: string) => {
    setSelectedDossierId(dossierId);
    setExportResult(null);
    setShowMarkdownPreview(false);
    setMobileShowDetail(true);
  };

  return (
    <div
      data-testid="dossiers-view"
      className="max-w-[1080px] mx-auto px-4 sm:px-6 py-5 lg:py-7"
    >
      <div className="flex flex-col lg:flex-row lg:items-start gap-6 lg:gap-8">
        {/* Left Topic List: slim 280px pane on desktop; single-column list on mobile */}
        <aside
          data-testid="dossiers-list-pane"
          className={`w-full lg:w-[280px] lg:shrink-0 flex flex-col gap-4 ${
            mobileShowDetail ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookMarked className="w-4 h-4 text-[var(--accent)]" />
              <h1 className="text-xl lg:text-lg font-semibold text-[var(--text-primary)] tracking-tight">
                专题笔记
              </h1>
              <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                {filteredDossiers.length} 个
              </span>
            </div>
            <button
              type="button"
              data-testid="create-note-btn"
              onClick={() => setIsCreateModalOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[var(--accent-soft)] hover:bg-[var(--accent)] text-[var(--accent)] hover:text-white text-xs font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建笔记</span>
            </button>
          </div>

          {/* Domain Filter Pills */}
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label="笔记分类筛选"
          >
            {DOMAIN_FILTERS.map((opt) => {
              const isActive = domainFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setDomainFilter(opt.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                    isActive
                      ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {filteredDossiers.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-8 text-center text-sm text-[var(--text-tertiary)]">
              该分类暂无笔记
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-[var(--shadow-xs)]">
              {filteredDossiers.map((dossier) => {
                const cardCount = thesisCards.filter(
                  (c) => c.dossier_id === dossier.id
                ).length;
                const isSelected = activeDossier?.id === dossier.id;
                return (
                  <li key={dossier.id}>
                    <button
                      type="button"
                      data-testid={`dossier-item-${dossier.slug}`}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => handleSelectDossier(dossier.id)}
                      className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                        isSelected
                          ? "bg-[var(--accent-soft)]/70"
                          : "hover:bg-[var(--bg-subtle)]/70"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                            isSelected
                              ? "bg-[var(--bg-surface)] text-[var(--accent)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {DOMAIN_LABEL[dossier.domain]}
                        </span>
                        <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                          {cardCount} 条笔记
                        </span>
                      </div>
                      <div
                        className={`text-sm font-semibold leading-snug ${
                          isSelected
                            ? "text-[var(--accent)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {dossier.title}
                      </div>
                      {dossier.evolving_synthesis && (
                        <p className="mt-1 text-xs text-[var(--text-tertiary)] line-clamp-2 leading-relaxed">
                          {dossier.evolving_synthesis}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Right Detail Canvas: max-w-[740px] on desktop; drill-down with back bar on mobile */}
        <section
          data-testid="dossiers-detail-pane"
          className={`flex-1 min-w-0 max-w-[740px] w-full flex flex-col gap-5 ${
            mobileShowDetail ? "flex" : "hidden lg:flex"
          }`}
        >
          {/* Mobile Drill-Down Back Bar */}
          <div className="lg:hidden flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <button
              type="button"
              data-testid="dossiers-mobile-back"
              onClick={() => setMobileShowDetail(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] min-h-[36px] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>返回专题列表</span>
            </button>
            {activeDossier && (
              <span className="text-xs text-[var(--text-tertiary)]">
                {DOMAIN_LABEL[activeDossier.domain]}
              </span>
            )}
          </div>

          {activeDossier ? (
            <>
              {/* Clean Editorial Detail Header */}
              <header className="flex flex-col gap-4 border-b border-[var(--border-subtle)] pb-5">
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-tertiary)]">
                    <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] font-medium">
                      {DOMAIN_LABEL[activeDossier.domain]}
                    </span>
                    <span className="tabular-nums">
                      {activeCards.length} 条笔记
                    </span>
                    {activeDossier.updated_at && (
                      <span className="tabular-nums">
                        · 更新于 {activeDossier.updated_at.slice(0, 10)}
                      </span>
                    )}
                  </div>

                  <h2
                    className="text-2xl font-bold text-[var(--text-primary)] tracking-tight leading-snug"
                    style={{ fontFamily: "var(--font-serif)" }}
                  >
                    {activeDossier.title}
                  </h2>
                </div>

                {activeDossier.evolving_synthesis && (
                  <div className="rounded-xl bg-[var(--bg-subtle)] px-4 py-3 text-sm leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text-primary)] mr-1.5">
                      专题小结：
                    </span>
                    {activeDossier.evolving_synthesis}
                  </div>
                )}

                {/* Segmented Toggle + Quiet Export Action */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div
                    className="inline-flex items-center rounded-full bg-[var(--bg-subtle)] p-1 gap-1"
                    role="tablist"
                    aria-label="笔记视图切换"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "timeline"}
                      onClick={() => setViewMode("timeline")}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer ${
                        viewMode === "timeline"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>时间线</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "steelman"}
                      onClick={() => setViewMode("steelman")}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer ${
                        viewMode === "steelman"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Scale className="w-3.5 h-3.5" />
                      <span>正反对比</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="copy-markdown-btn"
                      onClick={() => void handleCopyMarkdown()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      {copiedMarkdown ? (
                        <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedMarkdown ? "已复制" : "复制 Markdown"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="export-markdown-btn"
                      disabled={isExporting}
                      onClick={() => void handleExport()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] disabled:opacity-50 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{isExporting ? "导出中..." : "导出 Markdown"}</span>
                    </button>
                  </div>
                </div>
              </header>

              {/* Collapsible Markdown Export Panel (shown on demand after export) */}
              {exportResult && (
                <div
                  data-testid="markdown-export-status"
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)] flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-[var(--success)]">
                      <FileText className="w-4 h-4 shrink-0" />
                      <span className="font-medium">已导出至</span>
                      <code
                        className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                        style={{ fontFamily: "var(--font-mono)" }}
                      >
                        {exportResult.file_path}
                      </code>
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--success-soft)] text-[var(--success)]"
                        style={{ fontFamily: "var(--font-mono)" }}
                      >
                        {exportResult.mode}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyMarkdown(exportResult.markdown)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        {copiedMarkdown ? (
                          <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedMarkdown ? "已复制" : "复制全文"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowMarkdownPreview((v) => !v)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{showMarkdownPreview ? "收起预览" : "展开预览"}</span>
                      </button>
                      <button
                        type="button"
                        aria-label="关闭导出提示"
                        onClick={() => {
                          setExportResult(null);
                          setShowMarkdownPreview(false);
                        }}
                        className="p-1 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {exportResult.nativeSavedPath && (
                    <div
                      data-testid="native-saved-path"
                      className="text-xs text-[var(--text-secondary)]"
                    >
                      已保存至本机文件：
                      <code
                        style={{ fontFamily: "var(--font-mono)" }}
                        className="ml-1 text-[var(--text-primary)]"
                      >
                        {exportResult.nativeSavedPath}
                      </code>
                    </div>
                  )}

                  {showMarkdownPreview && (
                    <pre
                      data-testid="markdown-preview"
                      style={{ fontFamily: "var(--font-mono)" }}
                      className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-3.5 text-xs text-[var(--text-secondary)] overflow-x-auto max-h-64 whitespace-pre-wrap leading-relaxed"
                    >
                      {exportResult.markdown}
                    </pre>
                  )}
                </div>
              )}

              {viewMode === "timeline" ? (
                <DossierTimeline
                  cards={activeCards}
                  articlesById={articlesById}
                  onReviewCard={reviewThesisCard}
                  onJumpToSource={handleJumpToSource}
                />
              ) : (
                <SteelmanWall
                  cards={activeCards}
                  selectedDossierId={activeDossier.id}
                  dossiersById={dossiersById}
                  articlesById={articlesById}
                  onJumpToSource={handleJumpToSource}
                />
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-12 text-center space-y-3">
              <p className="text-sm text-[var(--text-tertiary)]">
                从左侧选择一个专题，或新建一条阅读笔记。
              </p>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent-soft)] hover:bg-[var(--accent)] text-[var(--accent)] hover:text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建笔记</span>
              </button>
            </div>
          )}
        </section>
      </div>

      <PurifyModal
        isOpen={isCreateModalOpen}
        articleId={activeArticleId ?? articles[0]?.id ?? "manual-note"}
        paragraphAnchor="p1"
        domain={
          activeDossier?.domain ??
          (domainFilter !== "all" ? domainFilter : "finance")
        }
        dossiers={dossiers}
        initialDraft={EMPTY_NOTE_DRAFT}
        onPurify={purifyToDossier}
        onClose={() => setIsCreateModalOpen(false)}
        onGoToDossiers={() => setIsCreateModalOpen(false)}
      />
    </div>
  );
}
