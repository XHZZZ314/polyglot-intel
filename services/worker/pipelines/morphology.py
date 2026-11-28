"""Pure-CPU Japanese (fugashi/unidic-lite) and German (simplemma + Satzklammer) morphology (M2)."""

from __future__ import annotations

from dataclasses import dataclass
import re
import threading
from typing import Any

from schemas import BunsetsuToken, CompoundSplit, LexicalLedgerRow, SatzklammerArc

try:
    import fugashi
except ImportError:  # pragma: no cover
    fugashi = None  # type: ignore[assignment]

try:
    import simplemma
except ImportError:  # pragma: no cover
    simplemma = None  # type: ignore[assignment]

_JA_KANJI_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf々]")
_JA_KANA_RE = re.compile(r"[\u3041-\u3096\u30a1-\u30f6]")
_JA_PUNCT_RE = re.compile(r"^[\s、。！？「」『』（）()【】・…―\-—,:;.\"\'0-9０-９]+$")
_DE_WORD_RE = re.compile(r"[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß-]{2,}")

_DE_AUX_AND_MODAL: frozenset[str] = frozenset(
    {
        "hat",
        "haben",
        "hätte",
        "hätten",
        "hatte",
        "hatten",
        "ist",
        "sind",
        "war",
        "waren",
        "wäre",
        "wären",
        "wird",
        "werden",
        "wurde",
        "wurden",
        "würde",
        "würden",
        "kann",
        "können",
        "konnte",
        "könnte",
        "muss",
        "müssen",
        "musste",
        "müsste",
        "soll",
        "sollen",
        "sollte",
        "will",
        "wollen",
        "wollte",
        "möchte",
        "möchten",
        "darf",
        "dürfen",
        "durfte",
        "dürfte",
        "lässt",
        "lassen",
    }
)

# High-frequency German separable verb prefixes (Trennbare Verben)
_DE_SEPARABLE_PREFIXES: frozenset[str] = frozenset(
    {
        "ab",
        "an",
        "auf",
        "aus",
        "bei",
        "dar",
        "durch",
        "ein",
        "fest",
        "fort",
        "her",
        "heraus",
        "herein",
        "hervor",
        "hin",
        "hinaus",
        "los",
        "mit",
        "nach",
        "nieder",
        "statt",
        "teil",
        "um",
        "vor",
        "voraus",
        "vorbei",
        "weg",
        "weiter",
        "wieder",
        "zu",
        "zurück",
        "zusammen",
    }
)

_DE_FINITE_VERBS_FOR_SVP: frozenset[str] = frozenset(
    {
        "kündigt",
        "kündigen",
        "kündigte",
        "setzt",
        "setzen",
        "setzte",
        "stellt",
        "stellen",
        "stellte",
        "baut",
        "bauen",
        "baute",
        "hebt",
        "heben",
        "hob",
        "zieht",
        "ziehen",
        "zog",
        "legt",
        "legen",
        "legte",
        "weist",
        "weisen",
        "wies",
        "nimmt",
        "nehmen",
        "nahm",
        "gibt",
        "geben",
        "gab",
        "geht",
        "gehen",
        "ging",
        "kommt",
        "kommen",
        "kam",
        "führt",
        "führen",
        "führte",
        "fährt",
        "fahren",
        "fuhr",
        "tritt",
        "treten",
        "trat",
        "schlägt",
        "schlagen",
        "schlug",
        "sieht",
        "sehen",
        "sah",
        "greift",
        "greifen",
        "griff",
        "bricht",
        "brechen",
        "brach",
        "steigt",
        "steigen",
        "stieg",
        "fällt",
        "fallen",
        "fiel",
        "hält",
        "halten",
        "hielt",
        "drückt",
        "drücken",
        "schließt",
        "schließen",
        "ruft",
        "rufen",
        "rief",
        "wirkt",
        "wirken",
        "passt",
        "passen",
    }
)

_DE_COMPOUND_STEMS: tuple[str, ...] = (
    "beschleunigungs",
    "wachstums",
    "bundesbank",
    "notenbank",
    "zentralbank",
    "wirtschafts",
    "haushalts",
    "arbeitsmarkt",
    "kapitalmarkt",
    "finanzmarkt",
    "anleihen",
    "anleihe",
    "leitzins",
    "zinswende",
    "zinssatz",
    "inflation",
    "teuerungs",
    "export",
    "import",
    "handels",
    "industrie",
    "energie",
    "sicherheits",
    "sicherheit",
    "verteidigungs",
    "außenpolitik",
    "innenpolitik",
    "finanz",
    "markt",
    "gesetz",
    "politik",
    "strategie",
    "entwicklung",
    "prognose",
    "renditen",
    "rendite",
    "schulden",
    "defizit",
    "konjunktur",
    "lieferketten",
    "halbleiter",
    "speicher",
    "bandbreite",
    "rechen",
    "leistung",
    "kapazitäten",
    "modell",
    "daten",
    "system",
    "architektur",
    "inferenz",
    "latenz",
    "bank",
    "zins",
    "wende",
    "preis",
    "druck",
    "risiko",
    "rate",
    "quote",
    "bilanz",
    "krise",
    "reform",
    "paket",
    "steuer",
    "subvention",
    "zoll",
)

_TAGGER_LOCK = threading.Lock()
_JA_TAGGER: Any | None = None
_JA_TAGGER_INIT = False

_SPACY_LOCK = threading.Lock()
_DE_SPACY_NLP: Any | None = None
_DE_SPACY_INIT = False


@dataclass(frozen=True)
class JaMorphToken:
    surface: str
    lemma: str
    reading_hira: str | None
    pos: str
    has_kanji: bool


def katakana_to_hiragana(text: str) -> str:
    """Convert Katakana characters (U+30A1..U+30F6) into Hiragana (U+3041..U+3096)."""
    out: list[str] = []
    for ch in text:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            out.append(chr(code - 0x60))
        else:
            out.append(ch)
    return "".join(out)


def get_ja_tagger() -> Any | None:
    """Thread-safe lazy singleton for fugashi Tagger (unidic-lite)."""
    global _JA_TAGGER, _JA_TAGGER_INIT
    if _JA_TAGGER_INIT:
        return _JA_TAGGER
    with _TAGGER_LOCK:
        if _JA_TAGGER_INIT:
            return _JA_TAGGER
        if fugashi is not None:
            try:
                _JA_TAGGER = fugashi.Tagger()
            except Exception:
                _JA_TAGGER = None
        _JA_TAGGER_INIT = True
    return _JA_TAGGER


def _get_optional_de_spacy() -> Any | None:
    """Optionally load spacy de_core_news_sm if installed on host (pure-CPU enhancement)."""
    global _DE_SPACY_NLP, _DE_SPACY_INIT
    if _DE_SPACY_INIT:
        return _DE_SPACY_NLP
    with _SPACY_LOCK:
        if _DE_SPACY_INIT:
            return _DE_SPACY_NLP
        try:
            import spacy  # type: ignore[import-not-found]

            _DE_SPACY_NLP = spacy.load("de_core_news_sm", disable=["ner"])
        except Exception:
            _DE_SPACY_NLP = None
        _DE_SPACY_INIT = True
    return _DE_SPACY_NLP


def morphology_capabilities() -> dict[str, str]:
    """Report active pure-CPU morphology backends for JA and DE."""
    ja_backend = "fugashi_unidic_lite" if get_ja_tagger() is not None else "regex_fallback"
    if _get_optional_de_spacy() is not None:
        de_backend = "spacy_de_core_news_sm"
    elif simplemma is not None:
        de_backend = "simplemma_rules"
    else:
        de_backend = "regex_fallback"
    return {"ja": ja_backend, "de": de_backend}


def tokenize_ja_morph(text: str) -> list[JaMorphToken]:
    """Tokenize Japanese text into morphological tokens with dictionary lemmas and hiragana readings."""
    if not text:
        return []
    tagger = get_ja_tagger()
    if tagger is None:
        chunks = [c for c in re.split(r"([、。！？\s]+)", text) if c]
        return [
            JaMorphToken(
                surface=c,
                lemma=c,
                reading_hira=None,
                pos="AUX" if _JA_PUNCT_RE.match(c) else "NOUN",
                has_kanji=bool(_JA_KANJI_RE.search(c)),
            )
            for c in chunks
        ]

    tokens: list[JaMorphToken] = []
    # Preserve exact original characters including whitespace
    cursor = 0
    for word in tagger(text):
        surface = word.surface
        if not surface:
            continue
        idx = text.find(surface, cursor)
        if idx > cursor:
            gap = text[cursor:idx]
            tokens.append(
                JaMorphToken(
                    surface=gap,
                    lemma=gap,
                    reading_hira=None,
                    pos="SPACE",
                    has_kanji=False,
                )
            )
            cursor = idx
        cursor += len(surface)

        feat = getattr(word, "feature", None)
        raw_lemma = getattr(feat, "lemma", None) or surface
        # UniDic sometimes stores lemma as "利上げ-liage" or "銀行-ぎんこう"
        if isinstance(raw_lemma, str) and "-" in raw_lemma:
            raw_lemma = raw_lemma.split("-", 1)[0]
        raw_kana = getattr(feat, "kana", None) or getattr(feat, "pron", None)
        reading_hira = (
            katakana_to_hiragana(str(raw_kana))
            if raw_kana and str(raw_kana) != "*"
            else None
        )
        pos1 = str(getattr(feat, "pos1", "") or "")
        has_kanji = bool(_JA_KANJI_RE.search(surface))
        tokens.append(
            JaMorphToken(
                surface=surface,
                lemma=str(raw_lemma),
                reading_hira=reading_hira if has_kanji else None,
                pos=pos1,
                has_kanji=has_kanji,
            )
        )

    if cursor < len(text):
        tail = text[cursor:]
        tokens.append(
            JaMorphToken(
                surface=tail,
                lemma=tail,
                reading_hira=None,
                pos="SPACE",
                has_kanji=bool(_JA_KANJI_RE.search(tail)),
            )
        )
    return tokens


def build_ja_bunsetsu_tokens(
    raw_text: str,
    *,
    unlocked_kana: set[str] | None = None,
    ledger_map: dict[str, tuple[LexicalLedgerRow, float]] | None = None,
) -> list[BunsetsuToken]:
    """Build Japanese BunsetsuToken list using fugashi + Satori compound furigana rule.

    Compound rule: a multi-character kanji compound hides furigana ONLY when the compound
    word itself (by surface or dictionary lemma) is mastered (scaffold_tier >= 1) in ledger_map.
    Pure kana / punctuation tokens always set hideFurigana=True with reading=None.
    """
    del unlocked_kana  # Kept in signature for compatibility with callers
    ledger = ledger_map or {}
    morph_tokens = tokenize_ja_morph(raw_text)
    out: list[BunsetsuToken] = []

    for tok in morph_tokens:
        if _JA_PUNCT_RE.match(tok.surface) or not tok.has_kanji:
            out.append(
                BunsetsuToken(
                    surface=tok.surface,
                    reading=None,
                    gloss=None,
                    hideFurigana=True,
                )
            )
            continue

        entry = ledger.get(tok.surface.lower()) or ledger.get(tok.lemma.lower())
        known_tier = entry[0].scaffold_tier if entry else 0
        # Satori compound rule: hide furigana only when the whole word/compound is mastered
        hide_furi = known_tier >= 1
        reading = tok.reading_hira if (not hide_furi and tok.reading_hira) else None
        out.append(
            BunsetsuToken(
                surface=tok.surface,
                reading=reading,
                gloss=entry[0].zh_core_gloss if entry else None,
                hideFurigana=hide_furi,
            )
        )
    return out


def lemmatize_de(word: str) -> str:
    """Lemmatize a German word using simplemma (pure-CPU) with lowercase fallback."""
    cleaned = word.strip()
    if not cleaned:
        return ""
    if simplemma is not None:
        try:
            lemma = simplemma.lemmatize(cleaned, lang="de")
            if lemma:
                return lemma.lower()
        except Exception:
            pass
    return cleaned.lower()


def detect_de_satzklammer(raw_text: str) -> tuple[SatzklammerArc | None, str]:
    """Detect German Satzklammer (aux/modal + verb-end OR V2 finite verb + separable prefix)."""
    nlp = _get_optional_de_spacy()
    if nlp is not None:
        try:
            doc = nlp(raw_text)
            for token in doc:
                if token.dep_ == "svp" and token.head is not None and token.idx > token.head.idx:
                    h = token.head
                    return (
                        SatzklammerArc(
                            auxRange=(h.idx, h.idx + len(h.text)),
                            verbEndRange=(token.idx, token.idx + len(token.text)),
                            label=f"{h.text} ... {token.text} (trennbar)",
                        ),
                        "spacy_de_core_news_sm",
                    )
            for token in doc:
                if token.pos_ == "AUX":
                    head = token.head
                    if head is not None and head.pos_ == "VERB" and head.idx > token.idx:
                        return (
                            SatzklammerArc(
                                auxRange=(token.idx, token.idx + len(token.text)),
                                verbEndRange=(head.idx, head.idx + len(head.text)),
                                label=f"{token.text} ... {head.text}",
                            ),
                            "spacy_de_core_news_sm",
                        )
        except Exception:
            pass

    words = list(re.finditer(r"[A-Za-zÄÖÜäöüß]+", raw_text))
    if len(words) < 3:
        return None, "simplemma_rules"

    # Rule 1: Auxiliary or modal verb -> sentence-final participle/infinitive
    last_word = words[-1]
    last_low = last_word.group(0).lower()
    for match in words[:-1]:
        w_low = match.group(0).lower()
        if w_low in _DE_AUX_AND_MODAL and last_word.start() > match.end():
            return (
                SatzklammerArc(
                    auxRange=(match.start(), match.end()),
                    verbEndRange=(last_word.start(), last_word.end()),
                    label=f"{match.group(0)} ... {last_word.group(0)}",
                ),
                "simplemma_rules",
            )

    # Rule 2: Separable verb (Trennbare Verben): finite verb in early clause + prefix at clause end
    if last_low in _DE_SEPARABLE_PREFIXES:
        for match in words[: min(5, len(words) - 1)]:
            w_low = match.group(0).lower()
            is_verb_candidate = w_low in _DE_FINITE_VERBS_FOR_SVP
            if not is_verb_candidate and simplemma is not None and len(w_low) >= 4:
                lemma = lemmatize_de(match.group(0))
                if lemma.endswith("en") and lemma != w_low:
                    is_verb_candidate = True
            if is_verb_candidate and last_word.start() > match.end():
                combined = f"{last_low}{lemmatize_de(match.group(0))}"
                return (
                    SatzklammerArc(
                        auxRange=(match.start(), match.end()),
                        verbEndRange=(last_word.start(), last_word.end()),
                        label=f"{match.group(0)} ... {last_word.group(0)} ({combined})",
                    ),
                    "simplemma_rules",
                )

    return None, "simplemma_rules"


def split_de_compounds(text: str, *, max_splits: int = 5) -> list[CompoundSplit]:
    """Split long German compound words into meaningful stems with Fugen-s handling."""
    splits: list[CompoundSplit] = []
    seen: set[str] = set()
    sorted_stems = sorted(_DE_COMPOUND_STEMS, key=len, reverse=True)

    for word in _DE_WORD_RE.findall(text):
        if len(word) < 11 or word.lower() in seen:
            continue
        low = word.lower()
        parts: list[str] = []
        cursor = 0

        if "-" in word:
            hyphen_parts = [p for p in word.split("-") if p]
            if len(hyphen_parts) >= 2:
                seen.add(low)
                splits.append(
                    CompoundSplit(
                        word=word,
                        parts=hyphen_parts,
                        meaningZh=f"{word} 复合词拆解",
                    )
                )
                continue

        while cursor < len(word):
            matched = False
            for stem in sorted_stems:
                if low.startswith(stem, cursor):
                    end = cursor + len(stem)
                    # Absorb linking Fugen-s / -n when followed by >= 4 remaining chars
                    if end < len(word) - 3 and low[end] in ("s", "n") and not stem.endswith(("s", "n")):
                        end += 1
                    parts.append(word[cursor:end])
                    cursor = end
                    matched = True
                    break
            if not matched:
                if not parts:
                    # Try suffix stem match from right side
                    right_hit = None
                    for stem in sorted_stems:
                        if len(stem) >= 4 and low.endswith(stem) and len(word) - len(stem) >= 4:
                            right_hit = len(word) - len(stem)
                            break
                    if right_hit is not None:
                        parts = [word[:right_hit], word[right_hit:]]
                    else:
                        mid = len(word) // 2
                        parts = [word[:mid], word[mid:]]
                else:
                    parts.append(word[cursor:])
                break

        cleaned_parts = [p for p in parts if len(p) >= 2]
        if len(cleaned_parts) >= 2:
            seen.add(low)
            splits.append(
                CompoundSplit(
                    word=word,
                    parts=cleaned_parts,
                    meaningZh=f"{word} 复合词拆解",
                )
            )
            if len(splits) >= max_splits:
                break

    return splits


__all__ = [
    "JaMorphToken",
    "build_ja_bunsetsu_tokens",
    "detect_de_satzklammer",
    "get_ja_tagger",
    "katakana_to_hiragana",
    "lemmatize_de",
    "morphology_capabilities",
    "split_de_compounds",
    "tokenize_ja_morph",
]
