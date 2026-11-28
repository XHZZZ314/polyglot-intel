"""Pure-CPU 0-Token offline dictionary, multi-lingual tokenizer & morphology engine (EN/JA/DE).

Backed by optional local SQLite dictionaries under `.local_data/dicts/` (or `YUDU_DICT_DIR`):
- `en.sqlite`: ECDICT entries + deterministic `lemma_map` expanded from `exchange`
- `ja.sqlite`: Kaikki zh-wiktionary + JMdict fallback entries
- `de.sqlite`: Kaikki de/zh-wiktionary entries with gender/plural/IPA

Always degrades gracefully when SQLite files have not been downloaded yet: never crashes,
exposes `dict_available` metadata, and falls back to pure-CPU `fugashi`, `simplemma`,
curated irregular/invariant tables, and curated German compound stems.
"""

from __future__ import annotations

from collections import OrderedDict
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
from typing import Any, Literal, Sequence

try:
    import simplemma
except ImportError:  # pragma: no cover
    simplemma = None  # type: ignore[assignment]

from pipelines.coverage_baseline import get_lemma_frequency_rank
from pipelines.morphology import get_ja_tagger, katakana_to_hiragana

CoreLang = Literal["en", "ja", "de"]

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DICT_DIR = REPO_ROOT / ".local_data" / "dicts"
DICT_DIR_ENV_VAR = "YUDU_DICT_DIR"

_SUPPORTED_LANGS: tuple[CoreLang, ...] = ("en", "ja", "de")

_JA_KANJI_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf々]")
_JA_HIRA_ONLY_RE = re.compile(r"^[\u3041-\u3096ー]+$")
_JA_PUNCT_ONLY_RE = re.compile(r"^[\s、。！？「」『』（）()【】・…―\-—,:;.\"\'％%$¥€£/\\@#&*+~`^|<>=_]+$")
_JA_FALLBACK_SPLIT_RE = re.compile(
    r"[\u4e00-\u9fff\u3400-\u4dbf々]+|[\u30a1-\u30f6ー]+|[\u3041-\u3096]+|"
    r"[A-Za-z]+(?:['’-][A-Za-z]+)*|\d+(?:[.,]\d+)*%?|[^\s\w]+",
    re.UNICODE,
)

_LATIN_TOKEN_SCAN_RE = re.compile(
    r"\d+(?:[.,]\d+)*%?|"
    r"[A-Za-zÄÖÜäöüß]+(?:['’-][A-Za-zÄÖÜäöüß]+)*|"
    r"[^\sA-Za-zÄÖÜäöüß0-9]+",
    re.UNICODE,
)
_NUMBER_TOKEN_RE = re.compile(r"^\d+(?:[.,]\d+)*%?$")
_PUNCT_ONLY_RE = re.compile(r"^[^\w]+$", re.UNICODE)
_DE_ALPHA_RE = re.compile(r"^[A-Za-zÄÖÜäöüß-]+$")

_EN_STOPWORDS: frozenset[str] = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
        "can", "could", "did", "do", "does", "for", "from", "had", "has", "have",
        "he", "her", "hers", "him", "his", "if", "in", "into", "is", "it", "its",
        "may", "me", "might", "more", "most", "must", "my", "no", "nor", "not",
        "of", "on", "only", "or", "our", "out", "over", "shall", "she", "should",
        "so", "some", "such", "than", "that", "the", "their", "them", "then",
        "there", "these", "they", "this", "those", "through", "to", "too", "under",
        "up", "us", "very", "was", "we", "were", "what", "when", "where", "which",
        "while", "who", "whom", "why", "will", "with", "would", "you", "your",
    }
)

_DE_STOPWORDS: frozenset[str] = frozenset(
    {
        "aber", "alle", "als", "also", "am", "an", "auch", "auf", "aus", "bei",
        "beim", "bin", "bis", "bist", "da", "damit", "dann", "darum", "das",
        "dass", "daß", "dein", "dem", "den", "denn", "der", "des", "dessen",
        "dich", "die", "dies", "diese", "diesem", "diesen", "dieser", "dieses",
        "dir", "doch", "dort", "du", "durch", "ein", "eine", "einem", "einen",
        "einer", "eines", "er", "es", "euch", "euer", "für", "gegen", "hab",
        "habe", "haben", "hat", "hatte", "hatten", "hier", "hin", "hinter", "ich",
        "ihm", "ihn", "ihnen", "ihr", "ihre", "ihrem", "ihren", "ihrer", "im",
        "in", "ins", "ist", "ja", "jede", "jedem", "jeden", "jeder", "jedes",
        "jetzt", "kann", "kannst", "kein", "keine", "keinem", "keinen", "keiner",
        "können", "könnte", "man", "mehr", "mein", "mich", "mir", "mit", "muss",
        "müssen", "nach", "nicht", "nichts", "noch", "nun", "nur", "ob", "oder",
        "ohne", "sehr", "sein", "seine", "seinem", "seinen", "seiner", "seit",
        "sich", "sie", "sind", "so", "soll", "sollen", "sollte", "sondern",
        "sonst", "über", "um", "und", "uns", "unser", "unter", "viel", "vom",
        "von", "vor", "war", "waren", "warum", "was", "weg", "weil", "weiter",
        "welche", "welchem", "welchen", "welcher", "welches", "wenn", "wer",
        "werde", "werden", "wie", "wieder", "will", "wir", "wird", "wo", "wollen",
        "wollte", "würde", "würden", "zu", "zum", "zur", "zwar", "zwischen",
    }
)

# Safeguard table for EN irregular inflections & tricky words (especially where simplemma
# fails like gone->gan, or when en.sqlite has not yet been downloaded).
_EN_IRREGULAR_FALLBACK: dict[str, str] = {
    "am": "be",
    "is": "be",
    "are": "be",
    "was": "be",
    "were": "be",
    "been": "be",
    "being": "be",
    "went": "go",
    "gone": "go",
    "going": "go",
    "goes": "go",
    "had": "have",
    "has": "have",
    "having": "have",
    "rose": "rise",
    "risen": "rise",
    "rising": "rise",
    "rises": "rise",
    "pared": "pare",
    "paring": "pare",
    "pares": "pare",
    "mice": "mouse",
    "better": "good",
    "best": "good",
    "worse": "bad",
    "worst": "bad",
    "ran": "run",
    "running": "run",
    "brought": "bring",
    "thought": "think",
    "bought": "buy",
    "caught": "catch",
    "taught": "teach",
    "fought": "fight",
    "sought": "seek",
    "held": "hold",
    "led": "lead",
    "paid": "pay",
    "said": "say",
    "made": "make",
    "making": "make",
    "took": "take",
    "taken": "take",
    "taking": "take",
    "gave": "give",
    "given": "give",
    "giving": "give",
    "saw": "see",
    "seen": "see",
    "wrote": "write",
    "written": "write",
    "writing": "write",
    "drove": "drive",
    "driven": "drive",
    "driving": "drive",
    "fell": "fall",
    "fallen": "fall",
    "grew": "grow",
    "grown": "grow",
    "knew": "know",
    "known": "know",
    "shown": "show",
    "built": "build",
    "sent": "send",
    "spent": "spend",
    "kept": "keep",
    "felt": "feel",
    "left": "leave",
    "leaving": "leave",
    "meant": "mean",
    "met": "meet",
    "lost": "lose",
    "losing": "lose",
    "won": "win",
    "begun": "begin",
    "began": "begin",
    "broken": "break",
    "broke": "break",
    "chosen": "choose",
    "chose": "choose",
    "spoken": "speak",
    "spoke": "speak",
    "drawn": "draw",
    "drew": "draw",
    "flown": "fly",
    "flew": "fly",
    "thrown": "throw",
    "threw": "throw",
    "worn": "wear",
    "wore": "wear",
    "torn": "tear",
    "tore": "tear",
    "children": "child",
    "men": "man",
    "women": "woman",
    "feet": "foot",
    "teeth": "tooth",
    "geese": "goose",
    "bases": "basis",
    "crises": "crisis",
    "analyses": "analysis",
    "theses": "thesis",
    "hypotheses": "hypothesis",
    "indices": "index",
    "criteria": "criterion",
    "phenomena": "phenomenon",
}

_EN_INVARIANT_WORDS: frozenset[str] = frozenset(
    {
        "series",
        "basis",
        "crisis",
        "analysis",
        "thesis",
        "hypothesis",
        "species",
        "means",
        "news",
        "economics",
        "politics",
        "physics",
        "ethics",
        "status",
        "focus",
        "campus",
        "virus",
        "bonus",
        "consensus",
        "stimulus",
        "apparatus",
        "chaos",
        "ethos",
        "bias",
        "atlas",
        "lens",
        "business",
        "process",
        "progress",
        "access",
        "excess",
        "success",
        "address",
        "stress",
        "press",
        "congress",
        "data",
    }
)

# Bound derivational affixes / function tokens that must NOT act as standalone DP compound parts
_DE_DISALLOWED_COMPOUND_PARTS: frozenset[str] = frozenset(
    {
        "ung", "heit", "keit", "schaft", "lich", "isch", "tion", "ität",
        "bar", "sam", "los", "nis", "chen", "lein", "ment", "tät", "tur",
        "ver", "emp", "ent", "zer", "miss",
        "der", "die", "das", "den", "dem", "des", "ein", "eine", "und",
        "oder", "aber", "dass", "weil", "wenn", "sich", "sind", "wird",
        "kann", "muss", "soll", "hat", "ist", "war", "als", "wie", "nicht",
        "auch", "noch", "nur", "denn", "doch", "schon", "sehr", "mehr",
    }
)

_DE_FUGEN_ELEMENTS: tuple[str, ...] = ("es", "en", "er", "s", "n")

# Curated fallback DE stem table used ONLY when de.sqlite is unavailable.
# Maps lowercased stem -> (canonical_lemma, meaning_zh)
_DE_FALLBACK_STEMS: dict[str, tuple[str, str]] = {
    "wachstum": ("Wachstum", "增长"),
    "beschleunigung": ("Beschleunigung", "加速"),
    "gesetz": ("Gesetz", "法律"),
    "bund": ("Bund", "联邦"),
    "bank": ("Bank", "银行"),
    "note": ("Note", "钞票/票据"),
    "zentral": ("zentral", "中央"),
    "wirtschaft": ("Wirtschaft", "经济"),
    "haushalt": ("Haushalt", "预算/家庭"),
    "arbeit": ("Arbeit", "劳动/就业"),
    "markt": ("Markt", "市场"),
    "kapital": ("Kapital", "资本"),
    "finanz": ("Finanz", "金融/财政"),
    "anleihe": ("Anleihe", "债券"),
    "leit": ("Leit-", "基准/主导"),
    "zins": ("Zins", "利率/利息"),
    "wende": ("Wende", "转折/转向"),
    "satz": ("Satz", "比率/句子"),
    "inflation": ("Inflation", "通胀"),
    "teuerung": ("Teuerung", "物价上涨"),
    "export": ("Export", "出口"),
    "import": ("Import", "进口"),
    "handel": ("Handel", "贸易"),
    "industrie": ("Industrie", "工业/产业"),
    "energie": ("Energie", "能源"),
    "sicherheit": ("Sicherheit", "安全"),
    "verteidigung": ("Verteidigung", "国防/防御"),
    "politik": ("Politik", "政治/政策"),
    "außen": ("außen", "对外/外部"),
    "innen": ("innen", "对内/内部"),
    "staat": ("Staat", "国家"),
    "schuld": ("Schuld", "债务"),
    "defizit": ("Defizit", "赤字"),
    "rendite": ("Rendite", "收益率"),
    "konjunktur": ("Konjunktur", "经济景气"),
    "liefer": ("liefern", "供应/交付"),
    "kette": ("Kette", "链条"),
    "halb": ("halb", "半"),
    "leiter": ("Leiter", "导体/领导"),
    "speicher": ("Speicher", "存储/内存"),
    "band": ("Band", "带宽/带"),
    "breite": ("Breite", "宽度"),
    "rechen": ("rechnen", "计算"),
    "leistung": ("Leistung", "性能/产出"),
    "kapazität": ("Kapazität", "产能/容量"),
    "modell": ("Modell", "模型"),
    "daten": ("Daten", "数据"),
    "system": ("System", "系统"),
    "architektur": ("Architektur", "架构"),
    "inferenz": ("Inferenz", "推理"),
    "latenz": ("Latenz", "延迟"),
    "preis": ("Preis", "价格"),
    "druck": ("Druck", "压力"),
    "risiko": ("Risiko", "风险"),
    "rate": ("Rate", "比率"),
    "quote": ("Quote", "比例/配额"),
    "bilanz": ("Bilanz", "资产负债表"),
    "krise": ("Krise", "危机"),
    "reform": ("Reform", "改革"),
    "paket": ("Paket", "一揽子方案"),
    "steuer": ("Steuer", "税收"),
    "subvention": ("Subvention", "补贴"),
    "zoll": ("Zoll", "关税"),
    "strom": ("Strom", "电力/流"),
    "netz": ("Netz", "网络/电网"),
    "klima": ("Klima", "气候"),
    "wandel": ("Wandel", "变化"),
    "schutz": ("Schutz", "保护"),
    "recht": ("Recht", "法律/权利"),
    "entwicklung": ("Entwicklung", "发展"),
    "prognose": ("Prognose", "预测"),
    "strategie": ("Strategie", "战略"),
    "forschung": ("Forschung", "研究"),
    "bildung": ("Bildung", "教育"),
    "regierung": ("Regierung", "政府"),
    "vertrag": ("Vertrag", "条约/合同"),
    "änderung": ("Änderung", "变更/修正"),
    "überblick": ("Überblick", "概览"),
    "geschwindigkeit": ("Geschwindigkeit", "速度"),
    "begrenzung": ("Begrenzung", "限制"),
    "donau": ("Donau", "多瑙河"),
    "dampf": ("Dampf", "蒸汽"),
    "schiff": ("Schiff", "船"),
    "fahrt": ("Fahrt", "航行"),
    "kind": ("Kind", "儿童"),
    "garten": ("Garten", "花园"),
    "schule": ("Schule", "学校"),
    "buch": ("Buch", "书"),
    "sprache": ("Sprache", "语言"),
    "kurs": ("Kurs", "课程/汇率"),
    "haus": ("Haus", "房屋"),
    "auto": ("Auto", "汽车"),
    "bahn": ("Bahn", "道路/铁路"),
    "hof": ("Hof", "站/院"),
    "flug": ("Flug", "飞行"),
    "zeug": ("Zeug", "器具"),
    "hafen": ("Hafen", "港口"),
    "krank": ("krank", "疾病"),
    "versicherung": ("Versicherung", "保险"),
    "welt": ("Welt", "世界"),
    "wahl": ("Wahl", "选举"),
    "kampf": ("Kampf", "斗争/竞选"),
    "zeit": ("Zeit", "时间"),
    "raum": ("Raum", "空间"),
    "jahr": ("Jahr", "年"),
    "tag": ("Tag", "天/议会"),
    "amt": ("Amt", "局/机关"),
    "rat": ("Rat", "委员会"),
    "hand": ("Hand", "手"),
    "schuh": ("Schuh", "鞋"),
}

_JA_POS_MAP: dict[str, str] = {
    "名詞": "NOUN",
    "代名詞": "PRON",
    "動詞": "VERB",
    "形容詞": "ADJ",
    "形状詞": "ADJ",
    "連体詞": "DET",
    "副詞": "ADV",
    "接続詞": "CONJ",
    "感動詞": "INTJ",
    "助詞": "PART",
    "助動詞": "AUX",
    "接頭辞": "PREF",
    "接尾辞": "SUFF",
    "補助記号": "PUNCT",
    "記号": "SYM",
}

_JA_INFLECTIONAL_POS1: frozenset[str] = frozenset({"助動詞"})

_ECDICT_POS_MAP: dict[str, str] = {
    "n": "n",
    "v": "v",
    "a": "adj",
    "j": "adj",
    "r": "adv",
    "d": "adv",
    "p": "prep",
    "c": "conj",
    "i": "prep",
    "u": "intj",
    "m": "num",
    "t": "det",
}


def _normalize_lang(lang: str) -> str:
    return (lang or "").strip().lower()


def _parse_meanings_field(raw: str | None, *, max_items: int = 3) -> list[str]:
    """Decode JSON array or delimited gloss string into concise top 1..max_items meanings."""
    if not raw:
        return []
    text = raw.strip()
    if not text:
        return []

    candidates: list[str] = []
    if text.startswith("["):
        try:
            loaded = json.loads(text)
            if isinstance(loaded, list):
                candidates = [str(item).strip() for item in loaded if str(item).strip()]
        except Exception:
            candidates = []

    if not candidates:
        normalized = text.replace("\\n", "\n")
        lines = [line.strip() for line in normalized.splitlines() if line.strip()]
        # Prefer general lines over bracketed domain tags like [计], [医], [化]
        general_lines = [ln for ln in lines if not ln.startswith("[")]
        chosen_lines = general_lines or lines
        for line in chosen_lines:
            # Strip leading POS markers like "v. ", "n. ", "vt. ", "vi. ", "a. ", "adj. ", "adv. "
            cleaned_line = re.sub(
                r"^(?:n|v|vt|vi|a|adj|adv|prep|conj|pron|num|art|int|interj|aux)\.\s*",
                "",
                line,
                flags=re.IGNORECASE,
            ).strip()
            if not cleaned_line:
                continue
            # Split by semicolons or commas into concise chunks
            parts = re.split(r"[;；]+", cleaned_line)
            for part in parts:
                part = part.strip()
                if part:
                    candidates.append(part)

    out: list[str] = []
    seen: set[str] = set()
    for item in candidates:
        compact = re.sub(r"\s+", " ", item).strip(" ,，;；")
        if not compact:
            continue
        if len(compact) > 36:
            # Trim at nearest comma/clause separator if overly verbose
            sub = re.split(r"[,，(（]", compact, maxsplit=1)[0].strip()
            compact = sub if len(sub) >= 2 else (compact[:35].rstrip() + "…")
        key = compact.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(compact)
        if len(out) >= max_items:
            break
    return out


def _parse_ecdict_pos(pos_raw: str | None, translation_raw: str | None) -> str | None:
    """Extract concise dominant POS from ECDICT `pos` distribution (e.g. 'v:65/n:35') or translation."""
    if pos_raw and pos_raw.strip():
        best_tag: str | None = None
        best_weight = -1
        for piece in pos_raw.strip().split("/"):
            if ":" in piece:
                tag, weight_str = piece.split(":", 1)
                tag_clean = tag.strip().lower()
                try:
                    weight = int(weight_str.strip())
                except ValueError:
                    weight = 0
                if tag_clean and weight > best_weight:
                    best_weight = weight
                    best_tag = _ECDICT_POS_MAP.get(tag_clean, tag_clean)
            else:
                tag_clean = piece.strip().lower()
                if tag_clean and best_tag is None:
                    best_tag = _ECDICT_POS_MAP.get(tag_clean, tag_clean)
        if best_tag:
            return best_tag

    if translation_raw:
        first_line = translation_raw.replace("\\n", "\n").strip().splitlines()[0].strip()
        m = re.match(r"^(n|vt|vi|v|adj|adv|a|prep|conj|pron|num|art|int)\.", first_line, re.IGNORECASE)
        if m:
            tag = m.group(1).lower()
            if tag in ("vt", "vi"):
                return "v"
            if tag == "a":
                return "adj"
            return tag
    return None


def _format_ipa(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    if (cleaned.startswith("/") and cleaned.endswith("/")) or (
        cleaned.startswith("[") and cleaned.endswith("]")
    ):
        return cleaned
    return f"/{cleaned.strip('/')}/"


def _freq_band_from_rank(rank: int | None) -> str | None:
    if rank is None or rank <= 0:
        return None
    if rank <= 1000:
        return "top1k"
    if rank <= 3000:
        return "top3k"
    if rank <= 6000:
        return "top6k"
    if rank <= 15000:
        return "top15k"
    return "rare"


def _freq_band_en(
    lemma: str,
    *,
    collins: int | None = None,
    bnc: int | None = None,
    frq: int | None = None,
) -> str | None:
    ranks = [r for r in (frq, bnc) if isinstance(r, int) and r > 0]
    if ranks:
        return _freq_band_from_rank(min(ranks))
    if isinstance(collins, int) and collins > 0:
        if collins >= 5:
            return "top1k"
        if collins == 4:
            return "top3k"
        if collins == 3:
            return "top6k"
        if collins == 2:
            return "top15k"
        return "rare"
    return _freq_band_from_rank(get_lemma_frequency_rank(lemma, "en"))


def _extract_exchange_lemma_pointer(exchange: str | None) -> str | None:
    """Extract direct `0:<lemma>` base pointer from an ECDICT exchange string, if any."""
    if not exchange:
        return None
    for part in exchange.split("/"):
        if ":" not in part:
            continue
        code, val = part.split(":", 1)
        if code.strip() == "0":
            cleaned = val.strip().lower()
            if cleaned and " " not in cleaned:
                return cleaned
    return None


class LocalDictionaryStore:
    """Thread-safe pure-CPU local SQLite dictionary & morphology lookup engine."""

    def __init__(self, dict_dir: Path | str | None = None) -> None:
        if dict_dir is not None:
            resolved = Path(dict_dir)
        else:
            env_dir = (os.environ.get(DICT_DIR_ENV_VAR) or "").strip()
            resolved = Path(env_dir) if env_dir else DEFAULT_DICT_DIR
        self._dict_dir = resolved
        self._lock = threading.RLock()
        self._conns: dict[str, sqlite3.Connection | None] = {}
        self._de_compound_cache: OrderedDict[str, list[dict[str, str]]] = OrderedDict()
        self._de_compound_cache_max = 1024

    @property
    def dict_dir(self) -> Path:
        return self._dict_dir

    def db_path(self, lang: str) -> Path:
        return self._dict_dir / f"{_normalize_lang(lang)}.sqlite"

    def has_dict(self, lang: str) -> bool:
        norm = _normalize_lang(lang)
        if norm not in _SUPPORTED_LANGS:
            return False
        return self._get_conn(norm) is not None

    def available_langs(self) -> dict[str, bool]:
        return {lang: self.has_dict(lang) for lang in _SUPPORTED_LANGS}

    @property
    def dict_available(self) -> bool:
        return any(self.has_dict(lang) for lang in _SUPPORTED_LANGS)

    def status_metadata(self, lang: str | None = None) -> dict[str, Any]:
        langs = self.available_langs()
        if lang is not None:
            norm = _normalize_lang(lang)
            avail = bool(langs.get(norm, False))
        else:
            avail = any(langs.values())
        return {
            "dict_available": avail,
            "dict_dir": str(self._dict_dir),
            "languages": langs,
        }

    def close(self) -> None:
        with self._lock:
            for conn in self._conns.values():
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
            self._conns.clear()
            self._de_compound_cache.clear()

    def __enter__(self) -> LocalDictionaryStore:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _get_conn(self, lang: str) -> sqlite3.Connection | None:
        norm = _normalize_lang(lang)
        if norm not in _SUPPORTED_LANGS:
            return None
        with self._lock:
            if norm in self._conns:
                return self._conns[norm]
            path = self.db_path(norm)
            if not path.is_file():
                self._conns[norm] = None
                return None
            try:
                conn = sqlite3.connect(str(path), check_same_thread=False)
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA query_only = ON")
                # Sanity check that `entries` table exists
                row = conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name='entries'"
                ).fetchone()
                if row is None:
                    conn.close()
                    self._conns[norm] = None
                    return None
                self._conns[norm] = conn
                return conn
            except Exception:
                self._conns[norm] = None
                return None

    # ------------------------------------------------------------------
    # 1. Lemmatization (EN / JA / DE)
    # ------------------------------------------------------------------

    def lemmatize_token(self, surface: str, lang: str) -> str:
        """Deterministically lemmatize a token for EN, JA, or DE using 0-Token CPU rules + SQLite."""
        cleaned = (surface or "").strip()
        if not cleaned:
            return ""
        norm = _normalize_lang(lang)
        if norm == "en":
            return self._lemmatize_en(cleaned)
        if norm == "ja":
            return self._lemmatize_ja(cleaned)
        if norm == "de":
            return self._lemmatize_de(cleaned)
        return cleaned.lower()

    def _lemmatize_en(self, surface: str) -> str:
        low = surface.strip().lower()
        if not low:
            return ""
        # Strip possessive 's / ’s on words > 3 chars
        if len(low) > 3 and (low.endswith("'s") or low.endswith("’s")):
            low = low[:-2]

        conn = self._get_conn("en")
        if conn is not None:
            with self._lock:
                # 1. Deterministic ECDICT lemma_map lookup first
                try:
                    row = conn.execute(
                        "SELECT lemma FROM lemma_map WHERE form = ?",
                        (low,),
                    ).fetchone()
                    if row is not None and row["lemma"]:
                        return str(row["lemma"]).lower()
                except sqlite3.OperationalError:
                    pass

                # 2. Check if already a canonical headword in `entries`
                entry_row = conn.execute(
                    "SELECT word, exchange FROM entries WHERE word = ?",
                    (low,),
                ).fetchone()
                if entry_row is not None:
                    direct_base = _extract_exchange_lemma_pointer(entry_row["exchange"])
                    if direct_base:
                        return direct_base
                    return str(entry_row["word"]).lower()

        # 3. Built-in irregular & invariant safeguard (also protects against simplemma quirks)
        if low in _EN_IRREGULAR_FALLBACK:
            return _EN_IRREGULAR_FALLBACK[low]
        if low in _EN_INVARIANT_WORDS:
            return low

        # 4. simplemma fallback
        if simplemma is not None:
            try:
                cand = simplemma.lemmatize(low, lang="en")
                if cand:
                    cand_low = cand.lower()
                    if conn is not None:
                        with self._lock:
                            hit = conn.execute(
                                "SELECT word FROM entries WHERE word = ?",
                                (cand_low,),
                            ).fetchone()
                            if hit is not None:
                                return str(hit["word"]).lower()
                    else:
                        return cand_low
            except Exception:
                pass

        return low

    def _lemmatize_ja(self, surface: str) -> str:
        cleaned = surface.strip()
        if not cleaned:
            return ""
        if _JA_PUNCT_ONLY_RE.match(cleaned):
            return cleaned

        # Check exact dictionary headword first (preserves multi-morpheme lexical entries like 日本銀行/政策金利)
        conn = self._get_conn("ja")
        if conn is not None:
            with self._lock:
                hit = conn.execute(
                    "SELECT lemma FROM entries WHERE lemma = ?",
                    (cleaned,),
                ).fetchone()
                if hit is not None:
                    return str(hit["lemma"])

        tagger = get_ja_tagger()
        if tagger is None:
            return cleaned

        try:
            words = list(tagger(cleaned))
        except Exception:
            return cleaned
        if not words:
            return cleaned

        def _extract_word_lemma(w: Any) -> tuple[str, str]:
            feat = getattr(w, "feature", None)
            raw_lemma = getattr(feat, "lemma", None)
            pos1 = str(getattr(feat, "pos1", "") or "")
            if not raw_lemma or str(raw_lemma) == "*":
                return w.surface, pos1
            lemma_str = str(raw_lemma)
            if "-" in lemma_str:
                lemma_str = lemma_str.split("-", 1)[0]
            return lemma_str or w.surface, pos1

        if len(words) == 1:
            lemma, pos1 = _extract_word_lemma(words[0])
            return cleaned if pos1 == "補助記号" else lemma

        # Multi-morpheme conjugated form (e.g., 引き上げた -> 引き上げ(動詞) + た(助動詞) -> 引き上げる)
        first_lemma, first_pos1 = _extract_word_lemma(words[0])
        tail_pos1s = [_extract_word_lemma(w)[1] for w in words[1:]]
        if first_pos1 in ("動詞", "形容詞", "形状詞") and all(
            p in _JA_INFLECTIONAL_POS1 or p == "助詞" for p in tail_pos1s
        ):
            return first_lemma

        # If trailing token(s) are auxiliaries attached to a verbal compound (e.g., 発表 + し + た)
        if tail_pos1s and all(p in ("助動詞", "助詞") for p in tail_pos1s[-1:]):
            content_parts: list[str] = []
            for idx, w in enumerate(words):
                w_lem, w_pos = _extract_word_lemma(w)
                if idx == len(words) - 1 and w_pos in _JA_INFLECTIONAL_POS1:
                    continue
                if w_pos in ("動詞", "形容詞") and idx == len(words) - 2 and words[-1] is not None:
                    content_parts.append(w_lem)
                else:
                    content_parts.append(w.surface)
            joined = "".join(content_parts)
            if joined:
                return joined

        return cleaned

    def _lookup_de_exact_lemma(self, conn: sqlite3.Connection, candidate: str) -> str | None:
        """Check if candidate exists in de.sqlite (umlaut-safe case check) and return canonical lemma."""
        if not candidate:
            return None
        forms: list[str] = []
        for f in (candidate, candidate.lower(), candidate.capitalize()):
            if f and f not in forms:
                forms.append(f)
        placeholders = ",".join("?" for _ in forms)
        with self._lock:
            rows = conn.execute(
                f"SELECT lemma FROM entries WHERE lemma IN ({placeholders})",
                forms,
            ).fetchall()
        if not rows:
            return None
        found = {str(r["lemma"]) for r in rows}
        for f in forms:
            if f in found:
                return f
        return str(rows[0]["lemma"])

    def _lemmatize_de(self, surface: str) -> str:
        cleaned = surface.strip()
        if not cleaned:
            return ""
        conn = self._get_conn("de")

        candidates: list[str] = []
        if simplemma is not None:
            for probe in (cleaned, cleaned.lower()):
                try:
                    lem = simplemma.lemmatize(probe, lang="de")
                    if lem and lem not in candidates:
                        candidates.append(lem)
                except Exception:
                    pass

        if conn is not None:
            # Verify simplemma candidate(s) against de.sqlite first
            for cand in candidates:
                verified = self._lookup_de_exact_lemma(conn, cand)
                if verified is not None:
                    return verified
            # Fallback: verify surface itself against de.sqlite (protects valid headwords from over-stripping)
            direct = self._lookup_de_exact_lemma(conn, cleaned)
            if direct is not None:
                return direct

        if candidates:
            return candidates[0]
        return cleaned.lower()

    # ------------------------------------------------------------------
    # 2. German Dynamic-Programming Compound Splitter
    # ------------------------------------------------------------------

    def _batch_lookup_de_stems(self, stems: set[str]) -> dict[str, tuple[str, str]]:
        """Batch-resolve lowercased candidate German stems to (canonical_lemma, meaning_zh)."""
        if not stems:
            return {}
        conn = self._get_conn("de")
        if conn is None:
            # Curated fallback table when de.sqlite is absent
            return {s: _DE_FALLBACK_STEMS[s] for s in stems if s in _DE_FALLBACK_STEMS}

        # Build capitalized + lowercased query variants (handles ÄÖÜ/äöü without SQLite ASCII-only lower())
        query_forms: set[str] = set()
        for s in stems:
            query_forms.add(s)
            query_forms.add(s.capitalize())

        form_list = list(query_forms)
        resolved: dict[str, tuple[str, str]] = {}
        # SQLite parameter limit safety: chunk at 400
        with self._lock:
            for offset in range(0, len(form_list), 400):
                chunk = form_list[offset : offset + 400]
                placeholders = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT lemma, pos, zh_meanings, en_meanings FROM entries WHERE lemma IN ({placeholders})",
                    chunk,
                ).fetchall()
                for row in rows:
                    canon = str(row["lemma"])
                    key = canon.lower()
                    meanings = _parse_meanings_field(row["zh_meanings"], max_items=1)
                    if not meanings:
                        meanings = _parse_meanings_field(row["en_meanings"], max_items=1)
                    meaning = meanings[0] if meanings else ""
                    # Prefer capitalized noun entry or entry with Chinese meaning if collision
                    prev = resolved.get(key)
                    if prev is None or (canon[0].isupper() and not prev[0][0].isupper()) or (
                        meaning and not prev[1]
                    ):
                        resolved[key] = (canon, meaning)
        return resolved

    def split_de_compound_dp(self, word: str) -> list[dict[str, str]]:
        """Split a German compound word via DP backed by `de.sqlite` (or curated fallback stems).

        Handles Fugenelemente (-s-, -es-, -n-, -en-, -er-) and returns real sub-word meanings:
        `[{"part": ..., "lemma": ..., "meaningZh": ...}]`.
        NEVER blindly splits unknown or non-compound words at `len // 2`.
        """
        cleaned = (word or "").strip().strip(".,!?;:\"'()[]{}„“‚‘—–")
        if not cleaned or len(cleaned) < 6 or not _DE_ALPHA_RE.match(cleaned):
            return []

        cache_key = cleaned
        with self._lock:
            cached = self._de_compound_cache.get(cache_key)
            if cached is not None:
                self._de_compound_cache.move_to_end(cache_key)
                return [dict(item) for item in cached]

        result = self._compute_de_compound_dp(cleaned)
        with self._lock:
            self._de_compound_cache[cache_key] = [dict(item) for item in result]
            if len(self._de_compound_cache) > self._de_compound_cache_max:
                self._de_compound_cache.popitem(last=False)
        return result

    def _compute_de_compound_dp(self, cleaned: str) -> list[dict[str, str]]:
        # Handle explicit hyphenated compounds (e.g., "EU-Zinspolitik", "KI-Modell")
        if "-" in cleaned:
            raw_parts = [p for p in cleaned.split("-") if p]
            if len(raw_parts) < 2 or any(len(p) < 2 for p in raw_parts):
                return []
            out: list[dict[str, str]] = []
            recognized = 0
            stems_to_check = {p.lower() for p in raw_parts}
            stem_map = self._batch_lookup_de_stems(stems_to_check)
            for p in raw_parts:
                sub_dp = self._compute_de_compound_dp(p) if len(p) >= 8 else []
                if sub_dp:
                    out.extend(sub_dp)
                    recognized += 1
                    continue
                hit = stem_map.get(p.lower())
                if hit is None:
                    lem = self._lemmatize_de(p)
                    hit = self._batch_lookup_de_stems({lem.lower()}).get(lem.lower())
                if hit is not None:
                    recognized += 1
                    out.append({"part": p, "lemma": hit[0], "meaningZh": hit[1]})
                else:
                    out.append({"part": p, "lemma": p, "meaningZh": ""})
            return out if recognized >= 1 else []

        low = cleaned.lower()
        n = len(low)
        if n > 64:
            return []

        min_stem = 3
        # Collect all candidate stems across substrings for a single batch SQLite lookup
        candidate_stems: set[str] = set()
        final_lem_map: dict[int, str] = {}
        for i in range(0, n - min_stem + 1):
            for j in range(i + min_stem, n + 1):
                if i == 0 and j == n:
                    continue  # Never treat whole word as a single trivial component
                sub = low[i:j]
                if sub not in _DE_DISALLOWED_COMPOUND_PARTS:
                    candidate_stems.add(sub)
                if j < n:
                    for fugen in _DE_FUGEN_ELEMENTS:
                        if sub.endswith(fugen) and len(sub) - len(fugen) >= min_stem:
                            base = sub[: -len(fugen)]
                            if base not in _DE_DISALLOWED_COMPOUND_PARTS:
                                candidate_stems.add(base)
                    # Optional -e elision (e.g., Schul- -> Schule, Sprach- -> Sprache)
                    if len(sub) >= 4 and not sub.endswith("e"):
                        candidate_stems.add(sub + "e")
                    # Optional verb stem (e.g., Liefer- -> liefern, Rechen- -> rechnen)
                    if len(sub) >= 4 and not sub.endswith("en"):
                        candidate_stems.add(sub + "en")
                        if sub.endswith("er") or sub.endswith("el"):
                            candidate_stems.add(sub + "n")

            # Also lemmatize suffix slices for inflected final heads (e.g., ...märkte -> Markt, ...anleihen -> Anleihe)
            if i >= min_stem and n - i >= min_stem:
                tail_surf = cleaned[i:n]
                tail_cap = tail_surf.capitalize()
                if simplemma is not None:
                    try:
                        lem = simplemma.lemmatize(tail_cap, lang="de")
                        if lem and lem.lower() != low[i:n] and len(lem) >= min_stem:
                            lem_low = lem.lower()
                            if lem_low not in _DE_DISALLOWED_COMPOUND_PARTS:
                                final_lem_map[i] = lem_low
                                candidate_stems.add(lem_low)
                    except Exception:
                        pass
                # Also strip common German plural endings on final head if simplemma missed or unavailable
                tail_low = low[i:n]
                for pl_suf, repl in (("en", ""), ("en", "e"), ("n", ""), ("e", ""), ("er", ""), ("s", "")):
                    if tail_low.endswith(pl_suf) and len(tail_low) - len(pl_suf) + len(repl) >= min_stem:
                        cand = tail_low[: -len(pl_suf)] + repl
                        if cand not in _DE_DISALLOWED_COMPOUND_PARTS:
                            candidate_stems.add(cand)

        vocab = self._batch_lookup_de_stems(candidate_stems)
        if not vocab:
            return []

        # Helper to resolve best match for slice [i:j]
        # Returns (score_delta, lemma, meaning_zh) or None
        def _match_slice(i: int, j: int) -> tuple[float, str, str] | None:
            sub = low[i:j]
            is_final = j == n
            if sub in _DE_DISALLOWED_COMPOUND_PARTS:
                return None

            best: tuple[float, str, str] | None = None

            def _consider(stem_key: str, penalty: float) -> None:
                nonlocal best
                if stem_key in _DE_DISALLOWED_COMPOUND_PARTS:
                    return
                hit = vocab.get(stem_key)
                if hit is None:
                    return
                canon, meaning = hit
                if not meaning:
                    return
                # Quadratic length reward favors longer genuine morphemes over tiny fragments
                score = float(len(stem_key) ** 2) - penalty
                if best is None or score > best[0]:
                    best = (score, canon, meaning)

            # 1. Exact stem match
            _consider(sub, 0.0)

            if not is_final:
                # 2. Fugenelemente: -s-, -es-, -n-, -en-, -er-
                for fugen in _DE_FUGEN_ELEMENTS:
                    if sub.endswith(fugen) and len(sub) - len(fugen) >= min_stem:
                        base = sub[: -len(fugen)]
                        # Slight penalty so exact non-Fugen stem wins if both exist
                        _consider(base, 1.5)
                # 3. Optional -e elision (Schul -> Schule)
                if len(sub) >= 4 and not sub.endswith("e"):
                    _consider(sub + "e", 4.5)
                # 4. Optional verb stem (Liefer -> liefern)
                if len(sub) >= 4 and not sub.endswith("en"):
                    _consider(sub + "en", 6.0)
                    if sub.endswith("er") or sub.endswith("el"):
                        _consider(sub + "n", 6.0)
            else:
                # Final component: check inflected/plural head resolution
                lem_low = final_lem_map.get(i)
                if lem_low:
                    _consider(lem_low, 1.0)
                for pl_suf, repl in (("en", ""), ("en", "e"), ("n", ""), ("e", ""), ("er", ""), ("s", "")):
                    if sub.endswith(pl_suf) and len(sub) - len(pl_suf) + len(repl) >= min_stem:
                        cand = sub[: -len(pl_suf)] + repl
                        _consider(cand, 2.0)

            return best

        # DP: dp[pos] = (best_score, list_of_parts) for prefix cleaned[:pos]
        # Note: require at least 2 segments at pos == n by forbidding direct (0 -> n) edge.
        dp: list[tuple[float, list[dict[str, str]]] | None] = [None] * (n + 1)
        dp[0] = (0.0, [])

        for i in range(0, n):
            state = dp[i]
            if state is None:
                continue
            cur_score, cur_parts = state
            for j in range(i + min_stem, n + 1):
                if i == 0 and j == n:
                    continue
                matched = _match_slice(i, j)
                if matched is None:
                    continue
                seg_score, lemma, meaning = matched
                # Split penalty discourages unnecessary over-segmentation
                split_penalty = 8.0 if cur_parts else 0.0
                cand_score = cur_score + seg_score - split_penalty
                prev = dp[j]
                if prev is None or cand_score > prev[0]:
                    dp[j] = (
                        cand_score,
                        cur_parts
                        + [
                            {
                                "part": cleaned[i:j],
                                "lemma": lemma,
                                "meaningZh": meaning,
                            }
                        ],
                    )

        final_state = dp[n]
        if final_state is None:
            return []
        parts = final_state[1]
        return parts if len(parts) >= 2 else []

    # ------------------------------------------------------------------
    # 3. Sentence Tokenization with Exact Span Alignment
    # ------------------------------------------------------------------

    def tokenize_sentence(self, text: str, lang: str) -> list[dict[str, Any]]:
        """Tokenize a sentence into compact SentenceToken dicts with exact text[start:end] == surface."""
        if not text:
            return []
        norm = _normalize_lang(lang)
        if norm == "ja":
            return self._tokenize_ja_sentence(text)
        return self._tokenize_latin_sentence(text, norm)

    def _tokenize_ja_sentence(self, text: str) -> list[dict[str, Any]]:
        tagger = get_ja_tagger()
        if tagger is None:
            tokens: list[dict[str, Any]] = []
            for m in _JA_FALLBACK_SPLIT_RE.finditer(text):
                surface = m.group(0)
                if not surface or surface.isspace():
                    continue
                is_punct = bool(_JA_PUNCT_ONLY_RE.match(surface))
                is_num = bool(_NUMBER_TOKEN_RE.match(surface))
                pos = "PUNCT" if is_punct else ("NUM" if is_num else "NOUN")
                tokens.append(
                    {
                        "surface": surface,
                        "lemma": surface,
                        "pos": pos,
                        "reading": None,
                        "start": m.start(),
                        "end": m.end(),
                        "isPunct": is_punct,
                    }
                )
            return tokens

        tokens = []
        cursor = 0
        for word in tagger(text):
            surface = word.surface
            if not surface or surface.isspace():
                continue
            idx = text.find(surface, cursor)
            if idx < 0:
                continue
            start = idx
            end = idx + len(surface)
            cursor = end

            feat = getattr(word, "feature", None)
            pos1 = str(getattr(feat, "pos1", "") or "")
            pos2 = str(getattr(feat, "pos2", "") or "")
            is_punct = pos1 == "補助記号" or bool(_JA_PUNCT_ONLY_RE.match(surface))
            is_num = pos2 == "数詞" or bool(_NUMBER_TOKEN_RE.match(surface))

            raw_lemma = getattr(feat, "lemma", None)
            if is_punct or is_num or not raw_lemma or str(raw_lemma) == "*":
                lemma = surface
            else:
                lemma_str = str(raw_lemma)
                lemma = lemma_str.split("-", 1)[0] if "-" in lemma_str else lemma_str
                if not lemma:
                    lemma = surface

            has_kanji = bool(_JA_KANJI_RE.search(surface))
            raw_kana = getattr(feat, "kana", None) or getattr(feat, "pron", None)
            reading: str | None = None
            if has_kanji and not is_punct:
                if raw_kana and str(raw_kana) != "*":
                    hira = katakana_to_hiragana(str(raw_kana))
                    if hira and hira != surface:
                        reading = hira
                if reading is None:
                    # Bonus fallback: check ja.sqlite reading
                    entry = self.lookup_base_entry(lemma, "ja")
                    if entry and entry.get("ipaOrReading"):
                        reading = str(entry["ipaOrReading"])

            if is_punct:
                pos: str | None = "PUNCT"
            elif is_num:
                pos = "NUM"
            else:
                pos = _JA_POS_MAP.get(pos1, pos1 or None)

            tokens.append(
                {
                    "surface": surface,
                    "lemma": lemma,
                    "pos": pos,
                    "reading": reading,
                    "start": start,
                    "end": end,
                    "isPunct": is_punct,
                }
            )
        return tokens

    def _tokenize_latin_sentence(self, text: str, lang: str) -> list[dict[str, Any]]:
        tokens: list[dict[str, Any]] = []
        for m in _LATIN_TOKEN_SCAN_RE.finditer(text):
            surface = m.group(0)
            if not surface or surface.isspace():
                continue
            start, end = m.start(), m.end()
            if _NUMBER_TOKEN_RE.match(surface):
                tokens.append(
                    {
                        "surface": surface,
                        "lemma": surface,
                        "pos": "NUM",
                        "reading": None,
                        "start": start,
                        "end": end,
                        "isPunct": False,
                    }
                )
                continue
            if _PUNCT_ONLY_RE.match(surface):
                tokens.append(
                    {
                        "surface": surface,
                        "lemma": surface,
                        "pos": "PUNCT",
                        "reading": None,
                        "start": start,
                        "end": end,
                        "isPunct": True,
                    }
                )
                continue

            lemma = self.lemmatize_token(surface, lang)
            pos = self._lookup_pos_fast(lemma, lang)
            tokens.append(
                {
                    "surface": surface,
                    "lemma": lemma,
                    "pos": pos,
                    "reading": None,
                    "start": start,
                    "end": end,
                    "isPunct": False,
                }
            )
        return tokens

    def _lookup_pos_fast(self, lemma: str, lang: str) -> str | None:
        conn = self._get_conn(lang)
        if conn is None or not lemma:
            return None
        with self._lock:
            if lang == "en":
                row = conn.execute(
                    "SELECT pos, translation FROM entries WHERE word = ?",
                    (lemma.lower(),),
                ).fetchone()
                if row is None:
                    return None
                return _parse_ecdict_pos(row["pos"], row["translation"])
            if lang == "de":
                forms = list(dict.fromkeys((lemma, lemma.capitalize(), lemma.lower())))
                placeholders = ",".join("?" for _ in forms)
                row = conn.execute(
                    f"SELECT pos FROM entries WHERE lemma IN ({placeholders}) LIMIT 1",
                    forms,
                ).fetchone()
                if row is None or not row["pos"]:
                    return None
                return str(row["pos"]).strip() or None
        return None

    # ------------------------------------------------------------------
    # 4. Base Dictionary Entry Lookup
    # ------------------------------------------------------------------

    def lookup_base_entry(self, surface_or_lemma: str, lang: str) -> dict[str, Any] | None:
        """Return a BaseLexiconEntry-compatible dict or None if unavailable/unfound."""
        cleaned = (surface_or_lemma or "").strip()
        if not cleaned:
            return None
        norm = _normalize_lang(lang)
        if norm == "en":
            return self._lookup_en_entry(cleaned)
        if norm == "ja":
            return self._lookup_ja_entry(cleaned)
        if norm == "de":
            return self._lookup_de_entry(cleaned)
        return None

    def _lookup_en_entry(self, surface_or_lemma: str) -> dict[str, Any] | None:
        conn = self._get_conn("en")
        if conn is None:
            return None
        lemma = self._lemmatize_en(surface_or_lemma)
        probes = list(dict.fromkeys((lemma, surface_or_lemma.strip().lower())))
        row: sqlite3.Row | None = None
        with self._lock:
            for probe in probes:
                if not probe:
                    continue
                hit = conn.execute(
                    "SELECT word, phonetic, pos, translation, definition, collins, bnc, frq "
                    "FROM entries WHERE word = ?",
                    (probe,),
                ).fetchone()
                if hit is not None:
                    row = hit
                    break
        if row is None:
            return None
        word = str(row["word"])
        meanings = _parse_meanings_field(row["translation"], max_items=3)
        if not meanings:
            meanings = _parse_meanings_field(row["definition"], max_items=3)
        return {
            "lemma": word,
            "pos": _parse_ecdict_pos(row["pos"], row["translation"]),
            "ipaOrReading": _format_ipa(row["phonetic"]),
            "genderOrPlural": None,
            "baseMeanings": meanings,
            "freqBand": _freq_band_en(
                word,
                collins=row["collins"],
                bnc=row["bnc"],
                frq=row["frq"],
            ),
        }

    def _lookup_ja_entry(self, surface_or_lemma: str) -> dict[str, Any] | None:
        conn = self._get_conn("ja")
        if conn is None:
            return None
        lemma = self._lemmatize_ja(surface_or_lemma)
        probes = list(dict.fromkeys((lemma, surface_or_lemma.strip())))
        row: sqlite3.Row | None = None
        with self._lock:
            for probe in probes:
                if not probe:
                    continue
                hit = conn.execute(
                    "SELECT lemma, reading, pos, zh_meanings, en_meanings, jlpt "
                    "FROM entries WHERE lemma = ?",
                    (probe,),
                ).fetchone()
                if hit is not None:
                    row = hit
                    break
            if row is None:
                # Fallback by reading (hiragana) for kana-only lookups
                hira_probe = katakana_to_hiragana(surface_or_lemma.strip())
                row = conn.execute(
                    "SELECT lemma, reading, pos, zh_meanings, en_meanings, jlpt "
                    "FROM entries WHERE reading = ? LIMIT 1",
                    (hira_probe,),
                ).fetchone()
        if row is None:
            return None
        entry_lemma = str(row["lemma"])
        meanings = _parse_meanings_field(row["zh_meanings"], max_items=3)
        if not meanings:
            meanings = _parse_meanings_field(row["en_meanings"], max_items=3)
        jlpt = (str(row["jlpt"]).strip() if row["jlpt"] else "") or None
        freq_band = jlpt or _freq_band_from_rank(get_lemma_frequency_rank(entry_lemma, "ja"))
        reading = (str(row["reading"]).strip() if row["reading"] else "") or None
        pos = (str(row["pos"]).strip() if row["pos"] else "") or None
        return {
            "lemma": entry_lemma,
            "pos": pos,
            "ipaOrReading": reading,
            "genderOrPlural": None,
            "baseMeanings": meanings,
            "freqBand": freq_band,
        }

    def _lookup_de_entry(self, surface_or_lemma: str) -> dict[str, Any] | None:
        conn = self._get_conn("de")
        if conn is None:
            return None
        lemma = self._lemmatize_de(surface_or_lemma)
        cleaned = surface_or_lemma.strip()
        probes = list(
            dict.fromkeys(
                (
                    lemma,
                    lemma.capitalize(),
                    lemma.lower(),
                    cleaned,
                    cleaned.capitalize(),
                    cleaned.lower(),
                )
            )
        )
        row: sqlite3.Row | None = None
        with self._lock:
            placeholders = ",".join("?" for _ in probes)
            rows = conn.execute(
                f"SELECT lemma, pos, gender_plural, ipa, zh_meanings, en_meanings "
                f"FROM entries WHERE lemma IN ({placeholders})",
                probes,
            ).fetchall()
            if rows:
                by_lemma = {str(r["lemma"]): r for r in rows}
                for p in probes:
                    if p in by_lemma:
                        row = by_lemma[p]
                        break
                if row is None:
                    row = rows[0]
        if row is None:
            return None
        entry_lemma = str(row["lemma"])
        meanings = _parse_meanings_field(row["zh_meanings"], max_items=3)
        if not meanings:
            meanings = _parse_meanings_field(row["en_meanings"], max_items=3)
        pos = (str(row["pos"]).strip() if row["pos"] else "") or None
        gender_plural = (str(row["gender_plural"]).strip() if row["gender_plural"] else "") or None
        freq_band = _freq_band_from_rank(get_lemma_frequency_rank(entry_lemma.lower(), "de"))
        return {
            "lemma": entry_lemma,
            "pos": pos,
            "ipaOrReading": _format_ipa(row["ipa"]),
            "genderOrPlural": gender_plural,
            "baseMeanings": meanings,
            "freqBand": freq_band,
        }

    # ------------------------------------------------------------------
    # 5. Per-Article Compact Lexicon Packaging
    # ------------------------------------------------------------------

    def build_article_lexicon(
        self,
        paragraphs: Sequence[str],
        lang: str,
        max_entries: int = 600,
    ) -> dict[str, dict[str, Any]]:
        """Extract unique content lemmas across paragraphs and build a compact articleLexicon."""
        norm = _normalize_lang(lang)
        if norm not in _SUPPORTED_LANGS or max_entries <= 0:
            return {}
        if not self.has_dict(norm):
            return {}

        ordered_lemmas: list[str] = []
        seen: set[str] = set()
        stopwords = _EN_STOPWORDS if norm == "en" else _DE_STOPWORDS

        for para in paragraphs:
            if not para or not para.strip():
                continue
            for tok in self.tokenize_sentence(para, norm):
                if tok["isPunct"] or tok["pos"] == "NUM":
                    continue
                lemma = str(tok["lemma"] or "").strip()
                if not lemma:
                    continue

                if norm == "ja":
                    if tok["pos"] in ("PART", "AUX", "PUNCT", "SYM"):
                        continue
                    if len(lemma) == 1 and _JA_HIRA_ONLY_RE.match(lemma):
                        continue
                    dedup_key = lemma
                else:
                    low = lemma.lower()
                    if len(low) <= 1 or low in stopwords:
                        continue
                    dedup_key = low

                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                ordered_lemmas.append(lemma)

        lexicon: dict[str, dict[str, Any]] = {}
        for lemma in ordered_lemmas:
            if len(lexicon) >= max_entries:
                break
            entry = self.lookup_base_entry(lemma, norm)
            if entry is None and norm == "de" and len(lemma) >= 8:
                # Synthesize compound entry from DP components when full compound isn't in de.sqlite
                parts = self.split_de_compound_dp(lemma)
                if len(parts) >= 2:
                    gloss_parts = [p["meaningZh"] for p in parts if p.get("meaningZh")]
                    if gloss_parts:
                        entry = {
                            "lemma": lemma,
                            "pos": "n" if lemma[0].isupper() else None,
                            "ipaOrReading": None,
                            "genderOrPlural": None,
                            "baseMeanings": [" + ".join(gloss_parts[:3])],
                            "freqBand": None,
                        }
            if entry is None or not entry.get("baseMeanings"):
                continue
            key = str(entry["lemma"])
            if key not in lexicon:
                lexicon[key] = entry

        return lexicon


# ---------------------------------------------------------------------------
# Cached Singleton & Module-Level Convenience Wrappers
# ---------------------------------------------------------------------------

_DEFAULT_STORE_LOCK = threading.Lock()
_DEFAULT_STORE: LocalDictionaryStore | None = None
_DEFAULT_STORE_DIR: str | None = None


def get_default_dictionary_store() -> LocalDictionaryStore:
    """Return cached singleton LocalDictionaryStore honoring `YUDU_DICT_DIR` or `.local_data/dicts`."""
    global _DEFAULT_STORE, _DEFAULT_STORE_DIR
    env_dir = (os.environ.get(DICT_DIR_ENV_VAR) or "").strip()
    target_key = env_dir or str(DEFAULT_DICT_DIR)
    with _DEFAULT_STORE_LOCK:
        if _DEFAULT_STORE is None or _DEFAULT_STORE_DIR != target_key:
            if _DEFAULT_STORE is not None:
                _DEFAULT_STORE.close()
            _DEFAULT_STORE = LocalDictionaryStore(target_key)
            _DEFAULT_STORE_DIR = target_key
        return _DEFAULT_STORE


def reset_default_dictionary_store() -> None:
    """Close and clear the cached singleton store (handy for isolated tests)."""
    global _DEFAULT_STORE, _DEFAULT_STORE_DIR
    with _DEFAULT_STORE_LOCK:
        if _DEFAULT_STORE is not None:
            _DEFAULT_STORE.close()
        _DEFAULT_STORE = None
        _DEFAULT_STORE_DIR = None


def lemmatize_token(
    surface: str,
    lang: str,
    *,
    store: LocalDictionaryStore | None = None,
) -> str:
    return (store or get_default_dictionary_store()).lemmatize_token(surface, lang)


def split_de_compound_dp(
    word: str,
    *,
    store: LocalDictionaryStore | None = None,
) -> list[dict[str, str]]:
    return (store or get_default_dictionary_store()).split_de_compound_dp(word)


def tokenize_sentence(
    text: str,
    lang: str,
    *,
    store: LocalDictionaryStore | None = None,
) -> list[dict[str, Any]]:
    return (store or get_default_dictionary_store()).tokenize_sentence(text, lang)


def lookup_base_entry(
    surface_or_lemma: str,
    lang: str,
    *,
    store: LocalDictionaryStore | None = None,
) -> dict[str, Any] | None:
    return (store or get_default_dictionary_store()).lookup_base_entry(surface_or_lemma, lang)


def build_article_lexicon(
    paragraphs: Sequence[str],
    lang: str,
    max_entries: int = 600,
    *,
    store: LocalDictionaryStore | None = None,
) -> dict[str, dict[str, Any]]:
    return (store or get_default_dictionary_store()).build_article_lexicon(
        paragraphs,
        lang,
        max_entries=max_entries,
    )


__all__ = [
    "DEFAULT_DICT_DIR",
    "DICT_DIR_ENV_VAR",
    "LocalDictionaryStore",
    "build_article_lexicon",
    "get_default_dictionary_store",
    "lemmatize_token",
    "lookup_base_entry",
    "reset_default_dictionary_store",
    "split_de_compound_dp",
    "tokenize_sentence",
]
