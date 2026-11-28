import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Command,
  Palette,
  Plus,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import type { StudyArticleRow } from "@polyglot-intel/contracts";
import type { ReaderLens } from "@/features/reader";
import { registerAndroidBackHandler } from "@/features/reader/wordLookupHelper";
import type { ReadingTheme } from "@/lib/theme";

export interface CommandPaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  articles: StudyArticleRow[];
  onOpenArticle: (articleId: string) => void;
  onSelectLens?: (lens: ReaderLens) => void;
  onSelectTheme: (theme: ReadingTheme) => void;
  onOpenImport?: () => void;
  onOpenSettings?: () => void;
  onNavigateTab?: (tab: "read" | "review" | "notes" | "progress") => void;
}

export function CommandPalette({
  open,
  onClose,
  articles,
  onOpenArticle,
  onSelectLens,
  onSelectTheme,
  onOpenImport,
  onOpenSettings,
  onNavigateTab,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const actions = useMemo<CommandPaletteAction[]>(() => {
    const list: CommandPaletteAction[] = [];

    if (onSelectLens) {
      list.push(
        { id: "lens-clean", group: "阅读视图", label: "切换至 静读 模式", hint: "1", run: () => onSelectLens("clean") },
        { id: "lens-vocab", group: "阅读视图", label: "切换至 词汇 模式", hint: "2", run: () => onSelectLens("vocab") },
        { id: "lens-veil", group: "阅读视图", label: "切换至 幕布（双语对照）", hint: "3", run: () => onSelectLens("veil") },
        { id: "lens-xray", group: "阅读视图", label: "切换至 透视（句子结构）", hint: "4", run: () => onSelectLens("xray") }
      );
    }

    list.push(
      { id: "theme-paper", group: "书刊主题", label: "宣纸护眼主题", run: () => onSelectTheme("paper") },
      { id: "theme-sepia", group: "书刊主题", label: "暖羊皮护眼主题 (Sepia)", run: () => onSelectTheme("sepia") },
      { id: "theme-ink", group: "书刊主题", label: "纯白书页主题", run: () => onSelectTheme("ink") },
      { id: "theme-night", group: "书刊主题", label: "暗夜护眼主题", run: () => onSelectTheme("night") }
    );

    if (onOpenImport) {
      list.push({ id: "open-import", group: "常用操作", label: "导入新文章 / 粘贴文本 / PDF", run: onOpenImport });
    }
    if (onOpenSettings) {
      list.push({ id: "open-settings", group: "常用操作", label: "打开设置与 AI 路由控制台", run: onOpenSettings });
    }
    if (onNavigateTab) {
      list.push(
        { id: "tab-read", group: "页面导航", label: "前往 阅读", run: () => onNavigateTab("read") },
        { id: "tab-review", group: "页面导航", label: "前往 复习", run: () => onNavigateTab("review") },
        { id: "tab-notes", group: "页面导航", label: "前往 笔记", run: () => onNavigateTab("notes") },
        { id: "tab-progress", group: "页面导航", label: "前往 进度", run: () => onNavigateTab("progress") }
      );
    }

    for (const art of articles.filter((a) => a.funnel_stage !== "COLD_ARCHIVE").slice(0, 12)) {
      list.push({
        id: `art-${art.id}`,
        group: "打开文章",
        label: art.title,
        hint: art.lang.toUpperCase(),
        run: () => onOpenArticle(art.id),
      });
    }

    return list;
  }, [
    articles,
    onOpenArticle,
    onSelectLens,
    onSelectTheme,
    onOpenImport,
    onOpenSettings,
    onNavigateTab,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) || a.group.toLowerCase().includes(q)
    );
  }, [actions, query]);

  // Reset highlight index when filter query changes
  useEffect(() => {
    setActiveIndex(0);
  }, [query, filtered.length]);

  // Keep active item visible when navigating with keyboard
  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === "function") {
      try {
        el.scrollIntoView({ block: "nearest" });
      } catch {
        // jsdom no-op safety
      }
    }
  }, [open, activeIndex]);

  // Register Android back handler + ArrowUp / ArrowDown / Enter / Escape navigation
  useEffect(() => {
    if (!open) return;

    const unregisterBack = registerAndroidBackHandler(() => {
      onClose();
      return true;
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || (e as { keyCode?: number }).keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (filtered.length > 0) {
          setActiveIndex((prev) => (prev + 1) % filtered.length);
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (filtered.length > 0) {
          setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
        }
        return;
      }
      if (e.key === "Enter") {
        const picked = filtered[activeIndex];
        if (picked) {
          e.preventDefault();
          picked.run();
          onClose();
        }
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      unregisterBack();
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, filtered, activeIndex]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="快捷命令面板"
      data-testid="command-palette"
      onClick={onClose}
      className="fixed inset-0 z-[75] bg-[var(--bg-overlay)] backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-md)] overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            aria-label="搜索命令或文章"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入文章标题、视图模式、页面或主题..."
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
          <kbd className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-tertiary)]">
            ESC
          </kbd>
          <button
            type="button"
            aria-label="关闭命令面板"
            onClick={onClose}
            className="p-1 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          role="listbox"
          aria-label="可用命令列表"
          className="max-h-[52vh] overflow-y-auto p-2 space-y-1"
        >
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-tertiary)]">
              未找到匹配项
            </div>
          ) : (
            filtered.map((item, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  data-active={isActive ? "true" : "false"}
                  data-testid={`cmd-item-${item.id}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                    isActive
                      ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.group === "打开文章" ? (
                      <BookOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    ) : item.group === "书刊主题" ? (
                      <Palette className="w-3.5 h-3.5 text-[var(--highlight-ink)] shrink-0" />
                    ) : item.group === "阅读视图" ? (
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    ) : item.id === "open-import" ? (
                      <Plus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    ) : item.id === "open-settings" ? (
                      <Settings className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                    ) : (
                      <Command className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
                    )}
                    <span
                      className={`truncate ${
                        isActive
                          ? "font-medium text-[var(--accent)]"
                          : "text-[var(--text-primary)]"
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>
                  <span className="shrink-0 text-[10px] text-[var(--text-tertiary)]">
                    {item.hint ?? item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 flex items-center justify-between text-[10px] text-[var(--text-tertiary)]">
          <span>↑↓ 移动选择 · Enter 立即执行</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
