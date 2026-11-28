"""SLA adaptive annotation pipeline (Pass 0 pure-CPU + 2-Pass LLM + contextual word lookup)."""

from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
import logging
import math
import re
import time
from typing import Any, Sequence
import uuid

from pydantic import BaseModel, Field

from config import DEFAULT_USER_ID, UserCognitiveProfile
from db.supabase_client import DatabaseStore
from pipelines.coverage_baseline import estimate_article_coverage
from pipelines.fsrs_engine import (
    ACTIVE_REVIEW_R_MAX,
    ACTIVE_REVIEW_R_MIN,
    FSRS6Engine,
    KNOWN_CUTOFF_R,
    compute_scaffold_tier,
)
from pipelines.local_dictionary import (
    LocalDictionaryStore,
    get_default_dictionary_store,
    lemmatize_token,
)
from pipelines.morphology import (
    build_ja_bunsetsu_tokens,
    detect_de_satzklammer,
    split_de_compounds,
    tokenize_ja_morph,
)
from providers.llm_base import LLMProvider
from schemas import (
    ArticleGlossaryItem,
    ArticleOutlineItem,
    ArticleOverview,
    AudioTrack,
    BaseLexiconEntry,
    BundleAIMeta,
    CharRange,
    ClauseChunk,
    ComprehensionCheck,
    ConceptLedgerRow,
    ContextualNote,
    ContinuityDiff,
    CoreLang,
    CoverageSummary,
    DeAtomic,
    Domain,
    EphemeralGlossItem,
    ExecutivePulse,
    FalseFriendAlert,
    InlineAsset,
    JaAtomic,
    JaDeMorphology,
    LangStage,
    LexicalLedgerRow,
    LookupWordRequest,
    LookupWordResponse,
    PostReadingLoop,
    PreReadingPrimer,
    PreTeachBlocker,
    RenderMode,
    RhetoricRole,
    SatzklammerArc,
    ScaffoldTier,
    SentenceToken,
    SentenceXray,
    SourceMeta,
    StudyBundle,
    StudyParagraph,
    StudySentence,
    StudyTarget,
    SyntaxArc,
    TranslationStatus,
    TriLingualRelayAttach,
    TriageRole,
    VerbLego,
    _INFER_LEAK_MARKERS,
)

logger = logging.getLogger(__name__)

MAX_CANDIDATE_POOL = 35
MIN_BUDGET_PER_1K = 8
DEFAULT_BUDGET_PER_1K = 10
MAX_BUDGET_PER_1K = 12
COMMUTE_MORNING_MAX_TARGETS = 6
MAX_TARGETS_PER_PARAGRAPH = 3
CHUNK_SIZE_PARAGRAPHS = 5
CHUNK_MAX_PARAGRAPHS = 6
CHUNK_CONCURRENCY = 3
CHUNK_TIMEOUT_SEC = 150.0
PASS1_SPLIT_WORD_THRESHOLD = 2500
PASS1_TIMEOUT_SEC = 150.0
MAX_COMPLEX_CLAUSE_SENTENCES = 6
RETRIEVABILITY_MIN = ACTIVE_REVIEW_R_MIN
RETRIEVABILITY_MAX = ACTIVE_REVIEW_R_MAX
RETRIEVABILITY_KNOWN_CUTOFF = KNOWN_CUTOFF_R

_EN_WORD_RE = re.compile(r"[A-Za-z][A-Za-z'-]{2,}")
_DE_WORD_RE = re.compile(r"[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß-]{2,}")
_JA_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]+[\u3041-\u3096]*|[\u30a1-\u30f6]{2,}")
_JA_KANA_RE = re.compile(r"[\u3041-\u3096\u30a1-\u30f6]")

# Pass 0 sentence boundary protection tables
_EN_ABBREVIATIONS: frozenset[str] = frozenset(
    {
        "u.s",
        "u.k",
        "u.n",
        "e.u",
        "u.s.a",
        "mr",
        "mrs",
        "ms",
        "dr",
        "prof",
        "sr",
        "jr",
        "st",
        "inc",
        "ltd",
        "corp",
        "co",
        "vs",
        "e.g",
        "i.e",
        "etc",
        "al",
        "fig",
        "no",
        "vol",
        "jan",
        "feb",
        "mar",
        "apr",
        "jun",
        "jul",
        "aug",
        "sep",
        "sept",
        "oct",
        "nov",
        "dec",
        "a.m",
        "p.m",
        "gov",
        "sen",
        "rep",
        "gen",
        "dept",
        "est",
    }
)
_DE_ABBREVIATIONS: frozenset[str] = frozenset(
    {
        "z.b",
        "d.h",
        "u.a",
        "o.ä",
        "s.o",
        "s.u",
        "v.a",
        "i.d.r",
        "nr",
        "mio",
        "mrd",
        "bzw",
        "ca",
        "dr",
        "prof",
        "hr",
        "fr",
        "s",
        "abs",
        "art",
        "vgl",
        "usw",
        "evtl",
        "ggf",
        "inkl",
        "exkl",
        "str",
        "tel",
        "jan",
        "feb",
        "mär",
        "apr",
        "jun",
        "jul",
        "aug",
        "sep",
        "sept",
        "okt",
        "nov",
        "dez",
        "z",
        "d",
        "u",
        "b",
        "h",
    }
)
_DE_SPACED_ABBREV_PREFIXES: frozenset[tuple[str, str]] = frozenset(
    {
        ("z", "b"),
        ("d", "h"),
        ("u", "a"),
        ("o", "ä"),
        ("v", "a"),
    }
)
_SENT_PUNCT_SCAN_RE = re.compile(r"([.!?]+)([\"'”’\)\]]*)")
_JA_SENT_PUNCT_SCAN_RE = re.compile(r"([。！？]+)([」』”）\)\]]*)")

DE_STANDARD_PHONEMES: tuple[str, ...] = (
    "sch",
    "ch",
    "sp",
    "st",
    "ei",
    "ie",
    "eu",
    "äu",
    "au",
    "qu",
    "ng",
    "nk",
    "pf",
    "ck",
    "tz",
    "ig",
    "ä",
    "ö",
    "ü",
    "ß",
    "z",
    "v",
    "w",
    "j",
)

STOPWORDS_EN: frozenset[str] = frozenset(
    {
        "the",
        "and",
        "for",
        "that",
        "with",
        "this",
        "from",
        "are",
        "was",
        "were",
        "been",
        "have",
        "has",
        "had",
        "not",
        "but",
        "what",
        "all",
        "when",
        "who",
        "which",
        "will",
        "more",
        "their",
        "there",
        "about",
        "into",
        "than",
        "other",
        "they",
        "them",
        "some",
        "could",
        "would",
        "should",
        "these",
        "those",
        "after",
        "over",
        "also",
        "such",
        "only",
        "most",
        "very",
        "just",
        "while",
        "where",
        "because",
        "between",
        "being",
        "under",
        "across",
        "through",
        "during",
        "before",
        "each",
    }
)

STOPWORDS_DE: frozenset[str] = frozenset(
    {
        "der",
        "die",
        "das",
        "und",
        "den",
        "dem",
        "des",
        "ein",
        "eine",
        "einer",
        "eines",
        "einem",
        "einen",
        "mit",
        "für",
        "auf",
        "aus",
        "bei",
        "von",
        "vom",
        "zum",
        "zur",
        "über",
        "unter",
        "nach",
        "vor",
        "nicht",
        "auch",
        "noch",
        "sich",
        "sind",
        "wird",
        "werden",
        "wurde",
        "haben",
        "hat",
        "ist",
        "war",
        "als",
        "wie",
        "aber",
        "oder",
        "dass",
        "wenn",
        "weil",
        "durch",
        "gegen",
        "mehr",
        "kann",
        "muss",
        "soll",
    }
)

DOMAIN_HIGH_VALUE_TERMS: dict[Domain, frozenset[str]] = {
    "finance": frozenset(
        {
            "yield",
            "curve",
            "liquidity",
            "inflation",
            "tightening",
            "easing",
            "leverage",
            "treasury",
            "carry",
            "unwind",
            "spread",
            "valuation",
            "duration",
            "collateral",
            "repo",
            "volatility",
            "entrench",
            "normalize",
            "issuance",
            "deficit",
            "zinswende",
            "inflationär",
            "notenbank",
            "leitzins",
            "anleihe",
            "利上げ",
            "金融緩和",
            "国債",
            "金利",
            "インフレ",
        }
    ),
    "politics": frozenset(
        {
            "sanction",
            "tariff",
            "coalition",
            "sovereignty",
            "geopolitical",
            "deterrence",
            "bilateral",
            "mandate",
            "consensus",
            "subsidy",
            "escalation",
            "diplomacy",
            "electorate",
            "treaty",
            "autonomy",
            "bundestag",
            "haushalt",
            "außenpolitik",
            "安全保障",
            "外交",
            "規制",
        }
    ),
    "ai": frozenset(
        {
            "inference",
            "quantization",
            "sparsity",
            "routing",
            "throughput",
            "latency",
            "distillation",
            "benchmark",
            "attention",
            "embedding",
            "alignment",
            "autoregressive",
            "tokenizer",
            "checkpoint",
            "gradient",
            "compute",
            "reasoning",
            "hallucination",
            "multimodal",
            "speicherbandbreite",
            "rechenleistung",
            "推論",
            "量子化",
            "基盤モデル",
        }
    ),
}

FALSE_FRIENDS_JA: dict[str, FalseFriendAlert] = {
    "検討": FalseFriendAlert(
        term="検討",
        misleadingZh="检讨 / 认错",
        actualMeaning="研究、评估、讨论方案（并非自我批评）",
    ),
    "手当て": FalseFriendAlert(
        term="手当て",
        misleadingZh="手动操作 / 治病",
        actualMeaning="资金拨备、流动性应对措施或津贴",
    ),
    "手当": FalseFriendAlert(
        term="手当",
        misleadingZh="手头事务",
        actualMeaning="补贴、津贴或资金拨备",
    ),
    "勉強": FalseFriendAlert(
        term="勉強",
        misleadingZh="勉强 / 不情愿",
        actualMeaning="学习；在商业语境中亦可指降价让利",
    ),
    "用意": FalseFriendAlert(
        term="用意",
        misleadingZh="意图 / 用心",
        actualMeaning="准备、预备（如资金或方案准备）",
    ),
    "株": FalseFriendAlert(
        term="株",
        misleadingZh="植物株数",
        actualMeaning="股票、股份（金融语境高频）",
    ),
    "大丈夫": FalseFriendAlert(
        term="大丈夫",
        misleadingZh="男子汉",
        actualMeaning="没问题、稳妥、可靠",
    ),
}

FALSE_FRIENDS_DE: dict[str, FalseFriendAlert] = {
    "Billion": FalseFriendAlert(
        term="Billion",
        misleadingZh="十亿 (10^9, English billion)",
        actualMeaning="一万亿 (10^12, 长制计数；十亿在德语中为 Milliarde)",
    ),
    "Milliarde": FalseFriendAlert(
        term="Milliarde",
        misleadingZh="百万 / 亿",
        actualMeaning="十亿 (10^9)",
    ),
    "aktuell": FalseFriendAlert(
        term="aktuell",
        misleadingZh="实际的 (actual)",
        actualMeaning="当前的、最新的",
    ),
    "eventuell": FalseFriendAlert(
        term="eventuell",
        misleadingZh="最终的 (eventually)",
        actualMeaning="可能的、或许",
    ),
    "bekommen": FalseFriendAlert(
        term="bekommen",
        misleadingZh="变成 (become)",
        actualMeaning="得到、收到（变成是 werden）",
    ),
    "Konjunktur": FalseFriendAlert(
        term="Konjunktur",
        misleadingZh="猜想 (conjecture)",
        actualMeaning="经济景气周期、宏观经济形势",
    ),
}


# ---------------------------------------------------------------------------
# Structured LLM Pass Schemas (Pass 1 Macro + Pass 2 Contextual Precision)
# ---------------------------------------------------------------------------


class _Pass1ParagraphMacro(BaseModel):
    pid: str
    zhTranslation: str = ""
    discourseRoleZh: str | None = None
    discourseConnectors: list[str] = Field(default_factory=list)


class _Pass1MacroPlan(BaseModel):
    titleZh: str = ""
    coreThesis: str = ""
    causalChain: list[str] = Field(default_factory=list)
    summaryZh: str = ""
    registerAndToneZh: str | None = None
    outline: list[ArticleOutlineItem] = Field(default_factory=list)
    glossary: list[ArticleGlossaryItem] = Field(default_factory=list)
    paragraphs: list[_Pass1ParagraphMacro] = Field(default_factory=list)
    schemaContextZh: str | None = None
    predictionQuestion: str | None = None
    preTeachBlockers: list[PreTeachBlocker] = Field(default_factory=list)
    comprehensionChecks: list[ComprehensionCheck] = Field(default_factory=list)
    shadowingSentenceIds: list[str] = Field(default_factory=list)
    transferPromptZh: str | None = None
    ephemeralGlossary: list[EphemeralGlossItem] = Field(default_factory=list)
    whatChangedZh: str | None = None


_LLMMacroPass = _Pass1MacroPlan


class _LLMContextualNoteDraft(BaseModel):
    id: str = ""
    surface: str
    lemma: str = ""
    isPhrase: bool | None = None
    spanStart: int | None = None
    spanEnd: int | None = None
    pos: str | None = None
    ipaOrReading: str | None = None
    contextMeaningZh: str = ""
    baseMeaningContrastZh: str | None = None
    nuanceBridgeZh: str | None = None
    grammarRoleZh: str | None = None
    collocation: str | None = None
    occurrencePids: list[str] | None = None
    isHighlightTarget: bool | None = None
    isEphemeral: bool | None = None


class _LLMTargetChoice(BaseModel):
    lemma: str
    charRange: tuple[int, int] | None = None
    inlineGloss: str = ""
    mcqChoices: list[str] = Field(default_factory=list)
    etymologyOrTransfer: str | None = None
    falseFriendNote: str | None = None
    triageRole: TriageRole | None = None
    inferHint: str | None = None
    polysemyWarning: str | None = None
    baseMeaningZh: str | None = None
    contextMeaningZh: str | None = None
    nuanceBridgeZh: str | None = None
    pos: str | None = None
    ipaOrReading: str | None = None
    collocation: str | None = None


class _LLMSentencePlan(BaseModel):
    sid: str
    zhTranslation: str = ""
    plainL2Paraphrase: str | None = None
    rhetoricRole: RhetoricRole | None = None
    hedgingNoteZh: str | None = None
    xray: SentenceXray | None = None
    selectedTargets: list[_LLMTargetChoice] = Field(default_factory=list)
    contextualNotes: list[_LLMContextualNoteDraft] = Field(default_factory=list)
    clauseChunks: list[ClauseChunk] | None = None
    literalGlossZh: str | None = None
    discourseNoteZh: str | None = None


class _LLMParagraphPlan(BaseModel):
    pid: str
    isFoldedL1Concept: bool = False
    foldedSummaryZh: str | None = None
    paragraphsNote: str | None = None
    sentences: list[_LLMSentencePlan] = Field(default_factory=list)


class _LLMArticleAnnotation(BaseModel):
    coreThesis: str = ""
    causalChain: list[str] = Field(default_factory=list)
    paragraphs: list[_LLMParagraphPlan] = Field(default_factory=list)


class _RealtimeSentenceTranslation(BaseModel):
    zhTranslation: str = Field(min_length=1)
    plainL2Paraphrase: str | None = None


class _LLMLookupWordResult(BaseModel):
    lemma: str | None = None
    pos: str | None = None
    ipaOrReading: str | None = None
    contextMeaningZh: str = Field(min_length=1)
    baseMeaningContrastZh: str | None = None
    nuanceBridgeZh: str | None = None
    grammarRoleZh: str | None = None
    collocation: str | None = None


@dataclass
class CandidateItem:
    lemma: str
    surface: str
    bucket: str  # "critical_review" | "lapsed_or_low" | "new_i_plus_1"
    priority: float
    scaffold_tier: ScaffoldTier
    retrievability: float | None
    zh_core_gloss: str
    false_friend_note: str | None = None
    paragraph_indices: list[int] = field(default_factory=list)


@dataclass
class CandidatePoolResult:
    candidates: list[CandidateItem]
    ledger_map: dict[str, tuple[LexicalLedgerRow, float]]
    word_count: int
    excluded_known_count: int


# ---------------------------------------------------------------------------
# Pass 0: Pure-CPU 0-Token Sentence Segmentation, Lemmatization & Candidates
# ---------------------------------------------------------------------------


def count_words_for_budget(text: str, lang: CoreLang) -> int:
    """Count linguistic words for attention-budget scaling across EN, JA, and DE."""
    if lang == "ja":
        cjk_chars = len(re.findall(r"[\u3040-\u30ff\u4e00-\u9fff]", text))
        latin_words = len(re.findall(r"[A-Za-z0-9'-]+", text))
        return max(1, (cjk_chars // 2) + latin_words)
    if lang == "de":
        de_words = re.findall(r"[A-Za-zÄÖÜäöüß0-9'-]+", text)
        return max(1, len(de_words))
    en_words = re.findall(r"[A-Za-z0-9'-]+", text)
    if en_words:
        return len(en_words)
    return max(1, len(text.split()))


def _extract_preceding_token(text: str, dot_pos: int) -> str:
    """Return the non-whitespace token ending immediately at dot_pos (without trailing dot)."""
    i = dot_pos - 1
    while i >= 0 and not text[i].isspace():
        i -= 1
    token = text[i + 1 : dot_pos]
    return token.lstrip("\"'“‘„([{")


def _extract_following_word(text: str, pos: int) -> str:
    """Return the first whitespace-delimited token starting at or after pos."""
    n = len(text)
    while pos < n and text[pos].isspace():
        pos += 1
    if pos >= n:
        return ""
    j = pos
    while j < n and not text[j].isspace():
        j += 1
    return text[pos:j]


def split_into_sentences(text: str, lang: CoreLang) -> list[str]:
    """Pass 0 deterministic sentence splitter handling EN/DE abbreviations, decimals, quotes, DE ordinals & JA."""
    cleaned = re.sub(r"\s+", " ", text or "").strip()
    if not cleaned:
        return []

    if lang == "ja":
        parts: list[str] = []
        start = 0
        n = len(cleaned)
        for match in _JA_SENT_PUNCT_SCAN_RE.finditer(cleaned):
            end = match.end()
            closing_quotes = match.group(2)
            # Do not split an inline quotation like 「追加利上げを検討する。」と述べた。
            if closing_quotes and end < n and cleaned[end] in ("と", "、", "な", "の", "を", "が", "は", "も"):
                continue
            seg = cleaned[start:end].strip()
            if seg:
                parts.append(seg)
            start = end
        tail = cleaned[start:].strip()
        if tail:
            parts.append(tail)
        return parts or [cleaned]

    abbrevs = _DE_ABBREVIATIONS if lang == "de" else _EN_ABBREVIATIONS
    parts = []
    start = 0
    n = len(cleaned)

    for match in _SENT_PUNCT_SCAN_RE.finditer(cleaned):
        punct = match.group(1)
        closing = match.group(2)
        p_start = match.start(1)
        end = match.end()

        # Decimal numbers / percentages (e.g. 3.5%, $1.25) or internal dot inside a token (e.g. e.g., U.S.)
        if punct == "." and end < n and not cleaned[end].isspace():
            continue

        # End of text
        if end >= n:
            seg = cleaned[start:end].strip()
            if seg:
                parts.append(seg)
            start = end
            continue

        # Must have whitespace after terminal punctuation (+ optional closing quote)
        if not cleaned[end].isspace():
            continue

        next_word = _extract_following_word(cleaned, end)
        if not next_word:
            continue
        first_next_char = next_word.lstrip("\"'“‘„([")[0:1]

        # Ellipsis followed by lowercase continuation does not end a sentence
        if len(punct) >= 2 and punct.startswith(".") and first_next_char and first_next_char.islower():
            continue

        if punct == "." and not closing:
            prev_tok = _extract_preceding_token(cleaned, p_start)
            prev_low = prev_tok.lower().rstrip(".")

            # Multi-dot initialisms (U.S., U.K., e.g., i.e., z.B., d.h., a.m., p.m.)
            if "." in prev_low and re.fullmatch(r"(?:[a-zäöü]\.)+[a-zäöü]", prev_low):
                continue

            # Known language-specific abbreviations (Mr., Dr., Prof., Inc., Ltd., vs., Nr., Mio., Mrd., etc.)
            if prev_low in abbrevs:
                # Special check for German spaced abbreviations like "z. B.", "d. h."
                if lang == "de" and len(prev_low) == 1:
                    next_low = next_word.rstrip(".,;:!?").lower()
                    if (prev_low, next_low) in _DE_SPACED_ABBREV_PREFIXES:
                        continue
                # Non-splitting abbreviation
                continue

            # Single-letter middle initials (e.g. "J. Powell")
            if len(prev_tok) == 1 and prev_tok.isalpha():
                continue

            # German ordinals: 1- or 2-digit number + "." followed by a word (e.g. "1. Januar", "3. Quartal", "20. Jahrhundert")
            if lang == "de" and re.fullmatch(r"\d{1,2}", prev_tok):
                if first_next_char and first_next_char.isalpha():
                    continue

            # Standard EN/DE sentence start check: next token should start with uppercase, digit, or opening quote/bracket
            if first_next_char and not (
                first_next_char.isupper()
                or first_next_char.isdigit()
                or next_word[0] in "\"'“‘„(["
            ):
                continue

        # Valid sentence boundary!
        seg = cleaned[start:end].strip()
        if seg:
            parts.append(seg)
        start = end
        while start < n and cleaned[start].isspace():
            start += 1

    if start < n:
        tail = cleaned[start:].strip()
        if tail:
            parts.append(tail)

    return parts or [cleaned]


def _normalize_lemma(
    token: str,
    lang: CoreLang,
    *,
    dict_store: LocalDictionaryStore | None = None,
) -> str:
    """Delegate lemmatization to Pass 0 pure-CPU LocalDictionaryStore (replaces 4-rule stemmer)."""
    cleaned = (token or "").strip()
    if not cleaned:
        return ""
    lemma = lemmatize_token(cleaned, lang, store=dict_store)
    if not lemma:
        return cleaned if lang == "ja" else cleaned.lower()
    return lemma if lang == "ja" else lemma.lower()


def _tokenize_paragraph(
    text: str,
    lang: CoreLang,
    *,
    dict_store: LocalDictionaryStore | None = None,
) -> list[tuple[str, str]]:
    """Return list of (surface, normalized_lemma) tokens in paragraph."""
    store = dict_store or get_default_dictionary_store()
    if lang == "ja":
        morph = tokenize_ja_morph(text)
        out: list[tuple[str, str]] = []
        for tok in morph:
            if len(tok.surface) >= 2 and (
                tok.has_kanji or re.search(r"[\u30a1-\u30f6]{2,}", tok.surface)
            ):
                lemma = tok.lemma or store.lemmatize_token(tok.surface, "ja") or tok.surface
                out.append((tok.surface, lemma))
        if out:
            return out
        tokens = _JA_TOKEN_RE.findall(text)
        return [(tok, store.lemmatize_token(tok, "ja") or tok) for tok in tokens if len(tok) >= 2]
    if lang == "de":
        tokens = _DE_WORD_RE.findall(text)
        return [
            (tok, _normalize_lemma(tok, "de", dict_store=store))
            for tok in tokens
            if tok.lower() not in STOPWORDS_DE and len(tok) >= 3
        ]
    tokens = _EN_WORD_RE.findall(text)
    return [
        (tok, _normalize_lemma(tok, "en", dict_store=store))
        for tok in tokens
        if tok.lower() not in STOPWORDS_EN and len(tok) >= 3
    ]


def build_ledger_lookup(
    lexical_entries: Sequence[LexicalLedgerRow],
    fsrs_engine: FSRS6Engine,
    *,
    now: datetime | None = None,
) -> dict[str, tuple[LexicalLedgerRow, float]]:
    """Build lowercase lemma/surface lookup mapping to (LexicalLedgerRow, retrievability R)."""
    now_utc = now or datetime.now(timezone.utc)
    lookup: dict[str, tuple[LexicalLedgerRow, float]] = {}
    for row in lexical_entries:
        retrievability = fsrs_engine.get_retrievability(row, now=now_utc)
        keys = [row.lemma.strip().lower(), *row.surface_forms]
        for key in keys:
            k = key.strip().lower()
            if not k:
                continue
            existing = lookup.get(k)
            if existing is None or row.scaffold_tier > existing[0].scaffold_tier:
                lookup[k] = (row, retrievability)
    return lookup


def _rank_candidate_pool(
    *,
    freq: Counter[str],
    surface_by_lemma: dict[str, str],
    para_hits: dict[str, list[int]],
    ledger_map: dict[str, tuple[LexicalLedgerRow, float]],
    word_count: int,
    lang: CoreLang,
    domain: Domain,
    max_candidates: int,
) -> CandidatePoolResult:
    excluded_known = 0
    critical_review: list[CandidateItem] = []
    lapsed_or_low: list[CandidateItem] = []
    new_i_plus_1: list[CandidateItem] = []
    seen_lemmas: set[str] = set()
    domain_terms = DOMAIN_HIGH_VALUE_TERMS.get(domain, frozenset())

    for norm_key, count in freq.items():
        surface = surface_by_lemma.get(norm_key, norm_key)
        entry_tuple = ledger_map.get(norm_key) or ledger_map.get(surface.lower())
        if entry_tuple is not None:
            row, r_val = entry_tuple
            canon_key = row.lemma.strip().lower()
            if canon_key in seen_lemmas:
                continue
            if row.scaffold_tier == 3 or (
                (
                    row.last_review_at is not None
                    or bool(row.fsrs_card_raw and row.fsrs_card_raw.get("last_review"))
                )
                and r_val > RETRIEVABILITY_KNOWN_CUTOFF
            ):
                excluded_known += 1
                seen_lemmas.add(canon_key)
                continue
            seen_lemmas.add(canon_key)
            tier = compute_scaffold_tier(
                row.fsrs_stability, explicit_reps=row.explicit_reps
            )
            if tier == 3:
                excluded_known += 1
                continue
            ff_note = row.false_friend_note
            if ff_note is None and lang == "ja" and row.lemma in FALSE_FRIENDS_JA:
                ff_note = FALSE_FRIENDS_JA[row.lemma].actualMeaning
            elif ff_note is None and lang == "de" and row.lemma in FALSE_FRIENDS_DE:
                ff_note = FALSE_FRIENDS_DE[row.lemma].actualMeaning

            if RETRIEVABILITY_MIN <= r_val <= RETRIEVABILITY_MAX:
                priority = 100.0 - abs(r_val - 0.78) * 100.0 + min(count, 5) * 2.0
                critical_review.append(
                    CandidateItem(
                        lemma=row.lemma,
                        surface=surface,
                        bucket="critical_review",
                        priority=priority,
                        scaffold_tier=tier,
                        retrievability=round(r_val, 4),
                        zh_core_gloss=row.zh_core_gloss,
                        false_friend_note=ff_note,
                        paragraph_indices=para_hits.get(norm_key, [0]),
                    )
                )
            else:
                priority = 60.0 + (1.0 - r_val) * 10.0 + min(count, 5) * 2.0
                lapsed_or_low.append(
                    CandidateItem(
                        lemma=row.lemma,
                        surface=surface,
                        bucket="lapsed_or_low",
                        priority=priority,
                        scaffold_tier=tier,
                        retrievability=round(r_val, 4),
                        zh_core_gloss=row.zh_core_gloss,
                        false_friend_note=ff_note,
                        paragraph_indices=para_hits.get(norm_key, [0]),
                    )
                )
        else:
            if norm_key in seen_lemmas:
                continue
            seen_lemmas.add(norm_key)
            domain_boost = (
                15.0
                if (norm_key in domain_terms or surface.lower() in domain_terms)
                else 0.0
            )
            ff_note = None
            if lang == "ja" and surface in FALSE_FRIENDS_JA:
                ff_note = FALSE_FRIENDS_JA[surface].actualMeaning
                domain_boost += 20.0
            elif lang == "de" and surface in FALSE_FRIENDS_DE:
                ff_note = FALSE_FRIENDS_DE[surface].actualMeaning
                domain_boost += 20.0
            length_boost = min(len(surface), 14) * 0.5
            priority = 30.0 + domain_boost + min(count, 6) * 4.0 + length_boost
            new_i_plus_1.append(
                CandidateItem(
                    lemma=surface if lang in ("ja", "de") else norm_key,
                    surface=surface,
                    bucket="new_i_plus_1",
                    priority=priority,
                    scaffold_tier=0,
                    retrievability=None,
                    zh_core_gloss="",
                    false_friend_note=ff_note,
                    paragraph_indices=para_hits.get(norm_key, [0]),
                )
            )

    critical_review.sort(key=lambda item: item.priority, reverse=True)
    lapsed_or_low.sort(key=lambda item: item.priority, reverse=True)
    new_i_plus_1.sort(key=lambda item: item.priority, reverse=True)

    merged = (critical_review + new_i_plus_1 + lapsed_or_low)[: max(0, max_candidates)]
    return CandidatePoolResult(
        candidates=merged,
        ledger_map=ledger_map,
        word_count=word_count,
        excluded_known_count=excluded_known,
    )


def select_candidates_from_tokens(
    tokens: Sequence[dict[str, Any] | str],
    *,
    lang: CoreLang = "en",
    domain: Domain = "finance",
    lexical_entries: Sequence[LexicalLedgerRow],
    fsrs_engine: FSRS6Engine | None = None,
    now: datetime | None = None,
    max_candidates: int = MAX_CANDIDATE_POOL,
) -> CandidatePoolResult:
    """Deterministic pre-filter over pre-tokenized entries (preserving underscored/compound lemmas)."""
    engine = fsrs_engine or FSRS6Engine()
    now_utc = now or datetime.now(timezone.utc)
    lang_entries = [row for row in lexical_entries if row.lang == lang]
    ledger_map = build_ledger_lookup(lang_entries, engine, now=now_utc)

    freq: Counter[str] = Counter()
    surface_by_lemma: dict[str, str] = {}
    para_hits: dict[str, list[int]] = {}

    for tok in tokens:
        if isinstance(tok, str):
            raw_lemma = tok.strip()
            raw_surface = raw_lemma
            p_idx = 0
        else:
            raw_lemma = str(tok.get("lemma") or tok.get("surface") or "").strip()
            raw_surface = str(tok.get("surface") or raw_lemma).strip()
            p_idx = int(tok.get("paragraph_index", 0))
        if not raw_lemma:
            continue
        key = raw_lemma if lang == "ja" else raw_lemma.lower()
        freq[key] += 1
        surface_by_lemma.setdefault(key, raw_surface or raw_lemma)
        hits = para_hits.setdefault(key, [])
        if p_idx not in hits:
            hits.append(p_idx)

    return _rank_candidate_pool(
        freq=freq,
        surface_by_lemma=surface_by_lemma,
        para_hits=para_hits,
        ledger_map=ledger_map,
        word_count=max(1, len(tokens)),
        lang=lang,
        domain=domain,
        max_candidates=max_candidates,
    )


def select_candidate_pool(
    paragraphs: Sequence[str],
    *,
    lang: CoreLang,
    domain: Domain,
    lexical_entries: Sequence[LexicalLedgerRow],
    fsrs_engine: FSRS6Engine | None = None,
    now: datetime | None = None,
    max_candidates: int = MAX_CANDIDATE_POOL,
    dict_store: LocalDictionaryStore | None = None,
) -> CandidatePoolResult:
    """Deterministic pre-filter excluding Tier 3 / R > 0.90 and capping candidates <= 35."""
    engine = fsrs_engine or FSRS6Engine()
    store = dict_store or get_default_dictionary_store()
    now_utc = now or datetime.now(timezone.utc)
    lang_entries = [row for row in lexical_entries if row.lang == lang]
    ledger_map = build_ledger_lookup(lang_entries, engine, now=now_utc)

    full_text = "\n".join(paragraphs)
    word_count = count_words_for_budget(full_text, lang)

    freq: Counter[str] = Counter()
    surface_by_lemma: dict[str, str] = {}
    para_hits: dict[str, list[int]] = {}

    for p_idx, para in enumerate(paragraphs):
        for surface, norm in _tokenize_paragraph(para, lang, dict_store=store):
            surf_low = surface.lower()
            key = surf_low if (lang != "ja" and surf_low in ledger_map) else norm.lower()
            freq[key] += 1
            surface_by_lemma.setdefault(key, surface)
            hits = para_hits.setdefault(key, [])
            if p_idx not in hits:
                hits.append(p_idx)

    # Also match multi-word or exact ledger entries present as substrings
    lowered_paras = [p.lower() for p in paragraphs]
    for key, (row, _) in ledger_map.items():
        if key not in freq and len(key) >= 3:
            for p_idx, low_p in enumerate(lowered_paras):
                if key in low_p:
                    freq[key] += 1
                    surface_by_lemma.setdefault(key, row.lemma)
                    hits = para_hits.setdefault(key, [])
                    if p_idx not in hits:
                        hits.append(p_idx)

    return _rank_candidate_pool(
        freq=freq,
        surface_by_lemma=surface_by_lemma,
        para_hits=para_hits,
        ledger_map=ledger_map,
        word_count=word_count,
        lang=lang,
        domain=domain,
        max_candidates=max_candidates,
    )


def detect_folded_concepts(
    paragraphs: Sequence[str],
    *,
    domain: Domain,
    concepts: Sequence[ConceptLedgerRow],
) -> tuple[list[str], dict[int, str]]:
    """Detect mastered concepts (depth_level >= 2) for ExecutivePulse metadata.

    NOTE: Paragraph auto-folding (`isFoldedL1Concept`) is intentionally disabled so
    readers always see clean, uninterrupted prose; this helper returns known concept
    keys and an empty fold map.
    """
    known_concepts: list[str] = []
    for concept in concepts:
        if concept.depth_level < 2:
            continue
        if concept.domain != domain and not any(
            term for term in concept.trilingual_terms.values() if term
        ):
            continue
        search_terms = [
            concept.canonical_key.lower(),
            concept.canonical_key.replace("_", " ").lower(),
        ]
        for val in concept.trilingual_terms.values():
            if val and val.strip():
                search_terms.append(val.strip().lower())
        for para in paragraphs:
            low_para = para.lower()
            if any(term in low_para for term in search_terms if term):
                if concept.canonical_key not in known_concepts:
                    known_concepts.append(concept.canonical_key)
                break
    return known_concepts, {}


def _hinted_span_matches_lemma(slice_text: str, needle: str) -> bool:
    s_low = slice_text.strip().lower()
    n_low = needle.strip().lower()
    if not s_low or not n_low:
        return False
    if len(s_low) < min(3, len(n_low)) and s_low != n_low:
        return False
    if len(s_low) > max(len(n_low) * 2 + 4, len(n_low) + 8):
        return False
    if " " not in n_low and " " in s_low:
        return False
    if n_low in s_low or s_low in n_low:
        return True
    min_len = min(len(s_low), len(n_low))
    if min_len >= 4:
        req_prefix = min(4, min_len)
        if s_low[:req_prefix] == n_low[:req_prefix]:
            return True
    elif len(n_low) == 4 and len(s_low) >= 4 and s_low[:3] == n_low[:3]:
        return True
    return False


def _locate_span(
    raw_text: str,
    lemma: str,
    hinted_range: tuple[int, int] | None,
) -> tuple[int, int] | None:
    needle = (lemma or "").strip()
    if not needle:
        return None
    text_len = len(raw_text)
    if hinted_range is not None:
        start, end = hinted_range
        if 0 <= start < end <= text_len and _hinted_span_matches_lemma(
            raw_text[start:end], needle
        ):
            return (start, end)
    if any("\u3040" <= ch <= "\u9fff" for ch in needle):
        idx = raw_text.find(needle)
        if idx >= 0:
            return (idx, idx + len(needle))
        return None

    pattern = re.compile(rf"\b{re.escape(needle)}(?:s|es|ed|ing)?\b", re.IGNORECASE)
    match = pattern.search(raw_text)
    if match:
        return (match.start(), match.end())
    idx = raw_text.lower().find(needle.lower())
    if idx >= 0:
        return (idx, idx + len(needle))
    return None


def _locate_note_span(
    raw_text: str,
    surface: str,
    lemma: str,
    hinted_start: int | None,
    hinted_end: int | None,
) -> tuple[int, int] | None:
    """Compute a strictly verified (spanStart, spanEnd) inside raw_text for a ContextualNote."""
    text_len = len(raw_text)
    clean_surf = (surface or "").strip()
    clean_lemma = (lemma or "").strip()

    if hinted_start is not None and hinted_end is not None:
        s, e = int(hinted_start), int(hinted_end)
        if 0 <= s < e <= text_len:
            sliced = raw_text[s:e]
            if clean_surf and sliced.strip().lower() == clean_surf.lower():
                return (s, e)
            if clean_lemma and _hinted_span_matches_lemma(sliced, clean_lemma):
                return (s, e)

    if clean_surf:
        if any("\u3040" <= ch <= "\u9fff" for ch in clean_surf):
            idx = raw_text.find(clean_surf)
            if idx >= 0:
                return (idx, idx + len(clean_surf))
        else:
            if " " in clean_surf:
                # Phrase match tolerating collapsed whitespace
                phrase_pat = re.compile(
                    r"\s+".join(re.escape(part) for part in clean_surf.split()),
                    re.IGNORECASE,
                )
                m_phr = phrase_pat.search(raw_text)
                if m_phr:
                    return (m_phr.start(), m_phr.end())
            m_word = re.search(rf"\b{re.escape(clean_surf)}\b", raw_text, re.IGNORECASE)
            if m_word:
                return (m_word.start(), m_word.end())
            idx = raw_text.lower().find(clean_surf.lower())
            if idx >= 0:
                return (idx, idx + len(clean_surf))

    if clean_lemma:
        return _locate_span(raw_text, clean_lemma, None)
    return None


def _find_occurrence_pids(
    pre_segmented: Sequence[tuple[str, Sequence[tuple[str, str]]]],
    *,
    surface: str,
    lemma: str,
    lang: CoreLang,
) -> list[str]:
    """Find all paragraph IDs where this surface or lemma occurs across the article."""
    pids: list[str] = []
    needles = [n.strip() for n in (surface, lemma) if n and n.strip()]
    if not needles:
        return pids
    is_ja = lang == "ja"
    patterns = [
        None if is_ja else re.compile(rf"\b{re.escape(n)}(?:s|es|ed|ing)?\b", re.IGNORECASE)
        for n in needles
    ]
    for pid, sent_pairs in pre_segmented:
        joined = " ".join(s_text for _, s_text in sent_pairs)
        matched = False
        for needle, pat in zip(needles, patterns):
            if is_ja:
                if needle in joined:
                    matched = True
                    break
            elif pat is not None and pat.search(joined):
                matched = True
                break
            elif " " in needle and needle.lower() in joined.lower():
                matched = True
                break
        if matched:
            pids.append(pid)
    return pids


def _lookup_lexicon_entry(
    article_lexicon: dict[str, BaseLexiconEntry],
    *candidates: str,
) -> BaseLexiconEntry | None:
    if not article_lexicon:
        return None
    for cand in candidates:
        c = (cand or "").strip()
        if not c:
            continue
        for probe in (c, c.lower(), c.capitalize()):
            hit = article_lexicon.get(probe)
            if hit is not None:
                return hit
    return None


def _normalize_mcq_choices(
    tier: ScaffoldTier,
    raw_choices: Sequence[str],
    inline_gloss: str,
) -> list[str]:
    cleaned = [str(c).strip() for c in raw_choices if str(c).strip()]
    if tier == 2:
        return []
    if tier == 1:
        if len(cleaned) >= 2:
            return cleaned[:2]
        correct = cleaned[0] if cleaned else (inline_gloss or "核心语境释义")
        return [correct, "与该语境逻辑相反的干扰释义"]
    if len(cleaned) >= 2:
        return cleaned[:2]
    return []


def compute_article_target_ceiling(
    word_count: int,
    *,
    budget_per_1k: int = DEFAULT_BUDGET_PER_1K,
    commute_compact: bool = False,
) -> int:
    """Compute hard deterministic attention-budget target ceiling (strictly <= 12 per 1,000 words)."""
    clamped_per_1k = max(MIN_BUDGET_PER_1K, min(MAX_BUDGET_PER_1K, int(budget_per_1k)))
    hard_cap_12 = int(math.floor(MAX_BUDGET_PER_1K * (word_count / 1000.0)))
    if word_count >= 100:
        scaled_user = max(1, int(round(clamped_per_1k * (word_count / 1000.0))))
        ceiling = min(max(1, hard_cap_12), scaled_user)
    else:
        ceiling = max(1, min(2, math.ceil(word_count / 45.0)))
    if commute_compact:
        ceiling = min(ceiling, COMMUTE_MORNING_MAX_TARGETS)
    return max(1, ceiling)


def enforce_attention_budget(
    paragraphs: Sequence[StudyParagraph],
    *,
    word_count: int,
    budget_per_1k: int = DEFAULT_BUDGET_PER_1K,
    ledger_map: dict[str, tuple[LexicalLedgerRow, float]] | None = None,
    priority_map: dict[str, float] | None = None,
    commute_compact: bool = False,
) -> list[StudyParagraph]:
    """Deterministically enforce 8-12/1k budget, <=3/para, Tier invariants, and valid charRanges.

    Retains full `inlineGloss` for Tier 0, 1, AND 2 so frontend controls gloss visibility.
    """
    ledger = ledger_map or {}
    priorities = priority_map or {}
    ceiling = compute_article_target_ceiling(
        word_count,
        budget_per_1k=budget_per_1k,
        commute_compact=commute_compact,
    )

    sanitized_paragraphs: list[StudyParagraph] = []
    surviving_records: list[tuple[int, int, int, float]] = []

    for p_idx, para in enumerate(paragraphs):
        para_candidates: list[tuple[int, StudyTarget, float]] = []
        new_sentences: list[StudySentence] = []

        for s_idx, sent in enumerate(para.sentences):
            raw_text = sent.rawText
            valid_targets: list[tuple[StudyTarget, float]] = []
            occupied_spans: list[tuple[int, int]] = []

            for target in sent.targets:
                clean_lemma = (target.lemma or "").strip()
                if not clean_lemma:
                    continue
                key = clean_lemma.lower()
                row_tuple = ledger.get(key)
                tier: ScaffoldTier = target.scaffoldTier

                if row_tuple is not None:
                    row, r_val = row_tuple
                    authoritative_tier = compute_scaffold_tier(
                        row.fsrs_stability, explicit_reps=row.explicit_reps
                    )
                    has_review_ts = bool(
                        row.last_review_at is not None
                        or (row.fsrs_card_raw and row.fsrs_card_raw.get("last_review"))
                    )
                    if (
                        row.scaffold_tier == 3
                        or authoritative_tier == 3
                        or (has_review_ts and r_val > RETRIEVABILITY_KNOWN_CUTOFF)
                    ):
                        continue
                    tier = authoritative_tier
                    gloss_hint = (
                        (target.contextMeaningZh or "").strip()
                        or (target.inlineGloss or "").strip()
                        or (row.zh_core_gloss or "").strip()
                        or (target.baseMeaningZh or "").strip()
                        or clean_lemma
                    )
                else:
                    if tier == 3:
                        continue
                    gloss_hint = (
                        (target.contextMeaningZh or "").strip()
                        or (target.inlineGloss or "").strip()
                        or (target.baseMeaningZh or "").strip()
                        or clean_lemma
                    )

                span = _locate_span(raw_text, clean_lemma, target.charRange)
                if span is None:
                    continue
                start, end = span
                if any(not (end <= s0 or start >= e0) for s0, e0 in occupied_spans):
                    continue
                occupied_spans.append((start, end))

                mcq = _normalize_mcq_choices(tier, target.mcqChoices, gloss_hint)
                triage_role = target.triageRole
                infer_hint = _sanitize_infer_hint(target.inferHint, gloss_hint, triage_role)
                clean_target = StudyTarget(
                    lemma=clean_lemma,
                    charRange=(start, end),
                    scaffoldTier=tier,
                    inlineGloss=gloss_hint,
                    mcqChoices=mcq,
                    etymologyOrTransfer=target.etymologyOrTransfer,
                    falseFriendNote=target.falseFriendNote,
                    triageRole=triage_role,
                    inferHint=infer_hint,
                    polysemyWarning=target.polysemyWarning,
                    baseMeaningZh=target.baseMeaningZh,
                    contextMeaningZh=target.contextMeaningZh,
                    nuanceBridgeZh=target.nuanceBridgeZh,
                    pos=target.pos,
                    ipaOrReading=target.ipaOrReading,
                    collocation=target.collocation,
                )
                prio = priorities.get(key, 50.0 + (20.0 if tier in (1, 2) else 0.0))
                valid_targets.append((clean_target, prio))

            for tgt, prio in valid_targets:
                para_candidates.append((s_idx, tgt, prio))

            new_sentences.append(sent.model_copy(update={"targets": []}))

        para_candidates.sort(key=lambda item: item[2], reverse=True)
        kept_para = para_candidates[:MAX_TARGETS_PER_PARAGRAPH]

        by_sent: dict[int, list[tuple[StudyTarget, float]]] = {}
        for s_idx, tgt, prio in kept_para:
            by_sent.setdefault(s_idx, []).append((tgt, prio))

        final_sentences: list[StudySentence] = []
        for s_idx, sent in enumerate(new_sentences):
            items = by_sent.get(s_idx, [])
            items.sort(key=lambda x: x[0].charRange[0])
            final_sentences.append(
                sent.model_copy(update={"targets": [x[0] for x in items]})
            )
            for t_idx, (_, prio) in enumerate(items):
                surviving_records.append((p_idx, s_idx, t_idx, prio))

        sanitized_paragraphs.append(para.model_copy(update={"sentences": final_sentences}))

    if len(surviving_records) > ceiling:
        surviving_records.sort(key=lambda rec: rec[3], reverse=True)
        allowed = {
            (p_idx, s_idx, t_idx)
            for p_idx, s_idx, t_idx, _ in surviving_records[:ceiling]
        }

        trimmed_paragraphs: list[StudyParagraph] = []
        for p_idx, para in enumerate(sanitized_paragraphs):
            trimmed_sents: list[StudySentence] = []
            for s_idx, sent in enumerate(para.sentences):
                kept_targets = [
                    tgt
                    for t_idx, tgt in enumerate(sent.targets)
                    if (p_idx, s_idx, t_idx) in allowed
                ]
                trimmed_sents.append(sent.model_copy(update={"targets": kept_targets}))
            trimmed_paragraphs.append(para.model_copy(update={"sentences": trimmed_sents}))
        return trimmed_paragraphs

    return sanitized_paragraphs


def _clamp_ranges(ranges: Sequence[CharRange], text_len: int) -> list[CharRange]:
    out: list[CharRange] = []
    for start, end in ranges:
        s = max(0, min(int(start), text_len))
        e = max(0, min(int(end), text_len))
        if s < e:
            out.append((s, e))
    return out


def _empty_xray() -> SentenceXray:
    return SentenceXray(
        subjectRanges=[],
        verbRanges=[],
        objectRanges=[],
        dimClauseRanges=[],
        syntaxArcs=[],
    )


def build_deterministic_xray(raw_text: str) -> SentenceXray:
    """Return an empty SentenceXray (mechanical fake S/V/O guessing removed in favor of clauseChunks)."""
    del raw_text
    return _empty_xray()


def validate_and_clamp_xray(
    xray: SentenceXray | None,
    raw_text: str,
    morph: JaDeMorphology | None,
) -> tuple[SentenceXray, JaDeMorphology | None]:
    """Clamp LLM-provided X-Ray spans and satzklammerArc to [0, len(raw_text)].

    When `xray is None`, leaves all X-Ray span arrays empty rather than synthesizing
    mechanical fake subject/verb/object spans.
    """
    text_len = len(raw_text)
    if xray is None:
        clean_xray = _empty_xray()
    else:
        valid_arcs: list[SyntaxArc] = []
        for arc in xray.syntaxArcs:
            f0 = max(0, min(int(arc.fromRange[0]), text_len))
            f1 = max(0, min(int(arc.fromRange[1]), text_len))
            t0 = max(0, min(int(arc.toRange[0]), text_len))
            t1 = max(0, min(int(arc.toRange[1]), text_len))
            if f0 < f1 and t0 < t1:
                kwargs: dict[str, Any] = {
                    "fromRange": (f0, f1),
                    "toRange": (t0, t1),
                    "label": arc.label,
                }
                if arc.kind is not None:
                    kwargs["kind"] = arc.kind
                valid_arcs.append(SyntaxArc(**kwargs))
        clean_xray = SentenceXray(
            subjectRanges=_clamp_ranges(xray.subjectRanges, text_len),
            verbRanges=_clamp_ranges(xray.verbRanges, text_len),
            objectRanges=_clamp_ranges(xray.objectRanges, text_len),
            dimClauseRanges=_clamp_ranges(xray.dimClauseRanges, text_len),
            syntaxArcs=valid_arcs,
        )

    if morph is None:
        return clean_xray, None

    morph_kwargs: dict[str, Any] = {}
    for field_name in (
        "bunsetsuTokens",
        "verbLego",
        "falseFriends",
        "activatedKana",
        "compoundSplits",
        "activatedPhonemes",
        "diglotTokens",
    ):
        val = getattr(morph, field_name, None)
        if val is not None:
            morph_kwargs[field_name] = val

    if morph.satzklammerArc is not None:
        a0, a1 = morph.satzklammerArc.auxRange
        v0, v1 = morph.satzklammerArc.verbEndRange
        a0c, a1c = max(0, min(int(a0), text_len)), max(0, min(int(a1), text_len))
        v0c, v1c = max(0, min(int(v0), text_len)), max(0, min(int(v1), text_len))
        if a0c < a1c and v0c < v1c:
            morph_kwargs["satzklammerArc"] = SatzklammerArc(
                auxRange=(a0c, a1c),
                verbEndRange=(v0c, v1c),
                label=morph.satzklammerArc.label,
            )

    clean_morph = JaDeMorphology(**morph_kwargs) if morph_kwargs else None
    return clean_xray, clean_morph


def _extract_activated_kana(text: str) -> list[str]:
    return list(dict.fromkeys(_JA_KANA_RE.findall(text)))


def _extract_activated_phonemes(text: str) -> list[str]:
    low = text.lower()
    found: list[str] = []
    for phoneme in DE_STANDARD_PHONEMES:
        if phoneme in low:
            found.append(phoneme)
    return found


def build_ja_de_morphology(
    raw_text: str,
    lang: CoreLang,
    *,
    unlocked_kana: set[str] | None = None,
    ledger_map: dict[str, tuple[LexicalLedgerRow, float]] | None = None,
    render_mode: RenderMode = "FULL_ARTICLE",
    dict_store: LocalDictionaryStore | None = None,
) -> tuple[JaDeMorphology | None, list[str], list[str]]:
    """Generate deterministic JA/DE atomic morphology, false friends, and activated kana/phonemes."""
    if lang == "en":
        return None, [], []

    known_kana = unlocked_kana or set()
    ledger = ledger_map or {}

    if lang == "ja":
        bunsetsu = build_ja_bunsetsu_tokens(
            raw_text,
            unlocked_kana=known_kana,
            ledger_map=ledger,
        )

        verb_lego: list[VerbLego] = []
        seen_surfaces: set[str] = set()
        matched_spans: list[tuple[int, int]] = []
        for pat, meaning in (
            ("つつある", "正在逐步…"),
            ("られる", "被动/可能态"),
            ("かねない", "极有可能导致…"),
            ("ていく", "持续推进"),
            ("んでいく", "持续推进"),
            ("している", "正在进行…"),
            ("ている", "正在/持续…"),
            ("んでいる", "正在/持续…"),
            ("ており", "正在/并…"),
            ("んでおり", "正在/并…"),
            ("てきた", "一直/逐渐…"),
            ("んできた", "一直/逐渐…"),
            ("を検討", "研究探讨…"),
            ("引き上げ", "上调/提高"),
            ("引き下げ", "下调/降低"),
            ("削減", "削减/降低"),
            ("公表した", "公布了"),
            ("示した", "表明了"),
        ):
            pos = 0
            while pos < len(raw_text):
                idx = raw_text.find(pat, pos)
                if idx < 0:
                    break
                pat_end = idx + len(pat)
                pos = pat_end
                start = idx
                steps = 0
                while start > 0 and steps < 4:
                    ch = raw_text[start - 1]
                    if ch in "、。！？「」『』（）(),.% \t\r\n:":
                        break
                    start -= 1
                    steps += 1
                if any(
                    not (pat_end <= span_start or start >= span_end)
                    for span_start, span_end in matched_spans
                ):
                    continue
                stem = raw_text[start:idx]
                if stem:
                    surf = f"{stem}{pat}"
                    bricks = [stem, pat]
                else:
                    surf = pat
                    if pat.startswith("を") and len(pat) > 1:
                        bricks = ["を", pat[1:]]
                    elif len(pat) >= 2:
                        mid = max(1, len(pat) // 2)
                        bricks = [pat[:mid], pat[mid:]]
                    else:
                        continue
                if not surf or surf in seen_surfaces or len(bricks) < 2:
                    continue
                seen_surfaces.add(surf)
                matched_spans.append((start, pat_end))
                verb_lego.append(VerbLego(surface=surf, bricks=bricks, meaningZh=meaning))

        false_friends = [
            alert for term, alert in FALSE_FRIENDS_JA.items() if term in raw_text
        ]
        activated_kana = _extract_activated_kana(raw_text)
        morph_kwargs: dict[str, Any] = {
            "bunsetsuTokens": bunsetsu,
            "verbLego": verb_lego,
            "falseFriends": false_friends,
            "activatedKana": activated_kana,
        }
        if render_mode == "DIGLOT_WEAVE":
            morph_kwargs["diglotTokens"] = [
                {
                    "surface": tok.surface,
                    "lang": "ja",
                    "reading": tok.reading,
                    "gloss": tok.gloss,
                }
                for tok in bunsetsu
                if tok.surface.strip()
            ]
        return JaDeMorphology(**morph_kwargs), activated_kana, []

    # German ("de") — uses real DP splitter backed by local_dictionary
    splits = split_de_compounds(raw_text, dict_store=dict_store)
    arc, _de_backend = detect_de_satzklammer(raw_text)
    false_friends = [
        alert
        for term, alert in FALSE_FRIENDS_DE.items()
        if re.search(rf"\b{re.escape(term)}\b", raw_text)
    ]
    activated_phonemes = _extract_activated_phonemes(raw_text)
    morph_kwargs = {
        "compoundSplits": splits,
        "satzklammerArc": arc,
        "falseFriends": false_friends,
        "activatedPhonemes": activated_phonemes,
    }
    if render_mode == "DIGLOT_WEAVE":
        morph_kwargs["diglotTokens"] = [
            {"surface": w, "lang": "de", "reading": None, "gloss": None}
            for w in _DE_WORD_RE.findall(raw_text)[:8]
        ]
    return JaDeMorphology(**morph_kwargs), [], activated_phonemes


def build_trilingual_relay_attach(
    *,
    ja_headline: str | None = None,
    de_headline: str | None = None,
    ja_audio_start: float = 0.0,
    ja_audio_end: float = 0.0,
    de_audio_start: float = 0.0,
    de_audio_end: float = 0.0,
    db: DatabaseStore | None = None,
    user_id: str = DEFAULT_USER_ID,
) -> TriLingualRelayAttach | None:
    """Build TriLingualRelayAttach for clustered JA/DE sibling headlines and update lang_profile."""
    if not ja_headline and not de_headline:
        return None

    ja_atomic: JaAtomic | None = None
    de_atomic: DeAtomic | None = None
    all_kana: list[str] = []
    all_phonemes: list[str] = []

    if ja_headline:
        morph_ja, kana, _ = build_ja_de_morphology(ja_headline, "ja")
        all_kana.extend(kana)
        ja_atomic = JaAtomic(
            headline=ja_headline,
            audioStartSec=max(0.0, ja_audio_start),
            audioEndSec=max(ja_audio_start, ja_audio_end),
            bunsetsuTokens=(
                morph_ja.bunsetsuTokens if morph_ja and morph_ja.bunsetsuTokens else []
            ),
            verbLego=(morph_ja.verbLego if morph_ja and morph_ja.verbLego else []),
            falseFriends=(
                morph_ja.falseFriends if morph_ja and morph_ja.falseFriends else []
            ),
            activatedKana=kana,
        )

    if de_headline:
        morph_de, _, phonemes = build_ja_de_morphology(de_headline, "de")
        all_phonemes.extend(phonemes)
        de_atomic = DeAtomic(
            headline=de_headline,
            audioStartSec=max(0.0, de_audio_start),
            audioEndSec=max(de_audio_start, de_audio_end),
            compoundSplits=(
                morph_de.compoundSplits if morph_de and morph_de.compoundSplits else []
            ),
            satzklammerArc=(morph_de.satzklammerArc if morph_de else None),
            activatedPhonemes=phonemes,
        )

    if db is not None and (all_kana or all_phonemes):
        db.update_lang_profile(
            user_id,
            unlocked_kana=all_kana or None,
            unlocked_phonemes=all_phonemes or None,
        )

    return TriLingualRelayAttach(jaAtomic=ja_atomic, deAtomic=de_atomic)


def _sanitize_infer_hint(
    hint: str | None,
    gloss_hint: str,
    triage_role: TriageRole | None,
) -> str | None:
    """Strip any Chinese gloss leakage from SELF_INFER hints before constructing StudyTarget."""
    if not hint or not hint.strip():
        return None
    cleaned = hint.strip()
    if triage_role != "SELF_INFER":
        return cleaned
    low = cleaned.lower()
    if any(marker in low for marker in _INFER_LEAK_MARKERS):
        return "Look at the surrounding clause contrast and verb direction to infer its sense."
    gloss_clean = (gloss_hint or "").strip()
    if len(gloss_clean) >= 2 and gloss_clean.lower() in low:
        return "Use the sentence polarity and domain context to deduce the meaning first."
    return cleaned


def _detect_rhetoric_role(raw_text: str, s_idx: int, p_idx: int) -> RhetoricRole:
    low = raw_text.lower()
    if any(
        w in low
        for w in ("however", "yet ", "although", "while ", "despite", "aber", "jedoch", "一方", "しかし")
    ):
        return "concession"
    if any(
        w in low
        for w in ("critic", "risk", "counter", "warn", "challenge", "dagegen", "懸念")
    ):
        return "counterargument"
    if any(
        w in low
        for w in ("%", "billion", "million", "data", "survey", "index", "basis points", "prozent", "％")
    ):
        return "evidence"
    if any(
        w in low
        for w in ("therefore", "thus", "signals", "implies", "outlook", "will ", "folglich", "見通し")
    ):
        return "implication"
    if p_idx == 0 and s_idx == 0:
        return "claim"
    return "background"


def _detect_hedging_note_zh(raw_text: str) -> str | None:
    low = raw_text.lower()
    for cue, note in (
        ("may ", "委婉措辞「may」保留了政策或市场转向的双向弹性，并非确定结论。"),
        ("might ", "委婉措辞「might」提示低概率尾部情景，需警惕过度线性外推。"),
        ("could ", "情态词「could」表达条件性传导，取决于后续数据配合。"),
        ("appears to", "「appears to」说明作者仅基于表象迹象下谨慎判断。"),
        ("suggests", "「suggests」属于弱因果推断，尚未形成硬性政策承诺。"),
        ("dürfte", "德语虚拟式「dürfte」表示高概率推测而非既定事实。"),
        ("つつある", "日语「つつある」强调渐进演变过程，尚未到达终点。"),
    ):
        if cue in low:
            return note
    return None


def _build_cross_lingual_bridge_map(
    concepts: Sequence[ConceptLedgerRow],
    target_lang: CoreLang,
) -> dict[str, tuple[str, str]]:
    """Map target_lang term -> (source_lang, canonical_key) when mastered in another language."""
    bridges: dict[str, tuple[str, str]] = {}
    for concept in concepts:
        terms = concept.trilingual_terms or {}
        tgt_term = (terms.get(target_lang) or "").strip().lower()
        if not tgt_term:
            continue
        for other_lang in ("en", "ja", "de"):
            if other_lang == target_lang:
                continue
            other_term = (terms.get(other_lang) or "").strip()
            if other_term:
                bridges[tgt_term] = (other_lang, f"{other_lang.upper()}:{other_term}")
                break
    return bridges


# ---------------------------------------------------------------------------
# Pass 1 & Pass 2 Helpers
# ---------------------------------------------------------------------------


def _build_paragraph_chunks(
    pre_segmented: Sequence[tuple[str, list[tuple[str, str]]]],
    *,
    target_size: int = CHUNK_SIZE_PARAGRAPHS,
    max_size: int = CHUNK_MAX_PARAGRAPHS,
) -> list[tuple[int, list[tuple[str, list[tuple[str, str]]]]]]:
    """Group pre-segmented paragraphs into chunks of 5-6 paragraphs (avoiding 1-paragraph tail)."""
    n = len(pre_segmented)
    if n == 0:
        return []
    chunks: list[tuple[int, list[tuple[str, list[tuple[str, str]]]]]] = []
    idx = 0
    while idx < n:
        remaining = n - idx
        if remaining <= max_size:
            chunks.append((idx, list(pre_segmented[idx:n])))
            break
        take = target_size
        if remaining - take == 1 and take + 1 <= max_size:
            take += 1
        chunks.append((idx, list(pre_segmented[idx : idx + take])))
        idx += take
    return chunks


async def _call_structured_with_timeout(
    llm: LLMProvider,
    prompt: str,
    schema_model: type[BaseModel],
    *,
    purpose: str,
    system_instruction: str,
    timeout_sec: float,
) -> tuple[Any, Any | None]:
    if hasattr(llm, "generate_structured_with_meta"):
        return await asyncio.wait_for(
            llm.generate_structured_with_meta(
                prompt,
                schema_model,
                purpose=purpose,
                system_instruction=system_instruction,
            ),
            timeout=timeout_sec,
        )
    res_val = await asyncio.wait_for(
        llm.generate_structured(
            prompt,
            schema_model,
            system_instruction=system_instruction,
        ),
        timeout=timeout_sec,
    )
    return res_val, None


async def _run_pass1_macro(
    *,
    article_id: str,
    title: str,
    clean_paras: Sequence[str],
    lang: CoreLang,
    domain: Domain,
    word_count: int,
    coverage_summary: CoverageSummary,
    previous_cluster_article: tuple[str, str, str] | None,
    llm: LLMProvider,
) -> tuple[_Pass1MacroPlan | None, Any | None]:
    """Pass 1: 1 full-article macro overview + cohesive paragraph translations (2-part split only if >2500 words)."""
    sys_inst = (
        "You are a senior bilingual magazine editor and SLA specialist. "
        "Return valid JSON matching _Pass1MacroPlan with: accurate Chinese titleZh, "
        "coreThesis, causalChain, article overview (summaryZh, registerAndToneZh, outline[], glossary[]), "
        "natural cohesive paragraph-level Chinese translations in paragraphs[] aligned to exact [p1]..[pN] IDs "
        "with discourseRoleZh and discourseConnectors, plus honest pre-reading/post-reading items grounded strictly in the text."
    )
    prev_hint = (
        f"\nPrior article in same event cluster: {previous_cluster_article[1]} (explain concrete delta in whatChangedZh)."
        if previous_cluster_article is not None
        else ""
    )

    def _format_paras(start_idx: int, paras: Sequence[str]) -> str:
        return "\n\n".join(
            f"[p{start_idx + i + 1}] {p}" for i, p in enumerate(paras)
        )

    if word_count <= PASS1_SPLIT_WORD_THRESHOLD or len(clean_paras) < 2:
        prompt = (
            f"Analyze this complete {lang} {domain} article ({word_count} words, coverage {coverage_summary.estimatedCoveragePct}%).\n"
            f"Title: {title}{prev_hint}\n\n"
            f"Produce cohesive publication-grade Chinese translations for EVERY paragraph [p1]..[p{len(clean_paras)}], "
            "a unified glossary of key domain/polysemous terms (term, baseMeaningZh, articleTranslationZh, noteZh), "
            "logical outline grouping paragraph IDs, register/tone note, and real pre/post reading items.\n\n"
            + _format_paras(0, clean_paras)
        )
        try:
            res, meta = await _call_structured_with_timeout(
                llm,
                prompt,
                _Pass1MacroPlan,
                purpose="deep",
                system_instruction=sys_inst,
                timeout_sec=PASS1_TIMEOUT_SEC,
            )
            return res, meta
        except Exception as exc:
            logger.warning(
                "Pass 1 macro LLM call failed for article=%s (%d words): %s",
                article_id,
                word_count,
                exc,
            )
            return None, None

    # >2,500 words: split into 2 balanced halves and carry Part 1 glossary into Part 2
    half_target = word_count / 2.0
    cum_words = 0
    split_idx = max(1, len(clean_paras) // 2)
    for idx, p in enumerate(clean_paras[:-1]):
        cum_words += count_words_for_budget(p, lang)
        if cum_words >= half_target:
            split_idx = idx + 1
            break

    part1_paras = list(clean_paras[:split_idx])
    part2_paras = list(clean_paras[split_idx:])
    p1_res: _Pass1MacroPlan | None = None
    p2_res: _Pass1MacroPlan | None = None
    last_meta: Any | None = None

    prompt1 = (
        f"Analyze Part 1/2 (paragraphs p1..p{split_idx}) of this long {lang} {domain} article ({word_count} words total).\n"
        f"Title: {title}{prev_hint}\n\n"
        "Establish titleZh, coreThesis, summaryZh, registerAndToneZh, unified terminology glossary, "
        f"Part 1 outline, and cohesive Chinese translations for p1..p{split_idx}.\n\n"
        + _format_paras(0, part1_paras)
    )
    try:
        p1_res, m1 = await _call_structured_with_timeout(
            llm,
            prompt1,
            _Pass1MacroPlan,
            purpose="deep",
            system_instruction=sys_inst,
            timeout_sec=PASS1_TIMEOUT_SEC,
        )
        last_meta = m1 or last_meta
    except Exception as exc:
        logger.warning(
            "Pass 1 macro LLM Part 1/2 failed for article=%s (p1..p%d): %s",
            article_id,
            split_idx,
            exc,
        )

    carried_glossary = ""
    if p1_res is not None and p1_res.glossary:
        carried_glossary = "\nCarried Glossary from Part 1 (MUST maintain exact Chinese terminology):\n" + "\n".join(
            f"- {g.term}: {g.articleTranslationZh} (base: {g.baseMeaningZh})"
            for g in p1_res.glossary
        )
    carried_title = f"\nPart 1 titleZh: {p1_res.titleZh}" if (p1_res and p1_res.titleZh) else ""

    prompt2 = (
        f"Analyze Part 2/2 (paragraphs p{split_idx + 1}..p{len(clean_paras)}) of this {lang} {domain} article.\n"
        f"Title: {title}{carried_title}{carried_glossary}\n\n"
        f"Produce cohesive Chinese translations for p{split_idx + 1}..p{len(clean_paras)} consistent with Part 1 terminology, "
        "Part 2 outline, any new glossary terms, and grounded comprehensionChecks/transferPromptZh.\n\n"
        + _format_paras(split_idx, part2_paras)
    )
    try:
        p2_res, m2 = await _call_structured_with_timeout(
            llm,
            prompt2,
            _Pass1MacroPlan,
            purpose="deep",
            system_instruction=sys_inst,
            timeout_sec=PASS1_TIMEOUT_SEC,
        )
        last_meta = m2 or last_meta
    except Exception as exc:
        logger.warning(
            "Pass 1 macro LLM Part 2/2 failed for article=%s (p%d..p%d): %s",
            article_id,
            split_idx + 1,
            len(clean_paras),
            exc,
        )

    if p1_res is None and p2_res is None:
        return None, last_meta
    if p1_res is None:
        return p2_res, last_meta
    if p2_res is None:
        return p1_res, last_meta

    # Merge Part 1 + Part 2 preserving Part 1 glossary precedence
    merged_glossary: list[ArticleGlossaryItem] = []
    seen_terms: set[str] = set()
    for item in [*p1_res.glossary, *p2_res.glossary]:
        tk = item.term.strip().lower()
        if tk and tk not in seen_terms:
            seen_terms.add(tk)
            merged_glossary.append(item)

    merged_ephem: list[EphemeralGlossItem] = []
    seen_ephem: set[str] = set()
    for item in [*p1_res.ephemeralGlossary, *p2_res.ephemeralGlossary]:
        tk = item.term.strip().lower()
        if tk and tk not in seen_ephem:
            seen_ephem.add(tk)
            merged_ephem.append(item)

    merged_paras_by_pid: dict[str, _Pass1ParagraphMacro] = {}
    for mp in [*p1_res.paragraphs, *p2_res.paragraphs]:
        if mp.pid and mp.pid not in merged_paras_by_pid:
            merged_paras_by_pid[mp.pid] = mp

    merged = _Pass1MacroPlan(
        titleZh=(p1_res.titleZh or p2_res.titleZh).strip(),
        coreThesis=(p1_res.coreThesis or p2_res.coreThesis).strip(),
        causalChain=p1_res.causalChain or p2_res.causalChain,
        summaryZh=(p1_res.summaryZh or p2_res.summaryZh).strip(),
        registerAndToneZh=p1_res.registerAndToneZh or p2_res.registerAndToneZh,
        outline=[*p1_res.outline, *p2_res.outline],
        glossary=merged_glossary,
        paragraphs=list(merged_paras_by_pid.values()),
        schemaContextZh=p1_res.schemaContextZh or p2_res.schemaContextZh,
        predictionQuestion=p1_res.predictionQuestion or p2_res.predictionQuestion,
        preTeachBlockers=p1_res.preTeachBlockers or p2_res.preTeachBlockers,
        comprehensionChecks=p2_res.comprehensionChecks or p1_res.comprehensionChecks,
        shadowingSentenceIds=p1_res.shadowingSentenceIds or p2_res.shadowingSentenceIds,
        transferPromptZh=p2_res.transferPromptZh or p1_res.transferPromptZh,
        ephemeralGlossary=merged_ephem,
        whatChangedZh=p1_res.whatChangedZh or p2_res.whatChangedZh,
    )
    return merged, last_meta


def _build_offline_annotation(
    *,
    title: str,
    pre_segmented: Sequence[tuple[str, list[tuple[str, str]]]],
    lang: CoreLang,
    domain: Domain,
    pool: CandidatePoolResult,
    article_lexicon: dict[str, BaseLexiconEntry],
    bridge_map: dict[str, tuple[str, str]] | None = None,
) -> _LLMArticleAnnotation:
    """Build honest deterministic fallback annotation when LLM is absent or a chunk fails.

    NEVER fabricates fake Chinese translations, fake MCQ distractors, fake X-Ray spans,
    or fake `（finance高频语境词）` boilerplate.
    """
    candidates_by_para: dict[int, list[CandidateItem]] = {
        idx: [] for idx in range(len(pre_segmented))
    }
    assigned_lemmas: set[str] = set()
    bridges = bridge_map or {}

    for item in pool.candidates:
        lemma_key = item.lemma.strip().lower()
        if not lemma_key or lemma_key in assigned_lemmas:
            continue
        p_choices = [
            p for p in (item.paragraph_indices or [0]) if 0 <= p < len(pre_segmented)
        ]
        if not p_choices:
            p_choices = [0] if pre_segmented else []
        p_choices.sort(key=lambda p: (len(candidates_by_para.get(p, [])), p))
        chosen_p = next(
            (
                p
                for p in p_choices
                if len(candidates_by_para.get(p, [])) < MAX_TARGETS_PER_PARAGRAPH
            ),
            None,
        )
        if chosen_p is not None:
            candidates_by_para.setdefault(chosen_p, []).append(item)
            assigned_lemmas.add(lemma_key)

    para_plans: list[_LLMParagraphPlan] = []
    for p_idx, (pid, sent_pairs) in enumerate(pre_segmented):
        para_cands = candidates_by_para.get(p_idx, [])
        sent_plans: list[_LLMSentencePlan] = []
        used_in_para: set[str] = set()

        for s_idx, (sid, sent_text) in enumerate(sent_pairs):
            chosen: list[_LLMTargetChoice] = []
            for cand in para_cands:
                ckey = cand.lemma.strip().lower()
                if ckey in used_in_para:
                    continue
                span = _locate_span(sent_text, cand.surface, None) or _locate_span(
                    sent_text, cand.lemma, None
                )
                if span is not None:
                    used_in_para.add(ckey)
                    lex_entry = _lookup_lexicon_entry(
                        article_lexicon, cand.lemma, cand.surface
                    )
                    base_meaning = (
                        "；".join(lex_entry.baseMeanings[:2])
                        if lex_entry and lex_entry.baseMeanings
                        else None
                    )
                    gloss_hint = cand.zh_core_gloss or base_meaning or cand.lemma
                    mcq = _normalize_mcq_choices(cand.scaffold_tier, [], gloss_hint)
                    triage: TriageRole
                    infer_hint: str | None = None
                    if ckey in bridges:
                        triage = "CROSS_LINGUAL_BRIDGE"
                    elif cand.bucket == "critical_review":
                        triage = "IN_CONTEXT_FSRS"
                    else:
                        triage = "SELF_INFER"
                        infer_hint = "Check the verb action and contrast signal in this sentence before tapping."
                    chosen.append(
                        _LLMTargetChoice(
                            lemma=cand.lemma,
                            charRange=span,
                            inlineGloss=gloss_hint,
                            mcqChoices=mcq,
                            etymologyOrTransfer=(
                                f"跨语锚点 {bridges[ckey][1]}"
                                if ckey in bridges
                                else None
                            ),
                            falseFriendNote=cand.false_friend_note,
                            triageRole=triage,
                            inferHint=infer_hint,
                            baseMeaningZh=base_meaning,
                            pos=lex_entry.pos if lex_entry else None,
                            ipaOrReading=lex_entry.ipaOrReading if lex_entry else None,
                        )
                    )
            sent_plans.append(
                _LLMSentencePlan(
                    sid=sid,
                    zhTranslation="",
                    rhetoricRole=_detect_rhetoric_role(sent_text, s_idx, p_idx),
                    hedgingNoteZh=_detect_hedging_note_zh(sent_text),
                    xray=None,
                    selectedTargets=chosen,
                )
            )

        para_plans.append(
            _LLMParagraphPlan(
                pid=pid,
                isFoldedL1Concept=False,
                foldedSummaryZh=None,
                sentences=sent_plans,
            )
        )

    first_para = (
        " ".join(s_text for _, s_text in pre_segmented[0][1])
        if pre_segmented and pre_segmented[0][1]
        else title
    )
    return _LLMArticleAnnotation(
        coreThesis=f"{title}：{first_para[:90]}" if first_para and first_para != title else title,
        causalChain=[title],
        paragraphs=para_plans,
    )


def _cap_highlight_contextual_notes(
    paragraphs: list[StudyParagraph],
    *,
    ceiling: int,
    priority_map: dict[str, float],
) -> list[StudyParagraph]:
    """Ensure visually highlighted ContextualNotes (`isHighlightTarget=True`) never exceed ceiling (<=12/1k)."""
    flagged: list[tuple[int, int, int, float]] = []
    for p_idx, para in enumerate(paragraphs):
        for s_idx, sent in enumerate(para.sentences):
            for n_idx, note in enumerate(sent.contextualNotes or []):
                if note.isHighlightTarget:
                    prio = priority_map.get(note.lemma.strip().lower(), 40.0)
                    if note.isPhrase:
                        prio += 8.0
                    if note.nuanceBridgeZh:
                        prio += 5.0
                    flagged.append((p_idx, s_idx, n_idx, prio))

    if len(flagged) <= ceiling:
        return paragraphs

    flagged.sort(key=lambda item: item[3], reverse=True)
    allowed = {(p_idx, s_idx, n_idx) for p_idx, s_idx, n_idx, _ in flagged[:ceiling]}

    out_paras: list[StudyParagraph] = []
    for p_idx, para in enumerate(paragraphs):
        new_sents: list[StudySentence] = []
        for s_idx, sent in enumerate(para.sentences):
            if not sent.contextualNotes:
                new_sents.append(sent)
                continue
            updated_notes = [
                (
                    note.model_copy(update={"isHighlightTarget": False})
                    if note.isHighlightTarget and (p_idx, s_idx, n_idx) not in allowed
                    else note
                )
                for n_idx, note in enumerate(sent.contextualNotes)
            ]
            new_sents.append(sent.model_copy(update={"contextualNotes": updated_notes}))
        out_paras.append(para.model_copy(update={"sentences": new_sents}))
    return out_paras


def _cap_complex_clause_sentences(
    paragraphs: list[StudyParagraph],
    *,
    max_sentences: int = MAX_COMPLEX_CLAUSE_SENTENCES,
) -> list[StudyParagraph]:
    """Keep clauseChunks/literalGlossZh/discourseNoteZh ONLY on the Top <=6 genuinely complex sentences."""
    scored: list[tuple[int, int, int]] = []
    for p_idx, para in enumerate(paragraphs):
        for s_idx, sent in enumerate(para.sentences):
            if sent.clauseChunks:
                complexity = len(sent.rawText) + len(sent.clauseChunks) * 20
                scored.append((p_idx, s_idx, complexity))

    if len(scored) <= max_sentences:
        return paragraphs

    scored.sort(key=lambda item: item[2], reverse=True)
    allowed = {(p_idx, s_idx) for p_idx, s_idx, _ in scored[:max_sentences]}

    out_paras: list[StudyParagraph] = []
    for p_idx, para in enumerate(paragraphs):
        new_sents: list[StudySentence] = []
        for s_idx, sent in enumerate(para.sentences):
            if sent.clauseChunks and (p_idx, s_idx) not in allowed:
                new_sents.append(
                    sent.model_copy(
                        update={
                            "clauseChunks": None,
                            "literalGlossZh": None,
                            "discourseNoteZh": None,
                        }
                    )
                )
            else:
                new_sents.append(sent)
        out_paras.append(para.model_copy(update={"sentences": new_sents}))
    return out_paras


# ---------------------------------------------------------------------------
# Main Annotation Entrypoint (Pass 0 + Pass 1 + Pass 2)
# ---------------------------------------------------------------------------


async def annotate_article(
    *,
    article_id: str | None = None,
    title: str,
    paragraphs: Sequence[str],
    lang: CoreLang,
    domain: Domain,
    publisher: str,
    published_at: datetime | None = None,
    original_url: str | None = None,
    has_local_pdf: bool = False,
    render_mode: RenderMode | None = None,
    inline_assets_by_para: dict[int, list[InlineAsset]] | None = None,
    audio_track: AudioTrack | None = None,
    sentence_timings: dict[str, tuple[float, float]] | None = None,
    tri_lingual_relay: TriLingualRelayAttach | None = None,
    db: DatabaseStore | None = None,
    user_id: str = DEFAULT_USER_ID,
    llm: LLMProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    dict_store: LocalDictionaryStore | None = None,
    commute_compact: bool = False,
    now: datetime | None = None,
) -> StudyBundle:
    """Annotate paragraphs via Pass 0 (CPU) + Pass 1 (Macro) + Pass 2 (Contextual Precision) into StudyBundle v1.1."""
    aid = article_id or str(uuid.uuid4())
    pub_dt = published_at or datetime.now(timezone.utc)
    resolved_title = (title or "").strip() or "Untitled"
    clean_paras = [p.strip() for p in paragraphs if p and p.strip()]

    engine = fsrs_engine or FSRS6Engine()
    store = dict_store or get_default_dictionary_store()
    lexical_entries: list[LexicalLedgerRow] = []
    concepts: list[ConceptLedgerRow] = []
    budget_per_1k = DEFAULT_BUDGET_PER_1K
    unlocked_kana: set[str] = set()
    user_stage: LangStage = "L1_SKELETON" if lang == "en" else "L0_ICEBREAK"
    previous_cluster_article: tuple[str, str, str] | None = None
    resolved_render_mode: RenderMode = render_mode or (
        "ATOMIC_HEADLINE"
        if lang in ("ja", "de") and len(clean_paras) == 1 and len(clean_paras[0]) < 120
        else "FULL_ARTICLE"
    )

    if db is not None:
        lexical_entries = db.list_lexical_entries(user_id, lang=lang)
        concepts = db.list_concepts(user_id, domain=domain)
        profile = db.get_user_profile(user_id)
        if profile is None:
            profile = db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
        en_cfg = profile.lang_profile.get("en", {})
        budget_per_1k = int(en_cfg.get("target_budget_per_1k", DEFAULT_BUDGET_PER_1K))
        ja_cfg = profile.lang_profile.get("ja", {})
        unlocked_kana = set(ja_cfg.get("unlocked_kana", []))
        lang_cfg = profile.lang_profile.get(lang, {})
        raw_stage = lang_cfg.get("stage")
        if raw_stage in ("L0_ICEBREAK", "L1_SKELETON", "L2_FULL"):
            user_stage = raw_stage
        try:
            curr_art = db.get_article(aid, user_id)
            if curr_art is not None and curr_art.same_event_cluster_id:
                cluster_rows = db.list_articles(
                    user_id, cluster_id=curr_art.same_event_cluster_id, limit=10
                )
                prior = next((r for r in cluster_rows if r.id != aid), None)
                if prior is not None:
                    previous_cluster_article = (
                        prior.id,
                        prior.title,
                        curr_art.same_event_cluster_id,
                    )
        except Exception as exc:
            logger.warning("Failed checking continuity cluster for %s: %s", aid, exc)
            previous_cluster_article = None

    # ------------------------------------------------------------------
    # PASS 0: Pure-CPU 0-Token Segmentation, Tokenization & Base Lexicon
    # ------------------------------------------------------------------
    pre_segmented: list[tuple[str, list[tuple[str, str]]]] = []
    tokens_by_sid: dict[str, list[SentenceToken]] = {}
    all_locked_sids: set[str] = set()
    for p_idx, para_text in enumerate(clean_paras):
        pid = f"p{p_idx + 1}"
        sent_texts = split_into_sentences(para_text, lang)
        sent_pairs: list[tuple[str, str]] = []
        for s_idx, sent_text in enumerate(sent_texts):
            sid = f"{pid}_s{s_idx + 1}"
            sent_pairs.append((sid, sent_text))
            all_locked_sids.add(sid)
            raw_toks = store.tokenize_sentence(sent_text, lang)
            tokens_by_sid[sid] = [SentenceToken.model_validate(t) for t in raw_toks]
        pre_segmented.append((pid, sent_pairs))

    raw_lexicon = store.build_article_lexicon(clean_paras, lang) if clean_paras else {}
    article_lexicon: dict[str, BaseLexiconEntry] = {
        k: BaseLexiconEntry.model_validate(v) for k, v in raw_lexicon.items()
    }

    pool = select_candidate_pool(
        clean_paras,
        lang=lang,
        domain=domain,
        lexical_entries=lexical_entries,
        fsrs_engine=engine,
        now=now,
        dict_store=store,
    )
    known_concepts, _ = detect_folded_concepts(
        clean_paras, domain=domain, concepts=concepts
    )
    coverage_summary = estimate_article_coverage(
        clean_paras,
        lang=lang,
        stage=user_stage,
        lexical_entries=lexical_entries,
    )
    bridge_map = _build_cross_lingual_bridge_map(concepts, lang)

    t0_ai = time.monotonic()
    pass1_plan: _Pass1MacroPlan | None = None
    pass1_meta: Any | None = None
    plan: _LLMArticleAnnotation | None = None
    ai_meta: BundleAIMeta | None = None
    llm_used_real = False

    # ------------------------------------------------------------------
    # PASS 1: Full-Article Macro Overview + Cohesive Paragraph Translations
    # ------------------------------------------------------------------
    if clean_paras and llm is not None and llm.is_available():
        pass1_plan, pass1_meta = await _run_pass1_macro(
            article_id=aid,
            title=resolved_title,
            clean_paras=clean_paras,
            lang=lang,
            domain=domain,
            word_count=pool.word_count,
            coverage_summary=coverage_summary,
            previous_cluster_article=previous_cluster_article,
            llm=llm,
        )

    pass1_para_by_pid: dict[str, _Pass1ParagraphMacro] = (
        {p.pid: p for p in pass1_plan.paragraphs if p.pid}
        if pass1_plan is not None
        else {}
    )
    blocker_lemmas: set[str] = (
        {b.lemma.strip().lower() for b in pass1_plan.preTeachBlockers if b.lemma.strip()}
        if pass1_plan is not None
        else set()
    )

    # ------------------------------------------------------------------
    # PASS 2: Bounded-Concurrency (Semaphore(3)), 5-6 Paragraphs/Chunk
    # ------------------------------------------------------------------
    if clean_paras and llm is not None and llm.is_available():
        candidate_lines = [
            f"- {c.lemma} (bucket={c.bucket}, tier={c.scaffold_tier}, gloss={c.zh_core_gloss or 'TBD'})"
            for c in pool.candidates
        ]
        glossary_lines = (
            [
                f"- {g.term}: {g.articleTranslationZh} (base: {g.baseMeaningZh})"
                for g in pass1_plan.glossary
            ]
            if pass1_plan is not None and pass1_plan.glossary
            else []
        )
        title_zh_hint = (
            pass1_plan.titleZh.strip()
            if pass1_plan is not None and pass1_plan.titleZh.strip()
            else ""
        )

        chunks = _build_paragraph_chunks(
            pre_segmented,
            target_size=CHUNK_SIZE_PARAGRAPHS,
            max_size=CHUNK_MAX_PARAGRAPHS,
        )
        chunk_sem = asyncio.Semaphore(CHUNK_CONCURRENCY)

        async def _annotate_chunk(
            chunk_idx: int,
            chunk_start: int,
            chunk_items: list[tuple[str, list[tuple[str, str]]]],
        ) -> tuple[_LLMArticleAnnotation | None, Any | None]:
            first_pid = chunk_items[0][0]
            last_pid = chunk_items[-1][0]
            locked_blocks: list[str] = []
            for pid, sent_pairs in chunk_items:
                p1_para = pass1_para_by_pid.get(pid)
                p_zh_line = (
                    f" (Pass 1 paragraph translation: {p1_para.zhTranslation.strip()})"
                    if p1_para is not None and p1_para.zhTranslation.strip()
                    else ""
                )
                sent_lines = "\n".join(
                    f"  [{sid}] {s_text}" for sid, s_text in sent_pairs
                )
                locked_blocks.append(f"[{pid}]{p_zh_line}\n{sent_lines}")

            glossary_section = (
                "\nUnified Article Glossary (MUST follow consistently):\n"
                + "\n".join(glossary_lines)
                if glossary_lines
                else ""
            )
            title_zh_section = f"\nChinese Title: {title_zh_hint}" if title_zh_hint else ""

            prompt = (
                f"Perform Pass 2 Contextual Precision annotation on {lang} {domain} chunk {chunk_idx + 1} "
                f"(paragraphs {first_pid}..{last_pid}).\n"
                f"Title: {resolved_title}{title_zh_section}\n"
                f"Estimated coverage: {coverage_summary.estimatedCoveragePct}% ({coverage_summary.difficultyBand}).\n"
                f"Word count: {pool.word_count}. Strict highlight ceiling: <= {MAX_BUDGET_PER_1K} targets/1k words "
                f"(<= {MAX_TARGETS_PER_PARAGRAPH}/paragraph). Target 30-60 contextualNotes/1k words covering "
                "polysemous words, idioms/multi-word phrases, domain metaphors, and unknown words; "
                "set isHighlightTarget=true ONLY for the highest-value <=12/1k items.\n"
                "Provide clauseChunks + literalGlossZh + discourseNoteZh ONLY for the Top 3-6 genuinely complex "
                "long sentences across the article.\n"
                "MUST preserve every locked sentence ID [p{i}_s{j}] 1:1 with accurate zhTranslation aligned to Pass 1 terminology.\n"
                f"{glossary_section}\n"
                f"Candidate pool (<=35, NEVER pick Tier 3):\n"
                + "\n".join(candidate_lines)
                + "\n\nLocked Pre-Segmented Sentences:\n"
                + "\n\n".join(locked_blocks)
            )
            sys_inst = (
                "You are an SLA contextual annotator. Return valid JSON matching _LLMArticleAnnotation "
                "with 1:1 locked sid zhTranslation, rich contextualNotes (surface, lemma, isPhrase, "
                "contextMeaningZh, baseMeaningContrastZh, nuanceBridgeZh, grammarRoleZh, collocation, "
                "isHighlightTarget), selective clauseChunks ONLY for genuinely complex sentences, "
                "and selectedTargets with baseMeaningZh/contextMeaningZh/nuanceBridgeZh/pos/ipaOrReading/collocation "
                "and leak-free inferHint for SELF_INFER."
            )
            async with chunk_sem:
                try:
                    return await _call_structured_with_timeout(
                        llm,
                        prompt,
                        _LLMArticleAnnotation,
                        purpose="batch",
                        system_instruction=sys_inst,
                        timeout_sec=CHUNK_TIMEOUT_SEC,
                    )
                except Exception as exc:
                    logger.warning(
                        "Pass 2 chunk %d (%s..%s) failed for article=%s: %s",
                        chunk_idx,
                        first_pid,
                        last_pid,
                        aid,
                        exc,
                    )
                    return None, None

        chunk_results = await asyncio.gather(
            *(
                _annotate_chunk(c_idx, st, c_items)
                for c_idx, (st, c_items) in enumerate(chunks)
            )
        )
        merged_paras: list[_LLMParagraphPlan] = []
        merged_thesis = ""
        merged_chain: list[str] = []
        last_meta: Any | None = pass1_meta
        any_chunk_failed = False

        for (_chunk_start, chunk_items), (chunk_plan, chunk_meta) in zip(
            chunks, chunk_results
        ):
            if chunk_meta is not None:
                last_meta = chunk_meta
            if chunk_plan is not None and chunk_plan.paragraphs:
                llm_used_real = True
                if not merged_thesis and chunk_plan.coreThesis:
                    merged_thesis = chunk_plan.coreThesis
                if not merged_chain and chunk_plan.causalChain:
                    merged_chain = chunk_plan.causalChain
                merged_paras.extend(chunk_plan.paragraphs)
            else:
                any_chunk_failed = True
                fallback_chunk = _build_offline_annotation(
                    title=resolved_title,
                    pre_segmented=chunk_items,
                    lang=lang,
                    domain=domain,
                    pool=pool,
                    article_lexicon=article_lexicon,
                    bridge_map=bridge_map,
                )
                merged_paras.extend(fallback_chunk.paragraphs)

        if llm_used_real or pass1_plan is not None:
            plan = _LLMArticleAnnotation(
                coreThesis=merged_thesis,
                causalChain=merged_chain,
                paragraphs=merged_paras,
            )
            elapsed_ms = int(round((time.monotonic() - t0_ai) * 1000))
            if last_meta is not None:
                ai_meta = BundleAIMeta(
                    provider=str(last_meta.provider),
                    model=str(last_meta.model),
                    purpose=str(last_meta.purpose),
                    latencyMs=int(last_meta.latency_ms or elapsed_ms),
                    isFallback=bool(last_meta.is_fallback or any_chunk_failed),
                    fallbackReason=(
                        last_meta.fallback_reason
                        or ("partial_chunk_fallback" if any_chunk_failed else None)
                    ),
                )
            else:
                ai_meta = BundleAIMeta(
                    provider=llm.provider_name,
                    model=str(getattr(llm, "model", llm.provider_name)),
                    purpose="batch",
                    latencyMs=elapsed_ms,
                    isFallback=any_chunk_failed,
                    fallbackReason="partial_chunk_fallback" if any_chunk_failed else None,
                )

    if plan is None or not plan.paragraphs:
        plan = _build_offline_annotation(
            title=resolved_title,
            pre_segmented=pre_segmented,
            lang=lang,
            domain=domain,
            pool=pool,
            article_lexicon=article_lexicon,
            bridge_map=bridge_map,
        )
        if ai_meta is None:
            ai_meta = BundleAIMeta(
                provider="offline",
                model="deterministic_sla",
                purpose="batch",
                latencyMs=int(round((time.monotonic() - t0_ai) * 1000)),
                isFallback=True,
                fallbackReason="offline_or_llm_unavailable",
            )

    priority_map = {c.lemma.strip().lower(): c.priority for c in pool.candidates}
    cand_bucket_map = {c.lemma.strip().lower(): c.bucket for c in pool.candidates}
    plan_by_pid = {p.pid: p for p in plan.paragraphs}

    raw_paragraphs: list[StudyParagraph] = []
    all_activated_kana: list[str] = []
    all_activated_phonemes: list[str] = []
    timings_map = sentence_timings or {}
    assets_map = inline_assets_by_para or {}

    for p_idx, (pid, sent_pairs) in enumerate(pre_segmented):
        p_plan = plan_by_pid.get(pid)
        p1_para = pass1_para_by_pid.get(pid)
        sent_plan_by_sid = (
            {s.sid: s for s in p_plan.sentences} if p_plan is not None else {}
        )

        study_sentences: list[StudySentence] = []
        for s_idx, (sid, raw_sent) in enumerate(sent_pairs):
            s_plan = sent_plan_by_sid.get(sid)
            if s_plan is None and p_plan is not None and s_idx < len(p_plan.sentences):
                s_plan = p_plan.sentences[s_idx]

            morph_raw, kana, phonemes = build_ja_de_morphology(
                raw_sent,
                lang,
                unlocked_kana=unlocked_kana,
                ledger_map=pool.ledger_map,
                render_mode=resolved_render_mode,
                dict_store=store,
            )
            all_activated_kana.extend(kana)
            all_activated_phonemes.extend(phonemes)

            clean_xray, clean_morph = validate_and_clamp_xray(
                s_plan.xray if s_plan is not None else None,
                raw_sent,
                morph_raw,
            )

            # Verify & normalize ContextualNotes against raw_sent
            verified_notes: list[ContextualNote] = []
            notes_by_lemma: dict[str, ContextualNote] = {}
            if s_plan is not None and s_plan.contextualNotes:
                seen_note_keys: set[tuple[str, int, int]] = set()
                for n_idx, draft in enumerate(s_plan.contextualNotes):
                    clean_surf = (draft.surface or "").strip()
                    clean_lem = (draft.lemma or "").strip() or (
                        _normalize_lemma(clean_surf, lang, dict_store=store)
                        if clean_surf
                        else ""
                    )
                    meaning_zh = (draft.contextMeaningZh or "").strip()
                    if not clean_surf or not clean_lem or not meaning_zh:
                        continue
                    span = _locate_note_span(
                        raw_sent,
                        clean_surf,
                        clean_lem,
                        draft.spanStart,
                        draft.spanEnd,
                    )
                    if span is None:
                        continue
                    s_start, s_end = span
                    exact_surface = raw_sent[s_start:s_end]
                    dedup_key = (clean_lem.lower(), s_start, s_end)
                    if dedup_key in seen_note_keys:
                        continue
                    seen_note_keys.add(dedup_key)

                    lex_entry = _lookup_lexicon_entry(
                        article_lexicon, clean_lem, exact_surface
                    )
                    occ_pids = [
                        str(x).strip()
                        for x in (draft.occurrencePids or [])
                        if str(x).strip()
                    ]
                    if not occ_pids:
                        occ_pids = _find_occurrence_pids(
                            pre_segmented,
                            surface=exact_surface,
                            lemma=clean_lem,
                            lang=lang,
                        )
                    if pid not in occ_pids:
                        occ_pids.append(pid)

                    base_contrast = (draft.baseMeaningContrastZh or "").strip() or (
                        "；".join(lex_entry.baseMeanings[:2])
                        if lex_entry and lex_entry.baseMeanings
                        else None
                    )
                    is_phrase = (
                        draft.isPhrase
                        if draft.isPhrase is not None
                        else (" " in exact_surface.strip())
                    )
                    note_obj = ContextualNote(
                        id=(draft.id or "").strip() or f"{sid}_n{n_idx + 1}",
                        surface=exact_surface,
                        lemma=clean_lem,
                        isPhrase=is_phrase,
                        spanStart=s_start,
                        spanEnd=s_end,
                        pos=(draft.pos or "").strip()
                        or (lex_entry.pos if lex_entry else None),
                        ipaOrReading=(draft.ipaOrReading or "").strip()
                        or (lex_entry.ipaOrReading if lex_entry else None),
                        contextMeaningZh=meaning_zh,
                        baseMeaningContrastZh=base_contrast,
                        nuanceBridgeZh=(draft.nuanceBridgeZh or "").strip() or None,
                        grammarRoleZh=(draft.grammarRoleZh or "").strip() or None,
                        collocation=(draft.collocation or "").strip() or None,
                        occurrencePids=occ_pids,
                        isHighlightTarget=bool(draft.isHighlightTarget)
                        if draft.isHighlightTarget is not None
                        else False,
                        isEphemeral=draft.isEphemeral,
                    )
                    verified_notes.append(note_obj)
                    notes_by_lemma.setdefault(clean_lem.lower(), note_obj)

            # Build StudyTargets from explicit selectedTargets + highlighted contextualNotes
            target_choices: list[_LLMTargetChoice] = (
                list(s_plan.selectedTargets) if s_plan is not None else []
            )
            existing_target_lemmas = {
                (c.lemma or "").strip().lower() for c in target_choices if c.lemma
            }
            for note in verified_notes:
                if (
                    note.isHighlightTarget
                    and not note.isEphemeral
                    and note.lemma.lower() not in existing_target_lemmas
                ):
                    existing_target_lemmas.add(note.lemma.lower())
                    target_choices.append(
                        _LLMTargetChoice(
                            lemma=note.lemma,
                            charRange=(
                                (note.spanStart, note.spanEnd)
                                if note.spanStart is not None and note.spanEnd is not None
                                else None
                            ),
                            inlineGloss=note.contextMeaningZh,
                            baseMeaningZh=note.baseMeaningContrastZh,
                            contextMeaningZh=note.contextMeaningZh,
                            nuanceBridgeZh=note.nuanceBridgeZh,
                            pos=note.pos,
                            ipaOrReading=note.ipaOrReading,
                            collocation=note.collocation,
                        )
                    )

            raw_targets: list[StudyTarget] = []
            for choice in target_choices:
                clean_lemma = (choice.lemma or "").strip()
                if not clean_lemma:
                    continue
                span = _locate_span(raw_sent, clean_lemma, choice.charRange)
                if span is None:
                    continue
                key = clean_lemma.lower()
                row_tuple = pool.ledger_map.get(key)
                if row_tuple is not None:
                    row, _r_val = row_tuple
                    if row.scaffold_tier == 3:
                        continue
                    tier: ScaffoldTier = compute_scaffold_tier(
                        row.fsrs_stability, explicit_reps=row.explicit_reps
                    )
                else:
                    tier = 0
                if tier == 3:
                    continue

                matched_note = notes_by_lemma.get(key)
                lex_entry = _lookup_lexicon_entry(
                    article_lexicon, clean_lemma, raw_sent[span[0] : span[1]]
                )
                base_meaning_zh = (
                    (choice.baseMeaningZh or "").strip()
                    or (
                        matched_note.baseMeaningContrastZh
                        if matched_note and matched_note.baseMeaningContrastZh
                        else None
                    )
                    or (
                        "；".join(lex_entry.baseMeanings[:2])
                        if lex_entry and lex_entry.baseMeanings
                        else None
                    )
                )
                context_meaning_zh = (
                    (choice.contextMeaningZh or "").strip()
                    or (matched_note.contextMeaningZh if matched_note else None)
                    or (choice.inlineGloss or "").strip()
                    or None
                )
                gloss_hint = (
                    context_meaning_zh
                    or (
                        row_tuple[0].zh_core_gloss.strip()
                        if row_tuple and row_tuple[0].zh_core_gloss
                        else ""
                    )
                    or base_meaning_zh
                    or clean_lemma
                )

                resolved_role: TriageRole | None = choice.triageRole
                if key in bridge_map:
                    resolved_role = "CROSS_LINGUAL_BRIDGE"
                elif cand_bucket_map.get(key) == "critical_review":
                    resolved_role = "IN_CONTEXT_FSRS"
                elif key in blocker_lemmas:
                    resolved_role = "PRE_TEACH_BLOCKER"
                elif resolved_role is None:
                    resolved_role = "SELF_INFER"

                clean_hint = _sanitize_infer_hint(
                    choice.inferHint, gloss_hint, resolved_role
                )
                raw_targets.append(
                    StudyTarget(
                        lemma=clean_lemma,
                        charRange=span,
                        scaffoldTier=tier,
                        inlineGloss=gloss_hint,
                        mcqChoices=_normalize_mcq_choices(
                            tier, choice.mcqChoices, gloss_hint
                        ),
                        etymologyOrTransfer=choice.etymologyOrTransfer,
                        falseFriendNote=choice.falseFriendNote,
                        triageRole=resolved_role,
                        inferHint=clean_hint,
                        polysemyWarning=choice.polysemyWarning,
                        baseMeaningZh=base_meaning_zh,
                        contextMeaningZh=context_meaning_zh,
                        nuanceBridgeZh=(choice.nuanceBridgeZh or "").strip()
                        or (matched_note.nuanceBridgeZh if matched_note else None),
                        pos=(choice.pos or "").strip()
                        or (matched_note.pos if matched_note else None)
                        or (lex_entry.pos if lex_entry else None),
                        ipaOrReading=(choice.ipaOrReading or "").strip()
                        or (matched_note.ipaOrReading if matched_note else None)
                        or (lex_entry.ipaOrReading if lex_entry else None),
                        collocation=(choice.collocation or "").strip()
                        or (matched_note.collocation if matched_note else None),
                    )
                )

            a_start, a_end = timings_map.get(sid, (0.0, 0.0))
            zh_trans = (
                s_plan.zhTranslation.strip()
                if s_plan is not None
                and s_plan.zhTranslation
                and s_plan.zhTranslation.strip()
                else ""
            )
            # Single-sentence paragraph can safely inherit cohesive Pass 1 translation if Pass 2 omitted it
            if (
                not zh_trans
                and len(sent_pairs) == 1
                and p1_para is not None
                and p1_para.zhTranslation.strip()
            ):
                zh_trans = p1_para.zhTranslation.strip()

            trans_status: TranslationStatus = "ready" if zh_trans else "pending"
            rhetoric_role = (
                s_plan.rhetoricRole
                if s_plan is not None and s_plan.rhetoricRole is not None
                else _detect_rhetoric_role(raw_sent, s_idx, p_idx)
            )
            hedging_note = (
                s_plan.hedgingNoteZh
                if s_plan is not None and s_plan.hedgingNoteZh
                else _detect_hedging_note_zh(raw_sent)
            )
            clause_chunks = (
                [c for c in s_plan.clauseChunks if c.text.strip() and c.glossZh.strip()]
                if s_plan is not None and s_plan.clauseChunks
                else None
            )
            study_sentences.append(
                StudySentence(
                    sid=sid,
                    audioStartSec=max(0.0, float(a_start)),
                    audioEndSec=max(float(a_start), float(a_end)),
                    rawText=raw_sent,
                    zhTranslation=zh_trans,
                    xray=clean_xray,
                    targets=raw_targets,
                    jaDeMorphology=clean_morph,
                    plainL2Paraphrase=(
                        s_plan.plainL2Paraphrase.strip()
                        if s_plan is not None and s_plan.plainL2Paraphrase
                        else None
                    ),
                    rhetoricRole=rhetoric_role,
                    hedgingNoteZh=hedging_note,
                    translationStatus=trans_status,
                    tokens=tokens_by_sid.get(sid) or None,
                    clauseChunks=clause_chunks or None,
                    literalGlossZh=(
                        s_plan.literalGlossZh.strip()
                        if s_plan is not None and s_plan.literalGlossZh and clause_chunks
                        else None
                    ),
                    discourseNoteZh=(
                        s_plan.discourseNoteZh.strip()
                        if s_plan is not None and s_plan.discourseNoteZh and clause_chunks
                        else None
                    ),
                    contextualNotes=verified_notes or None,
                )
            )

        p_start = study_sentences[0].audioStartSec if study_sentences else 0.0
        p_end = study_sentences[-1].audioEndSec if study_sentences else 0.0

        # Paragraph-level cohesive translation from Pass 1 (or joined Pass 2 sentences if Pass 1 absent)
        para_zh = (
            p1_para.zhTranslation.strip()
            if p1_para is not None and p1_para.zhTranslation.strip()
            else None
        )
        if not para_zh:
            sent_zhs = [s.zhTranslation.strip() for s in study_sentences if s.zhTranslation.strip()]
            if sent_zhs and len(sent_zhs) == len(study_sentences):
                para_zh = "".join(sent_zhs)

        discourse_role_zh = (
            p1_para.discourseRoleZh.strip()
            if p1_para is not None and p1_para.discourseRoleZh and p1_para.discourseRoleZh.strip()
            else None
        )
        discourse_connectors = (
            [c.strip() for c in p1_para.discourseConnectors if c and c.strip()]
            if p1_para is not None and p1_para.discourseConnectors
            else None
        )

        # NEVER auto-fold paragraphs (isFoldedL1Concept is always False)
        raw_paragraphs.append(
            StudyParagraph(
                pid=pid,
                isFoldedL1Concept=False,
                foldedSummaryZh=None,
                audioStartSec=p_start,
                audioEndSec=max(p_start, p_end),
                sentences=study_sentences,
                inlineAssets=list(assets_map.get(p_idx, [])),
                zhTranslation=para_zh,
                discourseRoleZh=discourse_role_zh,
                discourseConnectors=discourse_connectors or None,
            )
        )

    budgeted_paragraphs = enforce_attention_budget(
        raw_paragraphs,
        word_count=pool.word_count,
        budget_per_1k=budget_per_1k,
        ledger_map=pool.ledger_map,
        priority_map=priority_map,
        commute_compact=commute_compact,
    )
    ceiling = compute_article_target_ceiling(
        pool.word_count,
        budget_per_1k=budget_per_1k,
        commute_compact=commute_compact,
    )
    budgeted_paragraphs = _cap_highlight_contextual_notes(
        budgeted_paragraphs,
        ceiling=ceiling,
        priority_map=priority_map,
    )
    budgeted_paragraphs = _cap_complex_clause_sentences(
        budgeted_paragraphs,
        max_sentences=MAX_COMPLEX_CLAUSE_SENTENCES,
    )

    if db is not None and (all_activated_kana or all_activated_phonemes):
        db.update_lang_profile(
            user_id,
            unlocked_kana=list(dict.fromkeys(all_activated_kana)) or None,
            unlocked_phonemes=list(dict.fromkeys(all_activated_phonemes)) or None,
        )

    # Assemble honest macro fields from Pass 1 (NEVER fabricate fake templates offline)
    title_zh = (
        pass1_plan.titleZh.strip()
        if pass1_plan is not None and pass1_plan.titleZh and pass1_plan.titleZh.strip()
        else None
    )
    article_overview: ArticleOverview | None = None
    if pass1_plan is not None:
        ov_summary = (pass1_plan.summaryZh or pass1_plan.coreThesis or "").strip()
        if ov_summary:
            article_overview = ArticleOverview(
                summaryZh=ov_summary,
                registerAndToneZh=(
                    pass1_plan.registerAndToneZh.strip()
                    if pass1_plan.registerAndToneZh and pass1_plan.registerAndToneZh.strip()
                    else None
                ),
                outline=list(pass1_plan.outline),
                glossary=list(pass1_plan.glossary),
            )

    para_translations = [
        p.zhTranslation.strip()
        for p in budgeted_paragraphs
        if p.zhTranslation and p.zhTranslation.strip()
    ]
    full_translation_zh = (
        "\n\n".join(para_translations) if para_translations else None
    )

    pre_reading_primer: PreReadingPrimer | None = None
    if (
        pass1_plan is not None
        and pass1_plan.schemaContextZh
        and pass1_plan.schemaContextZh.strip()
        and pass1_plan.predictionQuestion
        and pass1_plan.predictionQuestion.strip()
    ):
        clean_blockers = [
            b
            for b in pass1_plan.preTeachBlockers
            if b.lemma.strip() and b.zhGloss.strip() and b.whyBlockerZh.strip()
        ]
        pre_reading_primer = PreReadingPrimer(
            schemaContextZh=pass1_plan.schemaContextZh.strip(),
            predictionQuestion=pass1_plan.predictionQuestion.strip(),
            preTeachBlockers=clean_blockers,
        )

    post_reading_loop: PostReadingLoop | None = None
    if (
        pass1_plan is not None
        and pass1_plan.transferPromptZh
        and pass1_plan.transferPromptZh.strip()
    ):
        valid_checks = [
            chk
            for chk in pass1_plan.comprehensionChecks
            if 0 <= chk.answerIndex < len(chk.options)
        ]
        valid_shadow = [
            sid for sid in pass1_plan.shadowingSentenceIds if sid in all_locked_sids
        ]
        post_reading_loop = PostReadingLoop(
            comprehensionChecks=valid_checks,
            shadowingSentenceIds=valid_shadow,
            transferPromptZh=pass1_plan.transferPromptZh.strip(),
        )

    ephemeral_glossary: list[EphemeralGlossItem] | None = None
    if pass1_plan is not None and pass1_plan.ephemeralGlossary:
        clean_ephem = [
            item
            for item in pass1_plan.ephemeralGlossary
            if item.term.strip() and item.zhGloss.strip()
        ]
        ephemeral_glossary = clean_ephem or None

    continuity_diff: ContinuityDiff | None = None
    if previous_cluster_article is not None:
        prev_id, prev_title, cluster_id = previous_cluster_article
        what_changed = (
            pass1_plan.whatChangedZh.strip()
            if pass1_plan is not None
            and pass1_plan.whatChangedZh
            and pass1_plan.whatChangedZh.strip()
            else f"同事件簇后续报道：前文为「{prev_title[:48]}」。"
        )
        continuity_diff = ContinuityDiff(
            previousArticleId=prev_id,
            previousTitle=prev_title,
            eventClusterId=cluster_id,
            whatChangedZh=what_changed,
            isSameEvent=True,
        )

    resolved_core_thesis = (
        (pass1_plan.coreThesis if pass1_plan else "")
        or (plan.coreThesis or "")
    ).strip() or resolved_title
    raw_chain = (
        pass1_plan.causalChain
        if pass1_plan is not None and pass1_plan.causalChain
        else (plan.causalChain or [])
    )
    resolved_causal_chain = [
        c.strip() for c in raw_chain if c and c.strip()
    ] or [resolved_title]

    bundle = StudyBundle(
        bundleVersion="1.1",
        articleId=aid,
        lang=lang,
        renderMode=resolved_render_mode,
        domain=domain,
        title=resolved_title,
        titleZh=title_zh,
        fullTranslationZh=full_translation_zh,
        articleOverview=article_overview,
        articleLexicon=article_lexicon if clean_paras else None,
        sourceMeta=SourceMeta(
            publisher=(publisher or "").strip() or "Unknown Source",
            publishedAt=pub_dt,
            originalUrl=original_url,
            hasLocalPdf=has_local_pdf,
        ),
        executivePulse=ExecutivePulse(
            coreThesis=resolved_core_thesis,
            causalChain=resolved_causal_chain,
            knownConceptsFolded=known_concepts,
        ),
        audioTrack=audio_track,
        paragraphs=budgeted_paragraphs,
        triLingualRelayAttach=tri_lingual_relay,
        aiMeta=ai_meta,
        preReadingPrimer=pre_reading_primer,
        continuityDiff=continuity_diff,
        postReadingLoop=post_reading_loop,
        ephemeralGlossary=ephemeral_glossary,
        coverageSummary=coverage_summary if clean_paras else None,
    )
    return StudyBundle.model_validate(bundle.model_dump(mode="json", by_alias=True))


# ---------------------------------------------------------------------------
# Live Sentence Translation & Contextual Word Lookup
# ---------------------------------------------------------------------------


async def translate_sentence_realtime(
    raw_text: str,
    *,
    lang: CoreLang = "en",
    mode: str = "fast",
    llm: LLMProvider | None = None,
    article_title: str | None = None,
    paragraph_text: str | None = None,
    prev_sentence: str | None = None,
    next_sentence: str | None = None,
    glossary: Sequence[ArticleGlossaryItem | dict[str, Any]] | None = None,
) -> tuple[str, str | None, TranslationStatus, dict[str, Any]]:
    """On-demand authentic sentence translation + optional plain L2 paraphrase with full article context."""
    text = raw_text.strip()
    if llm is not None and llm.is_available():
        purpose = "deep" if mode == "deep" else "fast"
        context_lines: list[str] = []
        if article_title and article_title.strip():
            context_lines.append(f"Article title: {article_title.strip()}")
        if paragraph_text and paragraph_text.strip():
            context_lines.append(f"Containing paragraph: {paragraph_text.strip()}")
        if prev_sentence and prev_sentence.strip():
            context_lines.append(f"Previous sentence: {prev_sentence.strip()}")
        if next_sentence and next_sentence.strip():
            context_lines.append(f"Next sentence: {next_sentence.strip()}")
        if glossary:
            g_bits: list[str] = []
            for item in list(glossary)[:20]:
                if isinstance(item, ArticleGlossaryItem):
                    g_bits.append(f"{item.term}={item.articleTranslationZh}")
                elif isinstance(item, dict) and item.get("term") and item.get("articleTranslationZh"):
                    g_bits.append(f"{item['term']}={item['articleTranslationZh']}")
            if g_bits:
                context_lines.append("Article glossary: " + "; ".join(g_bits))

        ctx_block = ("\n".join(context_lines) + "\n") if context_lines else ""
        prompt = (
            f"Translate this {lang} sentence into natural, accurate Chinese consistent with the article context "
            f"and glossary, and provide an optional simpler {lang} plainL2Paraphrase.\n"
            f"{ctx_block}Target sentence: {text}"
        )
        try:
            if hasattr(llm, "generate_structured_with_meta"):
                res, meta = await llm.generate_structured_with_meta(
                    prompt,
                    _RealtimeSentenceTranslation,
                    purpose=purpose,
                    system_instruction="Return valid JSON with zhTranslation and optional plainL2Paraphrase.",
                )
                return (
                    res.zhTranslation.strip(),
                    res.plainL2Paraphrase.strip() if res.plainL2Paraphrase else None,
                    "ready",
                    meta.model_dump(mode="json"),
                )
            res = await llm.generate_structured(
                prompt,
                _RealtimeSentenceTranslation,
                system_instruction="Return valid JSON with zhTranslation and optional plainL2Paraphrase.",
            )
            return (
                res.zhTranslation.strip(),
                res.plainL2Paraphrase.strip() if res.plainL2Paraphrase else None,
                "ready",
                {"provider": llm.provider_name, "purpose": purpose, "is_fallback": False},
            )
        except Exception as exc:
            logger.warning("Realtime sentence translation failed (%s): %s", mode, exc)
            return (
                "",
                None,
                "fallback",
                {"provider": "offline", "is_fallback": True, "error": str(exc)[:120]},
            )
    return (
        "",
        None,
        "pending",
        {"provider": "offline", "is_fallback": True, "reason": "llm_unavailable"},
    )


async def lookup_word_in_context(
    bundle: StudyBundle,
    req: LookupWordRequest,
    llm: LLMProvider | None,
    dict_store: LocalDictionaryStore | None = None,
) -> tuple[LookupWordResponse, bool]:
    """Resolve a word/phrase in article context: bundle contextualNotes -> dict -> optional LLM (mutating bundle).

    Returns `(response, bundle_mutated)` so callers persist newly computed contextual notes back to R2 + polyglot-sync.
    """
    core_lang: CoreLang = bundle.lang if bundle.lang in ("en", "ja", "de") else "en"
    store = dict_store or get_default_dictionary_store()
    surface = req.surface.strip()
    phrase_ctx = (req.phraseContext or "").strip() or None
    lookup_surface = phrase_ctx or surface
    lemma = (req.lemma or "").strip() or store.lemmatize_token(surface, core_lang) or surface

    # Locate target paragraph & sentence inside bundle
    target_para: StudyParagraph | None = None
    target_sent: StudySentence | None = None
    if req.sentenceId:
        for para in bundle.paragraphs:
            for sent in para.sentences:
                if sent.sid == req.sentenceId:
                    target_para = para
                    target_sent = sent
                    break
            if target_sent is not None:
                break
    if target_sent is None and req.paragraphId:
        for para in bundle.paragraphs:
            if para.pid == req.paragraphId:
                target_para = para
                for sent in para.sentences:
                    if surface.lower() in sent.rawText.lower():
                        target_sent = sent
                        break
                if target_sent is None and para.sentences:
                    target_sent = para.sentences[0]
                break
    if target_sent is None and req.sentenceText:
        req_sent_clean = req.sentenceText.strip()
        for para in bundle.paragraphs:
            for sent in para.sentences:
                if sent.rawText.strip() == req_sent_clean:
                    target_para = para
                    target_sent = sent
                    break
            if target_sent is not None:
                break

    sentence_text = (req.sentenceText or "").strip() or (
        target_sent.rawText if target_sent is not None else ""
    )

    # Gather base dictionary senses from bundle.articleLexicon -> LocalDictionaryStore
    base_entry: BaseLexiconEntry | None = None
    if bundle.articleLexicon:
        base_entry = _lookup_lexicon_entry(bundle.articleLexicon, lemma, surface)
    dict_raw: dict[str, Any] | None = None
    if base_entry is None:
        dict_raw = store.lookup_base_entry(surface, core_lang) or store.lookup_base_entry(
            lemma, core_lang
        )
        if dict_raw is not None:
            base_entry = BaseLexiconEntry.model_validate(dict_raw)

    if base_entry is not None and not req.lemma and base_entry.lemma:
        lemma = base_entry.lemma
    base_meanings = list(base_entry.baseMeanings) if base_entry else []
    base_pos = base_entry.pos if base_entry else None
    base_ipa = base_entry.ipaOrReading if base_entry else None

    # 1. Check bundle contextualNotes (and targets) first — 0-token hit!
    surf_low = lookup_surface.lower()
    lem_low = lemma.lower()

    def _match_note_in_sentence(sent: StudySentence) -> ContextualNote | None:
        for note in sent.contextualNotes or []:
            if note.surface.strip().lower() == surf_low or note.lemma.strip().lower() == lem_low:
                return note
            if phrase_ctx and note.surface.strip().lower() == phrase_ctx.lower():
                return note
        return None

    matched_note: ContextualNote | None = None
    if target_sent is not None:
        matched_note = _match_note_in_sentence(target_sent)
    if matched_note is None and not req.sentenceId:
        for para in bundle.paragraphs:
            for sent in para.sentences:
                hit = _match_note_in_sentence(sent)
                if hit is not None:
                    matched_note = hit
                    break
            if matched_note is not None:
                break

    if matched_note is not None:
        return (
            LookupWordResponse(
                surface=matched_note.surface,
                lemma=matched_note.lemma,
                pos=matched_note.pos or base_pos,
                ipaOrReading=matched_note.ipaOrReading or base_ipa,
                contextMeaningZh=matched_note.contextMeaningZh,
                baseMeanings=base_meanings,
                baseMeaningContrastZh=matched_note.baseMeaningContrastZh,
                nuanceBridgeZh=matched_note.nuanceBridgeZh,
                grammarRoleZh=matched_note.grammarRoleZh,
                collocation=matched_note.collocation,
                source="bundle",
            ),
            False,
        )

    # Also check target_sent.targets if a contextual meaning was already computed there
    if target_sent is not None and not phrase_ctx:
        for tgt in target_sent.targets:
            tgt_surface = target_sent.rawText[tgt.charRange[0] : tgt.charRange[1]].strip().lower()
            if tgt.lemma.strip().lower() == lem_low or tgt_surface == surface.lower():
                ctx_gloss = (tgt.contextMeaningZh or tgt.inlineGloss or "").strip()
                if ctx_gloss:
                    return (
                        LookupWordResponse(
                            surface=surface,
                            lemma=tgt.lemma,
                            pos=tgt.pos or base_pos,
                            ipaOrReading=tgt.ipaOrReading or base_ipa,
                            contextMeaningZh=ctx_gloss,
                            baseMeanings=base_meanings
                            or ([tgt.baseMeaningZh] if tgt.baseMeaningZh else []),
                            baseMeaningContrastZh=tgt.baseMeaningZh,
                            nuanceBridgeZh=tgt.nuanceBridgeZh,
                            grammarRoleZh=None,
                            collocation=tgt.collocation,
                            source="bundle",
                        ),
                        False,
                    )

    # 2. Optional live LLM contextual explanation (persisted back into bundle.contextualNotes!)
    if llm is not None and llm.is_available():
        para_text = (
            " ".join(s.rawText for s in target_para.sentences)
            if target_para is not None
            else ""
        )
        glossary_hint = ""
        if bundle.articleOverview and bundle.articleOverview.glossary:
            glossary_hint = "\nArticle glossary: " + "; ".join(
                f"{g.term}={g.articleTranslationZh}"
                for g in bundle.articleOverview.glossary[:15]
            )
        base_hint = (
            f"\nBase dictionary senses: {'; '.join(base_meanings)}"
            if base_meanings
            else ""
        )
        prompt = (
            f"Explain the exact contextual meaning in Chinese of the {core_lang} expression "
            f"'{lookup_surface}' (lemma: {lemma}) inside this article.\n"
            f"Article title: {bundle.title}"
            + (f" ({bundle.titleZh})" if bundle.titleZh else "")
            + f"{glossary_hint}{base_hint}\n"
            + (f"Paragraph: {para_text}\n" if para_text else "")
            + f"Sentence: {sentence_text or lookup_surface}"
        )
        sys_inst = (
            "Return valid JSON matching _LLMLookupWordResult with accurate Chinese contextMeaningZh, "
            "concise baseMeaningContrastZh, 1-sentence nuanceBridgeZh explaining the contextual stretch, "
            "grammarRoleZh, collocation, pos, and ipaOrReading."
        )
        try:
            if hasattr(llm, "generate_structured_with_meta"):
                llm_res, _ = await llm.generate_structured_with_meta(
                    prompt,
                    _LLMLookupWordResult,
                    purpose="fast",
                    system_instruction=sys_inst,
                )
            else:
                llm_res = await llm.generate_structured(
                    prompt,
                    _LLMLookupWordResult,
                    system_instruction=sys_inst,
                )

            resolved_lemma = (llm_res.lemma or "").strip() or lemma
            resolved_pos = (llm_res.pos or "").strip() or base_pos
            resolved_ipa = (llm_res.ipaOrReading or "").strip() or base_ipa
            ctx_meaning = llm_res.contextMeaningZh.strip()
            base_contrast = (llm_res.baseMeaningContrastZh or "").strip() or (
                "；".join(base_meanings[:2]) if base_meanings else None
            )
            nuance_bridge = (llm_res.nuanceBridgeZh or "").strip() or None
            grammar_role = (llm_res.grammarRoleZh or "").strip() or None
            collocation = (llm_res.collocation or "").strip() or None

            bundle_mutated = False
            if target_sent is not None:
                span = _locate_note_span(
                    target_sent.rawText,
                    lookup_surface,
                    resolved_lemma,
                    None,
                    None,
                )
                s_start, s_end = span if span is not None else (None, None)
                exact_surface = (
                    target_sent.rawText[s_start:s_end]
                    if s_start is not None and s_end is not None
                    else lookup_surface
                )
                pre_seg_for_occ = [
                    (p.pid, [(s.sid, s.rawText) for s in p.sentences])
                    for p in bundle.paragraphs
                ]
                occ_pids = _find_occurrence_pids(
                    pre_seg_for_occ,
                    surface=exact_surface,
                    lemma=resolved_lemma,
                    lang=core_lang,
                )
                if target_para is not None and target_para.pid not in occ_pids:
                    occ_pids.append(target_para.pid)

                existing_count = len(target_sent.contextualNotes or [])
                new_note = ContextualNote(
                    id=f"{target_sent.sid}_live_{existing_count + 1}",
                    surface=exact_surface,
                    lemma=resolved_lemma,
                    isPhrase=(" " in exact_surface.strip()),
                    spanStart=s_start,
                    spanEnd=s_end,
                    pos=resolved_pos,
                    ipaOrReading=resolved_ipa,
                    contextMeaningZh=ctx_meaning,
                    baseMeaningContrastZh=base_contrast,
                    nuanceBridgeZh=nuance_bridge,
                    grammarRoleZh=grammar_role,
                    collocation=collocation,
                    occurrencePids=occ_pids or None,
                    isHighlightTarget=False,
                )
                if target_sent.contextualNotes is None:
                    target_sent.contextualNotes = [new_note]
                else:
                    target_sent.contextualNotes.append(new_note)
                bundle_mutated = True

            if base_entry is not None and dict_raw is not None:
                if bundle.articleLexicon is None:
                    bundle.articleLexicon = {base_entry.lemma: base_entry}
                elif base_entry.lemma not in bundle.articleLexicon:
                    bundle.articleLexicon[base_entry.lemma] = base_entry
                bundle_mutated = True

            return (
                LookupWordResponse(
                    surface=lookup_surface,
                    lemma=resolved_lemma,
                    pos=resolved_pos,
                    ipaOrReading=resolved_ipa,
                    contextMeaningZh=ctx_meaning,
                    baseMeanings=base_meanings,
                    baseMeaningContrastZh=base_contrast,
                    nuanceBridgeZh=nuance_bridge,
                    grammarRoleZh=grammar_role,
                    collocation=collocation,
                    source="llm",
                ),
                bundle_mutated,
            )
        except Exception as exc:
            logger.warning(
                "LLM contextual word lookup failed for %r in article=%s: %s",
                lookup_surface,
                bundle.articleId,
                exc,
            )

    # 3. Pure offline / local dictionary fallback
    dict_gloss = "；".join(base_meanings[:2]) if base_meanings else ""
    return (
        LookupWordResponse(
            surface=lookup_surface,
            lemma=lemma,
            pos=base_pos,
            ipaOrReading=base_ipa,
            contextMeaningZh=dict_gloss,
            baseMeanings=base_meanings,
            baseMeaningContrastZh=dict_gloss or None,
            nuanceBridgeZh=None,
            grammarRoleZh=None,
            collocation=None,
            source="dict",
        ),
        False,
    )


__all__ = [
    "CHUNK_CONCURRENCY",
    "CHUNK_MAX_PARAGRAPHS",
    "CHUNK_SIZE_PARAGRAPHS",
    "CHUNK_TIMEOUT_SEC",
    "COMMUTE_MORNING_MAX_TARGETS",
    "CandidateItem",
    "CandidatePoolResult",
    "DEFAULT_BUDGET_PER_1K",
    "DE_STANDARD_PHONEMES",
    "FALSE_FRIENDS_DE",
    "FALSE_FRIENDS_JA",
    "MAX_BUDGET_PER_1K",
    "MAX_CANDIDATE_POOL",
    "MAX_COMPLEX_CLAUSE_SENTENCES",
    "MAX_TARGETS_PER_PARAGRAPH",
    "MIN_BUDGET_PER_1K",
    "PASS1_SPLIT_WORD_THRESHOLD",
    "PASS1_TIMEOUT_SEC",
    "_LLMArticleAnnotation",
    "_LLMContextualNoteDraft",
    "_LLMLookupWordResult",
    "_LLMMacroPass",
    "_LLMParagraphPlan",
    "_LLMSentencePlan",
    "_LLMTargetChoice",
    "_Pass1MacroPlan",
    "_Pass1ParagraphMacro",
    "_RealtimeSentenceTranslation",
    "annotate_article",
    "build_deterministic_xray",
    "build_ja_de_morphology",
    "build_ledger_lookup",
    "build_trilingual_relay_attach",
    "compute_article_target_ceiling",
    "count_words_for_budget",
    "detect_folded_concepts",
    "enforce_attention_budget",
    "lookup_word_in_context",
    "select_candidate_pool",
    "select_candidates_from_tokens",
    "split_into_sentences",
    "translate_sentence_realtime",
    "validate_and_clamp_xray",
]
