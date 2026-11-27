import {
  useMemo,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Link2,
  Loader2,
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
import { getEffectiveWorkerUrl } from "@/lib/appSettings";

export interface IngestionPanelProps {
  onIngestUrl: (
    req: IngestUrlRequest
  ) => Promise<{
    article: StudyArticleRow;
    bundle: StudyBundle;
    fetchWarning?: string;
  }>;
  onIngestBookmarklet: (
    req: IngestBookmarkletRequest
  ) => Promise<{ article: StudyArticleRow; bundle: StudyBundle }>;
  onIngestPdf: (
    file: File | Blob,
    meta?: IngestPdfMeta
  ) => Promise<{ article: StudyArticleRow; bundle: StudyBundle }>;
  onSuccess?: (result: {
    article: StudyArticleRow;
    bundle: StudyBundle;
  }) => void;
}

type IngestTab = "url" | "bookmarklet" | "pdf";
type LangChoice = "auto" | CoreLang;

function buildBookmarkletSnippet(): string {
  const configuredBase = getEffectiveWorkerUrl();
  const originBase =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "";
  const base = (configuredBase || originBase).replace(/\/+$/, "");
  const endpoint = `${base}/api/ingest/bookmarklet`;
  return `javascript:(function(){fetch('${endpoint}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:location.href,title:document.title,content_text:document.body.innerText.slice(0,12000)})});})();`;
}

function isPdfFile(file: File): boolean {
  return (
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}

const INPUT_CLASS =
  "w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none transition-colors";

const SELECT_CLASS =
  "rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none transition-colors";

export function IngestionPanel({
  onIngestUrl,
  onIngestBookmarklet,
  onIngestPdf,
  onSuccess,
}: IngestionPanelProps) {
  const [activeTab, setActiveTab] = useState<IngestTab>("url");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [urlFallbackOffer, setUrlFallbackOffer] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // URL tab state
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [urlDomain, setUrlDomain] = useState<Domain>("finance");
  const [urlLang, setUrlLang] = useState<LangChoice>("auto");

  // Paste / Bookmarklet tab state
  const [bmUrl, setBmUrl] = useState("");
  const [bmTitle, setBmTitle] = useState("");
  const [bmContent, setBmContent] = useState("");
  const [bmDomain, setBmDomain] = useState<Domain>("finance");
  const [bmLang, setBmLang] = useState<LangChoice>("auto");
  const [showSnippet, setShowSnippet] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // PDF tab state
  const [pdfTitle, setPdfTitle] = useState("");
  const [pdfDomain, setPdfDomain] = useState<Domain>("ai");
  const [pdfLang, setPdfLang] = useState<LangChoice>("auto");
  const [isDragActive, setIsDragActive] = useState(false);

  const bookmarkletSnippet = useMemo(() => buildBookmarkletSnippet(), []);

  const switchToPasteWithPrefill = (prefillUrl?: string) => {
    const targetUrl = (prefillUrl ?? urlInput).trim();
    if (targetUrl) {
      setBmUrl(targetUrl);
    }
    if (urlTitle.trim() && !bmTitle.trim()) {
      setBmTitle(urlTitle.trim());
    }
    setBmDomain(urlDomain);
    setBmLang(urlLang);
    setActiveTab("bookmarklet");
    setErrorMsg(null);
    setUrlFallbackOffer(null);
  };

  const handleUrlSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setErrorMsg("请输入有效的文章网页链接。");
      setUrlFallbackOffer(null);
      return;
    }
    setErrorMsg(null);
    setUrlFallbackOffer(null);
    setSuccessMsg(null);
    setStatusHint("正在抓取网页正文并自动分段...");
    setIsSubmitting(true);
    try {
      const res = await onIngestUrl({
        url: trimmed,
        title: urlTitle.trim() || undefined,
        domain: urlDomain,
        lang: urlLang === "auto" ? undefined : urlLang,
        is_pinned: true,
      });
      if (
        res.fetchWarning &&
        !res.fetchWarning.includes("当前处于离线模式")
      ) {
        setErrorMsg(res.fetchWarning);
        setUrlFallbackOffer(trimmed);
        return;
      }
      const paraCount = res.bundle.paragraphs.length;
      setSuccessMsg(
        `已导入文章：${res.article.title}${paraCount > 0 ? `（共 ${paraCount} 段）` : ""}`
      );
      setUrlInput("");
      setUrlTitle("");
      onSuccess?.(res);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "该网页可能存在访问限制或付费墙，暂无法直接抓取。"
      );
      setUrlFallbackOffer(trimmed);
    } finally {
      setIsSubmitting(false);
      setStatusHint(null);
    }
  };

  const handleBookmarkletSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedContent = bmContent.trim();
    const trimmedUrl = bmUrl.trim();
    if (!trimmedContent && !trimmedUrl) {
      setErrorMsg("请先粘贴文章正文内容，或填写原文链接。");
      return;
    }
    setErrorMsg(null);
    setUrlFallbackOffer(null);
    setSuccessMsg(null);
    setStatusHint("正在整理段落与重点词汇...");
    setIsSubmitting(true);
    try {
      const res = await onIngestBookmarklet({
        url: trimmedUrl,
        title: bmTitle.trim() || undefined,
        content_text: trimmedContent || undefined,
        domain: bmDomain,
        lang: bmLang === "auto" ? undefined : bmLang,
      });
      const paraCount = res.bundle.paragraphs.length;
      setSuccessMsg(
        `已导入正文：${res.article.title}${paraCount > 0 ? `（共 ${paraCount} 段）` : ""}`
      );
      setBmUrl("");
      setBmTitle("");
      setBmContent("");
      onSuccess?.(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "正文导入失败，请稍后重试。");
    } finally {
      setIsSubmitting(false);
      setStatusHint(null);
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
    setUrlFallbackOffer(null);
    setSuccessMsg(null);
    setStatusHint(`正在解析「${file.name}」中的正文与段落...`);
    setIsSubmitting(true);
    try {
      const pdfMeta: IngestPdfMeta & { lang?: CoreLang } = {
        domain: pdfDomain,
        title: pdfTitle.trim() || file.name,
        ...(pdfLang !== "auto" ? { lang: pdfLang } : {}),
      };
      const res = await onIngestPdf(file, pdfMeta);
      const paraCount = res.bundle.paragraphs.length;
      setSuccessMsg(
        `已导入 PDF：${res.article.title}（共提取 ${paraCount} 段）`
      );
      setPdfTitle("");
      onSuccess?.(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "PDF 上传解析失败，请稍后重试。");
    } finally {
      setIsSubmitting(false);
      setStatusHint(null);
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
        await navigator.clipboard.writeText(bookmarkletSnippet);
      }
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      setCopiedSnippet(true);
    }
  };

  return (
    <section
      className="flex flex-col gap-4"
      aria-label="导入文章表单"
    >
      {/* 3-Tab Segmented Control */}
      <div
        className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-subtle)]"
        role="tablist"
        aria-label="导入方式"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "url"}
          onClick={() => {
            setActiveTab("url");
            setErrorMsg(null);
          }}
          className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-[13px] font-medium transition-all ${
            activeTab === "url"
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Link2 className="w-3.5 h-3.5" />
          网页链接
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "bookmarklet"}
          onClick={() => {
            setActiveTab("bookmarklet");
            setErrorMsg(null);
          }}
          className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-[13px] font-medium transition-all ${
            activeTab === "bookmarklet"
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bookmark className="w-3.5 h-3.5" />
          粘贴正文
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "pdf"}
          onClick={() => {
            setActiveTab("pdf");
            setErrorMsg(null);
          }}
          className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-[13px] font-medium transition-all ${
            activeTab === "pdf"
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          上传 PDF
        </button>
      </div>

      {/* Tab 1: URL Import */}
      {activeTab === "url" && (
        <form onSubmit={handleUrlSubmit} className="flex flex-col gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              文章链接
            </label>
            <input
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://example.com/article"
              aria-label="文章链接"
              className={INPUT_CLASS}
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              文章标题（可选）
            </label>
            <input
              type="text"
              value={urlTitle}
              onChange={(e) => setUrlTitle(e.target.value)}
              placeholder="留空将自动识别标题"
              aria-label="文章标题（可选）"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                分类
              </label>
              <select
                aria-label="文章领域"
                value={urlDomain}
                onChange={(e) => setUrlDomain(e.target.value as Domain)}
                className={`w-full ${SELECT_CLASS}`}
              >
                <option value="finance">金融经济</option>
                <option value="politics">社会政治</option>
                <option value="ai">AI 发展</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                语种
              </label>
              <select
                aria-label="文章语种"
                value={urlLang}
                onChange={(e) => setUrlLang(e.target.value as LangChoice)}
                className={`w-full ${SELECT_CLASS}`}
              >
                <option value="auto">自动检测</option>
                <option value="en">英语</option>
                <option value="ja">日语</option>
                <option value="de">德语</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="mt-1 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 py-2.5 text-sm font-medium text-white transition-colors cursor-pointer"
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isSubmitting ? "正在抓取网页..." : "导入并阅读"}</span>
          </button>

          <div className="flex items-center justify-between text-xs text-[var(--text-tertiary)] pt-0.5">
            <span>遇到付费墙或网页限制？</span>
            <button
              type="button"
              onClick={() => switchToPasteWithPrefill()}
              className="font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              改为粘贴正文
            </button>
          </div>
        </form>
      )}

      {/* Tab 2: Paste Content / Bookmarklet */}
      {activeTab === "bookmarklet" && (
        <form
          onSubmit={handleBookmarkletSubmit}
          className="flex flex-col gap-3"
        >
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              正文内容
            </label>
            <textarea
              rows={6}
              value={bmContent}
              onChange={(e) => setBmContent(e.target.value)}
              placeholder="将英文、日语或德语文章正文粘贴到这里，无需填写链接即可导入..."
              aria-label="粘贴正文内容"
              className={`${INPUT_CLASS} resize-y`}
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              文章标题（可选）
            </label>
            <input
              type="text"
              value={bmTitle}
              onChange={(e) => setBmTitle(e.target.value)}
              placeholder="留空将自动从首句提取标题"
              aria-label="粘贴标题"
              className={INPUT_CLASS}
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              原文链接（可选）
            </label>
            <input
              type="url"
              value={bmUrl}
              onChange={(e) => setBmUrl(e.target.value)}
              placeholder="https://example.com/article（可选）"
              aria-label="原文链接"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <select
              aria-label="粘贴文章领域"
              value={bmDomain}
              onChange={(e) => setBmDomain(e.target.value as Domain)}
              className={`w-full ${SELECT_CLASS}`}
            >
              <option value="finance">金融经济</option>
              <option value="politics">社会政治</option>
              <option value="ai">AI 发展</option>
            </select>
            <select
              aria-label="粘贴文章语种"
              value={bmLang}
              onChange={(e) => setBmLang(e.target.value as LangChoice)}
              className={`w-full ${SELECT_CLASS}`}
            >
              <option value="auto">自动检测</option>
              <option value="en">英语</option>
              <option value="ja">日语</option>
              <option value="de">德语</option>
            </select>
          </div>

          {/* Collapsible Browser Bookmarklet Script */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <button
              type="button"
              onClick={() => setShowSnippet((v) => !v)}
              className="flex items-center justify-between w-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span className="inline-flex items-center gap-1 font-medium">
                {showSnippet ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                浏览器剪藏脚本
              </span>
              <span className="text-[11px] text-[var(--text-tertiary)]">
                {showSnippet ? "收起" : "查看"}
              </span>
            </button>
            {showSnippet && (
              <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] space-y-2">
                <code
                  style={{ fontFamily: "var(--font-mono)" }}
                  className="block text-[11px] text-[var(--text-secondary)] break-all line-clamp-2"
                >
                  {bookmarkletSnippet}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopySnippet()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedSnippet ? "已复制" : "复制脚本"}
                </button>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="mt-1 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 py-2.5 text-sm font-medium text-white transition-colors cursor-pointer"
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isSubmitting ? "正在解析正文..." : "导入正文"}</span>
          </button>
        </form>
      )}

      {/* Tab 3: Upload PDF */}
      {activeTab === "pdf" && (
        <div className="flex flex-col gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              文档标题（可选）
            </label>
            <input
              type="text"
              value={pdfTitle}
              onChange={(e) => setPdfTitle(e.target.value)}
              placeholder="留空则使用文件名"
              aria-label="PDF 标题"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                分类
              </label>
              <select
                aria-label="PDF 领域"
                value={pdfDomain}
                onChange={(e) => setPdfDomain(e.target.value as Domain)}
                className={`w-full ${SELECT_CLASS}`}
              >
                <option value="ai">AI 发展</option>
                <option value="finance">金融经济</option>
                <option value="politics">社会政治</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                语种
              </label>
              <select
                aria-label="PDF 语种"
                value={pdfLang}
                onChange={(e) => setPdfLang(e.target.value as LangChoice)}
                className={`w-full ${SELECT_CLASS}`}
              >
                <option value="auto">自动检测</option>
                <option value="en">英语</option>
                <option value="ja">日语</option>
                <option value="de">德语</option>
              </select>
            </div>
          </div>

          <div
            data-testid="pdf-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragActive(true);
            }}
            onDragLeave={() => setIsDragActive(false)}
            onDrop={(e) => void handlePdfDrop(e)}
            className={`rounded-2xl border-2 border-dashed px-5 py-7 text-center transition-colors ${
              isDragActive
                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                : "border-[var(--border-strong)] bg-[var(--bg-subtle)]/50 hover:border-[var(--accent)]/60"
            }`}
          >
            {isSubmitting ? (
              <Loader2 className="w-6 h-6 text-[var(--accent)] mx-auto mb-2 animate-spin" />
            ) : (
              <Upload className="w-6 h-6 text-[var(--accent)] mx-auto mb-2" />
            )}
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {isSubmitting
                ? "正在提取 PDF 正文..."
                : "将 PDF 论文或研报拖到此处"}
            </p>
            <p className="text-xs text-[var(--text-tertiary)] mt-1 mb-4">
              本地直接解析正文段落与重点词汇，离线可用
            </p>
            <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-xs)] cursor-pointer transition-colors">
              <span>{isSubmitting ? "解析中..." : "选择本地 PDF"}</span>
              <input
                type="file"
                accept=".pdf,application/pdf"
                disabled={isSubmitting}
                aria-label="选择本地 PDF 文件"
                onChange={(e) => void handlePdfInputChange(e)}
                className="sr-only"
              />
            </label>
          </div>
        </div>
      )}

      {statusHint && isSubmitting && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
          <span>{statusHint}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--danger)] space-y-2"
        >
          <p>{errorMsg}</p>
          {urlFallbackOffer && (
            <button
              type="button"
              data-testid="fallback-to-paste-btn"
              onClick={() => switchToPasteWithPrefill(urlFallbackOffer)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--danger-border)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span>改为粘贴正文</span>
            </button>
          )}
        </div>
      )}
      {successMsg && (
        <div
          role="status"
          className="rounded-xl border border-[var(--success-border)] bg-[var(--success-soft)] px-3.5 py-2.5 text-xs text-[var(--success)]"
        >
          {successMsg}
        </div>
      )}
    </section>
  );
}
