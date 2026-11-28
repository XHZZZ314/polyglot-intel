"""3-layer baseline vocabulary coverage estimator using aligned Top-6k frequency tables (M3)."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import gzip
import json
from pathlib import Path
import re
from typing import Any, Literal, Sequence

from pipelines.morphology import lemmatize_de, tokenize_ja_morph
from schemas import CoreLang, CoverageSummary, LangStage, LexicalLedgerRow

FREQ_DATA_DIR = Path(__file__).resolve().parents[1] / "data" / "freq"

# Baseline known-rank cutoffs by user stage & language
STAGE_RANK_CUTOFFS: dict[CoreLang, dict[LangStage, int]] = {
    "en": {"L0_ICEBREAK": 800, "L1_SKELETON": 3000, "L2_FULL": 6000},
    "ja": {"L0_ICEBREAK": 400, "L1_SKELETON": 1800, "L2_FULL": 4800},
    "de": {"L0_ICEBREAK": 400, "L1_SKELETON": 1800, "L2_FULL": 4800},
}

EXPLICIT_SAMPLE_THRESHOLD = 30

_EN_STOPWORDS: frozenset[str] = frozenset(
    {
        "the", "and", "for", "that", "with", "this", "from", "are", "was", "were",
        "been", "have", "has", "had", "not", "but", "what", "all", "when", "who",
        "which", "will", "more", "their", "there", "about", "into", "than", "other",
        "they", "them", "some", "could", "would", "should", "these", "those", "after",
        "over", "also", "such", "only", "most", "very", "just", "while", "where",
        "because", "between", "being", "under", "across", "through", "during", "before",
        "each", "of", "to", "in", "on", "at", "by", "as", "is", "it", "an", "or", "be",
        "we", "he", "she", "you", "its", "our", "his", "her", "can", "may", "do", "if",
    }
)
_DE_STOPWORDS: frozenset[str] = frozenset(
    {
        "der", "die", "das", "und", "den", "dem", "des", "ein", "eine", "einer", "eines",
        "einem", "einen", "mit", "für", "auf", "aus", "bei", "von", "vom", "zum", "zur",
        "über", "unter", "nach", "vor", "nicht", "auch", "noch", "sich", "sind", "wird",
        "werden", "wurde", "haben", "hat", "ist", "war", "als", "wie", "aber", "oder",
        "dass", "wenn", "weil", "durch", "gegen", "mehr", "kann", "muss", "soll", "im",
        "in", "am", "an", "zu", "es", "er", "sie", "wir", "ihr", "so", "da", "um",
    }
)
_LATIN_TOKEN_RE = re.compile(r"[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß'-]*")
_PROPER_ACRONYM_RE = re.compile(r"^[A-Z]{2,}$")
_JA_KANJI_OR_KATA_RE = re.compile(r"[\u4e00-\u9fff\u30a1-\u30f6]")

try:
    import simplemma
except ImportError:  # pragma: no cover
    simplemma = None  # type: ignore[assignment]


@lru_cache(maxsize=4)
def load_frequency_ranks(lang: CoreLang) -> dict[str, int]:
    """Load gzipped Top-6k lemma frequency ranks for en / ja / de."""
    path = FREQ_DATA_DIR / f"{lang}_top6k.json.gz"
    if not path.is_file():
        return {}
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        payload = json.load(fh)
    ranks = payload.get("ranks") if isinstance(payload, dict) else {}
    return {str(k): int(v) for k, v in ranks.items()} if isinstance(ranks, dict) else {}


def _lemmatize_en(word: str) -> str:
    low = word.lower()
    if simplemma is not None:
        try:
            lem = simplemma.lemmatize(low, lang="en")
            if lem:
                return lem.lower()
        except Exception:
            pass
    if len(low) > 4 and low.endswith("ies"):
        return low[:-3] + "y"
    if len(low) > 4 and low.endswith("ing"):
        return low[:-3]
    if len(low) > 4 and low.endswith("ed"):
        return low[:-2]
    if len(low) > 3 and low.endswith("s") and not low.endswith("ss"):
        return low[:-1]
    return low


def _is_probable_proper_noun(surface: str, *, is_sentence_start: bool, lang: CoreLang) -> bool:
    if _PROPER_ACRONYM_RE.match(surface):
        return True
    if lang == "en" and not is_sentence_start and surface[0].isupper() and not surface.isupper():
        return True
    return False


def _extract_content_lemmas(paragraphs: Sequence[str], lang: CoreLang) -> list[str]:
    """Extract normalized content lemmas excluding numbers, stopwords, and proper nouns."""
    lemmas: list[str] = []
    if lang == "ja":
        for para in paragraphs:
            for tok in tokenize_ja_morph(para):
                if not _JA_KANJI_OR_KATA_RE.search(tok.surface):
                    continue
                if tok.pos in ("補助記号", "助詞", "助動詞", "SPACE"):
                    continue
                if "固有名詞" in tok.pos:
                    continue
                if len(tok.surface) == 1 and not tok.has_kanji:
                    continue
                lemmas.append(tok.lemma or tok.surface)
        return lemmas

    stopwords = _EN_STOPWORDS if lang == "en" else _DE_STOPWORDS
    for para in paragraphs:
        # Split sentences loosely to identify mid-sentence proper nouns for EN
        sents = re.split(r"(?<=[.!?])\s+", para.strip())
        for sent in sents:
            for idx, match in enumerate(_LATIN_TOKEN_RE.finditer(sent)):
                surf = match.group(0)
                if len(surf) <= 2:
                    continue
                if _is_probable_proper_noun(surf, is_sentence_start=(idx == 0), lang=lang):
                    continue
                low = surf.lower()
                if low in stopwords:
                    continue
                lemma = _lemmatize_en(low) if lang == "en" else lemmatize_de(surf)
                if lemma in stopwords or len(lemma) <= 2:
                    continue
                lemmas.append(lemma)
    return lemmas


def classify_difficulty_band(
    coverage_pct: float,
) -> Literal["comfort", "i_plus_1", "stretch", "hardcore"]:
    if coverage_pct >= 98.0:
        return "comfort"
    if coverage_pct >= 95.0:
        return "i_plus_1"
    if coverage_pct >= 92.0:
        return "stretch"
    return "hardcore"


def estimate_article_coverage(
    paragraphs: Sequence[str],
    *,
    lang: CoreLang,
    stage: LangStage = "L1_SKELETON",
    lexical_entries: Sequence[LexicalLedgerRow] = (),
) -> CoverageSummary:
    """Compute honest 3-layer baseline vocabulary coverage for an article."""
    ranks = load_frequency_ranks(lang)
    cutoff = STAGE_RANK_CUTOFFS.get(lang, {}).get(stage, 3000)

    lang_rows = [r for r in lexical_entries if r.lang == lang]
    explicit_sample_size = sum(
        1 for r in lang_rows if (r.explicit_reps > 0 or r.lapses > 0 or r.scaffold_tier >= 2)
    )
    coverage_is_estimated = explicit_sample_size < EXPLICIT_SAMPLE_THRESHOLD

    known_override: set[str] = set()
    unknown_override: set[str] = set()
    for row in lang_rows:
        keys = [row.lemma.strip().lower(), *(sf.strip().lower() for sf in row.surface_forms)]
        if row.scaffold_tier >= 2:
            known_override.update(k for k in keys if k)
        elif row.scaffold_tier == 0 and (row.lapses > 0 or row.explicit_reps > 0):
            unknown_override.update(k for k in keys if k)

    content_lemmas = _extract_content_lemmas(paragraphs, lang)
    if not content_lemmas:
        return CoverageSummary(
            estimatedCoveragePct=98.0,
            coverageIsEstimated=coverage_is_estimated,
            explicitSampleSize=explicit_sample_size,
            difficultyBand="comfort",
            unknownTokenCount=0,
            totalContentTokens=0,
        )

    unknown_count = 0
    for lemma in content_lemmas:
        key = lemma if lang == "ja" else lemma.lower()
        key_low = key.lower()
        if key_low in known_override:
            continue
        if key_low in unknown_override:
            unknown_count += 1
            continue
        rank = ranks.get(key) or ranks.get(key_low)
        if rank is not None and rank <= cutoff:
            continue
        unknown_count += 1

    total = len(content_lemmas)
    known_ratio = max(0.0, min(1.0, (total - unknown_count) / total))
    # Include function-word / punctuation proportion (~42% of running text) to reflect true running-word coverage (Nation 2006)
    running_coverage_pct = round(min(99.8, (0.42 + 0.58 * known_ratio) * 100.0), 1)
    return CoverageSummary(
        estimatedCoveragePct=running_coverage_pct,
        coverageIsEstimated=coverage_is_estimated,
        explicitSampleSize=explicit_sample_size,
        difficultyBand=classify_difficulty_band(running_coverage_pct),
        unknownTokenCount=unknown_count,
        totalContentTokens=total,
    )


def get_lemma_frequency_rank(lemma: str, lang: CoreLang) -> int | None:
    ranks = load_frequency_ranks(lang)
    key = lemma.strip()
    if lang != "ja":
        key = key.lower()
    return ranks.get(key)


__all__ = [
    "EXPLICIT_SAMPLE_THRESHOLD",
    "STAGE_RANK_CUTOFFS",
    "classify_difficulty_band",
    "estimate_article_coverage",
    "get_lemma_frequency_rank",
    "load_frequency_ranks",
]
