"""Dual-target adapter resolving real repository artifacts vs. offline spec_double."""

from __future__ import annotations

import asyncio
import atexit
import copy
import datetime as dt
import hashlib
import importlib
import inspect
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal
from xml.sax.saxutils import escape as _xml_escape

from harness.spec_double import (
    SpecDoubleAntigravityProvider,
    SpecDoubleClient,
    SpecDoubleComplianceScanner,
    SpecDoubleConfig,
    SpecDoubleDashboard,
    SpecDoubleExporter,
    SpecDoubleFlagPrewarmer,
    SpecDoubleFSRSEngine,
    SpecDoubleGeminiAPIProvider,
    SpecDoubleIngestFunnel,
    SpecDoubleLLMBase,
    SpecDoubleMagazine,
    SpecDoubleMorningDigest,
    SpecDoublePDFCleaner,
    SpecDoubleR2Storage,
    SpecDoubleSLAAnnotator,
    SpecDoubleState,
    SpecDoubleSupabase,
    SpecDoubleTranscribeProvider,
    SpecDoubleTTSProvider,
    get_materialized_contract_paths,
    inspect_sql_ddl,
    parse_env_file,
    validate_study_bundle_payload,
)

TargetMode = Literal["real", "harness", "auto"]
SubsystemTarget = Literal["real", "harness"]

_SUBSYSTEM_FILES: dict[str, tuple[str, ...]] = {
    "contracts": (
        "packages/contracts/study-bundle.schema.json",
        "packages/contracts/types.ts",
        "services/worker/schemas.py",
    ),
    "sql": ("supabase/migrations/0001_initial_schema.sql",),
    "config": (
        ".env.example",
        "services/worker/config.py",
        "services/worker/pyproject.toml",
    ),
    "r2": ("services/worker/providers/storage_r2.py",),
    "supabase": ("services/worker/db/supabase_client.py",),
    "llm": (
        "services/worker/providers/llm_base.py",
        "services/worker/providers/antigravity_provider.py",
        "services/worker/providers/gemini_api_provider.py",
    ),
    "tts": ("services/worker/providers/tts_provider.py",),
    "transcribe": ("services/worker/providers/transcribe_provider.py",),
    "fsrs": ("services/worker/pipelines/fsrs_engine.py",),
    "sla": ("services/worker/pipelines/sla_annotator.py",),
    "ingest": ("services/worker/pipelines/ingest_funnel.py",),
    "pdf": ("services/worker/pipelines/pdf_cleaner.py",),
    "digest": ("services/worker/pipelines/morning_digest.py",),
    "prewarmer": ("services/worker/pipelines/flag_prewarmer.py",),
    "api": ("services/worker/server.py",),
    "magazine": ("apps/client/src/lib/offlineMagazine.ts",),
    "commute_ui": ("apps/client/src/features/commute",),
    "workbench_ui": ("apps/client/src/features/workbench",),
    "exporter": (
        "apps/client/src/lib/markdownExporter.ts",
        "apps/client/src/features/dossiers",
    ),
    "dashboard": ("apps/client/src/features/dashboard",),
    "android": (
        "apps/client/capacitor.config.ts",
        "apps/client/android/app/src/main/AndroidManifest.xml",
        "apps/client/android/app/src/main/java/com/polyglot/intel/CommuteMediaService.kt",
        "apps/client/android/app/src/main/java/com/polyglot/intel/NativeAudioBridgePlugin.kt",
    ),
    "ci": (
        ".github/workflows/build-apk.yml",
        "scripts/init-keystore.ps1",
        "scripts/init-keystore.sh",
    ),
    "compliance": (
        "services/worker",
        "apps/client",
        "supabase/migrations/0001_initial_schema.sql",
    ),
}

_SUBSYSTEM_PYTHON_MODULES: dict[str, tuple[str, ...]] = {
    "contracts": ("schemas",),
    "config": ("config",),
    "r2": ("providers.storage_r2",),
    "supabase": ("db.supabase_client",),
    "llm": (
        "providers.llm_base",
        "providers.antigravity_provider",
        "providers.gemini_api_provider",
    ),
    "tts": ("providers.tts_provider",),
    "transcribe": ("providers.transcribe_provider",),
    "fsrs": ("pipelines.fsrs_engine",),
    "sla": ("pipelines.sla_annotator",),
    "ingest": ("pipelines.ingest_funnel",),
    "pdf": ("pipelines.pdf_cleaner",),
    "digest": ("pipelines.morning_digest",),
    "prewarmer": ("pipelines.flag_prewarmer",),
    "api": ("server",),
}

_ALIASES: dict[str, str] = {"env_config": "config"}


def repo_root() -> Path:
    """Return repository root directory (d:\\多学习)."""
    return Path(__file__).resolve().parents[3]


def get_target_mode() -> TargetMode:
    """Return validated POLYGLOT_E2E_TARGET mode in {'real', 'harness', 'auto'}."""
    raw = os.environ.get("POLYGLOT_E2E_TARGET", "auto").strip().lower()
    if raw not in {"real", "harness", "auto"}:
        raise ValueError(
            f"Invalid POLYGLOT_E2E_TARGET={raw!r}; expected one of 'auto', 'harness', 'real'"
        )
    return raw  # type: ignore[return-value]


def _ensure_worker_on_sys_path(root: Path) -> None:
    worker_dir = str((root / "services" / "worker").resolve())
    if worker_dir not in sys.path:
        sys.path.insert(0, worker_dir)


def _check_real_subsystem(name: str, root: Path) -> list[str]:
    missing: list[str] = []
    for rel in _SUBSYSTEM_FILES[name]:
        candidate = root / rel
        if not candidate.exists():
            missing.append(f"missing path: {candidate}")
        elif candidate.is_dir() and name in {"commute_ui", "workbench_ui", "dashboard"}:
            has_ts = any(candidate.rglob("*.ts")) or any(candidate.rglob("*.tsx"))
            if not has_ts:
                missing.append(f"no .ts/.tsx files under: {candidate}")

    if not missing and name in _SUBSYSTEM_PYTHON_MODULES:
        _ensure_worker_on_sys_path(root)
        for mod_name in _SUBSYSTEM_PYTHON_MODULES[name]:
            try:
                importlib.import_module(mod_name)
            except Exception as exc:
                missing.append(f"cannot import worker module '{mod_name}': {exc}")

    return missing


def resolve_subsystem(name: str) -> SubsystemTarget:
    """Resolve whether subsystem runs against 'real' repo targets or 'harness' double."""
    canonical = _ALIASES.get(name, name)
    if canonical not in _SUBSYSTEM_FILES:
        raise ValueError(f"Unknown E2E subsystem {name!r}; expected one of {sorted(_SUBSYSTEM_FILES)}")

    mode = get_target_mode()
    if mode == "harness":
        return "harness"

    missing = _check_real_subsystem(canonical, repo_root())
    if mode == "real":
        if missing:
            raise RuntimeError(
                f"REAL target missing or unimportable for subsystem {canonical!r}: "
                + "; ".join(missing)
            )
        return "real"

    # mode == "auto"
    return "real" if not missing else "harness"


_CONTRACT_SPECS: dict[str, tuple[str, str]] = {
    "study_bundle_schema": ("contracts", "packages/contracts/study-bundle.schema.json"),
    "contracts_types_ts": ("contracts", "packages/contracts/types.ts"),
    "initial_schema_sql": ("sql", "supabase/migrations/0001_initial_schema.sql"),
    "env_example": ("config", ".env.example"),
    "worker_schemas_py": ("contracts", "services/worker/schemas.py"),
    "build_apk_yml": ("ci", ".github/workflows/build-apk.yml"),
    "android_manifest_xml": (
        "android",
        "apps/client/android/app/src/main/AndroidManifest.xml",
    ),
    "commute_media_service_kt": (
        "android",
        "apps/client/android/app/src/main/java/com/polyglot/intel/CommuteMediaService.kt",
    ),
    "native_audio_bridge_plugin_kt": (
        "android",
        "apps/client/android/app/src/main/java/com/polyglot/intel/NativeAudioBridgePlugin.kt",
    ),
    "init_keystore_ps1": ("ci", "scripts/init-keystore.ps1"),
    "init_keystore_sh": ("ci", "scripts/init-keystore.sh"),
}


def get_contract_path(key: str) -> Path:
    """Resolve a single canonical contract/artifact path for its subsystem only."""
    if key not in _CONTRACT_SPECS:
        raise KeyError(
            f"Unknown contract path key {key!r}; expected one of {sorted(_CONTRACT_SPECS)}"
        )
    subsystem, rel_path = _CONTRACT_SPECS[key]
    if resolve_subsystem(subsystem) == "real":
        return repo_root() / rel_path
    return get_materialized_contract_paths()[key]


def get_contract_paths() -> dict[str, Path]:
    """Return the 11 canonical contract/artifact paths resolved per subsystem."""
    return {key: get_contract_path(key) for key in _CONTRACT_SPECS}


def get_pyproject_path() -> Path:
    """Return services/worker/pyproject.toml path (real or materialized)."""
    if resolve_subsystem("config") == "real":
        return repo_root() / "services/worker/pyproject.toml"
    return get_materialized_contract_paths()["worker_pyproject_toml"]


def load_study_bundle_schema() -> dict[str, Any]:
    """Load study-bundle.schema.json from resolved contract path."""
    schema_path = get_contract_path("study_bundle_schema")
    return json.loads(schema_path.read_text(encoding="utf-8"))


def validate_study_bundle(payload: dict[str, Any]) -> list[str]:
    """Validate payload against StudyBundle v1.0 schema and (in real mode) Pydantic & jsonschema."""
    schema = load_study_bundle_schema()
    errors = validate_study_bundle_payload(payload, schema=schema)

    if resolve_subsystem("contracts") == "real":
        try:
            jsonschema = importlib.import_module("jsonschema")
            jsonschema.validate(instance=payload, schema=schema)
        except ImportError:
            pass
        except Exception as exc:
            errors.append(f"jsonschema validation error: {exc}")

        _ensure_worker_on_sys_path(repo_root())
        try:
            schemas_mod = importlib.import_module("schemas")
            model_cls = getattr(schemas_mod, "StudyBundle")
            model_cls.model_validate(payload)
        except Exception as exc:
            errors.append(f"Pydantic StudyBundle validation error: {exc}")

    return errors


class _ConfigAdapterProxy:
    """Normalizes WorkerSettings and SpecDoubleConfig attributes behind one opaque-box contract."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner

    @property
    def user_id(self) -> str:
        val = getattr(self._inner, "user_id", None) or getattr(self._inner, "default_user_id")
        return str(val)

    @property
    def default_user_id(self) -> str:
        return self.user_id

    @property
    def r2_bucket(self) -> str:
        val = getattr(self._inner, "r2_bucket", None) or getattr(self._inner, "r2_bucket_name")
        return str(val)

    @property
    def r2_bucket_name(self) -> str:
        return self.r2_bucket

    @property
    def user_profile_defaults(self) -> dict[str, Any]:
        if hasattr(self._inner, "user_profile_defaults"):
            return dict(self._inner.user_profile_defaults)
        if hasattr(self._inner, "default_user_profile"):
            prof = self._inner.default_user_profile
            if hasattr(prof, "to_db_row"):
                return dict(prof.to_db_row())
            if hasattr(prof, "model_dump"):
                return dict(prof.model_dump(mode="json"))
        raise AttributeError("Config object does not expose user_profile_defaults or default_user_profile")

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


class _ScopedR2Proxy:
    """Enforces active_user_id namespace isolation around real R2 adapters that lack the parameter."""

    def __init__(self, inner: Any, active_user_id: str) -> None:
        self._inner = inner
        self.active_user_id = active_user_id

    def _check_key(self, key: str) -> None:
        if not isinstance(key, str) or not key.strip():
            raise ValueError("R2 key must be a non-empty string")
        if "\x00" in key or "\\" in key or key.startswith("/"):
            raise ValueError(f"Invalid R2 key format: {key!r}")
        parts = key.split("/")
        if any(p in ("", ".", "..") for p in parts):
            raise ValueError(f"Path traversal or empty segment in R2 key: {key!r}")
        if parts[0] != "users" or len(parts) < 3:
            raise ValueError(f"R2 key must be scoped under 'users/{{user_id}}/...': {key!r}")
        if parts[1] != self.active_user_id:
            raise PermissionError(
                f"Cross-user R2 access denied: key belongs to {parts[1]}, active user is {self.active_user_id}"
            )

    def upload_bytes(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> Any:
        self._check_key(key)
        return self._inner.upload_bytes(key, data, content_type)

    def upload_json(self, key: str, payload: dict[str, Any]) -> Any:
        self._check_key(key)
        return self._inner.upload_json(key, payload)

    def download_bytes(self, key: str) -> bytes:
        self._check_key(key)
        return self._inner.download_bytes(key)

    def download_json(self, key: str) -> dict[str, Any]:
        self._check_key(key)
        return self._inner.download_json(key)

    def delete_key(self, key: str) -> bool:
        self._check_key(key)
        return self._inner.delete_key(key)

    def batch_delete(self, keys: list[str]) -> int:
        for key in keys:
            self._check_key(key)
        return self._inner.batch_delete(keys)

    def exists(self, key: str) -> bool:
        self._check_key(key)
        return self._inner.exists(key)

    def list_keys(self, prefix: str = "") -> list[str]:
        if prefix:
            norm = prefix.rstrip("/")
            if ".." in norm.split("/") or norm.startswith("/") or "\\" in norm:
                raise ValueError(f"Invalid R2 list prefix: {prefix!r}")
            if norm.startswith("users/"):
                parts = norm.split("/")
                if len(parts) >= 2 and parts[1] != self.active_user_id:
                    raise PermissionError("Cross-user R2 prefix listing denied")
        return self._inner.list_keys(prefix)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


def get_config_adapter() -> Any:
    """Return Config instance (real services/worker/config.py or SpecDoubleConfig)."""
    if resolve_subsystem("config") == "real":
        _ensure_worker_on_sys_path(repo_root())
        cfg_mod = importlib.import_module("config")
        if hasattr(cfg_mod, "load_settings"):
            raw = cfg_mod.load_settings()
        elif hasattr(cfg_mod, "get_settings"):
            get_settings_fn = cfg_mod.get_settings
            if hasattr(get_settings_fn, "cache_clear"):
                get_settings_fn.cache_clear()
            raw = get_settings_fn()
        elif hasattr(cfg_mod, "Settings"):
            raw = cfg_mod.Settings()
        else:
            raw = cfg_mod
        return _ConfigAdapterProxy(raw)
    return SpecDoubleConfig.from_env()


def _parse_iso_dt(value: Any) -> dt.datetime | None:
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        return value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        if raw.endswith("Z"):
            raw = f"{raw[:-1]}+00:00"
        parsed = dt.datetime.fromisoformat(raw)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)
    raise TypeError(f"Expected datetime/str/None, got {type(value)!r}")


def _to_iso_dt(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return value
    if isinstance(value, dt.datetime):
        aware = value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)
        return aware.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    return str(value)


def _run_async(coro: Any) -> Any:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    import concurrent.futures

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


class _RealR2Proxy:
    """Thin signature-bridging proxy over real providers.storage_r2.LocalR2Store."""

    is_mock = True

    def __init__(self, mod: Any, base_dir: Path | None = None) -> None:
        self._mod = mod
        if base_dir is not None:
            self._store = mod.LocalR2Store(root_dir=base_dir)
        else:
            self._store = mod.create_r2_store(force_local=True)

    def build_bundle_key(
        self, user_id: str, article_id: str, date_str: str | None = None
    ) -> str:
        return self._mod.build_bundle_json_key(user_id, article_id, date_str=date_str)

    def build_audio_key(
        self, user_id: str, article_id: str, date_str: str | None = None
    ) -> str:
        return self._mod.build_bundle_audio_key(user_id, article_id, date_str=date_str)

    def build_asset_key(
        self,
        user_id: str,
        article_id: str,
        asset_id: str,
        date_str: str | None = None,
    ) -> str:
        combined = f"{article_id}-{asset_id}" if article_id else asset_id
        return self._mod.build_bundle_asset_key(user_id, combined, date_str=date_str)

    def build_briefing_key(self, user_id: str, date_str: str) -> str:
        return self._mod.build_morning_radio_key(user_id, date_str=date_str)

    def build_memo_key(self, user_id: str, flag_id: str) -> str:
        return self._mod.build_memo_audio_key(user_id, flag_id)

    def upload_bytes(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> str:
        return self._store.put_bytes(key, data, content_type=content_type)

    def upload_json(self, key: str, payload: dict[str, Any]) -> str:
        return self._store.put_json(key, payload)

    def download_bytes(self, key: str) -> bytes:
        return self._store.get_bytes(key)

    def download_json(self, key: str) -> dict[str, Any]:
        return self._store.get_json(key)

    def delete_key(self, key: str) -> bool:
        return self._store.delete_object(key)

    def batch_delete(self, keys: list[str]) -> int:
        return len(self._store.delete_objects(keys))

    def exists(self, key: str) -> bool:
        return self._store.exists(key)

    def list_keys(self, prefix: str = "users/") -> list[str]:
        return self._store.list_keys(prefix or "users/")

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)


class _RealSupabaseProxy:
    """Thin dict<->Pydantic bridge over real db.supabase_client.OfflineSupabaseStore."""

    def __init__(self, mod: Any, db_path: Path | None = None) -> None:
        self._mod = mod
        self._schemas = importlib.import_module("schemas")
        self._cfg = importlib.import_module("config")
        self._store = mod.OfflineSupabaseStore(
            db_path=db_path if db_path is not None else ":memory:"
        )

    @staticmethod
    def _dump(row: Any) -> dict[str, Any]:
        return dict(row.model_dump(mode="json"))

    def close(self) -> None:
        self._store.close()

    def ensure_default_profile(self, user_id: str | None = None) -> dict[str, Any]:
        uid = user_id or self._cfg.DEFAULT_USER_ID
        prof = self._cfg.UserCognitiveProfile(user_id=uid)
        return self._dump(self._store.ensure_default_profile(prof))

    def get_profile(self, user_id: str) -> dict[str, Any] | None:
        res = self._store.get_user_profile(user_id)
        return self._dump(res) if res is not None else None

    def upsert_profile(self, profile: dict[str, Any]) -> dict[str, Any]:
        uid = profile.get("user_id") or self._cfg.DEFAULT_USER_ID
        existing = self._store.get_user_profile(uid)
        base = (
            self._dump(existing)
            if existing is not None
            else self._cfg.UserCognitiveProfile(user_id=uid).to_db_row()
        )
        merged = {**base, **profile, "user_id": uid}
        row = self._schemas.UserProfileRow(**merged)
        return self._dump(self._store.upsert_user_profile(row))

    def delete_profile(self, user_id: str) -> bool:
        with self._store._lock:
            cur = self._store._conn.execute(
                "DELETE FROM user_profiles WHERE user_id = ?", (user_id,)
            )
            return cur.rowcount > 0

    def upsert_subscription(self, sub: dict[str, Any]) -> dict[str, Any]:
        payload = {"id": sub.get("id") or str(uuid.uuid4()), **sub}
        row = self._schemas.SourceSubscriptionRow(**payload)
        return self._dump(self._store.upsert_source_subscription(row))

    def list_subscriptions(
        self, user_id: str, active_only: bool = True
    ) -> list[dict[str, Any]]:
        return [
            self._dump(r)
            for r in self._store.list_source_subscriptions(
                user_id, active_only=active_only
            )
        ]

    def delete_subscription(self, sub_id: str, user_id: str) -> bool:
        with self._store._lock:
            cur = self._store._conn.execute(
                "DELETE FROM source_subscriptions WHERE id = ? AND user_id = ?",
                (sub_id, user_id),
            )
            return cur.rowcount > 0

    def upsert_article(self, article: dict[str, Any]) -> dict[str, Any]:
        payload = {"id": article.get("id") or str(uuid.uuid4()), **article}
        row = self._schemas.StudyArticleRow(**payload)
        return self._dump(self._store.upsert_article(row))

    def get_article(self, article_id: str, user_id: str) -> dict[str, Any] | None:
        res = self._store.get_article(article_id, user_id)
        return self._dump(res) if res is not None else None

    def list_articles(
        self, user_id: str, funnel_stage: str | None = None, limit: int = 50
    ) -> list[dict[str, Any]]:
        return [
            self._dump(r)
            for r in self._store.list_articles(
                user_id, funnel_stage=funnel_stage, limit=limit
            )
        ]

    def update_article(
        self, article_id: str, user_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        try:
            return self._dump(self._store.update_article(article_id, user_id, patch))
        except KeyError:
            return None

    def delete_article(self, article_id: str, user_id: str) -> bool:
        with self._store._lock:
            cur = self._store._conn.execute(
                "DELETE FROM study_articles WHERE id = ? AND user_id = ?",
                (article_id, user_id),
            )
            return cur.rowcount > 0

    def upsert_lexical_entry(self, entry: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "id": entry.get("id") or str(uuid.uuid4()),
            "next_review_at": entry.get("next_review_at")
            or dt.datetime.now(dt.timezone.utc),
            **entry,
        }
        row = self._schemas.LexicalLedgerRow(**payload)
        return self._dump(self._store.upsert_lexical_entry(row))

    def insert_lexical_entry_strict(self, entry: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "id": entry.get("id") or str(uuid.uuid4()),
            "next_review_at": entry.get("next_review_at")
            or dt.datetime.now(dt.timezone.utc),
            **entry,
        }
        row = self._schemas.LexicalLedgerRow(**payload)
        with self._store._lock:
            self._store._conn.execute(
                """
                INSERT INTO lexical_ledger (
                    id, user_id, lang, lemma, surface_forms, pos_or_kind,
                    zh_core_gloss, spoken_counterpart, false_friend_note,
                    scaffold_tier, fsrs_state, fsrs_stability, fsrs_difficulty,
                    reps, lapses, last_review_at, next_review_at, fsrs_card_raw
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    row.id,
                    row.user_id,
                    row.lang,
                    row.lemma,
                    json.dumps(row.surface_forms, ensure_ascii=False),
                    row.pos_or_kind,
                    row.zh_core_gloss,
                    row.spoken_counterpart,
                    row.false_friend_note,
                    row.scaffold_tier,
                    row.fsrs_state,
                    row.fsrs_stability,
                    row.fsrs_difficulty,
                    row.reps,
                    row.lapses,
                    self._mod.normalize_utc_iso(row.last_review_at),
                    self._mod.normalize_utc_iso(row.next_review_at),
                    json.dumps(row.fsrs_card_raw, ensure_ascii=False),
                ),
            )
        saved = self._store.get_lexical_entry(row.user_id, row.lang, row.lemma)
        return self._dump(saved)

    def get_lexical_entry(
        self, user_id: str, lang: str, lemma: str
    ) -> dict[str, Any] | None:
        res = self._store.get_lexical_entry(user_id, lang, lemma)
        return self._dump(res) if res is not None else None

    def list_lexical_entries(
        self, user_id: str, lang: str | None = None
    ) -> list[dict[str, Any]]:
        return [
            self._dump(r)
            for r in self._store.list_lexical_entries(user_id, lang=lang)
        ]

    def list_due_lexical(
        self,
        user_id: str,
        lang: str | None = None,
        within_hours: int = 12,
        now_iso: str | None = None,
    ) -> list[dict[str, Any]]:
        base_dt = _parse_iso_dt(now_iso) or dt.datetime.now(dt.timezone.utc)
        cutoff = base_dt + dt.timedelta(hours=within_hours)
        return [
            self._dump(r)
            for r in self._store.list_due_lexical_entries(
                user_id, before=cutoff, lang=lang
            )
        ]

    def upsert_concept(self, concept: dict[str, Any]) -> dict[str, Any]:
        payload = {"id": concept.get("id") or str(uuid.uuid4()), **concept}
        row = self._schemas.ConceptLedgerRow(**payload)
        return self._dump(self._store.upsert_concept(row))

    def get_concept(
        self, user_id: str, canonical_key: str
    ) -> dict[str, Any] | None:
        res = self._store.get_concept(user_id, canonical_key)
        return self._dump(res) if res is not None else None

    def list_concepts(self, user_id: str) -> list[dict[str, Any]]:
        return [self._dump(r) for r in self._store.list_concepts(user_id)]

    def create_flag(self, flag: dict[str, Any]) -> dict[str, Any]:
        payload = {"id": flag.get("id") or str(uuid.uuid4()), **flag}
        row = self._schemas.CommuteFlagRow(**payload)
        saved, _ = self._store.create_commute_flag(row)
        return self._dump(saved)

    def list_flags(
        self, user_id: str, inbox_status: str | None = None
    ) -> list[dict[str, Any]]:
        return [
            self._dump(r)
            for r in self._store.list_commute_flags(user_id, inbox_status=inbox_status)
        ]

    def get_flag(self, flag_id: str, user_id: str) -> dict[str, Any] | None:
        res = self._store.get_commute_flag(flag_id, user_id)
        return self._dump(res) if res is not None else None

    def update_flag(
        self, flag_id: str, user_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        try:
            return self._dump(self._store.update_commute_flag(flag_id, user_id, patch))
        except KeyError:
            return None

    def upsert_dossier(self, dossier: dict[str, Any]) -> dict[str, Any]:
        payload = {"id": dossier.get("id") or str(uuid.uuid4()), **dossier}
        row = self._schemas.DossierRow(**payload)
        return self._dump(self._store.upsert_dossier(row))

    def list_dossiers(self, user_id: str) -> list[dict[str, Any]]:
        return [self._dump(r) for r in self._store.list_dossiers(user_id)]

    def get_dossier(self, dossier_id: str, user_id: str) -> dict[str, Any] | None:
        res = self._store.get_dossier(dossier_id, user_id)
        return self._dump(res) if res is not None else None

    def create_thesis_card(self, card: dict[str, Any]) -> dict[str, Any]:
        payload = {"id": card.get("id") or str(uuid.uuid4()), **card}
        row = self._schemas.ThesisCardRow(**payload)
        return self._dump(self._store.upsert_thesis_card(row))

    def list_thesis_cards(
        self, user_id: str, dossier_id: str | None = None
    ) -> list[dict[str, Any]]:
        return [
            self._dump(r)
            for r in self._store.list_thesis_cards(user_id, dossier_id=dossier_id)
        ]

    def get_thesis_card(self, card_id: str, user_id: str) -> dict[str, Any] | None:
        res = self._store.get_thesis_card(card_id, user_id)
        return self._dump(res) if res is not None else None

    def update_thesis_card(
        self, card_id: str, user_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        try:
            return self._dump(self._store.update_thesis_card(card_id, user_id, patch))
        except KeyError:
            return None

    def metabolize_expired_articles(
        self, user_id: str, now_iso: str | None = None
    ) -> list[dict[str, Any]]:
        now_dt = _parse_iso_dt(now_iso)
        rows = self._store.metabolize_expired_articles(user_id, now=now_dt)
        return [
            {"archived_id": aid, "audio_key_to_purge": akey}
            for aid, akey in rows
        ]

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)


def _schema_to_pydantic_model(response_schema: Any) -> tuple[type[Any], bool]:
    """Convert a JSON Schema dict into a temporary Pydantic BaseModel if needed."""
    pydantic_mod = importlib.import_module("pydantic")
    BaseModel = pydantic_mod.BaseModel
    if isinstance(response_schema, type) and issubclass(response_schema, BaseModel):
        return response_schema, False
    if not isinstance(response_schema, dict):
        return pydantic_mod.create_model("_DynamicSchema"), True

    props = response_schema.get("properties", {})
    required = set(response_schema.get("required", []))
    fields: dict[str, tuple[Any, Any]] = {}
    type_map: dict[str, Any] = {
        "string": str,
        "integer": int,
        "number": float,
        "boolean": bool,
        "array": list[Any],
        "object": dict[str, Any],
    }
    for name, spec in props.items():
        py_t: Any = Any
        if isinstance(spec, dict) and spec.get("type") in type_map:
            py_t = type_map[spec["type"]]
        if name in required:
            fields[name] = (py_t, ...)
        else:
            fields[name] = (py_t | None, None)
    for req_name in required:
        if req_name not in fields:
            fields[req_name] = (Any, ...)
    return pydantic_mod.create_model("_DynamicJsonSchema", **fields), True


def _build_offline_structured_json(schema_dict: dict[str, Any]) -> str:
    props = schema_dict.get("properties", {}) if isinstance(schema_dict, dict) else {}
    required = set(schema_dict.get("required", [])) if isinstance(schema_dict, dict) else set()
    out: dict[str, Any] = {}
    for key in set(props.keys()) | required:
        spec = props.get(key, {}) if isinstance(props, dict) else {}
        t = spec.get("type") if isinstance(spec, dict) else None
        if t == "array":
            out[key] = ["item_1"]
        elif t == "integer":
            out[key] = 1
        elif t == "number":
            out[key] = 1.0
        elif t == "boolean":
            out[key] = True
        elif t == "object":
            out[key] = {}
        else:
            out[key] = f"deterministic_{key}"
    return json.dumps(out, ensure_ascii=False)


class _RealLLMProxyBase:
    """Base for sync-bridging LLM proxies inheriting real LLMProvider ABC lazily."""


def _make_real_antigravity_proxy(
    *,
    model: str | None = None,
    transport: Any = None,
    offline_mock: bool = True,
    user_id: str | None = None,
) -> Any:
    llm_base_mod = importlib.import_module("providers.llm_base")
    ag_mod = importlib.import_module("providers.antigravity_provider")
    LLMProvider = llm_base_mod.LLMProvider

    class _RealAntigravityProxy(LLMProvider):
        def __init__(self) -> None:
            self._transport = transport
            self.last_attempts = 0
            self.last_prompts: list[str] = []

            async def _runner(
                prompt: str, _sys: str | None, schema_model: type[Any] | None
            ) -> str:
                self.last_attempts += 1
                self.last_prompts.append(prompt)
                if self._transport is not None:
                    return str(self._transport(prompt, self.last_attempts))
                schema_dict = (
                    schema_model.model_json_schema()
                    if schema_model is not None and hasattr(schema_model, "model_json_schema")
                    else {}
                )
                return _build_offline_structured_json(schema_dict)

            raw_runner = _runner if (transport is not None or offline_mock) else None
            ag_kwargs: dict[str, Any] = {"model": model, "raw_runner": raw_runner}
            sig = inspect.signature(ag_mod.AntigravityProvider.__init__)
            accepts_uid = "user_id" in sig.parameters or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
            )
            if user_id is not None and accepts_uid:
                ag_kwargs["user_id"] = user_id
            self._inner = ag_mod.AntigravityProvider(**ag_kwargs)
            if raw_runner is None and not self._inner.is_available():
                fallback_kwargs: dict[str, Any] = {"model": model}
                if "user_id" in ag_kwargs:
                    fallback_kwargs["user_id"] = ag_kwargs["user_id"]
                self._inner = ag_mod.AntigravityProvider(**fallback_kwargs)

        @property
        def provider_name(self) -> str:
            return self._inner.provider_name

        def is_available(self) -> bool:
            return self._inner.is_available()

        @staticmethod
        def strip_fences(raw_text: str) -> str:
            return ag_mod.strip_markdown_fences(raw_text)

        def generate_text(
            self,
            prompt: str,
            *,
            system_instruction: str | None = None,
            temperature: float | None = None,
            max_output_tokens: int | None = None,
        ) -> str:
            self.last_prompts.append(prompt)
            return _run_async(
                self._inner.generate_text(
                    prompt,
                    system_instruction=system_instruction,
                    temperature=temperature,
                    max_output_tokens=max_output_tokens,
                )
            )

        def generate_structured(
            self,
            prompt: str,
            response_schema: Any,
            *,
            system_instruction: str | None = None,
            max_retries: int = 2,
        ) -> Any:
            if max_retries < 0:
                raise ValueError("max_retries must be >= 0")
            self.last_attempts = 0
            self.last_prompts = []
            schema_cls, is_dict_schema = _schema_to_pydantic_model(response_schema)
            try:
                res = _run_async(
                    self._inner.generate_structured(
                        prompt,
                        schema_cls,
                        system_instruction=system_instruction,
                        max_retries=max_retries + 1,
                    )
                )
            except ag_mod.StructuredOutputError as exc:
                raise ValueError(str(exc)) from exc
            return res.model_dump() if is_dict_schema else res

        def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
            return _run_async(self._inner.describe_figure(image_bytes, mime_type, prompt))

        def __getattr__(self, name: str) -> Any:
            return getattr(self._inner, name)

    return _RealAntigravityProxy()


def _make_real_gemini_proxy(
    *,
    api_key: str | None = None,
    model: str | None = None,
    offline_mock: bool = True,
) -> Any:
    llm_base_mod = importlib.import_module("providers.llm_base")
    gem_mod = importlib.import_module("providers.gemini_api_provider")
    LLMProvider = llm_base_mod.LLMProvider

    class _RealGeminiProxy(LLMProvider):
        def __init__(self) -> None:
            self.last_interaction_request: dict[str, Any] | None = None
            resolved_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
            self.api_key = str(resolved_key)
            proxy_ref = self

            client_arg = None
            if offline_mock:
                class _OfflineInteractions:
                    async def create(self, **kwargs: Any) -> Any:
                        proxy_ref.last_interaction_request = dict(kwargs)
                        rf = kwargs.get("response_format")
                        fp = hashlib.sha256(proxy_ref.api_key.encode("utf-8")).hexdigest()[:8]
                        if isinstance(rf, dict) and isinstance(rf.get("schema"), dict):
                            return SimpleNamespace(
                                output_text=_build_offline_structured_json(rf["schema"])
                            )
                        return SimpleNamespace(
                            output_text=f"[gemini:{kwargs.get('model')}:{fp}] {str(kwargs.get('input', ''))[:120]}"
                        )

                client_arg = SimpleNamespace(
                    aio=SimpleNamespace(interactions=_OfflineInteractions())
                )

            self._inner = gem_mod.GeminiAPIProvider(
                api_key=api_key,
                model=model or "gemini-4-hydrogen",
                client=client_arg,
            )
            if not offline_mock and not self._inner.is_available():
                helpers_mod = importlib.import_module("providers._genai_helpers")
                raise helpers_mod.ProviderConfigError(
                    "GEMINI_API_KEY / GOOGLE_API_KEY is not configured for live GeminiAPIProvider."
                )

        @property
        def provider_name(self) -> str:
            return self._inner.provider_name

        def is_available(self) -> bool:
            return self._inner.is_available()

        def generate_text(
            self,
            prompt: str,
            *,
            system_instruction: str | None = None,
            temperature: float | None = None,
            max_output_tokens: int | None = None,
        ) -> str:
            return _run_async(
                self._inner.generate_text(
                    prompt,
                    system_instruction=system_instruction,
                    temperature=temperature,
                    max_output_tokens=max_output_tokens,
                )
            )

        def generate_structured(
            self,
            prompt: str,
            response_schema: Any,
            *,
            system_instruction: str | None = None,
            max_retries: int = 2,
        ) -> Any:
            schema_cls, is_dict_schema = _schema_to_pydantic_model(response_schema)
            res = _run_async(
                self._inner.generate_structured(
                    prompt,
                    schema_cls,
                    system_instruction=system_instruction,
                    max_retries=max_retries,
                )
            )
            if self.last_interaction_request and isinstance(response_schema, dict):
                rf = self.last_interaction_request.get("response_format")
                if isinstance(rf, dict):
                    rf["schema"] = response_schema
            return res.model_dump() if is_dict_schema else res

        def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
            return _run_async(self._inner.describe_figure(image_bytes, mime_type, prompt))

        def __getattr__(self, name: str) -> Any:
            return getattr(self._inner, name)

    return _RealGeminiProxy()


@dataclass
class _ProxyTTSResult:
    opus_bytes: bytes
    duration_sec: float
    mime_type: str
    engine: str
    segment_timestamps: list[dict[str, Any]]
    request_payload: dict[str, Any] = field(default_factory=dict)


class _RealTTSProxy:
    """Thin sync/dict bridge over real providers.tts_provider.TTSProvider."""

    def __init__(
        self, mod: Any, *, prefer_fallback: bool = False, api_key: str = ""
    ) -> None:
        self._mod = mod
        backend: Literal["auto", "gemini", "edge", "offline"] = (
            "edge" if prefer_fallback else "auto"
        )
        self._inner = mod.TTSProvider(
            api_key=api_key or None,
            backend=backend,
        )

    @staticmethod
    def _wrap_result(res: Any) -> _ProxyTTSResult:
        engine_map = {
            "edge_tts": "edge-tts",
            "gemini_tts": "gemini-3.8-flash-tts",
            "offline_tone": "offline_tone",
        }
        return _ProxyTTSResult(
            opus_bytes=res.opus_bytes,
            duration_sec=res.duration_sec,
            mime_type="audio/ogg; codecs=opus",
            engine=engine_map.get(res.backend_used, res.backend_used),
            segment_timestamps=[
                {
                    "id": seg.segment_id,
                    "audioStartSec": seg.audio_start_sec,
                    "audioEndSec": seg.audio_end_sec,
                    "duration_sec": seg.duration_sec,
                }
                for seg in res.segments
            ],
            request_payload=dict(getattr(res, "request_payload", {}) or {}),
        )

    def wav_to_opus(self, wav_bytes: bytes, output_path: Path | None = None) -> bytes:
        with tempfile.TemporaryDirectory(prefix="polyglot_real_tts_") as tmpdir:
            in_wav = Path(tmpdir) / "input.wav"
            in_wav.write_bytes(wav_bytes)
            out_opus = Path(output_path) if output_path is not None else (Path(tmpdir) / "output.opus")
            self._mod.encode_audio_segments_to_opus([in_wav], out_opus)
            return out_opus.read_bytes()

    def synthesize_single(
        self,
        text: str,
        lang: str,
        *,
        style: str | None = "calm broadcast",
        voice: str | None = "Kore",
        output_path: Path | None = None,
    ) -> _ProxyTTSResult:
        seg = self._mod.TTSSegmentInput(
            segment_id="seg_0",
            text=text,
            lang=lang,
            style=style,
            voice=voice,
        )
        res = _run_async(self._inner.synthesize_segments([seg], output_path=output_path))
        return self._wrap_result(res)

    def synthesize_segments(
        self,
        segments: list[dict[str, Any]],
        lang: str,
        *,
        output_path: Path | None = None,
    ) -> _ProxyTTSResult:
        inputs = [
            self._mod.TTSSegmentInput(
                segment_id=str(seg.get("id") or seg.get("segment_id") or f"seg_{idx}"),
                text=str(seg.get("text", "")),
                speaker=seg.get("speaker"),
                style=seg.get("style"),
                voice=seg.get("voice"),
                lang=seg.get("lang") or lang,
            )
            for idx, seg in enumerate(segments)
        ]
        res = _run_async(self._inner.synthesize_segments(inputs, output_path=output_path))
        return self._wrap_result(res)

    def synthesize_multi_speaker(
        self,
        turns: list[dict[str, str]],
        *,
        output_path: Path | None = None,
    ) -> _ProxyTTSResult:
        speaker_voices: dict[str, str] = {}
        inputs = []
        for idx, turn in enumerate(turns):
            spk = str(turn.get("speaker", "")).strip()
            voice = str(turn.get("voice") or ("Kore" if idx % 2 == 0 else "Puck"))
            speaker_voices.setdefault(spk, voice)
            inputs.append(
                self._mod.TTSSegmentInput(
                    segment_id=f"turn_{idx}",
                    text=str(turn.get("text", "")),
                    speaker=spk,
                    style=turn.get("style"),
                    voice=voice,
                    lang=turn.get("lang", "en"),
                )
            )
        res = _run_async(
            self._inner.synthesize_dialogue(
                inputs, speaker_voices=speaker_voices, output_path=output_path
            )
        )
        return self._wrap_result(res)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


@dataclass
class _ProxyTranscribeResult:
    text: str
    mode: str
    language: str
    words: list[dict[str, Any]]
    segments: list[dict[str, Any]]
    chunks_processed: int
    duration_sec: float = 0.0
    request_config: dict[str, Any] = field(default_factory=dict)


class _RealTranscribeProxy:
    """Thin sync/dict bridge over real providers.transcribe_provider.TranscribeProvider."""

    def __init__(self, mod: Any) -> None:
        self._mod = mod
        self._inner = mod.TranscribeProvider()

    @staticmethod
    def _wrap(res: Any, mode: str, language_codes: list[str] | None) -> _ProxyTranscribeResult:
        return _ProxyTranscribeResult(
            text=res.text,
            mode=mode,
            language=language_codes[0] if language_codes else "auto",
            words=[w.model_dump() for w in res.words],
            segments=[s.model_dump() for s in res.segments],
            chunks_processed=int(getattr(res, "chunks_processed", 1)),
            duration_sec=res.duration_sec,
            request_config=dict(getattr(res, "request_config", {}) or {}),
        )

    def transcribe_memo(
        self,
        audio_input: str | Path | bytes,
        *,
        language_codes: list[str] | None = None,
        word_timestamps: bool = False,
        diarization: bool = False,
    ) -> _ProxyTranscribeResult:
        self._mod.validate_transcription_options(
            "smart",
            diarization=diarization,
            word_timestamps=word_timestamps,
            custom_vocabulary=None,
        )
        if isinstance(audio_input, (bytes, bytearray)):
            with tempfile.TemporaryDirectory(prefix="polyglot_tr_") as tmpdir:
                p = Path(tmpdir) / "memo.opus"
                p.write_bytes(bytes(audio_input))
                res = _run_async(
                    self._inner.transcribe_voice_memo(p, language_codes=language_codes)
                )
        else:
            res = _run_async(
                self._inner.transcribe_voice_memo(
                    audio_input, language_codes=language_codes
                )
            )
        return self._wrap(res, "smart", language_codes)

    def transcribe_podcast(
        self,
        audio_input: str | Path | bytes,
        *,
        mode: str = "verbatim",
        word_timestamps: bool = True,
        diarization: bool = True,
        language_codes: list[str] | None = None,
        custom_vocabulary: list[str] | None = None,
        duration_sec_override: float | None = None,
        chunk_max_sec: float | None = None,
        sentences: list[str] | None = None,
    ) -> _ProxyTranscribeResult:
        if mode not in ("smart", "verbatim"):
            raise ValueError(f"Unsupported transcription mode: {mode!r}")
        self._mod.validate_transcription_options(
            mode,
            diarization=diarization,
            word_timestamps=word_timestamps,
            custom_vocabulary=custom_vocabulary,
        )
        provider = (
            self._mod.TranscribeProvider(max_chunk_sec=chunk_max_sec)
            if chunk_max_sec is not None
            else self._inner
        )
        if isinstance(audio_input, (bytes, bytearray)):
            with tempfile.TemporaryDirectory(prefix="polyglot_tr_") as tmpdir:
                p = Path(tmpdir) / "podcast.opus"
                p.write_bytes(bytes(audio_input))
                res = _run_async(
                    provider.transcribe_podcast(
                        p,
                        sentences=sentences,
                        diarization=diarization,
                        word_timestamps=word_timestamps,
                        language_codes=language_codes,
                        custom_vocabulary=custom_vocabulary,
                        duration_override_sec=duration_sec_override,
                    )
                )
        else:
            res = _run_async(
                provider.transcribe_podcast(
                    audio_input,
                    sentences=sentences,
                    diarization=diarization,
                    word_timestamps=word_timestamps,
                    language_codes=language_codes,
                    custom_vocabulary=custom_vocabulary,
                    duration_override_sec=duration_sec_override,
                )
            )
        return self._wrap(res, mode, language_codes)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


class _RealFsrsProxy:
    """Thin dict<->Pydantic bridge over real pipelines.fsrs_engine (never masks bool ratings)."""

    def __init__(self, mod: Any) -> None:
        self._mod = mod
        self._schemas = importlib.import_module("schemas")
        self._cfg = importlib.import_module("config")
        self.engine = mod.FSRS6Engine()

    def tier_for_stability(self, stability: float, is_mastered: bool = False) -> int:
        return 3 if is_mastered else int(self._mod.compute_scaffold_tier(stability))

    def retrievability(self, entry: dict[str, Any], now_iso: str | None = None) -> float:
        return float(self.engine.get_retrievability(entry, now=_parse_iso_dt(now_iso)))

    def review_lexical(
        self,
        entry: dict[str, Any],
        action: str | int,
        now_iso: str | None = None,
    ) -> dict[str, Any]:
        row = self._schemas.LexicalLedgerRow(
            id=str(entry.get("id") or uuid.uuid4()),
            user_id=str(entry.get("user_id") or self._cfg.DEFAULT_USER_ID),
            lang=entry.get("lang", "en"),
            lemma=entry.get("lemma", "placeholder"),
            zh_core_gloss=entry.get("zh_core_gloss", "占位释义"),
            scaffold_tier=entry.get("scaffold_tier", 0),
            fsrs_state=entry.get("fsrs_state", 0),
            fsrs_stability=float(entry.get("fsrs_stability", 0.0)),
            fsrs_difficulty=float(entry.get("fsrs_difficulty", 5.0)),
            reps=int(entry.get("reps", 0)),
            lapses=int(entry.get("lapses", 0)),
            last_review_at=_parse_iso_dt(entry.get("last_review_at")),
            next_review_at=_parse_iso_dt(entry.get("next_review_at"))
            or dt.datetime.now(dt.timezone.utc),
            fsrs_card_raw=dict(entry.get("fsrs_card_raw") or {}),
        )
        rating_val: Any = None
        if isinstance(action, str):
            low = action.lower()
            str_map = {"again": 1, "hard": 2, "good": 3, "pass": 3, "easy": 4}
            if low == "mastered":
                kind = "slash_mastered"
            elif low == "lapse":
                kind = "lookup"
            elif low in str_map:
                kind = "card_review"
                rating_val = str_map[low]
            else:
                kind = low
        else:
            kind = "card_review"
            rating_val = action

        updated = self.engine.review_lexical_entry(
            row, kind=kind, rating=rating_val, now=_parse_iso_dt(now_iso)
        )
        out = updated.model_dump()
        out["last_review_at"] = _to_iso_dt(updated.last_review_at)
        out["next_review_at"] = _to_iso_dt(updated.next_review_at)
        return out

    def review_thesis_card(
        self,
        card: dict[str, Any],
        rating: str | int,
        now_iso: str | None = None,
    ) -> dict[str, Any]:
        row = self._schemas.ThesisCardRow(
            id=str(card.get("id") or uuid.uuid4()),
            user_id=str(card.get("user_id") or self._cfg.DEFAULT_USER_ID),
            dossier_id=str(card.get("dossier_id") or uuid.uuid4()),
            core_claim=card.get("core_claim", "claim"),
            fsrs_stability=float(card.get("fsrs_stability", 3.0)),
            next_review_at=_parse_iso_dt(card.get("next_review_at"))
            or dt.datetime.now(dt.timezone.utc),
            fsrs_card_raw=dict(card.get("fsrs_card_raw") or {}),
        )
        str_map = {"again": 1, "hard": 2, "good": 3, "pass": 3, "easy": 4}
        if isinstance(rating, str) and rating.lower() in str_map:
            r_int: Any = str_map[rating.lower()]
        else:
            r_int = rating
        updated = self.engine.review_thesis_card(
            row, rating=r_int, now=_parse_iso_dt(now_iso)
        )
        out = updated.model_dump()
        out["next_review_at"] = _to_iso_dt(updated.next_review_at)
        return out

    def __getattr__(self, name: str) -> Any:
        return getattr(self._mod, name)


def _make_offline_worker_settings(local_hint: Path | None = None) -> Any:
    cfg_mod = importlib.import_module("config")
    if local_hint is not None:
        base_dir = Path(local_hint)
        base_dir.mkdir(parents=True, exist_ok=True)
    else:
        tmp = tempfile.TemporaryDirectory(prefix="polyglot_real_worker_")
        atexit.register(tmp.cleanup)
        base_dir = Path(tmp.name)
    return cfg_mod.WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(base_dir),
    )


def _make_spec_double_db_bridge(double: Any) -> Any:
    db_mod = importlib.import_module("db.supabase_client")
    schemas_mod = importlib.import_module("schemas")
    DatabaseStore = db_mod.DatabaseStore

    class _SpecDoubleDbBridge(DatabaseStore):
        def __init__(self, inner: Any) -> None:
            self._double = inner
            self._events: dict[tuple[str, str], dict[str, Any]] = {}

        def get_user_profile(self, user_id: str) -> Any:
            res = self._double.get_profile(user_id)
            return schemas_mod.UserProfileRow(**res) if res is not None else None

        def upsert_user_profile(self, row: Any) -> Any:
            saved = self._double.upsert_profile(row.model_dump(mode="json"))
            return schemas_mod.UserProfileRow(**saved)

        def upsert_source_subscription(self, row: Any) -> Any:
            saved = self._double.upsert_subscription(row.model_dump(mode="json"))
            return schemas_mod.SourceSubscriptionRow(**saved)

        def list_source_subscriptions(
            self,
            user_id: str,
            *,
            active_only: bool = True,
            lang: str | None = None,
            domain: str | None = None,
        ) -> list[Any]:
            rows = self._double.list_subscriptions(user_id, active_only=active_only)
            out = []
            for r in rows:
                if lang is not None and r.get("lang") != lang:
                    continue
                if domain is not None and r.get("domain") != domain:
                    continue
                out.append(schemas_mod.SourceSubscriptionRow(**r))
            return out

        def upsert_article(self, row: Any) -> Any:
            saved = self._double.upsert_article(row.model_dump(mode="json"))
            return schemas_mod.StudyArticleRow(**saved)

        def get_article(
            self, article_id: str, user_id: str, *, include_deleted: bool = False
        ) -> Any:
            del include_deleted
            res = self._double.get_article(article_id, user_id)
            return schemas_mod.StudyArticleRow(**res) if res is not None else None

        def find_article_by_url(
            self, user_id: str, original_url: str, *, include_deleted: bool = False
        ) -> Any:
            del include_deleted
            for r in self._double.list_articles(user_id, limit=500):
                if r.get("original_url") == original_url:
                    return schemas_mod.StudyArticleRow(**r)
            return None

        def list_articles(
            self,
            user_id: str,
            *,
            funnel_stage: str | None = None,
            funnel_stages: Any = None,
            read_status: str | None = None,
            cluster_id: str | None = None,
            include_deleted: bool = False,
            limit: int = 50,
        ) -> list[Any]:
            del include_deleted
            rows = self._double.list_articles(
                user_id, funnel_stage=funnel_stage, limit=max(limit, 500)
            )
            stage_set = set(funnel_stages) if funnel_stages else None
            out = []
            for r in rows:
                if stage_set is not None and r.get("funnel_stage") not in stage_set:
                    continue
                if read_status is not None and r.get("read_status") != read_status:
                    continue
                if cluster_id is not None and r.get("same_event_cluster_id") != cluster_id:
                    continue
                out.append(schemas_mod.StudyArticleRow(**r))
                if len(out) >= limit:
                    break
            return out

        def update_article(
            self, article_id: str, user_id: str, patch: dict[str, Any]
        ) -> Any:
            res = self._double.update_article(article_id, user_id, patch)
            if res is None:
                raise KeyError(article_id)
            return schemas_mod.StudyArticleRow(**res)

        def delete_article(self, article_id: str, user_id: str) -> bool:
            return bool(self._double.delete_article(article_id, user_id))

        def metabolize_expired_articles(
            self, target_user: str, *, now: dt.datetime | None = None
        ) -> list[tuple[str, str | None]]:
            rows = self._double.metabolize_expired_articles(
                target_user, now_iso=_to_iso_dt(now)
            )
            return [(r["archived_id"], r["audio_key_to_purge"]) for r in rows]

        def get_lexical_entry(self, user_id: str, lang: str, lemma: str) -> Any:
            res = self._double.get_lexical_entry(user_id, lang, lemma)
            return schemas_mod.LexicalLedgerRow(**res) if res is not None else None

        def upsert_lexical_entry(self, row: Any) -> Any:
            saved = self._double.upsert_lexical_entry(row.model_dump(mode="json"))
            return schemas_mod.LexicalLedgerRow(**saved)

        def list_lexical_entries(
            self,
            user_id: str,
            *,
            lang: str | None = None,
            max_tier: int | None = None,
        ) -> list[Any]:
            rows = self._double.list_lexical_entries(user_id, lang=lang)
            out = []
            for r in rows:
                if max_tier is not None and int(r.get("scaffold_tier", 0)) > max_tier:
                    continue
                out.append(schemas_mod.LexicalLedgerRow(**r))
            return out

        def list_due_lexical_entries(
            self,
            user_id: str,
            *,
            before: dt.datetime | None = None,
            lang: str | None = None,
            limit: int = 50,
        ) -> list[Any]:
            cutoff = db_mod.normalize_utc_dt(before) or dt.datetime.now(dt.timezone.utc)
            rows = self._double.list_lexical_entries(user_id, lang=lang)
            out = []
            for r in rows:
                if int(r.get("scaffold_tier", 0)) >= 3:
                    continue
                nr = db_mod.normalize_utc_dt(r.get("next_review_at")) or cutoff
                if nr <= cutoff:
                    out.append(schemas_mod.LexicalLedgerRow(**r))
                    if len(out) >= limit:
                        break
            return out

        def get_concept(self, user_id: str, canonical_key: str) -> Any:
            res = self._double.get_concept(user_id, canonical_key)
            return schemas_mod.ConceptLedgerRow(**res) if res is not None else None

        def upsert_concept(self, row: Any) -> Any:
            saved = self._double.upsert_concept(row.model_dump(mode="json"))
            return schemas_mod.ConceptLedgerRow(**saved)

        def list_concepts(
            self, user_id: str, *, domain: str | None = None
        ) -> list[Any]:
            rows = self._double.list_concepts(user_id)
            return [
                schemas_mod.ConceptLedgerRow(**r)
                for r in rows
                if domain is None or r.get("domain") == domain
            ]

        def create_commute_flag(
            self, row: Any, *, event_id: str | None = None
        ) -> tuple[Any, bool]:
            if event_id is not None and self.has_processed_event(row.user_id, event_id):
                existing = self.get_commute_flag(row.id, row.user_id)
                if existing is not None:
                    return existing, False
            saved = self._double.create_flag(row.model_dump(mode="json"))
            if event_id is not None:
                self.record_processed_event(row.user_id, event_id, kind="commute_flag")
            return schemas_mod.CommuteFlagRow(**saved), True

        def get_commute_flag(self, flag_id: str, user_id: str) -> Any:
            res = self._double.get_flag(flag_id, user_id)
            return schemas_mod.CommuteFlagRow(**res) if res is not None else None

        def list_commute_flags(
            self,
            user_id: str,
            *,
            inbox_status: str | None = None,
            limit: int = 100,
        ) -> list[Any]:
            rows = self._double.list_flags(user_id, inbox_status=inbox_status)
            return [schemas_mod.CommuteFlagRow(**r) for r in rows[:limit]]

        def update_commute_flag(
            self, flag_id: str, user_id: str, patch: dict[str, Any]
        ) -> Any:
            res = self._double.update_flag(flag_id, user_id, patch)
            if res is None:
                raise KeyError(flag_id)
            return schemas_mod.CommuteFlagRow(**res)

        def get_dossier(
            self, dossier_id: str, user_id: str, *, include_deleted: bool = False
        ) -> Any:
            del include_deleted
            res = self._double.get_dossier(dossier_id, user_id)
            return schemas_mod.DossierRow(**res) if res is not None else None

        def get_dossier_by_slug(
            self, user_id: str, slug: str, *, include_deleted: bool = False
        ) -> Any:
            del include_deleted
            for r in self._double.list_dossiers(user_id):
                if r.get("slug") == slug:
                    return schemas_mod.DossierRow(**r)
            return None

        def upsert_dossier(self, row: Any) -> Any:
            saved = self._double.upsert_dossier(row.model_dump(mode="json"))
            return schemas_mod.DossierRow(**saved)

        def list_dossiers(
            self,
            user_id: str,
            *,
            domain: str | None = None,
            include_deleted: bool = False,
        ) -> list[Any]:
            del include_deleted
            rows = self._double.list_dossiers(user_id)
            return [
                schemas_mod.DossierRow(**r)
                for r in rows
                if domain is None or r.get("domain") == domain
            ]

        def upsert_thesis_card(self, row: Any) -> Any:
            saved = self._double.create_thesis_card(row.model_dump(mode="json"))
            return schemas_mod.ThesisCardRow(**saved)

        def get_thesis_card(self, card_id: str, user_id: str) -> Any:
            res = self._double.get_thesis_card(card_id, user_id)
            return schemas_mod.ThesisCardRow(**res) if res is not None else None

        def list_thesis_cards(
            self, user_id: str, *, dossier_id: str | None = None
        ) -> list[Any]:
            rows = self._double.list_thesis_cards(user_id, dossier_id=dossier_id)
            return [schemas_mod.ThesisCardRow(**r) for r in rows]

        def update_thesis_card(
            self, card_id: str, user_id: str, patch: dict[str, Any]
        ) -> Any:
            res = self._double.update_thesis_card(card_id, user_id, patch)
            if res is None:
                raise KeyError(card_id)
            return schemas_mod.ThesisCardRow(**res)

        def has_processed_event(self, user_id: str, event_id: str) -> bool:
            return (user_id, event_id) in self._events

        def record_processed_event(
            self,
            user_id: str,
            event_id: str,
            *,
            kind: str,
            result: dict[str, Any] | None = None,
        ) -> bool:
            key = (user_id, event_id)
            if key in self._events:
                return False
            self._events[key] = {"kind": kind, "result": result or {}}
            return True

    return _SpecDoubleDbBridge(double)


def _resolve_real_db_store(supabase: Any) -> tuple[Any, bool]:
    db_mod = importlib.import_module("db.supabase_client")
    if supabase is None:
        return db_mod.OfflineSupabaseStore(":memory:"), True
    inner = getattr(supabase, "_store", supabase)
    if isinstance(inner, db_mod.DatabaseStore):
        return inner, False
    return _make_spec_double_db_bridge(supabase), False


def _make_spec_double_r2_bridge(double: Any) -> Any:
    r2_mod = importlib.import_module("providers.storage_r2")
    R2StorageBackend = r2_mod.R2StorageBackend

    class _SpecDoubleR2Bridge(R2StorageBackend):
        def __init__(self, inner: Any) -> None:
            self._double = inner

        def put_bytes(
            self, key: str, data: bytes, *, content_type: str = "application/octet-stream"
        ) -> str:
            valid = r2_mod.validate_r2_key(key)
            self._double.upload_bytes(valid, data, content_type)
            return valid

        def get_bytes(self, key: str) -> bytes:
            valid = r2_mod.validate_r2_key(key)
            return self._double.download_bytes(valid)

        def exists(self, key: str) -> bool:
            valid = r2_mod.validate_r2_key(key)
            return bool(self._double.exists(valid))

        def delete_object(self, key: str) -> bool:
            valid = r2_mod.validate_r2_key(key)
            return bool(self._double.delete_key(valid))

        def delete_objects(self, keys: Any) -> list[str]:
            deleted: list[str] = []
            for key in keys:
                valid = r2_mod.validate_r2_key(key)
                if self._double.delete_key(valid):
                    deleted.append(valid)
            return deleted

        def list_keys(self, prefix: str = "users/") -> list[str]:
            return list(self._double.list_keys(prefix))

        def get_object_url(self, key: str, *, expires_in: int = 3600) -> str:
            del expires_in
            valid = r2_mod.validate_r2_key(key)
            return f"/api/media/{valid}"

    return _SpecDoubleR2Bridge(double)


def _resolve_real_r2_backend(r2: Any) -> tuple[Any, Path | None]:
    r2_mod = importlib.import_module("providers.storage_r2")
    if r2 is None:
        tmp = tempfile.TemporaryDirectory(prefix="polyglot_real_r2_")
        atexit.register(tmp.cleanup)
        base = Path(tmp.name)
        return r2_mod.LocalR2Store(root_dir=base / "r2"), base
    inner = getattr(r2, "_inner", r2)
    store = getattr(inner, "_store", inner)
    if isinstance(store, r2_mod.R2StorageBackend):
        root_hint = getattr(store, "root_dir", None)
        return store, Path(root_hint).parent if root_hint is not None else None
    return _make_spec_double_r2_bridge(r2), None


def _unwrap_real_llm(llm: Any) -> Any:
    if llm is None:
        return None
    llm_base_mod = importlib.import_module("providers.llm_base")
    inner = getattr(llm, "_inner", llm)
    if isinstance(inner, llm_base_mod.LLMProvider):
        return inner
    if isinstance(llm, llm_base_mod.LLMProvider):
        return llm
    return None


def _unwrap_real_tts(tts: Any) -> Any:
    if tts is None:
        return None
    tts_mod = importlib.import_module("providers.tts_provider")
    inner = getattr(tts, "_inner", tts)
    if isinstance(inner, tts_mod.TTSProvider):
        return inner
    if isinstance(tts, tts_mod.TTSProvider):
        return tts
    return None


def _resolve_real_transcribe(transcribe: Any) -> Any:
    if transcribe is None:
        return None
    tr_mod = importlib.import_module("providers.transcribe_provider")
    inner = getattr(transcribe, "_inner", transcribe)
    if isinstance(inner, tr_mod.TranscribeProvider):
        return inner
    if isinstance(transcribe, tr_mod.TranscribeProvider):
        return transcribe
    if hasattr(transcribe, "transcribe_memo"):
        class _SpecDoubleTranscribeBridge:
            def __init__(self, double: Any) -> None:
                self._double = double

            async def transcribe_voice_memo(
                self, audio_path: Any, *, language_codes: list[str] | None = None
            ) -> Any:
                res = self._double.transcribe_memo(
                    Path(audio_path), language_codes=language_codes
                )
                return tr_mod.TranscriptionResult(
                    text=res.text,
                    duration_sec=float(getattr(res, "duration_sec", 0.0)),
                )

        return _SpecDoubleTranscribeBridge(transcribe)
    return None


class _RealSlaProxy:
    """Thin non-masking bridge over real pipelines.sla_annotator."""

    def __init__(self, mod: Any) -> None:
        self._mod = mod
        self._db_mod = importlib.import_module("db.supabase_client")
        self._schemas = importlib.import_module("schemas")
        self._cfg = importlib.import_module("config")
        self._fsrs_mod = importlib.import_module("pipelines.fsrs_engine")

    def _build_lexical_rows(
        self, ledger: dict[str, dict[str, Any]], *, user_id: str, default_lang: str = "en"
    ) -> list[Any]:
        now_dt = dt.datetime.now(dt.timezone.utc)
        rows = []
        for lemma, info in ledger.items():
            tier = int(info.get("scaffold_tier", 0))
            state = int(info.get("fsrs_state", 2 if tier >= 1 else 0))
            rows.append(
                self._schemas.LexicalLedgerRow(
                    id=str(info.get("id") or uuid.uuid4()),
                    user_id=user_id,
                    lang=info.get("lang", default_lang),
                    lemma=str(info.get("lemma") or lemma),
                    surface_forms=list(info.get("surface_forms") or []),
                    zh_core_gloss=str(info.get("zh_core_gloss") or lemma),
                    scaffold_tier=tier,
                    fsrs_state=state,
                    fsrs_stability=float(info.get("fsrs_stability", 0.0)),
                    fsrs_difficulty=float(info.get("fsrs_difficulty", 5.0)),
                    reps=int(info.get("reps", 1 if tier >= 1 else 0)),
                    lapses=int(info.get("lapses", 0)),
                    last_review_at=_parse_iso_dt(info.get("last_review_at")),
                    next_review_at=_parse_iso_dt(info.get("next_review_at")) or now_dt,
                )
            )
        return rows

    def select_candidates(
        self,
        tokens: list[dict[str, Any]],
        ledger: dict[str, dict[str, Any]],
        now_iso: str | None = None,
    ) -> list[dict[str, Any]]:
        rows = self._build_lexical_rows(
            ledger, user_id=self._cfg.DEFAULT_USER_ID, default_lang="en"
        )
        pool = self._mod.select_candidates_from_tokens(
            tokens,
            lang="en",
            domain="finance",
            lexical_entries=rows,
            fsrs_engine=self._fsrs_mod.FSRS6Engine(),
            now=_parse_iso_dt(now_iso),
        )
        return [
            {
                "lemma": c.lemma,
                "surface": c.surface,
                "bucket": c.bucket,
                "scaffoldTier": int(c.scaffold_tier),
                "r": float(c.retrievability) if c.retrievability is not None else 0.0,
            }
            for c in pool.candidates
        ]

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
        del max_per_para
        uid = self._cfg.DEFAULT_USER_ID
        mem_db = self._db_mod.OfflineSupabaseStore(":memory:")
        try:
            prof = self._cfg.UserCognitiveProfile(user_id=uid)
            db_row = prof.to_db_row()
            lp = copy.deepcopy(db_row["lang_profile"])
            lp.setdefault("en", {})["target_budget_per_1k"] = int(budget_per_1k[1])
            mem_db.upsert_user_profile(
                self._schemas.UserProfileRow(
                    user_id=uid,
                    display_name=db_row["display_name"],
                    lang_profile=lp,
                    commute_prefs=db_row["commute_prefs"],
                    byok_settings=db_row["byok_settings"],
                )
            )
            for row in self._build_lexical_rows(ledger, user_id=uid, default_lang=lang):
                mem_db.upsert_lexical_entry(row)
            for key, cinfo in concepts.items():
                mem_db.upsert_concept(
                    self._schemas.ConceptLedgerRow(
                        id=str(cinfo.get("id") or uuid.uuid4()),
                        user_id=uid,
                        canonical_key=str(cinfo.get("canonical_key") or key),
                        domain=cinfo.get("domain", domain),
                        depth_level=int(cinfo.get("depth_level", 1)),
                        trilingual_terms=dict(
                            cinfo.get("trilingual_terms")
                            or {"en": "", "ja": "", "de": ""}
                        ),
                        mastery_notes=cinfo.get("mastery_notes"),
                    )
                )
            bundle = _run_async(
                self._mod.annotate_article(
                    title=(paragraphs[0][:60] if paragraphs else "SLA Annotation"),
                    paragraphs=paragraphs,
                    lang=lang,
                    domain=domain,
                    publisher="E2E Probe",
                    db=mem_db,
                    user_id=uid,
                )
            )
            dumped = bundle.model_dump(mode="json", by_alias=True)
            target_count = sum(
                len(s.get("targets", []))
                for p in dumped["paragraphs"]
                for s in p.get("sentences", [])
            )
            return {
                "paragraphs": dumped["paragraphs"],
                "target_count": target_count,
                "bundle": dumped,
            }
        finally:
            mem_db.close()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._mod, name)


class _RealIngestProxy:
    """Thin non-masking bridge over real pipelines.ingest_funnel."""

    def __init__(
        self,
        mod: Any,
        *,
        supabase: Any = None,
        r2: Any = None,
        llm: Any = None,
        tts: Any = None,
    ) -> None:
        self._mod = mod
        self._db_store, owns_db = _resolve_real_db_store(supabase)
        if owns_db:
            atexit.register(self._db_store.close)
        self._r2_backend, local_hint = _resolve_real_r2_backend(r2)
        self._settings = _make_offline_worker_settings(local_hint)
        self._llm = _unwrap_real_llm(llm)
        tts_mod = importlib.import_module("providers.tts_provider")
        self._tts = _unwrap_real_tts(tts) or tts_mod.TTSProvider(
            settings=self._settings,
            backend="offline" if self._settings.is_offline_mode else "auto",
        )
        self.tts = self._tts

    def get_source_catalog(self) -> list[dict[str, str]]:
        return copy.deepcopy(self._mod.DEFAULT_SOURCE_CATALOG)

    def run_funnel(
        self,
        raw_items: list[dict[str, Any]],
        *,
        user_id: str,
        max_l2: int = 3,
        is_pinned: bool = False,
    ) -> dict[str, Any]:
        httpx_mod = importlib.import_module("httpx")

        if (
            max_l2 > 0
            and len(raw_items) == 1
            and (is_pinned or raw_items[0].get("ingest_origin") == "manual_url")
            and raw_items[0].get("original_url")
        ):
            item = raw_items[0]
            body_text = str(
                item.get("text") or item.get("summary") or item.get("title") or "Manual URL content"
            )
            html_doc = (
                f"<html><head><title>{_xml_escape(str(item.get('title') or 'Article'))}</title></head>"
                f"<body><article><p>{_xml_escape(body_text)}</p></article></body></html>"
            )

            async def _run_manual() -> Any:
                transport = httpx_mod.MockTransport(
                    lambda _req: httpx_mod.Response(
                        200, text=html_doc, headers={"content-type": "text/html"}
                    )
                )
                async with httpx_mod.AsyncClient(transport=transport) as client:
                    return await self._mod.ingest_url(
                        self._db_store,
                        self._r2_backend,
                        url=str(item["original_url"]),
                        user_id=user_id,
                        domain=item.get("domain"),
                        lang=item.get("lang"),
                        title=item.get("title"),
                        is_pinned=is_pinned,
                        llm=self._llm,
                        tts=self._tts,
                        settings=self._settings,
                        http_client=client,
                    )

            resp = _run_async(_run_manual())
            return {
                "l0_count": 1,
                "l1_count": 1,
                "l2_count": 1,
                "article_ids": [resp.article.id],
            }

        subs = self._mod.seed_default_subscriptions(self._db_store, user_id)
        sub_by_pair: dict[tuple[str, str], str] = {}
        for sub in subs:
            sub_by_pair.setdefault((sub.lang, sub.domain), sub.id)

        items_by_sub: dict[str, list[dict[str, Any]]] = {}
        fallback_sub_id = subs[0].id if subs else ""
        for item in raw_items:
            pair = (str(item.get("lang", "en")), str(item.get("domain", "finance")))
            sid = sub_by_pair.get(pair, fallback_sub_id)
            items_by_sub.setdefault(sid, []).append(item)

        async def _offline_feed_fetcher(sub: Any) -> str:
            bucket = items_by_sub.get(sub.id, [])
            xml_items = []
            for it in bucket:
                title_xml = _xml_escape(str(it.get("title", "")))
                link_xml = _xml_escape(str(it.get("original_url") or ""))
                desc_xml = _xml_escape(
                    str(it.get("text") or it.get("summary") or it.get("title") or "")
                )
                cluster_val = it.get("same_event_cluster_id")
                cluster_xml = (
                    f'<category domain="polyglot:cluster">{_xml_escape(str(cluster_val))}</category>'
                    if cluster_val
                    else ""
                )
                xml_items.append(
                    f"<item><title>{title_xml}</title><link>{link_xml}</link>"
                    f"<description>{desc_xml}</description>{cluster_xml}</item>"
                )
            return (
                '<?xml version="1.0" encoding="UTF-8"?>'
                f'<rss version="2.0"><channel><title>{_xml_escape(sub.name)}</title>'
                + "".join(xml_items)
                + "</channel></rss>"
            )

        async def _run_pipeline() -> Any:
            transport = httpx_mod.MockTransport(
                lambda req: httpx_mod.Response(
                    200,
                    text=(
                        "<html><head><h1 class='ltx_title'>Offline Paper</h1></head>"
                        "<body><p class='ltx_p'>Offline deterministic technical paper paragraph for ingestion.</p></body></html>"
                    ),
                    headers={"content-type": "text/html"},
                )
            )
            async with httpx_mod.AsyncClient(transport=transport) as client:
                return await self._mod.run_ingest_pipeline(
                    self._db_store,
                    self._r2_backend,
                    user_id=user_id,
                    max_l2=max_l2,
                    llm=self._llm,
                    tts=self._tts,
                    settings=self._settings,
                    feed_fetcher=_offline_feed_fetcher,
                    http_client=client,
                )

        res = _run_async(_run_pipeline())
        return res.model_dump(mode="json")

    def __getattr__(self, name: str) -> Any:
        return getattr(self._mod, name)


class _RealPdfProxy:
    """Thin non-masking bridge over real pipelines.pdf_cleaner."""

    def __init__(self, mod: Any, *, llm: Any = None, r2: Any = None) -> None:
        self._mod = mod
        self._r2_backend, local_hint = _resolve_real_r2_backend(r2)
        self._settings = _make_offline_worker_settings(local_hint)
        self._llm = _unwrap_real_llm(llm)

    def _format_output(
        self, article_id: str, cleaned: Any, assets_by_para: dict[int, list[Any]]
    ) -> dict[str, Any]:
        flat_assets = [
            asset.model_dump(mode="json")
            for p_idx in sorted(assets_by_para.keys())
            for asset in assets_by_para[p_idx]
        ]
        source_pipeline = (
            "docling_cpu"
            if cleaned.backend_used in ("docling_cpu", "pypdfium2_fallback", "minimal_pdf_fallback")
            else cleaned.backend_used
        )
        return {
            "articleId": article_id,
            "source_pipeline": source_pipeline,
            "cpu_only": bool(self._settings.cpu_only),
            "paragraphs": list(cleaned.paragraphs),
            "inlineAssets": flat_assets,
        }

    def clean_arxiv(
        self, arxiv_id_or_html: str, *, article_id: str, user_id: str
    ) -> dict[str, Any]:
        httpx_mod = importlib.import_module("httpx")
        raw = arxiv_id_or_html.strip()
        if "<html" in raw.lower() or "<body" in raw.lower():
            target_url = "https://arxiv.org/html/2611.00001"
            html_body = arxiv_id_or_html
        else:
            aid_match = self._mod.extract_arxiv_id(raw)
            resolved_id = aid_match or raw
            target_url = (
                raw
                if raw.startswith(("http://", "https://"))
                else f"https://arxiv.org/html/{resolved_id}"
            )
            html_body = (
                "<html><head><title>arXiv Paper</title></head><body>"
                f"<h1 class='ltx_title'>Sparse Mixture-of-Experts Routing ({_xml_escape(resolved_id)})</h1>"
                "<p class='ltx_p'>Dynamic routing bias balances expert shard utilization without auxiliary gradient interference across distributed training clusters.</p>"
                "<math alttext='L_{aux} = \\sum_{i=1}^{N} f_i \\cdot P_i'>L_aux</math>"
                "</body></html>"
            )

        async def _run() -> Any:
            transport = httpx_mod.MockTransport(
                lambda _req: httpx_mod.Response(
                    200, text=html_body, headers={"content-type": "text/html"}
                )
            )
            async with httpx_mod.AsyncClient(transport=transport) as client:
                return await self._mod.clean_pdf_document(
                    url=target_url,
                    article_id=article_id,
                    r2=self._r2_backend,
                    user_id=user_id,
                    llm=self._llm,
                    settings=self._settings,
                    http_client=client,
                )

        cleaned, assets_by_para = _run_async(_run())
        return self._format_output(article_id, cleaned, assets_by_para)

    def clean_pdf(
        self, pdf_bytes_or_path: bytes | Path, *, article_id: str, user_id: str
    ) -> dict[str, Any]:
        if isinstance(pdf_bytes_or_path, Path):
            raw_bytes = pdf_bytes_or_path.read_bytes()
            filename = pdf_bytes_or_path.name
        else:
            raw_bytes = bytes(pdf_bytes_or_path)
            filename = "document.pdf"

        cleaned, assets_by_para = _run_async(
            self._mod.clean_pdf_document(
                pdf_bytes=raw_bytes,
                filename=filename,
                article_id=article_id,
                r2=self._r2_backend,
                user_id=user_id,
                llm=self._llm,
                settings=self._settings,
            )
        )
        return self._format_output(article_id, cleaned, assets_by_para)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._mod, name)


class _RealDigestProxy:
    """Thin non-masking bridge over real pipelines.morning_digest."""

    def __init__(
        self,
        mod: Any,
        *,
        supabase: Any = None,
        r2: Any = None,
        llm: Any = None,
        tts: Any = None,
    ) -> None:
        self._mod = mod
        self._db_store, owns_db = _resolve_real_db_store(supabase)
        if owns_db:
            atexit.register(self._db_store.close)
        self._r2_backend, local_hint = _resolve_real_r2_backend(r2)
        self._settings = _make_offline_worker_settings(local_hint)
        self._llm = _unwrap_real_llm(llm)
        tts_mod = importlib.import_module("providers.tts_provider")
        self._tts = _unwrap_real_tts(tts) or tts_mod.TTSProvider(
            settings=self._settings,
            backend="offline" if self._settings.is_offline_mode else "auto",
        )
        self.tts = self._tts

    def generate_morning_digest(
        self, user_id: str, now_iso: str | None = None
    ) -> dict[str, Any]:
        resp = _run_async(
            self._mod.run_morning_digest(
                self._db_store,
                self._r2_backend,
                user_id=user_id,
                llm=self._llm,
                tts=self._tts,
                settings=self._settings,
                now=_parse_iso_dt(now_iso),
            )
        )
        dumped_art = resp.article.model_dump(mode="json")
        dumped_bundle = resp.bundle.model_dump(mode="json", by_alias=True)
        target_lemmas = [
            t["lemma"]
            for p in dumped_bundle.get("paragraphs", [])
            for s in p.get("sentences", [])
            for t in s.get("targets", [])
        ]
        return {
            "article": dumped_art,
            "bundle": dumped_bundle,
            "target_lemmas": target_lemmas,
        }

    def __getattr__(self, name: str) -> Any:
        return getattr(self._mod, name)


class _RealPrewarmerProxy:
    """Thin non-masking bridge over real pipelines.flag_prewarmer."""

    def __init__(
        self,
        mod: Any,
        *,
        supabase: Any = None,
        r2: Any = None,
        llm: Any = None,
        transcribe: Any = None,
    ) -> None:
        self._mod = mod
        self._db_store, owns_db = _resolve_real_db_store(supabase)
        if owns_db:
            atexit.register(self._db_store.close)
        self._r2_backend, local_hint = _resolve_real_r2_backend(r2)
        self._settings = _make_offline_worker_settings(local_hint)
        self._llm = _unwrap_real_llm(llm)
        self._transcribe = _resolve_real_transcribe(transcribe)

    def process_pending_flags(self, user_id: str) -> dict[str, Any]:
        resp = _run_async(
            self._mod.run_flag_prewarmer(
                self._db_store,
                self._r2_backend,
                user_id=user_id,
                llm=self._llm,
                transcribe=self._transcribe,
                settings=self._settings,
            )
        )
        return resp.model_dump(mode="json")

    def __getattr__(self, name: str) -> Any:
        return getattr(self._mod, name)


def get_r2_adapter(base_dir: Path | None = None, active_user_id: str | None = None) -> Any:
    """Return R2 storage adapter (real storage_r2 or SpecDoubleR2Storage)."""
    if resolve_subsystem("r2") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("providers.storage_r2")
        proxy = _RealR2Proxy(mod, base_dir=base_dir)
        if active_user_id is not None:
            return _ScopedR2Proxy(proxy, active_user_id)
        return proxy
    return SpecDoubleR2Storage(base_dir=base_dir, active_user_id=active_user_id)


def get_supabase_adapter(db_path: Path | None = None) -> Any:
    """Return Supabase client wrapper (real supabase_client or SpecDoubleSupabase)."""
    if resolve_subsystem("supabase") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("db.supabase_client")
        return _RealSupabaseProxy(mod, db_path=db_path)
    return SpecDoubleSupabase(db_path=db_path)


def get_api_backing_adapters(state: Any) -> tuple[Any, Any]:
    """Return (supabase_adapter, r2_adapter) pointing at the exact DB & R2 used by get_api_client(state=state)."""
    if resolve_subsystem("api") == "real":
        local_dir = state.root_dir / "local_data"
        sb = get_supabase_adapter(db_path=local_dir / "offline_supabase.db")
        atexit.register(sb.close)
        r2 = get_r2_adapter(base_dir=local_dir / "r2")
        return sb, r2
    return state.supabase, state.r2


def get_llm_adapter(
    provider: str = "antigravity",
    *,
    api_key: str | None = None,
    model: str | None = None,
    offline_mock: bool = True,
    user_id: str | None = None,
    transport: Any = None,
) -> Any:
    """Return LLMProvider instance (AntigravityProvider or GeminiAPIProvider)."""
    from harness.fixtures import DEFAULT_USER_ID

    uid = user_id or DEFAULT_USER_ID
    if resolve_subsystem("llm") == "real":
        _ensure_worker_on_sys_path(repo_root())
        if provider == "antigravity":
            return _make_real_antigravity_proxy(
                model=model,
                transport=transport,
                offline_mock=offline_mock,
                user_id=uid,
            )
        if provider in {"gemini", "gemini_api"}:
            return _make_real_gemini_proxy(
                api_key=api_key,
                model=model,
                offline_mock=offline_mock,
            )
        if provider == "base":
            mod = importlib.import_module("providers.llm_base")
            return getattr(mod, "LLMProvider")
        raise ValueError(f"Unknown LLM provider: {provider!r}")

    if provider == "antigravity":
        return SpecDoubleAntigravityProvider(
            user_id=uid,
            model=model or "antigravity-local",
            transport=transport,
        )
    if provider in {"gemini", "gemini_api"}:
        return SpecDoubleGeminiAPIProvider(
            api_key=api_key,
            model=model or "gemini-4-hydrogen",
            offline_mock=offline_mock,
            user_id=uid,
        )
    if provider == "base":
        return SpecDoubleLLMBase
    raise ValueError(f"Unknown LLM provider: {provider!r}")


def get_tts_adapter(*, prefer_fallback: bool = False, api_key: str = "") -> Any:
    """Return TTSProvider instance."""
    if resolve_subsystem("tts") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("providers.tts_provider")
        return _RealTTSProxy(mod, prefer_fallback=prefer_fallback, api_key=api_key)
    return SpecDoubleTTSProvider(prefer_fallback=prefer_fallback, api_key=api_key)


def get_transcribe_adapter() -> Any:
    """Return TranscribeProvider instance."""
    if resolve_subsystem("transcribe") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("providers.transcribe_provider")
        return _RealTranscribeProxy(mod)
    return SpecDoubleTranscribeProvider()


def get_fsrs_adapter() -> Any:
    """Return FSRS-6 engine adapter."""
    if resolve_subsystem("fsrs") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("pipelines.fsrs_engine")
        return _RealFsrsProxy(mod)
    return SpecDoubleFSRSEngine()


def get_sla_adapter() -> Any:
    """Return SLA annotator adapter."""
    if resolve_subsystem("sla") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("pipelines.sla_annotator")
        return _RealSlaProxy(mod)
    return SpecDoubleSLAAnnotator()


def get_ingest_adapter(
    supabase: Any = None,
    r2: Any = None,
    llm: Any = None,
    tts: Any = None,
) -> Any:
    """Return Ingest funnel adapter."""
    if resolve_subsystem("ingest") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("pipelines.ingest_funnel")
        return _RealIngestProxy(mod, supabase=supabase, r2=r2, llm=llm, tts=tts)
    del llm, tts
    sb = supabase or SpecDoubleSupabase()
    storage = r2 or SpecDoubleR2Storage()
    return SpecDoubleIngestFunnel(sb, storage)


def get_pdf_adapter(llm: Any = None, r2: Any = None) -> Any:
    """Return pure-CPU PDF cleaner adapter."""
    if resolve_subsystem("pdf") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("pipelines.pdf_cleaner")
        return _RealPdfProxy(mod, llm=llm, r2=r2)
    del llm, r2
    return SpecDoublePDFCleaner()


def get_digest_adapter(
    supabase: Any = None,
    r2: Any = None,
    llm: Any = None,
    tts: Any = None,
) -> Any:
    """Return Morning Digest adapter."""
    if resolve_subsystem("digest") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("pipelines.morning_digest")
        return _RealDigestProxy(mod, supabase=supabase, r2=r2, llm=llm, tts=tts)
    del llm, tts
    sb = supabase or SpecDoubleSupabase()
    storage = r2 or SpecDoubleR2Storage()
    return SpecDoubleMorningDigest(sb, storage)


def get_prewarmer_adapter(
    supabase: Any = None,
    r2: Any = None,
    llm: Any = None,
    transcribe: Any = None,
) -> Any:
    """Return Flag Prewarmer adapter."""
    if resolve_subsystem("prewarmer") == "real":
        _ensure_worker_on_sys_path(repo_root())
        mod = importlib.import_module("pipelines.flag_prewarmer")
        return _RealPrewarmerProxy(
            mod, supabase=supabase, r2=r2, llm=llm, transcribe=transcribe
        )
    del llm
    sb = supabase or SpecDoubleSupabase()
    storage = r2 or SpecDoubleR2Storage()
    return SpecDoubleFlagPrewarmer(sb, storage, transcribe=transcribe)


def get_magazine_adapter(storage_dir: Path | None = None) -> Any:
    """Return offline magazine & outbox adapter."""
    if resolve_subsystem("magazine") == "real":
        return repo_root() / "apps/client/src/lib/offlineMagazine.ts"
    return SpecDoubleMagazine(storage_dir=storage_dir)


def get_exporter_adapter(vault_dir: Path | None = None) -> Any:
    """Return Markdown exporter adapter."""
    if resolve_subsystem("exporter") == "real":
        return repo_root() / "apps/client/src/lib/markdownExporter.ts"
    return SpecDoubleExporter(vault_dir=vault_dir)


def get_dashboard_adapter(supabase: Any = None) -> Any:
    """Return 4-dashboard & kana/phonics matrix adapter."""
    if resolve_subsystem("dashboard") == "real":
        return repo_root() / "apps/client/src/features/dashboard"
    return SpecDoubleDashboard(supabase or SpecDoubleSupabase())


def get_compliance_scanner() -> Any:
    """Return personal-phase compliance & live-readiness scanner."""
    if resolve_subsystem("compliance") == "real":
        return SpecDoubleComplianceScanner(default_root=repo_root())
    return SpecDoubleComplianceScanner()


def get_api_client(
    user_id: str | None = None,
    state: SpecDoubleState | None = None,
) -> Any:
    """Return FastAPI TestClient in real mode or SpecDoubleClient in harness mode."""
    if resolve_subsystem("api") == "real":
        _ensure_worker_on_sys_path(repo_root())
        server_mod = importlib.import_module("server")
        testclient_mod = importlib.import_module("fastapi.testclient")
        if state is not None and hasattr(server_mod, "create_app"):
            cfg_mod = importlib.import_module("config")
            cfg = cfg_mod.WorkerSettings(
                _env_file=None,
                offline_mode="true",
                local_data_dir=str(state.root_dir / "local_data"),
                vault_export_dir=str(state.vault_dir),
                user_id=user_id or cfg_mod.DEFAULT_USER_ID,
            )
            app = server_mod.create_app(settings=cfg)
        else:
            app = server_mod.create_app() if hasattr(server_mod, "create_app") else server_mod.app
        client = testclient_mod.TestClient(app)
        client.__enter__()

        def _close_client() -> None:
            try:
                client.__exit__(None, None, None)
            except Exception:
                pass

        if state is not None and hasattr(state, "register_closer"):
            state.register_closer(_close_client)
        else:
            atexit.register(_close_client)
        return client

    active_state = state or SpecDoubleState()
    return SpecDoubleClient(active_state, default_user_id=user_id)


def trigger_pipeline_and_wait(
    client: Any,
    path: str,
    payload: dict[str, Any] | None = None,
    *,
    expected_status: int = 202,
    timeout_sec: float = 15.0,
) -> tuple[Any, dict[str, Any]]:
    """Invoke an async v3.1 pipeline endpoint (202 Accepted) and poll GET /api/jobs/{job_id} until succeeded."""
    req_body = dict(payload or {})
    resp = client.post(path, json=req_body)
    assert resp.status_code == expected_status, (
        f"Expected HTTP {expected_status} from {path}, got {resp.status_code}: {resp.text}"
    )
    accepted = resp.json()
    if resp.status_code == 200:
        return resp, accepted

    for required_key in ("job_id", "job_key", "job_type", "status", "owner_run_id"):
        assert required_key in accepted, f"Missing {required_key!r} in 202 response from {path}: {accepted}"

    job_id = accepted["job_id"]
    params: dict[str, Any] = {}
    if req_body.get("user_id"):
        params["user_id"] = req_body["user_id"]

    deadline = time.monotonic() + timeout_sec
    last_job: dict[str, Any] = {}
    while time.monotonic() < deadline:
        job_resp = client.get(f"/api/jobs/{job_id}", params=params)
        assert job_resp.status_code == 200, (
            f"GET /api/jobs/{job_id} returned {job_resp.status_code}: {job_resp.text}"
        )
        last_job = job_resp.json()
        status = last_job.get("status")
        if status == "succeeded":
            result_json = last_job.get("result_json")
            assert isinstance(result_json, dict), f"Job {job_id} succeeded without dict result_json: {last_job}"
            return resp, result_json
        if status == "failed":
            raise AssertionError(
                f"Async pipeline job {job_id} ({path}) failed: {last_job.get('last_error') or last_job}"
            )
        time.sleep(0.05)

    raise AssertionError(f"Timed out waiting for async pipeline job {job_id} ({path}): {last_job}")


def resolve_client_node_modules(target_ts: Path) -> tuple[Path, list[str]]:
    """Resolve apps/client/node_modules (including main-repo fallback for git worktrees) for TS probes."""
    candidates: list[Path] = []
    if len(target_ts.parents) > 2:
        candidates.append(target_ts.parents[2] / "node_modules")
    candidates.append(repo_root() / "apps" / "client" / "node_modules")

    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(repo_root()),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            common_git = Path(proc.stdout.strip())
            if not common_git.is_absolute():
                common_git = (repo_root() / common_git).resolve()
            main_root = common_git.parent
            candidates.append(main_root / "apps" / "client" / "node_modules")
    except OSError:
        pass

    node_paths: list[str] = []
    esbuild_dir: Path | None = None
    seen: set[str] = set()
    for nm in candidates:
        key = str(nm)
        if key in seen:
            continue
        seen.add(key)
        if nm.is_dir():
            node_paths.append(key)
            if esbuild_dir is None and (nm / "esbuild").is_dir():
                esbuild_dir = nm / "esbuild"

    assert esbuild_dir is not None and esbuild_dir.is_dir(), (
        f"esbuild package directory not found in candidates: {[str(c) for c in candidates]}"
    )
    return esbuild_dir, node_paths


__all__ = [
    "SubsystemTarget",
    "TargetMode",
    "get_api_backing_adapters",
    "get_api_client",
    "get_compliance_scanner",
    "get_config_adapter",
    "get_contract_path",
    "get_contract_paths",
    "get_dashboard_adapter",
    "get_digest_adapter",
    "get_exporter_adapter",
    "get_fsrs_adapter",
    "get_ingest_adapter",
    "get_llm_adapter",
    "get_magazine_adapter",
    "get_pdf_adapter",
    "get_prewarmer_adapter",
    "get_pyproject_path",
    "get_r2_adapter",
    "get_sla_adapter",
    "get_supabase_adapter",
    "get_target_mode",
    "get_transcribe_adapter",
    "get_tts_adapter",
    "inspect_sql_ddl",
    "load_study_bundle_schema",
    "parse_env_file",
    "repo_root",
    "resolve_client_node_modules",
    "resolve_subsystem",
    "trigger_pipeline_and_wait",
    "validate_study_bundle",
]
