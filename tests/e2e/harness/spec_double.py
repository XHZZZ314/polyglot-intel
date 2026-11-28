"""Stdlib-only opaque-box specification double for offline E2E validation (F00-F23)."""

from __future__ import annotations

import atexit
import base64
import binascii
import copy
import datetime as dt
import hashlib
import io
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import uuid
import wave
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from harness.fixtures import (
    CANONICAL_USER_PROFILE_DEFAULTS,
    CURRENT_GEMINI_MODELS,
    DEFAULT_USER_ID,
    DEPRECATED_GEMINI_MODELS,
    FORBIDDEN_CUDA_PACKAGES,
    REQUIRED_ENV_KEYS,
    REQUIRED_INDEXES,
    REQUIRED_TABLES,
    SAMPLE_DOMAIN_SEEDS,
    VALID_DOMAINS,
    VALID_FUNNEL_STAGES,
    VALID_INGEST_ORIGINS,
    VALID_LANGS,
    VALID_READ_STATUSES,
    VALID_RENDER_MODES,
    VALID_SUB_LANGS,
    VALID_TRACK_HINTS,
    generate_pcm_wav_bytes,
    get_canonical_study_bundle,
)

# ---------------------------------------------------------------------------
# Reference SQL DDL & Materialized Contract Artifacts (Lazy Session TempDir)
# ---------------------------------------------------------------------------

REFERENCE_INITIAL_SCHEMA_SQL = """-- supabase/migrations/0001_initial_schema.sql

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. User cognitive profile & externalized preferences
CREATE TABLE user_profiles (
    user_id UUID PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001',
    display_name TEXT NOT NULL DEFAULT 'Owner',
    lang_profile JSONB NOT NULL DEFAULT '{
        "en": {"stage": "L2_FULL", "target_budget_per_1k": 10},
        "ja": {"stage": "L0_ICEBREAK", "unlocked_kana": [], "vocab_mastered": 0},
        "de": {"stage": "L0_ICEBREAK", "unlocked_phonemes": [], "vocab_mastered": 0}
    }'::jsonb,
    commute_prefs JSONB NOT NULL DEFAULT '{
        "one_way_minutes": 35,
        "daily_l2_quota": 3,
        "daily_pulse_quota": 8,
        "magazine_rolling_days": 3,
        "auto_archive_hours": 72
    }'::jsonb,
    byok_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Primary-source subscriptions
CREATE TABLE source_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    source_type TEXT NOT NULL CHECK (source_type IN ('rss_full', 'rss_headline_only', 'arxiv_api', 'podcast_rss')),
    feed_url TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Study articles & 72h metabolism table
CREATE TABLE study_articles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    source_id UUID REFERENCES source_subscriptions(id) ON DELETE SET NULL,
    same_event_cluster_id UUID,
    funnel_stage TEXT NOT NULL CHECK (funnel_stage IN ('L0_RAW', 'L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST', 'COLD_ARCHIVE')),
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('auto_feed', 'bookmarklet', 'manual_url', 'manual_pdf')),
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de', 'tri_relay')),
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    title TEXT NOT NULL,
    original_url TEXT,
    pulse_summary_zh JSONB,
    r2_bundle_key TEXT,
    r2_audio_key TEXT,
    audio_duration_sec REAL,
    is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
    read_status TEXT NOT NULL DEFAULT 'unread' CHECK (read_status IN ('unread', 'in_progress', 'completed', 'fluency_loop')),
    published_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_articles_active_magazine ON study_articles (user_id, funnel_stage, expires_at);
CREATE INDEX idx_articles_cluster ON study_articles (user_id, same_event_cluster_id);

-- 4. Lexical ledger (FSRS-6 + 4-tier scaffolding)
CREATE TABLE lexical_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
    lemma TEXT NOT NULL,
    surface_forms TEXT[] NOT NULL DEFAULT '{}',
    pos_or_kind TEXT NOT NULL DEFAULT 'vocab' CHECK (pos_or_kind IN ('vocab', 'collocation', 'syntax_pattern')),
    zh_core_gloss TEXT NOT NULL,
    spoken_counterpart TEXT,
    false_friend_note TEXT,
    scaffold_tier SMALLINT NOT NULL DEFAULT 0 CHECK (scaffold_tier BETWEEN 0 AND 3),
    fsrs_state SMALLINT NOT NULL DEFAULT 0,
    fsrs_stability REAL NOT NULL DEFAULT 0.0,
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
    reps INT NOT NULL DEFAULT 0,
    lapses INT NOT NULL DEFAULT 0,
    last_review_at TIMESTAMPTZ,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fsrs_card_raw JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (user_id, lang, lemma)
);

CREATE INDEX idx_lexical_due ON lexical_ledger (user_id, lang, next_review_at) WHERE scaffold_tier < 3;

-- 5. Domain concept ledger (L1-L3 cross-lingual)
CREATE TABLE concept_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    canonical_key TEXT NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    depth_level SMALLINT NOT NULL DEFAULT 1 CHECK (depth_level BETWEEN 1 AND 3),
    trilingual_terms JSONB NOT NULL DEFAULT '{"en": "", "ja": "", "de": ""}'::jsonb,
    mastery_notes TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, canonical_key)
);

-- 6. Commute flags
CREATE TABLE commute_flags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    article_id UUID NOT NULL REFERENCES study_articles(id) ON DELETE CASCADE,
    paragraph_id TEXT NOT NULL,
    sentence_id TEXT,
    selected_text TEXT,
    audio_sec REAL,
    track_hint TEXT NOT NULL DEFAULT 'both' CHECK (track_hint IN ('track_a_lang', 'track_b_domain', 'both')),
    voice_memo_r2_key TEXT,
    voice_memo_transcript TEXT,
    prewarmed_blue_card JSONB,
    prewarmed_gold_card JSONB,
    inbox_status TEXT NOT NULL DEFAULT 'pending' CHECK (inbox_status IN ('pending', 'prewarmed', 'resolved')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Dossiers
CREATE TABLE dossiers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
    evolving_synthesis TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, slug)
);

-- 8. Thesis cards
CREATE TABLE thesis_cards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
    dossier_id UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    source_article_id UUID REFERENCES study_articles(id) ON DELETE SET NULL,
    paragraph_anchor TEXT,
    core_claim TEXT NOT NULL,
    causal_dominoes TEXT[] NOT NULL DEFAULT '{}',
    counter_steelman TEXT,
    key_foreign_expressions TEXT[] DEFAULT '{}',
    fsrs_stability REAL NOT NULL DEFAULT 3.0,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '3 days'),
    fsrs_card_raw JSONB NOT NULL DEFAULT '{}'::jsonb,
    exported_md_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 72h zero-debt metabolism function
CREATE OR REPLACE FUNCTION metabolize_expired_articles(target_user UUID)
RETURNS TABLE(archived_id UUID, audio_key_to_purge TEXT) AS $$
BEGIN
    RETURN QUERY
    WITH expired AS (
        SELECT id, r2_audio_key
        FROM study_articles
        WHERE user_id = target_user
          AND is_pinned = FALSE
          AND funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
          AND read_status = 'unread'
          AND expires_at IS NOT NULL
          AND expires_at < NOW()
    )
    UPDATE study_articles sa
    SET funnel_stage = 'COLD_ARCHIVE',
        r2_audio_key = NULL
    FROM expired
    WHERE sa.id = expired.id
    RETURNING sa.id, expired.r2_audio_key;
END;
$$ LANGUAGE plpgsql;

/* =====================================================================
   Phase 4 BYOK Multi-User RLS Template (Disabled in Personal Phase)
   ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
   CREATE POLICY user_isolation ON study_articles USING (user_id = auth.uid());
   ===================================================================== */
"""

REFERENCE_ENV_EXAMPLE = """# Personal-phase configuration template (never commit real secrets)
USER_ID=00000000-0000-0000-0000-000000000001
DISPLAY_NAME=Owner
WORKER_HOST=127.0.0.1
WORKER_PORT=8787
OFFLINE_MODE=auto
LLM_PROVIDER=antigravity

SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

R2_ENDPOINT=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET=polyglot-intel-vault

GEMINI_API_KEY=

VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT=
VITE_WORKER_API_URL=http://127.0.0.1:8787
VITE_USER_ID=00000000-0000-0000-0000-000000000001
"""

REFERENCE_STUDY_BUNDLE_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "StudyBundle v1.1",
    "type": "object",
    "required": [
        "bundleVersion",
        "articleId",
        "lang",
        "renderMode",
        "domain",
        "title",
        "sourceMeta",
        "executivePulse",
        "paragraphs",
    ],
    "properties": {
        "bundleVersion": {"type": "string", "enum": ["1.0", "1.1"]},
        "articleId": {"type": "string", "minLength": 1},
        "lang": {"type": "string", "enum": list(VALID_LANGS)},
        "renderMode": {"type": "string", "enum": list(VALID_RENDER_MODES)},
        "domain": {"type": "string", "enum": list(VALID_DOMAINS)},
        "title": {"type": "string", "minLength": 1},
        "sourceMeta": {
            "type": "object",
            "required": ["publisher", "publishedAt", "originalUrl", "hasLocalPdf"],
            "properties": {
                "publisher": {"type": "string"},
                "publishedAt": {"type": "string"},
                "originalUrl": {"type": ["string", "null"]},
                "hasLocalPdf": {"type": "boolean"},
            },
        },
        "executivePulse": {
            "type": "object",
            "required": ["coreThesis", "causalChain", "knownConceptsFolded"],
            "properties": {
                "coreThesis": {"type": "string", "minLength": 1},
                "causalChain": {"type": "array", "minItems": 1, "items": {"type": "string"}},
                "knownConceptsFolded": {"type": "array", "items": {"type": "string"}},
            },
        },
        "audioTrack": {
            "type": ["object", "null"],
            "required": ["r2Key", "durationSec"],
            "properties": {
                "r2Key": {"type": "string"},
                "durationSec": {"type": "number", "minimum": 0},
            },
        },
        "paragraphs": {
            "type": "array",
            "items": {
                "type": "object",
                "required": [
                    "pid",
                    "isFoldedL1Concept",
                    "audioStartSec",
                    "audioEndSec",
                    "sentences",
                    "inlineAssets",
                ],
                "properties": {
                    "pid": {"type": "string", "minLength": 1},
                    "isFoldedL1Concept": {"type": "boolean"},
                    "foldedSummaryZh": {"type": ["string", "null"]},
                    "audioStartSec": {"type": "number", "minimum": 0},
                    "audioEndSec": {"type": "number", "minimum": 0},
                    "sentences": {"type": "array"},
                    "inlineAssets": {"type": "array"},
                },
            },
        },
        "triLingualRelayAttach": {"type": ["object", "null"]},
    },
}

REFERENCE_TYPES_TS = """export type BundleVersion = "1.0" | "1.1";
export type ArticleLang = "en" | "ja" | "de" | "tri_relay";
export type RenderMode = "FULL_ARTICLE" | "PULSE_CARD" | "DIGLOT_WEAVE" | "ATOMIC_HEADLINE";
export type Domain = "finance" | "politics" | "ai";

export interface StudyBundle {
  bundleVersion: BundleVersion;
  articleId: string;
  lang: ArticleLang;
  renderMode: RenderMode;
  domain: Domain;
  title: string;
  sourceMeta: {
    publisher: string;
    publishedAt: string;
    originalUrl: string | null;
    hasLocalPdf: boolean;
  };
  executivePulse: {
    coreThesis: string;
    causalChain: string[];
    knownConceptsFolded: string[];
  };
  audioTrack: { r2Key: string; durationSec: number } | null;
  paragraphs: Array<{
    pid: string;
    isFoldedL1Concept: boolean;
    foldedSummaryZh: string | null;
    audioStartSec: number;
    audioEndSec: number;
    sentences: Array<Record<string, unknown>>;
    inlineAssets: Array<Record<string, unknown>>;
  }>;
  triLingualRelayAttach?: Record<string, unknown> | null;
}
"""

REFERENCE_PYPROJECT_TOML = """[project]
name = "polyglot-intel-worker"
version = "1.0.0"
requires-python = ">=3.13"
dependencies = [
  "pydantic>=2.9",
  "fastapi>=0.115",
  "fsrs>=6.3",
  "docling>=2.18",
  "google-genai>=3.5.0",
  "edge-tts>=7.0",
]
"""

_SESSION_ARTIFACTS_DIR: tempfile.TemporaryDirectory[str] | None = None
_SESSION_ARTIFACTS_MAP: dict[str, Path] | None = None


def get_materialized_contract_paths() -> dict[str, Path]:
    """Lazily materialize spec-compliant reference artifacts in a session tempdir."""
    global _SESSION_ARTIFACTS_DIR, _SESSION_ARTIFACTS_MAP
    if _SESSION_ARTIFACTS_MAP is not None and _SESSION_ARTIFACTS_DIR is not None:
        return dict(_SESSION_ARTIFACTS_MAP)

    tmp = tempfile.TemporaryDirectory(prefix="polyglot_e2e_ref_")
    root = Path(tmp.name)
    atexit.register(tmp.cleanup)

    files: dict[str, tuple[str, str]] = {
        "study_bundle_schema": (
            "packages/contracts/study-bundle.schema.json",
            json.dumps(REFERENCE_STUDY_BUNDLE_SCHEMA, indent=2, ensure_ascii=False),
        ),
        "contracts_types_ts": ("packages/contracts/types.ts", REFERENCE_TYPES_TS),
        "initial_schema_sql": (
            "supabase/migrations/0001_initial_schema.sql",
            REFERENCE_INITIAL_SCHEMA_SQL,
        ),
        "env_example": (".env.example", REFERENCE_ENV_EXAMPLE),
        "worker_schemas_py": (
            "services/worker/schemas.py",
            "# Reference Pydantic v2 mirror of StudyBundle v1.0\n",
        ),
        "worker_pyproject_toml": (
            "services/worker/pyproject.toml",
            REFERENCE_PYPROJECT_TOML,
        ),
        "worker_llm_base_py": (
            "services/worker/providers/llm_base.py",
            (
                "from abc import ABC, abstractmethod\n\n"
                "class LLMProvider(ABC):\n"
                "    @abstractmethod\n"
                "    def generate_text(self, prompt: str) -> str:\n"
                "        raise NotImplementedError\n"
            ),
        ),
        "worker_config_py": (
            "services/worker/config.py",
            "# Externalized lang_profile, commute_prefs, and byok_settings\n",
        ),
        "build_apk_yml": (
            ".github/workflows/build-apk.yml",
            "name: Build Signed Android APK\non:\n  push:\njobs:\n  build:\n    runs-on: ubuntu-latest\n",
        ),
        "android_manifest_xml": (
            "apps/client/android/app/src/main/AndroidManifest.xml",
            '<manifest><uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK"/></manifest>\n',
        ),
        "commute_media_service_kt": (
            "apps/client/android/app/src/main/java/com/polyglot/intel/CommuteMediaService.kt",
            "package com.polyglot.intel\nclass CommuteMediaService\n",
        ),
        "native_audio_bridge_plugin_kt": (
            "apps/client/android/app/src/main/java/com/polyglot/intel/NativeAudioBridgePlugin.kt",
            "package com.polyglot.intel\nclass NativeAudioBridgePlugin\n",
        ),
        "init_keystore_ps1": (
            "scripts/init-keystore.ps1",
            "# keytool keystore generator\n",
        ),
        "init_keystore_sh": (
            "scripts/init-keystore.sh",
            "#!/usr/bin/env bash\n# keytool keystore generator\n",
        ),
    }

    resolved: dict[str, Path] = {}
    for key, (rel_path, content) in files.items():
        path = root / rel_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        resolved[key] = path

    _SESSION_ARTIFACTS_DIR = tmp
    _SESSION_ARTIFACTS_MAP = resolved
    return dict(resolved)


# ---------------------------------------------------------------------------
# Pure-Python StudyBundle v1.0 & SQL / Config Inspectors
# ---------------------------------------------------------------------------


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _is_valid_char_range(val: Any, text_len: int, *, non_empty: bool = False) -> bool:
    if (
        not isinstance(val, list)
        or len(val) != 2
        or not _is_int(val[0])
        or not _is_int(val[1])
        or val[0] < 0
        or val[1] > text_len
    ):
        return False
    return val[0] < val[1] if non_empty else val[0] <= val[1]


def validate_study_bundle_payload(
    payload: Any,
    schema: dict[str, Any] | None = None,
) -> list[str]:
    """Validate a StudyBundle v1.0 payload strictly using Python stdlib only."""
    errors: list[str] = []
    if not isinstance(payload, dict):
        return ["StudyBundle payload must be a JSON object/dict"]

    required_top = (
        schema.get("required")
        if isinstance(schema, dict) and isinstance(schema.get("required"), list)
        else [
            "bundleVersion",
            "articleId",
            "lang",
            "renderMode",
            "domain",
            "title",
            "sourceMeta",
            "executivePulse",
            "audioTrack",
            "paragraphs",
        ]
    )
    for field_name in required_top:
        if field_name not in payload:
            errors.append(f"Missing required top-level field: {field_name}")

    if payload.get("bundleVersion") not in {"1.0", "1.1"}:
        errors.append(
            f"bundleVersion must be '1.0' or '1.1', got {payload.get('bundleVersion')!r}"
        )

    for opt_str_key in ("titleZh", "fullTranslationZh"):
        if opt_str_key in payload and payload[opt_str_key] is not None and not isinstance(payload[opt_str_key], str):
            errors.append(f"{opt_str_key} must be string or null")

    overview = payload.get("articleOverview")
    if overview is not None:
        if not isinstance(overview, dict):
            errors.append("articleOverview must be an object or null")
        else:
            if not isinstance(overview.get("summaryZh"), str) or not overview.get("summaryZh", "").strip():
                errors.append("articleOverview.summaryZh must be a non-empty string")
            if not isinstance(overview.get("outline"), list):
                errors.append("articleOverview.outline must be a list")
            if not isinstance(overview.get("glossary"), list):
                errors.append("articleOverview.glossary must be a list")

    lexicon = payload.get("articleLexicon")
    if lexicon is not None:
        if not isinstance(lexicon, dict):
            errors.append("articleLexicon must be an object or null")
        else:
            for lk, lv in lexicon.items():
                if not isinstance(lv, dict):
                    errors.append(f"articleLexicon[{lk!r}] must be an object")
                    continue
                if not isinstance(lv.get("lemma"), str) or not lv.get("lemma", "").strip():
                    errors.append(f"articleLexicon[{lk!r}].lemma must be a non-empty string")
                bm = lv.get("baseMeanings")
                if not isinstance(bm, list) or not all(isinstance(x, str) for x in bm):
                    errors.append(f"articleLexicon[{lk!r}].baseMeanings must be a list of strings")

    article_id = payload.get("articleId")
    if not isinstance(article_id, str) or not article_id.strip():
        errors.append("articleId must be a non-empty string")

    if payload.get("lang") not in VALID_LANGS:
        errors.append(f"lang must be one of {VALID_LANGS}, got {payload.get('lang')!r}")

    if payload.get("renderMode") not in VALID_RENDER_MODES:
        errors.append(
            f"renderMode must be one of {VALID_RENDER_MODES}, got {payload.get('renderMode')!r}"
        )

    if payload.get("domain") not in VALID_DOMAINS:
        errors.append(f"domain must be one of {VALID_DOMAINS}, got {payload.get('domain')!r}")

    title = payload.get("title")
    if not isinstance(title, str) or not title.strip():
        errors.append("title must be a non-empty string")

    src = payload.get("sourceMeta")
    if not isinstance(src, dict):
        errors.append("sourceMeta must be an object")
    else:
        for k in ("publisher", "publishedAt", "originalUrl", "hasLocalPdf"):
            if k not in src:
                errors.append(f"sourceMeta missing required field: {k}")
        if "publisher" in src and not isinstance(src["publisher"], str):
            errors.append("sourceMeta.publisher must be a string")
        if "publishedAt" in src and not isinstance(src["publishedAt"], str):
            errors.append("sourceMeta.publishedAt must be a string")
        if "originalUrl" in src and src["originalUrl"] is not None and not isinstance(src["originalUrl"], str):
            errors.append("sourceMeta.originalUrl must be string or null")
        if "hasLocalPdf" in src and not isinstance(src["hasLocalPdf"], bool):
            errors.append("sourceMeta.hasLocalPdf must be a boolean")

    pulse = payload.get("executivePulse")
    if not isinstance(pulse, dict):
        errors.append("executivePulse must be an object")
    else:
        if not isinstance(pulse.get("coreThesis"), str) or not pulse.get("coreThesis", "").strip():
            errors.append("executivePulse.coreThesis must be a non-empty string")
        chain = pulse.get("causalChain")
        if not isinstance(chain, list) or len(chain) == 0 or not all(isinstance(x, str) for x in chain):
            errors.append("executivePulse.causalChain must be a non-empty list of strings")
        folded = pulse.get("knownConceptsFolded")
        if not isinstance(folded, list) or not all(isinstance(x, str) for x in folded):
            errors.append("executivePulse.knownConceptsFolded must be a list of strings")

    audio = payload.get("audioTrack")
    if audio is not None:
        if not isinstance(audio, dict):
            errors.append("audioTrack must be an object or null")
        else:
            if not isinstance(audio.get("r2Key"), str) or not audio.get("r2Key", "").strip():
                errors.append("audioTrack.r2Key must be a non-empty string")
            dur = audio.get("durationSec")
            if not _is_num(dur) or dur < 0:
                errors.append(f"audioTrack.durationSec must be >= 0, got {dur!r}")

    paragraphs = payload.get("paragraphs")
    if not isinstance(paragraphs, list):
        errors.append("paragraphs must be a list")
    else:
        for p_idx, para in enumerate(paragraphs):
            prefix = f"paragraphs[{p_idx}]"
            if not isinstance(para, dict):
                errors.append(f"{prefix} must be an object")
                continue
            if not isinstance(para.get("pid"), str) or not para.get("pid", "").strip():
                errors.append(f"{prefix}.pid must be a non-empty string")
            if not isinstance(para.get("isFoldedL1Concept"), bool):
                errors.append(f"{prefix}.isFoldedL1Concept must be a boolean")
            p_start = para.get("audioStartSec")
            p_end = para.get("audioEndSec")
            if not _is_num(p_start) or p_start < 0:
                errors.append(f"{prefix}.audioStartSec must be >= 0")
            if not _is_num(p_end) or (_is_num(p_start) and p_end < p_start):
                errors.append(f"{prefix}.audioEndSec must be >= audioStartSec")

            sentences = para.get("sentences")
            if not isinstance(sentences, list):
                errors.append(f"{prefix}.sentences must be a list")
            else:
                for s_idx, sent in enumerate(sentences):
                    sp = f"{prefix}.sentences[{s_idx}]"
                    if not isinstance(sent, dict):
                        errors.append(f"{sp} must be an object")
                        continue
                    if not isinstance(sent.get("sid"), str) or not sent.get("sid", "").strip():
                        errors.append(f"{sp}.sid must be a non-empty string")
                    s_start = sent.get("audioStartSec")
                    s_end = sent.get("audioEndSec")
                    if not _is_num(s_start) or s_start < 0:
                        errors.append(f"{sp}.audioStartSec must be >= 0")
                    if not _is_num(s_end) or (_is_num(s_start) and s_end < s_start):
                        errors.append(f"{sp}.audioEndSec must be >= audioStartSec")
                    raw_text = sent.get("rawText")
                    if not isinstance(raw_text, str):
                        errors.append(f"{sp}.rawText must be a string")
                        raw_text = ""
                    if not isinstance(sent.get("zhTranslation"), str):
                        errors.append(f"{sp}.zhTranslation must be a string")
                    xray = sent.get("xray")
                    if not isinstance(xray, dict):
                        errors.append(f"{sp}.xray must be an object")
                    else:
                        text_len = len(raw_text)
                        for xk in (
                            "subjectRanges",
                            "verbRanges",
                            "objectRanges",
                            "dimClauseRanges",
                        ):
                            ranges_val = xray.get(xk)
                            if not isinstance(ranges_val, list):
                                errors.append(f"{sp}.xray.{xk} must be a list")
                            else:
                                for r_idx, span in enumerate(ranges_val):
                                    if not _is_valid_char_range(span, text_len, non_empty=False):
                                        errors.append(
                                            f"{sp}.xray.{xk}[{r_idx}] invalid for rawText len {text_len}: {span!r}"
                                        )
                        arcs_val = xray.get("syntaxArcs")
                        if not isinstance(arcs_val, list):
                            errors.append(f"{sp}.xray.syntaxArcs must be a list")
                        else:
                            for a_idx, arc in enumerate(arcs_val):
                                ap = f"{sp}.xray.syntaxArcs[{a_idx}]"
                                if not isinstance(arc, dict):
                                    errors.append(f"{ap} must be an object")
                                    continue
                                if not _is_valid_char_range(arc.get("fromRange"), text_len, non_empty=False):
                                    errors.append(f"{ap}.fromRange invalid: {arc.get('fromRange')!r}")
                                if not _is_valid_char_range(arc.get("toRange"), text_len, non_empty=False):
                                    errors.append(f"{ap}.toRange invalid: {arc.get('toRange')!r}")
                                if not isinstance(arc.get("label"), str):
                                    errors.append(f"{ap}.label must be a string")
                                if "kind" in arc and arc["kind"] not in {
                                    "satzklammer",
                                    "particle_predicate",
                                    "modifier",
                                }:
                                    errors.append(f"{ap}.kind invalid: {arc['kind']!r}")
                    targets = sent.get("targets")
                    if not isinstance(targets, list):
                        errors.append(f"{sp}.targets must be a list")
                    else:
                        for t_idx, tgt in enumerate(targets):
                            tp = f"{sp}.targets[{t_idx}]"
                            if not isinstance(tgt, dict):
                                errors.append(f"{tp} must be an object")
                                continue
                            if not isinstance(tgt.get("lemma"), str) or not tgt.get("lemma", "").strip():
                                errors.append(f"{tp}.lemma must be a non-empty string")
                            cr = tgt.get("charRange")
                            if not _is_valid_char_range(cr, len(raw_text), non_empty=True):
                                errors.append(f"{tp}.charRange invalid: {cr!r}")
                            tier = tgt.get("scaffoldTier")
                            if not _is_int(tier) or tier < 0 or tier > 3:
                                errors.append(f"{tp}.scaffoldTier must be int in 0..3, got {tier!r}")
                            if not isinstance(tgt.get("inlineGloss"), str):
                                errors.append(f"{tp}.inlineGloss must be a string")
                            if "mcqChoices" in tgt:
                                mcq = tgt["mcqChoices"]
                                if not isinstance(mcq, list) or len(mcq) not in (0, 2):
                                    errors.append(f"{tp}.mcqChoices must be a list of 0 or 2 items")
                            for opt_t_key in (
                                "baseMeaningZh",
                                "contextMeaningZh",
                                "nuanceBridgeZh",
                                "pos",
                                "ipaOrReading",
                                "collocation",
                            ):
                                if (
                                    opt_t_key in tgt
                                    and tgt[opt_t_key] is not None
                                    and not isinstance(tgt[opt_t_key], str)
                                ):
                                    errors.append(f"{tp}.{opt_t_key} must be string or null")
                    c_notes = sent.get("contextualNotes")
                    if c_notes is not None:
                        if not isinstance(c_notes, list):
                            errors.append(f"{sp}.contextualNotes must be a list or null")
                        else:
                            for n_idx, note in enumerate(c_notes):
                                np = f"{sp}.contextualNotes[{n_idx}]"
                                if not isinstance(note, dict):
                                    errors.append(f"{np} must be an object")
                                    continue
                                for nk in ("id", "surface", "lemma"):
                                    if not isinstance(note.get(nk), str) or not note.get(nk, "").strip():
                                        errors.append(f"{np}.{nk} must be a non-empty string")
                                if not isinstance(note.get("contextMeaningZh"), str):
                                    errors.append(f"{np}.contextMeaningZh must be a string")

            if (
                "zhTranslation" in para
                and para["zhTranslation"] is not None
                and not isinstance(para["zhTranslation"], str)
            ):
                errors.append(f"{prefix}.zhTranslation must be string or null")

            assets = para.get("inlineAssets")
            if not isinstance(assets, list):
                errors.append(f"{prefix}.inlineAssets must be a list")
            else:
                for a_idx, asset in enumerate(assets):
                    ap = f"{prefix}.inlineAssets[{a_idx}]"
                    if not isinstance(asset, dict):
                        errors.append(f"{ap} must be an object")
                        continue
                    if not isinstance(asset.get("assetId"), str) or not asset.get("assetId", "").strip():
                        errors.append(f"{ap}.assetId must be a non-empty string")
                    kind = asset.get("kind")
                    if kind not in {"figure", "formula", "table"}:
                        errors.append(f"{ap}.kind invalid: {kind!r}")
                    if kind == "figure" and not asset.get("r2ImageKey"):
                        errors.append(f"{ap}.r2ImageKey required for kind='figure'")
                    if kind == "formula" and not asset.get("svgFormula"):
                        errors.append(f"{ap}.svgFormula required for kind='formula'")

    relay = payload.get("triLingualRelayAttach")
    if relay is not None:
        if not isinstance(relay, dict):
            errors.append("triLingualRelayAttach must be an object or null")
        else:
            ja = relay.get("jaAtomic")
            if ja is not None:
                if not isinstance(ja, dict):
                    errors.append("triLingualRelayAttach.jaAtomic must be an object")
                else:
                    for jk in ("headline", "bunsetsuTokens", "verbLego", "falseFriends", "activatedKana"):
                        if jk not in ja:
                            errors.append(f"jaAtomic missing {jk}")
                    ja_start = ja.get("audioStartSec")
                    ja_end = ja.get("audioEndSec")
                    if not _is_num(ja_start) or ja_start < 0:
                        errors.append("jaAtomic.audioStartSec must be finite >= 0")
                    if not _is_num(ja_end) or (_is_num(ja_start) and ja_end < ja_start):
                        errors.append("jaAtomic.audioEndSec must be finite >= audioStartSec")
            de = relay.get("deAtomic")
            if de is not None:
                if not isinstance(de, dict):
                    errors.append("triLingualRelayAttach.deAtomic must be an object")
                else:
                    for dk in ("headline", "compoundSplits", "satzklammerArc", "activatedPhonemes"):
                        if dk not in de:
                            errors.append(f"deAtomic missing {dk}")
                    de_start = de.get("audioStartSec")
                    de_end = de.get("audioEndSec")
                    if not _is_num(de_start) or de_start < 0:
                        errors.append("deAtomic.audioStartSec must be finite >= 0")
                    if not _is_num(de_end) or (_is_num(de_start) and de_end < de_start):
                        errors.append("deAtomic.audioEndSec must be finite >= audioStartSec")

    return errors


def inspect_sql_ddl(sql_text: str) -> dict[str, Any]:
    """Parse PostgreSQL migration DDL to verify tables, indexes, FKs, checks, RPC, and RLS comments."""
    # Strip /* ... */ comments for active DDL inspection while retaining full text for RLS check
    active_sql = re.sub(r"/\*.*?\*/", "", sql_text, flags=re.DOTALL)
    active_sql_no_line_comments = re.sub(r"--[^\n]*", "", active_sql)

    table_blocks: dict[str, str] = {}
    for match in re.finditer(
        r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\((.*?)\)\s*;",
        active_sql_no_line_comments,
        flags=re.IGNORECASE | re.DOTALL,
    ):
        table_blocks[match.group(1).lower()] = match.group(2)

    indexes: dict[str, str] = {}
    for match in re.finditer(
        r"CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s+ON\s+([^;]+);",
        active_sql_no_line_comments,
        flags=re.IGNORECASE | re.DOTALL,
    ):
        indexes[match.group(1).lower()] = match.group(2).strip()

    has_metabolize_fn = bool(
        re.search(
            r"CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+metabolize_expired_articles\s*\(\s*target_user\s+UUID\s*\)"
            r".*?RETURNS\s+TABLE\s*\(\s*archived_id\s+UUID\s*,\s*audio_key_to_purge\s+TEXT\s*\)",
            active_sql_no_line_comments,
            flags=re.IGNORECASE | re.DOTALL,
        )
    )

    comment_blocks = re.findall(r"/\*.*?\*/", sql_text, flags=re.DOTALL)
    has_rls_in_comments = any(
        "ENABLE ROW LEVEL SECURITY" in blk.upper() and "AUTH.UID()" in blk.upper()
        for blk in comment_blocks
    )
    has_active_rls = bool(
        re.search(r"ENABLE\s+ROW\s+LEVEL\s+SECURITY", active_sql_no_line_comments, flags=re.IGNORECASE)
    )

    return {
        "tables": table_blocks,
        "indexes": indexes,
        "has_metabolize_fn": has_metabolize_fn,
        "has_rls_in_comments": has_rls_in_comments,
        "has_active_rls": has_active_rls,
        "active_sql": active_sql_no_line_comments,
    }


def parse_env_file(env_path: Path) -> dict[str, str]:
    """Parse .env / .env.example key=value entries."""
    result: dict[str, str] = {}
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        result[key.strip()] = val.strip().strip('"').strip("'")
    return result


# ---------------------------------------------------------------------------
# SpecDoubleConfig (F03)
# ---------------------------------------------------------------------------


@dataclass
class SpecDoubleConfig:
    default_user_id: str = DEFAULT_USER_ID
    worker_host: str = "127.0.0.1"
    worker_port: int = 8787
    r2_bucket_name: str = "polyglot-intel-vault"
    cpu_only: bool = True
    gemini_api_key: str = ""
    supabase_url: str = ""
    user_profile_defaults: dict[str, Any] = field(
        default_factory=lambda: copy.deepcopy(CANONICAL_USER_PROFILE_DEFAULTS)
    )

    @property
    def user_id(self) -> str:
        return self.default_user_id

    @property
    def r2_bucket(self) -> str:
        return self.r2_bucket_name

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> "SpecDoubleConfig":
        source = os.environ if env is None else env
        raw_uid = source.get("USER_ID")
        if raw_uid is None:
            raw_uid = source.get("DEFAULT_USER_ID", DEFAULT_USER_ID)
        uid = raw_uid.strip()
        try:
            uuid.UUID(uid)
        except ValueError as exc:
            raise ValueError(f"USER_ID/DEFAULT_USER_ID must be a valid UUID, got {uid!r}") from exc

        raw_port = source.get("WORKER_PORT", "8787").strip()
        try:
            port = int(raw_port)
        except ValueError as exc:
            raise ValueError(f"WORKER_PORT must be an integer, got {raw_port!r}") from exc
        if port < 1 or port > 65535:
            raise ValueError(f"WORKER_PORT must be between 1 and 65535, got {port}")

        host = source.get("WORKER_HOST", "127.0.0.1").strip() or "127.0.0.1"
        bucket = (
            source.get("R2_BUCKET")
            or source.get("R2_BUCKET_NAME")
            or "polyglot-intel-vault"
        ).strip() or "polyglot-intel-vault"

        defaults = copy.deepcopy(CANONICAL_USER_PROFILE_DEFAULTS)
        defaults["user_id"] = uid
        return cls(
            default_user_id=uid,
            worker_host=host,
            worker_port=port,
            r2_bucket_name=bucket,
            cpu_only=True,
            gemini_api_key=source.get("GEMINI_API_KEY", ""),
            supabase_url=source.get("SUPABASE_URL", ""),
            user_profile_defaults=defaults,
        )


# ---------------------------------------------------------------------------
# SpecDoubleR2Storage (F04)
# ---------------------------------------------------------------------------


class SpecDoubleR2Storage:
    """Local filesystem mock/double enforcing R2 key layout, scoping, and traversal checks."""

    def __init__(self, base_dir: Path | None = None, active_user_id: str | None = None) -> None:
        self._owns_tmpdir = False
        if base_dir is None:
            self._tmpdir = tempfile.TemporaryDirectory(prefix="polyglot_r2_")
            self.base_dir = Path(self._tmpdir.name)
            self._owns_tmpdir = True
            atexit.register(self._tmpdir.cleanup)
        else:
            self.base_dir = Path(base_dir)
            self.base_dir.mkdir(parents=True, exist_ok=True)
        self.active_user_id = active_user_id
        self.is_mock = True

    def _validate_key(self, key: str, *, enforce_user_scope: bool = True) -> Path:
        if not isinstance(key, str) or not key.strip():
            raise ValueError("R2 key must be a non-empty string")
        if "\x00" in key or "\\" in key or key.startswith("/"):
            raise ValueError(f"Invalid R2 key format: {key!r}")
        parts = key.split("/")
        if any(p in ("", ".", "..") for p in parts):
            raise ValueError(f"Path traversal or empty segment in R2 key: {key!r}")
        if parts[0] != "users" or len(parts) < 3:
            raise ValueError(f"R2 key must be scoped under 'users/{{user_id}}/...': {key!r}")
        if enforce_user_scope and self.active_user_id is not None and parts[1] != self.active_user_id:
            raise PermissionError(
                f"Cross-user R2 access denied: key belongs to {parts[1]}, active user is {self.active_user_id}"
            )
        resolved = (self.base_dir / Path(*parts)).resolve()
        base_resolved = self.base_dir.resolve()
        if resolved != base_resolved and base_resolved not in resolved.parents:
            raise ValueError(f"Resolved R2 path escapes base directory: {key!r}")
        return resolved

    def build_bundle_key(self, user_id: str, article_id: str, date_str: str | None = None) -> str:
        if date_str:
            return f"users/{user_id}/bundles/{date_str}/{article_id}.json"
        return f"users/{user_id}/bundles/{article_id}/bundle.v1.json"

    def build_audio_key(self, user_id: str, article_id: str, date_str: str | None = None) -> str:
        if date_str:
            return f"users/{user_id}/bundles/{date_str}/{article_id}.opus"
        return f"users/{user_id}/bundles/{article_id}/narration.opus"

    def build_asset_key(
        self, user_id: str, article_id: str, asset_id: str, date_str: str | None = None
    ) -> str:
        if date_str:
            return f"users/{user_id}/bundles/{date_str}/assets/{asset_id}.webp"
        return f"users/{user_id}/bundles/{article_id}/figures/{asset_id}.webp"

    def build_briefing_key(self, user_id: str, date_str: str) -> str:
        return f"users/{user_id}/briefings/{date_str}/morning_radio.opus"

    def build_memo_key(self, user_id: str, flag_id: str) -> str:
        return f"users/{user_id}/memos/{flag_id}.opus"

    def upload_bytes(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> str:
        del content_type
        target = self._validate_key(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return key

    def upload_json(self, key: str, payload: dict[str, Any]) -> str:
        raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        return self.upload_bytes(key, raw, content_type="application/json")

    def download_bytes(self, key: str) -> bytes:
        target = self._validate_key(key)
        if not target.is_file():
            raise FileNotFoundError(f"R2 object not found: {key}")
        return target.read_bytes()

    def download_json(self, key: str) -> dict[str, Any]:
        return json.loads(self.download_bytes(key).decode("utf-8"))

    def delete_key(self, key: str) -> bool:
        target = self._validate_key(key)
        if target.is_file():
            target.unlink()
            return True
        return False

    def batch_delete(self, keys: list[str]) -> int:
        deleted = 0
        for key in keys:
            if self.delete_key(key):
                deleted += 1
        return deleted

    def exists(self, key: str) -> bool:
        target = self._validate_key(key)
        return target.is_file()

    def list_keys(self, prefix: str = "") -> list[str]:
        if prefix:
            norm = prefix.rstrip("/")
            if ".." in norm.split("/") or norm.startswith("/") or "\\" in norm:
                raise ValueError(f"Invalid R2 list prefix: {prefix!r}")
            if self.active_user_id is not None and norm.startswith("users/"):
                parts = norm.split("/")
                if len(parts) >= 2 and parts[1] != self.active_user_id:
                    raise PermissionError("Cross-user R2 prefix listing denied")
        results: list[str] = []
        base = self.base_dir.resolve()
        for path in base.rglob("*"):
            if path.is_file():
                rel = path.relative_to(base).as_posix()
                if not prefix or rel.startswith(prefix):
                    results.append(rel)
        return sorted(results)


# ---------------------------------------------------------------------------
# SpecDoubleSupabase (F05 + F02 SQLite Execution Double)
# ---------------------------------------------------------------------------


def _parse_iso(ts: str) -> dt.datetime:
    clean = ts.strip()
    if clean.endswith("Z"):
        clean = clean[:-1] + "+00:00"
    parsed = dt.datetime.fromisoformat(clean)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


class SpecDoubleSupabase:
    """SQLite-backed offline Supabase double enforcing all 8 tables, CHECKs, FKs, UNIQUEs, and isolation."""

    def __init__(self, db_path: Path | None = None) -> None:
        uri = ":memory:" if db_path is None else str(db_path)
        self.conn = sqlite3.connect(uri, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON;")
        self._init_schema()

    def close(self) -> None:
        self.conn.close()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS user_profiles (
                user_id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL DEFAULT 'Owner',
                lang_profile TEXT NOT NULL,
                commute_prefs TEXT NOT NULL,
                byok_settings TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS source_subscriptions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
                domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
                source_type TEXT NOT NULL CHECK (source_type IN ('rss_full', 'rss_headline_only', 'arxiv_api', 'podcast_rss')),
                feed_url TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS study_articles (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                source_id TEXT REFERENCES source_subscriptions(id) ON DELETE SET NULL,
                same_event_cluster_id TEXT,
                funnel_stage TEXT NOT NULL CHECK (funnel_stage IN ('L0_RAW', 'L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST', 'COLD_ARCHIVE')),
                ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('auto_feed', 'bookmarklet', 'manual_url', 'manual_pdf')),
                lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de', 'tri_relay')),
                domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
                title TEXT NOT NULL,
                original_url TEXT,
                pulse_summary_zh TEXT,
                r2_bundle_key TEXT,
                r2_audio_key TEXT,
                audio_duration_sec REAL,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                read_status TEXT NOT NULL DEFAULT 'unread' CHECK (read_status IN ('unread', 'in_progress', 'completed', 'fluency_loop')),
                published_at TEXT,
                expires_at TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS lexical_ledger (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                lang TEXT NOT NULL CHECK (lang IN ('en', 'ja', 'de')),
                lemma TEXT NOT NULL,
                surface_forms TEXT NOT NULL DEFAULT '[]',
                pos_or_kind TEXT NOT NULL DEFAULT 'vocab' CHECK (pos_or_kind IN ('vocab', 'collocation', 'syntax_pattern')),
                zh_core_gloss TEXT NOT NULL,
                spoken_counterpart TEXT,
                false_friend_note TEXT,
                scaffold_tier INTEGER NOT NULL DEFAULT 0 CHECK (scaffold_tier BETWEEN 0 AND 3),
                fsrs_state INTEGER NOT NULL DEFAULT 0,
                fsrs_stability REAL NOT NULL DEFAULT 0.0,
                fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                last_review_at TEXT,
                next_review_at TEXT NOT NULL,
                fsrs_card_raw TEXT NOT NULL DEFAULT '{}',
                UNIQUE (user_id, lang, lemma)
            );

            CREATE TABLE IF NOT EXISTS concept_ledger (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                canonical_key TEXT NOT NULL,
                domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
                depth_level INTEGER NOT NULL DEFAULT 1 CHECK (depth_level BETWEEN 1 AND 3),
                trilingual_terms TEXT NOT NULL DEFAULT '{"en": "", "ja": "", "de": ""}',
                mastery_notes TEXT,
                updated_at TEXT NOT NULL,
                UNIQUE (user_id, canonical_key)
            );

            CREATE TABLE IF NOT EXISTS commute_flags (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                article_id TEXT NOT NULL REFERENCES study_articles(id) ON DELETE CASCADE,
                paragraph_id TEXT NOT NULL,
                sentence_id TEXT,
                selected_text TEXT,
                audio_sec REAL,
                track_hint TEXT NOT NULL DEFAULT 'both' CHECK (track_hint IN ('track_a_lang', 'track_b_domain', 'both')),
                voice_memo_r2_key TEXT,
                voice_memo_transcript TEXT,
                prewarmed_blue_card TEXT,
                prewarmed_gold_card TEXT,
                inbox_status TEXT NOT NULL DEFAULT 'pending' CHECK (inbox_status IN ('pending', 'processing', 'prewarmed', 'resolved', 'failed')),
                claimed_by TEXT,
                claim_expires_at TEXT,
                attempt_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dossiers (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                slug TEXT NOT NULL,
                title TEXT NOT NULL,
                domain TEXT NOT NULL CHECK (domain IN ('finance', 'politics', 'ai')),
                evolving_synthesis TEXT,
                updated_at TEXT NOT NULL,
                UNIQUE (user_id, slug)
            );

            CREATE TABLE IF NOT EXISTS thesis_cards (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
                dossier_id TEXT NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
                source_article_id TEXT REFERENCES study_articles(id) ON DELETE SET NULL,
                paragraph_anchor TEXT,
                core_claim TEXT NOT NULL,
                causal_dominoes TEXT NOT NULL DEFAULT '[]',
                counter_steelman TEXT,
                key_foreign_expressions TEXT NOT NULL DEFAULT '[]',
                fsrs_stability REAL NOT NULL DEFAULT 3.0,
                next_review_at TEXT NOT NULL,
                fsrs_card_raw TEXT NOT NULL DEFAULT '{}',
                exported_md_at TEXT,
                created_at TEXT NOT NULL
            );
            """
        )
        self.conn.commit()

    @staticmethod
    def _row_to_profile(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "user_id": row["user_id"],
            "display_name": row["display_name"],
            "lang_profile": json.loads(row["lang_profile"]),
            "commute_prefs": json.loads(row["commute_prefs"]),
            "byok_settings": json.loads(row["byok_settings"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    @staticmethod
    def _row_to_article(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "user_id": row["user_id"],
            "source_id": row["source_id"],
            "same_event_cluster_id": row["same_event_cluster_id"],
            "funnel_stage": row["funnel_stage"],
            "ingest_origin": row["ingest_origin"],
            "lang": row["lang"],
            "domain": row["domain"],
            "title": row["title"],
            "original_url": row["original_url"],
            "pulse_summary_zh": json.loads(row["pulse_summary_zh"]) if row["pulse_summary_zh"] else None,
            "r2_bundle_key": row["r2_bundle_key"],
            "r2_audio_key": row["r2_audio_key"],
            "audio_duration_sec": row["audio_duration_sec"],
            "is_pinned": bool(row["is_pinned"]),
            "read_status": row["read_status"],
            "published_at": row["published_at"],
            "expires_at": row["expires_at"],
            "created_at": row["created_at"],
        }

    @staticmethod
    def _row_to_lexical(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "user_id": row["user_id"],
            "lang": row["lang"],
            "lemma": row["lemma"],
            "surface_forms": json.loads(row["surface_forms"]),
            "pos_or_kind": row["pos_or_kind"],
            "zh_core_gloss": row["zh_core_gloss"],
            "spoken_counterpart": row["spoken_counterpart"],
            "false_friend_note": row["false_friend_note"],
            "scaffold_tier": row["scaffold_tier"],
            "fsrs_state": row["fsrs_state"],
            "fsrs_stability": row["fsrs_stability"],
            "fsrs_difficulty": row["fsrs_difficulty"],
            "reps": row["reps"],
            "lapses": row["lapses"],
            "last_review_at": row["last_review_at"],
            "next_review_at": row["next_review_at"],
            "fsrs_card_raw": json.loads(row["fsrs_card_raw"]),
        }

    @staticmethod
    def _row_to_concept(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "user_id": row["user_id"],
            "canonical_key": row["canonical_key"],
            "domain": row["domain"],
            "depth_level": row["depth_level"],
            "trilingual_terms": json.loads(row["trilingual_terms"]),
            "mastery_notes": row["mastery_notes"],
            "updated_at": row["updated_at"],
        }

    @staticmethod
    def _row_to_flag(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "user_id": row["user_id"],
            "article_id": row["article_id"],
            "paragraph_id": row["paragraph_id"],
            "sentence_id": row["sentence_id"],
            "selected_text": row["selected_text"],
            "audio_sec": row["audio_sec"],
            "track_hint": row["track_hint"],
            "voice_memo_r2_key": row["voice_memo_r2_key"],
            "voice_memo_transcript": row["voice_memo_transcript"],
            "prewarmed_blue_card": (
                json.loads(row["prewarmed_blue_card"]) if row["prewarmed_blue_card"] else None
            ),
            "prewarmed_gold_card": (
                json.loads(row["prewarmed_gold_card"]) if row["prewarmed_gold_card"] else None
            ),
            "inbox_status": row["inbox_status"],
            "claimed_by": row["claimed_by"],
            "claim_expires_at": row["claim_expires_at"],
            "attempt_count": int(row["attempt_count"] or 0),
            "last_error": row["last_error"],
            "created_at": row["created_at"],
        }

    @staticmethod
    def _row_to_thesis(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "user_id": row["user_id"],
            "dossier_id": row["dossier_id"],
            "source_article_id": row["source_article_id"],
            "paragraph_anchor": row["paragraph_anchor"],
            "core_claim": row["core_claim"],
            "causal_dominoes": json.loads(row["causal_dominoes"]),
            "counter_steelman": row["counter_steelman"],
            "key_foreign_expressions": json.loads(row["key_foreign_expressions"]),
            "fsrs_stability": row["fsrs_stability"],
            "next_review_at": row["next_review_at"],
            "fsrs_card_raw": json.loads(row["fsrs_card_raw"]),
            "exported_md_at": row["exported_md_at"],
            "created_at": row["created_at"],
        }

    def ensure_default_profile(self, user_id: str = DEFAULT_USER_ID) -> dict[str, Any]:
        existing = self.get_profile(user_id)
        if existing is not None:
            return existing
        now = _now_iso()
        defaults = copy.deepcopy(CANONICAL_USER_PROFILE_DEFAULTS)
        self.conn.execute(
            """
            INSERT INTO user_profiles (user_id, display_name, lang_profile, commute_prefs, byok_settings, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                defaults["display_name"],
                json.dumps(defaults["lang_profile"]),
                json.dumps(defaults["commute_prefs"]),
                json.dumps(defaults["byok_settings"]),
                now,
                now,
            ),
        )
        self.conn.commit()
        return self.get_profile(user_id)  # type: ignore[return-value]

    def get_profile(self, user_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM user_profiles WHERE user_id = ?", (user_id,)
        ).fetchone()
        return None if row is None else self._row_to_profile(row)

    def upsert_profile(self, profile: dict[str, Any]) -> dict[str, Any]:
        uid = profile.get("user_id") or DEFAULT_USER_ID
        now = _now_iso()
        existing = self.get_profile(uid)
        defaults = copy.deepcopy(CANONICAL_USER_PROFILE_DEFAULTS)
        display_name = profile.get(
            "display_name",
            existing["display_name"] if existing else defaults["display_name"],
        )
        lang_profile = profile.get(
            "lang_profile",
            existing["lang_profile"] if existing else defaults["lang_profile"],
        )
        commute_prefs = profile.get(
            "commute_prefs",
            existing["commute_prefs"] if existing else defaults["commute_prefs"],
        )
        byok_settings = profile.get(
            "byok_settings",
            existing["byok_settings"] if existing else defaults["byok_settings"],
        )
        self.conn.execute(
            """
            INSERT INTO user_profiles (user_id, display_name, lang_profile, commute_prefs, byok_settings, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                display_name = excluded.display_name,
                lang_profile = excluded.lang_profile,
                commute_prefs = excluded.commute_prefs,
                byok_settings = excluded.byok_settings,
                updated_at = excluded.updated_at
            """,
            (
                uid,
                display_name,
                json.dumps(lang_profile, ensure_ascii=False),
                json.dumps(commute_prefs, ensure_ascii=False),
                json.dumps(byok_settings, ensure_ascii=False),
                existing["created_at"] if existing else now,
                now,
            ),
        )
        self.conn.commit()
        return self.get_profile(uid)  # type: ignore[return-value]

    def delete_profile(self, user_id: str) -> bool:
        cur = self.conn.execute("DELETE FROM user_profiles WHERE user_id = ?", (user_id,))
        self.conn.commit()
        return cur.rowcount > 0

    def upsert_subscription(self, sub: dict[str, Any]) -> dict[str, Any]:
        uid = sub["user_id"]
        sid = sub.get("id") or str(uuid.uuid4())
        now = _now_iso()
        self.conn.execute(
            """
            INSERT INTO source_subscriptions (id, user_id, name, lang, domain, source_type, feed_url, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                lang = excluded.lang,
                domain = excluded.domain,
                source_type = excluded.source_type,
                feed_url = excluded.feed_url,
                is_active = excluded.is_active
            """,
            (
                sid,
                uid,
                sub["name"],
                sub["lang"],
                sub["domain"],
                sub["source_type"],
                sub["feed_url"],
                1 if sub.get("is_active", True) else 0,
                sub.get("created_at") or now,
            ),
        )
        self.conn.commit()
        row = self.conn.execute("SELECT * FROM source_subscriptions WHERE id = ?", (sid,)).fetchone()
        return {**dict(row), "is_active": bool(row["is_active"])}

    def list_subscriptions(self, user_id: str, active_only: bool = True) -> list[dict[str, Any]]:
        q = "SELECT * FROM source_subscriptions WHERE user_id = ?"
        params: list[Any] = [user_id]
        if active_only:
            q += " AND is_active = 1"
        rows = self.conn.execute(q, params).fetchall()
        return [{**dict(r), "is_active": bool(r["is_active"])} for r in rows]

    def delete_subscription(self, sub_id: str, user_id: str) -> bool:
        cur = self.conn.execute(
            "DELETE FROM source_subscriptions WHERE id = ? AND user_id = ?",
            (sub_id, user_id),
        )
        self.conn.commit()
        return cur.rowcount > 0

    def upsert_article(self, article: dict[str, Any]) -> dict[str, Any]:
        aid = article.get("id") or str(uuid.uuid4())
        uid = article["user_id"]
        now = _now_iso()
        existing = self.get_article(aid, uid)
        if existing is None:
            any_owner = self.conn.execute(
                "SELECT user_id FROM study_articles WHERE id = ?", (aid,)
            ).fetchone()
            if any_owner is not None and any_owner["user_id"] != uid:
                raise PermissionError("Cannot overwrite another user's study_article")

        pulse = article.get("pulse_summary_zh")
        self.conn.execute(
            """
            INSERT INTO study_articles (
                id, user_id, source_id, same_event_cluster_id, funnel_stage,
                ingest_origin, lang, domain, title, original_url, pulse_summary_zh,
                r2_bundle_key, r2_audio_key, audio_duration_sec, is_pinned,
                read_status, published_at, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                source_id = excluded.source_id,
                same_event_cluster_id = excluded.same_event_cluster_id,
                funnel_stage = excluded.funnel_stage,
                ingest_origin = excluded.ingest_origin,
                lang = excluded.lang,
                domain = excluded.domain,
                title = excluded.title,
                original_url = excluded.original_url,
                pulse_summary_zh = excluded.pulse_summary_zh,
                r2_bundle_key = excluded.r2_bundle_key,
                r2_audio_key = excluded.r2_audio_key,
                audio_duration_sec = excluded.audio_duration_sec,
                is_pinned = excluded.is_pinned,
                read_status = excluded.read_status,
                published_at = excluded.published_at,
                expires_at = excluded.expires_at
            """,
            (
                aid,
                uid,
                article.get("source_id"),
                article.get("same_event_cluster_id"),
                article["funnel_stage"],
                article["ingest_origin"],
                article["lang"],
                article["domain"],
                article["title"],
                article.get("original_url"),
                json.dumps(pulse, ensure_ascii=False) if pulse is not None else None,
                article.get("r2_bundle_key"),
                article.get("r2_audio_key"),
                article.get("audio_duration_sec"),
                1 if article.get("is_pinned", False) else 0,
                article.get("read_status", "unread"),
                article.get("published_at"),
                article.get("expires_at"),
                article.get("created_at") or now,
            ),
        )
        self.conn.commit()
        return self.get_article(aid, uid)  # type: ignore[return-value]

    def get_article(self, article_id: str, user_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM study_articles WHERE id = ? AND user_id = ?",
            (article_id, user_id),
        ).fetchone()
        return None if row is None else self._row_to_article(row)

    def list_articles(
        self, user_id: str, funnel_stage: str | None = None, limit: int = 50
    ) -> list[dict[str, Any]]:
        q = "SELECT * FROM study_articles WHERE user_id = ?"
        params: list[Any] = [user_id]
        if funnel_stage is not None:
            q += " AND funnel_stage = ?"
            params.append(funnel_stage)
        q += " ORDER BY created_at DESC LIMIT ?"
        params.append(limit)
        rows = self.conn.execute(q, params).fetchall()
        return [self._row_to_article(r) for r in rows]

    def update_article(self, article_id: str, user_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        existing = self.get_article(article_id, user_id)
        if existing is None:
            return None
        merged = {**existing, **patch}
        return self.upsert_article(merged)

    def delete_article(self, article_id: str, user_id: str) -> bool:
        cur = self.conn.execute(
            "DELETE FROM study_articles WHERE id = ? AND user_id = ?",
            (article_id, user_id),
        )
        self.conn.commit()
        return cur.rowcount > 0

    def upsert_lexical_entry(self, entry: dict[str, Any]) -> dict[str, Any]:
        uid = entry["user_id"]
        lid = entry.get("id") or str(uuid.uuid4())
        now = _now_iso()
        self.conn.execute(
            """
            INSERT INTO lexical_ledger (
                id, user_id, lang, lemma, surface_forms, pos_or_kind, zh_core_gloss,
                spoken_counterpart, false_friend_note, scaffold_tier, fsrs_state,
                fsrs_stability, fsrs_difficulty, reps, lapses, last_review_at,
                next_review_at, fsrs_card_raw
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, lang, lemma) DO UPDATE SET
                surface_forms = excluded.surface_forms,
                pos_or_kind = excluded.pos_or_kind,
                zh_core_gloss = excluded.zh_core_gloss,
                spoken_counterpart = excluded.spoken_counterpart,
                false_friend_note = excluded.false_friend_note,
                scaffold_tier = excluded.scaffold_tier,
                fsrs_state = excluded.fsrs_state,
                fsrs_stability = excluded.fsrs_stability,
                fsrs_difficulty = excluded.fsrs_difficulty,
                reps = excluded.reps,
                lapses = excluded.lapses,
                last_review_at = excluded.last_review_at,
                next_review_at = excluded.next_review_at,
                fsrs_card_raw = excluded.fsrs_card_raw
            """,
            (
                lid,
                uid,
                entry["lang"],
                entry["lemma"],
                json.dumps(entry.get("surface_forms", []), ensure_ascii=False),
                entry.get("pos_or_kind", "vocab"),
                entry["zh_core_gloss"],
                entry.get("spoken_counterpart"),
                entry.get("false_friend_note"),
                entry.get("scaffold_tier", 0),
                entry.get("fsrs_state", 0),
                entry.get("fsrs_stability", 0.0),
                entry.get("fsrs_difficulty", 5.0),
                entry.get("reps", 0),
                entry.get("lapses", 0),
                entry.get("last_review_at"),
                entry.get("next_review_at") or now,
                json.dumps(entry.get("fsrs_card_raw", {}), ensure_ascii=False),
            ),
        )
        self.conn.commit()
        return self.get_lexical_entry(uid, entry["lang"], entry["lemma"])  # type: ignore[return-value]

    def insert_lexical_entry_strict(self, entry: dict[str, Any]) -> dict[str, Any]:
        """Insert without ON CONFLICT so callers/tests can verify UNIQUE(user_id, lang, lemma)."""
        lid = entry.get("id") or str(uuid.uuid4())
        now = _now_iso()
        self.conn.execute(
            """
            INSERT INTO lexical_ledger (
                id, user_id, lang, lemma, surface_forms, pos_or_kind, zh_core_gloss,
                spoken_counterpart, false_friend_note, scaffold_tier, fsrs_state,
                fsrs_stability, fsrs_difficulty, reps, lapses, last_review_at,
                next_review_at, fsrs_card_raw
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                lid,
                entry["user_id"],
                entry["lang"],
                entry["lemma"],
                json.dumps(entry.get("surface_forms", []), ensure_ascii=False),
                entry.get("pos_or_kind", "vocab"),
                entry["zh_core_gloss"],
                entry.get("spoken_counterpart"),
                entry.get("false_friend_note"),
                entry.get("scaffold_tier", 0),
                entry.get("fsrs_state", 0),
                entry.get("fsrs_stability", 0.0),
                entry.get("fsrs_difficulty", 5.0),
                entry.get("reps", 0),
                entry.get("lapses", 0),
                entry.get("last_review_at"),
                entry.get("next_review_at") or now,
                json.dumps(entry.get("fsrs_card_raw", {}), ensure_ascii=False),
            ),
        )
        self.conn.commit()
        return self.get_lexical_entry(entry["user_id"], entry["lang"], entry["lemma"])  # type: ignore[return-value]

    def get_lexical_entry(self, user_id: str, lang: str, lemma: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM lexical_ledger WHERE user_id = ? AND lang = ? AND lemma = ?",
            (user_id, lang, lemma),
        ).fetchone()
        return None if row is None else self._row_to_lexical(row)

    def list_lexical_entries(self, user_id: str, lang: str | None = None) -> list[dict[str, Any]]:
        q = "SELECT * FROM lexical_ledger WHERE user_id = ?"
        params: list[Any] = [user_id]
        if lang is not None:
            q += " AND lang = ?"
            params.append(lang)
        rows = self.conn.execute(q, params).fetchall()
        return [self._row_to_lexical(r) for r in rows]

    def list_due_lexical(
        self, user_id: str, lang: str | None = None, within_hours: int = 12, now_iso: str | None = None
    ) -> list[dict[str, Any]]:
        now = _parse_iso(now_iso) if now_iso else dt.datetime.now(dt.timezone.utc)
        cutoff = now + dt.timedelta(hours=within_hours)
        q = "SELECT * FROM lexical_ledger WHERE user_id = ? AND scaffold_tier < 3"
        params: list[Any] = [user_id]
        if lang is not None:
            q += " AND lang = ?"
            params.append(lang)
        rows = self.conn.execute(q, params).fetchall()
        results = []
        for r in rows:
            item = self._row_to_lexical(r)
            if _parse_iso(item["next_review_at"]) <= cutoff:
                results.append(item)
        return results

    def upsert_concept(self, concept: dict[str, Any]) -> dict[str, Any]:
        uid = concept["user_id"]
        cid = concept.get("id") or str(uuid.uuid4())
        now = _now_iso()
        self.conn.execute(
            """
            INSERT INTO concept_ledger (
                id, user_id, canonical_key, domain, depth_level, trilingual_terms, mastery_notes, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, canonical_key) DO UPDATE SET
                domain = excluded.domain,
                depth_level = excluded.depth_level,
                trilingual_terms = excluded.trilingual_terms,
                mastery_notes = excluded.mastery_notes,
                updated_at = excluded.updated_at
            """,
            (
                cid,
                uid,
                concept["canonical_key"],
                concept["domain"],
                concept.get("depth_level", 1),
                json.dumps(
                    concept.get("trilingual_terms", {"en": "", "ja": "", "de": ""}),
                    ensure_ascii=False,
                ),
                concept.get("mastery_notes"),
                concept.get("updated_at") or now,
            ),
        )
        self.conn.commit()
        return self.get_concept(uid, concept["canonical_key"])  # type: ignore[return-value]

    def get_concept(self, user_id: str, canonical_key: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM concept_ledger WHERE user_id = ? AND canonical_key = ?",
            (user_id, canonical_key),
        ).fetchone()
        return None if row is None else self._row_to_concept(row)

    def list_concepts(self, user_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM concept_ledger WHERE user_id = ?", (user_id,)
        ).fetchall()
        return [self._row_to_concept(r) for r in rows]

    def create_flag(self, flag: dict[str, Any]) -> dict[str, Any]:
        fid = flag.get("id") or str(uuid.uuid4())
        now = _now_iso()
        blue = flag.get("prewarmed_blue_card")
        gold = flag.get("prewarmed_gold_card")
        self.conn.execute(
            """
            INSERT INTO commute_flags (
                id, user_id, article_id, paragraph_id, sentence_id, selected_text,
                audio_sec, track_hint, voice_memo_r2_key, voice_memo_transcript,
                prewarmed_blue_card, prewarmed_gold_card, inbox_status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fid,
                flag["user_id"],
                flag["article_id"],
                flag["paragraph_id"],
                flag.get("sentence_id"),
                flag.get("selected_text"),
                flag.get("audio_sec"),
                flag.get("track_hint", "both"),
                flag.get("voice_memo_r2_key"),
                flag.get("voice_memo_transcript"),
                json.dumps(blue, ensure_ascii=False) if blue is not None else None,
                json.dumps(gold, ensure_ascii=False) if gold is not None else None,
                flag.get("inbox_status", "pending"),
                flag.get("created_at") or now,
            ),
        )
        self.conn.commit()
        row = self.conn.execute("SELECT * FROM commute_flags WHERE id = ?", (fid,)).fetchone()
        return self._row_to_flag(row)

    def list_flags(self, user_id: str, inbox_status: str | None = None) -> list[dict[str, Any]]:
        q = "SELECT * FROM commute_flags WHERE user_id = ?"
        params: list[Any] = [user_id]
        if inbox_status is not None:
            q += " AND inbox_status = ?"
            params.append(inbox_status)
        q += " ORDER BY created_at DESC"
        rows = self.conn.execute(q, params).fetchall()
        return [self._row_to_flag(r) for r in rows]

    def get_flag(self, flag_id: str, user_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM commute_flags WHERE id = ? AND user_id = ?", (flag_id, user_id)
        ).fetchone()
        return None if row is None else self._row_to_flag(row)

    def update_flag(self, flag_id: str, user_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM commute_flags WHERE id = ? AND user_id = ?", (flag_id, user_id)
        ).fetchone()
        if row is None:
            return None
        current = self._row_to_flag(row)
        merged = {**current, **patch}
        blue = merged.get("prewarmed_blue_card")
        gold = merged.get("prewarmed_gold_card")
        self.conn.execute(
            """
            UPDATE commute_flags SET
                voice_memo_r2_key = ?,
                voice_memo_transcript = ?,
                prewarmed_blue_card = ?,
                prewarmed_gold_card = ?,
                inbox_status = ?,
                claimed_by = ?,
                claim_expires_at = ?,
                attempt_count = ?,
                last_error = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                merged.get("voice_memo_r2_key"),
                merged.get("voice_memo_transcript"),
                json.dumps(blue, ensure_ascii=False) if blue is not None else None,
                json.dumps(gold, ensure_ascii=False) if gold is not None else None,
                merged["inbox_status"],
                merged.get("claimed_by"),
                merged.get("claim_expires_at"),
                int(merged.get("attempt_count") or 0),
                merged.get("last_error"),
                flag_id,
                user_id,
            ),
        )
        self.conn.commit()
        updated = self.conn.execute(
            "SELECT * FROM commute_flags WHERE id = ? AND user_id = ?", (flag_id, user_id)
        ).fetchone()
        return self._row_to_flag(updated)

    def upsert_dossier(self, dossier: dict[str, Any]) -> dict[str, Any]:
        uid = dossier["user_id"]
        did = dossier.get("id") or str(uuid.uuid4())
        now = _now_iso()
        self.conn.execute(
            """
            INSERT INTO dossiers (id, user_id, slug, title, domain, evolving_synthesis, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, slug) DO UPDATE SET
                title = excluded.title,
                domain = excluded.domain,
                evolving_synthesis = excluded.evolving_synthesis,
                updated_at = excluded.updated_at
            """,
            (
                did,
                uid,
                dossier["slug"],
                dossier["title"],
                dossier["domain"],
                dossier.get("evolving_synthesis"),
                dossier.get("updated_at") or now,
            ),
        )
        self.conn.commit()
        row = self.conn.execute(
            "SELECT * FROM dossiers WHERE user_id = ? AND slug = ?", (uid, dossier["slug"])
        ).fetchone()
        return dict(row)

    def insert_dossier_strict(self, dossier: dict[str, Any]) -> dict[str, Any]:
        did = dossier.get("id") or str(uuid.uuid4())
        now = _now_iso()
        self.conn.execute(
            """
            INSERT INTO dossiers (id, user_id, slug, title, domain, evolving_synthesis, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                did,
                dossier["user_id"],
                dossier["slug"],
                dossier["title"],
                dossier["domain"],
                dossier.get("evolving_synthesis"),
                dossier.get("updated_at") or now,
            ),
        )
        self.conn.commit()
        row = self.conn.execute("SELECT * FROM dossiers WHERE id = ?", (did,)).fetchone()
        return dict(row)

    def list_dossiers(self, user_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM dossiers WHERE user_id = ? ORDER BY updated_at DESC", (user_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    def get_dossier(self, dossier_id: str, user_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM dossiers WHERE id = ? AND user_id = ?", (dossier_id, user_id)
        ).fetchone()
        return None if row is None else dict(row)

    def create_thesis_card(self, card: dict[str, Any]) -> dict[str, Any]:
        tid = card.get("id") or str(uuid.uuid4())
        now_dt = dt.datetime.now(dt.timezone.utc)
        now = now_dt.isoformat().replace("+00:00", "Z")
        next_rev = card.get("next_review_at") or (
            (now_dt + dt.timedelta(days=3)).isoformat().replace("+00:00", "Z")
        )
        self.conn.execute(
            """
            INSERT INTO thesis_cards (
                id, user_id, dossier_id, source_article_id, paragraph_anchor,
                core_claim, causal_dominoes, counter_steelman, key_foreign_expressions,
                fsrs_stability, next_review_at, fsrs_card_raw, exported_md_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tid,
                card["user_id"],
                card["dossier_id"],
                card.get("source_article_id"),
                card.get("paragraph_anchor"),
                card["core_claim"],
                json.dumps(card.get("causal_dominoes", []), ensure_ascii=False),
                card.get("counter_steelman"),
                json.dumps(card.get("key_foreign_expressions", []), ensure_ascii=False),
                card.get("fsrs_stability", 3.0),
                next_rev,
                json.dumps(card.get("fsrs_card_raw", {}), ensure_ascii=False),
                card.get("exported_md_at"),
                card.get("created_at") or now,
            ),
        )
        self.conn.commit()
        row = self.conn.execute("SELECT * FROM thesis_cards WHERE id = ?", (tid,)).fetchone()
        return self._row_to_thesis(row)

    def list_thesis_cards(
        self, user_id: str, dossier_id: str | None = None
    ) -> list[dict[str, Any]]:
        q = "SELECT * FROM thesis_cards WHERE user_id = ?"
        params: list[Any] = [user_id]
        if dossier_id is not None:
            q += " AND dossier_id = ?"
            params.append(dossier_id)
        rows = self.conn.execute(q, params).fetchall()
        return [self._row_to_thesis(r) for r in rows]

    def get_thesis_card(self, card_id: str, user_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM thesis_cards WHERE id = ? AND user_id = ?", (card_id, user_id)
        ).fetchone()
        return None if row is None else self._row_to_thesis(row)

    def update_thesis_card(
        self, card_id: str, user_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        current = self.get_thesis_card(card_id, user_id)
        if current is None:
            return None
        merged = {**current, **patch}
        self.conn.execute(
            """
            UPDATE thesis_cards SET
                fsrs_stability = ?,
                next_review_at = ?,
                fsrs_card_raw = ?,
                exported_md_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                merged["fsrs_stability"],
                merged["next_review_at"],
                json.dumps(merged.get("fsrs_card_raw", {}), ensure_ascii=False),
                merged.get("exported_md_at"),
                card_id,
                user_id,
            ),
        )
        self.conn.commit()
        return self.get_thesis_card(card_id, user_id)

    def metabolize_expired_articles(
        self, user_id: str, now_iso: str | None = None
    ) -> list[dict[str, Any]]:
        """Archive expired unread unpinned items for user_id, returning pre-purge audio keys."""
        now_dt = _parse_iso(now_iso) if now_iso else dt.datetime.now(dt.timezone.utc)
        candidates = self.conn.execute(
            """
            SELECT id, r2_audio_key, expires_at
            FROM study_articles
            WHERE user_id = ?
              AND is_pinned = 0
              AND funnel_stage IN ('L1_PULSE', 'L2_BUNDLE', 'MORNING_DIGEST')
              AND read_status = 'unread'
              AND expires_at IS NOT NULL
            """,
            (user_id,),
        ).fetchall()

        archived: list[dict[str, Any]] = []
        for row in candidates:
            if _parse_iso(row["expires_at"]) < now_dt:
                archived.append(
                    {
                        "archived_id": row["id"],
                        "audio_key_to_purge": row["r2_audio_key"],
                    }
                )

        if archived:
            ids = [item["archived_id"] for item in archived]
            placeholders = ",".join("?" for _ in ids)
            self.conn.execute(
                f"""
                UPDATE study_articles
                SET funnel_stage = 'COLD_ARCHIVE',
                    r2_audio_key = NULL
                WHERE user_id = ? AND id IN ({placeholders})
                """,
                [user_id, *ids],
            )
            self.conn.commit()

        return archived


# ---------------------------------------------------------------------------
# SpecDoubleLLMProvider (F06)
# ---------------------------------------------------------------------------


class SpecDoubleLLMBase(ABC):
    """BYOK Seam #1 abstract base class."""

    provider_name: str = "base"

    @abstractmethod
    def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
    ) -> str:
        raise NotImplementedError

    @abstractmethod
    def generate_structured(
        self,
        prompt: str,
        response_schema: Any,
        *,
        system_instruction: str | None = None,
        max_retries: int = 2,
    ) -> Any:
        raise NotImplementedError

    @abstractmethod
    def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
        raise NotImplementedError


def _strip_markdown_fences(raw_text: str) -> str:
    """Strip outer markdown code fences and surrounding prose while preserving inner backticks/UTF-8."""
    text = raw_text.strip()
    fence_match = re.search(r"```(?:[a-zA-Z0-9_-]+)?\s*\n(.*?)\n```", text, flags=re.DOTALL)
    if fence_match:
        return fence_match.group(1).strip()

    # Fallback: locate outermost JSON object or array
    obj_start = text.find("{")
    obj_end = text.rfind("}")
    arr_start = text.find("[")
    arr_end = text.rfind("]")
    if obj_start != -1 and obj_end > obj_start and (arr_start == -1 or obj_start < arr_start):
        return text[obj_start : obj_end + 1].strip()
    if arr_start != -1 and arr_end > arr_start:
        return text[arr_start : arr_end + 1].strip()
    return text


def _validate_against_schema_or_model(data: Any, response_schema: Any) -> Any:
    if response_schema is None:
        return data
    if hasattr(response_schema, "model_validate"):
        return response_schema.model_validate(data)
    if isinstance(response_schema, dict):
        if not isinstance(data, dict):
            raise ValueError("Structured output must be a JSON object")
        required = response_schema.get("required", [])
        for field_name in required:
            if field_name not in data:
                raise ValueError(f"Missing required field in structured output: {field_name}")
        props = response_schema.get("properties", {})
        for k, spec in props.items():
            if k in data and isinstance(spec, dict):
                expected_type = spec.get("type")
                if expected_type == "string" and not isinstance(data[k], str):
                    raise ValueError(f"Field {k!r} must be string")
                if expected_type == "array" and not isinstance(data[k], list):
                    raise ValueError(f"Field {k!r} must be array")
                if expected_type == "integer" and not _is_int(data[k]):
                    raise ValueError(f"Field {k!r} must be integer")
        return data
    return data


def _default_structured_payload(response_schema: Any) -> dict[str, Any]:
    if isinstance(response_schema, dict):
        props = response_schema.get("properties", {})
        if props:
            out: dict[str, Any] = {}
            for k, spec in props.items():
                t = spec.get("type") if isinstance(spec, dict) else None
                if t == "array":
                    out[k] = ["item_1"]
                elif t == "integer":
                    out[k] = 1
                elif t == "number":
                    out[k] = 1.0
                elif t == "boolean":
                    out[k] = True
                else:
                    out[k] = f"deterministic_{k}"
            return out
    return {"coreThesis": "Deterministic policy rate shift", "causalChain": ["Wage growth", "Rate hike"]}


class SpecDoubleAntigravityProvider(SpecDoubleLLMBase):
    """Spec double for AntigravityProvider (owner-only, fence strip, JSON repair retry)."""

    provider_name = "antigravity"

    def __init__(
        self,
        *,
        user_id: str = DEFAULT_USER_ID,
        model: str = "antigravity-local",
        transport: Any = None,
    ) -> None:
        if user_id != DEFAULT_USER_ID:
            raise PermissionError(
                "AntigravityProvider is restricted to the personal owner user_id in personal phase"
            )
        self.user_id = user_id
        self.model = model
        self._transport = transport
        self.last_attempts = 0
        self.last_prompts: list[str] = []

    @staticmethod
    def strip_fences(raw_text: str) -> str:
        return _strip_markdown_fences(raw_text)

    def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
    ) -> str:
        del system_instruction, temperature
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Prompt must be a non-empty string")
        self.last_prompts.append(prompt)
        if self._transport is not None:
            return str(self._transport(prompt, 1))
        return f"[antigravity] {prompt.strip()[:120]}"

    def generate_structured(
        self,
        prompt: str,
        response_schema: Any,
        *,
        system_instruction: str | None = None,
        max_retries: int = 2,
    ) -> Any:
        del system_instruction
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Prompt must be a non-empty string")
        if max_retries < 0:
            raise ValueError("max_retries must be >= 0")

        self.last_attempts = 0
        self.last_prompts = []
        last_err: Exception | None = None
        current_prompt = prompt

        for attempt in range(1, max_retries + 2):
            self.last_attempts = attempt
            self.last_prompts.append(current_prompt)
            if self._transport is not None:
                raw = str(self._transport(current_prompt, attempt))
            else:
                raw = json.dumps(_default_structured_payload(response_schema), ensure_ascii=False)
            cleaned = self.strip_fences(raw)
            try:
                parsed = json.loads(cleaned)
                return _validate_against_schema_or_model(parsed, response_schema)
            except Exception as exc:
                last_err = exc
                current_prompt = (
                    f"{prompt}\n[JSON REPAIR RETRY {attempt}] Previous output failed validation: {exc}\n"
                    f"Raw output: {raw[:200]}"
                )

        raise ValueError(
            f"JSON structured generation failed after {self.last_attempts} attempts: {last_err}"
        ) from last_err

    def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
        if not image_bytes:
            raise ValueError("image_bytes must be non-empty")
        if not mime_type.startswith("image/"):
            raise ValueError(f"Unsupported figure mime_type: {mime_type!r}")
        if not prompt.strip():
            raise ValueError("Prompt must be non-empty")
        return (
            "Figure shows a clear inverse divergence between Japanese 10Y yields and long-duration equity valuations. "
            "Each +15 bps yield jump precedes an average two-week tech drawdown of roughly 4%."
        )


class SpecDoubleGeminiAPIProvider(SpecDoubleLLMBase):
    """Spec double for GeminiAPIProvider (Interactions API + response_format + BYOK key isolation)."""

    provider_name = "gemini_api"

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str = "gemini-4-hydrogen",
        offline_mock: bool = True,
        user_id: str = DEFAULT_USER_ID,
    ) -> None:
        if any(model.startswith(prefix) for prefix in ("gemini-2.5", "gemini-2.0", "gemini-1.5")) or (
            model in DEPRECATED_GEMINI_MODELS
        ):
            raise ValueError(
                f"Deprecated Gemini model {model!r} is forbidden; use current models {CURRENT_GEMINI_MODELS}"
            )
        resolved_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        if not offline_mock and not str(resolved_key).strip():
            raise ValueError("GEMINI_API_KEY / api_key must be provided when offline_mock=False")
        self.api_key = str(resolved_key)
        self.model = model
        self.offline_mock = offline_mock
        self.user_id = user_id
        self.last_interaction_request: dict[str, Any] | None = None

    def generate_text(
        self,
        prompt: str,
        *,
        system_instruction: str | None = None,
        temperature: float | None = None,
    ) -> str:
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Prompt must be a non-empty string")
        self.last_interaction_request = {
            "model": self.model,
            "input": prompt,
            "system_instruction": system_instruction,
            "temperature": temperature,
            "api_key_fingerprint": hashlib.sha256(self.api_key.encode("utf-8")).hexdigest()[:8],
        }
        return f"[gemini:{self.model}:{self.last_interaction_request['api_key_fingerprint']}] {prompt.strip()[:120]}"

    def generate_structured(
        self,
        prompt: str,
        response_schema: Any,
        *,
        system_instruction: str | None = None,
        max_retries: int = 2,
    ) -> Any:
        del max_retries
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Prompt must be a non-empty string")
        schema_dict = (
            response_schema.model_json_schema()
            if hasattr(response_schema, "model_json_schema")
            else (response_schema if isinstance(response_schema, dict) else {"type": "object"})
        )
        self.last_interaction_request = {
            "model": self.model,
            "input": prompt,
            "system_instruction": system_instruction,
            "response_format": {
                "type": "text",
                "mime_type": "application/json",
                "schema": schema_dict,
            },
            "api_key_fingerprint": hashlib.sha256(self.api_key.encode("utf-8")).hexdigest()[:8],
        }
        payload = _default_structured_payload(schema_dict)
        return _validate_against_schema_or_model(payload, response_schema)

    def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
        if not image_bytes:
            raise ValueError("image_bytes must be non-empty")
        if not mime_type.startswith("image/"):
            raise ValueError(f"Unsupported figure mime_type: {mime_type!r}")
        if not prompt.strip():
            raise ValueError("Prompt must be non-empty")
        return (
            "This chart compares sovereign yield movements with growth equity valuation multiples over time. "
            "Steepening yields compress discounted cash flow valuations across high-duration AI stocks."
        )


# ---------------------------------------------------------------------------
# SpecDoubleTTSProvider (F07)
# ---------------------------------------------------------------------------


@dataclass
class TTSResult:
    opus_bytes: bytes
    duration_sec: float
    mime_type: str
    engine: str
    segment_timestamps: list[dict[str, Any]]
    request_payload: dict[str, Any] = field(default_factory=dict)


class SpecDoubleTTSProvider:
    """Spec double for TTSProvider using real FFmpeg libopus transcoding for WAV->Opus."""

    SUPPORTED_LANGS = {"en", "ja", "de", "zh"}

    def __init__(self, *, prefer_fallback: bool = False, api_key: str = "") -> None:
        self.prefer_fallback = prefer_fallback
        self.api_key = api_key
        self.last_request_payload: dict[str, Any] = {}

    def wav_to_opus(self, wav_bytes: bytes, output_path: Path | None = None) -> bytes:
        if not wav_bytes or len(wav_bytes) < 12 or wav_bytes[:4] != b"RIFF":
            raise RuntimeError("FFmpeg WAV->Opus transcode failed: invalid or corrupt WAV stream")

        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            raise RuntimeError("ffmpeg executable not found on PATH")

        with tempfile.TemporaryDirectory(prefix="polyglot_tts_") as tmpdir:
            in_wav = Path(tmpdir) / "input.wav"
            out_opus = Path(tmpdir) / "output.opus"
            in_wav.write_bytes(wav_bytes)
            proc = subprocess.run(
                [ffmpeg_bin, "-y", "-i", str(in_wav), "-c:a", "libopus", "-b:a", "28k", "-vn", str(out_opus)],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode != 0 or not out_opus.is_file() or out_opus.stat().st_size == 0:
                if out_opus.is_file():
                    out_opus.unlink(missing_ok=True)
                raise RuntimeError(f"FFmpeg Opus encoding failed (rc={proc.returncode}): {proc.stderr[:400]}")
            opus_bytes = out_opus.read_bytes()

        if output_path is not None:
            Path(output_path).parent.mkdir(parents=True, exist_ok=True)
            Path(output_path).write_bytes(opus_bytes)
        return opus_bytes

    def _synthesize_wav_for_text(self, text: str) -> tuple[bytes, float]:
        # Deterministic duration proportional to text length, minimum 0.4s
        duration_sec = round(max(0.4, min(12.0, len(text.strip()) * 0.045)), 3)
        wav_bytes = generate_pcm_wav_bytes(duration_sec=duration_sec, sample_rate=16000)
        return wav_bytes, duration_sec

    def synthesize_single(
        self,
        text: str,
        lang: str,
        *,
        style: str = "calm broadcast",
        voice: str = "Kore",
        output_path: Path | None = None,
    ) -> TTSResult:
        if not isinstance(text, str) or not text.strip():
            raise ValueError("TTS text must be non-empty")
        if lang not in self.SUPPORTED_LANGS:
            raise ValueError(f"Unsupported TTS lang {lang!r}; expected one of {sorted(self.SUPPORTED_LANGS)}")

        engine = "edge-tts" if self.prefer_fallback else "gemini-3.8-flash-tts"
        payload = {
            "model": engine,
            "input": [
                {
                    "type": "user_input",
                    "content": [
                        {
                            "type": "text",
                            "text": text,
                            "annotations": [{"type": "speech_metadata", "style": style}],
                        }
                    ],
                }
            ],
            "response_format": {"type": "audio"},
            "generation_config": {"speech_config": [{"voice": voice}]},
        }
        self.last_request_payload = payload

        wav_bytes, dur = self._synthesize_wav_for_text(text)
        opus_bytes = self.wav_to_opus(wav_bytes, output_path=output_path)
        return TTSResult(
            opus_bytes=opus_bytes,
            duration_sec=dur,
            mime_type="audio/ogg; codecs=opus",
            engine=engine,
            segment_timestamps=[{"id": "seg_0", "text": text, "audioStartSec": 0.0, "audioEndSec": dur}],
            request_payload=payload,
        )

    def synthesize_multi_speaker(
        self,
        turns: list[dict[str, str]],
        *,
        output_path: Path | None = None,
    ) -> TTSResult:
        if not isinstance(turns, list) or len(turns) < 2:
            raise ValueError("Multi-speaker TTS requires at least 2 dialogue turns/speakers")

        speakers_seen: dict[str, str] = {}
        content_items: list[dict[str, Any]] = []
        for idx, turn in enumerate(turns):
            speaker = str(turn.get("speaker", "")).strip()
            text = str(turn.get("text", "")).strip()
            voice = str(turn.get("voice", "Kore" if idx % 2 == 0 else "Puck")).strip()
            style = str(turn.get("style", "analytical radio")).strip()
            if not speaker or not text:
                raise ValueError(f"Invalid dialogue turn at index {idx}: speaker and text required")
            speakers_seen.setdefault(speaker, voice)
            content_items.append(
                {
                    "type": "text",
                    "text": text,
                    "annotations": [{"type": "speech_metadata", "speaker": speaker, "style": style}],
                }
            )

        if len(speakers_seen) < 2:
            raise ValueError("Multi-speaker TTS requires at least 2 distinct speakers")

        engine = "edge-tts" if self.prefer_fallback else "gemini-3.8-flash-tts"
        payload = {
            "model": engine,
            "input": [{"type": "user_input", "content": content_items}],
            "response_format": {"type": "audio"},
            "generation_config": {
                "speech_config": {
                    "speakers": [{"speaker": s, "voice": v} for s, v in speakers_seen.items()]
                }
            },
        }
        self.last_request_payload = payload

        return self.synthesize_segments(
            [{"id": f"turn_{i}", "text": t["text"]} for i, t in enumerate(turns)],
            lang="en",
            output_path=output_path,
            _preset_payload=payload,
        )

    def synthesize_segments(
        self,
        segments: list[dict[str, str]],
        lang: str,
        *,
        output_path: Path | None = None,
        _preset_payload: dict[str, Any] | None = None,
    ) -> TTSResult:
        if not isinstance(segments, list) or len(segments) == 0:
            raise ValueError("segments must be a non-empty list")
        if lang not in self.SUPPORTED_LANGS:
            raise ValueError(f"Unsupported TTS lang {lang!r}")

        engine = "edge-tts" if self.prefer_fallback else "gemini-3.8-flash-tts"
        all_pcm = bytearray()
        timestamps: list[dict[str, Any]] = []
        cursor = 0.0

        for idx, seg in enumerate(segments):
            txt = str(seg.get("text", "")).strip()
            if not txt:
                raise ValueError(f"Segment {idx} text must be non-empty")
            wav_bytes, dur = self._synthesize_wav_for_text(txt)
            with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
                all_pcm.extend(wf.readframes(wf.getnframes()))
            start_sec = round(cursor, 4)
            end_sec = round(cursor + dur, 4)
            timestamps.append(
                {
                    "id": seg.get("id", f"seg_{idx}"),
                    "text": txt,
                    "audioStartSec": start_sec,
                    "audioEndSec": end_sec,
                }
            )
            cursor = end_sec

        combined_buf = io.BytesIO()
        with wave.open(combined_buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(bytes(all_pcm))

        opus_bytes = self.wav_to_opus(combined_buf.getvalue(), output_path=output_path)
        payload = _preset_payload or {
            "model": engine,
            "generation_config": {"speech_config": [{"voice": "Kore"}]},
            "segment_count": len(segments),
        }
        self.last_request_payload = payload

        return TTSResult(
            opus_bytes=opus_bytes,
            duration_sec=round(cursor, 4),
            mime_type="audio/ogg; codecs=opus",
            engine=engine,
            segment_timestamps=timestamps,
            request_payload=payload,
        )


# ---------------------------------------------------------------------------
# SpecDoubleTranscribeProvider (F08)
# ---------------------------------------------------------------------------


@dataclass
class TranscribeResult:
    text: str
    mode: str
    language: str
    words: list[dict[str, Any]]
    segments: list[dict[str, Any]]
    chunks_processed: int
    request_config: dict[str, Any] = field(default_factory=dict)


class SpecDoubleTranscribeProvider:
    """Spec double for gemini-3.5-transcribe enforcing smart/verbatim & 30-min chunk rules."""

    MAX_CUSTOM_VOCAB = 1000
    MAX_DIARIZATION_CHUNK_SEC = 1800.0

    def _validate_audio_input(self, audio_input: str | Path | bytes) -> int:
        if isinstance(audio_input, (str, Path)):
            p = Path(audio_input)
            if not p.is_file():
                raise FileNotFoundError(f"Audio file not found: {p}")
            size = p.stat().st_size
            if size == 0:
                raise ValueError(f"Audio file is empty (0 bytes): {p}")
            return size
        if isinstance(audio_input, (bytes, bytearray)):
            if len(audio_input) == 0:
                raise ValueError("Audio bytes payload is empty")
            return len(audio_input)
        raise TypeError("audio_input must be Path, str, or bytes")

    def transcribe_memo(
        self,
        audio_input: str | Path | bytes,
        *,
        language_codes: list[str] | None = None,
        word_timestamps: bool = False,
        diarization: bool = False,
    ) -> TranscribeResult:
        self._validate_audio_input(audio_input)
        if word_timestamps or diarization:
            raise ValueError(
                "gemini-3.5-transcribe mode='smart' is incompatible with word_timestamps or diarization"
            )
        lang_list = list(language_codes or [])
        cfg = {
            "transcription_config": {
                "mode": "smart",
                "language_codes": lang_list,
            }
        }
        return TranscribeResult(
            text="Check the Bank of Japan rate hike transmission into global tech discount rates.",
            mode="smart",
            language=lang_list[0] if lang_list else "auto",
            words=[],
            segments=[],
            chunks_processed=1,
            request_config=cfg,
        )

    def transcribe_podcast(
        self,
        audio_input: str | Path | bytes,
        *,
        mode: str = "verbatim",
        word_timestamps: bool = True,
        diarization: bool = True,
        language_codes: list[str] | None = None,
        custom_vocabulary: list[str] | None = None,
        chunk_max_sec: float = 1800.0,
        duration_sec_override: float | None = None,
    ) -> TranscribeResult:
        size = self._validate_audio_input(audio_input)
        if mode not in {"smart", "verbatim"}:
            raise ValueError(f"Unsupported transcription mode: {mode!r}")

        if mode == "smart":
            if word_timestamps or diarization:
                raise ValueError(
                    "mode='smart' cannot be combined with word_timestamps or diarization"
                )
            return self.transcribe_memo(
                audio_input,
                language_codes=language_codes,
                word_timestamps=False,
                diarization=False,
            )

        if custom_vocabulary is not None:
            if len(custom_vocabulary) > self.MAX_CUSTOM_VOCAB:
                raise ValueError(
                    f"custom_vocabulary exceeds {self.MAX_CUSTOM_VOCAB} terms limit ({len(custom_vocabulary)})"
                )
            if diarization or word_timestamps:
                raise ValueError(
                    "custom_vocabulary cannot be combined with diarization or word_timestamps"
                )

        if chunk_max_sec <= 0 or (
            (word_timestamps or diarization) and chunk_max_sec > self.MAX_DIARIZATION_CHUNK_SEC
        ):
            raise ValueError(
                f"chunk_max_sec must be in (0, 1800] when timestamps or diarization enabled, got {chunk_max_sec}"
            )

        total_duration = float(duration_sec_override) if duration_sec_override is not None else max(
            12.0, round(size / 3500.0, 2)
        )
        chunks = max(1, math.ceil(total_duration / chunk_max_sec))

        lang_list = list(language_codes or [])
        verbatim_obj: dict[str, Any] = {"type": "verbatim"}
        if diarization:
            verbatim_obj["diarization_mode"] = "speaker"
        if word_timestamps:
            verbatim_obj["timestamp_granularities"] = ["word"]
        cfg: dict[str, Any] = {
            "transcription_config": {
                "mode": verbatim_obj,
                "language_codes": lang_list,
            }
        }
        if custom_vocabulary:
            cfg["transcription_config"]["custom_vocabulary"] = list(custom_vocabulary)

        sample_tokens = ["Central", "banks", "reassess", "yen", "carry", "liquidity"]
        words: list[dict[str, Any]] = []
        segments: list[dict[str, Any]] = []
        text_parts: list[str] = []

        for chunk_idx in range(chunks):
            offset = chunk_idx * float(chunk_max_sec)
            remaining = max(1.0, min(float(chunk_max_sec), total_duration - offset))
            speaker = f"spk_{(chunk_idx % 2) + 1}"
            seg_start = round(offset, 3)
            seg_end = round(offset + remaining, 3)

            chunk_words: list[str] = []
            step = remaining / (len(sample_tokens) + 1)
            for w_idx, tok in enumerate(sample_tokens):
                w_start = round(offset + (w_idx * step), 3)
                w_end = round(offset + ((w_idx + 0.8) * step), 3)
                chunk_words.append(tok)
                if word_timestamps:
                    words.append(
                        {
                            "text": tok,
                            "start_sec": w_start,
                            "end_sec": w_end,
                            "speaker": speaker if diarization else None,
                        }
                    )
            chunk_text = " ".join(chunk_words)
            text_parts.append(chunk_text)
            if diarization:
                segments.append(
                    {
                        "speaker": speaker,
                        "start_sec": seg_start,
                        "end_sec": seg_end,
                        "text": chunk_text,
                    }
                )
                # Ensure >= 2 distinct speakers appear for single-chunk podcasts too
                if chunks == 1:
                    mid = round(offset + remaining / 2.0, 3)
                    segments[-1]["end_sec"] = mid
                    segments.append(
                        {
                            "speaker": "spk_2",
                            "start_sec": mid,
                            "end_sec": seg_end,
                            "text": "Policy normalization spreads across global duration assets.",
                        }
                    )

        return TranscribeResult(
            text=" ".join(text_parts),
            mode="verbatim",
            language=lang_list[0] if lang_list else "auto",
            words=words,
            segments=segments,
            chunks_processed=chunks,
            request_config=cfg,
        )


# ---------------------------------------------------------------------------
# Forward Spec Doubles for F09-F23 (Used by SpecDoubleClient & M2-M4)
# ---------------------------------------------------------------------------


class SpecDoubleFSRSEngine:
    """FSRS-6 compatible stability & 4-tier scaffold engine."""

    @staticmethod
    def tier_for_stability(stability: float, is_mastered: bool = False) -> int:
        if is_mastered or stability >= 21.0:
            return 3
        if stability >= 10.0:
            return 2
        if stability >= 2.0:
            return 1
        return 0

    @staticmethod
    def retrievability(entry: dict[str, Any], now_iso: str | None = None) -> float:
        s = max(0.1, float(entry.get("fsrs_stability", 0.0)))
        last_rev = entry.get("last_review_at")
        if not last_rev:
            return 0.78 if entry.get("scaffold_tier", 0) in (1, 2) else 0.5
        now_dt = _parse_iso(now_iso) if now_iso else dt.datetime.now(dt.timezone.utc)
        elapsed_days = max(0.0, (now_dt - _parse_iso(last_rev)).total_seconds() / 86400.0)
        # FSRS power forgetting curve approximation
        r = math.pow(1.0 + (19.0 / 81.0) * (elapsed_days / s), -0.5)
        return max(0.0, min(1.0, round(r, 4)))

    def review_lexical(
        self, entry: dict[str, Any], action: str | int, now_iso: str | None = None
    ) -> dict[str, Any]:
        rating_map = {1: "again", 2: "hard", 3: "good", 4: "easy"}
        if isinstance(action, int) and not isinstance(action, bool):
            if action not in rating_map:
                raise ValueError(f"Unsupported FSRS integer rating: {action!r}")
            act = rating_map[action]
        elif isinstance(action, str):
            act = action.lower()
        else:
            raise ValueError(f"Unsupported FSRS lexical action: {action!r}")
        now_dt = _parse_iso(now_iso) if now_iso else dt.datetime.now(dt.timezone.utc)
        now_str = now_dt.isoformat().replace("+00:00", "Z")
        updated = copy.deepcopy(entry)
        s = float(updated.get("fsrs_stability", 0.0))
        reps = int(updated.get("reps", 0))
        lapses = int(updated.get("lapses", 0))

        if act == "mastered":
            updated["fsrs_stability"] = 365.0
            updated["scaffold_tier"] = 3
            updated["fsrs_state"] = 2
            updated["reps"] = reps + 1
            next_dt = now_dt + dt.timedelta(days=365)
        elif act in {"lapse", "again"}:
            updated["fsrs_stability"] = max(0.5, round(min(1.5, s * 0.25 if s > 0 else 0.5), 2))
            updated["scaffold_tier"] = self.tier_for_stability(updated["fsrs_stability"])
            updated["fsrs_state"] = 3
            updated["lapses"] = lapses + 1
            updated["reps"] = reps + 1
            next_dt = now_dt + dt.timedelta(hours=12)
        elif act in {"hard"}:
            new_s = max(1.5, round(s * 1.25 if s > 0 else 1.5, 2))
            updated["fsrs_stability"] = new_s
            updated["scaffold_tier"] = self.tier_for_stability(new_s)
            updated["fsrs_state"] = 2
            updated["reps"] = reps + 1
            next_dt = now_dt + dt.timedelta(days=max(1, int(round(new_s))))
        elif act in {"pass", "good"}:
            new_s = 3.0 if s < 1.0 else round(s * 2.2, 2)
            updated["fsrs_stability"] = new_s
            updated["scaffold_tier"] = self.tier_for_stability(new_s)
            updated["fsrs_state"] = 2
            updated["reps"] = reps + 1
            next_dt = now_dt + dt.timedelta(days=max(1, int(round(new_s))))
        elif act == "easy":
            new_s = 6.0 if s < 1.0 else round(s * 3.0, 2)
            updated["fsrs_stability"] = new_s
            updated["scaffold_tier"] = self.tier_for_stability(new_s)
            updated["fsrs_state"] = 2
            updated["reps"] = reps + 1
            next_dt = now_dt + dt.timedelta(days=max(1, int(round(new_s))))
        else:
            raise ValueError(f"Unsupported FSRS lexical action: {action!r}")

        updated["last_review_at"] = now_str
        updated["next_review_at"] = next_dt.isoformat().replace("+00:00", "Z")
        return updated

    def review_thesis_card(
        self, card: dict[str, Any], rating: str | int, now_iso: str | None = None
    ) -> dict[str, Any]:
        res = self.review_lexical(
            {"fsrs_stability": card.get("fsrs_stability", 3.0), "reps": 1, "lapses": 0},
            rating,
            now_iso=now_iso,
        )
        updated = copy.deepcopy(card)
        updated["fsrs_stability"] = res["fsrs_stability"]
        updated["next_review_at"] = res["next_review_at"]
        updated["fsrs_card_raw"] = {"stability": res["fsrs_stability"], "rating": rating}
        return updated


class SpecDoubleSLAAnnotator:
    """Attention budget fuse (8-12/1k, <=3/para) & 4-tier scaffold builder."""

    def select_candidates(
        self,
        tokens: list[dict[str, Any]],
        ledger: dict[str, dict[str, Any]],
        now_iso: str | None = None,
    ) -> list[dict[str, Any]]:
        fsrs = SpecDoubleFSRSEngine()
        selected: list[dict[str, Any]] = []
        for tok in tokens:
            lemma = tok["lemma"]
            entry = ledger.get(lemma)
            if entry is None:
                selected.append({**tok, "scaffoldTier": 0, "reason": "new"})
            else:
                if entry.get("scaffold_tier", 0) >= 3:
                    continue
                r = fsrs.retrievability(entry, now_iso=now_iso)
                if r > 0.90:
                    continue
                if 0.70 <= r <= 0.89 or entry.get("scaffold_tier", 0) < 3:
                    selected.append({**tok, "scaffoldTier": entry.get("scaffold_tier", 1), "r": r})
            if len(selected) >= 35:
                break
        return selected

    def annotate_article(
        self,
        paragraphs: list[str],
        lang: str,
        domain: str,
        ledger: dict[str, dict[str, Any]],
        concepts: dict[str, dict[str, Any]],
        *,
        budget_per_1k: tuple[int, int] = (8, 12),
        max_per_para: int = 3,
    ) -> dict[str, Any]:
        del domain, concepts
        total_words = sum(max(1, len(p.split())) for p in paragraphs)
        max_total = max(1, math.ceil((total_words / 1000.0) * budget_per_1k[1]))
        assigned = 0
        out_paras: list[dict[str, Any]] = []

        for p_idx, text in enumerate(paragraphs):
            words = re.findall(r"[A-Za-zÀ-ÿ\u3040-\u30ff\u4e00-\u9fff]+", text)
            targets: list[dict[str, Any]] = []
            for w in words:
                if assigned >= max_total or len(targets) >= max_per_para:
                    break
                lw = w.lower()
                if len(lw) < 5 and lang == "en":
                    continue
                entry = ledger.get(lw)
                if entry and entry.get("scaffold_tier", 0) >= 3:
                    continue
                pos = text.find(w)
                if pos == -1:
                    continue
                tier = entry.get("scaffold_tier", 0) if entry else 0
                targets.append(
                    {
                        "lemma": lw,
                        "charRange": [pos, pos + len(w)],
                        "scaffoldTier": tier,
                        "inlineGloss": f"{lw} 释义",
                        "mcqChoices": [f"{lw} 语境正解", "干扰释义"] if tier == 1 else [],
                        "etymologyOrTransfer": f"{lw} 词根迁移",
                        "falseFriendNote": None,
                    }
                )
                assigned += 1

            # v3.1: never auto-fold paragraphs (isFoldedL1Concept is always False) and
            # non-LLM offline path emits empty xray spans rather than mechanical guessing.
            out_paras.append(
                {
                    "pid": f"p{p_idx + 1}",
                    "isFoldedL1Concept": False,
                    "foldedSummaryZh": None,
                    "audioStartSec": float(p_idx * 10),
                    "audioEndSec": float((p_idx + 1) * 10),
                    "sentences": [
                        {
                            "sid": f"p{p_idx + 1}_s1",
                            "audioStartSec": float(p_idx * 10),
                            "audioEndSec": float((p_idx + 1) * 10),
                            "rawText": text,
                            "zhTranslation": "",
                            "xray": {
                                "subjectRanges": [],
                                "verbRanges": [],
                                "objectRanges": [],
                                "dimClauseRanges": [],
                                "syntaxArcs": [],
                            },
                            "targets": targets,
                            "jaDeMorphology": None,
                        }
                    ],
                    "inlineAssets": [],
                }
            )
        return {"paragraphs": out_paras, "target_count": assigned}


class SpecDoubleIngestFunnel:
    """L0->L1->L2 funnel and authoritative source catalog."""

    CATALOG = [
        {"name": "BIS Quarterly Review", "lang": "en", "domain": "finance", "source_type": "rss_full"},
        {"name": "Brookings", "lang": "en", "domain": "politics", "source_type": "rss_full"},
        {"name": "arXiv cs.AI", "lang": "en", "domain": "ai", "source_type": "arxiv_api"},
        {"name": "日銀発表 / 日経", "lang": "ja", "domain": "finance", "source_type": "rss_headline_only"},
        {"name": "NHK ラジオニュース", "lang": "ja", "domain": "politics", "source_type": "podcast_rss"},
        {"name": "Zenn AI", "lang": "ja", "domain": "ai", "source_type": "rss_full"},
        {"name": "Bundesbank", "lang": "de", "domain": "finance", "source_type": "rss_full"},
        {"name": "DW Langsam", "lang": "de", "domain": "politics", "source_type": "podcast_rss"},
        {"name": "Heise AI", "lang": "de", "domain": "ai", "source_type": "rss_full"},
    ]

    def __init__(self, supabase: SpecDoubleSupabase, r2: SpecDoubleR2Storage) -> None:
        self.supabase = supabase
        self.r2 = r2
        self.tts = SpecDoubleTTSProvider()

    def get_source_catalog(self) -> list[dict[str, str]]:
        return copy.deepcopy(self.CATALOG)

    def run_funnel(
        self,
        raw_items: list[dict[str, Any]],
        *,
        user_id: str,
        max_l2: int = 3,
        is_pinned: bool = False,
    ) -> dict[str, Any]:
        if max_l2 <= 0:
            raise ValueError("max_l2 must be > 0")
        self.supabase.ensure_default_profile(user_id)
        seen_urls: set[str] = set()
        l1_articles: list[dict[str, Any]] = []
        l2_ids: list[str] = []

        for item in raw_items:
            url = item.get("original_url") or item.get("title")
            if url in seen_urls:
                continue
            seen_urls.add(str(url))
            aid = item.get("id") or str(uuid.uuid4())
            stage = "L2_BUNDLE" if len(l2_ids) < max_l2 else "L1_PULSE"
            expires_at = (
                None
                if is_pinned
                else (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=72))
                .isoformat()
                .replace("+00:00", "Z")
            )
            bundle = get_canonical_study_bundle()
            bundle["articleId"] = aid
            bundle["lang"] = item.get("lang", "en")
            bundle["domain"] = item.get("domain", "finance")
            bundle["title"] = item.get("title", "Untitled Intelligence")

            bundle_key = self.r2.build_bundle_key(user_id, aid)
            audio_key = self.r2.build_audio_key(user_id, aid)
            bundle["audioTrack"]["r2Key"] = audio_key
            self.r2.upload_json(bundle_key, bundle)
            if stage == "L2_BUNDLE":
                tts_res = self.tts.synthesize_single(bundle["title"], lang="en")
                self.r2.upload_bytes(audio_key, tts_res.opus_bytes, "audio/ogg")
                l2_ids.append(aid)

            stored = self.supabase.upsert_article(
                {
                    "id": aid,
                    "user_id": user_id,
                    "same_event_cluster_id": item.get("same_event_cluster_id"),
                    "funnel_stage": stage,
                    "ingest_origin": item.get("ingest_origin", "auto_feed"),
                    "lang": item.get("lang", "en"),
                    "domain": item.get("domain", "finance"),
                    "title": bundle["title"],
                    "original_url": item.get("original_url"),
                    "pulse_summary_zh": {
                        "thesis": bundle["executivePulse"]["coreThesis"],
                        "causal_chain": bundle["executivePulse"]["causalChain"],
                    },
                    "r2_bundle_key": bundle_key,
                    "r2_audio_key": audio_key if stage == "L2_BUNDLE" else None,
                    "audio_duration_sec": 12.0 if stage == "L2_BUNDLE" else None,
                    "is_pinned": is_pinned,
                    "expires_at": expires_at,
                }
            )
            l1_articles.append(stored)

        return {
            "l0_count": len(raw_items),
            "l1_count": len(l1_articles),
            "l2_count": len(l2_ids),
            "article_ids": [a["id"] for a in l1_articles],
        }


class SpecDoublePDFCleaner:
    """Pure-CPU arXiv HTML / Docling cleaner double."""

    def clean_arxiv(self, arxiv_id_or_html: str, *, article_id: str, user_id: str) -> dict[str, Any]:
        del user_id
        return {
            "articleId": article_id,
            "source_pipeline": "arxiv_html",
            "cpu_only": True,
            "paragraphs": [f"Clean arXiv HTML extract for {arxiv_id_or_html}"],
            "inlineAssets": [
                {
                    "assetId": "eq_1",
                    "kind": "formula",
                    "label": "MoE Routing Balance Loss",
                    "r2ImageKey": None,
                    "svgFormula": "<svg xmlns='http://www.w3.org/2000/svg'><text>L_aux</text></svg>",
                    "audioIntuitionZh": "该公式约束不同专家分支均匀分担算力，避免路由坍缩。",
                }
            ],
        }

    def clean_pdf(
        self, pdf_bytes_or_path: bytes | Path, *, article_id: str, user_id: str
    ) -> dict[str, Any]:
        if isinstance(pdf_bytes_or_path, Path):
            data = pdf_bytes_or_path.read_bytes()
        else:
            data = pdf_bytes_or_path
        if not data.startswith(b"%PDF"):
            raise ValueError("Invalid PDF payload (missing %PDF header)")
        return {
            "articleId": article_id,
            "source_pipeline": "docling_cpu",
            "cpu_only": True,
            "paragraphs": ["Clean single-column CPU Docling extraction."],
            "inlineAssets": [
                {
                    "assetId": "fig_1",
                    "kind": "figure",
                    "label": "Figure 1",
                    "r2ImageKey": f"users/{user_id}/bundles/{article_id}/figures/fig_1.webp",
                    "svgFormula": None,
                    "audioIntuitionZh": "图表显示利率抬升伴随长久期估值压缩。",
                }
            ],
        }


class SpecDoubleMorningDigest:
    """Controlled-vocabulary morning digest & dual-speaker radio builder."""

    def __init__(self, supabase: SpecDoubleSupabase, r2: SpecDoubleR2Storage) -> None:
        self.supabase = supabase
        self.r2 = r2
        self.tts = SpecDoubleTTSProvider()

    def generate_morning_digest(self, user_id: str, now_iso: str | None = None) -> dict[str, Any]:
        from harness.fixtures import count_digest_words

        self.supabase.ensure_default_profile(user_id)
        due = self.supabase.list_due_lexical(user_id, within_hours=12, now_iso=now_iso)[:15]
        terms = [d["lemma"] for d in due] or ["entrench", "carry_trade"]
        body = (
            "Good morning. Global markets reassess sovereign yields as "
            + ", ".join(terms[:15])
            + " shape capital flows across technology and central bank policy."
        )
        fillers = [
            "Institutional investors compare sovereign bond yields, funding spreads, and growth forecasts before adjusting risk exposure.",
            "Central bank communications remain the main anchor for currency markets, credit curves, and cross-border capital flows.",
            "Portfolio managers review overnight liquidity conditions alongside fresh inflation readings from major economies.",
            "Technology teams watch inference costs, chip supply schedules, and enterprise adoption metrics for durable demand signals.",
            "Policy makers weigh gradual rate adjustments against labor market resilience and household spending momentum.",
            "Equity strategists focus on earnings revisions, margin guidance, and capital expenditure discipline across leading sectors.",
            "Regional bond dealers monitor auction demand, balance sheet capacity, and short-term funding rates before market open.",
            "Long-term readers benefit from revisiting key vocabulary inside familiar macroeconomic contexts without unnecessary noise.",
            "Clear daily summaries connect monetary policy shifts with practical industry developments across global regions.",
            "Calm review keeps essential signals sharp while filtering out speculative headlines during the morning commute.",
            "Steady attention to core data builds lasting intuition for complex policy, market, and technology trends.",
        ]
        idx = 0
        while count_digest_words(body, "en") < 185 and idx < len(fillers):
            cand = f"{body} {fillers[idx]}"
            if count_digest_words(cand, "en") <= 245:
                body = cand
            idx += 1
        words = body.split()
        if count_digest_words(body, "en") > 250:
            body = " ".join(words[:240]).rstrip(",;:") + "."

        aid = str(uuid.uuid4())
        today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
        radio_key = self.r2.build_briefing_key(user_id, today)
        bundle_key = self.r2.build_bundle_key(user_id, aid)
        mid = len(body) // 2
        tts_res = self.tts.synthesize_multi_speaker(
            [
                {"speaker": "AnchorA", "text": body[:mid].strip(), "voice": "Kore"},
                {"speaker": "AnchorB", "text": body[mid:].strip(), "voice": "Puck"},
            ]
        )
        self.r2.upload_bytes(radio_key, tts_res.opus_bytes, "audio/ogg")

        bundle = get_canonical_study_bundle()
        bundle["bundleVersion"] = "1.1"
        bundle["articleId"] = aid
        bundle["renderMode"] = "PULSE_CARD"
        bundle["title"] = f"Morning Intelligence Digest ({today})"
        bundle["audioTrack"] = {"r2Key": radio_key, "durationSec": tts_res.duration_sec}
        bundle["paragraphs"][0]["sentences"][0]["rawText"] = body
        bundle["paragraphs"][0]["sentences"][0]["zhTranslation"] = ""
        bundle["paragraphs"][0]["sentences"][0]["xray"] = {
            "subjectRanges": [],
            "verbRanges": [],
            "objectRanges": [],
            "dimClauseRanges": [],
            "syntaxArcs": [],
        }
        bundle["paragraphs"][0]["sentences"][0]["targets"] = []
        self.r2.upload_json(bundle_key, bundle)

        article = self.supabase.upsert_article(
            {
                "id": aid,
                "user_id": user_id,
                "funnel_stage": "MORNING_DIGEST",
                "ingest_origin": "auto_feed",
                "lang": "en",
                "domain": "finance",
                "title": bundle["title"],
                "r2_bundle_key": bundle_key,
                "r2_audio_key": radio_key,
                "audio_duration_sec": tts_res.duration_sec,
                "is_pinned": False,
                "expires_at": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=72))
                .isoformat()
                .replace("+00:00", "Z"),
            }
        )
        return {"article": article, "bundle": bundle, "target_lemmas": terms}


class SpecDoubleFlagPrewarmer:
    """Polls pending commute flags, transcribes memos, deletes memo Opus, prewarms Track A & B."""

    def __init__(
        self,
        supabase: SpecDoubleSupabase,
        r2: SpecDoubleR2Storage,
        transcribe: SpecDoubleTranscribeProvider | None = None,
    ) -> None:
        self.supabase = supabase
        self.r2 = r2
        self.transcribe = transcribe or SpecDoubleTranscribeProvider()

    def process_pending_flags(self, user_id: str) -> dict[str, Any]:
        pending = self.supabase.list_flags(user_id, inbox_status="pending")
        processed_ids: list[str] = []
        for flag in pending:
            try:
                transcript = flag.get("voice_memo_transcript")
                memo_key = flag.get("voice_memo_r2_key")
                if memo_key and self.r2.exists(memo_key):
                    memo_bytes = self.r2.download_bytes(memo_key)
                    transcript = self.transcribe.transcribe_memo(memo_bytes).text
                    self.r2.delete_key(memo_key)
                sel = flag.get("selected_text") or "policy normalization"
                self.supabase.update_flag(
                    flag["id"],
                    user_id,
                    {
                        "voice_memo_transcript": transcript,
                        "inbox_status": "prewarmed",
                        "last_error": None,
                        "prewarmed_blue_card": {
                            "written_text": sel,
                            "spoken_text": f"Basically, {sel.lower()}",
                            "syntax_notes": ["Main clause SVO with preposed adverbial."],
                            "false_friends": [],
                        },
                        "prewarmed_gold_card": {
                            "causal_points": ["Wage inflation", "Rate hike", "Carry unwind"],
                            "steelman_counter": "FX intervention or growth slowdown could cap yields.",
                            "assumptions": ["No acute banking liquidity shock"],
                        },
                    },
                )
                processed_ids.append(flag["id"])
            except PermissionError:
                raise
            except Exception as exc:
                self.supabase.update_flag(
                    flag["id"],
                    user_id,
                    {
                        "inbox_status": "failed",
                        "attempt_count": int(flag.get("attempt_count") or 0) + 1,
                        "last_error": str(exc)[:240],
                    },
                )
        return {"processed_count": len(processed_ids), "flag_ids": processed_ids}


class SpecDoubleMagazine:
    """Offline 3-day magazine sync, 72h/7d decay, and idempotent Outbox."""

    def __init__(self, storage_dir: Path | None = None) -> None:
        if storage_dir is None:
            tmp = tempfile.TemporaryDirectory(prefix="polyglot_mag_")
            atexit.register(tmp.cleanup)
            self.storage_dir = Path(tmp.name)
        else:
            self.storage_dir = Path(storage_dir)
        self.magazine_dir = self.storage_dir / "magazine"
        self.magazine_dir.mkdir(parents=True, exist_ok=True)
        self.outbox_path = self.storage_dir / "outbox_events.json"

    def sync_magazine(
        self,
        remote_articles: list[dict[str, Any]],
        bundles: dict[str, dict[str, Any]],
        *,
        now_iso: str | None = None,
    ) -> dict[str, Any]:
        del now_iso
        synced: list[str] = []
        for art in remote_articles:
            if art.get("funnel_stage") not in {"MORNING_DIGEST", "L1_PULSE", "L2_BUNDLE"}:
                continue
            aid = art["id"]
            adir = self.magazine_dir / aid
            adir.mkdir(parents=True, exist_ok=True)
            (adir / "meta.json").write_text(json.dumps(art), encoding="utf-8")
            if aid in bundles:
                (adir / "bundle.v1.json").write_text(json.dumps(bundles[aid]), encoding="utf-8")
            (adir / "narration.opus").write_bytes(b"OggS\x00\x02OpusHead")
            (adir / "fig_1.webp").write_bytes(b"RIFFWEBPVP8 ")
            synced.append(aid)
        return {"synced_ids": synced}

    def run_decay(self, remote_cold_ids: set[str], *, now_iso: str | None = None) -> dict[str, Any]:
        now_dt = _parse_iso(now_iso) if now_iso else dt.datetime.now(dt.timezone.utc)
        purged_media: list[str] = []
        purged_audio_7d: list[str] = []
        for adir in self.magazine_dir.iterdir():
            if not adir.is_dir():
                continue
            aid = adir.name
            meta_file = adir / "meta.json"
            if aid in remote_cold_ids:
                for f in list(adir.glob("*.opus")) + list(adir.glob("*.webp")):
                    f.unlink(missing_ok=True)
                purged_media.append(aid)
                continue
            if meta_file.is_file():
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
                if meta.get("read_status") == "completed":
                    ref_ts = meta.get("completed_at") or meta.get("created_at")
                    if ref_ts and (now_dt - _parse_iso(ref_ts)).total_seconds() > 7 * 86400:
                        for f in adir.glob("*.opus"):
                            f.unlink(missing_ok=True)
                        purged_audio_7d.append(aid)
        return {"purged_cold_media": purged_media, "purged_7d_audio": purged_audio_7d}

    def enqueue_outbox_event(self, event: dict[str, Any]) -> dict[str, Any]:
        events: list[dict[str, Any]] = (
            json.loads(self.outbox_path.read_text(encoding="utf-8"))
            if self.outbox_path.is_file()
            else []
        )
        events.append(event)
        self.outbox_path.write_text(json.dumps(events), encoding="utf-8")
        return {"queued": len(events)}

    def flush_outbox(self, api_client: "SpecDoubleClient") -> dict[str, Any]:
        if not self.outbox_path.is_file():
            return {"flushed": 0}
        events = json.loads(self.outbox_path.read_text(encoding="utf-8"))
        fsrs_batch = [e for e in events if e.get("kind") != "flag"]
        flags = [e for e in events if e.get("kind") == "flag"]
        if fsrs_batch:
            api_client.post("/api/fsrs/events", json={"events": fsrs_batch})
        for fl in flags:
            api_client.post("/api/commute/flags", json=fl)
        self.outbox_path.write_text("[]", encoding="utf-8")
        return {"flushed": len(events)}


def _validate_safe_dossier_slug(slug: Any) -> str:
    if not isinstance(slug, str):
        raise ValueError("dossier_slug must be a string")
    cleaned = slug.strip()
    if (
        not cleaned
        or cleaned in {".", ".."}
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or "\x00" in cleaned
    ):
        raise ValueError(f"Unsafe dossier slug: {slug!r}")
    return cleaned


class SpecDoubleExporter:
    """Bidirectional [[wikilink]] Markdown exporter into vault_export/."""

    def __init__(self, vault_dir: Path | None = None) -> None:
        if vault_dir is None:
            tmp = tempfile.TemporaryDirectory(prefix="polyglot_vault_")
            atexit.register(tmp.cleanup)
            self.vault_dir = Path(tmp.name)
        else:
            self.vault_dir = Path(vault_dir)
        self.vault_dir.mkdir(parents=True, exist_ok=True)

    def export_dossier_markdown(
        self,
        dossier: dict[str, Any],
        thesis_cards: list[dict[str, Any]],
        vault_dir: Path | None = None,
    ) -> dict[str, Any]:
        target_dir = Path(vault_dir) if vault_dir is not None else self.vault_dir
        target_dir.mkdir(parents=True, exist_ok=True)
        slug = _validate_safe_dossier_slug(dossier.get("slug", "dossier"))
        lines = [
            "---",
            f"title: {dossier.get('title', slug)}",
            f"domain: {dossier.get('domain', 'finance')}",
            f"slug: {slug}",
            "---",
            "",
            f"# {dossier.get('title', slug)}",
            "",
            dossier.get("evolving_synthesis") or "",
            "",
            "## Thesis Cards",
        ]
        for card in thesis_cards:
            lines.append(f"### {card['core_claim']}")
            lines.append(f"- Source: [[{card.get('source_article_id') or 'article'}#{card.get('paragraph_anchor') or 'p1'}]]")
            for dom in card.get("causal_dominoes", []):
                lines.append(f"  - -> {dom}")
            if card.get("counter_steelman"):
                lines.append(f"- Counter Steelman: {card['counter_steelman']}")
            lines.append("")

        markdown = "\n".join(lines)
        base_dir = target_dir.resolve()
        out_path = (base_dir / f"{slug}.md").resolve()
        if out_path.parent != base_dir:
            raise ValueError(f"Vault path escape detected: {out_path}")
        out_path.write_text(markdown, encoding="utf-8")
        return {
            "file_path": str(out_path),
            "markdown": markdown,
            "exported_md_at": _now_iso(),
        }


class SpecDoubleDashboard:
    """4 Bloomberg dashboards + 92 Kana / DE phonics matrix."""

    def __init__(self, supabase: SpecDoubleSupabase) -> None:
        self.supabase = supabase

    def compute_metrics(self, user_id: str) -> dict[str, Any]:
        profile = self.supabase.ensure_default_profile(user_id)
        articles = self.supabase.list_articles(user_id)
        lexical = self.supabase.list_lexical_entries(user_id)
        concepts = self.supabase.list_concepts(user_id)
        tier3 = sum(1 for x in lexical if x["scaffold_tier"] == 3)
        total = max(1, len(lexical))
        if articles:
            coverage_pct = round((0.85 + 0.14 * (tier3 / total)) * 100.0, 2)
            scaffolds_per_1k = round(max(2.0, 12.0 - 8.0 * (tier3 / total)), 2)
        else:
            coverage_pct = 0.0
            scaffolds_per_1k = 0.0
        stabilities = sorted(float(x["fsrs_stability"]) for x in lexical)
        median_hl = stabilities[len(stabilities) // 2] if stabilities else 0.0
        today_str = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")

        counts: dict[tuple[str, str, int], int] = {}
        for c in concepts:
            dom = c.get("domain", "finance")
            lvl = int(c.get("depth_level", 1))
            terms = c.get("trilingual_terms", {})
            for lang in ("en", "ja", "de"):
                if terms.get(lang):
                    counts[(lang, dom, lvl)] = counts.get((lang, dom, lvl), 0) + 1

        heatmap: list[dict[str, Any]] = []
        for lang in ("en", "ja", "de"):
            for dom in ("finance", "politics", "ai"):
                for lvl in (1, 2, 3):
                    heatmap.append(
                        {
                            "lang": lang,
                            "domain": dom,
                            "depth_level": lvl,
                            "count": counts.get((lang, dom, lvl), 0),
                        }
                    )

        lp = profile["lang_profile"]
        return {
            "escape_curve": [
                {
                    "date": today_str,
                    "coverage_pct": coverage_pct,
                    "articles_sampled": len(articles),
                    "target_95": 95.0,
                    "target_98": 98.0,
                }
            ],
            "scissors_metrics": [
                {
                    "date": today_str,
                    "scaffolds_per_1k": scaffolds_per_1k,
                    "reading_wpm": 0.0,
                }
            ],
            "concept_heatmap": heatmap,
            "transfer_audit": {
                "total_lemmas": len(lexical),
                "tier3_mastered": tier3,
                "median_half_life_days": median_hl,
                "cross_lingual_leverage_pct": round(
                    min(100.0, (len(concepts) / max(1, len(lexical))) * 100.0), 2
                ),
            },
            "kana_phonics_matrix": {
                "unlocked_kana": list(lp.get("ja", {}).get("unlocked_kana", [])),
                "unlocked_phonemes": list(lp.get("de", {}).get("unlocked_phonemes", [])),
                "total_kana": 92,
                "total_phonemes": 24,
            },
        }

    def unlock_phonemes(self, user_id: str, lang: str, tokens: list[str]) -> dict[str, Any]:
        profile = self.supabase.ensure_default_profile(user_id)
        lp = copy.deepcopy(profile["lang_profile"])
        if lang == "ja":
            merged = sorted(set(lp["ja"].get("unlocked_kana", [])) | set(tokens))
            lp["ja"]["unlocked_kana"] = merged
        elif lang == "de":
            merged = sorted(set(lp["de"].get("unlocked_phonemes", [])) | set(tokens))
            lp["de"]["unlocked_phonemes"] = merged
        else:
            raise ValueError(f"Phoneme unlock applies to 'ja' or 'de', got {lang!r}")
        return self.supabase.upsert_profile({"user_id": user_id, "lang_profile": lp})


class SpecDoubleComplianceScanner:
    """Personal-phase forbidden feature, CUDA, BYOK seam, and live-readiness scanner."""

    FORBIDDEN_PATTERNS = (
        r"/auth/login\b",
        r"/auth/signup\b",
        r"\bstripe\b",
        r"\bsubscription_billing\b",
        r"\bpublic_plaza\b",
    )

    def __init__(self, default_root: Path | None = None) -> None:
        self.default_root = Path(default_root) if default_root is not None else None

    def scan_forbidden_personal_features(self, root: Path | None = None) -> list[dict[str, str]]:
        target_root = Path(root) if root is not None else self.default_root
        if target_root is None or not target_root.exists():
            return []
        hits: list[dict[str, str]] = []
        for path in target_root.rglob("*"):
            if not path.is_file() or path.suffix not in {".py", ".ts", ".tsx", ".sql"}:
                continue
            if any(part in {"tests", "__tests__", "node_modules", ".venv"} for part in path.parts):
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for pat in self.FORBIDDEN_PATTERNS:
                if re.search(pat, text, flags=re.IGNORECASE):
                    hits.append({"file": str(path), "pattern": pat})
        return hits

    def scan_cuda_dependencies(self, pyproject_path: Path | None = None) -> list[dict[str, str]]:
        if pyproject_path is None:
            if self.default_root is not None:
                pyproject_path = self.default_root / "services" / "worker" / "pyproject.toml"
            else:
                pyproject_path = get_materialized_contract_paths()["worker_pyproject_toml"]
        if not pyproject_path.is_file():
            return []
        text = pyproject_path.read_text(encoding="utf-8", errors="ignore").lower()
        violations: list[dict[str, str]] = []
        for pkg in FORBIDDEN_CUDA_PACKAGES:
            if pkg in text:
                violations.append({"package": pkg, "file": str(pyproject_path)})
        return violations

    def scan_byok_seams(self, root: Path | None = None) -> dict[str, bool]:
        target_root = Path(root) if root is not None else self.default_root
        if target_root is not None:
            sql_path = target_root / "supabase" / "migrations" / "0001_initial_schema.sql"
            llm_base_path = target_root / "services" / "worker" / "providers" / "llm_base.py"
            schema_path = target_root / "packages" / "contracts" / "study-bundle.schema.json"
            config_path = target_root / "services" / "worker" / "config.py"
        else:
            paths = get_materialized_contract_paths()
            sql_path = paths["initial_schema_sql"]
            llm_base_path = paths["worker_llm_base_py"]
            schema_path = paths["study_bundle_schema"]
            config_path = paths["worker_config_py"]

        llm_provider_abc = False
        if llm_base_path.is_file():
            llm_text = llm_base_path.read_text(encoding="utf-8", errors="ignore")
            llm_provider_abc = bool(
                re.search(r"class\s+LLMProvider\s*\([^)]*\bABC\b[^)]*\)", llm_text)
                and "@abstractmethod" in llm_text
            )

        user_id_all_8_tables = False
        rls_comment_block = False
        has_profile_sql = False
        if sql_path.is_file():
            ddl = inspect_sql_ddl(sql_path.read_text(encoding="utf-8", errors="ignore"))
            user_id_all_8_tables = all(
                t in ddl["tables"] and "user_id" in ddl["tables"][t].lower() for t in REQUIRED_TABLES
            )
            rls_comment_block = bool(ddl["has_rls_in_comments"] and not ddl["has_active_rls"])
            has_profile_sql = "lang_profile" in ddl["tables"].get("user_profiles", "").lower()

        study_bundle_contract = False
        if schema_path.is_file():
            try:
                parsed_schema = json.loads(schema_path.read_text(encoding="utf-8"))
                study_bundle_contract = isinstance(parsed_schema, dict) and "StudyBundle" in str(
                    parsed_schema.get("title", "")
                )
            except Exception:
                study_bundle_contract = False

        has_profile_config = False
        if config_path.is_file():
            cfg_text = config_path.read_text(encoding="utf-8", errors="ignore")
            has_profile_config = "lang_profile" in cfg_text and "commute_prefs" in cfg_text

        return {
            "llm_provider_abc": llm_provider_abc,
            "user_id_all_8_tables": user_id_all_8_tables,
            "rls_comment_block": rls_comment_block,
            "study_bundle_contract": study_bundle_contract,
            "externalized_profile": has_profile_sql and has_profile_config,
        }

    def audit_live_readiness(self) -> dict[str, Any]:
        r2_endpoint = os.environ.get("R2_ENDPOINT") or os.environ.get("R2_ENDPOINT_URL")
        return {
            "supabase": bool(os.environ.get("SUPABASE_URL") and os.environ.get("SUPABASE_SERVICE_ROLE_KEY")),
            "r2": bool(r2_endpoint and os.environ.get("R2_ACCESS_KEY_ID")),
            "gemini_api": bool(os.environ.get("GEMINI_API_KEY")),
            "ffmpeg": bool(shutil.which("ffmpeg")),
            "node": bool(shutil.which("node")),
        }


# ---------------------------------------------------------------------------
# SpecDoubleState & SpecDoubleClient (All 21 REST Endpoints in PROJECT.md #3)
# ---------------------------------------------------------------------------


class SpecDoubleState:
    """Isolated mutable state container for one test or session."""

    def __init__(self, base_dir: Path | None = None) -> None:
        self._owns_tmpdir = False
        if base_dir is None:
            self._tmpdir = tempfile.TemporaryDirectory(prefix="polyglot_state_")
            self.root_dir = Path(self._tmpdir.name)
            self._owns_tmpdir = True
            atexit.register(self._tmpdir.cleanup)
        else:
            self.root_dir = Path(base_dir)
            self.root_dir.mkdir(parents=True, exist_ok=True)

        self.r2 = SpecDoubleR2Storage(self.root_dir / "r2")
        self.vault_dir = self.root_dir / "vault_export"
        self.vault_dir.mkdir(parents=True, exist_ok=True)
        self.supabase = SpecDoubleSupabase(self.root_dir / "state.db")
        self.supabase.ensure_default_profile(DEFAULT_USER_ID)
        self.fsrs = SpecDoubleFSRSEngine()
        self.sla = SpecDoubleSLAAnnotator()
        self.ingest = SpecDoubleIngestFunnel(self.supabase, self.r2)
        self.pdf = SpecDoublePDFCleaner()
        self.digest = SpecDoubleMorningDigest(self.supabase, self.r2)
        self.transcribe = SpecDoubleTranscribeProvider()
        self.prewarmer = SpecDoubleFlagPrewarmer(self.supabase, self.r2, self.transcribe)
        self.exporter = SpecDoubleExporter(self.vault_dir)
        self.dashboard = SpecDoubleDashboard(self.supabase)
        self.tts = SpecDoubleTTSProvider()
        self.seen_event_ids: dict[tuple[str, str], dict[str, Any]] = {}
        self.jobs: dict[str, dict[str, Any]] = {}
        self.reading_wpm: dict[str, float] = {}
        self._closers: list[Any] = []

    def register_closer(self, fn: Any) -> None:
        self._closers.append(fn)

    def cleanup(self) -> None:
        while self._closers:
            closer = self._closers.pop()
            try:
                closer()
            except Exception:
                pass
        self.supabase.close()


@dataclass
class SpecDoubleResponse:
    status_code: int
    content: bytes
    headers: dict[str, str] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return self.content.decode("utf-8", errors="replace")

    def json(self) -> Any:
        return json.loads(self.content.decode("utf-8"))


class SpecDoubleClient:
    """HTTP-compatible client implementing all 21 REST endpoints from PROJECT.md §3."""

    def __init__(self, state: SpecDoubleState, default_user_id: str | None = None) -> None:
        self.state = state
        self.default_user_id = default_user_id or DEFAULT_USER_ID

    @staticmethod
    def _json_response(status_code: int, payload: Any) -> SpecDoubleResponse:
        return SpecDoubleResponse(
            status_code=status_code,
            content=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"content-type": "application/json"},
        )

    def _split_path_and_query(
        self, path: str, params: dict[str, Any] | None
    ) -> tuple[str, dict[str, str]]:
        parsed = urlparse(path)
        qs = {k: v[-1] for k, v in parse_qs(parsed.query).items()}
        if params:
            for k, v in params.items():
                if v is not None:
                    qs[k] = str(v)
        return parsed.path, qs

    def get(
        self,
        path: str,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> SpecDoubleResponse:
        del headers
        route, qs = self._split_path_and_query(path, params)
        uid = qs.get("user_id", self.default_user_id)

        if route == "/health":
            return self._json_response(
                200,
                {
                    "status": "ok",
                    "cpu_only": True,
                    "mode": "offline",
                    "providers": {
                        "llm": "spec_double",
                        "tts": "spec_double",
                        "transcribe": "spec_double",
                        "r2": "local_mock",
                        "supabase": "sqlite_double",
                    },
                },
            )

        if route == "/api/articles":
            try:
                limit = int(qs.get("limit", "50"))
            except ValueError:
                return self._json_response(422, {"detail": "limit must be an integer"})
            if limit <= 0:
                return self._json_response(422, {"detail": "limit must be > 0"})
            stage = qs.get("funnel_stage")
            if stage and stage not in VALID_FUNNEL_STAGES:
                return self._json_response(422, {"detail": f"Invalid funnel_stage: {stage}"})
            return self._json_response(
                200,
                {"articles": self.state.supabase.list_articles(uid, funnel_stage=stage, limit=limit)},
            )

        bundle_match = re.fullmatch(r"/api/articles/([^/]+)/bundle", route)
        if bundle_match:
            aid = bundle_match.group(1)
            art = self.state.supabase.get_article(aid, uid)
            if art is None or not art.get("r2_bundle_key") or not self.state.r2.exists(art["r2_bundle_key"]):
                return self._json_response(404, {"detail": "Bundle not found"})
            return self._json_response(200, self.state.r2.download_json(art["r2_bundle_key"]))

        if route == "/api/commute/inbox":
            status = qs.get("inbox_status")
            return self._json_response(
                200, {"flags": self.state.supabase.list_flags(uid, inbox_status=status)}
            )

        if route == "/api/dossiers":
            return self._json_response(
                200,
                {
                    "dossiers": self.state.supabase.list_dossiers(uid),
                    "thesis_cards": self.state.supabase.list_thesis_cards(uid),
                },
            )

        job_match = re.fullmatch(r"/api/jobs/([^/]+)", route)
        if job_match:
            jid = job_match.group(1)
            job = self.state.jobs.get(jid)
            if job is None or job.get("user_id") != uid:
                return self._json_response(404, {"detail": f"Job {jid} not found"})
            return self._json_response(200, job)

        if route == "/api/dashboard/metrics":
            metrics = self.state.dashboard.compute_metrics(uid)
            if uid in self.state.reading_wpm and metrics.get("scissors_metrics"):
                metrics["scissors_metrics"][0]["reading_wpm"] = self.state.reading_wpm[uid]
            return self._json_response(200, metrics)

        if route.startswith("/api/media/"):
            r2_key = route[len("/api/media/") :]
            parts = r2_key.split("/")
            if len(parts) >= 2 and parts[0] == "users" and parts[1] != uid:
                return self._json_response(
                    403,
                    {"detail": f"Cross-user media access denied for user {uid}"},
                )
            try:
                data = self.state.r2.download_bytes(r2_key)
                return SpecDoubleResponse(
                    status_code=200,
                    content=data,
                    headers={"content-type": "application/octet-stream"},
                )
            except ValueError as exc:
                return self._json_response(400, {"detail": str(exc)})
            except PermissionError as exc:
                return self._json_response(403, {"detail": str(exc)})
            except FileNotFoundError:
                return self._json_response(404, {"detail": "Media key not found"})

        return self._json_response(404, {"detail": f"Unknown GET route: {route}"})

    def post(
        self,
        path: str,
        json: Any = None,
        data: dict[str, Any] | None = None,
        files: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> SpecDoubleResponse:
        del headers
        route, qs = self._split_path_and_query(path, params)
        body = json if isinstance(json, dict) else (data or {})
        uid = body.get("user_id") or qs.get("user_id") or self.default_user_id
        self.state.supabase.ensure_default_profile(uid)

        if route in {"/api/ingest/url", "/api/ingest/bookmarklet"}:
            url = body.get("url", "")
            if not isinstance(url, str) or not url.startswith(("http://", "https://")):
                return self._json_response(422, {"detail": "Valid http(s) url is required"})
            lang = body.get("lang", "en")
            domain = body.get("domain", "finance")
            if lang not in VALID_LANGS or domain not in VALID_DOMAINS:
                return self._json_response(422, {"detail": "Invalid lang or domain"})
            origin = "bookmarklet" if route.endswith("bookmarklet") else "manual_url"
            aid = str(uuid.uuid4())
            title = body.get("title") or f"Ingested {url}"
            bundle = get_canonical_study_bundle()
            bundle["articleId"] = aid
            bundle["lang"] = lang
            bundle["domain"] = domain
            bundle["title"] = title
            bundle["sourceMeta"]["originalUrl"] = url
            b_key = self.state.r2.build_bundle_key(uid, aid)
            a_key = self.state.r2.build_audio_key(uid, aid)
            bundle["audioTrack"]["r2Key"] = a_key
            self.state.r2.upload_json(b_key, bundle)
            tts_res = self.state.tts.synthesize_single(title, lang="en")
            self.state.r2.upload_bytes(a_key, tts_res.opus_bytes, "audio/ogg")
            art = self.state.supabase.upsert_article(
                {
                    "id": aid,
                    "user_id": uid,
                    "funnel_stage": "L2_BUNDLE",
                    "ingest_origin": origin,
                    "lang": lang,
                    "domain": domain,
                    "title": title,
                    "original_url": url,
                    "r2_bundle_key": b_key,
                    "r2_audio_key": a_key,
                    "audio_duration_sec": tts_res.duration_sec,
                    "is_pinned": bool(body.get("is_pinned", True)),
                    "expires_at": None,
                }
            )
            return self._json_response(200, {"article": art, "bundle": bundle})

        if route == "/api/ingest/pdf":
            if not files or "file" not in files:
                return self._json_response(422, {"detail": "Multipart file is required"})
            file_spec = files["file"]
            raw_bytes = file_spec[1] if isinstance(file_spec, tuple) else file_spec
            if hasattr(raw_bytes, "read"):
                raw_bytes = raw_bytes.read()
            if not isinstance(raw_bytes, (bytes, bytearray)) or not raw_bytes.startswith(b"%PDF"):
                return self._json_response(422, {"detail": "Uploaded file is not a valid PDF"})
            aid = str(uuid.uuid4())
            cleaned = self.state.pdf.clean_pdf(bytes(raw_bytes), article_id=aid, user_id=uid)
            bundle = get_canonical_study_bundle()
            bundle["articleId"] = aid
            bundle["domain"] = body.get("domain", "ai")
            bundle["title"] = body.get("title") or "Ingested Research PDF"
            bundle["sourceMeta"]["hasLocalPdf"] = True
            b_key = self.state.r2.build_bundle_key(uid, aid)
            self.state.r2.upload_json(b_key, bundle)
            art = self.state.supabase.upsert_article(
                {
                    "id": aid,
                    "user_id": uid,
                    "funnel_stage": "L2_BUNDLE",
                    "ingest_origin": "manual_pdf",
                    "lang": "en",
                    "domain": bundle["domain"],
                    "title": bundle["title"],
                    "r2_bundle_key": b_key,
                    "is_pinned": True,
                    "expires_at": None,
                }
            )
            return self._json_response(200, {"article": art, "bundle": bundle, "pdf_clean": cleaned})

        def _record_pipeline_job(job_type: str, result_payload: dict[str, Any]) -> SpecDoubleResponse:
            if str(qs.get("sync", "")).lower() in {"1", "true", "yes"}:
                return self._json_response(200, result_payload)
            jid = str(uuid.uuid4())
            now_ts = _now_iso()
            jkey = f"{job_type}:{uid}:{jid[:8]}"
            owner_run = f"spec-double:{jid[:8]}"
            self.state.jobs[jid] = {
                "job_id": jid,
                "user_id": uid,
                "job_key": jkey,
                "job_type": job_type,
                "owner_run_id": owner_run,
                "status": "succeeded",
                "lease_expires_at": now_ts,
                "checkpoint_json": {"stage": "done"},
                "result_json": result_payload,
                "started_at": now_ts,
                "finished_at": now_ts,
                "error_text": None,
            }
            return self._json_response(
                202,
                {
                    "job_id": jid,
                    "job_key": jkey,
                    "job_type": job_type,
                    "status": "running",
                    "owner_run_id": owner_run,
                    "already_running": False,
                },
            )

        if route == "/api/pipelines/run-ingest":
            max_l2 = body.get("max_l2", 3)
            if not _is_int(max_l2) or max_l2 <= 0:
                return self._json_response(422, {"detail": "max_l2 must be a positive integer"})
            from harness.fixtures import get_sample_trilingual_articles

            res = self.state.ingest.run_funnel(
                get_sample_trilingual_articles(), user_id=uid, max_l2=max_l2
            )
            return _record_pipeline_job("run_ingest", res)

        if route == "/api/pipelines/run-morning-digest":
            return _record_pipeline_job(
                "run_morning_digest", self.state.digest.generate_morning_digest(uid)
            )

        if route == "/api/pipelines/run-flag-prewarmer":
            return _record_pipeline_job(
                "run_flag_prewarmer", self.state.prewarmer.process_pending_flags(uid)
            )

        if route == "/api/pipelines/metabolize":
            rows = self.state.supabase.metabolize_expired_articles(uid)
            purged = [r["audio_key_to_purge"] for r in rows if r["audio_key_to_purge"]]
            self.state.r2.batch_delete(purged)
            return _record_pipeline_job(
                "metabolize",
                {
                    "archived_ids": [r["archived_id"] for r in rows],
                    "purged_audio_keys": purged,
                },
            )

        if route == "/api/telemetry/reading-session":
            words_read = float(body.get("words_read", 0))
            active_sec = float(body.get("active_reading_sec", 0))
            audio_playing = bool(body.get("audio_playing", False))
            wpm = None
            if not audio_playing and active_sec >= 5.0 and words_read > 0:
                wpm = round(max(30.0, min(650.0, (words_read / active_sec) * 60.0)), 1)
                self.state.reading_wpm[uid] = wpm
            return self._json_response(
                200,
                {
                    "user_id": uid,
                    "snapshot_date": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
                    "reading_wpm": wpm,
                    "focus_minutes": round(active_sec / 60.0, 2),
                    "articles_completed": 1 if body.get("completed") else 0,
                },
            )

        lookup_match = re.fullmatch(r"/api/articles/([^/]+)/lookup-word", route)
        if lookup_match:
            aid = lookup_match.group(1)
            art = self.state.supabase.get_article(aid, uid)
            if art is None or not art.get("r2_bundle_key") or not self.state.r2.exists(art["r2_bundle_key"]):
                return self._json_response(404, {"detail": f"Bundle not found for article {aid}"})
            surface = str(body.get("surface", "")).strip()
            if not surface:
                return self._json_response(422, {"detail": "surface is required"})
            lemma = str(body.get("lemma") or surface.lower()).strip()
            bundle = self.state.r2.download_json(art["r2_bundle_key"])
            lex = bundle.get("articleLexicon") or {}
            base_meanings = list((lex.get(lemma.lower()) or {}).get("baseMeanings") or [f"{lemma} 基础释义"])
            ctx_meaning = f"{surface} 在本文语境中的含义"
            source = "dict"
            for p in bundle.get("paragraphs", []):
                for s in p.get("sentences", []):
                    for n in s.get("contextualNotes") or []:
                        if str(n.get("lemma", "")).lower() == lemma.lower() or str(n.get("surface", "")).lower() == surface.lower():
                            ctx_meaning = n["contextMeaningZh"]
                            source = "bundle"
                            break
                    for t in s.get("targets") or []:
                        if str(t.get("lemma", "")).lower() == lemma.lower():
                            ctx_meaning = t.get("contextMeaningZh") or t.get("inlineGloss") or ctx_meaning
                            source = "bundle"
                            break
            return self._json_response(
                200,
                {
                    "surface": surface,
                    "lemma": lemma,
                    "pos": "n",
                    "ipaOrReading": None,
                    "contextMeaningZh": ctx_meaning,
                    "baseMeanings": base_meanings,
                    "baseMeaningContrastZh": f"基础义：{base_meanings[0]}",
                    "nuanceBridgeZh": None,
                    "grammarRoleZh": None,
                    "collocation": None,
                    "source": source,
                },
            )

        if route == "/api/commute/flags":
            event_id = body.get("event_id")
            if event_id and (uid, str(event_id)) in self.state.seen_event_ids:
                meta = self.state.seen_event_ids[(uid, str(event_id))]
                flag_id = meta.get("flag_id")
                existing_flag = self.state.supabase.get_flag(flag_id, uid) if flag_id else None
                if existing_flag is None:
                    flags = self.state.supabase.list_flags(uid)
                    existing_flag = flags[0] if flags else None
                return self._json_response(200, {"flag": existing_flag, "deduplicated": True})
            article_id = body.get("article_id")
            if not article_id or self.state.supabase.get_article(article_id, uid) is None:
                return self._json_response(404, {"detail": "Parent article not found"})
            paragraph_id = body.get("paragraph_id", "p1")
            if not isinstance(paragraph_id, str) or not paragraph_id.strip():
                return self._json_response(422, {"detail": "paragraph_id must be a non-empty string"})
            track_hint = body.get("track_hint", "both")
            if track_hint not in VALID_TRACK_HINTS:
                return self._json_response(422, {"detail": f"Invalid track_hint: {track_hint}"})
            audio_sec = body.get("audio_sec", 0.0)
            if audio_sec is None:
                audio_sec = 0.0
            if not _is_num(audio_sec) or audio_sec < 0:
                return self._json_response(422, {"detail": "audio_sec must be >= 0"})

            flag_id = str(uuid.uuid4())
            memo_key = None
            raw_memo_b64 = body.get("voice_memo_base64")
            if raw_memo_b64 is not None and raw_memo_b64 != "":
                if not isinstance(raw_memo_b64, str):
                    return self._json_response(422, {"detail": "voice_memo_base64 must be a base64 string"})
                try:
                    memo_bytes = base64.b64decode(raw_memo_b64.encode("ascii"), validate=True)
                except (binascii.Error, UnicodeEncodeError, ValueError):
                    return self._json_response(422, {"detail": "Invalid base64 payload in voice_memo_base64"})
                memo_key = self.state.r2.build_memo_key(uid, flag_id)
                self.state.r2.upload_bytes(memo_key, memo_bytes, "audio/ogg")

            flag = self.state.supabase.create_flag(
                {
                    "id": flag_id,
                    "user_id": uid,
                    "article_id": article_id,
                    "paragraph_id": paragraph_id,
                    "sentence_id": body.get("sentence_id"),
                    "selected_text": body.get("selected_text", ""),
                    "audio_sec": float(audio_sec),
                    "track_hint": track_hint,
                    "voice_memo_r2_key": memo_key,
                }
            )
            self.state.supabase.update_article(article_id, uid, {"is_pinned": True, "expires_at": None})
            if event_id:
                self.state.seen_event_ids[(uid, str(event_id))] = {"flag_id": flag["id"]}
            return self._json_response(200, {"flag": flag})

        if route == "/api/fsrs/events":
            events = body.get("events")
            if not isinstance(events, list):
                return self._json_response(422, {"detail": "events must be a list"})
            applied = 0
            skipped = 0
            updated_items: list[dict[str, Any]] = []
            valid_kinds = {
                "lookup",
                "slash_mastered",
                "paragraph_pass",
                "card_review",
                "mcq_answer",
                "thesis_review",
                "lexical",
                "thesis_card",
            }
            for ev in events:
                if not isinstance(ev, dict):
                    return self._json_response(422, {"detail": "Each FSRS event must be an object"})
                ev_id = ev.get("event_id")
                if ev_id is not None and (not isinstance(ev_id, str) or not ev_id.strip()):
                    return self._json_response(422, {"detail": "event_id must be a non-empty string"})
                if ev_id and (uid, ev_id) in self.state.seen_event_ids:
                    skipped += 1
                    continue
                kind = ev.get("kind") or "card_review"
                if kind not in valid_kinds:
                    return self._json_response(422, {"detail": f"Unsupported FSRS event kind: {kind!r}"})

                rating_raw = ev.get("rating")
                if kind == "lookup":
                    action: str | int = rating_raw if rating_raw is not None else "again"
                elif kind == "slash_mastered":
                    action = "mastered"
                elif kind == "paragraph_pass":
                    action = rating_raw if rating_raw is not None else "good"
                elif kind == "mcq_answer":
                    if rating_raw is not None:
                        action = rating_raw
                    elif ev.get("is_correct") is False:
                        action = "again"
                    else:
                        action = "good"
                else:
                    action = rating_raw if rating_raw is not None else "good"

                if kind in {"thesis_review", "thesis_card"}:
                    tc_id = ev.get("thesis_card_id")
                    if not isinstance(tc_id, str) or not tc_id.strip():
                        return self._json_response(
                            422, {"detail": "thesis_card_id is required for thesis_review"}
                        )
                    card = self.state.supabase.get_thesis_card(tc_id, uid)
                    if card is None:
                        return self._json_response(404, {"detail": f"Thesis card not found: {tc_id}"})
                    try:
                        updated_card = self.state.fsrs.review_thesis_card(card, action)
                    except ValueError as exc:
                        return self._json_response(422, {"detail": str(exc)})
                    saved_card = self.state.supabase.update_thesis_card(tc_id, uid, updated_card)
                    if saved_card is not None:
                        updated_items.append(saved_card)
                else:
                    lang = ev.get("lang") or "en"
                    if lang not in VALID_SUB_LANGS:
                        return self._json_response(422, {"detail": f"Invalid lang: {lang!r}"})
                    lemma = ev.get("lemma")
                    if not isinstance(lemma, str) or not lemma.strip():
                        return self._json_response(422, {"detail": "lemma required for lexical FSRS event"})
                    current = self.state.supabase.get_lexical_entry(uid, lang, lemma) or {
                        "user_id": uid,
                        "lang": lang,
                        "lemma": lemma,
                        "zh_core_gloss": ev.get("zh_core_gloss", lemma),
                        "scaffold_tier": 0,
                        "fsrs_stability": 0.0,
                    }
                    try:
                        nxt = self.state.fsrs.review_lexical(current, action)
                    except ValueError as exc:
                        return self._json_response(422, {"detail": str(exc)})
                    saved = self.state.supabase.upsert_lexical_entry(nxt)
                    updated_items.append(saved)

                applied += 1
                if ev_id:
                    self.state.seen_event_ids[(uid, ev_id)] = {"kind": kind}
            return self._json_response(
                200,
                {
                    "applied": applied,
                    "skipped_duplicates": skipped,
                    "updated_items": updated_items,
                },
            )

        if route == "/api/workbench/track-a":
            raw_sel = body.get("selected_text", "")
            sel = raw_sel.strip() if isinstance(raw_sel, str) else ""
            if not sel:
                return self._json_response(422, {"detail": "selected_text is required"})
            lang = body.get("lang") or "en"
            if lang not in VALID_SUB_LANGS:
                return self._json_response(422, {"detail": f"Invalid lang: {lang!r}"})
            false_friends = copy.deepcopy(SAMPLE_DOMAIN_SEEDS["false_friends"].get(lang, []))
            return self._json_response(
                200,
                {
                    "syntax_notes": [f"Clause backbone for: {sel}"],
                    "written_text": sel,
                    "spoken_text": f"In plain terms, {sel.lower()}",
                    "false_friends": false_friends,
                },
            )

        if route == "/api/workbench/track-b":
            domain = body.get("domain")
            if domain not in VALID_DOMAINS:
                return self._json_response(422, {"detail": f"Invalid domain: {domain!r}"})
            raw_q = body.get("question", "")
            q = raw_q.strip() if isinstance(raw_q, str) else ""
            if not q:
                return self._json_response(422, {"detail": "question is required"})
            return self._json_response(
                200,
                {
                    "answer_markdown": f"### Domain Analysis\n- Question: {q}",
                    "causal_points": ["Policy rate adjustment", "Liquidity repricing"],
                    "steelman_counter": "Fiscal expansion may offset monetary tightening.",
                    "assumptions": ["Open capital account"],
                },
            )

        if route == "/api/tts/preview":
            text = body.get("text", "")
            if not isinstance(text, str):
                return self._json_response(422, {"detail": "text must be a string"})
            lang = body.get("lang", "en")
            try:
                res = self.state.tts.synthesize_single(
                    text, lang, style=body.get("style", "neutral"), voice=body.get("voice", "Kore")
                )
            except ValueError as exc:
                return self._json_response(422, {"detail": str(exc)})
            return self._json_response(
                200,
                {
                    "mime_type": "audio/ogg",
                    "audio_base64": base64.b64encode(res.opus_bytes).decode("ascii"),
                    "duration_sec": res.duration_sec,
                },
            )

        if route == "/api/dossiers/purify":
            core_claim = body.get("core_claim")
            if not isinstance(core_claim, str) or not core_claim.strip():
                return self._json_response(422, {"detail": "core_claim is required"})
            domain = body.get("domain", "finance")
            if domain not in VALID_DOMAINS:
                return self._json_response(422, {"detail": f"Invalid domain: {domain!r}"})
            paragraph_anchor = body.get("paragraph_anchor", "p1")
            if not isinstance(paragraph_anchor, str) or not paragraph_anchor.strip():
                return self._json_response(422, {"detail": "paragraph_anchor must be a non-empty string"})
            causal_dominoes = body.get("causal_dominoes", [])
            if not isinstance(causal_dominoes, list) or not all(isinstance(x, str) for x in causal_dominoes):
                return self._json_response(422, {"detail": "causal_dominoes must be a list of strings"})
            key_foreign = body.get("key_foreign_expressions", [])
            if not isinstance(key_foreign, list) or not all(isinstance(x, str) for x in key_foreign):
                return self._json_response(
                    422, {"detail": "key_foreign_expressions must be a list of strings"}
                )
            lemmas = body.get("lemmas", [])
            if not isinstance(lemmas, list):
                return self._json_response(422, {"detail": "lemmas must be a list"})
            for lem in lemmas:
                if not isinstance(lem, dict) or not isinstance(lem.get("lemma"), str) or not lem["lemma"].strip():
                    return self._json_response(422, {"detail": "Each lemma entry must contain a non-empty 'lemma'"})
                if lem.get("lang", "en") not in VALID_SUB_LANGS:
                    return self._json_response(422, {"detail": f"Invalid lemma lang: {lem.get('lang')!r}"})

            raw_slug = body.get("dossier_slug")
            if raw_slug is None:
                slug = "macro-rates"
            else:
                try:
                    slug = _validate_safe_dossier_slug(raw_slug)
                except ValueError as exc:
                    return self._json_response(422, {"detail": str(exc)})
            try:
                dossier = self.state.supabase.upsert_dossier(
                    {
                        "user_id": uid,
                        "slug": slug,
                        "title": body.get("dossier_title") or slug,
                        "domain": domain,
                        "evolving_synthesis": core_claim.strip(),
                    }
                )
                card = self.state.supabase.create_thesis_card(
                    {
                        "user_id": uid,
                        "dossier_id": dossier["id"],
                        "source_article_id": body.get("article_id"),
                        "paragraph_anchor": paragraph_anchor,
                        "core_claim": core_claim.strip(),
                        "causal_dominoes": causal_dominoes,
                        "counter_steelman": body.get("counter_steelman"),
                        "key_foreign_expressions": key_foreign,
                    }
                )
                lex_updates = []
                for lem in lemmas:
                    lex_updates.append(
                        self.state.supabase.upsert_lexical_entry(
                            {
                                "user_id": uid,
                                "lang": lem.get("lang", "en"),
                                "lemma": lem["lemma"],
                                "zh_core_gloss": lem.get("zh_core_gloss", lem["lemma"]),
                            }
                        )
                    )
            except sqlite3.IntegrityError as exc:
                return self._json_response(422, {"detail": str(exc)})
            return self._json_response(
                200,
                {"dossier": dossier, "thesis_card": card, "lexical_updates": lex_updates},
            )

        export_match = re.fullmatch(r"/api/dossiers/([^/]+)/export-markdown", route)
        if export_match:
            did = export_match.group(1)
            dossier = self.state.supabase.get_dossier(did, uid)
            if dossier is None:
                return self._json_response(404, {"detail": "Dossier not found"})
            cards = self.state.supabase.list_thesis_cards(uid, dossier_id=did)
            exported = self.state.exporter.export_dossier_markdown(dossier, cards)
            for card in cards:
                self.state.supabase.update_thesis_card(
                    card["id"], uid, {"exported_md_at": exported["exported_md_at"]}
                )
            return self._json_response(200, exported)

        return self._json_response(404, {"detail": f"Unknown POST route: {route}"})

    def delete(
        self,
        path: str,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> SpecDoubleResponse:
        del headers
        route, qs = self._split_path_and_query(path, params)
        uid = qs.get("user_id", self.default_user_id)
        art_match = re.fullmatch(r"/api/articles/([^/]+)", route)
        if art_match:
            aid = art_match.group(1)
            deleted = self.state.supabase.delete_article(aid, uid)
            return self._json_response(200 if deleted else 404, {"deleted": deleted})
        return self._json_response(404, {"detail": f"Unknown DELETE route: {route}"})
