import { useEffect } from "react";
import { X } from "lucide-react";
import { useAppStore } from "@/store/useAppStore";
import { IngestionPanel } from "./IngestionPanel";

export interface IngestionModalProps {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
}

export function IngestionModal({
  open,
  onClose,
  onImported,
}: IngestionModalProps) {
  const ingestUrl = useAppStore((s) => s.ingestUrl);
  const ingestBookmarklet = useAppStore((s) => s.ingestBookmarklet);
  const ingestPdf = useAppStore((s) => s.ingestPdf);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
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
            className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 max-h-[80vh] overflow-y-auto">
          <IngestionPanel
            onIngestUrl={ingestUrl}
            onIngestBookmarklet={ingestBookmarklet}
            onIngestPdf={ingestPdf}
            onSuccess={() => {
              onImported?.();
            }}
          />
        </div>
      </div>
    </div>
  );
}
