"""Comprehensive tests for PC-side 0-Token offline dictionary builder & morphology engine."""

from __future__ import annotations

from contextlib import closing
import gzip
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from typing import Any

import httpx
import pytest

from pipelines.local_dictionary import (
    DICT_DIR_ENV_VAR,
    LocalDictionaryStore,
    build_article_lexicon,
    get_default_dictionary_store,
    lemmatize_token,
    lookup_base_entry,
    reset_default_dictionary_store,
    split_de_compound_dp,
    tokenize_sentence,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build-local-dicts.py"


def _load_builder_module() -> Any:
    spec = importlib.util.spec_from_file_location("build_local_dicts_mod", BUILD_SCRIPT)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(scope="module")
def fixture_dict_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    out_dir = tmp_path_factory.mktemp("local_dicts_fixtures")
    proc = subprocess.run(
        [
            sys.executable,
            str(BUILD_SCRIPT),
            "--build-test-fixtures",
            str(out_dir),
            "--langs",
            "en,ja,de",
            "--verify",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert proc.returncode == 0, f"Fixture build/verify failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    return out_dir


@pytest.fixture()
def dict_store(fixture_dict_dir: Path) -> LocalDictionaryStore:
    store = LocalDictionaryStore(fixture_dict_dir)
    try:
        yield store
    finally:
        store.close()


# ---------------------------------------------------------------------------
# 1. CLI Builder, Schema, Exchange Expansion & Windows SOCKS Proxy Safety
# ---------------------------------------------------------------------------


def test_fixture_sqlite_schemas_and_tables(fixture_dict_dir: Path) -> None:
    en_db = fixture_dict_dir / "en.sqlite"
    ja_db = fixture_dict_dir / "ja.sqlite"
    de_db = fixture_dict_dir / "de.sqlite"
    assert en_db.is_file()
    assert ja_db.is_file()
    assert de_db.is_file()

    with closing(sqlite3.connect(str(en_db))) as conn:
        cols = [r[1] for r in conn.execute("PRAGMA table_info(entries)").fetchall()]
        assert cols == [
            "word",
            "phonetic",
            "pos",
            "translation",
            "definition",
            "exchange",
            "collins",
            "bnc",
            "frq",
        ]
        lm_cols = [r[1] for r in conn.execute("PRAGMA table_info(lemma_map)").fetchall()]
        assert lm_cols == ["form", "lemma"]
        went_map = conn.execute("SELECT lemma FROM lemma_map WHERE form = 'went'").fetchone()
        assert went_map == ("go",)

    with closing(sqlite3.connect(str(ja_db))) as conn:
        cols = [r[1] for r in conn.execute("PRAGMA table_info(entries)").fetchall()]
        assert cols == ["lemma", "reading", "pos", "zh_meanings", "en_meanings", "jlpt"]

    with closing(sqlite3.connect(str(de_db))) as conn:
        cols = [r[1] for r in conn.execute("PRAGMA table_info(entries)").fetchall()]
        assert cols == ["lemma", "pos", "gender_plural", "ipa", "zh_meanings", "en_meanings"]


def test_builder_parsers_csv_kaikki_jmdict(tmp_path: Path) -> None:
    builder = _load_builder_module()

    # 1. ECDICT CSV -> en.sqlite
    csv_path = tmp_path / "mini_ecdict.csv"
    csv_path.write_text(
        "word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio\n"
        "go,ɡəʊ,move away,\"v. 去; 走\\nn. 尝试\",v:90/n:10,5,1,zk,35,30,p:went/d:gone/i:going/3:goes,,\n"
        "mouse,maʊs,rodent,\"n. 老鼠; 鼠标\",n:100,3,1,zk,2900,2400,s:mice,,\n",
        encoding="utf-8",
    )
    en_out = tmp_path / "en.sqlite"
    en_stats = builder.build_en_sqlite_from_csv(csv_path, en_out)
    assert en_stats["entries"] == 2
    assert en_stats["lemma_map"] >= 5

    # 2. Kaikki JA JSONL + JMdict XML fallback -> ja.sqlite
    ja_jsonl = tmp_path / "ja_kaikki.jsonl"
    ja_jsonl.write_text(
        json.dumps(
            {
                "lang_code": "ja",
                "word": "利上げ",
                "pos": "noun",
                "forms": [{"form": "りあげ", "tags": ["hiragana"]}],
                "categories": ["JLPT N1"],
                "senses": [{"glosses": ["加息", "提高利率"]}],
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    jmdict_xml = tmp_path / "jmdict_sample.xml"
    jmdict_xml.write_text(
        """<?xml version="1.0" encoding="UTF-8"?>
        <JMdict>
          <entry>
            <k_ele><keb>利上げ</keb></k_ele>
            <r_ele><reb>りあげ</reb></r_ele>
            <sense><pos>noun</pos><gloss>interest rate hike</gloss></sense>
          </entry>
          <entry>
            <k_ele><keb>逆イールド</keb></k_ele>
            <r_ele><reb>ぎゃくイールド</reb></r_ele>
            <sense><pos>noun</pos><gloss>inverted yield curve</gloss></sense>
          </entry>
        </JMdict>
        """,
        encoding="utf-8",
    )
    ja_out = tmp_path / "ja.sqlite"
    ja_stats = builder.build_ja_sqlite_from_sources([ja_jsonl], jmdict_xml, ja_out)
    assert ja_stats["entries"] == 2

    # 3. Kaikki DE JSONL -> de.sqlite
    de_jsonl = tmp_path / "de_kaikki.jsonl"
    de_jsonl.write_text(
        json.dumps(
            {
                "lang_code": "de",
                "word": "Zins",
                "pos": "noun",
                "tags": ["masculine"],
                "forms": [{"form": "Zinsen", "tags": ["nominative", "plural"]}],
                "sounds": [{"ipa": "/t͡sɪns/"}],
                "senses": [{"glosses": ["利率", "interest rate"]}],
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    de_out = tmp_path / "de.sqlite"
    de_stats = builder.build_de_sqlite_from_sources([de_jsonl], de_out)
    assert de_stats["entries"] == 1

    with LocalDictionaryStore(tmp_path) as store:
        assert store.lemmatize_token("went", "en") == "go"
        assert store.lemmatize_token("mice", "en") == "mouse"
        ja_zh = store.lookup_base_entry("利上げ", "ja")
        assert ja_zh is not None
        assert ja_zh["baseMeanings"] == ["加息", "提高利率"]
        assert ja_zh["freqBand"] == "N1"
        ja_en_fallback = store.lookup_base_entry("逆イールド", "ja")
        assert ja_en_fallback is not None
        assert ja_en_fallback["baseMeanings"] == ["inverted yield curve"]
        de_entry = store.lookup_base_entry("Zins", "de")
        assert de_entry is not None
        assert de_entry["genderOrPlural"] == "der, Pl. Zinsen"
        assert de_entry["ipaOrReading"] == "/t͡sɪns/"
        assert de_entry["baseMeanings"] == ["利率"]


def test_windows_socks5_proxy_safety(monkeypatch: pytest.MonkeyPatch) -> None:
    builder = _load_builder_module()
    monkeypatch.setenv("ALL_PROXY", "socks5://127.0.0.1:7890")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:7890")

    orig_find_spec = importlib.util.find_spec

    def _fake_find_spec(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "socksio":
            return None
        return orig_find_spec(name, *args, **kwargs)

    monkeypatch.setattr(importlib.util, "find_spec", _fake_find_spec)
    assert builder._needs_socks_workaround() is True
    assert builder.resolve_http_proxy_url() == "http://127.0.0.1:7890"
    client = builder.build_safe_http_client(timeout=10.0)
    try:
        assert isinstance(client, httpx.Client)
    finally:
        client.close()


# ---------------------------------------------------------------------------
# 2. EN Irregular & Invariant Lemmatization
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("surface", "expected"),
    [
        ("went", "go"),
        ("Went", "go"),
        ("gone", "go"),
        ("going", "go"),
        ("goes", "go"),
        ("series", "series"),
        ("basis", "basis"),
        ("bases", "basis"),
        ("mice", "mouse"),
        ("having", "have"),
        ("rising", "rise"),
        ("rose", "rise"),
        ("risen", "rise"),
        ("pared", "pare"),
        ("paring", "pare"),
        ("better", "good"),
        ("best", "good"),
        ("children", "child"),
        ("brought", "bring"),
        ("thought", "think"),
        ("market's", "market"),
    ],
)
def test_en_irregular_and_invariant_lemmatization(
    dict_store: LocalDictionaryStore,
    surface: str,
    expected: str,
) -> None:
    assert dict_store.lemmatize_token(surface, "en") == expected


# ---------------------------------------------------------------------------
# 3. JA fugashi Tokenization, Exact Span Alignment & Hiragana Furigana Readings
# ---------------------------------------------------------------------------


def test_ja_tokenization_exact_spans_and_readings(dict_store: LocalDictionaryStore) -> None:
    sentence = "日本銀行は政策金利を0.25%へ引き上げ、市場の期待に影響を与えた。"
    tokens = dict_store.tokenize_sentence(sentence, "ja")
    assert len(tokens) >= 12

    prev_end = 0
    for tok in tokens:
        assert set(tok.keys()) == {"surface", "lemma", "pos", "reading", "start", "end", "isPunct"}
        start, end = tok["start"], tok["end"]
        assert 0 <= start < end <= len(sentence)
        assert start >= prev_end
        assert sentence[start:end] == tok["surface"]
        prev_end = end

    by_surface = {tok["surface"]: tok for tok in tokens}
    # Kanji words must carry hiragana readings for furigana
    assert by_surface["銀行"]["reading"] == "ぎんこう"
    assert by_surface["政策"]["reading"] == "せいさく"
    assert by_surface["金利"]["reading"] == "きんり"
    assert by_surface["引き上げ"]["lemma"] == "引き上げる"
    assert by_surface["引き上げ"]["reading"] == "ひきあげ"
    assert by_surface["与え"]["lemma"] == "与える"
    assert by_surface["与え"]["reading"] == "あたえ"
    # Pure hiragana & punctuation must NOT emit redundant furigana
    assert by_surface["は"]["reading"] is None
    assert by_surface["。"]["isPunct"] is True
    assert by_surface["。"]["reading"] is None

    # Conjugated verb lemmatization
    assert dict_store.lemmatize_token("引き上げた", "ja") == "引き上げる"
    assert dict_store.lemmatize_token("与えた", "ja") == "与える"


def test_en_and_de_sentence_tokenization_exact_spans(dict_store: LocalDictionaryStore) -> None:
    en_sent = "The central bank pared rates by 0.25% after inflation went lower."
    en_tokens = dict_store.tokenize_sentence(en_sent, "en")
    assert len(en_tokens) >= 10
    for tok in en_tokens:
        assert en_sent[tok["start"] : tok["end"]] == tok["surface"]
    en_by_surf = {t["surface"]: t for t in en_tokens}
    assert en_by_surf["pared"]["lemma"] == "pare"
    assert en_by_surf["went"]["lemma"] == "go"
    assert en_by_surf["0.25%"]["pos"] == "NUM"
    assert en_by_surf["."]["isPunct"] is True

    de_sent = "Die Bundesbank erhöht die Zinsen trotz Haushaltsdefizit."
    de_tokens = dict_store.tokenize_sentence(de_sent, "de")
    assert len(de_tokens) >= 7
    for tok in de_tokens:
        assert de_sent[tok["start"] : tok["end"]] == tok["surface"]
    de_by_surf = {t["surface"]: t for t in de_tokens}
    assert de_by_surf["Zinsen"]["lemma"] == "Zins"
    assert de_by_surf["erhöht"]["lemma"] == "erhöhen"
    assert de_by_surf["."]["isPunct"] is True


# ---------------------------------------------------------------------------
# 4. DE DP Compound Splitting (Valid Compounds vs Non-Compounds)
# ---------------------------------------------------------------------------


def test_de_dp_compound_splitting_valid_fugen_cases(dict_store: LocalDictionaryStore) -> None:
    # -s- Fugen multi-part compound
    parts = dict_store.split_de_compound_dp("Wachstumsbeschleunigungsgesetz")
    assert [p["lemma"] for p in parts] == ["Wachstum", "Beschleunigung", "Gesetz"]
    assert "".join(p["part"] for p in parts) == "Wachstumsbeschleunigungsgesetz"
    assert all(p["meaningZh"] for p in parts)

    # -es- Fugen
    bb_parts = dict_store.split_de_compound_dp("Bundesbank")
    assert [p["lemma"] for p in bb_parts] == ["Bund", "Bank"]
    assert all(p["meaningZh"] for p in bb_parts)

    # -n- Fugen
    nb_parts = dict_store.split_de_compound_dp("Notenbank")
    assert [p["lemma"] for p in nb_parts] == ["Note", "Bank"]

    # -er- Fugen
    kg_parts = dict_store.split_de_compound_dp("Kindergarten")
    assert [p["lemma"] for p in kg_parts] == ["Kind", "Garten"]

    # -e elision
    sb_parts = dict_store.split_de_compound_dp("Schulbuch")
    assert [p["lemma"] for p in sb_parts] == ["Schule", "Buch"]

    # Verb stem + plural final head
    lk_parts = dict_store.split_de_compound_dp("Lieferketten")
    assert [p["lemma"] for p in lk_parts] == ["liefern", "Kette"]

    # Plural final head + -s- Fugen
    sa_parts = dict_store.split_de_compound_dp("Staatsanleihen")
    assert [p["lemma"] for p in sa_parts] == ["Staat", "Anleihe"]

    # Hyphenated compound
    hy_parts = dict_store.split_de_compound_dp("EU-Zinspolitik")
    assert [p["lemma"] for p in hy_parts] == ["EU", "Zins", "Politik"]


@pytest.mark.parametrize(
    "non_compound",
    [
        "Untersuchung",
        "Verantwortung",
        "Wahrscheinlichkeit",
        "Entwicklung",
        "Xyzabcdefquuxfoobar",
        "Blablablubberwort",
        "Bank",
        "Zins",
        "",
    ],
)
def test_de_dp_never_blindly_splits_non_compounds_or_unknowns(
    dict_store: LocalDictionaryStore,
    non_compound: str,
) -> None:
    assert dict_store.split_de_compound_dp(non_compound) == []


# ---------------------------------------------------------------------------
# 5. Base Entry Lookups Across EN / JA / DE
# ---------------------------------------------------------------------------


def test_lookup_base_entry_en_ja_de(dict_store: LocalDictionaryStore) -> None:
    en = dict_store.lookup_base_entry("went", "en")
    assert en is not None
    assert en["lemma"] == "go"
    assert en["pos"] == "v"
    assert en["ipaOrReading"] == "/ɡəʊ/"
    assert en["genderOrPlural"] is None
    assert 1 <= len(en["baseMeanings"]) <= 3
    assert en["freqBand"] == "top1k"

    ja = dict_store.lookup_base_entry("引き上げた", "ja")
    assert ja is not None
    assert ja["lemma"] == "引き上げる"
    assert ja["ipaOrReading"] == "ひきあげる"
    assert "提高" in ja["baseMeanings"]
    assert ja["freqBand"] == "N2"

    # JA kana-only lookup fallback
    ja_kana = dict_store.lookup_base_entry("ぎんこう", "ja")
    assert ja_kana is not None
    assert ja_kana["lemma"] == "銀行"

    # JA JMdict English-only fallback when zh_meanings is empty
    ja_en_only = dict_store.lookup_base_entry("乖離", "ja")
    assert ja_en_only is not None
    assert ja_en_only["baseMeanings"] == ["divergence", "estrangement"]

    # DE inflected plural + umlaut case-insensitive lookup
    de = dict_store.lookup_base_entry("Zinsen", "de")
    assert de is not None
    assert de["lemma"] == "Zins"
    assert de["genderOrPlural"] == "der, Pl. Zinsen"
    assert de["ipaOrReading"] == "/t͡sɪns/"
    assert "利率" in de["baseMeanings"]

    de_umlaut = dict_store.lookup_base_entry("änderung", "de")
    assert de_umlaut is not None
    assert de_umlaut["lemma"] == "Änderung"
    assert "变更" in de_umlaut["baseMeanings"]

    # DE English-only fallback
    de_en_only = dict_store.lookup_base_entry("Konjunktur", "de")
    assert de_en_only is not None
    assert de_en_only["baseMeanings"] == ["economic cycle", "business trend"]


# ---------------------------------------------------------------------------
# 6. Per-Article Lexicon Compactness & Gzip Size (<25KB for ~450 entries)
# ---------------------------------------------------------------------------


def test_build_article_lexicon_compactness_and_gzip_budget(
    dict_store: LocalDictionaryStore,
    fixture_dict_dir: Path,
) -> None:
    # Pull 460 distinct content words from en.sqlite to form a long multi-paragraph article
    with closing(sqlite3.connect(str(fixture_dict_dir / "en.sqlite"))) as conn:
        words = [
            r[0]
            for r in conn.execute(
                "SELECT word FROM entries WHERE word NOT IN ('went', 'gone', 'have') ORDER BY word LIMIT 465"
            ).fetchall()
        ]
    assert len(words) >= 450

    paragraphs = [
        " ".join(words[i : i + 30]) + "."
        for i in range(0, len(words), 30)
    ]
    lexicon = dict_store.build_article_lexicon(paragraphs, "en", max_entries=600)
    assert len(lexicon) >= 450

    for key, entry in lexicon.items():
        assert entry["lemma"] == key
        assert 1 <= len(entry["baseMeanings"]) <= 3
        assert set(entry.keys()) == {
            "lemma",
            "pos",
            "ipaOrReading",
            "genderOrPlural",
            "baseMeanings",
            "freqBand",
        }

    raw_json = json.dumps(lexicon, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz_bytes = gzip.compress(raw_json, compresslevel=9)
    assert len(gz_bytes) < 25 * 1024, f"Expected gzip size < 25KB for ~450 entries, got {len(gz_bytes)} bytes"

    # Verify max_entries cap
    capped = dict_store.build_article_lexicon(paragraphs, "en", max_entries=25)
    assert len(capped) == 25

    # Verify JA & DE articleLexicon packaging (including DE DP compound synthesis)
    ja_lex = dict_store.build_article_lexicon(
        ["日本銀行は政策金利を引き上げ、市場の期待に影響を与えた。"],
        "ja",
    )
    assert "金利" in ja_lex
    assert "引き上げる" in ja_lex

    de_lex = dict_store.build_article_lexicon(
        ["Die Bundesbank diskutiert das Wachstumsbeschleunigungsgesetz und steigende Zinsen."],
        "de",
    )
    assert "Zins" in de_lex
    assert "Wachstumsbeschleunigungsgesetz" in de_lex
    assert "增长" in de_lex["Wachstumsbeschleunigungsgesetz"]["baseMeanings"][0]


# ---------------------------------------------------------------------------
# 7. Graceful Missing-SQLite Fallback & Singleton Env Var Resolution
# ---------------------------------------------------------------------------


def test_graceful_missing_sqlite_degradation(tmp_path: Path) -> None:
    empty_dir = tmp_path / "nonexistent_dicts"
    with LocalDictionaryStore(empty_dir) as store:
        assert store.dict_available is False
        meta = store.status_metadata()
        assert meta["dict_available"] is False
        assert meta["languages"] == {"en": False, "ja": False, "de": False}

        # EN irregular/invariant lemmatization still works cleanly without SQLite
        assert store.lemmatize_token("went", "en") == "go"
        assert store.lemmatize_token("gone", "en") == "go"
        assert store.lemmatize_token("series", "en") == "series"
        assert store.lemmatize_token("basis", "en") == "basis"
        assert store.lemmatize_token("mice", "en") == "mouse"
        assert store.lemmatize_token("having", "en") == "have"
        assert store.lemmatize_token("rising", "en") == "rise"
        assert store.lemmatize_token("pared", "en") == "pare"

        # JA fugashi tokenization & lemmatization still work without ja.sqlite
        ja_sent = "日本銀行は金利を引き上げた。"
        ja_tokens = store.tokenize_sentence(ja_sent, "ja")
        assert all(ja_sent[t["start"] : t["end"]] == t["surface"] for t in ja_tokens)
        assert store.lemmatize_token("引き上げた", "ja") == "引き上げる"

        # DE DP compound splitter uses curated fallback stem table & still never splits unknowns
        parts = store.split_de_compound_dp("Wachstumsbeschleunigungsgesetz")
        assert [p["lemma"] for p in parts] == ["Wachstum", "Beschleunigung", "Gesetz"]
        assert all(p["meaningZh"] for p in parts)
        assert store.split_de_compound_dp("Xyzabcdefquuxfoobar") == []

        # Lookups and lexicon return clean None / {} without raising
        assert store.lookup_base_entry("went", "en") is None
        assert store.lookup_base_entry("金利", "ja") is None
        assert store.lookup_base_entry("Zins", "de") is None
        assert store.build_article_lexicon(["The bank went up."], "en") == {}


def test_default_dictionary_store_singleton_and_wrappers(
    fixture_dict_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(DICT_DIR_ENV_VAR, str(fixture_dict_dir))
    reset_default_dictionary_store()
    try:
        store_a = get_default_dictionary_store()
        store_b = get_default_dictionary_store()
        assert store_a is store_b
        assert store_a.dict_available is True

        assert lemmatize_token("went", "en") == "go"
        assert lookup_base_entry("Zinsen", "de")["lemma"] == "Zins"
        assert len(split_de_compound_dp("Bundesbank")) == 2
        toks = tokenize_sentence("Rates went higher.", "en")
        assert toks[1]["lemma"] == "go"
        lex = build_article_lexicon(["Rates went higher on a solid basis."], "en")
        assert "basis" in lex
    finally:
        reset_default_dictionary_store()
