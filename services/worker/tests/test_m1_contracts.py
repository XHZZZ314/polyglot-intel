"""M1 contract, SQL schema, env/config, and pure-CPU verification tests."""

from __future__ import annotations

import copy
import datetime as dt
import json
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tomllib
from typing import Any

import jsonschema
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import ValidationError
import pytest
import sqlglot

from config import DEFAULT_USER_ID, UserCognitiveProfile, WorkerSettings, load_settings
from schemas import (
    ArticleBundleResponse,
    ArticleListResponse,
    AudioTrack,
    BunsetsuToken,
    CommuteFlagRow,
    CommuteInboxResponse,
    CompoundSplit,
    ConceptLedgerRow,
    CreateCommuteFlagRequest,
    CreateCommuteFlagResponse,
    DashboardMetricsResponse,
    DeAtomic,
    DiglotToken,
    DossierListResponse,
    DossierPurifyRequest,
    DossierPurifyResponse,
    DossierRow,
    ExecutivePulse,
    ExportMarkdownResponse,
    FsrsEventItem,
    FsrsEventsRequest,
    FsrsEventsResponse,
    HealthResponse,
    IngestBookmarkletRequest,
    IngestPdfMeta,
    IngestUrlRequest,
    JaAtomic,
    JaDeMorphology,
    LexicalLedgerRow,
    MetabolizeResponse,
    RunFlagPrewarmerResponse,
    RunIngestRequest,
    RunIngestResponse,
    SatzklammerArc,
    SentenceXray,
    SourceMeta,
    SourceSubscriptionRow,
    StudyArticleRow,
    StudyBundle,
    StudyParagraph,
    StudySentence,
    StudyTarget,
    SyntaxArc,
    ThesisCardRow,
    TrackARequest,
    TrackAResponse,
    TrackBRequest,
    TrackBResponse,
    TriLingualRelayAttach,
    TtsPreviewRequest,
    TtsPreviewResponse,
    UserProfileRow,
    UserScopedRequest,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
SPEC_PATH = REPO_ROOT / "SPEC.md"
SCHEMA_PATH = REPO_ROOT / "packages" / "contracts" / "study-bundle.schema.json"
TYPES_PATH = REPO_ROOT / "packages" / "contracts" / "types.ts"
CONTRACTS_DIR = REPO_ROOT / "packages" / "contracts"
SQL_PATH = REPO_ROOT / "supabase" / "migrations" / "0001_initial_schema.sql"
ENV_EXAMPLE_PATH = REPO_ROOT / ".env.example"
PYPROJECT_PATH = REPO_ROOT / "services" / "worker" / "pyproject.toml"


def _load_canonical_spec_bundle() -> dict[str, Any]:
    spec_text = SPEC_PATH.read_text(encoding="utf-8")
    match = re.search(
        r"## 5\. 标准学习包协议.*?```json\s*(\{.*?\})\s*```",
        spec_text,
        flags=re.DOTALL,
    )
    assert match is not None, "Could not locate SPEC.md §5 StudyBundle JSON block"
    return json.loads(match.group(1))


def _load_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def _validate_json_schema(payload: dict[str, Any], schema: dict[str, Any]) -> None:
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    validator.validate(payload)


def _find_tsc() -> str:
    candidates = [
        CONTRACTS_DIR / "node_modules" / ".bin" / "tsc.cmd",
        CONTRACTS_DIR / "node_modules" / ".bin" / "tsc",
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    found = shutil.which("tsc")
    assert found is not None, "TypeScript compiler (tsc) not found; run npm install in packages/contracts"
    return found


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        values[key.strip()] = val.strip()
    return values


def _extract_table_block(sql_text: str, table_name: str) -> str:
    match = re.search(
        rf"CREATE TABLE {re.escape(table_name)}\s*\((.*?)\);",
        sql_text,
        flags=re.DOTALL,
    )
    assert match is not None, f"Missing CREATE TABLE {table_name}"
    return match.group(1)


def _convert_postgres_ddl_to_sqlite(sql_text: str) -> str:
    # Remove block comments (RLS template), line comments, CREATE EXTENSION, seed INSERT, and PL/pgSQL function.
    cleaned = re.sub(r"/\*.*?\*/", "", sql_text, flags=re.DOTALL)
    cleaned = re.sub(
        r"CREATE OR REPLACE FUNCTION\s+metabolize_expired_articles.*?\$\$\s*LANGUAGE\s+plpgsql;",
        "",
        cleaned,
        flags=re.DOTALL,
    )
    cleaned = re.sub(r"CREATE EXTENSION[^;]*;", "", cleaned)
    cleaned = re.sub(r"INSERT INTO user_profiles.*?;", "", cleaned, flags=re.DOTALL)

    replacements = [
        ("::jsonb", ""),
        ("UUID PRIMARY KEY DEFAULT gen_random_uuid()", "TEXT PRIMARY KEY"),
        ("UUID PRIMARY KEY", "TEXT PRIMARY KEY"),
        ("UUID NOT NULL", "TEXT NOT NULL"),
        ("UUID", "TEXT"),
        ("TIMESTAMPTZ", "TEXT"),
        ("TEXT[]", "TEXT"),
        ("JSONB", "TEXT"),
        ("SMALLINT", "INTEGER"),
        ("INT ", "INTEGER "),
        ("BOOLEAN", "INTEGER"),
        ("TRUE", "1"),
        ("FALSE", "0"),
        ("(NOW() + INTERVAL '3 days')", "CURRENT_TIMESTAMP"),
        ("NOW()", "CURRENT_TIMESTAMP"),
    ]
    for old, new in replacements:
        cleaned = cleaned.replace(old, new)
    return cleaned


# ---------------------------------------------------------------------------
# Group 1: StudyBundle v1.0 & FastAPI DTO Parity Tests (F01)
# ---------------------------------------------------------------------------


def test_canonical_payload_matches_json_schema() -> None:
    canonical = _load_canonical_spec_bundle()
    schema = _load_schema()
    _validate_json_schema(canonical, schema)


def test_canonical_payload_pydantic_roundtrip_exact_parity() -> None:
    canonical = _load_canonical_spec_bundle()
    schema = _load_schema()

    bundle = StudyBundle.model_validate(canonical)
    assert bundle.bundleVersion == "1.0"
    assert bundle.articleId == "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
    assert bundle.paragraphs[0].sentences[0].targets[0].lemma == "entrench"
    assert bundle.triLingualRelayAttach is not None
    assert bundle.triLingualRelayAttach.jaAtomic is not None
    assert bundle.triLingualRelayAttach.jaAtomic.verbLego[0].surface == "整いつつある"
    assert bundle.triLingualRelayAttach.deAtomic is not None
    assert bundle.triLingualRelayAttach.deAtomic.satzklammerArc is not None
    assert (
        bundle.triLingualRelayAttach.deAtomic.satzklammerArc.label
        == "hat ... signalisiert (释放了信号)"
    )

    dumped = bundle.model_dump(mode="json", by_alias=True)
    assert dumped == canonical
    _validate_json_schema(dumped, schema)

    reloaded = StudyBundle.model_validate_json(bundle.model_dump_json(by_alias=True))
    assert reloaded == bundle


def test_study_bundle_variants_for_all_render_modes() -> None:
    canonical = _load_canonical_spec_bundle()
    schema = _load_schema()

    # 1. PULSE_CARD with null optional tracks
    pulse = copy.deepcopy(canonical)
    pulse["renderMode"] = "PULSE_CARD"
    pulse["audioTrack"] = None
    pulse["triLingualRelayAttach"] = None
    pulse["paragraphs"] = []
    _validate_json_schema(pulse, schema)
    assert StudyBundle.model_validate(pulse).model_dump(mode="json", by_alias=True) == pulse

    # 2. DIGLOT_WEAVE with jaDeMorphology.diglotTokens + SyntaxArc
    diglot = copy.deepcopy(canonical)
    diglot["lang"] = "de"
    diglot["renderMode"] = "DIGLOT_WEAVE"
    diglot["paragraphs"][0]["sentences"][0]["xray"]["syntaxArcs"] = [
        {
            "fromRange": [14, 17],
            "toRange": [67, 79],
            "label": "hat ... signalisiert",
            "kind": "satzklammer",
        }
    ]
    diglot["paragraphs"][0]["sentences"][0]["jaDeMorphology"] = {
        "compoundSplits": [
            {"word": "Zinswende", "parts": ["Zins", "Wende"], "meaningZh": "利率转向"}
        ],
        "satzklammerArc": {
            "auxRange": [14, 17],
            "verbEndRange": [67, 79],
            "label": "hat ... signalisiert",
        },
        "activatedPhonemes": ["z", "ei"],
        "diglotTokens": [
            {"surface": "Die Notenbank", "lang": "de", "reading": None, "gloss": "央行"},
            {"surface": "释放了信号", "lang": "zh", "reading": None, "gloss": None},
        ],
    }
    _validate_json_schema(diglot, schema)
    diglot_dumped = StudyBundle.model_validate(diglot).model_dump(mode="json", by_alias=True)
    _validate_json_schema(diglot_dumped, schema)
    assert diglot_dumped["paragraphs"][0]["sentences"][0]["jaDeMorphology"]["diglotTokens"][0]["surface"] == "Die Notenbank"

    # 3. ATOMIC_HEADLINE (tri_relay)
    atomic = copy.deepcopy(canonical)
    atomic["lang"] = "tri_relay"
    atomic["renderMode"] = "ATOMIC_HEADLINE"
    atomic["paragraphs"] = []
    _validate_json_schema(atomic, schema)
    atomic_dumped = StudyBundle.model_validate(atomic).model_dump(mode="json", by_alias=True)
    _validate_json_schema(atomic_dumped, schema)
    assert atomic_dumped["lang"] == "tri_relay"


def test_python_constructed_study_bundle_roundtrips_json_schema() -> None:
    schema = _load_schema()
    published = dt.datetime(2026, 11, 26, 0, 0, 0, tzinfo=dt.timezone.utc)
    article_id = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"

    # 1. PULSE_CARD constructed directly in Python
    pulse_bundle = StudyBundle(
        articleId=article_id,
        lang="en",
        renderMode="PULSE_CARD",
        domain="finance",
        title="Pulse Card Test",
        sourceMeta=SourceMeta(
            publisher="BIS",
            publishedAt=published,
            originalUrl=None,
            hasLocalPdf=False,
        ),
        executivePulse=ExecutivePulse(
            coreThesis="Short policy rate pulse.",
            causalChain=["Wage stickiness", "Higher yields"],
            knownConceptsFolded=[],
        ),
        audioTrack=None,
        paragraphs=[],
        triLingualRelayAttach=None,
    )
    pulse_json = pulse_bundle.model_dump(mode="json")
    _validate_json_schema(pulse_json, schema)
    assert StudyBundle.model_validate(pulse_json) == pulse_bundle

    # 2. DIGLOT_WEAVE with partial JaDeMorphology + SyntaxArc without kind
    arc = SyntaxArc(fromRange=(0, 2), toRange=(3, 8), label="arc")
    arc_json = arc.model_dump(mode="json")
    assert "kind" not in arc_json
    Draft202012Validator({"$defs": schema["$defs"], "$ref": "#/$defs/SyntaxArc"}).validate(arc_json)

    morph = JaDeMorphology(activatedKana=["あ"])
    morph_json = morph.model_dump(mode="json")
    assert set(morph_json.keys()) == {"activatedKana", "satzklammerArc"}
    Draft202012Validator({"$defs": schema["$defs"], "$ref": "#/$defs/JaDeMorphology"}).validate(morph_json)

    diglot_bundle = StudyBundle(
        articleId=article_id,
        lang="ja",
        renderMode="DIGLOT_WEAVE",
        domain="finance",
        title="Diglot Test",
        sourceMeta=SourceMeta(
            publisher="NHK",
            publishedAt=published,
            originalUrl=None,
            hasLocalPdf=False,
        ),
        executivePulse=ExecutivePulse(
            coreThesis="T",
            causalChain=[],
            knownConceptsFolded=[],
        ),
        paragraphs=[
            StudyParagraph(
                pid="p1",
                isFoldedL1Concept=False,
                audioStartSec=0.0,
                audioEndSec=1.0,
                inlineAssets=[],
                sentences=[
                    StudySentence(
                        sid="s1",
                        audioStartSec=0.0,
                        audioEndSec=1.0,
                        rawText="日銀 hikes",
                        zhTranslation="日本央行加息",
                        xray=SentenceXray(
                            subjectRanges=[],
                            verbRanges=[],
                            objectRanges=[],
                            dimClauseRanges=[],
                            syntaxArcs=[arc],
                        ),
                        targets=[],
                        jaDeMorphology=JaDeMorphology(
                            diglotTokens=[DiglotToken(surface="日銀", lang="ja")]
                        ),
                    )
                ],
            )
        ],
    )
    diglot_json = diglot_bundle.model_dump(mode="json")
    _validate_json_schema(diglot_json, schema)
    _validate_json_schema(json.loads(diglot_bundle.model_dump_json()), schema)

    # 3. ATOMIC_HEADLINE (tri_relay) constructed directly in Python
    atomic_bundle = StudyBundle(
        articleId=article_id,
        lang="tri_relay",
        renderMode="ATOMIC_HEADLINE",
        domain="ai",
        title="Trilingual Relay",
        sourceMeta=SourceMeta(
            publisher="Nikkei / FAZ",
            publishedAt=published,
            originalUrl="https://example.com/relay",
            hasLocalPdf=False,
        ),
        executivePulse=ExecutivePulse(
            coreThesis="Cross-lingual atomic relay.",
            causalChain=["Signal"],
            knownConceptsFolded=["llm_scaling"],
        ),
        audioTrack=AudioTrack(r2Key="users/u/bundles/a/narration.opus", durationSec=12.5),
        paragraphs=[],
        triLingualRelayAttach=TriLingualRelayAttach(
            jaAtomic=JaAtomic(
                headline="日銀が追加利上げを示唆",
                audioStartSec=0.0,
                audioEndSec=6.0,
                bunsetsuTokens=[
                    BunsetsuToken(surface="日銀が", reading="にちぎんが", gloss="日本央行", hideFurigana=False)
                ],
                verbLego=[],
                falseFriends=[],
                activatedKana=["に", "ち", "ぎ", "ん"],
            ),
            deAtomic=DeAtomic(
                headline="Die Notenbank hat eine Zinswende signalisiert.",
                audioStartSec=6.0,
                audioEndSec=12.5,
                compoundSplits=[
                    CompoundSplit(word="Zinswende", parts=["Zins", "Wende"], meaningZh="利率转向")
                ],
                satzklammerArc=SatzklammerArc(
                    auxRange=(14, 17),
                    verbEndRange=(34, 46),
                    label="hat ... signalisiert",
                ),
                activatedPhonemes=["z", "ei"],
            ),
        ),
    )
    atomic_json = atomic_bundle.model_dump(mode="json")
    _validate_json_schema(atomic_json, schema)
    assert StudyBundle.model_validate(atomic_json) == atomic_bundle


def test_typescript_contracts_compile_and_accept_canonical(tmp_path: Path) -> None:
    tsc = _find_tsc()

    # 1. Project typecheck in packages/contracts
    base_res = subprocess.run(
        [tsc, "--noEmit", "-p", str(CONTRACTS_DIR / "tsconfig.json")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert base_res.returncode == 0, f"tsc failed:\n{base_res.stdout}\n{base_res.stderr}"

    # 2. Positive canonical + variant fixture check against types.ts
    canonical = _load_canonical_spec_bundle()
    types_import = (CONTRACTS_DIR / "types").as_posix()
    valid_ts = tmp_path / "valid_canonical.ts"
    valid_ts.write_text(
        (
            f'import type {{\n'
            "  StudyBundle,\n"
            "  NativeAudioBridgePlugin,\n"
            "  ArticleListResponse,\n"
            "  IngestUrlRequest,\n"
            "  IngestBookmarkletRequest,\n"
            "  IngestPdfMeta,\n"
            "  RunIngestRequest,\n"
            "  RunIngestResponse,\n"
            "  RunFlagPrewarmerResponse,\n"
            "  MetabolizeResponse,\n"
            "  CommuteInboxResponse,\n"
            "  CreateCommuteFlagRequest,\n"
            "  CreateCommuteFlagResponse,\n"
            "  FsrsEventsRequest,\n"
            "  FsrsEventsResponse,\n"
            "  TrackARequest,\n"
            "  TrackBRequest,\n"
            "  TtsPreviewRequest,\n"
            "  DossierListResponse,\n"
            "  DossierPurifyRequest,\n"
            "  DossierPurifyResponse,\n"
            "  ExportMarkdownResponse,\n"
            "  UserScopedRequest,\n"
            f'}} from "{types_import}";\n'
            f"const canonical: StudyBundle = {json.dumps(canonical, ensure_ascii=False, indent=2)};\n"
            "const pulse: StudyBundle = {\n"
            "  ...canonical,\n"
            '  renderMode: "PULSE_CARD",\n'
            "  audioTrack: null,\n"
            "  triLingualRelayAttach: null,\n"
            "  paragraphs: [],\n"
            "};\n"
            "export { canonical, pulse };\n"
            "export type BridgeCheck = NativeAudioBridgePlugin;\n"
            "export type DtoCheck = [\n"
            "  UserScopedRequest,\n"
            "  ArticleListResponse,\n"
            "  IngestUrlRequest,\n"
            "  IngestBookmarkletRequest,\n"
            "  IngestPdfMeta,\n"
            "  RunIngestRequest,\n"
            "  RunIngestResponse,\n"
            "  RunFlagPrewarmerResponse,\n"
            "  MetabolizeResponse,\n"
            "  CommuteInboxResponse,\n"
            "  CreateCommuteFlagRequest,\n"
            "  CreateCommuteFlagResponse,\n"
            "  FsrsEventsRequest,\n"
            "  FsrsEventsResponse,\n"
            "  TrackARequest,\n"
            "  TrackBRequest,\n"
            "  TtsPreviewRequest,\n"
            "  DossierListResponse,\n"
            "  DossierPurifyRequest,\n"
            "  DossierPurifyResponse,\n"
            "  ExportMarkdownResponse,\n"
            "];\n"
        ),
        encoding="utf-8",
    )
    pos_res = subprocess.run(
        [
            tsc,
            "--noEmit",
            "--strict",
            "--target",
            "ES2022",
            "--module",
            "ESNext",
            "--moduleResolution",
            "bundler",
            str(valid_ts),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert pos_res.returncode == 0, f"Positive TS parity failed:\n{pos_res.stdout}\n{pos_res.stderr}"

    # 3. Negative TS check: invalid bundleVersion & scaffoldTier must be rejected
    invalid_ts = tmp_path / "invalid_canonical.ts"
    bad_payload = copy.deepcopy(canonical)
    bad_payload["bundleVersion"] = "2.0"
    bad_payload["paragraphs"][0]["sentences"][0]["targets"][0]["scaffoldTier"] = 4
    invalid_ts.write_text(
        (
            f'import type {{ StudyBundle }} from "{types_import}";\n'
            f"const badBundle: StudyBundle = {json.dumps(bad_payload, ensure_ascii=False, indent=2)};\n"
            "export { badBundle };\n"
        ),
        encoding="utf-8",
    )
    neg_res = subprocess.run(
        [
            tsc,
            "--noEmit",
            "--strict",
            "--target",
            "ES2022",
            "--module",
            "ESNext",
            "--moduleResolution",
            "bundler",
            str(invalid_ts),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert neg_res.returncode != 0, "Expected tsc to reject invalid bundleVersion/scaffoldTier"


def test_fastapi_dtos_and_db_row_models_smoke() -> None:
    canonical = _load_canonical_spec_bundle()
    bundle = StudyBundle.model_validate(canonical)
    now = dt.datetime.now(dt.timezone.utc)
    article_id = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
    dossier_id = "11111111-1111-4111-8111-111111111111"
    flag_id = "22222222-2222-4222-8222-222222222222"
    thesis_id = "33333333-3333-4333-8333-333333333333"

    article_row = StudyArticleRow(
        id=article_id,
        funnel_stage="L2_BUNDLE",
        ingest_origin="auto_feed",
        lang="en",
        domain="finance",
        title=bundle.title,
        r2_bundle_key=f"users/{DEFAULT_USER_ID}/bundles/{article_id}/bundle.v1.json",
    )
    user_row = UserProfileRow(
        lang_profile={"en": {"stage": "L2_FULL", "target_budget_per_1k": 10}},
        commute_prefs={"one_way_minutes": 35},
    )
    sub_row = SourceSubscriptionRow(
        id="44444444-4444-4444-8444-444444444444",
        name="BIS Quarterly Review",
        lang="en",
        domain="finance",
        source_type="rss_full",
        feed_url="https://www.bis.org/doclist/rss_all_categories.rss",
    )
    lexical_row = LexicalLedgerRow(
        id="55555555-5555-4555-8555-555555555555",
        lang="en",
        lemma="entrench",
        zh_core_gloss="使根深蒂固",
    )
    concept_row = ConceptLedgerRow(
        id="66666666-6666-4666-8666-666666666666",
        canonical_key="yield_curve_inversion",
        domain="finance",
    )
    flag_row = CommuteFlagRow(
        id=flag_id,
        article_id=article_id,
        paragraph_id="p1",
    )
    dossier_row = DossierRow(
        id=dossier_id,
        slug="boj-yield-curve",
        title="BOJ Yield Curve & Carry Trade",
        domain="finance",
    )
    thesis_row = ThesisCardRow(
        id=thesis_id,
        dossier_id=dossier_id,
        source_article_id=article_id,
        core_claim="Rising JGB yields tighten global yen carry funding.",
    )
    thesis_null_expr = ThesisCardRow.model_validate(
        {
            "id": thesis_id,
            "dossier_id": dossier_id,
            "core_claim": "SQL NULL TEXT[] coercion check.",
            "key_foreign_expressions": None,
        }
    )
    assert thesis_null_expr.key_foreign_expressions == []

    assert user_row.user_id == DEFAULT_USER_ID
    assert sub_row.is_active is True
    assert concept_row.depth_level == 1

    # Validate all 21 REST DTO contracts
    assert HealthResponse(mode="offline", providers={"llm": "offline"}).cpu_only is True
    assert ArticleListResponse(articles=[article_row]).articles[0].id == article_id
    ab_resp = ArticleBundleResponse(article=article_row, bundle=bundle)
    assert ab_resp.bundle.articleId == article_id
    assert IngestUrlRequest(url="https://example.com").is_pinned is True
    assert IngestBookmarkletRequest(url="https://example.com", title="Test").url == "https://example.com"
    assert IngestPdfMeta(domain="ai").domain == "ai"
    assert RunIngestRequest().max_l2 == 3
    assert RunIngestResponse(l0_count=5, l1_count=3, l2_count=1, article_ids=[article_id]).l2_count == 1
    assert UserScopedRequest().user_id is None
    assert RunFlagPrewarmerResponse(processed_count=1, flag_ids=[flag_id]).processed_count == 1
    assert MetabolizeResponse(archived_ids=[article_id], purged_audio_keys=[]).archived_ids == [article_id]
    assert CommuteInboxResponse(flags=[flag_row]).flags[0].id == flag_id
    assert CreateCommuteFlagRequest(article_id=article_id, paragraph_id="p1").track_hint == "both"
    assert CreateCommuteFlagResponse(flag=flag_row).flag.id == flag_id
    fsrs_req = FsrsEventsRequest(
        events=[FsrsEventItem(event_id="evt-1", kind="lookup", lang="en", lemma="entrench", rating=1)]
    )
    assert fsrs_req.events[0].rating == 1
    assert FsrsEventsResponse(applied=1, skipped_duplicates=0).applied == 1
    assert TrackARequest(selected_text="entrench").selected_text == "entrench"
    assert TrackAResponse(syntax_notes=["SVO"], written_text="w", spoken_text="s").written_text == "w"
    assert TrackBRequest(domain="finance", question="Transmission?").domain == "finance"
    assert TrackBResponse(
        answer_markdown="md",
        causal_points=["a"],
        steelman_counter="counter",
        assumptions=["rate"],
    ).steelman_counter == "counter"
    assert TtsPreviewRequest(text="hello", lang="en").lang == "en"
    assert TtsPreviewResponse(mime_type="audio/ogg", audio_base64="AAAA", duration_sec=1.2).duration_sec == 1.2
    assert DossierListResponse(dossiers=[dossier_row], thesis_cards=[thesis_row]).dossiers[0].slug == "boj-yield-curve"
    assert DossierPurifyRequest(
        article_id=article_id,
        paragraph_anchor="p1",
        domain="finance",
        core_claim="Claim",
        causal_dominoes=["d1"],
    ).domain == "finance"
    assert DossierPurifyResponse(
        dossier=dossier_row,
        thesis_card=thesis_row,
        lexical_updates=[lexical_row],
    ).lexical_updates[0].lemma == "entrench"
    assert ExportMarkdownResponse(
        file_path="vault_export/boj.md",
        markdown="# BOJ",
        exported_md_at=now,
    ).file_path.endswith(".md")
    assert DashboardMetricsResponse(
        escape_curve=[],
        scissors_metrics=[],
        concept_heatmap=[],
        transfer_audit={
            "total_lemmas": 10,
            "tier3_mastered": 2,
            "median_half_life_days": 14.0,
            "cross_lingual_leverage_pct": 20.0,
        },
        kana_phonics_matrix={
            "unlocked_kana": ["あ"],
            "unlocked_phonemes": ["ei"],
        },
    ).kana_phonics_matrix.total_kana == 92


# ---------------------------------------------------------------------------
# Group 2: StudyBundle v1.0 Negative Validation Cases (F01)
# ---------------------------------------------------------------------------


def _mutate_bundle(canonical: dict[str, Any], mutator_id: str) -> dict[str, Any]:
    data = copy.deepcopy(canonical)
    if mutator_id == "bad_bundle_version":
        data["bundleVersion"] = "2.0"
    elif mutator_id == "invalid_scaffold_tier_high":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["scaffoldTier"] = 4
    elif mutator_id == "invalid_scaffold_tier_negative":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["scaffoldTier"] = -1
    elif mutator_id == "malformed_char_range_length":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [27]
    elif mutator_id == "malformed_char_range_negative":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [-1, 5]
    elif mutator_id == "missing_required_executive_pulse":
        del data["executivePulse"]
    elif mutator_id == "missing_required_publisher":
        del data["sourceMeta"]["publisher"]
    elif mutator_id == "bad_lang_enum":
        data["lang"] = "fr"
    elif mutator_id == "bad_domain_enum":
        data["domain"] = "sports"
    elif mutator_id == "bad_render_mode_enum":
        data["renderMode"] = "PODCAST"
    elif mutator_id == "bad_inline_asset_kind":
        data["paragraphs"][0]["inlineAssets"][0]["kind"] = "video"
    elif mutator_id == "bad_article_uuid":
        data["articleId"] = "not-a-uuid"
    elif mutator_id == "unhyphenated_article_uuid":
        data["articleId"] = "9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d"
    elif mutator_id == "braced_article_uuid":
        data["articleId"] = "{9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d}"
    elif mutator_id == "syntax_arc_null_kind":
        data["paragraphs"][0]["sentences"][0]["xray"]["syntaxArcs"] = [
            {
                "fromRange": [0, 2],
                "toRange": [3, 8],
                "label": "arc",
                "kind": None,
            }
        ]
    elif mutator_id == "jade_null_bunsetsu_tokens":
        data["paragraphs"][0]["sentences"][0]["jaDeMorphology"] = {
            "bunsetsuTokens": None,
            "activatedKana": ["あ"],
        }
    elif mutator_id == "jade_null_diglot_tokens":
        data["paragraphs"][0]["sentences"][0]["jaDeMorphology"] = {
            "diglotTokens": None,
        }
    elif mutator_id == "extra_unknown_property":
        data["unexpectedKey"] = True
    elif mutator_id == "bad_mcq_count_one":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["mcqChoices"] = ["only-one"]
    elif mutator_id == "bad_char_range_inverted":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [35, 27]
    elif mutator_id == "bad_char_range_zero_width":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [5, 5]
    elif mutator_id == "out_of_bounds_target_char_range":
        data["paragraphs"][0]["sentences"][0]["targets"][0]["charRange"] = [0, 99999]
    elif mutator_id == "out_of_bounds_xray_range":
        data["paragraphs"][0]["sentences"][0]["xray"]["subjectRanges"] = [[0, 99999]]
    elif mutator_id == "out_of_bounds_syntax_arc_range":
        data["paragraphs"][0]["sentences"][0]["xray"]["syntaxArcs"] = [
            {"fromRange": [0, 2], "toRange": [3, 99999], "label": "oob"}
        ]
    elif mutator_id == "invalid_audio_bounds":
        data["paragraphs"][0]["sentences"][0]["audioEndSec"] = 1.0
        data["paragraphs"][0]["sentences"][0]["audioStartSec"] = 5.0
    else:
        raise ValueError(f"Unknown mutator: {mutator_id}")
    return data


@pytest.mark.parametrize(
    "mutator_id",
    [
        "bad_bundle_version",
        "invalid_scaffold_tier_high",
        "invalid_scaffold_tier_negative",
        "malformed_char_range_length",
        "malformed_char_range_negative",
        "missing_required_executive_pulse",
        "missing_required_publisher",
        "bad_lang_enum",
        "bad_domain_enum",
        "bad_render_mode_enum",
        "bad_inline_asset_kind",
        "bad_article_uuid",
        "unhyphenated_article_uuid",
        "braced_article_uuid",
        "syntax_arc_null_kind",
        "jade_null_bunsetsu_tokens",
        "jade_null_diglot_tokens",
        "extra_unknown_property",
        "bad_mcq_count_one",
    ],
)
def test_negative_cases_rejected_by_both_json_schema_and_pydantic(mutator_id: str) -> None:
    canonical = _load_canonical_spec_bundle()
    schema = _load_schema()
    bad_data = _mutate_bundle(canonical, mutator_id)

    with pytest.raises(jsonschema.ValidationError):
        _validate_json_schema(bad_data, schema)

    with pytest.raises(ValidationError):
        StudyBundle.model_validate(bad_data)


@pytest.mark.parametrize(
    "mutator_id",
    [
        "bad_char_range_inverted",
        "bad_char_range_zero_width",
        "out_of_bounds_target_char_range",
        "out_of_bounds_xray_range",
        "out_of_bounds_syntax_arc_range",
        "invalid_audio_bounds",
    ],
)
def test_negative_semantic_bounds_rejected_by_pydantic(mutator_id: str) -> None:
    canonical = _load_canonical_spec_bundle()
    bad_data = _mutate_bundle(canonical, mutator_id)

    with pytest.raises(ValidationError):
        StudyBundle.model_validate(bad_data)


def test_direct_python_explicit_null_optional_non_nullable_rejected() -> None:
    with pytest.raises(ValidationError):
        SyntaxArc(fromRange=(0, 2), toRange=(3, 8), label="arc", kind=None)  # type: ignore[arg-type]

    for field_name in (
        "bunsetsuTokens",
        "verbLego",
        "falseFriends",
        "activatedKana",
        "compoundSplits",
        "activatedPhonemes",
        "diglotTokens",
    ):
        with pytest.raises(ValidationError):
            JaDeMorphology(**{field_name: None})  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Group 3: SQL Schema 0001_initial_schema.sql Verification (F02)
# ---------------------------------------------------------------------------


def test_sql_extension_and_all_8_tables_present() -> None:
    sql_text = SQL_PATH.read_text(encoding="utf-8")
    assert 'CREATE EXTENSION IF NOT EXISTS "pgcrypto";' in sql_text

    expected_tables = [
        "user_profiles",
        "source_subscriptions",
        "study_articles",
        "lexical_ledger",
        "concept_ledger",
        "commute_flags",
        "dossiers",
        "thesis_cards",
    ]
    for table in expected_tables:
        assert f"CREATE TABLE {table}" in sql_text

    # Parse all non-PL/pgSQL DDL statements using sqlglot Postgres dialect
    ddl_only = re.sub(
        r"CREATE OR REPLACE FUNCTION\s+metabolize_expired_articles.*?\$\$\s*LANGUAGE\s+plpgsql;",
        "",
        sql_text,
        flags=re.DOTALL,
    )
    parsed = sqlglot.parse(ddl_only, read="postgres")
    assert len(parsed) >= 12


def test_every_table_has_user_id_and_default_uuid() -> None:
    sql_text = SQL_PATH.read_text(encoding="utf-8")
    assert DEFAULT_USER_ID in sql_text
    assert f"INSERT INTO user_profiles (user_id)\nVALUES ('{DEFAULT_USER_ID}')\nON CONFLICT (user_id) DO NOTHING;" in sql_text

    profile_block = _extract_table_block(sql_text, "user_profiles")
    assert f"user_id UUID PRIMARY KEY DEFAULT '{DEFAULT_USER_ID}'" in profile_block

    child_tables = [
        "source_subscriptions",
        "study_articles",
        "lexical_ledger",
        "concept_ledger",
        "commute_flags",
        "dossiers",
        "thesis_cards",
    ]
    for table in child_tables:
        block = _extract_table_block(sql_text, table)
        assert "user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE" in block


def test_constraints_indexes_and_partial_index() -> None:
    sql_text = SQL_PATH.read_text(encoding="utf-8")
    assert "CREATE INDEX idx_articles_active_magazine ON study_articles (user_id, funnel_stage, expires_at);" in sql_text
    assert "CREATE INDEX idx_articles_cluster ON study_articles (user_id, same_event_cluster_id);" in sql_text
    assert "CREATE INDEX idx_lexical_due ON lexical_ledger (user_id, lang, next_review_at) WHERE scaffold_tier < 3;" in sql_text

    assert "UNIQUE (user_id, lang, lemma)" in sql_text
    assert "UNIQUE (user_id, canonical_key)" in sql_text
    assert "UNIQUE (user_id, slug)" in sql_text
    assert "CHECK (scaffold_tier BETWEEN 0 AND 3)" in sql_text
    assert "CHECK (depth_level BETWEEN 1 AND 3)" in sql_text


def test_metabolize_function_and_rls_comment_block() -> None:
    sql_text = SQL_PATH.read_text(encoding="utf-8")
    fn_match = re.search(
        r"CREATE OR REPLACE FUNCTION metabolize_expired_articles\(target_user UUID\)(.*?)\$\$ LANGUAGE plpgsql;",
        sql_text,
        flags=re.DOTALL,
    )
    assert fn_match is not None
    fn_body = fn_match.group(1)

    assert "RETURNS TABLE(archived_id UUID, audio_key_to_purge TEXT)" in fn_body
    assert "WITH expired AS" in fn_body
    assert "sa.is_pinned = FALSE" in fn_body
    assert "sa.funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')" in fn_body
    assert "sa.read_status = 'unread'" in fn_body
    assert "sa.expires_at IS NOT NULL" in fn_body
    assert "sa.expires_at < NOW()" in fn_body
    assert "SET funnel_stage = 'COLD_ARCHIVE'" in fn_body
    assert "r2_audio_key = NULL" in fn_body
    # Crucial CTE fix: must return expired.r2_audio_key (pre-UPDATE), not sa.r2_audio_key
    assert "RETURNING sa.id, expired.r2_audio_key" in fn_body

    # Phase 4 RLS template present as comment block for all 8 tables
    comment_match = re.search(r"/\*(.*?)\*/", sql_text, flags=re.DOTALL)
    assert comment_match is not None
    rls_block = comment_match.group(1)
    for table in [
        "user_profiles",
        "source_subscriptions",
        "study_articles",
        "lexical_ledger",
        "concept_ledger",
        "commute_flags",
        "dossiers",
        "thesis_cards",
    ]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;" in rls_block
        assert f"CREATE POLICY user_isolation ON {table} USING (user_id = auth.uid());" in rls_block


def test_sqlite_compatible_schema_constraints_and_metabolism_semantics() -> None:
    sql_text = SQL_PATH.read_text(encoding="utf-8")
    sqlite_ddl = _convert_postgres_ddl_to_sqlite(sql_text)

    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.executescript(sqlite_ddl)

    # Seed default user
    conn.execute("INSERT INTO user_profiles (user_id) VALUES (?)", (DEFAULT_USER_ID,))

    # FK constraint must reject unknown user_id
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            """
            INSERT INTO study_articles (id, user_id, funnel_stage, ingest_origin, lang, domain, title)
            VALUES ('a0', '99999999-9999-4999-8999-999999999999', 'L2_BUNDLE', 'auto_feed', 'en', 'ai', 'Bad')
            """
        )

    # CHECK constraint must reject invalid funnel_stage / scaffold_tier
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            """
            INSERT INTO study_articles (id, user_id, funnel_stage, ingest_origin, lang, domain, title)
            VALUES ('a1', ?, 'BAD_STAGE', 'auto_feed', 'en', 'ai', 'Bad')
            """,
            (DEFAULT_USER_ID,),
        )

    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            """
            INSERT INTO lexical_ledger (id, user_id, lang, lemma, zh_core_gloss, scaffold_tier)
            VALUES ('l1', ?, 'en', 'entrench', '固', 5)
            """,
            (DEFAULT_USER_ID,),
        )

    # Metabolism semantics: 4 rows -> only expired + unpinned + unread + active funnel archived
    conn.executemany(
        """
        INSERT INTO study_articles
            (id, user_id, funnel_stage, ingest_origin, lang, domain, title, r2_audio_key, is_pinned, read_status, expires_at)
        VALUES (?, ?, ?, 'auto_feed', 'en', 'finance', ?, ?, ?, ?, ?)
        """,
        [
            ("art-expired-unread", DEFAULT_USER_ID, "L2_BUNDLE", "Expired Unread", "r2/exp.opus", 0, "unread", "2026-11-20T00:00:00Z"),
            ("art-expired-pinned", DEFAULT_USER_ID, "L2_BUNDLE", "Expired Pinned", "r2/pin.opus", 1, "unread", "2026-11-20T00:00:00Z"),
            ("art-expired-completed", DEFAULT_USER_ID, "L1_PULSE", "Expired Completed", "r2/done.opus", 0, "completed", "2026-11-20T00:00:00Z"),
            ("art-fresh-unread", DEFAULT_USER_ID, "MORNING_DIGEST", "Fresh Unread", "r2/fresh.opus", 0, "unread", "2099-11-26T00:00:00Z"),
        ],
    )

    now_iso = "2026-11-26T10:00:00Z"
    to_purge = conn.execute(
        """
        SELECT id, r2_audio_key FROM study_articles
        WHERE user_id = ?
          AND is_pinned = 0
          AND funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
          AND read_status = 'unread'
          AND expires_at IS NOT NULL
          AND expires_at < ?
        """,
        (DEFAULT_USER_ID, now_iso),
    ).fetchall()
    assert to_purge == [("art-expired-unread", "r2/exp.opus")]

    conn.execute(
        """
        UPDATE study_articles
        SET funnel_stage = 'COLD_ARCHIVE', r2_audio_key = NULL
        WHERE id IN (SELECT id FROM study_articles WHERE user_id = ? AND is_pinned = 0 AND funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST') AND read_status = 'unread' AND expires_at IS NOT NULL AND expires_at < ?)
        """,
        (DEFAULT_USER_ID, now_iso),
    )

    rows = dict(conn.execute("SELECT id, funnel_stage FROM study_articles").fetchall())
    assert rows["art-expired-unread"] == "COLD_ARCHIVE"
    assert rows["art-expired-pinned"] == "L2_BUNDLE"
    assert rows["art-expired-completed"] == "L1_PULSE"
    assert rows["art-fresh-unread"] == "MORNING_DIGEST"


# ---------------------------------------------------------------------------
# Group 4: .env.example, config.py & pyproject.toml Pure-CPU Checks (F03)
# ---------------------------------------------------------------------------


def test_env_example_keys_and_no_real_secrets() -> None:
    env_map = _parse_env_file(ENV_EXAMPLE_PATH)
    required_keys = {
        "USER_ID",
        "DISPLAY_NAME",
        "WORKER_HOST",
        "WORKER_PORT",
        "OFFLINE_MODE",
        "LOCAL_DATA_DIR",
        "VAULT_EXPORT_DIR",
        "LLM_PROVIDER",
        "ANTIGRAVITY_AGENT",
        "GEMINI_API_KEY",
        "GEMINI_MODEL",
        "GEMINI_TTS_MODEL",
        "GEMINI_TRANSCRIBE_MODEL",
        "TTS_FALLBACK_ENABLED",
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET",
        "R2_ENDPOINT",
        "VITE_SUPABASE_URL",
        "VITE_SUPABASE_ANON_KEY",
        "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",
        "VITE_WORKER_API_URL",
        "VITE_USER_ID",
    }
    assert required_keys.issubset(env_map.keys())
    assert env_map["USER_ID"] == DEFAULT_USER_ID
    assert env_map["VITE_USER_ID"] == DEFAULT_USER_ID
    assert env_map["WORKER_HOST"] == "127.0.0.1"
    assert env_map["WORKER_PORT"] == "8787"
    assert env_map["R2_BUCKET"] == "polyglot-intel-vault"

    secret_keys = [
        "GEMINI_API_KEY",
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_ENDPOINT",
        "VITE_SUPABASE_URL",
        "VITE_SUPABASE_ANON_KEY",
        "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",
    ]
    for key in secret_keys:
        assert env_map[key] == "", f"Expected empty placeholder for {key} in .env.example"

    raw_text = ENV_EXAMPLE_PATH.read_text(encoding="utf-8")
    for secret_prefix in ("AIza", "eyJ", "sk-", "AKIA"):
        assert secret_prefix not in raw_text


def test_config_loads_offline_with_externalized_profile_defaults(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for var in (
        "USER_ID",
        "DEFAULT_USER_ID",
        "WORKER_HOST",
        "WORKER_PORT",
        "OFFLINE_MODE",
        "LLM_PROVIDER",
        "GEMINI_API_KEY",
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ENDPOINT",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
    ):
        monkeypatch.delenv(var, raising=False)

    empty_env = tmp_path / ".env.empty"
    empty_env.write_text("", encoding="utf-8")
    settings = load_settings(env_file=empty_env)

    assert settings.default_user_id == DEFAULT_USER_ID
    assert settings.worker_host == "127.0.0.1"
    assert settings.worker_port == 8787
    assert settings.cpu_only is True
    assert settings.is_offline_mode is True
    assert settings.effective_mode == "offline"
    assert settings.is_supabase_configured is False
    assert settings.is_r2_configured is False
    assert settings.is_gemini_configured is False

    profile: UserCognitiveProfile = settings.default_user_profile
    row = profile.to_db_row()
    assert row["user_id"] == DEFAULT_USER_ID
    assert row["lang_profile"] == {
        "en": {"stage": "L1_SKELETON", "target_budget_per_1k": 10},
        "ja": {"stage": "L0_ICEBREAK", "unlocked_kana": [], "vocab_mastered": 0},
        "de": {"stage": "L0_ICEBREAK", "unlocked_phonemes": [], "vocab_mastered": 0},
    }
    assert row["commute_prefs"] == {
        "one_way_minutes": 35,
        "daily_l2_quota": 3,
        "daily_pulse_quota": 8,
        "magazine_rolling_days": 3,
        "auto_archive_hours": 72,
    }


def test_config_env_overrides(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    custom_uid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    monkeypatch.setenv("WORKER_PORT", "9898")
    monkeypatch.setenv("LLM_PROVIDER", "gemini_api")
    monkeypatch.setenv("USER_ID", custom_uid)
    monkeypatch.setenv("SUPABASE_URL", "https://demo.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "dummy-service-key")
    monkeypatch.setenv("OFFLINE_MODE", "auto")

    empty_env = tmp_path / ".env.empty"
    empty_env.write_text("", encoding="utf-8")
    settings = WorkerSettings(_env_file=empty_env)

    assert settings.worker_port == 9898
    assert settings.llm_provider == "gemini_api"
    assert settings.default_user_id == custom_uid
    assert settings.is_supabase_configured is True
    assert settings.effective_mode == "live"


def test_pyproject_pure_cpu_no_cuda() -> None:
    data = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    project = data["project"]
    assert "3.13" in project["requires-python"]

    deps_joined = "\n".join(project["dependencies"]).lower()
    forbidden_cuda = (
        "nvidia-",
        "bitsandbytes",
        "vllm",
        "flash-attn",
        "xformers",
        "triton",
        "cupy",
        "tensorrt",
        "onnxruntime-gpu",
    )
    for pkg in forbidden_cuda:
        assert pkg not in deps_joined, f"Forbidden CUDA package {pkg} found in pyproject.toml"

    required_deps = (
        "pydantic",
        "pydantic-settings",
        "fastapi",
        "uvicorn",
        "fsrs",
        "google-genai",
        "google-antigravity",
        "edge-tts",
        "httpx",
        "websockets",
        "feedparser",
        "trafilatura",
        "boto3",
        "supabase",
        "docling",
        "python-dotenv",
        "python-multipart",
        "pillow",
        "jsonschema",
    )
    for dep in required_deps:
        assert dep in deps_joined, f"Missing required dependency {dep}"


def test_runtime_venv_pure_cpu_if_torch_installed() -> None:
    import torch

    assert "+cpu" in torch.__version__, f"Expected CPU torch build, got {torch.__version__}"
    assert torch.cuda.is_available() is False
    assert sys.version_info >= (3, 13)
