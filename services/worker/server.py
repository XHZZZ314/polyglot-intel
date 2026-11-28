"""FastAPI local backend server exposing all 21 REST endpoints (F15)."""

from __future__ import annotations

import base64
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import json
import logging
from pathlib import Path
import re
import statistics
from typing import Any
import uuid

from fastapi import Body, FastAPI, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from auth import TokenBucketRateLimiter, WorkerAuthMiddleware
from config import DEFAULT_USER_ID, UserCognitiveProfile, WorkerSettings, get_settings
from db.supabase_client import (
    DatabaseStore,
    _deterministic_flag_id,
    create_db_client,
    normalize_utc_dt,
)
from job_runner import JobContext, JobRunner
from pipelines.daily_planner import generate_daily_study_plan
from pipelines.error_profiler import (
    apply_error_profile_recommendation,
    build_error_profile_advisory,
)
from pipelines.flag_prewarmer import (
    build_offline_track_a,
    build_offline_track_b,
    run_flag_prewarmer,
)
from pipelines.fsrs_engine import FSRS6Engine
from pipelines.ingest_funnel import (
    IngestFetchError,
    ingest_bookmarklet,
    ingest_pdf_bytes,
    ingest_url,
    process_mobile_upload_queue,
    run_ingest_pipeline,
)
from pipelines.metrics_snapshot import (
    build_dashboard_metrics_response,
    record_reading_session,
    refresh_daily_metrics_snapshot,
)
from pipelines.morning_digest import run_morning_digest
from pipelines.morphology import morphology_capabilities
from pipelines.podcast_feed import (
    PODCAST_BUCKET,
    build_podcast_public_url,
    configure_r2_abort_multipart_lifecycle,
    publish_podcast_feed,
)
from pipelines.sla_annotator import (
    lookup_word_in_context,
    translate_sentence_realtime,
)
from providers.antigravity_provider import AntigravityProvider
from providers.gemini_api_provider import GeminiAPIProvider
from providers.llm_base import LLMProvider
from providers.model_router import ModelRouter, RoutingConfig
from providers.secret_store import EndpointNotTrustedError
from providers.storage_r2 import (
    R2StorageBackend,
    build_memo_audio_key,
    create_r2_store,
    validate_r2_key,
)
from providers.storage_sync import StorageSyncMirror, write_bundle_and_mirror
from providers.transcribe_provider import TranscribeProvider
from providers.tts_provider import TTSProvider
from scheduler import WorkerScheduler
from schemas import (
    ArticleBundleResponse,
    ArticleListResponse,
    ArticleResponse,
    BundleLang,
    CommuteFlagRow,
    CommuteInboxResponse,
    ConceptHeatmapCell,
    CoreLang,
    CreateCommuteFlagRequest,
    CreateCommuteFlagResponse,
    DailyMetricsSnapshotRow,
    DailyStudyPlanRow,
    DashboardMetricsResponse,
    Domain,
    DossierListResponse,
    DossierPurifyRequest,
    DossierPurifyResponse,
    DossierRow,
    ErrorProfileAdvisoryResponse,
    EscapeCurvePoint,
    ExportMarkdownResponse,
    FsrsEventsRequest,
    FsrsEventsResponse,
    FunnelStage,
    HealthResponse,
    InboxStatus,
    IngestBookmarkletRequest,
    IngestUrlRequest,
    JobAcceptedResponse,
    KanaPhonicsMatrix,
    LexicalLedgerRow,
    LookupWordRequest,
    LookupWordResponse,
    MetabolizeResponse,
    ReadingSessionTelemetryRequest,
    RunFlagPrewarmerResponse,
    RunIngestRequest,
    RunIngestResponse,
    ScissorsMetricPoint,
    StudyArticleRow,
    StudyBundle,
    StudyPlanMode,
    ThesisCardRow,
    TrackARequest,
    TrackAResponse,
    TrackBRequest,
    TrackBResponse,
    TransferAuditSummary,
    TranslateSentenceRequest,
    TranslateSentenceResponse,
    TtsPreviewRequest,
    TtsPreviewResponse,
    UpdateArticleRequest,
    UpdateCommuteFlagRequest,
    UserScopedRequest,
    WorkerJobRunRow,
    WorkerStatusResponse,
)

_CORS_ORIGINS: list[str] = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "capacitor://localhost",
    "http://localhost",
    "https://localhost",
]

logger = logging.getLogger(__name__)

_MEDIA_CONTENT_TYPES: dict[str, str] = {
    ".opus": "audio/ogg",
    ".ogg": "audio/ogg",
    ".webm": "audio/webm",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".aac": "audio/aac",
    ".json": "application/json",
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".md": "text/markdown; charset=utf-8",
    ".svg": "image/svg+xml",
}

_VOICE_MEMO_MIME_MAP: dict[str, tuple[str, str]] = {
    "": (".opus", "audio/ogg"),
    "audio/ogg": (".opus", "audio/ogg"),
    "audio/opus": (".opus", "audio/ogg"),
    "audio/webm": (".webm", "audio/webm"),
    "audio/mp4": (".m4a", "audio/mp4"),
    "audio/m4a": (".m4a", "audio/mp4"),
    "audio/x-m4a": (".m4a", "audio/mp4"),
    "audio/aac": (".aac", "audio/aac"),
    "audio/mpeg": (".mp3", "audio/mpeg"),
    "audio/mp3": (".mp3", "audio/mpeg"),
    "audio/wav": (".wav", "audio/wav"),
    "audio/x-wav": (".wav", "audio/wav"),
    "audio/wave": (".wav", "audio/wav"),
}


def _resolve_voice_memo_ext_and_mime(raw_mime: str | None) -> tuple[str, str]:
    base_mime = (raw_mime or "").split(";", 1)[0].strip().lower()
    if base_mime in _VOICE_MEMO_MIME_MAP:
        return _VOICE_MEMO_MIME_MAP[base_mime]
    if base_mime.startswith("audio/"):
        subtype = re.sub(r"[^a-z0-9]+", "", base_mime.split("/", 1)[1])[:8]
        return (f".{subtype}" if subtype else ".bin", base_mime)
    return (".opus", "audio/ogg")


def _validate_uuid_param(value: str | None, *, default: str | None = None, label: str = "user_id") -> str:
    raw = (value if value is not None else default)
    if raw is None:
        raise HTTPException(status_code=422, detail=f"{label} is required.")
    cleaned = raw.strip()
    try:
        parsed = uuid.UUID(cleaned)
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail=f"Invalid UUID for {label}: {raw!r}"
        ) from exc
    if str(parsed) != cleaned.lower():
        raise HTTPException(
            status_code=422, detail=f"UUID for {label} must be canonical 36-char format: {raw!r}"
        )
    return str(parsed)


_WINDOWS_RESERVED_SLUG_RE = re.compile(
    r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$", re.IGNORECASE
)
_YAML_PLAIN_UNSAFE_RE = re.compile(
    r"""^[-?:,\[\]{}#&*!|>'"%@`~]|^\s|\s$|:\s|:$|\s#|---|^(?:true|false|yes|no|on|off|null|~)$""",
    re.IGNORECASE,
)
_YAML_NUMERIC_LIKE_RE = re.compile(
    r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$"
)
_LINE_BREAK_CTRL_RE = re.compile(r"[\r\n\t\u000b\u000c\u0085\u2028\u2029]+")
_OTHER_CTRL_RE = re.compile(r"[\u0000-\u001f\u007f]+")


def _sanitize_single_line(value: str | None, fallback: str = "") -> str:
    raw = value or ""
    cleaned = _LINE_BREAK_CTRL_RE.sub(" ", raw)
    cleaned = _OTHER_CTRL_RE.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned:
        return cleaned
    if fallback:
        return _sanitize_single_line(fallback, "")
    return ""


def _sanitize_yaml_scalar(value: str | None, fallback: str = "") -> str:
    clean = _sanitize_single_line(value, fallback)
    if not clean:
        return '""'
    if (
        _YAML_PLAIN_UNSAFE_RE.search(clean)
        or _YAML_NUMERIC_LIKE_RE.match(clean)
        or '"' in clean
        or "\\" in clean
    ):
        return json.dumps(clean, ensure_ascii=False)
    return clean


def _sanitize_dossier_slug(slug: str | None, *, fallback_seed: str = "") -> str:
    raw = (slug or "").strip()
    raw = raw.replace("..", "").replace("/", "-").replace("\\", "-")
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", raw).strip("-_")[:96].strip("-_")
    safe_seed = re.sub(r"[^A-Za-z0-9_-]+", "", fallback_seed)
    suffix = (safe_seed or uuid.uuid4().hex)[:8]
    if not cleaned:
        return f"dossier-{suffix}"
    if _WINDOWS_RESERVED_SLUG_RE.fullmatch(cleaned):
        reserved_tag = cleaned.lower()
        max_prefix_len = max(1, 96 - len(f"-{suffix}"))
        prefix = f"dossier-{reserved_tag}"[:max_prefix_len]
        return f"{prefix}-{suffix}"
    return cleaned


def _resolve_llm_provider(cfg: WorkerSettings, llm_override: LLMProvider | None) -> LLMProvider | None:
    if llm_override is not None:
        return llm_override
    if cfg.llm_provider == "offline":
        return None
    if cfg.llm_provider == "gemini_api":
        return GeminiAPIProvider(settings=cfg)
    if cfg.is_offline_mode and not cfg.is_gemini_configured:
        return None
    return AntigravityProvider(settings=cfg)


def _build_dossier_markdown(
    dossier: DossierRow,
    thesis_cards: list[ThesisCardRow],
    articles_by_id: dict[str, StudyArticleRow],
    exported_at: datetime,
) -> str:
    exported_iso = exported_at.isoformat()
    safe_slug = _sanitize_dossier_slug(dossier.slug, fallback_seed=dossier.id)
    safe_title = _sanitize_single_line(dossier.title, safe_slug)
    safe_synthesis = (dossier.evolving_synthesis or "").strip()
    updated_iso = (
        dossier.updated_at.isoformat() if dossier.updated_at is not None else exported_iso
    )

    lines: list[str] = [
        "---",
        f"title: {_sanitize_yaml_scalar(safe_title, safe_slug)}",
        f"domain: {_sanitize_yaml_scalar(dossier.domain, 'general')}",
        f"slug: {_sanitize_yaml_scalar(safe_slug, 'dossier')}",
        f"dossier_id: {_sanitize_yaml_scalar(dossier.id, 'dossier')}",
        f"updated_at: {_sanitize_yaml_scalar(updated_iso, exported_iso)}",
        f"exported_at: {_sanitize_yaml_scalar(exported_iso)}",
        "---",
        "",
        f"# {safe_title}",
        "",
        f"- Dossier Link: [[{safe_slug}]]",
        "",
    ]
    if safe_synthesis:
        lines.extend(["## Evolving Synthesis", "", safe_synthesis, ""])

    lines.extend(["## Thesis Cards", ""])
    for card in thesis_cards:
        article_ref = (card.source_article_id or "article").strip()
        anchor_ref = (card.paragraph_anchor or "p1").strip()
        linked_art = (
            articles_by_id.get(card.source_article_id)
            if card.source_article_id
            else None
        )
        article_suffix = f" ({linked_art.title})" if linked_art else ""

        lines.append(f"### {card.core_claim}")
        lines.append(f"- Dossier: [[{safe_slug}]]")
        lines.append(f"- Source: [[{article_ref}#{anchor_ref}]]{article_suffix}")

        dominoes = [d.strip() for d in card.causal_dominoes if d and d.strip()]
        if dominoes:
            lines.append("- Causal Dominoes:")
            for dom in dominoes:
                lines.append(f"  - -> {dom}")

        if card.counter_steelman and card.counter_steelman.strip():
            lines.append(f"- Counter Steelman: {card.counter_steelman.strip()}")

        expressions = [e.strip() for e in card.key_foreign_expressions if e and e.strip()]
        if expressions:
            links = ", ".join(f"[[{expr}]]" for expr in expressions)
            lines.append(f"- Key Foreign Expressions: {links}")
        lines.append("")

    return "\n".join(lines)


def create_app(
    *,
    settings: WorkerSettings | None = None,
    db: DatabaseStore | None = None,
    r2: R2StorageBackend | None = None,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    transcribe: TranscribeProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    feed_fetcher: Any | None = None,
    audio_fetcher: Any | None = None,
    docling_converter: Any | None = None,
    http_client: Any | None = None,
    sync_mirror: StorageSyncMirror | None = None,
    rate_limiter: TokenBucketRateLimiter | None = None,
    start_scheduler: bool | None = None,
) -> FastAPI:
    """Create configured FastAPI app with dependency injection for offline/test and live modes."""
    cfg = settings or get_settings()
    owns_db = db is None
    _state: dict[str, Any] = {
        "db": db,
        "r2": r2,
        "job_runner": None,
        "scheduler": None,
    }

    def _get_db() -> DatabaseStore:
        if _state["db"] is None:
            _state["db"] = create_db_client(cfg)
        return _state["db"]

    def _get_r2() -> R2StorageBackend:
        if _state["r2"] is None:
            _state["r2"] = create_r2_store(cfg)
        return _state["r2"]

    sync_mirror = sync_mirror or StorageSyncMirror(settings=cfg)
    # Never pin default TTS/Transcribe instances at startup; only pin explicit caller/test injections.
    model_router = ModelRouter(
        settings=cfg,
        tts_provider=tts,
        transcribe_provider=transcribe,
    )
    # ALWAYS pass model_router dynamically when no explicit test llm is injected (never lock llm_provider=None!).
    llm_provider: LLMProvider = llm if llm is not None else model_router

    def _get_tts() -> TTSProvider:
        return tts if tts is not None else model_router.get_tts_provider()

    def _get_transcribe() -> TranscribeProvider:
        return transcribe if transcribe is not None else model_router.get_transcribe_provider()

    fsrs = fsrs_engine or FSRS6Engine()

    def _hydrate_router_from_db(uid: str) -> None:
        try:
            saved = _get_db().get_ai_routing_config(uid)
            routing_raw = saved.get("routing_json") or {}
            if routing_raw:
                parsed = RoutingConfig.model_validate(
                    {**routing_raw, "config_version": int(saved.get("config_version", 1))}
                )
                model_router.update_routing_config(parsed)
        except Exception:
            pass

    def _get_job_runner() -> JobRunner:
        if _state["job_runner"] is None:
            _state["job_runner"] = JobRunner(_get_db(), cfg)
        return _state["job_runner"]

    def _make_daily_pipeline_runner(uid: str):
        async def _run_daily(ctx: JobContext) -> dict[str, Any]:
            ctx.update_checkpoint(stage="ingest")
            ingest_res = await run_ingest_pipeline(
                _get_db(),
                _get_r2(),
                user_id=uid,
                max_l2=3,
                llm=llm_provider,
                tts=_get_tts(),
                transcribe=_get_transcribe(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                feed_fetcher=feed_fetcher,
                audio_fetcher=audio_fetcher,
                docling_converter=docling_converter,
                http_client=http_client,
            )
            ctx.update_checkpoint(stage="digest", l2_count=ingest_res.l2_count)
            digest_res = await run_morning_digest(
                _get_db(),
                _get_r2(),
                user_id=uid,
                llm=llm_provider,
                tts=_get_tts(),
                settings=cfg,
            )
            ctx.update_checkpoint(stage="metabolize", digest_article_id=digest_res.article.id)
            expired = _get_db().metabolize_expired_articles(uid)
            audio_keys = [item[1] for item in expired if item[1]]
            purged_keys: list[str] = []
            if audio_keys:
                try:
                    purged_keys = _get_r2().delete_objects(audio_keys)
                except Exception:
                    purged_keys = []
            for archived_id, _ in expired:
                try:
                    await sync_mirror.purge_article_active_cache(uid, archived_id)
                except Exception:
                    pass
            ctx.update_checkpoint(stage="podcast_feed")
            podcast_url: str | None = None
            try:
                pod_res = await publish_podcast_feed(
                    _get_db(),
                    _get_r2(),
                    user_id=uid,
                    settings=cfg,
                )
                podcast_url = pod_res.feed_url
            except Exception:
                podcast_url = None
            ctx.update_checkpoint(stage="plan_and_metrics")
            try:
                await generate_daily_study_plan(
                    _get_db(), user_id=uid, mode="FOCUS_20M", fsrs_engine=fsrs
                )
                refresh_daily_metrics_snapshot(
                    _get_db(),
                    _get_r2(),
                    user_id=uid,
                    ai_stats=model_router.get_ai_stats_snapshot(),
                )
            except Exception:
                pass
            ctx.update_checkpoint(stage="done")
            return {
                "ingest": ingest_res.model_dump(mode="json"),
                "digest_article_id": digest_res.article.id,
                "archived_ids": [item[0] for item in expired],
                "purged_audio_keys": purged_keys,
                "podcast_feed_url": podcast_url,
            }

        return _run_daily

    async def _periodic_prewarm(uid: str, _owner_run_id: str) -> int:
        try:
            await process_mobile_upload_queue(
                _get_db(),
                _get_r2(),
                user_id=uid,
                llm=llm_provider,
                tts=_get_tts(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                docling_converter=docling_converter,
                http_client=http_client,
            )
        except Exception as exc:
            logger.warning("Periodic mobile upload queue processing failed: %s", exc)
        res = await run_flag_prewarmer(
            _get_db(),
            _get_r2(),
            user_id=uid,
            llm=llm_provider,
            transcribe=_get_transcribe(),
            settings=cfg,
            sync_mirror=sync_mirror,
        )
        return res.processed_count

    def _get_scheduler() -> WorkerScheduler:
        if _state["scheduler"] is None:
            _state["scheduler"] = WorkerScheduler(
                db=_get_db(),
                settings=cfg,
                job_runner=_get_job_runner(),
                fsrs_engine=fsrs,
                daily_pipeline_factory=_make_daily_pipeline_runner,
                prewarm_runner=_periodic_prewarm,
            )
        return _state["scheduler"]

    should_start_scheduler = (
        cfg.enable_background_scheduler if start_scheduler is None else start_scheduler
    )

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        application.state.db = _get_db()
        application.state.r2 = _get_r2()
        _hydrate_router_from_db(cfg.user_id)
        application.state.job_runner = _get_job_runner()
        application.state.scheduler = _get_scheduler()
        if should_start_scheduler:
            application.state.scheduler.start()
        try:
            yield
        finally:
            if _state["scheduler"] is not None:
                await _state["scheduler"].stop()
            if _state["job_runner"] is not None:
                await _state["job_runner"].shutdown()
            if owns_db and _state["db"] is not None:
                _state["db"].close()
                _state["db"] = None

    app = FastAPI(
        title="Polyglot Intel Local Worker API",
        version="3.0.0",
        lifespan=lifespan,
    )
    # Auth runs inside CORS so 401/403/429 responses retain CORS headers for web clients
    app.add_middleware(
        WorkerAuthMiddleware,
        settings=cfg,
        rate_limiter=rate_limiter,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.r2 = r2
    app.state.llm = llm_provider
    app.state.model_router = model_router
    app.state.sync_mirror = sync_mirror
    app.state.tts = _get_tts()
    app.state.transcribe = _get_transcribe()
    app.state.fsrs_engine = fsrs

    # 1. GET /health
    @app.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        active_tts = _get_tts()
        active_tr = _get_transcribe()
        return HealthResponse(
            status="ok",
            cpu_only=cfg.cpu_only,
            mode=cfg.effective_mode,
            providers={
                "llm": llm_provider.provider_name,
                "llm_available": bool(llm_provider.is_available()),
                "tts": active_tts.backend,
                "transcribe": active_tr.model,
                "r2": "local" if cfg.is_offline_mode or not cfg.is_r2_configured else "s3",
                "db": "offline_sqlite" if cfg.is_offline_mode else "supabase",
            },
        )

    # 2. GET /api/articles
    @app.get("/api/articles", response_model=ArticleListResponse)
    def list_articles(
        user_id: str | None = Query(default=None),
        funnel_stage: FunnelStage | None = Query(default=None),
        limit: int = Query(default=50, ge=1, le=200),
    ) -> ArticleListResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        articles = _get_db().list_articles(
            uid, funnel_stage=funnel_stage, limit=limit
        )
        return ArticleListResponse(articles=articles)

    # 3. GET /api/articles/{article_id}/bundle
    @app.get("/api/articles/{article_id}/bundle")
    def get_article_bundle(
        article_id: str,
        user_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        aid = _validate_uuid_param(article_id, label="article_id")
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        article = _get_db().get_article(aid, uid)
        if article is None or not article.r2_bundle_key:
            raise HTTPException(status_code=404, detail=f"Bundle not found for article {aid}")
        try:
            payload = _get_r2().get_json(article.r2_bundle_key)
        except FileNotFoundError as exc:
            raise HTTPException(
                status_code=404, detail=f"Bundle object missing in R2 for article {aid}"
            ) from exc
        bundle = StudyBundle.model_validate(payload)
        return bundle.model_dump(mode="json", by_alias=True)

    # 3b. PATCH /api/articles/{article_id}
    @app.patch("/api/articles/{article_id}", response_model=ArticleResponse)
    def api_update_article(
        article_id: str,
        req: UpdateArticleRequest,
    ) -> ArticleResponse:
        aid = _validate_uuid_param(article_id, label="article_id")
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        db_store = _get_db()
        existing = db_store.get_article(aid, uid)
        if existing is None:
            raise HTTPException(status_code=404, detail=f"Article {aid} not found")

        patch: dict[str, Any] = {}
        if req.read_status is not None:
            patch["read_status"] = req.read_status
        if req.is_pinned is not None:
            patch["is_pinned"] = req.is_pinned
            if req.is_pinned:
                patch["expires_at"] = None
            elif existing.expires_at is None and existing.funnel_stage != "COLD_ARCHIVE":
                profile = db_store.get_user_profile(uid)
                auto_hours = int(
                    (profile.commute_prefs.get("auto_archive_hours", 72))
                    if profile
                    else 72
                )
                patch["expires_at"] = datetime.now(timezone.utc) + timedelta(
                    hours=auto_hours
                )

        updated = db_store.update_article(aid, uid, patch)
        return ArticleResponse(article=updated)

    # 3c. DELETE /api/articles/{article_id}
    @app.delete("/api/articles/{article_id}")
    def api_delete_article(
        article_id: str,
        user_id: str | None = Query(default=None),
    ) -> dict[str, bool]:
        aid = _validate_uuid_param(article_id, label="article_id")
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        deleted = _get_db().delete_article(aid, uid)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Article {aid} not found")
        return {"deleted": True}

    # 4. POST /api/ingest/url
    @app.post("/api/ingest/url", response_model=ArticleBundleResponse)
    async def api_ingest_url(req: IngestUrlRequest) -> ArticleBundleResponse:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        try:
            return await ingest_url(
                _get_db(),
                _get_r2(),
                url=req.url,
                user_id=uid,
                domain=req.domain,
                lang=req.lang,
                title=req.title,
                is_pinned=req.is_pinned,
                llm=llm_provider,
                tts=_get_tts(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                docling_converter=docling_converter,
                http_client=http_client,
            )
        except IngestFetchError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 5. POST /api/ingest/bookmarklet
    @app.post("/api/ingest/bookmarklet", response_model=ArticleBundleResponse)
    async def api_ingest_bookmarklet(
        req: IngestBookmarkletRequest,
    ) -> ArticleBundleResponse:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        try:
            return await ingest_bookmarklet(
                _get_db(),
                _get_r2(),
                url=req.url,
                user_id=uid,
                title=req.title,
                content_text=req.content_text,
                domain=req.domain,
                lang=req.lang,
                llm=llm_provider,
                tts=_get_tts(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                http_client=http_client,
            )
        except IngestFetchError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 6. POST /api/ingest/pdf
    @app.post("/api/ingest/pdf", response_model=ArticleBundleResponse)
    async def api_ingest_pdf(
        file: UploadFile = File(...),
        user_id: str | None = Form(default=None),
        domain: Domain | None = Form(default=None),
        lang: BundleLang | None = Form(default=None),
        title: str | None = Form(default=None),
    ) -> ArticleBundleResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        pdf_bytes = await file.read()
        if not pdf_bytes:
            raise HTTPException(status_code=422, detail="Uploaded PDF file is empty.")
        if not pdf_bytes.lstrip().startswith(b"%PDF"):
            raise HTTPException(
                status_code=422,
                detail="Invalid PDF payload: missing %PDF magic header.",
            )
        try:
            return await ingest_pdf_bytes(
                _get_db(),
                _get_r2(),
                pdf_bytes=pdf_bytes,
                filename=file.filename or "document.pdf",
                user_id=uid,
                domain=domain,
                lang=lang,
                title=title,
                llm=llm_provider,
                tts=_get_tts(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                docling_converter=docling_converter,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 7. POST /api/pipelines/run-ingest (202 Accepted + job_id via JobRunner; ?sync=true for direct wait)
    @app.post("/api/pipelines/run-ingest")
    async def api_run_ingest(
        req: RunIngestRequest | None = Body(default=None),
        sync: bool = Query(default=False),
    ) -> Response:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )
        max_l2 = req.max_l2 if req else 3
        if max_l2 < 1:
            raise HTTPException(status_code=422, detail="max_l2 must be >= 1")

        async def _exec(ctx: JobContext) -> dict[str, Any]:
            ctx.update_checkpoint(stage="ingest", max_l2=max_l2)
            res = await run_ingest_pipeline(
                _get_db(),
                _get_r2(),
                user_id=uid,
                max_l2=max_l2,
                llm=llm_provider,
                tts=_get_tts(),
                transcribe=_get_transcribe(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                feed_fetcher=feed_fetcher,
                audio_fetcher=audio_fetcher,
                docling_converter=docling_converter,
                http_client=http_client,
            )
            ctx.update_checkpoint(stage="done", l2_count=res.l2_count)
            return res.model_dump(mode="json")

        if sync:
            try:
                res = await run_ingest_pipeline(
                    _get_db(),
                    _get_r2(),
                    user_id=uid,
                    max_l2=max_l2,
                    llm=llm_provider,
                    tts=_get_tts(),
                    transcribe=_get_transcribe(),
                    fsrs_engine=fsrs,
                    settings=cfg,
                    sync_mirror=sync_mirror,
                    feed_fetcher=feed_fetcher,
                    audio_fetcher=audio_fetcher,
                    docling_converter=docling_converter,
                    http_client=http_client,
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            return JSONResponse(status_code=200, content=res.model_dump(mode="json"))

        accepted = await _get_job_runner().submit_job(
            user_id=uid,
            job_key=JobRunner.build_adhoc_job_key(uid, "run_ingest"),
            job_type="run_ingest",
            runner=_exec,
        )
        return JSONResponse(status_code=202, content=accepted.model_dump(mode="json"))

    # 8. POST /api/pipelines/run-morning-digest (202 Accepted + job_id)
    @app.post("/api/pipelines/run-morning-digest")
    async def api_run_morning_digest(
        req: UserScopedRequest | None = Body(default=None),
        sync: bool = Query(default=False),
    ) -> Response:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )

        async def _exec(ctx: JobContext) -> dict[str, Any]:
            ctx.update_checkpoint(stage="morning_digest")
            res = await run_morning_digest(
                _get_db(),
                _get_r2(),
                user_id=uid,
                llm=llm_provider,
                tts=_get_tts(),
                settings=cfg,
            )
            ctx.update_checkpoint(stage="done", article_id=res.article.id)
            return res.model_dump(mode="json")

        if sync:
            res = await run_morning_digest(
                _get_db(),
                _get_r2(),
                user_id=uid,
                llm=llm_provider,
                tts=_get_tts(),
                settings=cfg,
            )
            return JSONResponse(status_code=200, content=res.model_dump(mode="json"))

        accepted = await _get_job_runner().submit_job(
            user_id=uid,
            job_key=JobRunner.build_adhoc_job_key(uid, "run_morning_digest"),
            job_type="run_morning_digest",
            runner=_exec,
        )
        return JSONResponse(status_code=202, content=accepted.model_dump(mode="json"))

    # 9. POST /api/pipelines/run-flag-prewarmer (202 Accepted + job_id)
    @app.post("/api/pipelines/run-flag-prewarmer")
    async def api_run_flag_prewarmer(
        req: UserScopedRequest | None = Body(default=None),
        sync: bool = Query(default=False),
    ) -> Response:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )

        async def _exec(ctx: JobContext) -> dict[str, Any]:
            ctx.update_checkpoint(stage="flag_prewarmer")
            res = await run_flag_prewarmer(
                _get_db(),
                _get_r2(),
                user_id=uid,
                llm=llm_provider,
                transcribe=_get_transcribe(),
                settings=cfg,
                sync_mirror=sync_mirror,
            )
            ctx.update_checkpoint(stage="done", processed_count=res.processed_count)
            return res.model_dump(mode="json")

        if sync:
            try:
                res = await run_flag_prewarmer(
                    _get_db(),
                    _get_r2(),
                    user_id=uid,
                    llm=llm_provider,
                    transcribe=_get_transcribe(),
                    settings=cfg,
                    sync_mirror=sync_mirror,
                )
            except PermissionError as exc:
                raise HTTPException(status_code=403, detail=str(exc)) from exc
            return JSONResponse(status_code=200, content=res.model_dump(mode="json"))

        accepted = await _get_job_runner().submit_job(
            user_id=uid,
            job_key=JobRunner.build_adhoc_job_key(uid, "run_flag_prewarmer"),
            job_type="run_flag_prewarmer",
            runner=_exec,
        )
        return JSONResponse(status_code=202, content=accepted.model_dump(mode="json"))

    # 10. POST /api/pipelines/metabolize (202 Accepted + job_id)
    @app.post("/api/pipelines/metabolize")
    async def api_metabolize(
        req: UserScopedRequest | None = Body(default=None),
        sync: bool = Query(default=False),
    ) -> Response:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )

        async def _do_metabolize() -> MetabolizeResponse:
            expired = _get_db().metabolize_expired_articles(uid)
            archived_ids = [item[0] for item in expired]
            audio_keys = [item[1] for item in expired if item[1]]
            purged_keys: list[str] = []
            if audio_keys:
                try:
                    purged_keys = _get_r2().delete_objects(audio_keys)
                except Exception:
                    purged_keys = []
            for archived_id, _ in expired:
                try:
                    await sync_mirror.purge_article_active_cache(uid, archived_id)
                except Exception:
                    pass
            return MetabolizeResponse(
                archived_ids=archived_ids, purged_audio_keys=purged_keys
            )

        if sync:
            return JSONResponse(
                status_code=200, content=(await _do_metabolize()).model_dump(mode="json")
            )

        async def _exec(ctx: JobContext) -> dict[str, Any]:
            ctx.update_checkpoint(stage="metabolize")
            res = await _do_metabolize()
            ctx.update_checkpoint(stage="done", archived=len(res.archived_ids))
            return res.model_dump(mode="json")

        accepted = await _get_job_runner().submit_job(
            user_id=uid,
            job_key=JobRunner.build_adhoc_job_key(uid, "metabolize"),
            job_type="metabolize",
            runner=_exec,
        )
        return JSONResponse(status_code=202, content=accepted.model_dump(mode="json"))

    # 10b. POST /api/pipelines/run-daily (Unified full daily pipeline via JobRunner -> 202 + job_id)
    @app.post(
        "/api/pipelines/run-daily",
        status_code=202,
        response_model=JobAcceptedResponse,
    )
    async def api_run_daily(
        req: UserScopedRequest | None = Body(default=None),
    ) -> JobAcceptedResponse:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )
        # Align daily job_key date strictly with configured local schedule_timezone (matches WorkerScheduler!)
        date_str = cfg.local_date_str()
        return await _get_job_runner().submit_job(
            user_id=uid,
            job_key=JobRunner.build_daily_job_key(uid, date_str),
            job_type="daily_pipeline",
            runner=_make_daily_pipeline_runner(uid),
            initial_checkpoint={"date": date_str, "trigger": "manual"},
        )

    # 10b-2. POST /api/pipelines/process-mobile-queue (Process mobile lightweight captures -> full PC L2)
    @app.post("/api/pipelines/process-mobile-queue")
    async def api_process_mobile_queue(
        req: UserScopedRequest | None = Body(default=None),
        sync: bool = Query(default=False),
    ) -> Response:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )

        async def _run_queue() -> dict[str, Any]:
            return await process_mobile_upload_queue(
                _get_db(),
                _get_r2(),
                user_id=uid,
                llm=llm_provider,
                tts=_get_tts(),
                fsrs_engine=fsrs,
                settings=cfg,
                sync_mirror=sync_mirror,
                docling_converter=docling_converter,
                http_client=http_client,
            )

        if sync:
            return JSONResponse(status_code=200, content=await _run_queue())

        async def _exec(ctx: JobContext) -> dict[str, Any]:
            ctx.update_checkpoint(stage="mobile_queue")
            res = await _run_queue()
            ctx.update_checkpoint(stage="done", processed_count=res["processed_count"])
            return res

        accepted = await _get_job_runner().submit_job(
            user_id=uid,
            job_key=JobRunner.build_adhoc_job_key(uid, "process_mobile_queue"),
            job_type="process_mobile_queue",
            runner=_exec,
        )
        return JSONResponse(status_code=202, content=accepted.model_dump(mode="json"))

    # 10c. GET /api/jobs/{job_id}
    @app.get("/api/jobs/{job_id}", response_model=WorkerJobRunRow)
    def api_get_job(
        job_id: str,
        user_id: str | None = Query(default=None),
    ) -> WorkerJobRunRow:
        jid = _validate_uuid_param(job_id, label="job_id")
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        row = _get_job_runner().get_job(jid, uid)
        if row is None:
            raise HTTPException(status_code=404, detail=f"Job {jid} not found")
        return row

    # 10d. GET /api/worker/status
    @app.get("/api/worker/status", response_model=WorkerStatusResponse)
    def api_worker_status(
        user_id: str | None = Query(default=None),
    ) -> WorkerStatusResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        return _get_scheduler().get_status(uid)

    # 10e. GET /api/worker/models (M2 model discovery across Google + OpenAI-compat + custom)
    @app.get("/api/worker/models")
    async def api_worker_models() -> dict[str, Any]:
        return await model_router.discover_models()

    # 10f. GET /api/worker/ai-config (Sanitized 5-slot routing + masked local secrets + circuits)
    @app.get("/api/worker/ai-config")
    def api_get_ai_config(
        user_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        _hydrate_router_from_db(uid)
        payload = model_router.get_sanitized_config()
        payload["morphology"] = morphology_capabilities()
        return payload

    # 10g. POST /api/worker/ai-config (Update 5-slot routing + local-only secrets + trusted base_url)
    @app.post("/api/worker/ai-config")
    def api_update_ai_config(
        body: dict[str, Any] = Body(...),
    ) -> dict[str, Any]:
        uid = _validate_uuid_param(body.get("user_id"), default=cfg.user_id, label="user_id")
        routing_payload = body.get("routing") or {}
        approve_base_url = bool(body.get("approve_openai_base_url", False))
        gemini_key = body.get("gemini_api_key")
        openai_key = body.get("openai_compat_api_key")

        try:
            merged_routing = {**model_router.config.model_dump(mode="json"), **routing_payload}
            candidate_cfg = RoutingConfig.model_validate(merged_routing)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"Invalid routing config: {exc}") from exc

        # Enforce TrustedEndpointStore SSRF guard before persisting any OpenAI-compat base_url
        urls_to_check: list[str] = []
        if candidate_cfg.openai_compat_base_url:
            urls_to_check.append(candidate_cfg.openai_compat_base_url)
        for slot in ("fast", "batch", "deep"):
            tgt = getattr(candidate_cfg, slot)
            if tgt.provider == "openai_compat" and tgt.base_url:
                urls_to_check.append(tgt.base_url)

        for raw_url in urls_to_check:
            if not model_router.trusted_endpoints.is_allowed(raw_url):
                if approve_base_url:
                    try:
                        model_router.trusted_endpoints.approve_origin(raw_url)
                    except EndpointNotTrustedError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                else:
                    raise HTTPException(
                        status_code=400,
                        detail=(
                            f"Untrusted OpenAI-compatible base_url {raw_url!r}. "
                            "Explicitly confirm approve_openai_base_url=true on this trusted host."
                        ),
                    )

        updated_cfg = model_router.update_routing_config(
            candidate_cfg,
            gemini_api_key=gemini_key if isinstance(gemini_key, str) else None,
            openai_compat_api_key=openai_key if isinstance(openai_key, str) else None,
            approve_openai_base_url=approve_base_url,
        )
        # Persist ONLY non-secret routing config to DB (keys stay in OS keyring / local 0600 file!)
        _get_db().upsert_ai_routing_config(
            uid,
            updated_cfg.model_dump(mode="json"),
            config_version=updated_cfg.config_version,
        )
        out = model_router.get_sanitized_config()
        out["morphology"] = morphology_capabilities()
        return out

    # 10h. GET /api/worker/podcast-url (Private-token RSS subscription URL + R2 lifecycle check)
    @app.get("/api/worker/podcast-url")
    def api_get_podcast_url(
        user_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        row = _get_db().get_ai_routing_config(uid)
        token = str(row["podcast_feed_token"])
        is_live = not cfg.is_offline_mode and bool(cfg.supabase_url) and bool(cfg.supabase_service_role_key)
        feed_url = build_podcast_public_url(
            supabase_url=cfg.supabase_url,
            feed_token=token,
            offline_mode=not is_live,
        )
        return {
            "feed_url": feed_url,
            "bucket": PODCAST_BUCKET,
            "token_preview": f"{token[:6]}...{token[-4:]}" if len(token) >= 12 else "****",
            "r2_lifecycle": configure_r2_abort_multipart_lifecycle(_get_r2()),
        }

    # 10i. POST /api/worker/podcast-token/rotate (Rotate private podcast RSS token & republish)
    @app.post("/api/worker/podcast-token/rotate")
    async def api_rotate_podcast_token(
        req: UserScopedRequest | None = Body(default=None),
    ) -> dict[str, Any]:
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )
        new_token = _get_db().rotate_podcast_feed_token(uid)
        pub = await publish_podcast_feed(
            _get_db(),
            _get_r2(),
            user_id=uid,
            settings=cfg,
        )
        return {
            "feed_url": pub.feed_url,
            "item_count": pub.item_count,
            "token_preview": f"{new_token[:6]}...{new_token[-4:]}",
        }

    # 11. GET /api/commute/inbox
    @app.get("/api/commute/inbox", response_model=CommuteInboxResponse)
    def api_commute_inbox(
        user_id: str | None = Query(default=None),
        inbox_status: InboxStatus | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=500),
    ) -> CommuteInboxResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        flags = _get_db().list_commute_flags(
            uid, inbox_status=inbox_status, limit=limit
        )
        return CommuteInboxResponse(flags=flags)

    # 12. POST /api/commute/flags
    @app.post("/api/commute/flags", response_model=CreateCommuteFlagResponse)
    def api_create_commute_flag(
        req: CreateCommuteFlagRequest,
    ) -> CreateCommuteFlagResponse:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        article = _get_db().get_article(req.article_id, uid)
        if article is None:
            raise HTTPException(
                status_code=404, detail=f"Article {req.article_id} not found"
            )

        flag_id = (
            _deterministic_flag_id(uid, req.event_id)
            if req.event_id
            else str(uuid.uuid4())
        )

        db_store = _get_db()
        if req.event_id and db_store.has_processed_event(uid, req.event_id):
            existing = db_store.get_commute_flag(flag_id, uid)
            if existing is not None:
                return CreateCommuteFlagResponse(flag=existing)

        memo_r2_key: str | None = None
        if req.voice_memo_base64:
            try:
                memo_bytes = base64.b64decode(req.voice_memo_base64, validate=True)
            except Exception as exc:
                raise HTTPException(
                    status_code=422, detail="Invalid base64 voice_memo_base64 payload"
                ) from exc
            if memo_bytes:
                memo_ext, memo_mime = _resolve_voice_memo_ext_and_mime(
                    req.voice_memo_mime_type
                )
                base_memo_key = build_memo_audio_key(uid, flag_id)
                memo_r2_key = (
                    base_memo_key
                    if memo_ext == ".opus"
                    else f"{base_memo_key[:-5]}{memo_ext}"
                )
                _get_r2().put_bytes(memo_r2_key, memo_bytes, content_type=memo_mime)

        # SPEC.md §3: flagging an article automatically pins it (is_pinned=True, expires_at=None)
        _get_db().update_article(
            req.article_id,
            uid,
            {"is_pinned": True, "expires_at": None},
        )

        row = CommuteFlagRow(
            id=flag_id,
            user_id=uid,
            article_id=req.article_id,
            paragraph_id=req.paragraph_id,
            sentence_id=req.sentence_id,
            selected_text=req.selected_text,
            audio_sec=req.audio_sec,
            track_hint=req.track_hint,
            voice_memo_r2_key=memo_r2_key,
            inbox_status="pending",
            created_at=datetime.now(timezone.utc),
        )
        saved_flag, _ = _get_db().create_commute_flag(row, event_id=req.event_id)
        return CreateCommuteFlagResponse(flag=saved_flag)

    # 12b. PATCH /api/commute/flags/{flag_id}
    @app.patch("/api/commute/flags/{flag_id}", response_model=CreateCommuteFlagResponse)
    def api_update_commute_flag(
        flag_id: str,
        req: UpdateCommuteFlagRequest,
    ) -> CreateCommuteFlagResponse:
        fid = _validate_uuid_param(flag_id, label="flag_id")
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        try:
            updated = _get_db().update_commute_flag(
                fid, uid, {"inbox_status": req.inbox_status}
            )
        except KeyError as exc:
            raise HTTPException(
                status_code=404, detail=f"CommuteFlag {fid} not found"
            ) from exc
        return CreateCommuteFlagResponse(flag=updated)

    # 13. POST /api/fsrs/events
    @app.post("/api/fsrs/events", response_model=FsrsEventsResponse)
    def api_fsrs_events(req: FsrsEventsRequest) -> FsrsEventsResponse:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        db_store = _get_db()
        db_store.ensure_default_profile(UserCognitiveProfile(user_id=uid))
        scoped_req = req.model_copy(update={"user_id": uid})
        try:
            return fsrs.apply_events(db_store, scoped_req)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 14. POST /api/workbench/track-a
    @app.post("/api/workbench/track-a", response_model=TrackAResponse)
    async def api_track_a(req: TrackARequest) -> TrackAResponse:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        resolved_lang: CoreLang = req.lang or "en"
        if req.lang is None and req.article_id:
            art = _get_db().get_article(req.article_id, uid)
            if art and art.lang in ("en", "ja", "de"):
                resolved_lang = art.lang

        if llm_provider is not None and llm_provider.is_available():
            prompt = (
                f"Track A linguistic breakdown ({resolved_lang}):\n"
                f"Selected text: {req.selected_text}\n"
                f"Question: {req.question or 'Compare formal news register vs cafe spoken register and flag false friends.'}"
            )
            try:
                return await llm_provider.generate_structured(prompt, TrackAResponse)
            except Exception:
                pass

        return build_offline_track_a(
            selected_text=req.selected_text,
            lang=resolved_lang,
            question=req.question,
        )

    # 15. POST /api/workbench/track-b
    @app.post("/api/workbench/track-b", response_model=TrackBResponse)
    async def api_track_b(req: TrackBRequest) -> TrackBResponse:
        _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        if llm_provider is not None and llm_provider.is_available():
            prompt = (
                f"Track B {req.domain} critical reasoning ({req.chip_type or 'general'}):\n"
                f"Question: {req.question}\n"
                f"Context: {req.context_text or ''}"
            )
            try:
                return await llm_provider.generate_structured(prompt, TrackBResponse)
            except Exception:
                pass

        return build_offline_track_b(
            domain=req.domain,
            selected_text=req.context_text or req.question,
            question=req.question,
            chip_type=req.chip_type,
            context_text=req.context_text,
        )

    # 16. POST /api/tts/preview
    @app.post("/api/tts/preview", response_model=TtsPreviewResponse)
    async def api_tts_preview(req: TtsPreviewRequest) -> TtsPreviewResponse:
        try:
            opus_bytes, duration_sec = await _get_tts().synthesize_preview(
                req.text,
                lang=req.lang,
                style=req.style,
                voice=req.voice,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return TtsPreviewResponse(
            mime_type="audio/ogg",
            audio_base64=base64.b64encode(opus_bytes).decode("ascii"),
            duration_sec=round(max(0.0, duration_sec), 4),
        )

    # 17. GET /api/dossiers
    @app.get("/api/dossiers", response_model=DossierListResponse)
    def api_list_dossiers(
        user_id: str | None = Query(default=None),
        domain: Domain | None = Query(default=None),
    ) -> DossierListResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        dossiers = _get_db().list_dossiers(uid, domain=domain)
        thesis_cards = _get_db().list_thesis_cards(uid)
        return DossierListResponse(dossiers=dossiers, thesis_cards=thesis_cards)

    # 18. POST /api/dossiers/purify
    @app.post("/api/dossiers/purify", response_model=DossierPurifyResponse)
    def api_purify_dossier(req: DossierPurifyRequest) -> DossierPurifyResponse:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        now_utc = datetime.now(timezone.utc)
        _get_db().ensure_default_profile(UserCognitiveProfile(user_id=uid))

        article = _get_db().get_article(req.article_id, uid)
        if article is None:
            raise HTTPException(
                status_code=404, detail=f"Article {req.article_id} not found"
            )
        default_lang: CoreLang = (
            article.lang if article.lang in ("en", "ja", "de") else "en"
        )

        clean_title = (req.dossier_title or "").strip()
        safe_slug = _sanitize_dossier_slug(
            req.dossier_slug or clean_title or req.domain,
            fallback_seed=req.article_id,
        )
        existing_dossier = _get_db().get_dossier_by_slug(uid, safe_slug)
        if existing_dossier is not None:
            synthesis_parts = [
                existing_dossier.evolving_synthesis or "",
                req.core_claim,
            ]
            new_synthesis = " | ".join(p.strip() for p in synthesis_parts if p.strip())
            dossier = _get_db().upsert_dossier(
                existing_dossier.model_copy(
                    update={
                        "title": clean_title or existing_dossier.title,
                        "evolving_synthesis": new_synthesis,
                        "updated_at": now_utc,
                    }
                )
            )
        else:
            dossier = _get_db().upsert_dossier(
                DossierRow(
                    id=str(uuid.uuid4()),
                    user_id=uid,
                    slug=safe_slug,
                    title=clean_title or safe_slug,
                    domain=req.domain,
                    evolving_synthesis=req.core_claim.strip(),
                    updated_at=now_utc,
                )
            )

        thesis_card = _get_db().upsert_thesis_card(
            ThesisCardRow(
                id=str(uuid.uuid4()),
                user_id=uid,
                dossier_id=dossier.id,
                source_article_id=req.article_id,
                paragraph_anchor=req.paragraph_anchor,
                core_claim=req.core_claim.strip(),
                causal_dominoes=list(req.causal_dominoes),
                counter_steelman=req.counter_steelman,
                key_foreign_expressions=list(req.key_foreign_expressions),
                fsrs_stability=3.0,
                next_review_at=now_utc + timedelta(days=3),
                fsrs_card_raw={},
                created_at=now_utc,
            )
        )

        # Tolerate PurifyModal.tsx minimal payloads: lemmas=[{"lemma": "..."}]
        lexical_updates: list[LexicalLedgerRow] = []
        for item in req.lemmas:
            raw_lemma = str(item.get("lemma", "")).strip()
            if not raw_lemma:
                continue
            item_lang = item.get("lang")
            resolved_lang: CoreLang = (
                item_lang if item_lang in ("en", "ja", "de") else default_lang
            )
            existing_lex = _get_db().get_lexical_entry(uid, resolved_lang, raw_lemma)
            gloss = str(item.get("zh_core_gloss") or "").strip() or "(待补充)"
            spoken = item.get("spoken_counterpart")
            ff_note = item.get("false_friend_note")
            if existing_lex is not None:
                updated_lex = _get_db().upsert_lexical_entry(
                    existing_lex.model_copy(
                        update={
                            "zh_core_gloss": (
                                gloss
                                if existing_lex.zh_core_gloss == "(待补充)" and gloss != "(待补充)"
                                else existing_lex.zh_core_gloss
                            ),
                            "spoken_counterpart": spoken or existing_lex.spoken_counterpart,
                            "false_friend_note": ff_note or existing_lex.false_friend_note,
                        }
                    )
                )
            else:
                updated_lex = _get_db().upsert_lexical_entry(
                    LexicalLedgerRow(
                        id=str(uuid.uuid4()),
                        user_id=uid,
                        lang=resolved_lang,
                        lemma=raw_lemma,
                        surface_forms=[raw_lemma],
                        pos_or_kind="vocab",
                        zh_core_gloss=gloss,
                        spoken_counterpart=spoken,
                        false_friend_note=ff_note,
                        scaffold_tier=0,
                        fsrs_state=0,
                        fsrs_stability=0.0,
                        fsrs_difficulty=5.0,
                        next_review_at=now_utc,
                    )
                )
            lexical_updates.append(updated_lex)

        return DossierPurifyResponse(
            dossier=dossier,
            thesis_card=thesis_card,
            lexical_updates=lexical_updates,
        )

    # 19. POST /api/dossiers/{dossier_id}/export-markdown
    @app.post(
        "/api/dossiers/{dossier_id}/export-markdown",
        response_model=ExportMarkdownResponse,
    )
    async def api_export_dossier_markdown(
        dossier_id: str,
        req: UserScopedRequest | None = Body(default=None),
    ) -> ExportMarkdownResponse:
        did = _validate_uuid_param(dossier_id, label="dossier_id")
        uid = _validate_uuid_param(
            req.user_id if req else None, default=cfg.user_id, label="user_id"
        )
        dossier = _get_db().get_dossier(did, uid)
        if dossier is None:
            raise HTTPException(status_code=404, detail=f"Dossier {did} not found")

        # Strict slug sanitization + resolved is_relative_to containment check
        safe_slug = _sanitize_dossier_slug(dossier.slug, fallback_seed=dossier.id)

        vault_dir = cfg.resolved_vault_export_dir.resolve()
        vault_dir.mkdir(parents=True, exist_ok=True)
        target_path = (vault_dir / f"{safe_slug}.md").resolve()
        if not target_path.is_relative_to(vault_dir):
            raise HTTPException(
                status_code=400, detail="Resolved export path escapes vault_export_dir"
            )

        cards = _get_db().list_thesis_cards(uid, dossier_id=did)
        articles = _get_db().list_articles(uid, limit=200)
        articles_by_id = {a.id: a for a in articles}
        exported_at = datetime.now(timezone.utc)

        markdown = _build_dossier_markdown(dossier, cards, articles_by_id, exported_at)
        target_path.write_text(markdown, encoding="utf-8")
        try:
            await sync_mirror.mirror_vault_markdown(uid, safe_slug, markdown)
        except Exception as exc:
            logger.warning("polyglot-sync vault mirror failed for %s: %s", safe_slug, exc)

        for card in cards:
            _get_db().update_thesis_card(
                card.id, uid, {"exported_md_at": exported_at}
            )

        return ExportMarkdownResponse(
            file_path=str(target_path),
            markdown=markdown,
            exported_md_at=exported_at,
        )

    # 20. GET /api/dashboard/metrics (M3 real daily_metrics_snapshots — ZERO synthetic formulas!)
    @app.get("/api/dashboard/metrics", response_model=DashboardMetricsResponse)
    def api_dashboard_metrics(
        user_id: str | None = Query(default=None),
    ) -> DashboardMetricsResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        return build_dashboard_metrics_response(
            _get_db(),
            _get_r2(),
            user_id=uid,
            ai_stats=model_router.get_ai_stats_snapshot(),
        )

    # 20b. GET /api/plans/today (M3 daily adaptive study planner: 10m / 20m / 45m)
    @app.get("/api/plans/today", response_model=DailyStudyPlanRow)
    async def api_daily_study_plan(
        user_id: str | None = Query(default=None),
        mode: StudyPlanMode = Query(default="FOCUS_20M"),
    ) -> DailyStudyPlanRow:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        return await generate_daily_study_plan(
            _get_db(),
            user_id=uid,
            mode=mode,
            llm=llm_provider,
            fsrs_engine=fsrs,
        )

    # 20c. POST /api/telemetry/reading-session (M3 real WPM & focus minutes excluding audio)
    @app.post("/api/telemetry/reading-session", response_model=DailyMetricsSnapshotRow)
    def api_reading_session_telemetry(
        req: ReadingSessionTelemetryRequest,
    ) -> DailyMetricsSnapshotRow:
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        return record_reading_session(_get_db(), user_id=uid, req=req)

    # 20d. POST /api/articles/{article_id}/translate-sentence (M3 real-time sentence translation write-back)
    @app.post(
        "/api/articles/{article_id}/translate-sentence",
        response_model=TranslateSentenceResponse,
    )
    async def api_translate_sentence(
        article_id: str,
        req: TranslateSentenceRequest,
    ) -> TranslateSentenceResponse:
        aid = _validate_uuid_param(article_id, label="article_id")
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        db_store = _get_db()
        article = db_store.get_article(aid, uid)
        if article is None or not article.r2_bundle_key:
            raise HTTPException(status_code=404, detail=f"Bundle not found for article {aid}")
        try:
            payload = _get_r2().get_json(article.r2_bundle_key)
        except FileNotFoundError as exc:
            raise HTTPException(
                status_code=404, detail=f"Bundle object missing in R2 for article {aid}"
            ) from exc

        bundle = StudyBundle.model_validate(payload)
        target_raw = req.raw_text
        found_sent = False
        paragraph_text: str | None = None
        prev_sentence: str | None = None
        next_sentence: str | None = None

        for p_idx, para in enumerate(bundle.paragraphs):
            for s_idx, sent in enumerate(para.sentences):
                if sent.sid == req.sentence_id:
                    found_sent = True
                    target_raw = target_raw or sent.rawText
                    paragraph_text = " ".join(s.rawText for s in para.sentences)
                    if s_idx > 0:
                        prev_sentence = para.sentences[s_idx - 1].rawText
                    elif p_idx > 0 and bundle.paragraphs[p_idx - 1].sentences:
                        prev_sentence = bundle.paragraphs[p_idx - 1].sentences[-1].rawText
                    if s_idx + 1 < len(para.sentences):
                        next_sentence = para.sentences[s_idx + 1].rawText
                    elif p_idx + 1 < len(bundle.paragraphs) and bundle.paragraphs[p_idx + 1].sentences:
                        next_sentence = bundle.paragraphs[p_idx + 1].sentences[0].rawText
                    break
            if found_sent:
                break
        if not found_sent and not target_raw:
            raise HTTPException(
                status_code=404, detail=f"Sentence {req.sentence_id} not found in article {aid}"
            )
        core_lang: CoreLang = bundle.lang if bundle.lang in ("en", "ja", "de") else "en"
        zh_text, plain_l2, status, meta = await translate_sentence_realtime(
            target_raw or "",
            lang=core_lang,
            mode=req.mode,
            llm=llm_provider,
            article_title=bundle.title,
            paragraph_text=paragraph_text,
            prev_sentence=prev_sentence,
            next_sentence=next_sentence,
            glossary=(
                bundle.articleOverview.glossary
                if bundle.articleOverview is not None
                else None
            ),
        )

        # Write back updated sentence translation to BOTH R2 and polyglot-sync & bump bundle_updated_at!
        if found_sent and zh_text:
            updated_paras = []
            for para in bundle.paragraphs:
                new_sents = []
                for sent in para.sentences:
                    if sent.sid == req.sentence_id:
                        new_sents.append(
                            sent.model_copy(
                                update={
                                    "zhTranslation": zh_text,
                                    "plainL2Paraphrase": plain_l2 or sent.plainL2Paraphrase,
                                    "translationStatus": status,
                                }
                            )
                        )
                    else:
                        new_sents.append(sent)
                updated_paras.append(para.model_copy(update={"sentences": new_sents}))
            updated_bundle = bundle.model_copy(update={"paragraphs": updated_paras})
            await write_bundle_and_mirror(
                _get_r2(),
                article_id=aid,
                bundle=updated_bundle,
                user_id=uid,
                sync_mirror=sync_mirror,
                settings=cfg,
                r2_bundle_key=article.r2_bundle_key,
                db=db_store,
            )

        return TranslateSentenceResponse(
            article_id=aid,
            sentence_id=req.sentence_id,
            zh_translation=zh_text,
            plain_l2_paraphrase=plain_l2,
            translation_status=status,
            ai_meta=meta,
        )

    # 20d-2. POST /api/articles/{article_id}/lookup-word (Live contextual word/phrase lookup + bundle write-back)
    @app.post(
        "/api/articles/{article_id}/lookup-word",
        response_model=LookupWordResponse,
    )
    async def api_lookup_word(
        article_id: str,
        req: LookupWordRequest,
    ) -> LookupWordResponse:
        aid = _validate_uuid_param(article_id, label="article_id")
        uid = _validate_uuid_param(req.user_id, default=cfg.user_id, label="user_id")
        db_store = _get_db()
        article = db_store.get_article(aid, uid)
        if article is None or not article.r2_bundle_key:
            raise HTTPException(status_code=404, detail=f"Bundle not found for article {aid}")
        try:
            payload = _get_r2().get_json(article.r2_bundle_key)
        except FileNotFoundError as exc:
            raise HTTPException(
                status_code=404, detail=f"Bundle object missing in R2 for article {aid}"
            ) from exc

        bundle = StudyBundle.model_validate(payload)
        result, bundle_mutated = await lookup_word_in_context(
            bundle,
            req,
            llm=llm_provider,
        )
        if bundle_mutated:
            await write_bundle_and_mirror(
                _get_r2(),
                article_id=aid,
                bundle=bundle,
                user_id=uid,
                sync_mirror=sync_mirror,
                settings=cfg,
                r2_bundle_key=article.r2_bundle_key,
                db=db_store,
            )
        return result

    # 20e. GET /api/error-profile & POST /api/error-profile/apply (M3 n>=10 weekly error profiler)
    @app.get("/api/error-profile", response_model=ErrorProfileAdvisoryResponse)
    def api_error_profile(
        user_id: str | None = Query(default=None),
    ) -> ErrorProfileAdvisoryResponse:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        return build_error_profile_advisory(_get_db(), user_id=uid)

    @app.post("/api/error-profile/apply")
    def api_apply_error_profile(
        body: dict[str, Any] = Body(default={}),
    ) -> dict[str, Any]:
        uid = _validate_uuid_param(body.get("user_id"), default=cfg.user_id, label="user_id")
        action = str(body.get("action") or "accept").strip().lower()
        if action not in ("accept", "revert"):
            raise HTTPException(status_code=422, detail="action must be 'accept' or 'revert'")
        return apply_error_profile_recommendation(
            _get_db(), user_id=uid, action=action  # type: ignore[arg-type]
        )

    # 21. GET /api/media/{r2_key:path}
    @app.get("/api/media/{r2_key:path}")
    def api_get_media(
        r2_key: str,
        user_id: str | None = Query(default=None),
    ) -> Response:
        uid = _validate_uuid_param(user_id, default=cfg.user_id, label="user_id")
        try:
            valid_key = validate_r2_key(r2_key)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        parts = valid_key.split("/")
        if len(parts) < 3 or parts[1] != uid:
            raise HTTPException(
                status_code=403,
                detail=f"Cross-user media access denied for user {uid}",
            )

        try:
            data = _get_r2().get_bytes(valid_key)
        except FileNotFoundError as exc:
            raise HTTPException(
                status_code=404, detail=f"Media not found: {valid_key}"
            ) from exc

        suffix = Path(valid_key).suffix.lower()
        media_type = _MEDIA_CONTENT_TYPES.get(suffix, "application/octet-stream")
        return Response(content=data, media_type=media_type)

    return app


app = create_app()


__all__ = [
    "app",
    "create_app",
]
