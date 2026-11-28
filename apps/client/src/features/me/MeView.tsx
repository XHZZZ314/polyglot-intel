import { useMemo, useState } from "react";
import {
  BookOpen,
  ChevronRight,
  Cloud,
  CloudOff,
  Download,
  Layers,
  RefreshCw,
  Settings,
  Sliders,
  UploadCloud,
} from "lucide-react";
import { isLexicalCardDue } from "@/features/commute/FsrsFastDeck";
import {
  useReadingPrefs,
  type FuriganaMode,
  type ReaderFontSize,
  type ReadingLayer,
  type ThemeId,
} from "@/lib/theme";
import { useAppStore } from "@/store/useAppStore";

export interface MeViewProps {
  onOpenSettings: () => void;
}

const THEME_OPTIONS: Array<{
  id: ThemeId;
  label: string;
  swatch: string;
  ring: string;
}> = [
  { id: "paper", label: "宣纸", swatch: "#F7F4EE", ring: "#CEC5B6" },
  { id: "sepia", label: "暖羊皮", swatch: "#F2E7D3", ring: "#C9B99D" },
  { id: "ink", label: "纯白", swatch: "#FFFFFF", ring: "#D4D4D8" },
  { id: "night", label: "暗夜", swatch: "#121316", ring: "#3C404C" },
];

const FONT_SIZE_OPTIONS: Array<{ id: ReaderFontSize; label: string }> = [
  { id: "sm", label: "小" },
  { id: "md", label: "中" },
  { id: "lg", label: "大" },
];

const LAYER_OPTIONS: Array<{ id: ReadingLayer; label: string }> = [
  { id: "immersion", label: "L0 纯净原文" },
  { id: "bilingual", label: "L1 双语对照" },
];

const FURIGANA_OPTIONS: Array<{ id: FuriganaMode; label: string }> = [
  { id: "auto", label: "智能" },
  { id: "show", label: "显示" },
  { id: "hide", label: "隐藏" },
];

export function MeView({ onOpenSettings }: MeViewProps) {
  const articles = useAppStore((s) => s.articles);
  const bundlesById = useAppStore((s) => s.bundlesById);
  const lexicalLedger = useAppStore((s) => s.lexicalLedger);
  const cachedBundleIds = useAppStore((s) => s.cachedBundleIds);
  const cachedAudioIds = useAppStore((s) => s.cachedAudioIds);
  const pendingOutboxCount = useAppStore((s) => s.pendingOutboxCount);
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const refreshArticles = useAppStore((s) => s.refreshArticles);
  const flushOutbox = useAppStore((s) => s.flushOutbox);

  const { prefs, setTheme, setFontSize, setReadingLayer, setFuriganaMode } =
    useReadingPrefs();

  const [pulling, setPulling] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const activeArticles = useMemo(
    () => articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE"),
    [articles]
  );

  const readArticlesCount = useMemo(
    () =>
      activeArticles.filter(
        (a) => a.read_status === "completed" || a.read_status === "fluency_loop"
      ).length,
    [activeArticles]
  );

  const masteredCount = useMemo(
    () => lexicalLedger.filter((r) => r.scaffold_tier >= 3).length,
    [lexicalLedger]
  );

  const learningCount = lexicalLedger.length - masteredCount;

  const dueCount = useMemo(() => {
    const nowMs = Date.now();
    return lexicalLedger.filter((r) => isLexicalCardDue(r, nowMs)).length;
  }, [lexicalLedger]);

  const cachedArticleCount = useMemo(
    () =>
      activeArticles.filter(
        (a) => Boolean(cachedBundleIds[a.id] || bundlesById[a.id])
      ).length,
    [activeArticles, cachedBundleIds, bundlesById]
  );

  const cachedAudioCount = useMemo(
    () => activeArticles.filter((a) => Boolean(cachedAudioIds[a.id])).length,
    [activeArticles, cachedAudioIds]
  );

  const handlePullLatest = async () => {
    if (pulling) return;
    if (isOfflineSimulated) {
      setSyncMessage("当前处于离线模式，关闭离线模拟后可拉取最新学习包。");
      return;
    }
    setPulling(true);
    setSyncMessage(null);
    try {
      await refreshArticles();
      setSyncMessage("已拉取最新学习包并刷新离线缓存。");
    } catch {
      setSyncMessage("拉取失败，请检查 PC 节点或网络连接后重试。");
    } finally {
      setPulling(false);
    }
  };

  const handleFlushRecords = async () => {
    if (flushing) return;
    if (isOfflineSimulated) {
      setSyncMessage("当前处于离线模式，学习记录已暂存在本机待同步队列。");
      return;
    }
    setFlushing(true);
    setSyncMessage(null);
    try {
      const res = await flushOutbox();
      const patchesFlushed = res.statusPatchesFlushed ?? 0;
      if (res.flushedCount > 0 || patchesFlushed > 0) {
        setSyncMessage(
          `已同步 ${res.flushedCount + patchesFlushed} 条学习记录。`
        );
      } else if (res.remainingCount > 0) {
        setSyncMessage(`仍有 ${res.remainingCount} 条记录等待重连后同步。`);
      } else {
        setSyncMessage("所有学习记录均已同步完成。");
      }
    } catch {
      setSyncMessage("同步记录失败，已保留在本地队列中。");
    } finally {
      setFlushing(false);
    }
  };

  return (
    <div
      data-testid="me-view"
      className="max-w-[640px] mx-auto px-4 sm:px-5 py-5 pb-24 space-y-5"
    >
      {/* 1. Lightweight 3-Metric REAL Progress Card (zero fake curves) */}
      <section
        data-testid="me-progress-card"
        aria-label="学习概览"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-[var(--shadow-xs)] space-y-3"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            真实学习进度
          </h2>
          <span className="text-[11px] text-[var(--text-tertiary)]">
            实时统计
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div
            data-testid="me-metric-articles"
            className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-3 space-y-1"
          >
            <div className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
              <BookOpen className="w-3 h-3 text-[var(--accent)]" />
              <span>已读文章</span>
            </div>
            <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {readArticlesCount}
              <span className="text-xs font-normal text-[var(--text-tertiary)] ml-0.5">
                /{activeArticles.length}
              </span>
            </div>
          </div>

          <div
            data-testid="me-metric-vocab"
            className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-3 space-y-1"
          >
            <div className="text-[11px] text-[var(--text-tertiary)]">
              词库掌握
            </div>
            <div className="text-lg font-bold text-[var(--success)] tabular-nums">
              {masteredCount}
            </div>
            <div className="text-[10px] text-[var(--text-tertiary)] tabular-nums">
              学习中 {learningCount}
            </div>
          </div>

          <div
            data-testid="me-metric-due"
            className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-3 space-y-1"
          >
            <div className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
              <Layers className="w-3 h-3 text-[var(--highlight-ink)]" />
              <span>今日待复习</span>
            </div>
            <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {dueCount}
            </div>
            <div className="text-[10px] text-[var(--text-tertiary)]">
              到期词卡
            </div>
          </div>
        </div>
      </section>

      {/* 2. PC Sync Status Bar */}
      <section
        data-testid="me-sync-card"
        aria-label="PC 同步与离线学习包"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-[var(--shadow-xs)] space-y-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isOfflineSimulated ? (
              <CloudOff className="w-4 h-4 text-[var(--highlight-ink)]" />
            ) : (
              <Cloud className="w-4 h-4 text-[var(--accent)]" />
            )}
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              PC 同步与离线包
            </h2>
          </div>
          <span
            data-testid="me-sync-status-pill"
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
              isOfflineSimulated
                ? "bg-[var(--highlight-bg)] text-[var(--highlight-ink)]"
                : pendingOutboxCount > 0
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "bg-[var(--success-soft)] text-[var(--success)]"
            }`}
          >
            {isOfflineSimulated
              ? "离线模式"
              : pendingOutboxCount > 0
              ? `待同步 ${pendingOutboxCount} 条`
              : "已同步"}
          </span>
        </div>

        <p
          data-testid="me-cached-summary"
          className="text-xs text-[var(--text-secondary)] tabular-nums"
        >
          已离线缓存 {cachedArticleCount} 篇学习包（含 {cachedAudioCount} 篇离线原声）
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            disabled={pulling}
            onClick={() => void handlePullLatest()}
            data-testid="me-pull-bundles-btn"
            className="inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-xl bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] disabled:opacity-55 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            {pulling ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{pulling ? "正在拉取..." : "立即拉取最新学习包"}</span>
          </button>

          <button
            type="button"
            disabled={flushing}
            onClick={() => void handleFlushRecords()}
            data-testid="me-flush-outbox-btn"
            className="inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] disabled:opacity-55 text-[var(--text-primary)] text-xs font-medium transition-colors cursor-pointer"
          >
            <UploadCloud className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>{flushing ? "同步中..." : "同步学习记录"}</span>
          </button>
        </div>

        {syncMessage && (
          <div
            role="status"
            data-testid="me-sync-feedback"
            className="rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] px-3 py-2 text-xs text-[var(--accent)]"
          >
            {syncMessage}
          </div>
        )}
      </section>

      {/* 3. Quick Reading Preferences (4 themes incl. Sepia, Font Size, Default Layer, JA Furigana) */}
      <section
        data-testid="me-reading-prefs"
        aria-label="阅读偏好设置"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-[var(--shadow-xs)] space-y-4"
      >
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            阅读外观与偏好
          </h2>
        </div>

        {/* 4 Tactile Themes */}
        <div className="space-y-2">
          <div className="text-xs text-[var(--text-tertiary)]">纸感主题</div>
          <div className="grid grid-cols-4 gap-2">
            {THEME_OPTIONS.map((opt) => {
              const active = prefs.theme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  data-testid={`me-theme-${opt.id}`}
                  aria-pressed={active}
                  className={`flex flex-col items-center gap-1.5 py-2.5 px-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span
                    className="w-6 h-6 rounded-full border"
                    style={{
                      backgroundColor: opt.swatch,
                      borderColor: opt.ring,
                    }}
                  />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Font Size */}
        <div className="space-y-2">
          <div className="text-xs text-[var(--text-tertiary)]">正文字号</div>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[var(--bg-subtle)]">
            {FONT_SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFontSize(opt.id)}
                data-testid={`me-fontsize-${opt.id}`}
                aria-pressed={prefs.fontSize === opt.id}
                className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  prefs.fontSize === opt.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Default Reading Layer (L0 / L1) */}
        <div className="space-y-2">
          <div className="text-xs text-[var(--text-tertiary)]">默认阅读层次</div>
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--bg-subtle)]">
            {LAYER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setReadingLayer(opt.id)}
                data-testid={`me-layer-${opt.id}`}
                aria-pressed={prefs.readingLayer === opt.id}
                className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  prefs.readingLayer === opt.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* JA Furigana Mode */}
        <div className="space-y-2">
          <div className="text-xs text-[var(--text-tertiary)]">日语汉字注音</div>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[var(--bg-subtle)]">
            {FURIGANA_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFuriganaMode(opt.id)}
                data-testid={`me-furigana-${opt.id}`}
                aria-pressed={prefs.furiganaMode === opt.id}
                className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  prefs.furiganaMode === opt.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 4. Link to Full SettingsConsole */}
      <button
        type="button"
        onClick={onOpenSettings}
        data-testid="me-open-settings-btn"
        className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/70 px-4 py-3.5 shadow-[var(--shadow-xs)] flex items-center justify-between gap-3 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5 text-left">
          <Settings className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <div>
            <div className="text-sm font-medium text-[var(--text-primary)]">
              同步节点与完整设置
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)]">
              配置 PC 精算地址、AI 引擎与视图模式
            </div>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
      </button>
    </div>
  );
}
