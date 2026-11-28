"""SLA adaptive annotation pipeline with attention-budget fuse and JA/DE morphology (F10)."""

from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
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
from pipelines.morphology import (
    build_ja_bunsetsu_tokens,
    detect_de_satzklammer,
    lemmatize_de,
    split_de_compounds,
    tokenize_ja_morph,
)
from providers.llm_base import LLMProvider
from schemas import (
    AudioTrack,
    BundleAIMeta,
    BundleLang,
    BunsetsuToken,
    CharRange,
    CompoundSplit,
    ComprehensionCheck,
    ConceptLedgerRow,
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
    PostReadingLoop,
    PreReadingPrimer,
    PreTeachBlocker,
    RenderMode,
    RhetoricRole,
    SatzklammerArc,
    ScaffoldTier,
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

MAX_CANDIDATE_POOL = 35
MIN_BUDGET_PER_1K = 8
DEFAULT_BUDGET_PER_1K = 10
MAX_BUDGET_PER_1K = 12
COMMUTE_MORNING_MAX_TARGETS = 6
MAX_TARGETS_PER_PARAGRAPH = 3
CHUNK_SIZE_PARAGRAPHS = 4
CHUNK_TIMEOUT_SEC = 60.0
RETRIEVABILITY_MIN = ACTIVE_REVIEW_R_MIN
RETRIEVABILITY_MAX = ACTIVE_REVIEW_R_MAX
RETRIEVABILITY_KNOWN_CUTOFF = KNOWN_CUTOFF_R

_EN_WORD_RE = re.compile(r"[A-Za-z][A-Za-z'-]{2,}")
_DE_WORD_RE = re.compile(r"[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß-]{2,}")
_JA_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]+[\u3041-\u3096]*|[\u30a1-\u30f6]{2,}")
_JA_KANA_RE = re.compile(r"[\u3041-\u3096\u30a1-\u30f6]")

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

_DE_AUX_WORDS: frozenset[str] = frozenset(
    {
        "hat",
        "haben",
        "hätte",
        "ist",
        "sind",
        "wäre",
        "wird",
        "werden",
        "wurde",
        "wurden",
        "würde",
        "kann",
        "können",
        "könnte",
        "muss",
        "müssen",
        "soll",
        "sollen",
        "sollte",
        "will",
        "wollen",
        "möchte",
        "dürfen",
        "darf",
    }
)

_DE_COMPOUND_PARTS: tuple[str, ...] = (
    "wachstums",
    "beschleunigungs",
    "notenbank",
    "zentralbank",
    "leitzins",
    "zinswende",
    "inflation",
    "haushalts",
    "wirtschafts",
    "finanz",
    "markt",
    "gesetz",
    "politik",
    "entwicklung",
    "sicherheit",
    "modell",
    "rechen",
    "speicher",
    "daten",
    "system",
    "bank",
    "zins",
    "wende",
    "preis",
    "druck",
    "risiko",
    "kapazitäten",
)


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


class _LLMSentencePlan(BaseModel):
    sid: str
    zhTranslation: str = ""
    plainL2Paraphrase: str | None = None
    rhetoricRole: RhetoricRole | None = None
    hedgingNoteZh: str | None = None
    xray: SentenceXray | None = None
    selectedTargets: list[_LLMTargetChoice] = Field(default_factory=list)


class _LLMParagraphPlan(BaseModel):
    pid: str
    isFoldedL1Concept: bool = False
    foldedSummaryZh: str | None = None
    sentences: list[_LLMSentencePlan] = Field(default_factory=list)


class _LLMArticleAnnotation(BaseModel):
    coreThesis: str = ""
    causalChain: list[str] = Field(default_factory=list)
    paragraphs: list[_LLMParagraphPlan] = Field(default_factory=list)


class _LLMMacroPass(BaseModel):
    coreThesis: str = ""
    causalChain: list[str] = Field(default_factory=list)
    schemaContextZh: str = ""
    predictionQuestion: str = ""
    preTeachBlockers: list[PreTeachBlocker] = Field(default_factory=list)
    comprehensionChecks: list[ComprehensionCheck] = Field(default_factory=list)
    transferPromptZh: str = ""
    ephemeralGlossary: list[EphemeralGlossItem] = Field(default_factory=list)
    whatChangedZh: str | None = None


class _RealtimeSentenceTranslation(BaseModel):
    zhTranslation: str = Field(min_length=1)
    plainL2Paraphrase: str | None = None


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


def split_into_sentences(text: str, lang: CoreLang) -> list[str]:
    """Split a paragraph into clean sentences for StudySentence construction."""
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return []
    if lang == "ja":
        parts = [p.strip() for p in re.split(r"(?<=[。！？])\s*", cleaned) if p.strip()]
    else:
        parts = [
            p.strip()
            for p in re.split(r"(?<=[.!?])\s+(?=[A-ZÄÖÜ0-9\"'\[])", cleaned)
            if p.strip()
        ]
    return parts or [cleaned]


def _normalize_lemma(token: str, lang: CoreLang) -> str:
    low = token.strip().lower()
    if lang == "ja":
        return token.strip()
    if lang == "en":
        if len(low) > 4 and low.endswith("ies"):
            return low[:-3] + "y"
        if len(low) > 4 and low.endswith("ing"):
            stem = low[:-3]
            if stem.endswith(("ch", "sh", "ss", "x", "z")) or len(stem) >= 4:
                return stem
        if len(low) > 4 and low.endswith("ed"):
            return low[:-2]
        if len(low) > 4 and low.endswith("s") and not low.endswith("ss"):
            return low[:-1]
    return low


def _tokenize_paragraph(text: str, lang: CoreLang) -> list[tuple[str, str]]:
    """Return list of (surface, normalized_lemma) tokens in paragraph."""
    if lang == "ja":
        morph = tokenize_ja_morph(text)
        out: list[tuple[str, str]] = []
        for tok in morph:
            if len(tok.surface) >= 2 and (tok.has_kanji or re.search(r"[\u30a1-\u30f6]{2,}", tok.surface)):
                out.append((tok.surface, tok.lemma or tok.surface))
        if out:
            return out
        tokens = _JA_TOKEN_RE.findall(text)
        return [(tok, tok) for tok in tokens if len(tok) >= 2]
    if lang == "de":
        tokens = _DE_WORD_RE.findall(text)
        return [
            (tok, lemmatize_de(tok))
            for tok in tokens
            if tok.lower() not in STOPWORDS_DE and len(tok) >= 3
        ]
    tokens = _EN_WORD_RE.findall(text)
    return [
        (tok, _normalize_lemma(tok, "en"))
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
                (row.last_review_at is not None or bool(row.fsrs_card_raw and row.fsrs_card_raw.get("last_review")))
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
            domain_boost = 15.0 if (norm_key in domain_terms or surface.lower() in domain_terms) else 0.0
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
) -> CandidatePoolResult:
    """Deterministic pre-filter excluding Tier 3 / R > 0.90 and capping candidates <= 35."""
    engine = fsrs_engine or FSRS6Engine()
    now_utc = now or datetime.now(timezone.utc)
    lang_entries = [row for row in lexical_entries if row.lang == lang]
    ledger_map = build_ledger_lookup(lang_entries, engine, now=now_utc)

    full_text = "\n".join(paragraphs)
    word_count = count_words_for_budget(full_text, lang)

    freq: Counter[str] = Counter()
    surface_by_lemma: dict[str, str] = {}
    para_hits: dict[str, list[int]] = {}

    for p_idx, para in enumerate(paragraphs):
        for surface, norm in _tokenize_paragraph(para, lang):
            # If the exact lowercase surface exists in ledger_map, prefer it over stemmed norm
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
    """Detect concepts with depth_level >= 2 and mark introductory paragraphs for L1 folding."""
    known_folded: list[str] = []
    folded_by_para: dict[int, str] = {}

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

        for p_idx, para in enumerate(paragraphs):
            low_para = para.lower()
            if any(term in low_para for term in search_terms if term):
                if concept.canonical_key not in known_folded:
                    known_folded.append(concept.canonical_key)
                if p_idx not in folded_by_para:
                    note = (concept.mastery_notes or "").strip()
                    label = concept.canonical_key.replace("_", " ")
                    folded_by_para[p_idx] = (
                        f"已掌握概念（L{concept.depth_level} · {label}）折叠"
                        + (f"：{note}" if note else "，略过基础科普直奔传导机制。")
                    )
                break

    return known_folded, folded_by_para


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


def _locate_span(raw_text: str, lemma: str, hinted_range: tuple[int, int] | None) -> tuple[int, int] | None:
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
    # Tier 0: schemas.py requires 0 or 2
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
        # Very short snippets (<100 words): allow 1..2 targets proportionally without exceeding cap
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
    """Deterministically enforce 8-12/1k budget, <=3/para, Tier invariants, and valid charRanges."""
    ledger = ledger_map or {}
    priorities = priority_map or {}
    ceiling = compute_article_target_ceiling(
        word_count,
        budget_per_1k=budget_per_1k,
        commute_compact=commute_compact,
    )

    # First pass: sanitize every sentence's targets & enforce <=3 per paragraph
    sanitized_paragraphs: list[StudyParagraph] = []
    # Track surviving targets by (p_idx, s_idx, t_idx, priority)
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
                        (target.inlineGloss or "").strip()
                        or (row.zh_core_gloss or "").strip()
                        or clean_lemma
                    )
                    # SPEC.md §6.2: Tier 0 shows inlineGloss; Tier 1/2 strip inline translation
                    gloss = gloss_hint if tier == 0 else ""
                else:
                    if tier == 3:
                        continue
                    gloss_hint = (target.inlineGloss or "").strip() or f"语境词汇（{clean_lemma}）"
                    gloss = gloss_hint if tier == 0 else ""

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
                    inlineGloss=gloss,
                    mcqChoices=mcq,
                    etymologyOrTransfer=target.etymologyOrTransfer,
                    falseFriendNote=target.falseFriendNote,
                    triageRole=triage_role,
                    inferHint=infer_hint,
                    polysemyWarning=target.polysemyWarning,
                )
                prio = priorities.get(key, 50.0 + (20.0 if tier in (1, 2) else 0.0))
                valid_targets.append((clean_target, prio))

            for tgt, prio in valid_targets:
                para_candidates.append((s_idx, tgt, prio))

            new_sentences.append(sent.model_copy(update={"targets": []}))

        # Enforce <= MAX_TARGETS_PER_PARAGRAPH (3) per paragraph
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

    # Second pass: global ceiling across entire article
    if len(surviving_records) > ceiling:
        surviving_records.sort(key=lambda rec: rec[3], reverse=True)
        allowed = {(p_idx, s_idx, t_idx) for p_idx, s_idx, t_idx, _ in surviving_records[:ceiling]}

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


def validate_and_clamp_xray(
    xray: SentenceXray | None,
    raw_text: str,
    morph: JaDeMorphology | None,
) -> tuple[SentenceXray, JaDeMorphology | None]:
    """Clamp all X-Ray spans and satzklammerArc to [0, len(raw_text)] and strip explicit Nones."""
    text_len = len(raw_text)
    if xray is None:
        clean_xray = build_deterministic_xray(raw_text)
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


def build_deterministic_xray(raw_text: str) -> SentenceXray:
    """Construct valid syntactic X-Ray highlights bounded within [0, len(raw_text)]."""
    text_len = len(raw_text)
    if text_len == 0:
        return SentenceXray(
            subjectRanges=[],
            verbRanges=[],
            objectRanges=[],
            dimClauseRanges=[],
            syntaxArcs=[],
        )

    # Highlight leading introductory clause before first comma as dimClauseRanges
    dim_ranges: list[CharRange] = []
    comma_idx = raw_text.find(",")
    search_start = 0
    if 6 <= comma_idx <= int(text_len * 0.55):
        dim_ranges.append((0, comma_idx))
        search_start = comma_idx + 1
        while search_start < text_len and raw_text[search_start].isspace():
            search_start += 1

    tail = raw_text[search_start:]
    words = list(re.finditer(r"\S+", tail))

    # If no comma clause was found, detect trailing prepositional/subordinate modifier clause
    if not dim_ranges and len(words) >= 4:
        clause_introducers = frozenset(
            {
                "from",
                "across",
                "for",
                "with",
                "as",
                "while",
                "when",
                "in",
                "on",
                "at",
                "that",
                "which",
                "under",
                "amid",
                "into",
                "against",
                "during",
                "through",
                "by",
            }
        )
        split_idx: int | None = None
        for idx in range(3, len(words)):
            w_clean = re.sub(r"^[^A-Za-z]+|[^A-Za-z]+$", "", words[idx].group(0)).lower()
            if w_clean in clause_introducers:
                split_idx = idx
                break
        if split_idx is None:
            split_idx = 3 if len(words) == 4 else max(3, len(words) - 2)
        dim_ranges.append((search_start + words[split_idx].start(), search_start + words[-1].end()))
        words = words[:split_idx]

    subj_ranges: list[CharRange] = []
    verb_ranges: list[CharRange] = []
    obj_ranges: list[CharRange] = []

    if words:
        if len(words) <= 4:
            s_end = 1
        elif len(words) <= 6:
            s_end = 2
        else:
            s_end = min(len(words), 3)
        subj_ranges.append((search_start + words[0].start(), search_start + words[s_end - 1].end()))
        if len(words) > s_end:
            verb_ranges.append((search_start + words[s_end].start(), search_start + words[s_end].end()))
        if len(words) > s_end + 1:
            o_end = min(len(words) - 1, s_end + 3)
            obj_ranges.append(
                (search_start + words[s_end + 1].start(), search_start + words[o_end].end())
            )

    return SentenceXray(
        subjectRanges=_clamp_ranges(subj_ranges, text_len),
        verbRanges=_clamp_ranges(verb_ranges, text_len),
        objectRanges=_clamp_ranges(obj_ranges, text_len),
        dimClauseRanges=_clamp_ranges(dim_ranges, text_len),
        syntaxArcs=[],
    )


def _extract_activated_kana(text: str) -> list[str]:
    return list(dict.fromkeys(_JA_KANA_RE.findall(text)))


def _extract_activated_phonemes(text: str) -> list[str]:
    low = text.lower()
    found: list[str] = []
    for phoneme in DE_STANDARD_PHONEMES:
        if phoneme in low:
            found.append(phoneme)
    return found


def _split_german_compounds(text: str) -> list[CompoundSplit]:
    splits: list[CompoundSplit] = []
    seen: set[str] = set()
    for word in _DE_WORD_RE.findall(text):
        if len(word) < 11 or word.lower() in seen:
            continue
        low = word.lower()
        parts: list[str] = []
        cursor = 0
        while cursor < len(word):
            matched = False
            for frag in _DE_COMPOUND_PARTS:
                if low.startswith(frag, cursor):
                    parts.append(word[cursor : cursor + len(frag)])
                    cursor += len(frag)
                    matched = True
                    break
            if not matched:
                if not parts:
                    mid = len(word) // 2
                    parts = [word[:mid], word[mid:]]
                else:
                    parts.append(word[cursor:])
                break
        if len(parts) >= 2:
            seen.add(low)
            splits.append(
                CompoundSplit(
                    word=word,
                    parts=[p for p in parts if p],
                    meaningZh=f"{word} 复合词拆解",
                )
            )
    return splits[:5]


def _detect_satzklammer(raw_text: str) -> SatzklammerArc | None:
    words = list(re.finditer(r"[A-Za-zÄÖÜäöüß]+", raw_text))
    if len(words) < 4:
        return None
    for idx, match in enumerate(words[:-1]):
        if match.group(0).lower() in _DE_AUX_WORDS:
            last_word = words[-1]
            if last_word.start() > match.end():
                return SatzklammerArc(
                    auxRange=(match.start(), match.end()),
                    verbEndRange=(last_word.start(), last_word.end()),
                    label=f"{match.group(0)} ... {last_word.group(0)}",
                )
    return None


def build_ja_de_morphology(
    raw_text: str,
    lang: CoreLang,
    *,
    unlocked_kana: set[str] | None = None,
    ledger_map: dict[str, tuple[LexicalLedgerRow, float]] | None = None,
    render_mode: RenderMode = "FULL_ARTICLE",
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

    # German ("de")
    splits = split_de_compounds(raw_text)
    arc, _de_backend = detect_de_satzklammer(raw_text)
    false_friends = [
        alert for term, alert in FALSE_FRIENDS_DE.items() if re.search(rf"\b{re.escape(term)}\b", raw_text)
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
            bunsetsuTokens=(morph_ja.bunsetsuTokens if morph_ja and morph_ja.bunsetsuTokens else []),
            verbLego=(morph_ja.verbLego if morph_ja and morph_ja.verbLego else []),
            falseFriends=(morph_ja.falseFriends if morph_ja and morph_ja.falseFriends else []),
            activatedKana=kana,
        )

    if de_headline:
        morph_de, _, phonemes = build_ja_de_morphology(de_headline, "de")
        all_phonemes.extend(phonemes)
        de_atomic = DeAtomic(
            headline=de_headline,
            audioStartSec=max(0.0, de_audio_start),
            audioEndSec=max(de_audio_start, de_audio_end),
            compoundSplits=(morph_de.compoundSplits if morph_de and morph_de.compoundSplits else []),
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
    if any(w in low for w in ("however", "yet ", "although", "while ", "despite", "aber", "jedoch", "一方", "しかし")):
        return "concession"
    if any(w in low for w in ("critic", "risk", "counter", "warn", "challenge", "dagegen", "懸念")):
        return "counterargument"
    if any(w in low for w in ("%", "billion", "million", "data", "survey", "index", "basis points", "prozent", "％")):
        return "evidence"
    if any(w in low for w in ("therefore", "thus", "signals", "implies", "outlook", "will ", "folglich", "見通し")):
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


def _build_deterministic_five_zone_scaffolding(
    *,
    title: str,
    paragraphs: Sequence[str],
    lang: CoreLang,
    domain: Domain,
    pool: CandidatePoolResult,
    coverage: CoverageSummary,
    previous_article: tuple[str, str, str] | None = None,
) -> tuple[PreReadingPrimer, ContinuityDiff | None, PostReadingLoop, list[EphemeralGlossItem], set[str]]:
    """Construct honest deterministic 5-zone cognitive scaffolding when macro LLM pass is absent."""
    # Pick 2-4 high-leverage pre-teach blockers (unknown domain terms or Tier 0 high-priority items)
    blocker_cands = [
        c
        for c in pool.candidates
        if c.scaffold_tier == 0 and c.bucket in ("new_i_plus_1", "lapsed_or_low")
    ][:3]
    pre_teach_blockers = [
        PreTeachBlocker(
            lemma=c.lemma,
            zhGloss=c.zh_core_gloss or f"{c.lemma}（{domain}高频语境词）",
            whyBlockerZh=(
                f"该词在本文中反复承载核心因果传导，读前先建立锚点可显著降低卡顿。"
                if c.false_friend_note is None
                else f"注意伪友陷阱：{c.false_friend_note}"
            ),
            exampleL2=paragraphs[c.paragraph_indices[0]][:140]
            if c.paragraph_indices and c.paragraph_indices[0] < len(paragraphs)
            else None,
        )
        for c in blocker_cands
    ]
    blocker_lemmas = {b.lemma.lower() for b in pre_teach_blockers}

    band_tip = {
        "comfort": "当前覆盖率处于舒适区，可直接连贯阅读并留意句法修辞。",
        "i_plus_1": "当前处于最佳 i+1 区间，先用 30 秒扫过核心阻断词再读正文。",
        "stretch": "本文略有挑战，建议开启读前导听并先猜测高光词含义。",
        "hardcore": "本文生词密度偏高，已优先提炼阻断词，阅读时可按需切出简明同语改写。",
    }[coverage.difficultyBand]

    primer = PreReadingPrimer(
        schemaContextZh=f"主题脉络（{domain}）：围绕「{title[:64]}」展开。{band_tip}",
        predictionQuestion=f"带着问题阅读：本文最核心的驱动变量是什么？它对 {domain} 后续预期带来怎样的二阶影响？",
        preTeachBlockers=pre_teach_blockers,
    )

    continuity: ContinuityDiff | None = None
    if previous_article is not None:
        prev_id, prev_title, cluster_id = previous_article
        continuity = ContinuityDiff(
            previousArticleId=prev_id,
            previousTitle=prev_title,
            eventClusterId=cluster_id,
            whatChangedZh=f"相较前文「{prev_title[:48]}」，本篇从新信源补充了「{title[:48]}」的最新进展与传导细节。",
            isSameEvent=True,
        )

    # Pick 1-2 representative sentences for 20s shadowing
    shadow_ids: list[str] = []
    if paragraphs:
        shadow_ids.append("p1_s1")
        if len(paragraphs) >= 2:
            shadow_ids.append("p2_s1")

    post_loop = PostReadingLoop(
        comprehensionChecks=[
            ComprehensionCheck(
                questionZh=f"读完「{title[:42]}」后，文中论证最关键的焦点指向哪一维度？",
                options=[
                    f"围绕 {domain} 核心变量的结构性传导与约束变化",
                    "与本文主题无关的短期噪音与花边消息",
                ],
                answerIndex=0,
                explanationZh="一手情报应剥离情绪噪音，紧盯政策、流动性或技术约束的真实边际变化。",
            )
        ],
        shadowingSentenceIds=shadow_ids,
        transferPromptZh="用 1 句自己的话总结：如果明天市场/行业按本文逻辑演变，最先承压的环节是什么？",
    )

    # Proper nouns / acronyms excluded from FSRS ledger -> Ephemeral Glossary
    ephemeral: list[EphemeralGlossItem] = []
    seen_ephem: set[str] = set()
    joined = " ".join(paragraphs)[:2000]
    for ac in re.findall(r"\b[A-Z]{2,6}\b", joined):
        if ac in seen_ephem or ac in ("THE", "AND", "FOR", "WITH", "THIS", "THAT"):
            continue
        seen_ephem.add(ac)
        ephemeral.append(
            EphemeralGlossItem(
                term=ac,
                zhGloss=f"{ac}（文中机构/专有缩写，临时参照无需入库记忆）",
                category="proper_noun",
            )
        )
        if len(ephemeral) >= 5:
            break

    return primer, continuity, post_loop, ephemeral, blocker_lemmas


def _build_offline_annotation(
    *,
    title: str,
    paragraphs: Sequence[str],
    lang: CoreLang,
    domain: Domain,
    pool: CandidatePoolResult,
    folded_by_para: dict[int, str],
    blocker_lemmas: set[str] | None = None,
    bridge_map: dict[str, tuple[str, str]] | None = None,
) -> _LLMArticleAnnotation:
    candidates_by_para: dict[int, list[CandidateItem]] = {idx: [] for idx in range(len(paragraphs))}
    assigned_lemmas: set[str] = set()
    blockers = blocker_lemmas or set()
    bridges = bridge_map or {}

    # Load-balance candidates across all paragraphs up to MAX_TARGETS_PER_PARAGRAPH without duplicates
    for item in pool.candidates:
        lemma_key = item.lemma.strip().lower()
        if not lemma_key or lemma_key in assigned_lemmas:
            continue
        p_choices = [p for p in (item.paragraph_indices or [0]) if 0 <= p < len(paragraphs)]
        if not p_choices:
            p_choices = [0] if paragraphs else []
        p_choices.sort(key=lambda p: (len(candidates_by_para.get(p, [])), p))
        chosen_p = next(
            (p for p in p_choices if len(candidates_by_para.get(p, [])) < MAX_TARGETS_PER_PARAGRAPH),
            None,
        )
        if chosen_p is not None:
            candidates_by_para.setdefault(chosen_p, []).append(item)
            assigned_lemmas.add(lemma_key)

    para_plans: list[_LLMParagraphPlan] = []
    for p_idx, para_text in enumerate(paragraphs):
        pid = f"p{p_idx + 1}"
        sents = split_into_sentences(para_text, lang)
        para_cands = candidates_by_para.get(p_idx, [])
        sent_plans: list[_LLMSentencePlan] = []
        used_in_para: set[str] = set()

        for s_idx, sent_text in enumerate(sents):
            sid = f"{pid}_s{s_idx + 1}"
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
                    gloss_hint = cand.zh_core_gloss or f"{cand.lemma}（语境核心词）"
                    mcq = _normalize_mcq_choices(cand.scaffold_tier, [], gloss_hint)
                    triage: TriageRole
                    infer_hint: str | None = None
                    if ckey in bridges:
                        triage = "CROSS_LINGUAL_BRIDGE"
                    elif cand.bucket == "critical_review":
                        triage = "IN_CONTEXT_FSRS"
                    elif ckey in blockers:
                        triage = "PRE_TEACH_BLOCKER"
                    else:
                        triage = "SELF_INFER"
                        infer_hint = "Check the verb action and contrast signal in this sentence before tapping."
                    chosen.append(
                        _LLMTargetChoice(
                            lemma=cand.lemma,
                            charRange=span,
                            inlineGloss=gloss_hint if cand.scaffold_tier == 0 else "",
                            mcqChoices=mcq,
                            etymologyOrTransfer=(
                                f"跨语锚点 {bridges[ckey][1]}" if ckey in bridges else f"高频{domain}语境锚点"
                            ),
                            falseFriendNote=cand.false_friend_note,
                            triageRole=triage,
                            inferHint=infer_hint,
                        )
                    )
            # Honest offline mode: NEVER emit fake "【要点直译】+ rawText" pseudo-translations!
            sent_plans.append(
                _LLMSentencePlan(
                    sid=sid,
                    zhTranslation="",
                    rhetoricRole=_detect_rhetoric_role(sent_text, s_idx, p_idx),
                    hedgingNoteZh=_detect_hedging_note_zh(sent_text),
                    xray=build_deterministic_xray(sent_text),
                    selectedTargets=chosen,
                )
            )

        para_plans.append(
            _LLMParagraphPlan(
                pid=pid,
                isFoldedL1Concept=(p_idx in folded_by_para),
                foldedSummaryZh=folded_by_para.get(p_idx),
                sentences=sent_plans,
            )
        )

    first_para = paragraphs[0].strip() if paragraphs else title
    return _LLMArticleAnnotation(
        coreThesis=f"{title}：{first_para[:90]}",
        causalChain=[
            f"信源主题（{domain}）：{title[:48]}",
            "核心驱动因子与结构性约束传导",
            "对跨市场与后续研判的二阶影响",
        ],
        paragraphs=para_plans,
    )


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
    commute_compact: bool = False,
    now: datetime | None = None,
) -> StudyBundle:
    """Annotate paragraphs into a strictly validated StudyBundle v1.0."""
    aid = article_id or str(uuid.uuid4())
    pub_dt = published_at or datetime.now(timezone.utc)
    resolved_title = (title or "").strip() or "Untitled"
    clean_paras = [p.strip() for p in paragraphs if p and p.strip()]

    engine = fsrs_engine or FSRS6Engine()
    lexical_entries: list[LexicalLedgerRow] = []
    concepts: list[ConceptLedgerRow] = []
    budget_per_1k = DEFAULT_BUDGET_PER_1K
    unlocked_kana: set[str] = set()
    user_stage: LangStage = "L1_SKELETON" if lang == "en" else "L0_ICEBREAK"
    previous_cluster_article: tuple[str, str, str] | None = None
    resolved_render_mode: RenderMode = render_mode or (
        "ATOMIC_HEADLINE" if lang in ("ja", "de") and len(clean_paras) == 1 and len(clean_paras[0]) < 120 else "FULL_ARTICLE"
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
        # Continuity diff: check if current article belongs to a same_event_cluster_id with a prior article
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
        except Exception:
            previous_cluster_article = None

    pool = select_candidate_pool(
        clean_paras,
        lang=lang,
        domain=domain,
        lexical_entries=lexical_entries,
        fsrs_engine=engine,
        now=now,
    )
    known_folded, folded_by_para = detect_folded_concepts(
        clean_paras, domain=domain, concepts=concepts
    )
    coverage_summary = estimate_article_coverage(
        clean_paras,
        lang=lang,
        stage=user_stage,
        lexical_entries=lexical_entries,
    )
    bridge_map = _build_cross_lingual_bridge_map(concepts, lang)
    primer, continuity_diff, post_loop, ephemeral_glossary, blocker_lemmas = (
        _build_deterministic_five_zone_scaffolding(
            title=resolved_title,
            paragraphs=clean_paras,
            lang=lang,
            domain=domain,
            pool=pool,
            coverage=coverage_summary,
            previous_article=previous_cluster_article,
        )
    )

    t0_ai = time.monotonic()
    plan: _LLMArticleAnnotation | None = None
    ai_meta: BundleAIMeta | None = None
    llm_used_real = False

    if clean_paras and llm is not None and llm.is_available():
        candidate_lines = [
            f"- {c.lemma} (bucket={c.bucket}, tier={c.scaffold_tier}, gloss={c.zh_core_gloss or 'TBD'})"
            for c in pool.candidates
        ]

        # Parallel chunked annotation (<=4 paragraphs per chunk, 60s timeout & isolated fallback per chunk)
        chunks: list[tuple[int, list[str]]] = [
            (start, clean_paras[start : start + CHUNK_SIZE_PARAGRAPHS])
            for start in range(0, len(clean_paras), CHUNK_SIZE_PARAGRAPHS)
        ]

        async def _annotate_chunk(
            chunk_start: int, chunk_paras: list[str]
        ) -> tuple[_LLMArticleAnnotation | None, Any | None]:
            numbered_paras = "\n".join(
                f"[p{chunk_start + offset + 1}] {para}"
                for offset, para in enumerate(chunk_paras)
            )
            prompt = (
                f"Annotate this {lang} {domain} article chunk (paragraphs p{chunk_start + 1}..p{chunk_start + len(chunk_paras)}).\n"
                f"Title: {resolved_title}\n"
                f"Estimated coverage: {coverage_summary.estimatedCoveragePct}% ({coverage_summary.difficultyBand}).\n"
                f"Word count: {pool.word_count}. Strict ceiling: <= {MAX_BUDGET_PER_1K} targets per 1,000 words "
                f"and <= {MAX_TARGETS_PER_PARAGRAPH} targets per paragraph.\n"
                f"Candidate pool (<=35, NEVER pick outside this pool or Tier 3):\n"
                + "\n".join(candidate_lines)
                + f"\n\nParagraphs:\n{numbered_paras}"
            )
            sys_inst = (
                "You are an SLA annotator. Return JSON matching _LLMArticleAnnotation "
                "with concise Chinese thesis, causalChain, authentic sentence zhTranslation, "
                "optional plainL2Paraphrase for dense sentences, rhetoricRole, hedgingNoteZh, xray ranges, "
                "and selectedTargets from the candidate pool (with triageRole and leak-free inferHint for SELF_INFER)."
            )
            try:
                if hasattr(llm, "generate_structured_with_meta"):
                    res_val, meta_obj = await asyncio.wait_for(
                        llm.generate_structured_with_meta(
                            prompt,
                            _LLMArticleAnnotation,
                            purpose="batch",
                            system_instruction=sys_inst,
                        ),
                        timeout=CHUNK_TIMEOUT_SEC,
                    )
                    return res_val, meta_obj
                res_val = await asyncio.wait_for(
                    llm.generate_structured(
                        prompt,
                        _LLMArticleAnnotation,
                        system_instruction=sys_inst,
                    ),
                    timeout=CHUNK_TIMEOUT_SEC,
                )
                return res_val, None
            except Exception:
                return None, None

        chunk_results = await asyncio.gather(
            *(_annotate_chunk(st, cp) for st, cp in chunks)
        )
        merged_paras: list[_LLMParagraphPlan] = []
        merged_thesis = ""
        merged_chain: list[str] = []
        last_meta: Any | None = None
        any_chunk_failed = False

        for (chunk_start, chunk_paras), (chunk_plan, chunk_meta) in zip(chunks, chunk_results):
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
                # Isolated per-chunk deterministic fallback (never wipes successful chunks!)
                fallback_chunk = _build_offline_annotation(
                    title=resolved_title,
                    paragraphs=chunk_paras,
                    lang=lang,
                    domain=domain,
                    pool=pool,
                    folded_by_para={
                        k - chunk_start: v
                        for k, v in folded_by_para.items()
                        if chunk_start <= k < chunk_start + len(chunk_paras)
                    },
                    blocker_lemmas=blocker_lemmas,
                    bridge_map=bridge_map,
                )
                for local_idx, fp in enumerate(fallback_chunk.paragraphs):
                    real_pid = f"p{chunk_start + local_idx + 1}"
                    fixed_sents = [
                        s.model_copy(update={"sid": f"{real_pid}_s{s_i + 1}"})
                        for s_i, s in enumerate(fp.sentences)
                    ]
                    merged_paras.append(
                        fp.model_copy(update={"pid": real_pid, "sentences": fixed_sents})
                    )

        if llm_used_real:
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
            paragraphs=clean_paras,
            lang=lang,
            domain=domain,
            pool=pool,
            folded_by_para=folded_by_para,
            blocker_lemmas=blocker_lemmas,
            bridge_map=bridge_map,
        )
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

    for p_idx, para_text in enumerate(clean_paras):
        pid = f"p{p_idx + 1}"
        p_plan = plan_by_pid.get(pid)
        sent_texts = split_into_sentences(para_text, lang)
        sent_plan_by_sid = (
            {s.sid: s for s in p_plan.sentences} if p_plan is not None else {}
        )

        study_sentences: list[StudySentence] = []
        for s_idx, raw_sent in enumerate(sent_texts):
            sid = f"{pid}_s{s_idx + 1}"
            s_plan = sent_plan_by_sid.get(sid)
            if s_plan is None and p_plan is not None and s_idx < len(p_plan.sentences):
                s_plan = p_plan.sentences[s_idx]

            morph_raw, kana, phonemes = build_ja_de_morphology(
                raw_sent,
                lang,
                unlocked_kana=unlocked_kana,
                ledger_map=pool.ledger_map,
                render_mode=resolved_render_mode,
            )
            all_activated_kana.extend(kana)
            all_activated_phonemes.extend(phonemes)

            clean_xray, clean_morph = validate_and_clamp_xray(
                s_plan.xray if s_plan is not None else None,
                raw_sent,
                morph_raw,
            )

            raw_targets: list[StudyTarget] = []
            if s_plan is not None:
                for choice in s_plan.selectedTargets:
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
                    gloss_hint = (
                        (choice.inlineGloss or "").strip()
                        or (
                            row_tuple[0].zh_core_gloss.strip()
                            if row_tuple and row_tuple[0].zh_core_gloss
                            else ""
                        )
                        or clean_lemma
                    )
                    gloss = gloss_hint if tier == 0 else ""

                    # Deterministic DB-driven triage role override (never relies purely on LLM guess!)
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
                            inlineGloss=gloss,
                            mcqChoices=_normalize_mcq_choices(tier, choice.mcqChoices, gloss_hint),
                            etymologyOrTransfer=choice.etymologyOrTransfer,
                            falseFriendNote=choice.falseFriendNote,
                            triageRole=resolved_role,
                            inferHint=clean_hint,
                            polysemyWarning=choice.polysemyWarning,
                        )
                    )

            a_start, a_end = timings_map.get(sid, (0.0, 0.0))
            zh_trans = (
                s_plan.zhTranslation.strip()
                if s_plan is not None and s_plan.zhTranslation and s_plan.zhTranslation.strip()
                else ""
            )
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
                )
            )

        p_start = study_sentences[0].audioStartSec if study_sentences else 0.0
        p_end = study_sentences[-1].audioEndSec if study_sentences else 0.0
        is_folded = bool(
            (p_idx in folded_by_para)
            or (p_plan is not None and p_plan.isFoldedL1Concept)
        )
        folded_summary = folded_by_para.get(p_idx) or (
            p_plan.foldedSummaryZh if p_plan is not None and is_folded else None
        )
        raw_paragraphs.append(
            StudyParagraph(
                pid=pid,
                isFoldedL1Concept=is_folded,
                foldedSummaryZh=folded_summary,
                audioStartSec=p_start,
                audioEndSec=max(p_start, p_end),
                sentences=study_sentences,
                inlineAssets=list(assets_map.get(p_idx, [])),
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

    if db is not None and (all_activated_kana or all_activated_phonemes):
        db.update_lang_profile(
            user_id,
            unlocked_kana=list(dict.fromkeys(all_activated_kana)) or None,
            unlocked_phonemes=list(dict.fromkeys(all_activated_phonemes)) or None,
        )

    resolved_core_thesis = (plan.coreThesis or "").strip() or resolved_title
    resolved_causal_chain = [
        c.strip() for c in (plan.causalChain or []) if c and c.strip()
    ] or [f"{resolved_title} 核心因果推导"]
    bundle = StudyBundle(
        bundleVersion="1.0",
        articleId=aid,
        lang=lang,
        renderMode=resolved_render_mode,
        domain=domain,
        title=resolved_title,
        sourceMeta=SourceMeta(
            publisher=(publisher or "").strip() or "Unknown Source",
            publishedAt=pub_dt,
            originalUrl=original_url,
            hasLocalPdf=has_local_pdf,
        ),
        executivePulse=ExecutivePulse(
            coreThesis=resolved_core_thesis,
            causalChain=resolved_causal_chain,
            knownConceptsFolded=known_folded,
        ),
        audioTrack=audio_track,
        paragraphs=budgeted_paragraphs,
        triLingualRelayAttach=tri_lingual_relay,
        aiMeta=ai_meta,
        preReadingPrimer=primer if clean_paras else None,
        continuityDiff=continuity_diff,
        postReadingLoop=post_loop if clean_paras else None,
        ephemeralGlossary=ephemeral_glossary or None,
        coverageSummary=coverage_summary if clean_paras else None,
    )
    return StudyBundle.model_validate(bundle.model_dump(mode="json", by_alias=True))


async def translate_sentence_realtime(
    raw_text: str,
    *,
    lang: CoreLang = "en",
    mode: str = "fast",
    llm: LLMProvider | None = None,
) -> tuple[str, str | None, TranslationStatus, dict[str, Any]]:
    """On-demand authentic sentence translation + optional plain L2 paraphrase (fast/deep)."""
    text = raw_text.strip()
    if llm is not None and llm.is_available():
        purpose = "deep" if mode == "deep" else "fast"
        prompt = (
            f"Translate this {lang} sentence into natural, accurate Chinese and also provide "
            f"an optional simpler {lang} plainL2Paraphrase.\nSentence: {text}"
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


__all__ = [
    "COMMUTE_MORNING_MAX_TARGETS",
    "CandidateItem",
    "CandidatePoolResult",
    "DEFAULT_BUDGET_PER_1K",
    "DE_STANDARD_PHONEMES",
    "FALSE_FRIENDS_DE",
    "FALSE_FRIENDS_JA",
    "MAX_BUDGET_PER_1K",
    "MAX_CANDIDATE_POOL",
    "MAX_TARGETS_PER_PARAGRAPH",
    "MIN_BUDGET_PER_1K",
    "annotate_article",
    "build_deterministic_xray",
    "build_ja_de_morphology",
    "build_ledger_lookup",
    "build_trilingual_relay_attach",
    "compute_article_target_ceiling",
    "count_words_for_budget",
    "detect_folded_concepts",
    "enforce_attention_budget",
    "select_candidate_pool",
    "select_candidates_from_tokens",
    "split_into_sentences",
    "translate_sentence_realtime",
    "validate_and_clamp_xray",
]
