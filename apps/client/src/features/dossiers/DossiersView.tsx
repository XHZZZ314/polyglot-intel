import { useEffect, useMemo, useState } from "react";
import {
  BookMarked,
  Clock,
  Download,
  Eye,
  FileCode2,
  Scale,
} from "lucide-react";
import type {
  Domain,
  DossierRow,
  StudyArticleRow,
} from "@polyglot-intel/contracts";
import type { ExportMarkdownResult } from "@/lib/markdownExporter";
import { useAppStore } from "@/store/useAppStore";
import { writePendingWorkbenchAnchor } from "@/features/workbench/types";
import { DossierTimeline } from "./DossierTimeline";
import { SteelmanWall } from "./SteelmanWall";

export interface DossiersViewProps {
  onJumpToParagraph?: (articleId: string, paragraphId: string) => void;
}

type DomainFilter = "all" | Domain;
type ViewMode = "timeline" | "steelman";

const DOMAIN_FILTERS: Array<{ value: DomainFilter; label: string }> = [
  { value: "all", label: "全部领域" },
  { value: "finance", label: "金融经济" },
  { value: "politics", label: "社会政治" },
  { value: "ai", label: "AI 发展" },
];

const DOMAIN_BADGE: Record<Domain, string> = {
  finance: "金融经济",
  politics: "社会政治",
  ai: "AI 发展",
};

export function DossiersView({ onJumpToParagraph }: DossiersViewProps) {
  const dossiers = useAppStore((s) => s.dossiers);
  const thesisCards = useAppStore((s) => s.thesisCards);
  const articles = useAppStore((s) => s.articles);
  const exportDossierMarkdown = useAppStore((s) => s.exportDossierMarkdown);
  const reviewThesisCard = useAppStore((s) => s.reviewThesisCard);
  const selectArticle = useAppStore((s) => s.selectArticle);
  const setDesktopTab = useAppStore((s) => s.setDesktopTab);

  const [domainFilter, setDomainFilter] = useState<DomainFilter>("all");
  const [selectedDossierId, setSelectedDossierId] = useState<string | null>(
    dossiers[0]?.id ?? null
  );
  const [viewMode, setViewMode] = useState<ViewMode>("timeline");
  const [isExporting, setIsExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ExportMarkdownResult | null>(
    null
  );
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);

  const filteredDossiers = useMemo(() => {
    if (domainFilter === "all") return dossiers;
    return dossiers.filter((d) => d.domain === domainFilter);
  }, [dossiers, domainFilter]);

  useEffect(() => {
    if (filteredDossiers.length === 0) {
      setSelectedDossierId(null);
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

  const wallCards = useMemo(() => {
    const visibleIds = new Set(filteredDossiers.map((d) => d.id));
    return thesisCards.filter((c) => visibleIds.has(c.dossier_id));
  }, [thesisCards, filteredDossiers]);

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

  const handleJumpToSource = async (
    articleId: string,
    paragraphAnchor: string
  ) => {
    writePendingWorkbenchAnchor({ articleId, paragraphId: paragraphAnchor });
    await selectArticle(articleId);
    onJumpToParagraph?.(articleId, paragraphAnchor);
    setDesktopTab("workbench");
  };

  return (
    <div
      data-testid="dossiers-view"
      className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start"
    >
      {/* Left Sidebar: Domain Filter & Dossier List */}
      <aside className="lg:col-span-4 terminal-panel rounded-lg p-3 flex flex-col gap-3">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <div className="flex items-center gap-2">
            <BookMarked className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Dossier 母题活卷宗
            </h2>
          </div>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
            {filteredDossiers.length} 个卷宗
          </span>
        </div>

        <div className="flex flex-wrap gap-1" role="tablist" aria-label="卷宗领域筛选">
          {DOMAIN_FILTERS.map((opt) => {
            const isActive = domainFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setDomainFilter(opt.value)}
                className={`px-2 py-1 rounded text-[11px] border transition-colors ${
                  isActive
                    ? "bg-amber-500/20 text-amber-300 border-amber-500/50"
                    : "bg-slate-900/60 text-slate-400 border-slate-700/60 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {filteredDossiers.length === 0 ? (
          <div className="rounded border border-dashed border-slate-700 p-4 text-center text-xs text-slate-400">
            该领域下暂无母题卷宗。
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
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
                    onClick={() => {
                      setSelectedDossierId(dossier.id);
                      setExportResult(null);
                      setShowMarkdownPreview(false);
                    }}
                    className={`w-full text-left rounded-md border p-2.5 transition-all ${
                      isSelected
                        ? "border-amber-400/80 bg-amber-500/10"
                        : "border-slate-700/70 bg-slate-900/60 hover:border-slate-500"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
                        {DOMAIN_BADGE[dossier.domain]}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {cardCount} 张论点卡
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-slate-100">
                      {dossier.title}
                    </div>
                    <div className="mt-1 text-[10px] font-mono text-sky-400/90">
                      [[{dossier.slug}]]
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      {/* Main Content: Evolving Synthesis, View Mode Toggle, Export & Timeline/Wall */}
      <main className="lg:col-span-8 terminal-panel rounded-lg p-4 flex flex-col gap-3.5">
        {activeDossier ? (
          <>
            <div className="flex flex-col gap-2 border-b border-slate-800 pb-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-slate-100">
                      {activeDossier.title}
                    </h2>
                    <span className="text-xs font-mono text-sky-400">
                      [[{activeDossier.slug}]]
                    </span>
                  </div>
                  {activeDossier.evolving_synthesis && (
                    <p className="mt-1.5 text-xs text-slate-300 leading-relaxed">
                      <span className="text-amber-300 font-medium">
                        演化脉络综述：
                      </span>
                      {activeDossier.evolving_synthesis}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => void handleExport()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {isExporting
                      ? "正在导出..."
                      : "导出 [[wikilink]] Markdown"}
                  </span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5" role="tablist" aria-label="卷宗视图切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "timeline"}
                    onClick={() => setViewMode("timeline")}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs border transition-colors ${
                      viewMode === "timeline"
                        ? "bg-amber-500/20 text-amber-300 border-amber-500/50"
                        : "bg-slate-900/60 text-slate-400 border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5" />
                    时间轴视图
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "steelman"}
                    onClick={() => setViewMode("steelman")}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs border transition-colors ${
                      viewMode === "steelman"
                        ? "bg-amber-500/20 text-amber-300 border-amber-500/50"
                        : "bg-slate-900/60 text-slate-400 border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    <Scale className="w-3.5 h-3.5" />
                    正反方立场碰撞墙
                  </button>
                </div>

                {activeDossier.updated_at && (
                  <span className="text-[11px] font-mono text-slate-500">
                    更新于 {activeDossier.updated_at.slice(0, 10)}
                  </span>
                )}
              </div>
            </div>

            {exportResult && (
              <div
                data-testid="markdown-export-status"
                className="rounded-md border border-emerald-500/40 bg-emerald-950/20 p-3 flex flex-col gap-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-emerald-300">
                    <FileCode2 className="w-4 h-4" />
                    <span>
                      已导出至{" "}
                      <code className="font-mono text-emerald-200">
                        {exportResult.file_path}
                      </code>
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 font-mono">
                      {exportResult.mode}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowMarkdownPreview((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{showMarkdownPreview ? "收起预览" : "预览 Markdown"}</span>
                  </button>
                </div>

                {showMarkdownPreview && (
                  <pre
                    data-testid="markdown-preview"
                    className="rounded bg-slate-950/90 border border-slate-800 p-2.5 text-[11px] font-mono text-slate-200 overflow-x-auto max-h-60 whitespace-pre-wrap"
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
                cards={wallCards}
                dossiersById={dossiersById}
                articlesById={articlesById}
                onJumpToSource={handleJumpToSource}
              />
            )}
          </>
        ) : (
          <div className="p-6 text-center text-xs text-slate-400">
            请在左侧选择或从工作台提纯创建母题卷宗。
          </div>
        )}
      </main>
    </div>
  );
}
