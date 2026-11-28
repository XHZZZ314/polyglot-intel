import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { registerAndroidBackHandler } from "@/features/reader/wordLookupHelper";
import { useAppStore } from "@/store/useAppStore";
import { IngestionPanel } from "./IngestionPanel";

export interface IngestionModalProps {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
  mode?: "mobile" | "desktop";
}

export function IngestionModal({
  open,
  onClose,
  onImported,
  mode,
}: IngestionModalProps) {
  const ingestUrl = useAppStore((s) => s.ingestUrl);
  const ingestBookmarklet = useAppStore((s) => s.ingestBookmarklet);
  const ingestPdf = useAppStore((s) => s.ingestPdf);
  const queueArticleForPc = useAppStore((s) => s.queueArticleForPc);
  const [queuedReady, setQueuedReady] = useState(false);

  useEffect(() => {
    if (!open) {
      setQueuedReady(false);
      return;
    }

    const unregisterBack = registerAndroidBackHandler(() => {
      onClose();
      return true;
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      unregisterBack();
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入文章"
      data-testid="ingestion-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--bg-overlay)] backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[520px] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-md)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            导入文章
          </h2>
          <button
            type="button"
            aria-label="关闭导入弹窗"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 max-h-[80vh] overflow-y-auto space-y-3">
          <IngestionPanel
            mode={mode}
            onIngestUrl={ingestUrl}
            onIngestBookmarklet={ingestBookmarklet}
            onIngestPdf={ingestPdf}
            onQueueForPc={queueArticleForPc}
            onSuccess={(res) => {
              if (res.queuedForPc) {
                setQueuedReady(true);
              } else {
                onImported?.();
              }
            }}
          />

          {queuedReady && (
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                留在当前页
              </button>
              <button
                type="button"
                data-testid="queued-open-reader-btn"
                onClick={() => {
                  setQueuedReady(false);
                  onImported?.();
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white cursor-pointer"
              >
                预览文章
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
