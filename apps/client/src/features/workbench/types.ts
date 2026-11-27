import type {
  BundleLang,
  CoreLang,
  Domain,
  StudyArticleRow,
  TrackAResponse,
  TrackBResponse,
} from "@polyglot-intel/contracts";

export const PENDING_WORKBENCH_ANCHOR_KEY = "polyglot:pending_workbench_anchor";

export interface PendingWorkbenchAnchor {
  articleId: string;
  paragraphId: string;
  openStudySheet?: boolean;
}

export interface DomainChipConfig {
  id: string;
  label: string;
  prompt: string;
}

export const DOMAIN_CHIPS: Record<Domain, DomainChipConfig[]> = {
  finance: [
    {
      id: "transmission_path",
      label: "影响路径",
      prompt: "请梳理这一金融事件从流动性到资产价格的传导路径。",
    },
    {
      id: "macro_assumptions",
      label: "前提假设",
      prompt: "这一判断背后隐含了哪些关于通胀、央行政策或市场流动性的前提假设？",
    },
    {
      id: "historical_cycle",
      label: "历史对照",
      prompt: "在过去类似周期（如 2018 缩表或 2019 回购波动）中，有哪些可对照的案例与差异？",
    },
  ],
  politics: [
    {
      id: "winners_losers",
      label: "各方利弊",
      prompt: "分析这一政策背后的利益分配：哪些群体短期受益，哪些群体承担隐性成本？",
    },
    {
      id: "steelman_counter",
      label: "反方观点",
      prompt: "站在反对者或另一立场角度，给出逻辑最完整的反方观点。",
    },
  ],
  ai: [
    {
      id: "sota_diff",
      label: "核心创新",
      prompt: "与此前主流方案相比，这一方法在计算复杂度、显存占用或架构设计上有哪些核心创新？",
    },
    {
      id: "compute_assumptions",
      label: "局限与问题",
      prompt: "这一方法在实验设置、长文本召回或真实硬件部署中可能存在哪些局限与问题？",
    },
  ],
};

export const DOMAIN_LABELS: Record<Domain, string> = {
  finance: "金融经济",
  politics: "社会政治",
  ai: "AI 发展",
};

export const DOMAIN_SHORT_LABELS: Record<Domain, string> = {
  finance: "金融",
  politics: "政治",
  ai: "AI",
};

export const LANG_LABELS: Record<BundleLang, string> = {
  en: "英语",
  ja: "日语",
  de: "德语",
  tri_relay: "多语精选",
};

export function normalizeCoreLang(lang: BundleLang): CoreLang {
  if (lang === "ja" || lang === "de") return lang;
  return "en";
}

export function formatParagraphNumber(pid: string): string {
  const match = /^p(\d+)$/i.exec(pid.trim());
  if (match) {
    return `第 ${match[1]} 段`;
  }
  return pid;
}

export function formatDurationLabel(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "约 1 分钟";
  const mins = Math.max(1, Math.round(sec / 60));
  return `约 ${mins} 分钟`;
}

export function formatTimeSec(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

export function extractPulseThesis(article: StudyArticleRow): string {
  const pulse = article.pulse_summary_zh;
  if (pulse && typeof pulse === "object" && "thesis" in pulse) {
    const val = (pulse as { thesis?: unknown }).thesis;
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return "";
}

export function parsePrewarmedBlueCard(
  raw: Record<string, unknown> | null | undefined
): TrackAResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<TrackAResponse>;
  if (
    !Array.isArray(candidate.syntax_notes) ||
    typeof candidate.written_text !== "string" ||
    typeof candidate.spoken_text !== "string"
  ) {
    return null;
  }
  const falseFriends = Array.isArray(candidate.false_friends)
    ? candidate.false_friends.filter(
        (item): item is TrackAResponse["false_friends"][number] =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.term === "string" &&
          typeof item.misleadingZh === "string" &&
          typeof item.actualMeaning === "string"
      )
    : [];

  return {
    syntax_notes: candidate.syntax_notes.filter(
      (n): n is string => typeof n === "string"
    ),
    written_text: candidate.written_text,
    spoken_text: candidate.spoken_text,
    false_friends: falseFriends,
  };
}

export function parsePrewarmedGoldCard(
  raw: Record<string, unknown> | null | undefined
): TrackBResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<TrackBResponse>;
  if (
    typeof candidate.answer_markdown !== "string" ||
    !Array.isArray(candidate.causal_points)
  ) {
    return null;
  }
  return {
    answer_markdown: candidate.answer_markdown,
    causal_points: candidate.causal_points.filter(
      (p): p is string => typeof p === "string"
    ),
    steelman_counter:
      typeof candidate.steelman_counter === "string"
        ? candidate.steelman_counter
        : "",
    assumptions: Array.isArray(candidate.assumptions)
      ? candidate.assumptions.filter((a): a is string => typeof a === "string")
      : [],
  };
}

const ALLOWED_SVG_TAGS: Record<string, string> = {
  svg: "svg",
  g: "g",
  path: "path",
  rect: "rect",
  circle: "circle",
  ellipse: "ellipse",
  line: "line",
  polyline: "polyline",
  polygon: "polygon",
  text: "text",
  tspan: "tspan",
  defs: "defs",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  stop: "stop",
  marker: "marker",
  title: "title",
  desc: "desc",
};

const ALLOWED_SVG_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  xmlns: "xmlns",
  width: "width",
  height: "height",
  class: "class",
  d: "d",
  fill: "fill",
  stroke: "stroke",
  "stroke-width": "stroke-width",
  "stroke-dasharray": "stroke-dasharray",
  "stroke-linecap": "stroke-linecap",
  "stroke-linejoin": "stroke-linejoin",
  x: "x",
  y: "y",
  x1: "x1",
  y1: "y1",
  x2: "x2",
  y2: "y2",
  cx: "cx",
  cy: "cy",
  r: "r",
  rx: "rx",
  ry: "ry",
  dx: "dx",
  dy: "dy",
  points: "points",
  transform: "transform",
  opacity: "opacity",
  "font-size": "font-size",
  "font-weight": "font-weight",
  "font-family": "font-family",
  "text-anchor": "text-anchor",
  "dominant-baseline": "dominant-baseline",
  offset: "offset",
  "stop-color": "stop-color",
  "stop-opacity": "stop-opacity",
  id: "id",
  "marker-end": "marker-end",
  "marker-start": "marker-start",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  refx: "refX",
  refy: "refY",
  orient: "orient",
  preserveaspectratio: "preserveAspectRatio",
  "aria-label": "aria-label",
  role: "role",
};

const SVG_NS = "http://www.w3.org/2000/svg";

function isSafeSvgAttrValue(attrLower: string, value: string): boolean {
  const normalized = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (
    normalized.includes("javascript:") ||
    normalized.includes("vbscript:") ||
    normalized.includes("data:")
  ) {
    return false;
  }
  if (
    (attrLower === "fill" ||
      attrLower === "stroke" ||
      attrLower === "marker-end" ||
      attrLower === "marker-start") &&
    normalized.includes("url(")
  ) {
    return /^url\(#[-a-z0-9_]+\)$/i.test(normalized);
  }
  if (attrLower === "xmlns") {
    return value.trim() === SVG_NS;
  }
  return true;
}

function cloneSafeSvgNode(node: Node, outDoc: Document): Node | null {
  if (node.nodeType === 3) {
    return outDoc.createTextNode(node.textContent ?? "");
  }
  if (node.nodeType !== 1) {
    return null;
  }

  const el = node as Element;
  const tagLower = el.tagName.toLowerCase();
  const canonicalTag = ALLOWED_SVG_TAGS[tagLower];
  if (!canonicalTag) {
    return null;
  }

  const cleanEl = outDoc.createElementNS(SVG_NS, canonicalTag);
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    const attrLower = attr.name.toLowerCase();
    const canonicalAttr = ALLOWED_SVG_ATTRS[attrLower];
    if (!canonicalAttr) continue;
    if (!isSafeSvgAttrValue(attrLower, attr.value)) continue;
    cleanEl.setAttribute(canonicalAttr, attr.value);
  }

  for (let i = 0; i < el.childNodes.length; i += 1) {
    const cleanChild = cloneSafeSvgNode(el.childNodes[i], outDoc);
    if (cleanChild) {
      cleanEl.appendChild(cleanChild);
    }
  }

  return cleanEl;
}

export function sanitizeSvgFormula(svg: string): string {
  if (typeof DOMParser === "undefined" || typeof svg !== "string") {
    return "";
  }
  const trimmed = svg.trim();
  if (!trimmed) return "";

  try {
    const parsed = new DOMParser().parseFromString(trimmed, "text/html");
    const svgEl = parsed.querySelector("svg");
    if (!svgEl) return "";

    const cleanSvg = cloneSafeSvgNode(svgEl, parsed);
    if (!cleanSvg || cleanSvg.nodeType !== 1) return "";
    return (cleanSvg as Element).outerHTML;
  } catch {
    return "";
  }
}

export function readPendingWorkbenchAnchor(): PendingWorkbenchAnchor | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PENDING_WORKBENCH_ANCHOR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingWorkbenchAnchor>;
    if (
      typeof parsed.articleId === "string" &&
      parsed.articleId.length > 0 &&
      typeof parsed.paragraphId === "string" &&
      parsed.paragraphId.length > 0
    ) {
      return {
        articleId: parsed.articleId,
        paragraphId: parsed.paragraphId,
        ...(typeof parsed.openStudySheet === "boolean"
          ? { openStudySheet: parsed.openStudySheet }
          : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writePendingWorkbenchAnchor(
  anchor: PendingWorkbenchAnchor
): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(
      PENDING_WORKBENCH_ANCHOR_KEY,
      JSON.stringify(anchor)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPendingWorkbenchAnchor(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(PENDING_WORKBENCH_ANCHOR_KEY);
  } catch {
    // Ignore storage errors
  }
}
