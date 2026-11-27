import { useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Link2,
  Upload,
} from "lucide-react";
import type {
  CoreLang,
  Domain,
  IngestBookmarkletRequest,
  IngestPdfMeta,
  IngestUrlRequest,
  StudyArticleRow,
  StudyBundle,
} from "@polyglot-intel/contracts";

export interface IngestionPanelProps {
  onIngestUrl: (
    req: IngestUrlRequest
  ) => Promise<{ article: StudyArticleRow; bundle: StudyBundle }>;
  onIngestBookmarklet: (
    req: IngestBookmarkletRequest
  ) => Promise<{ article: StudyArticleRow; bundle: StudyBundle }>;
  onIngestPdf: (
    file: File | Blob,
    meta?: IngestPdfMeta
  ) => Promise<{ article: StudyArticleRow; bundle: StudyBundle }>;
}

type IngestTab = "url" | "bookmarklet" | "pdf";

const BOOKMARKLET_SNIPPET =
  "javascript:(function(){fetch('http://127.0.0.1:8787/api/ingest/bookmarklet',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:location.href,title:document.title,content_text:document.body.innerText.slice(0,12000)})});})();";

function isPdfFile(file: File): boolean {
  return (
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}

export function IngestionPanel({
  onIngestUrl,
  onIngestBookmarklet,
  onIngestPdf,
}: IngestionPanelProps) {
  const [isExpanded, setIsExpanded] = useState(true);
  const [activeTab, setActiveTab] = useState<IngestTab>("url");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // URL form
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [urlDomain, setUrlDomain] = useState<Domain>("finance");
  const [urlLang, setUrlLang] = useState<CoreLang>("en");

  // Bookmarklet form
  const [bmUrl, setBmUrl] = useState("");
  const [bmTitle, setBmTitle] = useState("");
  const [bmContent, setBmContent] = useState("");
  const [bmDomain, setBmDomain] = useState<Domain>("finance");
  const [bmLang, setBmLang] = useState<CoreLang>("en");
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // PDF form
  const [pdfTitle, setPdfTitle] = useState("");
  const [pdfDomain, setPdfDomain] = useState<Domain>("ai");
  const [isDragActive, setIsDragActive] = useState(false);

  const handleUrlSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setErrorMsg("请输入有效的外刊或研报 URL。");
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsSubmitting(true);
    try {
      const res = await onIngestUrl({
        url: trimmed,
        title: urlTitle.trim() || undefined,
        domain: urlDomain,
        lang: urlLang,
        is_pinned: true,
      });
      setSuccessMsg(`已投喂并置顶：${res.article.title}`);
      setUrlInput("");
      setUrlTitle("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "URL 投喂失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBookmarkletSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedUrl = bmUrl.trim();
    if (!trimmedUrl) {
      setErrorMsg("请输入剪藏来源 URL。");
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsSubmitting(true);
    try {
      const res = await onIngestBookmarklet({
        url: trimmedUrl,
        title: bmTitle.trim() || undefined,
        content_text: bmContent.trim() || undefined,
        domain: bmDomain,
        lang: bmLang,
      });
      setSuccessMsg(`已接收书签剪藏：${res.article.title}`);
      setBmUrl("");
      setBmTitle("");
      setBmContent("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "书签剪藏投喂失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  const processPdfFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (!isPdfFile(file)) {
      setSuccessMsg(null);
      setErrorMsg(`仅支持 .pdf 文件，当前文件「${file.name}」格式不符。`);
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsSubmitting(true);
    try {
      const res = await onIngestPdf(file, {
        domain: pdfDomain,
        title: pdfTitle.trim() || file.name,
      });
      setSuccessMsg(`已解析置顶 PDF：${res.article.title}`);
      setPdfTitle("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "PDF 上传解析失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePdfDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragActive(false);
    const file = e.dataTransfer?.files?.[0];
    await processPdfFile(file);
  };

  const handlePdfInputChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    await processPdfFile(file);
    e.target.value = "";
  };

  const handleCopySnippet = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(BOOKMARKLET_SNIPPET);
      }
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      setCopiedSnippet(true);
    }
  };

  return (
    <section
      className="terminal-panel rounded-lg p-3 flex flex-col gap-2.5"
      aria-label="情报投喂面板"
    >
      <button
        type="button"
        onClick={() => setIsExpanded((v) => !v)}
        className="flex items-center justify-between w-full text-left"
      >
        <div className="flex items-center gap-2">
          <Upload className="w-4 h-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-slate-100">投喂新情报</h2>
        </div>
        {isExpanded ? (
          <ChevronUp className="w-4 h-4 text-slate-400" />
        ) : (
          <ChevronDown className="w-4 h-4 text-slate-400" />
        )}
      </button>

      {isExpanded && (
        <>
          <div className="grid grid-cols-3 gap-1" role="tablist" aria-label="投喂通道">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "url"}
              onClick={() => {
                setActiveTab("url");
                setErrorMsg(null);
              }}
              className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded text-xs border transition-colors ${
                activeTab === "url"
                  ? "bg-sky-500/20 text-sky-300 border-sky-500/50"
                  : "bg-slate-900/60 text-slate-400 border-slate-700/60 hover:text-slate-200"
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              URL 投喂
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "bookmarklet"}
              onClick={() => {
                setActiveTab("bookmarklet");
                setErrorMsg(null);
              }}
              className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded text-xs border transition-colors ${
                activeTab === "bookmarklet"
                  ? "bg-sky-500/20 text-sky-300 border-sky-500/50"
                  : "bg-slate-900/60 text-slate-400 border-slate-700/60 hover:text-slate-200"
              }`}
            >
              <Bookmark className="w-3.5 h-3.5" />
              书签剪藏
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "pdf"}
              onClick={() => {
                setActiveTab("pdf");
                setErrorMsg(null);
              }}
              className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded text-xs border transition-colors ${
                activeTab === "pdf"
                  ? "bg-sky-500/20 text-sky-300 border-sky-500/50"
                  : "bg-slate-900/60 text-slate-400 border-slate-700/60 hover:text-slate-200"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              PDF 拖拽
            </button>
          </div>

          {activeTab === "url" && (
            <form onSubmit={handleUrlSubmit} className="flex flex-col gap-2">
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/article"
                aria-label="情报文章 URL"
                className="w-full rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <input
                type="text"
                value={urlTitle}
                onChange={(e) => setUrlTitle(e.target.value)}
                placeholder="可选标题（留空自动提取）"
                aria-label="可选文章标题"
                className="w-full rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label="URL 领域"
                  value={urlDomain}
                  onChange={(e) => setUrlDomain(e.target.value as Domain)}
                  className="rounded bg-slate-950/80 border border-slate-700 px-2 py-1.5 text-xs text-slate-200"
                >
                  <option value="finance">金融经济</option>
                  <option value="politics">社会政治</option>
                  <option value="ai">AI 发展</option>
                </select>
                <select
                  aria-label="URL 语种"
                  value={urlLang}
                  onChange={(e) => setUrlLang(e.target.value as CoreLang)}
                  className="rounded bg-slate-950/80 border border-slate-700 px-2 py-1.5 text-xs text-slate-200"
                >
                  <option value="en">英语 (EN)</option>
                  <option value="ja">日语 (JA)</option>
                  <option value="de">德语 (DE)</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-50 py-1.5 text-xs font-medium text-white transition-colors"
              >
                {isSubmitting ? "正在投喂解析..." : "投喂并置顶精读"}
              </button>
            </form>
          )}

          {activeTab === "bookmarklet" && (
            <form
              onSubmit={handleBookmarkletSubmit}
              className="flex flex-col gap-2"
            >
              <div className="rounded bg-slate-950/90 border border-slate-800 p-2">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[11px] text-slate-400">
                    浏览器一键剪藏书签脚本
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet()}
                    className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedSnippet ? "已复制" : "复制脚本"}
                  </button>
                </div>
                <code className="block text-[10px] font-mono text-slate-400 break-all line-clamp-2">
                  {BOOKMARKLET_SNIPPET}
                </code>
              </div>

              <input
                type="url"
                value={bmUrl}
                onChange={(e) => setBmUrl(e.target.value)}
                placeholder="剪藏原文链接 URL"
                aria-label="剪藏原文 URL"
                className="w-full rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <input
                type="text"
                value={bmTitle}
                onChange={(e) => setBmTitle(e.target.value)}
                placeholder="剪藏页面标题"
                aria-label="剪藏标题"
                className="w-full rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <textarea
                rows={3}
                value={bmContent}
                onChange={(e) => setBmContent(e.target.value)}
                placeholder="粘贴合法订阅页正文摘录（可选）"
                aria-label="剪藏正文文本"
                className="w-full rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label="剪藏领域"
                  value={bmDomain}
                  onChange={(e) => setBmDomain(e.target.value as Domain)}
                  className="rounded bg-slate-950/80 border border-slate-700 px-2 py-1.5 text-xs text-slate-200"
                >
                  <option value="finance">金融经济</option>
                  <option value="politics">社会政治</option>
                  <option value="ai">AI 发展</option>
                </select>
                <select
                  aria-label="剪藏语种"
                  value={bmLang}
                  onChange={(e) => setBmLang(e.target.value as CoreLang)}
                  className="rounded bg-slate-950/80 border border-slate-700 px-2 py-1.5 text-xs text-slate-200"
                >
                  <option value="en">英语 (EN)</option>
                  <option value="ja">日语 (JA)</option>
                  <option value="de">德语 (DE)</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-50 py-1.5 text-xs font-medium text-white transition-colors"
              >
                {isSubmitting ? "正在接收剪藏..." : "提交书签剪藏"}
              </button>
            </form>
          )}

          {activeTab === "pdf" && (
            <div className="flex flex-col gap-2">
              <input
                type="text"
                value={pdfTitle}
                onChange={(e) => setPdfTitle(e.target.value)}
                placeholder="可选研报/论文标题"
                aria-label="PDF 标题"
                className="w-full rounded bg-slate-950/80 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <select
                aria-label="PDF 领域"
                value={pdfDomain}
                onChange={(e) => setPdfDomain(e.target.value as Domain)}
                className="rounded bg-slate-950/80 border border-slate-700 px-2 py-1.5 text-xs text-slate-200"
              >
                <option value="ai">AI 发展</option>
                <option value="finance">金融经济</option>
                <option value="politics">社会政治</option>
              </select>

              <div
                data-testid="pdf-dropzone"
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragActive(true);
                }}
                onDragLeave={() => setIsDragActive(false)}
                onDrop={(e) => void handlePdfDrop(e)}
                className={`rounded-md border-2 border-dashed p-4 text-center transition-colors ${
                  isDragActive
                    ? "border-sky-400 bg-sky-500/15"
                    : "border-slate-700 bg-slate-950/60 hover:border-slate-500"
                }`}
              >
                <FileText className="w-6 h-6 text-sky-400 mx-auto mb-1.5" />
                <p className="text-xs text-slate-300">
                  将 .pdf 论文或机构研报拖入此处
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 mb-2">
                  纯 CPU Docling 洗稿 · 图表与公式直觉提炼
                </p>
                <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs text-slate-200 cursor-pointer">
                  <span>选择本地 PDF</span>
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    aria-label="选择本地 PDF 文件"
                    onChange={(e) => void handlePdfInputChange(e)}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded border border-rose-500/50 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300"
            >
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div
              role="status"
              className="rounded border border-emerald-500/50 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-300"
            >
              {successMsg}
            </div>
          )}
        </>
      )}
    </section>
  );
}
