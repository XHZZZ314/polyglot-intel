import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Sigma,
} from "lucide-react";
import type { InlineAsset } from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { assertSafeArticleId, getMagazineBackend } from "@/lib/offlineMagazine";
import { useAppStore } from "@/store/useAppStore";
import { sanitizeSvgFormula } from "./sentenceSegmentation";

export interface InlinePeekCapsuleProps {
  articleId: string;
  asset: InlineAsset;
}

export function InlinePeekCapsule({
  articleId,
  asset,
}: InlinePeekCapsuleProps) {
  const isOfflineSimulated = useAppStore((s) => s.isOfflineSimulated);
  const currentAssetKey = `${articleId}:${asset.assetId}:${asset.r2ImageKey ?? ""}`;
  const [expanded, setExpanded] = useState(false);
  const [cachedObjectState, setCachedObjectState] = useState<{
    assetKey: string;
    url: string;
  } | null>(null);
  const [imageError, setImageError] = useState(false);
  const [cacheChecked, setCacheChecked] = useState(false);

  const cachedObjectUrl =
    cachedObjectState?.assetKey === currentAssetKey
      ? cachedObjectState.url
      : null;

  useEffect(() => {
    setCachedObjectState(null);
    setImageError(false);
    setCacheChecked(false);

    if (!expanded || !asset.r2ImageKey) return;
    let cancelled = false;
    let createdUrl: string | null = null;

    const loadCachedImage = async () => {
      try {
        const safeAid = assertSafeArticleId(articleId);
        const safeAssetId = assertSafeArticleId(asset.assetId);
        const bytes = await getMagazineBackend().readBytes(
          `magazine/${safeAid}/figures/${safeAssetId}.webp`
        );
        if (!cancelled && bytes && bytes.byteLength > 0) {
          const blob = new Blob([new Uint8Array(bytes)], {
            type: "image/webp",
          });
          createdUrl = URL.createObjectURL(blob);
          setCachedObjectState({ assetKey: currentAssetKey, url: createdUrl });
          setImageError(false);
        }
      } catch {
        // Ignore missing local figure cache
      } finally {
        if (!cancelled) setCacheChecked(true);
      }
    };

    void loadCachedImage();

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [expanded, articleId, asset.assetId, asset.r2ImageKey, currentAssetKey]);

  const kindLabel =
    asset.kind === "formula"
      ? "公式"
      : asset.kind === "table"
      ? "表格"
      : "图表";

  const KindIcon =
    asset.kind === "formula"
      ? Sigma
      : asset.kind === "table"
      ? FileText
      : ImageIcon;

  const sanitizedSvg = asset.svgFormula
    ? sanitizeSvgFormula(asset.svgFormula)
    : "";

  let resolvedImageSrc: string | null = cachedObjectUrl;
  if (
    !resolvedImageSrc &&
    !sanitizedSvg &&
    asset.r2ImageKey &&
    !isOfflineSimulated &&
    cacheChecked
  ) {
    try {
      resolvedImageSrc = api.getMediaUrl(asset.r2ImageKey);
    } catch {
      resolvedImageSrc = null;
    }
  }

  const shouldShowImageBlock = Boolean(
    asset.r2ImageKey && (!sanitizedSvg || cachedObjectUrl)
  );

  return (
    <div
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-[var(--shadow-xs)]"
      data-testid={`inline-peek-${asset.assetId}`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-[var(--bg-subtle)]/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <KindIcon className="w-4 h-4 shrink-0 text-[var(--accent)]" />
          <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium shrink-0">
            {kindLabel}
          </span>
          <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
            {asset.label}
          </span>
        </div>
        <span className="flex items-center gap-1 text-xs text-[var(--text-tertiary)] shrink-0">
          {expanded ? "收起" : "展开查看"}
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
        </span>
      </button>

      {expanded && (
        <div className="px-4 pb-4 pt-3 border-t border-[var(--border-subtle)] space-y-3">
          {sanitizedSvg && !cachedObjectUrl && (
            <div
              className="rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] p-3 overflow-x-auto text-[var(--text-primary)]"
              data-testid={`inline-svg-${asset.assetId}`}
              // Sanitized via sanitizeSvgFormula (strips script/foreignObject/on*/javascript:)
              dangerouslySetInnerHTML={{ __html: sanitizedSvg }}
            />
          )}

          {shouldShowImageBlock && (
            <div className="rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] p-2.5">
              {resolvedImageSrc && !imageError ? (
                <img
                  src={resolvedImageSrc}
                  alt={asset.label}
                  className="w-full max-h-64 object-contain rounded"
                  onError={() => setImageError(true)}
                />
              ) : (
                <div
                  className="py-4 px-3 text-center text-xs text-[var(--text-tertiary)]"
                  data-testid={`inline-img-fallback-${asset.assetId}`}
                >
                  离线状态下暂无法显示图片，可查看下方解读
                </div>
              )}
            </div>
          )}

          <div className="rounded-lg bg-[var(--bg-subtle)]/80 px-3.5 py-2.5 space-y-1">
            <div className="text-xs font-medium text-[var(--text-tertiary)]">
              通俗解读
            </div>
            <p className="text-[14px] leading-relaxed text-[var(--text-secondary)]">
              {asset.audioIntuitionZh}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
