import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Image as ImageIcon, Sigma } from "lucide-react";
import type { InlineAsset } from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { assertSafeArticleId, getMagazineBackend } from "@/lib/offlineMagazine";
import { useAppStore } from "@/store/useAppStore";
import { sanitizeSvgFormula } from "./sentenceSegmentation";

export interface InlinePeekCapsuleProps {
  articleId: string;
  asset: InlineAsset;
}

export function InlinePeekCapsule({ articleId, asset }: InlinePeekCapsuleProps) {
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
          const blob = new Blob([new Uint8Array(bytes)], { type: "image/webp" });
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
    asset.kind === "formula" ? "公式直觉" : asset.kind === "table" ? "宽表解析" : "图表透视";

  const KindIcon =
    asset.kind === "formula" ? Sigma : asset.kind === "table" ? FileText : ImageIcon;

  let resolvedImageSrc: string | null = cachedObjectUrl;
  if (!resolvedImageSrc && asset.r2ImageKey && !isOfflineSimulated && cacheChecked) {
    try {
      resolvedImageSrc = api.getMediaUrl(asset.r2ImageKey);
    } catch {
      resolvedImageSrc = null;
    }
  }

  const sanitizedSvg = asset.svgFormula ? sanitizeSvgFormula(asset.svgFormula) : "";

  return (
    <div
      className="rounded-xl border border-slate-700/80 bg-slate-900/75 overflow-hidden"
      data-testid={`inline-peek-${asset.assetId}`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-slate-800/60 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <KindIcon className="w-4 h-4 shrink-0 text-sky-400" />
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 shrink-0">
            {kindLabel}
          </span>
          <span className="text-xs font-medium text-slate-200 truncate">
            {asset.label}
          </span>
        </div>
        <span className="flex items-center gap-1 text-[11px] text-slate-400 shrink-0">
          {expanded ? "收起" : "Inline Peek"}
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
        </span>
      </button>

      {expanded && (
        <div className="px-3 pb-3 pt-2 border-t border-slate-800 space-y-2.5">
          {sanitizedSvg && (
            <div
              className="rounded-lg bg-slate-950/90 border border-slate-800 p-2.5 overflow-x-auto"
              data-testid={`inline-svg-${asset.assetId}`}
              // Sanitized via sanitizeSvgFormula (strips script/foreignObject/on*/javascript:)
              dangerouslySetInnerHTML={{ __html: sanitizedSvg }}
            />
          )}

          {asset.r2ImageKey && (
            <div className="rounded-lg bg-slate-950/90 border border-slate-800 p-2">
              {resolvedImageSrc && !imageError ? (
                <img
                  src={resolvedImageSrc}
                  alt={asset.label}
                  className="w-full max-h-64 object-contain rounded"
                  onError={() => setImageError(true)}
                />
              ) : (
                <div
                  className="py-4 px-3 text-center text-xs text-slate-400"
                  data-testid={`inline-img-fallback-${asset.assetId}`}
                >
                  {isOfflineSimulated
                    ? `离线图片缓存暂未命中：${asset.label}`
                    : `图表预览加载失败，请参考下方白话直觉：${asset.label}`}
                </div>
              )}
            </div>
          )}

          <div className="rounded-lg bg-sky-950/30 border border-sky-500/20 px-3 py-2">
            <div className="text-[11px] font-mono text-sky-300 mb-1">
              白话直觉微注
            </div>
            <p className="text-xs leading-relaxed text-slate-200">
              {asset.audioIntuitionZh}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
