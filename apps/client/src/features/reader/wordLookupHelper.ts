import type {
  BaseLexiconEntry,
  BundleLang,
  ContextualNote,
  CoreLang,
  LookupWordResponse,
  StudyBundle,
  StudyParagraph,
  StudySentence,
  StudyTarget,
} from "@polyglot-intel/contracts";

export type LangCode = CoreLang;

export type WordFamiliarity = "unknown" | "learning" | "mastered" | "neutral";

export interface WordOccurrence {
  pid: string;
  sid: string;
  snippet: string;
}

export interface WordSheetEntry {
  surface: string;
  lemma: string;
  isPhrase: boolean;
  paragraphId: string;
  sentenceId: string;
  tokenStartIdx: number;
  tokenEndIdx: number;
  pos?: string;
  ipaOrReading?: string;
  genderOrPlural?: string;
  contextMeaningZh?: string;
  baseMeanings: string[];
  baseMeaningContrastZh?: string;
  nuanceBridgeZh?: string;
  grammarRoleZh?: string;
  collocation?: string;
  occurrencePids: string[];
  occurrences: WordOccurrence[];
  isEphemeral?: boolean;
  source: "bundle" | "dict" | "llm" | "fallback";
  isLoading?: boolean;
}

export interface NormalizedSentenceToken {
  idx: number;
  surface: string;
  lemma: string;
  pos?: string | null;
  reading?: string | null;
  start: number;
  end: number;
  isPunct: boolean;
  isWhitespace: boolean;
  clickable: boolean;
}

const PLACEHOLDER_PREFIXES = [
  "点击句子下方「译文」",
  "关键词参考：",
  "已保存链接",
  "[待翻译]",
  "（待翻译）",
];

const EN_DE_TOKEN_RE =
  /([A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß]+)*)|(\s+)|([^\sA-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß]+)/g;

const JA_TOKEN_RE =
  /([\u4e00-\u9fff\u3400-\u4dbf]+[\u3040-\u309f]*|[\u30a0-\u30ffー]+|[\u3040-\u309f]+|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*)|(\s+)|([^\s\u4e00-\u9fff\u3400-\u4dbf\u30a0-\u30ffー\u3040-\u309fA-Za-z0-9]+)/g;

const PURE_PUNCT_RE = /^[\p{P}\p{S}]+$/u;
const HAS_KANJI_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const CJK_END_PUNCT_RE = /[。！？；：、，）」』】》]$/;

export function resolveEffectiveLang(lang: BundleLang): LangCode {
  if (lang === "ja" || lang === "de" || lang === "en") {
    return lang;
  }
  return "en";
}

export function isPlaceholderTranslation(
  text: string | null | undefined
): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  return PLACEHOLDER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * Returns the paragraph's cohesive Chinese translation.
 * Prefers v1.1 `p.zhTranslation`, falling back cleanly to joining non-placeholder
 * sentence translations for legacy v1.0 bundles.
 */
export function getParagraphCohesiveTranslation(p: StudyParagraph): string {
  if (!isPlaceholderTranslation(p.zhTranslation)) {
    return (p.zhTranslation ?? "").trim();
  }
  const parts = p.sentences
    .map((s) => (s.zhTranslation ?? "").trim())
    .filter((t) => !isPlaceholderTranslation(t));

  if (parts.length === 0) return "";

  let joined = parts[0];
  for (let i = 1; i < parts.length; i += 1) {
    const next = parts[i];
    if (CJK_END_PUNCT_RE.test(joined)) {
      joined += next;
    } else {
      joined += ` ${next}`;
    }
  }
  return joined;
}

function isTokenPunctOrSpace(surface: string, explicitIsPunct?: boolean | null): {
  isWhitespace: boolean;
  isPunct: boolean;
} {
  const isWhitespace = /^\s+$/.test(surface);
  if (isWhitespace) {
    return { isWhitespace: true, isPunct: false };
  }
  if (typeof explicitIsPunct === "boolean") {
    return { isWhitespace: false, isPunct: explicitIsPunct };
  }
  return {
    isWhitespace: false,
    isPunct: PURE_PUNCT_RE.test(surface),
  };
}

function isClickableToken(
  surface: string,
  lang: LangCode,
  isWhitespace: boolean,
  isPunct: boolean
): boolean {
  if (isWhitespace || isPunct) return false;
  const trimmed = surface.trim();
  if (!trimmed) return false;
  if (/^\d+(?:[.,]\d+)*%?$/.test(trimmed)) return false;
  if (lang === "ja") {
    return trimmed.length >= 1;
  }
  return trimmed.length >= 1 && /[A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß]/.test(trimmed);
}

/**
 * Prefers PC-precomputed `s.tokens` (preserving exact JA segmentation + hiragana reading)
 * while guaranteeing lossless character spans across `s.rawText`, and falls back gracefully
 * to clean span-preserving tokenization for legacy v1.0 bundles.
 */
export function getSentenceTokens(
  s: StudySentence,
  lang: LangCode
): NormalizedSentenceToken[] {
  const raw = s.rawText ?? "";
  if (!raw) return [];

  if (Array.isArray(s.tokens) && s.tokens.length > 0) {
    const out: NormalizedSentenceToken[] = [];
    let cursor = 0;

    const pushGap = (gapStart: number, gapEnd: number) => {
      if (gapEnd <= gapStart) return;
      const gapText = raw.slice(gapStart, gapEnd);
      const { isWhitespace, isPunct } = isTokenPunctOrSpace(gapText);
      out.push({
        idx: out.length,
        surface: gapText,
        lemma: gapText.trim().toLowerCase(),
        pos: null,
        reading: null,
        start: gapStart,
        end: gapEnd,
        isPunct,
        isWhitespace,
        clickable: isClickableToken(gapText, lang, isWhitespace, isPunct),
      });
    };

    for (const tok of s.tokens) {
      if (!tok || typeof tok.surface !== "string" || tok.surface.length === 0) {
        continue;
      }
      let start =
        typeof tok.start === "number" &&
        tok.start >= cursor &&
        tok.start <= raw.length
          ? tok.start
          : -1;
      let end =
        typeof tok.end === "number" &&
        start >= 0 &&
        tok.end >= start &&
        tok.end <= raw.length
          ? tok.end
          : -1;

      if (start < 0 || end < 0 || raw.slice(start, end) !== tok.surface) {
        const found = raw.indexOf(tok.surface, cursor);
        if (found >= 0) {
          start = found;
          end = found + tok.surface.length;
        } else {
          start = cursor;
          end = Math.min(raw.length, cursor + tok.surface.length);
        }
      }

      if (start > cursor) {
        pushGap(cursor, start);
      }

      const { isWhitespace, isPunct } = isTokenPunctOrSpace(
        tok.surface,
        tok.isPunct
      );
      const lemma =
        tok.lemma && tok.lemma.trim().length > 0
          ? tok.lemma.trim()
          : lang === "ja"
          ? tok.surface
          : tok.surface.toLowerCase();

      out.push({
        idx: out.length,
        surface: tok.surface,
        lemma,
        pos: tok.pos ?? null,
        reading: tok.reading ?? null,
        start,
        end,
        isPunct,
        isWhitespace,
        clickable: isClickableToken(tok.surface, lang, isWhitespace, isPunct),
      });
      cursor = Math.max(cursor, end);
    }

    if (cursor < raw.length) {
      pushGap(cursor, raw.length);
    }

    if (out.length > 0) {
      return out;
    }
  }

  // Fallback span-preserving tokenizer for legacy v1.0 bundles
  const bunsetsuReadingMap = new Map<string, string>();
  if (lang === "ja" && s.jaDeMorphology?.bunsetsuTokens) {
    for (const bt of s.jaDeMorphology.bunsetsuTokens) {
      if (bt.surface && bt.reading && !bt.hideFurigana) {
        bunsetsuReadingMap.set(bt.surface, bt.reading);
      }
    }
  }

  const out: NormalizedSentenceToken[] = [];
  const regex = lang === "ja" ? new RegExp(JA_TOKEN_RE.source, "g") : new RegExp(EN_DE_TOKEN_RE.source, "g");
  let match: RegExpExecArray | null;
  let lastIndex = 0;

  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const missed = raw.slice(lastIndex, match.index);
      const { isWhitespace, isPunct } = isTokenPunctOrSpace(missed);
      out.push({
        idx: out.length,
        surface: missed,
        lemma: missed.trim().toLowerCase(),
        pos: null,
        reading: null,
        start: lastIndex,
        end: match.index,
        isPunct,
        isWhitespace,
        clickable: false,
      });
    }

    const surface = match[0];
    const start = match.index;
    const end = start + surface.length;
    const isWordGroup = Boolean(match[1]);
    const isWhitespace = Boolean(match[2]);
    const isPunct = !isWordGroup && !isWhitespace;

    // Infer lemma from matching target if overlapping charRange
    const targetHit = s.targets.find(
      (t) =>
        t.charRange &&
        t.charRange[0] <= start &&
        t.charRange[1] >= end &&
        t.charRange[1] > t.charRange[0]
    );
    const lemma = targetHit?.lemma
      ? targetHit.lemma
      : lang === "ja"
      ? surface
      : surface.toLowerCase();

    const reading =
      lang === "ja" && HAS_KANJI_RE.test(surface)
        ? bunsetsuReadingMap.get(surface) ?? null
        : null;

    out.push({
      idx: out.length,
      surface,
      lemma,
      pos: targetHit?.pos ?? null,
      reading,
      start,
      end,
      isPunct,
      isWhitespace,
      clickable: isWordGroup && isClickableToken(surface, lang, isWhitespace, isPunct),
    });

    lastIndex = end;
  }

  if (lastIndex < raw.length) {
    const tail = raw.slice(lastIndex);
    const { isWhitespace, isPunct } = isTokenPunctOrSpace(tail);
    out.push({
      idx: out.length,
      surface: tail,
      lemma: tail.trim().toLowerCase(),
      pos: null,
      reading: null,
      start: lastIndex,
      end: raw.length,
      isPunct,
      isWhitespace,
      clickable: false,
    });
  }

  return out;
}

export function findAdjacentWordTokenIndex(
  tokens: NormalizedSentenceToken[],
  fromIdx: number,
  direction: -1 | 1
): number | null {
  let i = fromIdx + direction;
  while (i >= 0 && i < tokens.length) {
    if (tokens[i].clickable) {
      return i;
    }
    i += direction;
  }
  return null;
}

function lookupLexiconEntry(
  lexicon: Record<string, BaseLexiconEntry> | null | undefined,
  candidates: string[]
): BaseLexiconEntry | null {
  if (!lexicon) return null;

  const tried = new Set<string>();
  const tryKey = (k: string): BaseLexiconEntry | null => {
    if (!k || tried.has(k)) return null;
    tried.add(k);
    if (Object.prototype.hasOwnProperty.call(lexicon, k)) {
      return lexicon[k] ?? null;
    }
    return null;
  };

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const hit =
      tryKey(trimmed) ??
      tryKey(trimmed.toLowerCase()) ??
      tryKey(trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase());
    if (hit) return hit;

    // Gentle English morphological fallback for legacy bundles without lemma maps
    const lower = trimmed.toLowerCase();
    if (lower.endsWith("ies") && lower.length > 4) {
      const h = tryKey(lower.slice(0, -3) + "y");
      if (h) return h;
    }
    if (lower.endsWith("ing") && lower.length > 5) {
      const h = tryKey(lower.slice(0, -3)) ?? tryKey(lower.slice(0, -3) + "e");
      if (h) return h;
    }
    if (lower.endsWith("ed") && lower.length > 4) {
      const h = tryKey(lower.slice(0, -2)) ?? tryKey(lower.slice(0, -1));
      if (h) return h;
    }
    if (lower.endsWith("es") && lower.length > 4) {
      const h = tryKey(lower.slice(0, -2));
      if (h) return h;
    }
    if (lower.endsWith("s") && lower.length > 3) {
      const h = tryKey(lower.slice(0, -1));
      if (h) return h;
    }
  }

  // Case-insensitive scan fallback for German capitalized nouns or mixed-case keys
  const lowerCandidates = new Set(
    candidates.map((c) => c.trim().toLowerCase()).filter(Boolean)
  );
  for (const [k, v] of Object.entries(lexicon)) {
    if (
      lowerCandidates.has(k.toLowerCase()) ||
      (v?.lemma && lowerCandidates.has(v.lemma.toLowerCase()))
    ) {
      return v;
    }
  }
  return null;
}

function spanOverlaps(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function findMatchingContextualNote(
  notes: ContextualNote[] | null | undefined,
  surface: string,
  lemma: string,
  charStart: number,
  charEnd: number,
  isPhrase: boolean
): ContextualNote | null {
  if (!Array.isArray(notes) || notes.length === 0) return null;
  const normSurface = surface.trim().toLowerCase();
  const normLemma = lemma.trim().toLowerCase();

  // 1. Exact span match
  const exactSpan = notes.find(
    (n) =>
      typeof n.spanStart === "number" &&
      typeof n.spanEnd === "number" &&
      n.spanStart === charStart &&
      n.spanEnd === charEnd
  );
  if (exactSpan) return exactSpan;

  // 2. Exact surface match (prefer matching isPhrase)
  const exactSurface =
    notes.find(
      (n) =>
        n.surface.trim().toLowerCase() === normSurface &&
        Boolean(n.isPhrase) === isPhrase
    ) ?? notes.find((n) => n.surface.trim().toLowerCase() === normSurface);
  if (exactSurface) return exactSurface;

  // 3. Exact lemma match when single word
  if (!isPhrase) {
    const exactLemma = notes.find(
      (n) =>
        !n.isPhrase &&
        n.lemma.trim().toLowerCase() === normLemma
    );
    if (exactLemma) return exactLemma;
  }

  // 4. Overlapping span match (e.g. tapping a word that is part of an annotated idiom/phrase)
  const coveringSpan = notes.find(
    (n) =>
      typeof n.spanStart === "number" &&
      typeof n.spanEnd === "number" &&
      spanOverlaps(n.spanStart, n.spanEnd, charStart, charEnd) &&
      (isPhrase ? Boolean(n.isPhrase) || (n.spanEnd - n.spanStart >= charEnd - charStart) : true)
  );
  if (coveringSpan) return coveringSpan;

  // 5. Lemma fallback
  return (
    notes.find((n) => n.lemma.trim().toLowerCase() === normLemma) ?? null
  );
}

function findMatchingTarget(
  targets: StudyTarget[],
  surface: string,
  lemma: string,
  charStart: number,
  charEnd: number
): StudyTarget | null {
  if (!targets || targets.length === 0) return null;
  const normSurface = surface.trim().toLowerCase();
  const normLemma = lemma.trim().toLowerCase();

  const byExactSpan = targets.find(
    (t) =>
      t.charRange &&
      t.charRange[0] === charStart &&
      t.charRange[1] === charEnd
  );
  if (byExactSpan) return byExactSpan;

  const byOverlap = targets.find(
    (t) =>
      t.charRange &&
      t.charRange[1] > t.charRange[0] &&
      spanOverlaps(t.charRange[0], t.charRange[1], charStart, charEnd)
  );
  if (byOverlap) return byOverlap;

  return (
    targets.find(
      (t) =>
        t.lemma.trim().toLowerCase() === normLemma ||
        t.lemma.trim().toLowerCase() === normSurface
    ) ?? null
  );
}

function buildSnippet(text: string, matchIdx: number, matchLen: number): string {
  const maxLen = 92;
  if (text.length <= maxLen) return text;
  const half = Math.floor((maxLen - matchLen) / 2);
  const start = Math.max(0, matchIdx - half);
  const end = Math.min(text.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scanArticleOccurrences(
  bundle: StudyBundle,
  surface: string,
  lemma: string,
  lang: LangCode,
  extraPids?: string[] | null
): { occurrencePids: string[]; occurrences: WordOccurrence[] } {
  const normSurface = surface.trim().toLowerCase();
  const normLemma = lemma.trim().toLowerCase();
  const searchTerms = Array.from(
    new Set([normSurface, normLemma].filter((t) => t.length > 0))
  );

  const wordRegexes =
    lang === "ja"
      ? searchTerms.map((t) => new RegExp(escapeRegExp(t), "i"))
      : searchTerms.map((t) => new RegExp(`(?<![A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß])${escapeRegExp(t)}(?![A-Za-zÀ-ÖØ-öø-ÿÄÖÜäöüß])`, "i"));

  const occurrences: WordOccurrence[] = [];
  const seenSids = new Set<string>();
  const pidSet = new Set<string>();

  for (const para of bundle.paragraphs) {
    let matchedInPara = false;
    for (const sent of para.sentences) {
      if (seenSids.has(sent.sid)) continue;

      let matchIdx = -1;
      let matchLen = 0;

      // Check precomputed token lemmas first
      if (Array.isArray(sent.tokens) && sent.tokens.length > 0) {
        const tokHit = sent.tokens.find(
          (tok) =>
            tok.lemma.trim().toLowerCase() === normLemma ||
            tok.surface.trim().toLowerCase() === normSurface
        );
        if (tokHit) {
          matchIdx =
            typeof tokHit.start === "number"
              ? tokHit.start
              : Math.max(0, sent.rawText.toLowerCase().indexOf(tokHit.surface.toLowerCase()));
          matchLen = tokHit.surface.length;
        }
      }

      if (matchIdx < 0) {
        for (const re of wordRegexes) {
          const m = re.exec(sent.rawText);
          if (m) {
            matchIdx = m.index;
            matchLen = m[0].length;
            break;
          }
        }
      }

      if (matchIdx >= 0) {
        seenSids.add(sent.sid);
        pidSet.add(para.pid);
        matchedInPara = true;
        occurrences.push({
          pid: para.pid,
          sid: sent.sid,
          snippet: buildSnippet(sent.rawText, matchIdx, matchLen),
        });
      }
    }

    // Honor explicit occurrencePids from ContextualNote even if inflected differently
    if (!matchedInPara && extraPids?.includes(para.pid) && para.sentences[0]) {
      const firstSent = para.sentences[0];
      if (!seenSids.has(firstSent.sid)) {
        seenSids.add(firstSent.sid);
        pidSet.add(para.pid);
        occurrences.push({
          pid: para.pid,
          sid: firstSent.sid,
          snippet: buildSnippet(firstSent.rawText, 0, Math.min(20, firstSent.rawText.length)),
        });
      }
    }
  }

  return {
    occurrencePids: Array.from(pidSet),
    occurrences,
  };
}

export interface ResolveWordParams {
  bundle: StudyBundle;
  paragraphId: string;
  sentenceId: string;
  tokenStartIdx: number;
  tokenEndIdx?: number;
  lang?: LangCode;
}

/**
 * Resolves ANY tapped token or expanded phrase (`tokenStartIdx..tokenEndIdx`) directly
 * from a StudyBundle (`contextualNotes`, `targets`, `articleLexicon`, `articleOverview.glossary`,
 * `ephemeralGlossary`) and scans all paragraphs for `occurrencePids` & snippets.
 */
export function resolveWordFromBundle({
  bundle,
  paragraphId,
  sentenceId,
  tokenStartIdx,
  tokenEndIdx,
  lang: explicitLang,
}: ResolveWordParams): WordSheetEntry | null {
  const para = bundle.paragraphs.find((p) => p.pid === paragraphId);
  if (!para) return null;
  const sent = para.sentences.find((s) => s.sid === sentenceId);
  if (!sent) return null;

  const lang = explicitLang ?? resolveEffectiveLang(bundle.lang);
  const tokens = getSentenceTokens(sent, lang);
  if (tokens.length === 0) return null;

  const clampedA = Math.max(0, Math.min(tokens.length - 1, tokenStartIdx));
  const clampedB = Math.max(
    0,
    Math.min(tokens.length - 1, tokenEndIdx ?? tokenStartIdx)
  );
  const startIdx = Math.min(clampedA, clampedB);
  const endIdx = Math.max(clampedA, clampedB);

  const startTok = tokens[startIdx];
  const endTok = tokens[endIdx];
  const charStart = startTok.start;
  const charEnd = endTok.end;

  const surface =
    startIdx === endIdx
      ? startTok.surface
      : sent.rawText.slice(charStart, charEnd).trim();

  if (!surface) return null;

  const clickableCount = tokens
    .slice(startIdx, endIdx + 1)
    .filter((t) => t.clickable).length;
  const isExpandedPhrase = clickableCount >= 2 || surface.includes(" ");

  const initialLemma =
    startIdx === endIdx
      ? startTok.lemma || surface
      : surface.toLowerCase();

  const matchedNote = findMatchingContextualNote(
    sent.contextualNotes,
    surface,
    initialLemma,
    charStart,
    charEnd,
    isExpandedPhrase
  );

  // Also search across other sentences' contextualNotes if same lemma appears in bundle
  let crossSentenceNote: ContextualNote | null = null;
  if (!matchedNote) {
    const normL = initialLemma.toLowerCase();
    const normS = surface.toLowerCase();
    for (const p of bundle.paragraphs) {
      for (const s of p.sentences) {
        const hit = (s.contextualNotes ?? []).find(
          (n) =>
            n.lemma.trim().toLowerCase() === normL ||
            n.surface.trim().toLowerCase() === normS
        );
        if (hit) {
          crossSentenceNote = hit;
          break;
        }
      }
      if (crossSentenceNote) break;
    }
  }

  const note = matchedNote ?? crossSentenceNote;

  const matchedTarget = findMatchingTarget(
    sent.targets ?? [],
    surface,
    note?.lemma ?? initialLemma,
    charStart,
    charEnd
  );

  const glossaryItem =
    bundle.articleOverview?.glossary?.find(
      (g) =>
        g.term.trim().toLowerCase() === surface.toLowerCase() ||
        g.term.trim().toLowerCase() === initialLemma.toLowerCase() ||
        (note?.lemma &&
          g.term.trim().toLowerCase() === note.lemma.trim().toLowerCase())
    ) ?? null;

  const ephemeralItem =
    bundle.ephemeralGlossary?.find(
      (e) =>
        e.term.trim().toLowerCase() === surface.toLowerCase() ||
        e.term.trim().toLowerCase() === initialLemma.toLowerCase()
    ) ?? null;

  const lexiconEntry = lookupLexiconEntry(bundle.articleLexicon, [
    note?.lemma ?? "",
    matchedTarget?.lemma ?? "",
    initialLemma,
    surface,
  ]);

  const resolvedLemma =
    note?.lemma?.trim() ||
    matchedTarget?.lemma?.trim() ||
    lexiconEntry?.lemma?.trim() ||
    initialLemma;

  const isPhrase =
    isExpandedPhrase ||
    Boolean(matchedNote?.isPhrase && matchedNote.surface.trim().toLowerCase() === surface.toLowerCase());

  // Compose baseMeanings cleanly (deduplicated)
  const baseMeanings: string[] = [];
  const pushBase = (m: string | null | undefined) => {
    const clean = (m ?? "").trim();
    if (clean && !baseMeanings.includes(clean)) {
      baseMeanings.push(clean);
    }
  };
  if (lexiconEntry?.baseMeanings) {
    for (const m of lexiconEntry.baseMeanings) {
      pushBase(m);
    }
  }
  pushBase(matchedTarget?.baseMeaningZh);
  pushBase(glossaryItem?.baseMeaningZh);

  const contextMeaningZh =
    note?.contextMeaningZh?.trim() ||
    matchedTarget?.contextMeaningZh?.trim() ||
    matchedTarget?.inlineGloss?.trim() ||
    glossaryItem?.articleTranslationZh?.trim() ||
    ephemeralItem?.zhGloss?.trim() ||
    undefined;

  const nuanceBridgeZh =
    note?.nuanceBridgeZh?.trim() ||
    matchedTarget?.nuanceBridgeZh?.trim() ||
    matchedTarget?.polysemyWarning?.trim() ||
    matchedTarget?.falseFriendNote?.trim() ||
    glossaryItem?.noteZh?.trim() ||
    undefined;

  const pos =
    note?.pos?.trim() ||
    matchedTarget?.pos?.trim() ||
    lexiconEntry?.pos?.trim() ||
    startTok.pos?.trim() ||
    undefined;

  const ipaOrReading =
    note?.ipaOrReading?.trim() ||
    matchedTarget?.ipaOrReading?.trim() ||
    lexiconEntry?.ipaOrReading?.trim() ||
    (startIdx === endIdx ? startTok.reading?.trim() : undefined) ||
    undefined;

  const genderOrPlural = lexiconEntry?.genderOrPlural?.trim() || undefined;
  const baseMeaningContrastZh =
    note?.baseMeaningContrastZh?.trim() || undefined;
  const grammarRoleZh = note?.grammarRoleZh?.trim() || undefined;
  const collocation =
    note?.collocation?.trim() || matchedTarget?.collocation?.trim() || undefined;

  const isEphemeral = Boolean(
    note?.isEphemeral ||
      matchedTarget?.triageRole === "EPHEMERAL_GLOSS" ||
      ephemeralItem
  );

  const { occurrencePids, occurrences } = scanArticleOccurrences(
    bundle,
    surface,
    resolvedLemma,
    lang,
    note?.occurrencePids
  );

  const source: WordSheetEntry["source"] =
    note || matchedTarget || glossaryItem || ephemeralItem
      ? "bundle"
      : lexiconEntry
      ? "dict"
      : "fallback";

  return {
    surface,
    lemma: resolvedLemma,
    isPhrase,
    paragraphId,
    sentenceId,
    tokenStartIdx: startIdx,
    tokenEndIdx: endIdx,
    pos,
    ipaOrReading,
    genderOrPlural,
    contextMeaningZh,
    baseMeanings,
    baseMeaningContrastZh,
    nuanceBridgeZh,
    grammarRoleZh,
    collocation,
    occurrencePids,
    occurrences,
    isEphemeral,
    source,
    isLoading: false,
  };
}

/**
 * Merges a live PC worker `LookupWordResponse` into an existing `WordSheetEntry`,
 * preserving paragraph/token coordinates and article occurrence metadata.
 */
export function mergeLookupResponseIntoEntry(
  entry: WordSheetEntry,
  response: LookupWordResponse
): WordSheetEntry {
  const mergedBase =
    Array.isArray(response.baseMeanings) && response.baseMeanings.length > 0
      ? response.baseMeanings
      : entry.baseMeanings;

  return {
    ...entry,
    surface: response.surface || entry.surface,
    lemma: response.lemma || entry.lemma,
    pos: response.pos ?? entry.pos,
    ipaOrReading: response.ipaOrReading ?? entry.ipaOrReading,
    contextMeaningZh: response.contextMeaningZh || entry.contextMeaningZh,
    baseMeanings: mergedBase,
    baseMeaningContrastZh:
      response.baseMeaningContrastZh ?? entry.baseMeaningContrastZh,
    nuanceBridgeZh: response.nuanceBridgeZh ?? entry.nuanceBridgeZh,
    grammarRoleZh: response.grammarRoleZh ?? entry.grammarRoleZh,
    collocation: response.collocation ?? entry.collocation,
    source: response.source,
    isLoading: false,
  };
}

export function resolveTokenFamiliarity(params: {
  token: NormalizedSentenceToken;
  sentence: StudySentence;
  familiarityByLemma?: Record<string, WordFamiliarity>;
  showUnderlines?: boolean;
}): WordFamiliarity {
  const { token, sentence, familiarityByLemma, showUnderlines = true } = params;
  if (!showUnderlines || !token.clickable) {
    return "neutral";
  }

  if (familiarityByLemma) {
    const exact =
      familiarityByLemma[token.lemma] ??
      familiarityByLemma[token.lemma.toLowerCase()] ??
      familiarityByLemma[token.surface] ??
      familiarityByLemma[token.surface.toLowerCase()];
    if (exact) return exact;
  }

  // Check if token overlaps a StudyTarget or highlight ContextualNote
  const matchedTarget = (sentence.targets ?? []).find(
    (t) =>
      t.charRange &&
      t.charRange[1] > t.charRange[0] &&
      spanOverlaps(t.charRange[0], t.charRange[1], token.start, token.end)
  );
  if (matchedTarget) {
    if (matchedTarget.scaffoldTier === 0) return "unknown";
    if (matchedTarget.scaffoldTier === 1) return "learning";
    return "mastered";
  }

  const matchedHighlightNote = (sentence.contextualNotes ?? []).find(
    (n) =>
      n.isHighlightTarget &&
      !n.isEphemeral &&
      ((typeof n.spanStart === "number" &&
        typeof n.spanEnd === "number" &&
        spanOverlaps(n.spanStart, n.spanEnd, token.start, token.end)) ||
        n.lemma.trim().toLowerCase() === token.lemma.toLowerCase())
  );
  if (matchedHighlightNote) {
    return "unknown";
  }

  return "neutral";
}

type YuduBackWindow = Window & {
  __yuduBackHandlers?: Array<() => boolean>;
};

/**
 * Registers a LIFO Android hardware/edge-swipe back handler compatible with
 * MainActivity.java's `window.__yuduBackHandlers` stack. Returns a cleanup function.
 */
export function registerAndroidBackHandler(
  handler: () => boolean
): () => void {
  if (typeof window === "undefined") return () => {};
  const win = window as YuduBackWindow;
  if (!Array.isArray(win.__yuduBackHandlers)) {
    win.__yuduBackHandlers = [];
  }
  win.__yuduBackHandlers.push(handler);

  return () => {
    const stack = win.__yuduBackHandlers;
    if (!Array.isArray(stack)) return;
    const idx = stack.lastIndexOf(handler);
    if (idx >= 0) {
      stack.splice(idx, 1);
    }
  };
}
