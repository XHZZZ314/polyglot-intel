import type {
  CharRange,
  JaDeMorphology,
  SentenceXray,
  StudyTarget,
  SyntaxArcKind,
} from "@polyglot-intel/contracts";

export interface DeduplicatedArc {
  id: string;
  fromRange: CharRange;
  toRange: CharRange;
  label: string;
  kind: SyntaxArcKind;
}

export interface TextSegment {
  start: number;
  end: number;
  text: string;
  isSubject: boolean;
  isVerb: boolean;
  isObject: boolean;
  isDimClause: boolean;
  isSatzklammerAux: boolean;
  isSatzklammerVerb: boolean;
  target: StudyTarget | null;
  isTargetStart: boolean;
  isTargetEnd: boolean;
  fromArcIds: string[];
  toArcIds: string[];
}

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

export function sliceByCodePoints(
  text: string,
  start: number,
  end: number
): string {
  const cps = Array.from(text);
  const safeStart = Math.max(0, Math.min(cps.length, Math.trunc(start)));
  const safeEnd = Math.max(safeStart, Math.min(cps.length, Math.trunc(end)));
  return cps.slice(safeStart, safeEnd).join("");
}

export function normalizeCharRange(
  range: CharRange | null | undefined,
  textLength: number
): CharRange | null {
  if (!range || range.length < 2 || textLength <= 0) return null;
  const rawStart = range[0];
  const rawEnd = range[1];
  if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;
  const start = Math.max(0, Math.min(textLength, Math.trunc(rawStart)));
  const end = Math.max(0, Math.min(textLength, Math.trunc(rawEnd)));
  if (end <= start) return null;
  return [start, end];
}

function covers(range: CharRange, start: number, end: number): boolean {
  return range[0] <= start && end <= range[1];
}

export function deduplicateSyntaxArcs(
  xray: SentenceXray,
  jaDeMorphology: JaDeMorphology | null,
  textLength: number
): DeduplicatedArc[] {
  const seen = new Map<string, DeduplicatedArc>();

  const addArc = (
    fromRaw: CharRange,
    toRaw: CharRange,
    label: string,
    kind: SyntaxArcKind
  ) => {
    const fromRange = normalizeCharRange(fromRaw, textLength);
    const toRange = normalizeCharRange(toRaw, textLength);
    if (!fromRange || !toRange) return;
    const key = `${fromRange[0]}-${fromRange[1]}->${toRange[0]}-${toRange[1]}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, {
        id: key,
        fromRange,
        toRange,
        label,
        kind,
      });
    } else {
      const upgradedKind =
        kind === "satzklammer" && existing.kind !== "satzklammer"
          ? "satzklammer"
          : existing.kind;
      const upgradedLabel =
        label.length > existing.label.length ? label : existing.label;
      if (upgradedKind !== existing.kind || upgradedLabel !== existing.label) {
        seen.set(key, {
          ...existing,
          kind: upgradedKind,
          label: upgradedLabel,
        });
      }
    }
  };

  for (const arc of xray.syntaxArcs ?? []) {
    addArc(arc.fromRange, arc.toRange, arc.label, arc.kind ?? "modifier");
  }

  if (jaDeMorphology?.satzklammerArc) {
    const sk = jaDeMorphology.satzklammerArc;
    addArc(sk.auxRange, sk.verbEndRange, sk.label, "satzklammer");
  }

  return Array.from(seen.values());
}

export function segmentSentenceText(
  rawText: string,
  xray: SentenceXray,
  targets: StudyTarget[],
  arcs: DeduplicatedArc[] = []
): TextSegment[] {
  const codePoints = Array.from(rawText);
  const len = codePoints.length;
  if (len === 0) return [];

  const subjectRanges = (xray.subjectRanges ?? [])
    .map((r) => normalizeCharRange(r, len))
    .filter((r): r is CharRange => r !== null);
  const verbRanges = (xray.verbRanges ?? [])
    .map((r) => normalizeCharRange(r, len))
    .filter((r): r is CharRange => r !== null);
  const objectRanges = (xray.objectRanges ?? [])
    .map((r) => normalizeCharRange(r, len))
    .filter((r): r is CharRange => r !== null);
  const dimClauseRanges = (xray.dimClauseRanges ?? [])
    .map((r) => normalizeCharRange(r, len))
    .filter((r): r is CharRange => r !== null);

  const normalizedTargets = targets
    .map((t) => {
      const range = normalizeCharRange(t.charRange, len);
      return range ? { target: t, range } : null;
    })
    .filter((item): item is { target: StudyTarget; range: CharRange } => item !== null);

  const boundaries = new Set<number>([0, len]);
  const pushRanges = (ranges: CharRange[]) => {
    for (const [s, e] of ranges) {
      boundaries.add(s);
      boundaries.add(e);
    }
  };

  pushRanges(subjectRanges);
  pushRanges(verbRanges);
  pushRanges(objectRanges);
  pushRanges(dimClauseRanges);
  pushRanges(normalizedTargets.map((t) => t.range));
  for (const arc of arcs) {
    boundaries.add(arc.fromRange[0]);
    boundaries.add(arc.fromRange[1]);
    boundaries.add(arc.toRange[0]);
    boundaries.add(arc.toRange[1]);
  }

  const sorted = Array.from(boundaries).sort((a, b) => a - b);
  const segments: TextSegment[] = [];

  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (end <= start) continue;

    const matchingTargets = normalizedTargets
      .filter(({ range }) => covers(range, start, end))
      .sort(
        (a, b) =>
          a.range[1] - a.range[0] - (b.range[1] - b.range[0])
      );
    const matched = matchingTargets[0] ?? null;

    const fromArcIds = arcs
      .filter((arc) => covers(arc.fromRange, start, end))
      .map((arc) => arc.id);
    const toArcIds = arcs
      .filter((arc) => covers(arc.toRange, start, end))
      .map((arc) => arc.id);

    const isSatzklammerAux = arcs.some(
      (arc) => arc.kind === "satzklammer" && covers(arc.fromRange, start, end)
    );
    const isSatzklammerVerb = arcs.some(
      (arc) => arc.kind === "satzklammer" && covers(arc.toRange, start, end)
    );

    segments.push({
      start,
      end,
      text: codePoints.slice(start, end).join(""),
      isSubject: subjectRanges.some((r) => covers(r, start, end)),
      isVerb: verbRanges.some((r) => covers(r, start, end)),
      isObject: objectRanges.some((r) => covers(r, start, end)),
      isDimClause: dimClauseRanges.some((r) => covers(r, start, end)),
      isSatzklammerAux,
      isSatzklammerVerb,
      target: matched ? matched.target : null,
      isTargetStart: matched ? start === matched.range[0] : false,
      isTargetEnd: matched ? end === matched.range[1] : false,
      fromArcIds,
      toArcIds,
    });
  }

  return segments;
}

export interface McqOption {
  choice: string;
  isCorrect: boolean;
}

/**
 * SPEC.md §5 & seedData.ts place canonical correct option at mcqChoices[0]
 * and distractor at mcqChoices[1]. We deterministically vary visual order
 * per lemma+salt while always grading choice === mcqChoices[0].
 */
export function getDeterministicMcqOptions(
  target: StudyTarget,
  salt = ""
): McqOption[] {
  if (!target.mcqChoices || target.mcqChoices.length === 0) {
    return [];
  }
  if (target.mcqChoices.length === 1) {
    return [{ choice: target.mcqChoices[0], isCorrect: true }];
  }
  const correct = target.mcqChoices[0];
  const distractor = target.mcqChoices[1];
  const key = `${target.lemma}:${salt}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  const swap = Math.abs(hash) % 2 === 1;
  return swap
    ? [
        { choice: distractor, isCorrect: false },
        { choice: correct, isCorrect: true },
      ]
    : [
        { choice: correct, isCorrect: true },
        { choice: distractor, isCorrect: false },
      ];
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
  marker: "marker",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  stop: "stop",
  title: "title",
  desc: "desc",
};

const CANONICAL_SVG_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  spreadmethod: "spreadMethod",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  refx: "refX",
  refy: "refY",
  markerunits: "markerUnits",
};

const ALLOWED_SVG_ATTRS = new Set<string>([
  "id",
  "class",
  "xmlns",
  "viewbox",
  "preserveaspectratio",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "dx",
  "dy",
  "d",
  "points",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "opacity",
  "transform",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "spreadmethod",
  "fx",
  "fy",
  "markerwidth",
  "markerheight",
  "refx",
  "refy",
  "orient",
  "markerunits",
  "marker-start",
  "marker-mid",
  "marker-end",
  "role",
  "aria-label",
  "aria-hidden",
  "style",
]);

function safeFromCodePoint(cp: number): string {
  if (
    !Number.isFinite(cp) ||
    cp <= 0 ||
    cp > 0x10ffff ||
    (cp >= 0xd800 && cp <= 0xdfff)
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(cp);
}

function decodeCssEscapes(value: string): string {
  return value
    .replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\f\r ])?/g, (_m, hex: string) =>
      safeFromCodePoint(parseInt(hex, 16))
    )
    .replace(/\\(?:\r\n|[\r\n\f])/g, "")
    .replace(/\\(.)/g, "$1")
    .replace(/\\+/g, "");
}

function isSafeSvgAttrValue(attrLower: string, value: string): boolean {
  const withoutComments = value.replace(/\/\*[\s\S]*?\*\//g, "");
  const decodedCss = decodeCssEscapes(withoutComments).replace(
    /\/\*[\s\S]*?\*\//g,
    ""
  );
  const normalized = decodedCss
    .replace(/[\u0000-\u0020]+/g, "")
    .toLowerCase();

  if (
    normalized.includes("javascript:") ||
    normalized.includes("vbscript:") ||
    normalized.includes("data:text/html") ||
    normalized.includes("data:image/svg+xml") ||
    normalized.includes("expression(")
  ) {
    return false;
  }

  // Allow local fragment url(#id) only; reject unclosed url( and external/data/script url(...)
  if (normalized.includes("url(")) {
    const urlMatches = normalized.match(/url\(([^)]*)(?:\)|$)/g);
    if (!urlMatches || urlMatches.length === 0) {
      return false;
    }
    for (const m of urlMatches) {
      if (!m.endsWith(")")) {
        return false;
      }
      const inner = m
        .slice(4, -1)
        .trim()
        .replace(/^['"]|['"]$/g, "")
        .trim();
      if (!inner.startsWith("#")) {
        return false;
      }
    }
  }

  if (
    attrLower === "style" &&
    (normalized.includes("@import") || normalized.includes("behavior:"))
  ) {
    return false;
  }

  return true;
}

function sanitizeSvgNodeTree(sourceRoot: Node, doc: Document): string {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const outputContainer = doc.createElement("div");

  const appendSanitized = (source: Node, targetParent: Node) => {
    for (const child of Array.from(source.childNodes)) {
      if (child.nodeType === 3) {
        targetParent.appendChild(doc.createTextNode(child.textContent ?? ""));
        continue;
      }
      if (child.nodeType !== 1) continue;

      const el = child as Element;
      const lowerTag = el.tagName.toLowerCase();
      const canonicalTag = ALLOWED_SVG_TAGS[lowerTag];
      if (!canonicalTag) {
        // Drop disallowed tags and their subtrees completely
        continue;
      }

      const cleanEl = doc.createElementNS(SVG_NS, canonicalTag);
      for (const attr of Array.from(el.attributes)) {
        const attrLower = attr.name.toLowerCase().trim();
        if (attrLower.startsWith("on")) continue;
        if (!ALLOWED_SVG_ATTRS.has(attrLower)) continue;
        if (!isSafeSvgAttrValue(attrLower, attr.value)) continue;
        const canonicalAttr = CANONICAL_SVG_ATTRS[attrLower] ?? attrLower;
        cleanEl.setAttribute(canonicalAttr, attr.value);
      }

      appendSanitized(el, cleanEl);
      targetParent.appendChild(cleanEl);
    }
  };

  appendSanitized(sourceRoot, outputContainer);
  return outputContainer.innerHTML.trim();
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  lpar: "(",
  rpar: ")",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
  sol: "/",
  bsol: "\\",
  semi: ";",
  num: "#",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(?:#x([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z]+);)/gi,
    (full, hex?: string, dec?: string, named?: string) => {
      if (hex !== undefined) {
        return safeFromCodePoint(parseInt(hex, 16));
      }
      if (dec !== undefined) {
        return safeFromCodePoint(parseInt(dec, 10));
      }
      if (named !== undefined) {
        const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
        return mapped !== undefined ? mapped : full;
      }
      return full;
    }
  );
}

const DANGEROUS_SUBTREE_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "style",
  "a",
  "set",
  "animate",
  "animatetransform",
  "animatemotion",
]);

const VOID_DISALLOWED_TAGS = new Set(["img"]);

function scanPastQuotedGt(input: string, startIndex: number): number {
  let i = startIndex;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len && input[i] !== quote) {
        i++;
      }
      if (i < len && input[i] === quote) i++;
      continue;
    }
    if (ch === ">") {
      return i + 1;
    }
    i++;
  }
  return len;
}

function sanitizeSvgNonDom(svg: string): string {
  const len = svg.length;
  const out: string[] = [];
  let pos = 0;

  while (pos < len) {
    const lt = svg.indexOf("<", pos);
    if (lt === -1) {
      out.push(svg.slice(pos));
      break;
    }
    if (lt > pos) {
      out.push(svg.slice(pos, lt));
    }

    // HTML comments <!-- ... -->
    if (svg.startsWith("<!--", lt)) {
      const endComment = svg.indexOf("-->", lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Declarations / processing instructions <!...> or <?...>
    if (svg[lt + 1] === "!" || svg[lt + 1] === "?") {
      pos = scanPastQuotedGt(svg, lt + 2);
      continue;
    }

    // Closing tag </tag>
    if (svg[lt + 1] === "/") {
      const closeMatch = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(svg.slice(lt + 2));
      if (!closeMatch) {
        out.push("<");
        pos = lt + 1;
        continue;
      }
      const tagName = closeMatch[0];
      pos = scanPastQuotedGt(svg, lt + 2 + tagName.length);
      const canonicalTag = ALLOWED_SVG_TAGS[tagName.toLowerCase()];
      if (canonicalTag) {
        out.push(`</${canonicalTag}>`);
      }
      continue;
    }

    // Opening or self-closing tag <tag ...>
    const openMatch = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(svg.slice(lt + 1));
    if (!openMatch) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    const tagName = openMatch[0];
    let i = lt + 1 + tagName.length;
    if (i < len && !/[\s/>]/.test(svg[i])) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    const attrs: Array<{ name: string; value: string }> = [];
    let selfClosing = false;
    while (i < len) {
      while (i < len && (/\s/.test(svg[i]) || svg[i] === "/")) {
        if (svg[i] === "/") selfClosing = true;
        i++;
      }
      if (i >= len) break;
      if (svg[i] === ">") {
        i++;
        break;
      }

      selfClosing = false;
      const nameStart = i;
      while (i < len && !/[\s=/>]/.test(svg[i])) {
        i++;
      }
      const attrName = svg.slice(nameStart, i);
      if (!attrName) {
        i++;
        continue;
      }

      while (i < len && /\s/.test(svg[i])) i++;
      let attrValue = "";
      if (i < len && svg[i] === "=") {
        i++;
        while (i < len && /\s/.test(svg[i])) i++;
        if (i < len && (svg[i] === '"' || svg[i] === "'")) {
          const quote = svg[i++];
          const valStart = i;
          while (i < len && svg[i] !== quote) {
            i++;
          }
          attrValue = svg.slice(valStart, i);
          if (i < len && svg[i] === quote) i++;
        } else {
          const valStart = i;
          while (i < len && !/[\s>]/.test(svg[i])) {
            if (svg[i] === "/" && svg[i + 1] === ">") {
              selfClosing = true;
              break;
            }
            i++;
          }
          attrValue = svg.slice(valStart, i);
        }
      }
      attrs.push({ name: attrName, value: attrValue });
    }

    pos = i;
    const lowerTag = tagName.toLowerCase();

    if (DANGEROUS_SUBTREE_TAGS.has(lowerTag)) {
      if (!selfClosing) {
        const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const closeRe = new RegExp(`<\\s*/\\s*${escaped}\\s*>`, "i");
        const closeMatch = closeRe.exec(svg.slice(pos));
        pos = closeMatch ? pos + closeMatch.index + closeMatch[0].length : len;
      }
      continue;
    }

    if (VOID_DISALLOWED_TAGS.has(lowerTag)) {
      continue;
    }

    const canonicalTag = ALLOWED_SVG_TAGS[lowerTag];
    if (!canonicalTag) {
      if (!selfClosing) {
        const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const closeRe = new RegExp(`<\\s*/\\s*${escaped}\\s*>`, "i");
        const closeMatch = closeRe.exec(svg.slice(pos));
        if (closeMatch) {
          pos = pos + closeMatch.index + closeMatch[0].length;
        }
      }
      continue;
    }

    const keptAttrs: string[] = [];
    for (const attr of attrs) {
      const attrLower = attr.name.toLowerCase().trim();
      if (attrLower.startsWith("on")) continue;
      if (!ALLOWED_SVG_ATTRS.has(attrLower)) continue;
      const decodedVal = decodeHtmlEntities(attr.value);
      if (!isSafeSvgAttrValue(attrLower, decodedVal)) continue;
      const canonicalAttr = CANONICAL_SVG_ATTRS[attrLower] ?? attrLower;
      const safeEscaped = decodedVal
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      keptAttrs.push(`${canonicalAttr}="${safeEscaped}"`);
    }

    const attrStr = keptAttrs.length > 0 ? " " + keptAttrs.join(" ") : "";
    out.push(`<${canonicalTag}${attrStr}${selfClosing ? "/>" : ">"}`);
  }

  return out.join("").trim();
}

export function sanitizeSvgFormula(svg: string): string {
  if (!svg) return "";

  if (typeof DOMParser !== "undefined") {
    try {
      const parsed = new DOMParser().parseFromString(svg, "text/html");
      if (parsed && parsed.body) {
        return sanitizeSvgNodeTree(parsed.body, parsed);
      }
    } catch {
      // Fall through to template/regex fallback
    }
  }

  if (typeof document !== "undefined") {
    try {
      const template = document.createElement("template");
      template.innerHTML = svg;
      return sanitizeSvgNodeTree(template.content, document);
    } catch {
      // Fall through to non-DOM fallback
    }
  }

  // Non-DOM fallback: quote-aware tokenizer, HTML entity decoding, and allowlist filtering
  return sanitizeSvgNonDom(svg);
}
