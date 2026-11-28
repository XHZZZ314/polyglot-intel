"""CLI builder for PC-side 0-Token offline SQLite dictionaries (EN / JA / DE).

Builds indexed SQLite databases into `.local_data/dicts/`:
- `en.sqlite`: ECDICT (MIT) `entries` + deterministic `lemma_map` expanded from `exchange`
- `ja.sqlite`: Kaikki zh-wiktionary JA JSONL + JMdict XML fallback for English meanings
- `de.sqlite`: Kaikki de/zh-wiktionary DE JSONL with gender/plural/IPA + ZH/EN meanings

Usage examples:
    python scripts/build-local-dicts.py --langs en,ja,de --out-dir .local_data/dicts
    python scripts/build-local-dicts.py --langs en --en-edition mini --verify
    python scripts/build-local-dicts.py --build-test-fixtures /tmp/dict_fixtures --verify
"""

from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import gzip
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
from typing import Any, Iterable, Sequence
import xml.etree.ElementTree as ET
import zipfile

import httpx

REPO_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = REPO_ROOT / "services" / "worker"
DEFAULT_OUT_DIR = REPO_ROOT / ".local_data" / "dicts"

# Official open-license dictionary source URLs (with ordered fallbacks)
ECDICT_FULL_URLS: tuple[str, ...] = (
    "https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv",
)
ECDICT_MINI_URLS: tuple[str, ...] = (
    "https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.mini.csv",
)

# Compact per-language zh-wiktionary Kaikki splits (Simplified + Traditional headings)
# Order Simplified first so Simplified Chinese glosses are preferred when merging.
KAIKKI_ZH_JA_URL_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "zh-ja-simp.jsonl.gz",
        ("https://kaikki.org/zhwiktionary/%E6%97%A5%E8%AF%AD/kaikki.org-dictionary-%E6%97%A5%E8%AF%AD.jsonl.gz",),
    ),
    (
        "zh-ja-trad.jsonl.gz",
        ("https://kaikki.org/zhwiktionary/%E6%97%A5%E8%AA%9E/kaikki.org-dictionary-%E6%97%A5%E8%AA%9E.jsonl.gz",),
    ),
)
KAIKKI_ZH_DE_URL_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "zh-de-simp.jsonl.gz",
        ("https://kaikki.org/zhwiktionary/%E5%BE%B7%E8%AF%AD/kaikki.org-dictionary-%E5%BE%B7%E8%AF%AD.jsonl.gz",),
    ),
    (
        "zh-de-trad.jsonl.gz",
        ("https://kaikki.org/zhwiktionary/%E5%BE%B7%E8%AA%9E/kaikki.org-dictionary-%E5%BE%B7%E8%AA%9E.jsonl.gz",),
    ),
)
KAIKKI_ZH_URLS: tuple[str, ...] = (
    "https://kaikki.org/zhwiktionary/raw-wiktextract-data.jsonl.gz",
)
KAIKKI_JA_EN_URLS: tuple[str, ...] = (
    "https://kaikki.org/dictionary/Japanese/kaikki.org-dictionary-Japanese.jsonl.gz",
    "https://kaikki.org/dictionary/Japanese/kaikki.org-dictionary-Japanese.jsonl",
)
JMDICT_EN_URLS: tuple[str, ...] = (
    "https://www.edrdg.org/pub/Nihongo/JMdict_e.gz",
    "http://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz",
)
KAIKKI_DE_URLS: tuple[str, ...] = (
    "https://kaikki.org/dictionary/German/kaikki.org-dictionary-German.jsonl.gz",
)

_INFLECTION_CODES: frozenset[str] = frozenset({"p", "d", "i", "3", "r", "t", "s"})
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_JLPT_RE = re.compile(r"JLPT\s*N([1-5])", re.IGNORECASE)
_DE_HEAD_GENDER_RE = re.compile(r"\s+(m|f|n)\s*(?:\(|$)")
_DE_ZH_INFLECTION_GLOSS_RE = re.compile(
    r"(?:^[A-Za-zÄÖÜäöüß-]+\s*的(?:变格|變格|变位|變位|屈折|复数|複數|单数|單數|"
    r"比较级|比較級|最高级|最高級|过去式|過去式|过去分词|過去分詞|现在分词|現在分詞)|"
    r"的(?:变格|變格|变位|變位|屈折)形式)"
)


# ---------------------------------------------------------------------------
# Windows ALL_PROXY=socks5:// safe HTTP helper (mirrors providers/_genai_helpers.py)
# ---------------------------------------------------------------------------


def resolve_http_proxy_url() -> str | None:
    """Return an HTTP/HTTPS proxy URL if present (never socks:// unless socksio exists)."""
    for env_name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        val = os.environ.get(env_name)
        if val and val.strip():
            cleaned = val.strip()
            if not cleaned.lower().startswith("socks"):
                return cleaned
    return None


def _needs_socks_workaround() -> bool:
    socks_installed = importlib.util.find_spec("socksio") is not None
    if socks_installed:
        return False
    all_proxy = os.environ.get("ALL_PROXY") or os.environ.get("all_proxy") or ""
    return all_proxy.strip().lower().startswith("socks")


def build_safe_http_client(timeout: float = 120.0) -> httpx.Client:
    """Create an httpx.Client resilient to Windows ALL_PROXY=socks5:// without socksio."""
    kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(timeout, connect=30.0),
        "follow_redirects": True,
        "headers": {"User-Agent": "polyglot-intel-dict-builder/1.0"},
    }
    if _needs_socks_workaround():
        kwargs["proxy"] = resolve_http_proxy_url()
        kwargs["trust_env"] = False
    return httpx.Client(**kwargs)


def download_first_available(
    urls: Sequence[str],
    dest_path: Path,
    *,
    timeout: float = 120.0,
) -> Path:
    """Stream-download the first reachable URL into dest_path atomically."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    with build_safe_http_client(timeout=timeout) as client:
        for url in urls:
            tmp_path = dest_path.with_suffix(dest_path.suffix + ".part")
            try:
                print(f"[DL] {url} -> {dest_path.name}", flush=True)
                total_written = 0
                with client.stream("GET", url) as resp:
                    resp.raise_for_status()
                    with tmp_path.open("wb") as fh:
                        for chunk in resp.iter_bytes(chunk_size=1024 * 128):
                            if chunk:
                                fh.write(chunk)
                                total_written += len(chunk)
                tmp_path.replace(dest_path)
                print(
                    f"[DL] Saved {dest_path.name} ({total_written / 1_048_576:.2f} MB)",
                    flush=True,
                )
                return dest_path
            except Exception as exc:
                errors.append(f"{url}: {exc}")
                if tmp_path.exists():
                    try:
                        tmp_path.unlink()
                    except OSError:
                        pass
    raise RuntimeError(f"All download candidates failed:\n  " + "\n  ".join(errors))


# ---------------------------------------------------------------------------
# Shared Helpers
# ---------------------------------------------------------------------------


def _katakana_to_hiragana(text: str) -> str:
    out: list[str] = []
    for ch in text:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            out.append(chr(code - 0x60))
        else:
            out.append(ch)
    return "".join(out)


def _to_int(value: Any) -> int:
    if value is None:
        return 0
    s = str(value).strip()
    if not s:
        return 0
    try:
        return int(float(s))
    except ValueError:
        return 0


def _dedup_meanings(items: Iterable[str], *, limit: int = 5) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        cleaned = re.sub(r"\s+", " ", (raw or "")).strip(" ;；,，")
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(cleaned)
        if len(out) >= limit:
            break
    return out


def _peek_magic(path: Path) -> bytes:
    with path.open("rb") as fh:
        return fh.read(4)


def _open_text_lines(path: Path) -> Iterable[str]:
    """Yield UTF-8 lines from plain text, gzip, or the first .csv/.jsonl inside a zip."""
    magic = _peek_magic(path)
    if magic[:2] == b"\x1f\x8b":
        with gzip.open(path, "rt", encoding="utf-8-sig", errors="replace") as fh:
            yield from fh
        return
    if magic[:4] == b"PK\x03\x04":
        with zipfile.ZipFile(path, "r") as zf:
            names = [
                n for n in zf.namelist()
                if not n.endswith("/") and (n.lower().endswith(".csv") or n.lower().endswith(".jsonl"))
            ]
            if not names:
                raise ValueError(f"No .csv or .jsonl entry found inside {path}")
            with zf.open(names[0], "r") as raw_fh:
                with io.TextIOWrapper(raw_fh, encoding="utf-8-sig", errors="replace") as txt_fh:
                    yield from txt_fh
        return
    with path.open("r", encoding="utf-8-sig", errors="replace") as fh:
        yield from fh


def _init_sqlite_tmp(out_path: Path) -> tuple[Path, sqlite3.Connection]:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".sqlite.tmp")
    if tmp_path.exists():
        tmp_path.unlink()
    conn = sqlite3.connect(str(tmp_path))
    conn.execute("PRAGMA synchronous = OFF")
    conn.execute("PRAGMA journal_mode = MEMORY")
    conn.execute("PRAGMA temp_store = MEMORY")
    return tmp_path, conn


def _finalize_sqlite(conn: sqlite3.Connection, tmp_path: Path, out_path: Path) -> None:
    conn.execute("ANALYZE")
    conn.commit()
    conn.close()
    tmp_path.replace(out_path)


# ---------------------------------------------------------------------------
# 1. English Builder (ECDICT CSV -> en.sqlite with entries + lemma_map)
# ---------------------------------------------------------------------------


def parse_ecdict_exchange(word: str, exchange: str) -> list[tuple[str, str, int]]:
    """Expand an ECDICT `exchange` field into `(form, lemma, priority)` mappings.

    ECDICT codes:
      - `0:<base>`: this entry `word` is an inflected form of `<base>` (priority 3)
      - `p/d/i/3/r/t/s:<form>`: `<form>` is an inflected form of `word` (priority 2)
      - `1:<tag>`: inflection category metadata (ignored)
    """
    head = (word or "").strip().lower()
    if not head or " " in head or not exchange:
        return []

    mappings: list[tuple[str, str, int]] = []
    for item in exchange.split("/"):
        if ":" not in item:
            continue
        code, value = item.split(":", 1)
        code = code.strip().lower()
        value = value.strip()
        if not value or code == "1":
            continue
        if code == "0":
            base = value.lower()
            if base and " " not in base:
                mappings.append((head, base, 3))
        elif code in _INFLECTION_CODES:
            for variant in re.split(r"[,;]", value):
                form = variant.strip().lower()
                if form and " " not in form:
                    mappings.append((form, head, 2))
    return mappings


def build_en_sqlite_from_rows(
    rows: Iterable[dict[str, Any]],
    out_path: Path,
    *,
    source_label: str = "ecdict",
) -> dict[str, int]:
    """Compile normalized ECDICT rows into `en.sqlite` with indexed `entries` and `lemma_map`."""
    tmp_path, conn = _init_sqlite_tmp(out_path)
    try:
        conn.executescript(
            """
            CREATE TABLE entries (
                word TEXT PRIMARY KEY,
                phonetic TEXT,
                pos TEXT,
                translation TEXT,
                definition TEXT,
                exchange TEXT,
                collins INTEGER,
                bnc INTEGER,
                frq INTEGER
            );
            CREATE TABLE lemma_map (
                form TEXT PRIMARY KEY,
                lemma TEXT NOT NULL
            );
            CREATE TABLE meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )

        # Track best lemma candidate per inflected form: form -> (score_tuple, lemma)
        lemma_candidates: dict[str, tuple[tuple[int, int, int, int], str]] = {}
        batch: list[tuple[Any, ...]] = []
        entry_count = 0

        for raw in rows:
            word = str(raw.get("word") or "").strip()
            if not word:
                continue
            word_key = word.lower()
            phonetic = str(raw.get("phonetic") or "").strip()
            pos = str(raw.get("pos") or "").strip()
            translation = str(raw.get("translation") or "").strip()
            definition = str(raw.get("definition") or "").strip()
            exchange = str(raw.get("exchange") or "").strip()
            collins = _to_int(raw.get("collins"))
            bnc = _to_int(raw.get("bnc"))
            frq = _to_int(raw.get("frq"))

            batch.append(
                (word_key, phonetic, pos, translation, definition, exchange, collins, bnc, frq)
            )
            entry_count += 1

            # Rank prominence so common lemmas beat rare homographs when expanding inflections
            rank_frq = -(frq if frq > 0 else 999_999)
            rank_bnc = -(bnc if bnc > 0 else 999_999)
            for form, lemma, prio in parse_ecdict_exchange(word_key, exchange):
                score = (prio, collins, rank_frq, rank_bnc)
                prev = lemma_candidates.get(form)
                if prev is None or score > prev[0]:
                    lemma_candidates[form] = (score, lemma)

            if len(batch) >= 5000:
                conn.executemany(
                    "INSERT OR REPLACE INTO entries "
                    "(word, phonetic, pos, translation, definition, exchange, collins, bnc, frq) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    batch,
                )
                batch.clear()

        if batch:
            conn.executemany(
                "INSERT OR REPLACE INTO entries "
                "(word, phonetic, pos, translation, definition, exchange, collins, bnc, frq) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                batch,
            )

        lemma_rows = [(form, lemma) for form, (_, lemma) in lemma_candidates.items()]
        conn.executemany(
            "INSERT OR REPLACE INTO lemma_map (form, lemma) VALUES (?, ?)",
            lemma_rows,
        )
        conn.executescript(
            """
            CREATE INDEX idx_lemma_map_lemma ON lemma_map(lemma);
            CREATE INDEX idx_entries_bnc ON entries(bnc);
            CREATE INDEX idx_entries_frq ON entries(frq);
            """
        )
        conn.executemany(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            [
                ("lang", "en"),
                ("source", source_label),
                ("license", "MIT (ECDICT)"),
                ("built_at", datetime.now(timezone.utc).isoformat()),
                ("entry_count", str(entry_count)),
                ("lemma_map_count", str(len(lemma_rows))),
            ],
        )
        _finalize_sqlite(conn, tmp_path, out_path)
        return {"entries": entry_count, "lemma_map": len(lemma_rows)}
    except Exception:
        conn.close()
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def build_en_sqlite_from_csv(csv_path: Path, out_path: Path) -> dict[str, int]:
    """Stream-parse an ECDICT `.csv` / `.csv.gz` / `.zip` file into `en.sqlite`."""
    reader = csv.DictReader(_open_text_lines(csv_path))
    return build_en_sqlite_from_rows(reader, out_path, source_label=csv_path.name)


# ---------------------------------------------------------------------------
# 2. Japanese Builder (Kaikki zh-wiktionary JA JSONL + JMdict XML fallback)
# ---------------------------------------------------------------------------


def _apply_ja_ruby(lemma: str, ruby: Any) -> str:
    """Reconstruct full hiragana reading from Kaikki `forms[].ruby`, preserving okurigana."""
    if not isinstance(ruby, list) or not ruby:
        return ""
    out: list[str] = []
    cursor = 0
    for pair in ruby:
        if not isinstance(pair, (list, tuple)) or not pair:
            return ""
        base = str(pair[0] or "")
        kana = str(pair[1]).strip() if len(pair) > 1 and pair[1] else base
        if not base:
            continue
        pos = lemma.find(base, cursor)
        if pos < 0:
            return ""
        if pos > cursor:
            out.append(lemma[cursor:pos])
        out.append(kana)
        cursor = pos + len(base)
    if cursor < len(lemma):
        out.append(lemma[cursor:])
    cand = _katakana_to_hiragana("".join(out).strip())
    if not cand or cand == lemma or _CJK_RE.search(cand):
        return ""
    return cand


def _extract_kaikki_ja_record(obj: dict[str, Any]) -> dict[str, Any] | None:
    lang_code = str(obj.get("lang_code") or "").lower()
    lang_name = str(obj.get("lang") or "").lower()
    if lang_code and lang_code != "ja":
        return None
    if not lang_code and lang_name not in ("japanese", "日语", "日語", "日本語"):
        return None

    lemma = str(obj.get("word") or "").strip()
    if not lemma:
        return None
    pos = str(obj.get("pos") or "").strip()

    reading = ""
    for form in obj.get("forms") or []:
        if not isinstance(form, dict):
            continue
        tags = {str(t).lower() for t in (form.get("tags") or [])}
        if tags & {"canonical", "hiragana", "katakana", "kana", "furigana"}:
            ruby_cand = _apply_ja_ruby(lemma, form.get("ruby"))
            if ruby_cand:
                reading = ruby_cand
                break
            cand = str(form.get("form") or "").strip()
            if cand and cand != lemma and not _CJK_RE.search(cand):
                reading = _katakana_to_hiragana(cand)
                break
    if not reading:
        for sound in obj.get("sounds") or []:
            if isinstance(sound, dict) and sound.get("other"):
                reading = _katakana_to_hiragana(str(sound["other"]).strip())
                break

    zh_meanings: list[str] = []
    en_meanings: list[str] = []
    jlpt = ""
    for cat in obj.get("categories") or []:
        m = _JLPT_RE.search(str(cat))
        if m:
            jlpt = f"N{m.group(1)}"
            break

    for sense in obj.get("senses") or []:
        if not isinstance(sense, dict):
            continue
        stags = {str(t).lower() for t in (sense.get("tags") or [])}
        if "form-of" in stags or sense.get("form_of"):
            continue
        if not jlpt:
            for tag in sense.get("tags") or []:
                m = _JLPT_RE.search(str(tag))
                if m:
                    jlpt = f"N{m.group(1)}"
                    break
        for gloss in sense.get("glosses") or []:
            g = str(gloss).strip()
            if not g:
                continue
            if _CJK_RE.search(g):
                zh_meanings.append(g)
            else:
                en_meanings.append(g)

    if not zh_meanings and not en_meanings:
        return None
    return {
        "lemma": lemma,
        "reading": reading,
        "pos": pos,
        "zh_meanings": _dedup_meanings(zh_meanings, limit=5),
        "en_meanings": _dedup_meanings(en_meanings, limit=5),
        "jlpt": jlpt,
    }


def _iter_jmdict_xml_records(xml_path: Path) -> Iterable[dict[str, Any]]:
    """Memory-bounded streaming parser for JMdict XML (`.xml` or `.xml.gz`)."""
    fh: Any
    if _peek_magic(xml_path)[:2] == b"\x1f\x8b":
        fh = gzip.open(xml_path, "rb")
    else:
        fh = xml_path.open("rb")

    try:
        context = ET.iterparse(fh, events=("end",))
        for _, elem in context:
            if elem.tag != "entry":
                continue
            kebs = [e.text.strip() for e in elem.findall("./k_ele/keb") if e.text and e.text.strip()]
            rebs = [e.text.strip() for e in elem.findall("./r_ele/reb") if e.text and e.text.strip()]
            en_glosses: list[str] = []
            pos = ""
            for sense in elem.findall("./sense"):
                if not pos:
                    p_el = sense.find("pos")
                    if p_el is not None and p_el.text:
                        pos = p_el.text.strip()
                for g_el in sense.findall("gloss"):
                    lang_attr = g_el.attrib.get("{http://www.w3.org/XML/1998/namespace}lang", "eng")
                    if lang_attr == "eng" and g_el.text and g_el.text.strip():
                        en_glosses.append(g_el.text.strip())

            reading = _katakana_to_hiragana(rebs[0]) if rebs else ""
            headwords = kebs if kebs else rebs[:1]
            cleaned_en = _dedup_meanings(en_glosses, limit=5)
            if cleaned_en:
                for hw in headwords:
                    yield {
                        "lemma": hw,
                        "reading": reading,
                        "pos": pos,
                        "zh_meanings": [],
                        "en_meanings": cleaned_en,
                        "jlpt": "",
                    }
            elem.clear()
    finally:
        fh.close()


def build_ja_sqlite_from_records(
    records: Iterable[dict[str, Any]],
    out_path: Path,
    *,
    source_label: str = "kaikki+jmdict",
) -> dict[str, int]:
    """Compile merged Japanese dictionary records into `ja.sqlite`."""
    merged: dict[str, dict[str, Any]] = {}
    for rec in records:
        lemma = str(rec.get("lemma") or "").strip()
        if not lemma:
            continue
        cur = merged.get(lemma)
        if cur is None:
            merged[lemma] = {
                "lemma": lemma,
                "reading": str(rec.get("reading") or "").strip(),
                "pos": str(rec.get("pos") or "").strip(),
                "zh_meanings": _dedup_meanings(rec.get("zh_meanings") or [], limit=5),
                "en_meanings": _dedup_meanings(rec.get("en_meanings") or [], limit=5),
                "jlpt": str(rec.get("jlpt") or "").strip(),
            }
        else:
            if not cur["reading"] and rec.get("reading"):
                cur["reading"] = str(rec["reading"]).strip()
            if not cur["pos"] and rec.get("pos"):
                cur["pos"] = str(rec["pos"]).strip()
            if not cur["jlpt"] and rec.get("jlpt"):
                cur["jlpt"] = str(rec["jlpt"]).strip()
            if rec.get("zh_meanings"):
                cur["zh_meanings"] = _dedup_meanings(
                    cur["zh_meanings"] + list(rec["zh_meanings"]), limit=5
                )
            if rec.get("en_meanings"):
                cur["en_meanings"] = _dedup_meanings(
                    cur["en_meanings"] + list(rec["en_meanings"]), limit=5
                )

    tmp_path, conn = _init_sqlite_tmp(out_path)
    try:
        conn.executescript(
            """
            CREATE TABLE entries (
                lemma TEXT PRIMARY KEY,
                reading TEXT,
                pos TEXT,
                zh_meanings TEXT,
                en_meanings TEXT,
                jlpt TEXT
            );
            CREATE TABLE meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        rows = [
            (
                item["lemma"],
                item["reading"],
                item["pos"],
                json.dumps(item["zh_meanings"], ensure_ascii=False) if item["zh_meanings"] else "",
                json.dumps(item["en_meanings"], ensure_ascii=False) if item["en_meanings"] else "",
                item["jlpt"],
            )
            for item in merged.values()
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO entries "
            "(lemma, reading, pos, zh_meanings, en_meanings, jlpt) VALUES (?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.execute("CREATE INDEX idx_ja_entries_reading ON entries(reading)")
        conn.executemany(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            [
                ("lang", "ja"),
                ("source", source_label),
                ("license", "CC-BY-SA-4.0 (Wiktionary/Kaikki + JMdict)"),
                ("built_at", datetime.now(timezone.utc).isoformat()),
                ("entry_count", str(len(rows))),
            ],
        )
        _finalize_sqlite(conn, tmp_path, out_path)
        return {"entries": len(rows)}
    except Exception:
        conn.close()
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def build_ja_sqlite_from_sources(
    kaikki_paths: Sequence[Path],
    jmdict_path: Path | None,
    out_path: Path,
) -> dict[str, int]:
    """Stream Kaikki JSONL(s) + optional JMdict XML into `ja.sqlite`."""
    def _gen() -> Iterable[dict[str, Any]]:
        for kpath in kaikki_paths:
            for line in _open_text_lines(kpath):
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                rec = _extract_kaikki_ja_record(obj)
                if rec is not None:
                    yield rec
        if jmdict_path is not None and jmdict_path.is_file():
            yield from _iter_jmdict_xml_records(jmdict_path)

    return build_ja_sqlite_from_records(_gen(), out_path)


# ---------------------------------------------------------------------------
# 3. German Builder (Kaikki de/zh-wiktionary JSONL -> de.sqlite)
# ---------------------------------------------------------------------------


def _extract_kaikki_de_record(obj: dict[str, Any]) -> dict[str, Any] | None:
    lang_code = str(obj.get("lang_code") or "").lower()
    lang_name = str(obj.get("lang") or "").lower()
    if lang_code and lang_code != "de":
        return None
    if not lang_code and lang_name not in ("german", "德语", "德語", "deutsch"):
        return None

    lemma = str(obj.get("word") or "").strip()
    if not lemma:
        return None
    pos = str(obj.get("pos") or "").strip()

    # Extract article/gender + plural form cleanly (nouns only)
    gender = ""
    plural = ""
    is_noun = pos.lower() in ("noun", "n")
    if is_noun:
        raw_tags = {str(t).lower() for t in (obj.get("tags") or [])}
        for form in obj.get("forms") or []:
            if not isinstance(form, dict):
                continue
            ftags = {str(t).lower() for t in (form.get("tags") or [])}
            if ftags & {"table-tags", "inflection-template"}:
                continue
            if "canonical" in ftags:
                raw_tags |= ftags
            cand_form = str(form.get("form") or "").strip()
            if not cand_form or cand_form in ("-", "none", "—"):
                continue
            if "plural" in ftags and "nominative" in ftags and not plural:
                plural = cand_form
            elif "plural" in ftags and not plural:
                plural = cand_form

        if "masculine" in raw_tags:
            gender = "der"
        elif "feminine" in raw_tags:
            gender = "die"
        elif "neuter" in raw_tags:
            gender = "das"

        if not gender:
            gender_map = {"m": "der", "f": "die", "n": "das"}
            for ht in obj.get("head_templates") or []:
                if not isinstance(ht, dict):
                    continue
                ht_name = str(ht.get("name") or "").lower()
                if ht_name.startswith("de-noun"):
                    arg1 = str((ht.get("args") or {}).get("1") or "").strip().lower()
                    if arg1:
                        token = re.split(r"[,;:|/.\s]", arg1, maxsplit=1)[0]
                        if token in gender_map:
                            gender = gender_map[token]
                            break
                expansion = str(ht.get("expansion") or "")
                m = _DE_HEAD_GENDER_RE.search(expansion)
                if m:
                    gender = gender_map[m.group(1)]
                    break

        if not gender:
            for cat in obj.get("categories") or []:
                cl = str(cat).lower()
                if "german masculine nouns" in cl or "德語陽性名詞" in cl or "德语阳性名词" in cl:
                    gender = "der"
                    break
                if "german feminine nouns" in cl or "德語陰性名詞" in cl or "德语阴性名词" in cl:
                    gender = "die"
                    break
                if "german neuter nouns" in cl or "德語中性名詞" in cl or "德语中性名词" in cl:
                    gender = "das"
                    break

    gender_plural_parts = []
    if gender:
        gender_plural_parts.append(gender)
    if plural:
        gender_plural_parts.append(f"Pl. {plural}")
    gender_plural = ", ".join(gender_plural_parts)

    ipa = ""
    for sound in obj.get("sounds") or []:
        if isinstance(sound, dict) and sound.get("ipa"):
            ipa = str(sound["ipa"]).strip()
            break

    zh_meanings: list[str] = []
    en_meanings: list[str] = []
    for sense in obj.get("senses") or []:
        if not isinstance(sense, dict):
            continue
        stags = {str(t).lower() for t in (sense.get("tags") or [])}
        if "form-of" in stags or sense.get("form_of"):
            continue
        for gloss in sense.get("glosses") or []:
            g = str(gloss).strip()
            if not g:
                continue
            if _CJK_RE.search(g):
                if _DE_ZH_INFLECTION_GLOSS_RE.search(g):
                    continue
                zh_meanings.append(g)
            else:
                en_meanings.append(g)

    if not zh_meanings and not en_meanings:
        return None
    return {
        "lemma": lemma,
        "pos": pos,
        "gender_plural": gender_plural,
        "ipa": ipa,
        "zh_meanings": _dedup_meanings(zh_meanings, limit=5),
        "en_meanings": _dedup_meanings(en_meanings, limit=5),
    }


def build_de_sqlite_from_records(
    records: Iterable[dict[str, Any]],
    out_path: Path,
    *,
    source_label: str = "kaikki-de",
) -> dict[str, int]:
    """Compile merged German dictionary records into `de.sqlite`."""
    merged: dict[str, dict[str, Any]] = {}
    for rec in records:
        lemma = str(rec.get("lemma") or "").strip()
        if not lemma:
            continue
        cur = merged.get(lemma)
        if cur is None:
            merged[lemma] = {
                "lemma": lemma,
                "pos": str(rec.get("pos") or "").strip(),
                "gender_plural": str(rec.get("gender_plural") or "").strip(),
                "ipa": str(rec.get("ipa") or "").strip(),
                "zh_meanings": _dedup_meanings(rec.get("zh_meanings") or [], limit=5),
                "en_meanings": _dedup_meanings(rec.get("en_meanings") or [], limit=5),
            }
        else:
            if not cur["pos"] and rec.get("pos"):
                cur["pos"] = str(rec["pos"]).strip()
            if not cur["gender_plural"] and rec.get("gender_plural"):
                cur["gender_plural"] = str(rec["gender_plural"]).strip()
            if not cur["ipa"] and rec.get("ipa"):
                cur["ipa"] = str(rec["ipa"]).strip()
            if rec.get("zh_meanings"):
                cur["zh_meanings"] = _dedup_meanings(
                    cur["zh_meanings"] + list(rec["zh_meanings"]), limit=5
                )
            if rec.get("en_meanings"):
                cur["en_meanings"] = _dedup_meanings(
                    cur["en_meanings"] + list(rec["en_meanings"]), limit=5
                )

    tmp_path, conn = _init_sqlite_tmp(out_path)
    try:
        conn.executescript(
            """
            CREATE TABLE entries (
                lemma TEXT PRIMARY KEY,
                pos TEXT,
                gender_plural TEXT,
                ipa TEXT,
                zh_meanings TEXT,
                en_meanings TEXT
            );
            CREATE TABLE meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        rows = [
            (
                item["lemma"],
                item["pos"],
                item["gender_plural"],
                item["ipa"],
                json.dumps(item["zh_meanings"], ensure_ascii=False) if item["zh_meanings"] else "",
                json.dumps(item["en_meanings"], ensure_ascii=False) if item["en_meanings"] else "",
            )
            for item in merged.values()
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO entries "
            "(lemma, pos, gender_plural, ipa, zh_meanings, en_meanings) VALUES (?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.execute("CREATE INDEX idx_de_entries_lemma_lower ON entries(lower(lemma))")
        conn.executemany(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            [
                ("lang", "de"),
                ("source", source_label),
                ("license", "CC-BY-SA-4.0 (Wiktionary/Kaikki)"),
                ("built_at", datetime.now(timezone.utc).isoformat()),
                ("entry_count", str(len(rows))),
            ],
        )
        _finalize_sqlite(conn, tmp_path, out_path)
        return {"entries": len(rows)}
    except Exception:
        conn.close()
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def build_de_sqlite_from_sources(kaikki_paths: Sequence[Path], out_path: Path) -> dict[str, int]:
    """Stream Kaikki German JSONL(s) into `de.sqlite`."""
    def _gen() -> Iterable[dict[str, Any]]:
        for kpath in kaikki_paths:
            for line in _open_text_lines(kpath):
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                rec = _extract_kaikki_de_record(obj)
                if rec is not None:
                    yield rec

    return build_de_sqlite_from_records(_gen(), out_path)


# ---------------------------------------------------------------------------
# 4. Deterministic Zero-Network Test Fixtures (--build-test-fixtures)
# ---------------------------------------------------------------------------


def _fixture_en_rows() -> list[dict[str, Any]]:
    """Deterministic EN ECDICT fixture rows covering irregulars, invariants & ~500 lexicon entries."""
    core: list[dict[str, Any]] = [
        {"word": "go", "phonetic": "ɡəʊ", "pos": "v:90/n:10", "translation": "v. 去; 走; 进行\nn. 尝试", "definition": "move from one place to another", "exchange": "p:went/d:gone/i:going/3:goes", "collins": 5, "bnc": 35, "frq": 30},
        {"word": "went", "phonetic": "went", "pos": "v:100", "translation": "v. 去(go的过去式)", "definition": "past tense of go", "exchange": "0:go/1:p", "collins": 0, "bnc": 0, "frq": 0},
        {"word": "gone", "phonetic": "ɡɒn", "pos": "v:90/a:10", "translation": "v. 去(go的过去分词)", "definition": "past participle of go", "exchange": "0:go/1:d", "collins": 0, "bnc": 0, "frq": 0},
        {"word": "have", "phonetic": "hæv", "pos": "v:100", "translation": "v. 有; 拥有; 经历", "definition": "possess or own", "exchange": "p:had/d:had/i:having/3:has", "collins": 5, "bnc": 8, "frq": 9},
        {"word": "rise", "phonetic": "raɪz", "pos": "v:70/n:30", "translation": "v. 上升; 增长\nn. 上涨; 兴起", "definition": "move upward; increase", "exchange": "p:rose/d:risen/i:rising/3:rises", "collins": 4, "bnc": 620, "frq": 580},
        {"word": "pare", "phonetic": "peə", "pos": "v:100", "translation": "v. 削减; 修剪; 剥皮", "definition": "trim or reduce gradually", "exchange": "p:pared/d:pared/i:paring/3:pares", "collins": 2, "bnc": 11200, "frq": 10800},
        {"word": "mouse", "phonetic": "maʊs", "pos": "n:95/v:5", "translation": "n. 老鼠; 鼠标", "definition": "small rodent or pointing device", "exchange": "s:mice", "collins": 3, "bnc": 2900, "frq": 2400},
        {"word": "good", "phonetic": "ɡʊd", "pos": "a:85/n:15", "translation": "adj. 好的; 优良的\nn. 利益", "definition": "of high quality", "exchange": "r:better/t:best", "collins": 5, "bnc": 110, "frq": 95},
        {"word": "bad", "phonetic": "bæd", "pos": "a:95/n:5", "translation": "adj. 坏的; 糟糕的", "definition": "of poor quality", "exchange": "r:worse/t:worst", "collins": 5, "bnc": 390, "frq": 340},
        {"word": "series", "phonetic": "ˈsɪəriːz", "pos": "n:100", "translation": "n. 系列; 连续; 丛书", "definition": "number of similar things coming one after another", "exchange": "s:series", "collins": 4, "bnc": 520, "frq": 480},
        {"word": "basis", "phonetic": "ˈbeɪsɪs", "pos": "n:100", "translation": "n. 基础; 基准; 依据", "definition": "underlying support or foundation", "exchange": "s:bases", "collins": 4, "bnc": 790, "frq": 710},
        {"word": "crisis", "phonetic": "ˈkraɪsɪs", "pos": "n:100", "translation": "n. 危机; 关键时刻", "definition": "time of intense difficulty or danger", "exchange": "s:crises", "collins": 4, "bnc": 1100, "frq": 980},
        {"word": "analysis", "phonetic": "əˈnæləsɪs", "pos": "n:100", "translation": "n. 分析; 解析", "definition": "detailed examination of elements", "exchange": "s:analyses", "collins": 4, "bnc": 860, "frq": 790},
        {"word": "yield", "phonetic": "jiːld", "pos": "n:55/v:45", "translation": "n. 收益率; 产量\nv. 产生; 屈服", "definition": "produce or provide return", "exchange": "p:yielded/d:yielded/i:yielding/3:yields/s:yields", "collins": 3, "bnc": 2150, "frq": 1950},
        {"word": "inflation", "phonetic": "ɪnˈfleɪʃn", "pos": "n:100", "translation": "n. 通货膨胀; 膨胀", "definition": "general increase in prices", "exchange": "", "collins": 4, "bnc": 1900, "frq": 1700},
        {"word": "policy", "phonetic": "ˈpɒləsi", "pos": "n:100", "translation": "n. 政策; 方针; 保单", "definition": "course or principle of action", "exchange": "s:policies", "collins": 5, "bnc": 270, "frq": 250},
        {"word": "rate", "phonetic": "reɪt", "pos": "n:80/v:20", "translation": "n. 利率; 比率; 速度\nv. 评估", "definition": "measure or ratio", "exchange": "s:rates/p:rated/d:rated/i:rating/3:rates", "collins": 5, "bnc": 310, "frq": 280},
        {"word": "central", "phonetic": "ˈsentrəl", "pos": "a:100", "translation": "adj. 中央的; 核心的", "definition": "at the center or of greatest importance", "exchange": "", "collins": 5, "bnc": 450, "frq": 420},
        {"word": "bank", "phonetic": "bæŋk", "pos": "n:90/v:10", "translation": "n. 银行; 岸边", "definition": "financial institution", "exchange": "s:banks/p:banked/d:banked/i:banking", "collins": 5, "bnc": 360, "frq": 320},
        {"word": "market", "phonetic": "ˈmɑːkɪt", "pos": "n:85/v:15", "translation": "n. 市场; 行情\nv. 推销", "definition": "arena for commercial dealings", "exchange": "s:markets/p:marketed/i:marketing", "collins": 5, "bnc": 220, "frq": 190},
        {"word": "expectation", "phonetic": "ˌekspekˈteɪʃn", "pos": "n:100", "translation": "n. 预期; 期望", "definition": "strong belief that something will happen", "exchange": "s:expectations", "collins": 4, "bnc": 1600, "frq": 1450},
        {"word": "benchmark", "phonetic": "ˈbentʃmɑːk", "pos": "n:85/v:15", "translation": "n. 基准; 标杆", "definition": "standard or point of reference", "exchange": "s:benchmarks", "collins": 2, "bnc": 6400, "frq": 5800},
        {"word": "bond", "phonetic": "bɒnd", "pos": "n:85/v:15", "translation": "n. 债券; 纽带", "definition": "fixed-income debt instrument", "exchange": "s:bonds/p:bonded/i:bonding", "collins": 4, "bnc": 1800, "frq": 1650},
        {"word": "liquidity", "phonetic": "lɪˈkwɪdəti", "pos": "n:100", "translation": "n. 流动性; 变现能力", "definition": "availability of liquid assets", "exchange": "", "collins": 2, "bnc": 7200, "frq": 6500},
        {"word": "inference", "phonetic": "ˈɪnfərəns", "pos": "n:100", "translation": "n. 推理; 推断", "definition": "conclusion reached on the basis of evidence", "exchange": "s:inferences", "collins": 2, "bnc": 5400, "frq": 4900},
        {"word": "latency", "phonetic": "ˈleɪtənsi", "pos": "n:100", "translation": "n. 延迟; 潜伏期", "definition": "delay before transfer of data begins", "exchange": "s:latencies", "collins": 1, "bnc": 14000, "frq": 12500},
        {"word": "semiconductor", "phonetic": "ˌsemikənˈdʌktə", "pos": "n:100", "translation": "n. 半导体", "definition": "solid substance with intermediate conductivity", "exchange": "s:semiconductors", "collins": 2, "bnc": 8900, "frq": 7600},
        {"word": "tariff", "phonetic": "ˈtærɪf", "pos": "n:95/v:5", "translation": "n. 关税; 税率表", "definition": "tax or duty on imports or exports", "exchange": "s:tariffs", "collins": 3, "bnc": 4100, "frq": 3800},
        {"word": "hawkish", "phonetic": "ˈhɔːkɪʃ", "pos": "a:100", "translation": "adj. 鹰派的; 强硬的", "definition": "advocating tight policy or aggressive stance", "exchange": "", "collins": 1, "bnc": 18000, "frq": 16500},
        {"word": "dovish", "phonetic": "ˈdʌvɪʃ", "pos": "a:100", "translation": "adj. 鸽派的; 温和的", "definition": "favoring accommodative policy", "exchange": "", "collins": 1, "bnc": 19500, "frq": 18200},
        {"word": "hold", "phonetic": "həʊld", "pos": "v:85/n:15", "translation": "v. 持有; 保持; 举行", "definition": "grasp, carry, or maintain", "exchange": "p:held/d:held/i:holding/3:holds", "collins": 5, "bnc": 190, "frq": 175},
        {"word": "lead", "phonetic": "liːd", "pos": "v:65/n:35", "translation": "v. 领导; 导致\nn. 领先", "definition": "cause to go with one; guide", "exchange": "p:led/d:led/i:leading/3:leads", "collins": 5, "bnc": 260, "frq": 240},
        {"word": "bring", "phonetic": "brɪŋ", "pos": "v:100", "translation": "v. 带来; 引起", "definition": "carry or cause to come", "exchange": "p:brought/d:brought/i:bringing/3:brings", "collins": 5, "bnc": 210, "frq": 200},
        {"word": "think", "phonetic": "θɪŋk", "pos": "v:95/n:5", "translation": "v. 认为; 思考", "definition": "have a particular opinion or belief", "exchange": "p:thought/d:thought/i:thinking/3:thinks", "collins": 5, "bnc": 80, "frq": 75},
        {"word": "cut", "phonetic": "kʌt", "pos": "v:70/n:30", "translation": "v. 削减; 降息; 切割\nn. 削减", "definition": "reduce or divide", "exchange": "p:cut/d:cut/i:cutting/3:cuts/s:cuts", "collins": 5, "bnc": 420, "frq": 390},
        {"word": "run", "phonetic": "rʌn", "pos": "v:80/n:20", "translation": "v. 运行; 经营; 奔跑", "definition": "operate or move quickly", "exchange": "p:ran/d:run/i:running/3:runs", "collins": 5, "bnc": 205, "frq": 195},
        {"word": "child", "phonetic": "tʃaɪld", "pos": "n:100", "translation": "n. 儿童; 孩子", "definition": "young human being", "exchange": "s:children", "collins": 5, "bnc": 160, "frq": 150},
    ]

    # Add 480 deterministic realistic vocabulary entries for ~450-entry gzip compactness benchmarks
    seen = {row["word"] for row in core}
    domains = (
        ("fiscal", "财政"), ("monetary", "货币"), ("equity", "股权"), ("credit", "信贷"),
        ("sovereign", "主权"), ("treasury", "国债"), ("deficit", "赤字"), ("surplus", "盈余"),
        ("stimulus", "刺激"), ("austerity", "紧缩"), ("recession", "衰退"), ("recovery", "复苏"),
        ("growth", "增长"), ("output", "产出"), ("demand", "需求"), ("supply", "供给"),
        ("export", "出口"), ("import", "进口"), ("trade", "贸易"), ("currency", "货币"),
        ("dollar", "美元"), ("euro", "欧元"), ("yen", "日元"), ("asset", "资产"),
        ("liability", "负债"), ("margin", "利润率"), ("profit", "利润"), ("revenue", "营收"),
        ("capital", "资本"), ("fund", "基金"), ("investor", "投资者"), ("trader", "交易员"),
        ("hedge", "对冲"), ("risk", "风险"), ("hedgefund", "对冲基金"), ("volatility", "波动率"),
        ("spread", "利差"), ("curve", "曲线"), ("maturity", "期限"), ("coupon", "票息"),
        ("default", "违约"), ("rating", "评级"), ("sanction", "制裁"), ("treaty", "条约"),
        ("coalition", "联盟"), ("parliament", "议会"), ("cabinet", "内阁"), ("election", "选举"),
        ("ballot", "选票"), ("reform", "改革"), ("statute", "法规"), ("decree", "法令"),
        ("mandate", "授权"), ("veto", "否决"), ("summit", "峰会"), ("diplomacy", "外交"),
        ("alliance", "同盟"), ("border", "边境"), ("security", "安全"), ("defense", "国防"),
        ("energy", "能源"), ("grid", "电网"), ("pipeline", "管道"), ("nuclear", "核能"),
        ("solar", "太阳能"), ("carbon", "碳"), ("climate", "气候"), ("subsidy", "补贴"),
        ("model", "模型"), ("token", "词元"), ("weight", "权重"), ("tensor", "张量"),
        ("kernel", "内核"), ("cluster", "集群"), ("compute", "算力"), ("memory", "内存"),
        ("bandwidth", "带宽"), ("throughput", "吞吐量"), ("context", "上下文"), ("prompt", "提示词"),
        ("alignment", "对齐"), ("eval", "评测"), ("quantize", "量化"), ("distill", "蒸馏"),
        ("silicon", "硅片"), ("foundry", "代工厂"), ("wafer", "晶圆"), ("packaging", "封装"),
        ("server", "服务器"), ("datacenter", "数据中心"), ("cloud", "云端"), ("edge", "边缘"),
        ("signal", "信号"), ("metric", "指标"), ("forecast", "预测"), ("outlook", "展望"),
    )
    suffixes = (
        ("", "n:100", "n. {zh}核心指标", ""),
        ("alpha", "n:100", "n. {zh}基准因子", ""),
        ("beta", "n:100", "n. {zh}敏感系数", ""),
        ("gamma", "n:100", "n. {zh}二阶变量", ""),
        ("delta", "n:100", "n. {zh}边际变化", ""),
        ("prime", "a:100", "adj. {zh}主导的", ""),
    )
    rank = 500
    for stem, zh in domains:
        for suf, pos, trans_tpl, exch in suffixes:
            word = f"{stem}{suf}"
            if word in seen:
                continue
            seen.add(word)
            rank += 25
            core.append(
                {
                    "word": word,
                    "phonetic": f"ˈ{word[:6]}",
                    "pos": pos,
                    "translation": trans_tpl.format(zh=zh),
                    "definition": f"domain term related to {stem}",
                    "exchange": exch,
                    "collins": 3 if rank < 4000 else 2,
                    "bnc": rank,
                    "frq": rank,
                }
            )
            if len(core) >= 520:
                return core
    return core


def _fixture_ja_records() -> list[dict[str, Any]]:
    return [
        {"lemma": "日本", "reading": "にほん", "pos": "NOUN", "zh_meanings": ["日本"], "en_meanings": ["Japan"], "jlpt": "N5"},
        {"lemma": "銀行", "reading": "ぎんこう", "pos": "NOUN", "zh_meanings": ["银行"], "en_meanings": ["bank"], "jlpt": "N5"},
        {"lemma": "日本銀行", "reading": "にほんぎんこう", "pos": "NOUN", "zh_meanings": ["日本银行", "日本央行"], "en_meanings": ["Bank of Japan"], "jlpt": "N2"},
        {"lemma": "政策", "reading": "せいさく", "pos": "NOUN", "zh_meanings": ["政策", "方针"], "en_meanings": ["policy"], "jlpt": "N3"},
        {"lemma": "金利", "reading": "きんり", "pos": "NOUN", "zh_meanings": ["利率", "利息"], "en_meanings": ["interest rate"], "jlpt": "N2"},
        {"lemma": "政策金利", "reading": "せいさくきんり", "pos": "NOUN", "zh_meanings": ["政策利率", "基准利率"], "en_meanings": ["policy interest rate"], "jlpt": "N1"},
        {"lemma": "引き上げる", "reading": "ひきあげる", "pos": "VERB", "zh_meanings": ["提高", "上调", "拉升"], "en_meanings": ["to raise", "to hike"], "jlpt": "N2"},
        {"lemma": "市場", "reading": "しじょう", "pos": "NOUN", "zh_meanings": ["市场", "行情"], "en_meanings": ["market"], "jlpt": "N3"},
        {"lemma": "期待", "reading": "きたい", "pos": "NOUN", "zh_meanings": ["期待", "预期"], "en_meanings": ["expectation"], "jlpt": "N3"},
        {"lemma": "影響", "reading": "えいきょう", "pos": "NOUN", "zh_meanings": ["影响"], "en_meanings": ["influence", "impact"], "jlpt": "N3"},
        {"lemma": "与える", "reading": "あたえる", "pos": "VERB", "zh_meanings": ["给予", "带来"], "en_meanings": ["to give", "to exert"], "jlpt": "N3"},
        {"lemma": "物価", "reading": "ぶっか", "pos": "NOUN", "zh_meanings": ["物价"], "en_meanings": ["prices of commodities"], "jlpt": "N3"},
        {"lemma": "上昇", "reading": "じょうしょう", "pos": "NOUN", "zh_meanings": ["上升", "上涨"], "en_meanings": ["rise", "ascent"], "jlpt": "N2"},
        {"lemma": "金融", "reading": "きんゆう", "pos": "NOUN", "zh_meanings": ["金融"], "en_meanings": ["finance"], "jlpt": "N2"},
        {"lemma": "緩和", "reading": "かんわ", "pos": "NOUN", "zh_meanings": ["宽松", "缓和"], "en_meanings": ["easing", "relaxation"], "jlpt": "N1"},
        {"lemma": "為替", "reading": "かわせ", "pos": "NOUN", "zh_meanings": ["汇率", "汇兑"], "en_meanings": ["foreign exchange"], "jlpt": "N1"},
        {"lemma": "円安", "reading": "えんやす", "pos": "NOUN", "zh_meanings": ["日元贬值"], "en_meanings": ["weak yen"], "jlpt": "N1"},
        {"lemma": "国債", "reading": "こくさい", "pos": "NOUN", "zh_meanings": ["国债"], "en_meanings": ["government bond"], "jlpt": "N1"},
        {"lemma": "利回り", "reading": "りまわり", "pos": "NOUN", "zh_meanings": ["收益率", "回报率"], "en_meanings": ["yield"], "jlpt": "N1"},
        {"lemma": "半導体", "reading": "はんどうたい", "pos": "NOUN", "zh_meanings": ["半导体"], "en_meanings": ["semiconductor"], "jlpt": "N1"},
        {"lemma": "推論", "reading": "すいろん", "pos": "NOUN", "zh_meanings": ["推理", "推断"], "en_meanings": ["inference"], "jlpt": "N1"},
        {"lemma": "高い", "reading": "たかい", "pos": "ADJ", "zh_meanings": ["高的", "昂贵的"], "en_meanings": ["high", "expensive"], "jlpt": "N5"},
        {"lemma": "発表", "reading": "はっぴょう", "pos": "NOUN", "zh_meanings": ["发表", "公布"], "en_meanings": ["announcement"], "jlpt": "N4"},
        # JMdict English-only fallback fixture entry (no zh_meanings)
        {"lemma": "乖離", "reading": "かいり", "pos": "NOUN", "zh_meanings": [], "en_meanings": ["divergence", "estrangement"], "jlpt": "N1"},
    ]


def _fixture_de_records() -> list[dict[str, Any]]:
    return [
        {"lemma": "Wachstum", "pos": "n", "gender_plural": "das", "ipa": "ˈvakstuːm", "zh_meanings": ["增长", "成长"], "en_meanings": ["growth"]},
        {"lemma": "Beschleunigung", "pos": "n", "gender_plural": "die, Pl. Beschleunigungen", "ipa": "bəˈʃlɔɪ̯nɪɡʊŋ", "zh_meanings": ["加速", "加速度"], "en_meanings": ["acceleration"]},
        {"lemma": "Gesetz", "pos": "n", "gender_plural": "das, Pl. Gesetze", "ipa": "ɡəˈzɛt͡s", "zh_meanings": ["法律", "法案"], "en_meanings": ["law", "statute"]},
        {"lemma": "Bund", "pos": "n", "gender_plural": "der, Pl. Bünde", "ipa": "bʊnt", "zh_meanings": ["联邦", "联盟"], "en_meanings": ["federation", "union"]},
        {"lemma": "Bank", "pos": "n", "gender_plural": "die, Pl. Banken", "ipa": "baŋk", "zh_meanings": ["银行"], "en_meanings": ["bank"]},
        {"lemma": "Note", "pos": "n", "gender_plural": "die, Pl. Noten", "ipa": "ˈnoːtə", "zh_meanings": ["钞票", "票据", "成绩"], "en_meanings": ["banknote", "note"]},
        {"lemma": "Notenbank", "pos": "n", "gender_plural": "die, Pl. Notenbanken", "ipa": "ˈnoːtn̩baŋk", "zh_meanings": ["中央银行", "央行"], "en_meanings": ["central bank"]},
        {"lemma": "Bundesbank", "pos": "n", "gender_plural": "die", "ipa": "ˈbʊndəsbaŋk", "zh_meanings": ["德国联邦银行"], "en_meanings": ["German Federal Bank"]},
        {"lemma": "Zins", "pos": "n", "gender_plural": "der, Pl. Zinsen", "ipa": "t͡sɪns", "zh_meanings": ["利率", "利息"], "en_meanings": ["interest", "interest rate"]},
        {"lemma": "Wende", "pos": "n", "gender_plural": "die, Pl. Wenden", "ipa": "ˈvɛndə", "zh_meanings": ["转折", "转向"], "en_meanings": ["turnaround", "pivot"]},
        {"lemma": "Zinswende", "pos": "n", "gender_plural": "die, Pl. Zinswenden", "ipa": "ˈt͡sɪnsvɛndə", "zh_meanings": ["利率转向"], "en_meanings": ["interest rate pivot"]},
        {"lemma": "Satz", "pos": "n", "gender_plural": "der, Pl. Sätze", "ipa": "zat͡s", "zh_meanings": ["比率", "句子"], "en_meanings": ["rate", "sentence"]},
        {"lemma": "Wirtschaft", "pos": "n", "gender_plural": "die, Pl. Wirtschaften", "ipa": "ˈvɪʁtʃaft", "zh_meanings": ["经济", "产业"], "en_meanings": ["economy"]},
        {"lemma": "Politik", "pos": "n", "gender_plural": "die, Pl. Politiken", "ipa": "poliˈtiːk", "zh_meanings": ["政治", "政策"], "en_meanings": ["politics", "policy"]},
        {"lemma": "Arbeit", "pos": "n", "gender_plural": "die, Pl. Arbeiten", "ipa": "ˈaʁbaɪ̯t", "zh_meanings": ["劳动", "就业"], "en_meanings": ["work", "labor"]},
        {"lemma": "Markt", "pos": "n", "gender_plural": "der, Pl. Märkte", "ipa": "maʁkt", "zh_meanings": ["市场"], "en_meanings": ["market"]},
        {"lemma": "Haushalt", "pos": "n", "gender_plural": "der, Pl. Haushalte", "ipa": "ˈhaʊ̯shalt", "zh_meanings": ["预算", "家庭"], "en_meanings": ["budget", "household"]},
        {"lemma": "Defizit", "pos": "n", "gender_plural": "das, Pl. Defizite", "ipa": "ˈdeːfit͡siːt", "zh_meanings": ["赤字", "逆差"], "en_meanings": ["deficit"]},
        {"lemma": "Kapital", "pos": "n", "gender_plural": "das, Pl. Kapitalien", "ipa": "kapiˈtaːl", "zh_meanings": ["资本", "资金"], "en_meanings": ["capital"]},
        {"lemma": "Finanz", "pos": "n", "gender_plural": "die, Pl. Finanzen", "ipa": "fiˈnant͡s", "zh_meanings": ["金融", "财政"], "en_meanings": ["finance"]},
        {"lemma": "Anleihe", "pos": "n", "gender_plural": "die, Pl. Anleihen", "ipa": "ˈanlaɪ̯ə", "zh_meanings": ["债券", "公债"], "en_meanings": ["bond"]},
        {"lemma": "Staat", "pos": "n", "gender_plural": "der, Pl. Staaten", "ipa": "ʃtaːt", "zh_meanings": ["国家", "政府"], "en_meanings": ["state"]},
        {"lemma": "Schuld", "pos": "n", "gender_plural": "die, Pl. Schulden", "ipa": "ʃʊlt", "zh_meanings": ["债务", "责任"], "en_meanings": ["debt", "guilt"]},
        {"lemma": "Rendite", "pos": "n", "gender_plural": "die, Pl. Renditen", "ipa": "ʁɛnˈdiːtə", "zh_meanings": ["收益率", "回报率"], "en_meanings": ["yield", "return"]},
        {"lemma": "Energie", "pos": "n", "gender_plural": "die, Pl. Energien", "ipa": "enɛʁˈɡiː", "zh_meanings": ["能源", "能量"], "en_meanings": ["energy"]},
        {"lemma": "Krise", "pos": "n", "gender_plural": "die, Pl. Krisen", "ipa": "ˈkʁiːzə", "zh_meanings": ["危机"], "en_meanings": ["crisis"]},
        {"lemma": "Sicherheit", "pos": "n", "gender_plural": "die, Pl. Sicherheiten", "ipa": "ˈzɪçɐhaɪ̯t", "zh_meanings": ["安全", "保障"], "en_meanings": ["security", "safety"]},
        {"lemma": "Kind", "pos": "n", "gender_plural": "das, Pl. Kinder", "ipa": "kɪnt", "zh_meanings": ["儿童", "孩子"], "en_meanings": ["child"]},
        {"lemma": "Garten", "pos": "n", "gender_plural": "der, Pl. Gärten", "ipa": "ˈɡaʁtn̩", "zh_meanings": ["花园", "园子"], "en_meanings": ["garden"]},
        {"lemma": "Schule", "pos": "n", "gender_plural": "die, Pl. Schulen", "ipa": "ˈʃuːlə", "zh_meanings": ["学校"], "en_meanings": ["school"]},
        {"lemma": "Buch", "pos": "n", "gender_plural": "das, Pl. Bücher", "ipa": "buːx", "zh_meanings": ["书", "书籍"], "en_meanings": ["book"]},
        {"lemma": "Kette", "pos": "n", "gender_plural": "die, Pl. Ketten", "ipa": "ˈkɛtə", "zh_meanings": ["链条", "连锁"], "en_meanings": ["chain"]},
        {"lemma": "liefern", "pos": "v", "gender_plural": "", "ipa": "ˈliːfɐn", "zh_meanings": ["供应", "交付"], "en_meanings": ["to deliver", "to supply"]},
        {"lemma": "steigen", "pos": "v", "gender_plural": "", "ipa": "ˈʃtaɪ̯ɡn̩", "zh_meanings": ["上升", "增长"], "en_meanings": ["to rise", "to climb"]},
        {"lemma": "erhöhen", "pos": "v", "gender_plural": "", "ipa": "ɛɐ̯ˈhøːən", "zh_meanings": ["提高", "增加"], "en_meanings": ["to raise", "to increase"]},
        {"lemma": "gehen", "pos": "v", "gender_plural": "", "ipa": "ˈɡeːən", "zh_meanings": ["走", "去"], "en_meanings": ["to go"]},
        {"lemma": "Änderung", "pos": "n", "gender_plural": "die, Pl. Änderungen", "ipa": "ˈɛndəʁʊŋ", "zh_meanings": ["变更", "修改"], "en_meanings": ["change", "amendment"]},
        # Non-compound long words (must NEVER be split at len // 2)
        {"lemma": "Untersuchung", "pos": "n", "gender_plural": "die, Pl. Untersuchungen", "ipa": "ʊntɐˈzuːxʊŋ", "zh_meanings": ["调查", "检查"], "en_meanings": ["investigation"]},
        {"lemma": "Verantwortung", "pos": "n", "gender_plural": "die, Pl. Verantwortungen", "ipa": "fɛɐ̯ˈʔantvɔʁtʊŋ", "zh_meanings": ["责任"], "en_meanings": ["responsibility"]},
        {"lemma": "Wahrscheinlichkeit", "pos": "n", "gender_plural": "die, Pl. Wahrscheinlichkeiten", "ipa": "vaːɐ̯ˈʃaɪ̯nlɪçkaɪ̯t", "zh_meanings": ["概率", "可能性"], "en_meanings": ["probability"]},
        {"lemma": "Entwicklung", "pos": "n", "gender_plural": "die, Pl. Entwicklungen", "ipa": "ɛntˈvɪklʊŋ", "zh_meanings": ["发展", "开发"], "en_meanings": ["development"]},
        # English-only fallback entry
        {"lemma": "Konjunktur", "pos": "n", "gender_plural": "die, Pl. Konjunkturen", "ipa": "kɔnjʊŋkˈtuːɐ̯", "zh_meanings": [], "en_meanings": ["economic cycle", "business trend"]},
    ]


def build_test_fixtures(
    out_dir: Path,
    langs: Sequence[str] = ("en", "ja", "de"),
) -> dict[str, Path]:
    """Generate small deterministic EN/JA/DE SQLite fixtures with ZERO network access."""
    out_dir.mkdir(parents=True, exist_ok=True)
    built: dict[str, Path] = {}
    for lang in langs:
        norm = lang.strip().lower()
        if norm == "en":
            target = out_dir / "en.sqlite"
            build_en_sqlite_from_rows(_fixture_en_rows(), target, source_label="test-fixture-en")
            built["en"] = target
        elif norm == "ja":
            target = out_dir / "ja.sqlite"
            build_ja_sqlite_from_records(_fixture_ja_records(), target, source_label="test-fixture-ja")
            built["ja"] = target
        elif norm == "de":
            target = out_dir / "de.sqlite"
            build_de_sqlite_from_records(_fixture_de_records(), target, source_label="test-fixture-de")
            built["de"] = target
    return built


# ---------------------------------------------------------------------------
# 5. Verification (--verify)
# ---------------------------------------------------------------------------


def verify_dicts(out_dir: Path, langs: Sequence[str] = ("en", "ja", "de")) -> bool:
    """Run sanity lookups across EN/JA/DE SQLite dictionaries via LocalDictionaryStore."""
    if str(WORKER_DIR) not in sys.path:
        sys.path.insert(0, str(WORKER_DIR))
    from pipelines.local_dictionary import LocalDictionaryStore  # noqa: PLC0415

    all_ok = True
    with LocalDictionaryStore(out_dir) as store:
        for lang in langs:
            norm = lang.strip().lower()
            if not store.has_dict(norm):
                print(f"[FAIL] {norm}: missing {store.db_path(norm)}")
                all_ok = False
                continue

            if norm == "en":
                checks = [
                    ("went", "go"),
                    ("gone", "go"),
                    ("series", "series"),
                    ("basis", "basis"),
                    ("mice", "mouse"),
                    ("having", "have"),
                    ("rising", "rise"),
                ]
                bad = [
                    f"{surf}->{got} (expected {exp})"
                    for surf, exp in checks
                    if (got := store.lemmatize_token(surf, "en")) != exp
                ]
                entry = store.lookup_base_entry("went", "en")
                if bad or not entry or not entry.get("baseMeanings"):
                    print(f"[FAIL] en: bad={bad} entry={entry}")
                    all_ok = False
                else:
                    print(
                        f"[OK]   en: went->{entry['lemma']} {entry['ipaOrReading']} "
                        f"{entry['baseMeanings'][:2]} (band={entry['freqBand']})"
                    )

            elif norm == "ja":
                toks = store.tokenize_sentence("日本銀行は政策金利を引き上げた。", "ja")
                spans_ok = all("日本銀行は政策金利を引き上げた。"[t["start"] : t["end"]] == t["surface"] for t in toks)
                entry = store.lookup_base_entry("金利", "ja") or store.lookup_base_entry("銀行", "ja")
                if not toks or not spans_ok or not entry or not entry.get("baseMeanings"):
                    print(f"[FAIL] ja: tokens={len(toks)} spans_ok={spans_ok} entry={entry}")
                    all_ok = False
                else:
                    print(
                        f"[OK]   ja: {entry['lemma']} ({entry['ipaOrReading']}) "
                        f"{entry['baseMeanings'][:2]} tokens={len(toks)}"
                    )

            elif norm == "de":
                lemma = store.lemmatize_token("Zinsen", "de")
                entry = store.lookup_base_entry("Zinsen", "de")
                parts = store.split_de_compound_dp("Wachstumsbeschleunigungsgesetz")
                if not entry or not entry.get("baseMeanings") or len(parts) < 2:
                    print(f"[FAIL] de: lemma={lemma} entry={entry} parts={parts}")
                    all_ok = False
                else:
                    part_str = " + ".join(f"{p['lemma']}({p['meaningZh']})" for p in parts)
                    print(
                        f"[OK]   de: Zinsen->{entry['lemma']} ({entry['genderOrPlural']}) "
                        f"{entry['baseMeanings'][:2]} | DP: {part_str}"
                    )
    return all_ok


# ---------------------------------------------------------------------------
# 6. CLI Entrypoint
# ---------------------------------------------------------------------------


def _parse_langs(raw: str) -> list[str]:
    langs = [item.strip().lower() for item in raw.split(",") if item.strip()]
    valid = {"en", "ja", "de"}
    unknown = [lang for lang in langs if lang not in valid]
    if unknown:
        raise SystemExit(f"Unsupported language(s): {', '.join(unknown)}. Expected subset of en,ja,de.")
    return list(dict.fromkeys(langs))


def _build_from_network_or_local(args: argparse.Namespace, langs: Sequence[str], out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yudu_dict_dl_") as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        zh_kaikki_cache: Path | None = None

        def _ensure_zh_kaikki() -> Path:
            nonlocal zh_kaikki_cache
            if zh_kaikki_cache is not None and zh_kaikki_cache.is_file():
                return zh_kaikki_cache
            zh_kaikki_cache = download_first_available(
                KAIKKI_ZH_URLS,
                tmp_dir / "zh-extract.jsonl.gz",
                timeout=args.timeout,
            )
            return zh_kaikki_cache

        for lang in langs:
            if lang == "en":
                if args.en_source:
                    src = Path(args.en_source)
                else:
                    urls = ECDICT_MINI_URLS if args.en_edition == "mini" else ECDICT_FULL_URLS
                    ext = ".zip" if urls[0].endswith(".zip") else ".csv"
                    src = download_first_available(urls, tmp_dir / f"ecdict{ext}", timeout=args.timeout)
                stats = build_en_sqlite_from_csv(src, out_dir / "en.sqlite")
                print(f"[BUILT] en.sqlite -> {stats}", flush=True)

            elif lang == "ja":
                kaikki_paths: list[Path] = []
                if args.ja_kaikki_source:
                    kaikki_paths.append(Path(args.ja_kaikki_source))
                else:
                    for fname, group_urls in KAIKKI_ZH_JA_URL_GROUPS:
                        try:
                            kaikki_paths.append(
                                download_first_available(group_urls, tmp_dir / fname, timeout=args.timeout)
                            )
                        except Exception as exc:
                            print(f"[WARN] zh-wiktionary JA split {fname} failed ({exc}).", flush=True)
                    if not kaikki_paths:
                        try:
                            kaikki_paths.append(_ensure_zh_kaikki())
                        except Exception as exc:
                            print(
                                f"[WARN] zh-wiktionary download failed ({exc}); trying EN Japanese Kaikki...",
                                flush=True,
                            )
                            kaikki_paths.append(
                                download_first_available(
                                    KAIKKI_JA_EN_URLS,
                                    tmp_dir / "ja-kaikki.jsonl.gz",
                                    timeout=args.timeout,
                                )
                            )
                jmdict_path: Path | None = None
                if args.ja_jmdict_source:
                    jmdict_path = Path(args.ja_jmdict_source)
                elif not args.skip_jmdict:
                    try:
                        jmdict_path = download_first_available(
                            JMDICT_EN_URLS,
                            tmp_dir / "JMdict_e.gz",
                            timeout=args.timeout,
                        )
                    except Exception as exc:
                        print(f"[WARN] JMdict download failed ({exc}); continuing with Kaikki only.", flush=True)
                stats = build_ja_sqlite_from_sources(kaikki_paths, jmdict_path, out_dir / "ja.sqlite")
                print(f"[BUILT] ja.sqlite -> {stats}", flush=True)

            elif lang == "de":
                kaikki_paths = []
                if args.de_source:
                    kaikki_paths.append(Path(args.de_source))
                else:
                    zh_de_ok = False
                    for fname, group_urls in KAIKKI_ZH_DE_URL_GROUPS:
                        try:
                            kaikki_paths.append(
                                download_first_available(group_urls, tmp_dir / fname, timeout=args.timeout)
                            )
                            zh_de_ok = True
                        except Exception as exc:
                            print(f"[WARN] zh-wiktionary DE split {fname} failed ({exc}).", flush=True)
                    if not zh_de_ok:
                        try:
                            kaikki_paths.append(_ensure_zh_kaikki())
                        except Exception as exc:
                            print(
                                f"[WARN] zh-wiktionary download failed ({exc}); using DE Kaikki only.",
                                flush=True,
                            )
                    kaikki_paths.append(
                        download_first_available(
                            KAIKKI_DE_URLS,
                            tmp_dir / "de-kaikki.jsonl.gz",
                            timeout=args.timeout,
                        )
                    )
                stats = build_de_sqlite_from_sources(kaikki_paths, out_dir / "de.sqlite")
                print(f"[BUILT] de.sqlite -> {stats}", flush=True)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Download & compile 0-Token local SQLite dictionaries (EN/JA/DE)."
    )
    parser.add_argument(
        "--langs",
        default="en,ja,de",
        help="Comma-separated languages to build/verify (default: en,ja,de).",
    )
    parser.add_argument(
        "--out-dir",
        default=str(DEFAULT_OUT_DIR),
        help="Output directory for SQLite files (default: .local_data/dicts).",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Run sanity lookup checks across built SQLite dictionaries.",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Skip downloading/building and only verify existing SQLite files in --out-dir.",
    )
    parser.add_argument(
        "--build-test-fixtures",
        metavar="DIR",
        default=None,
        help="Generate deterministic small SQLite fixtures in DIR with zero network access.",
    )
    parser.add_argument(
        "--en-edition",
        choices=("full", "mini"),
        default="full",
        help="ECDICT edition to download when --en-source is not provided (default: full).",
    )
    parser.add_argument("--en-source", default=None, help="Local ECDICT .csv/.csv.gz/.zip path.")
    parser.add_argument("--ja-kaikki-source", default=None, help="Local Kaikki JA .jsonl/.jsonl.gz path.")
    parser.add_argument("--ja-jmdict-source", default=None, help="Local JMdict .xml/.xml.gz path.")
    parser.add_argument("--skip-jmdict", action="store_true", help="Skip JMdict fallback download for JA.")
    parser.add_argument("--de-source", default=None, help="Local Kaikki DE .jsonl/.jsonl.gz path.")
    parser.add_argument("--timeout", type=float, default=120.0, help="HTTP timeout in seconds.")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    langs = _parse_langs(args.langs)

    if args.build_test_fixtures:
        fixture_dir = Path(args.build_test_fixtures)
        built = build_test_fixtures(fixture_dir, langs=langs)
        for lang, path in built.items():
            print(f"[FIXTURE] {lang}: {path} ({path.stat().st_size:,} bytes)")
        if args.verify:
            return 0 if verify_dicts(fixture_dir, langs=langs) else 1
        return 0

    out_dir = Path(args.out_dir)
    if not out_dir.is_absolute():
        out_dir = REPO_ROOT / out_dir

    if not args.verify_only:
        _build_from_network_or_local(args, langs, out_dir)

    if args.verify or args.verify_only:
        return 0 if verify_dicts(out_dir, langs=langs) else 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
