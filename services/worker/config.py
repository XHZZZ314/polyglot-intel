"""Environment configuration and externalized user cognitive profile defaults."""

from __future__ import annotations

from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
import platform
import re
import socket
from typing import Any, Literal
import uuid
from zoneinfo import ZoneInfo

from pydantic import AliasChoices, BaseModel, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001"
REPO_ROOT = Path(__file__).resolve().parents[2]


def _default_node_id() -> str:
    host = re.sub(r"[^a-z0-9-]+", "-", socket.gethostname().lower()).strip("-") or "local"
    sys_tag = "mac" if platform.system().lower() == "darwin" else "win" if platform.system().lower() == "windows" else "linux"
    return f"{sys_tag}-{host}"[:48]


def _default_node_display_name() -> str:
    host = socket.gethostname() or "Local Node"
    sys_name = platform.system() or "Desktop"
    return f"{host} ({sys_name})"


class EnglishProfile(BaseModel):
    stage: Literal["L0_ICEBREAK", "L1_SKELETON", "L2_FULL"] = "L1_SKELETON"
    target_budget_per_1k: int = Field(default=10, ge=1, le=30)


class JapaneseProfile(BaseModel):
    stage: Literal["L0_ICEBREAK", "L1_SKELETON", "L2_FULL"] = "L0_ICEBREAK"
    unlocked_kana: list[str] = Field(default_factory=list)
    vocab_mastered: int = Field(default=0, ge=0)


class GermanProfile(BaseModel):
    stage: Literal["L0_ICEBREAK", "L1_SKELETON", "L2_FULL"] = "L0_ICEBREAK"
    unlocked_phonemes: list[str] = Field(default_factory=list)
    vocab_mastered: int = Field(default=0, ge=0)


class LangProfile(BaseModel):
    en: EnglishProfile = Field(default_factory=EnglishProfile)
    ja: JapaneseProfile = Field(default_factory=JapaneseProfile)
    de: GermanProfile = Field(default_factory=GermanProfile)


class CommutePrefs(BaseModel):
    one_way_minutes: int = Field(default=35, ge=5, le=180)
    daily_l2_quota: int = Field(default=3, ge=1, le=20)
    daily_pulse_quota: int = Field(default=8, ge=1, le=50)
    magazine_rolling_days: int = Field(default=3, ge=1, le=14)
    auto_archive_hours: int = Field(default=72, ge=12, le=720)


class UserCognitiveProfile(BaseModel):
    """1:1 externalized cognitive profile matching Supabase user_profiles JSONB."""

    user_id: str = DEFAULT_USER_ID
    display_name: str = "Owner"
    lang_profile: LangProfile = Field(default_factory=LangProfile)
    commute_prefs: CommutePrefs = Field(default_factory=CommutePrefs)
    byok_settings: dict[str, Any] = Field(default_factory=dict)

    @field_validator("user_id")
    @classmethod
    def _validate_uuid(cls, value: str) -> str:
        return str(uuid.UUID(value))

    def to_db_row(self) -> dict[str, Any]:
        return {
            "user_id": self.user_id,
            "display_name": self.display_name,
            "lang_profile": self.lang_profile.model_dump(mode="json"),
            "commute_prefs": self.commute_prefs.model_dump(mode="json"),
            "byok_settings": dict(self.byok_settings),
        }


class WorkerSettings(BaseSettings):
    """Pydantic-settings loader for local worker and external adapters."""

    model_config = SettingsConfigDict(
        env_file=(REPO_ROOT / ".env", ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    # Personal-phase tenant constant (BYOK isolation seam)
    user_id: str = Field(
        default=DEFAULT_USER_ID,
        validation_alias=AliasChoices("USER_ID", "DEFAULT_USER_ID"),
    )
    display_name: str = Field(
        default="Owner",
        validation_alias=AliasChoices("DISPLAY_NAME", "display_name"),
    )

    # Local worker runtime
    worker_host: str = Field(default="127.0.0.1")
    worker_port: int = Field(default=8787, ge=1, le=65535)
    offline_mode: Literal["auto", "true", "false"] = "auto"
    local_data_dir: str = ".local_data"
    vault_export_dir: str = str(REPO_ROOT / "vault_export")

    # Multi-PC scheduling, identity & default-deny auth (v3.0)
    schedule_timezone: str = Field(default="Asia/Shanghai")
    daily_schedule_hour: int = Field(default=6, ge=0, le=23)
    daily_schedule_minute: int = Field(default=0, ge=0, le=59)
    enable_background_scheduler: bool = Field(default=False)
    node_id: str = Field(default_factory=_default_node_id)
    node_display_name: str = Field(default_factory=_default_node_display_name)
    node_priority: int = Field(default=20, ge=1, le=100)
    tailscale_url: str | None = None
    allowed_tailscale_logins: str = Field(default="")
    worker_bearer_token: str | None = None
    trusted_endpoints_path: str = ".local_data/trusted_endpoints.json"

    # LLM / Audio providers
    llm_provider: Literal["antigravity", "gemini_api", "offline"] = "antigravity"
    antigravity_agent: str = "antigravity-preview-09-2026"
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-4-hydrogen"
    gemini_tts_model: str = "gemini-3.8-flash-tts"
    gemini_transcribe_model: str = "gemini-3.5-transcribe"
    tts_fallback_enabled: bool = True

    # Supabase
    supabase_url: str | None = None
    supabase_anon_key: str | None = None
    supabase_service_role_key: str | None = None

    # Cloudflare R2
    r2_account_id: str | None = None
    r2_access_key_id: str | None = None
    r2_secret_access_key: str | None = None
    r2_bucket: str = "polyglot-intel-vault"
    r2_endpoint: str | None = None

    @field_validator("user_id")
    @classmethod
    def _validate_user_id(cls, value: str) -> str:
        return str(uuid.UUID(value))

    @field_validator("node_id", mode="before")
    @classmethod
    def _normalize_node_id(cls, value: Any) -> str:
        text = str(value or "").strip()
        return text if text else _default_node_id()

    @field_validator("node_display_name", mode="before")
    @classmethod
    def _normalize_node_display_name(cls, value: Any) -> str:
        text = str(value or "").strip()
        return text if text else _default_node_display_name()

    @field_validator("offline_mode", mode="before")
    @classmethod
    def _normalize_offline_mode(cls, value: Any) -> str:
        if isinstance(value, bool):
            return "true" if value else "false"
        return str(value).strip().lower()

    @property
    def default_user_id(self) -> str:
        return self.user_id

    @property
    def cpu_only(self) -> bool:
        return True

    @property
    def allowed_tailscale_login_set(self) -> set[str]:
        return {
            item.strip().lower()
            for item in (self.allowed_tailscale_logins or "").split(",")
            if item.strip()
        }

    @property
    def is_supabase_configured(self) -> bool:
        return bool(
            self.supabase_url
            and (self.supabase_service_role_key or self.supabase_anon_key)
        )

    @property
    def is_r2_configured(self) -> bool:
        return bool(
            self.r2_endpoint
            and self.r2_access_key_id
            and self.r2_secret_access_key
            and self.r2_bucket
        )

    @property
    def is_gemini_configured(self) -> bool:
        return bool(self.gemini_api_key)

    @property
    def effective_mode(self) -> Literal["offline", "live"]:
        if self.offline_mode == "true":
            return "offline"
        if self.offline_mode == "auto" and not self.is_supabase_configured:
            return "offline"
        return "live"

    @property
    def is_offline_mode(self) -> bool:
        return self.effective_mode == "offline"

    @property
    def resolved_local_data_dir(self) -> Path:
        path = Path(self.local_data_dir)
        return path if path.is_absolute() else (REPO_ROOT / path)

    @property
    def resolved_vault_export_dir(self) -> Path:
        path = Path(self.vault_export_dir)
        return path if path.is_absolute() else (REPO_ROOT / path)

    @property
    def resolved_trusted_endpoints_path(self) -> Path:
        path = Path(self.trusted_endpoints_path)
        return path if path.is_absolute() else (REPO_ROOT / path)

    @property
    def default_user_profile(self) -> UserCognitiveProfile:
        return UserCognitiveProfile(
            user_id=self.user_id,
            display_name=self.display_name,
        )

    def local_now(self) -> datetime:
        """Return current timezone-aware datetime in the configured schedule_timezone."""
        try:
            tz = ZoneInfo(self.schedule_timezone)
        except Exception:
            tz = timezone.utc
        return datetime.now(tz)

    def local_date_str(self) -> str:
        """Return YYYY-MM-DD in the configured schedule_timezone."""
        return self.local_now().strftime("%Y-%m-%d")


Settings = WorkerSettings


def load_settings(env_file: str | Path | None = None) -> WorkerSettings:
    """Create a fresh WorkerSettings instance (convenient for isolated tests)."""
    if env_file is not None:
        return WorkerSettings(_env_file=env_file)
    return WorkerSettings()


@lru_cache(maxsize=1)
def get_settings() -> WorkerSettings:
    """Return cached WorkerSettings singleton."""
    return WorkerSettings()
