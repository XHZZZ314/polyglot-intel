"""Targeted regression tests for verified P0 & critical P2 backend infrastructure fixes."""

from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timedelta, timezone
import importlib.util
import json
from pathlib import Path
import sqlite3
from types import SimpleNamespace
import uuid

import httpx
import pytest

from config import DEFAULT_USER_ID, REPO_ROOT, WorkerSettings
from db.supabase_client import (
    LiveSupabaseStore,
    OfflineSupabaseStore,
    normalize_utc_iso,
)
from pipelines.flag_prewarmer import run_flag_prewarmer
from pipelines.metrics_snapshot import build_dashboard_metrics_response
from pipelines.morning_digest import (
    DIGEST_MAX_CHARS,
    DIGEST_MAX_WORDS,
    DIGEST_MIN_CHARS,
    DIGEST_MIN_WORDS,
    _DialogueTurnDraft,
    _MorningDigestDraft,
    count_digest_words,
    run_morning_digest,
)
from providers.gemini_api_provider import (
    DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
    GeminiAPIProvider,
)
from providers.llm_base import FakeLLMProvider
from providers.model_router import (
    PURPOSE_TIMEOUT_SECONDS,
    ModelRouter,
    RouteTarget,
    RoutingConfig,
)
from providers.openai_compat_provider import (
    DEFAULT_STRUCTURED_MAX_TOKENS,
    OpenAICompatProvider,
)
from providers.secret_store import TrustedEndpointStore
from providers.storage_r2 import LocalR2Store, build_memo_audio_key
from providers.storage_sync import StorageSyncMirror, write_bundle_and_mirror
from providers.tts_provider import (
    DEFAULT_EDGE_ALT_VOICES,
    DEFAULT_EDGE_VOICES,
    DEFAULT_GEMINI_VOICES,
    TTSProvider,
    TTSSegmentInput,
    _resolve_edge_voice,
    generate_synthetic_wav,
)
from schemas import (
    CommuteFlagRow,
    DailyMetricsSnapshotRow,
    DossierRow,
    LexicalLedgerRow,
    StudyArticleRow,
    ThesisCardRow,
    TrackAResponse,
    TrackBResponse,
)


# ---------------------------------------------------------------------------
# 1. supabase_client.py fixes
# ---------------------------------------------------------------------------


class _RecordingQuery:
    def __init__(self, client: _RecordingSupabaseClient, table: str) -> None:
        self._client = client
        self._table = table
        self._op = "select"
        self._payload: dict | None = None
        self._filters: list[tuple[str, str, object]] = []
        self._order: tuple[str, bool] | None = None
        self._limit: int | None = None

    def select(self, *_args) -> _RecordingQuery:
        self._op = "select"
        return self

    def upsert(self, payload: dict, **_kwargs) -> _RecordingQuery:
        self._op = "upsert"
        self._payload = dict(payload)
        return self

    def update(self, payload: dict) -> _RecordingQuery:
        self._op = "update"
        self._payload = dict(payload)
        return self

    def eq(self, col: str, val: object) -> _RecordingQuery:
        self._filters.append(("eq", col, val))
        return self

    def is_(self, col: str, val: object) -> _RecordingQuery:
        self._filters.append(("is", col, val))
        return self

    def order(self, col: str, *, desc: bool = False) -> _RecordingQuery:
        self._order = (col, desc)
        return self

    def limit(self, n: int) -> _RecordingQuery:
        self._limit = n
        return self

    def execute(self) -> SimpleNamespace:
        self._client.calls.append(
            {
                "table": self._table,
                "op": self._op,
                "payload": self._payload,
                "filters": list(self._filters),
                "order": self._order,
                "limit": self._limit,
            }
        )
        if self._op == "upsert" and self._payload is not None:
            return SimpleNamespace(data=[self._payload])
        if self._op == "select":
            rows = list(self._client.table_rows.get(self._table, []))
            for op, col, val in self._filters:
                if op == "eq":
                    rows = [r for r in rows if r.get(col) == val]
                elif op == "is" and val == "null":
                    rows = [r for r in rows if r.get(col) is None]
            if self._order is not None:
                col, desc = self._order
                rows.sort(key=lambda r: str(r.get(col) or ""), reverse=desc)
            if self._limit is not None:
                rows = rows[: self._limit]
            return SimpleNamespace(data=rows)
        return SimpleNamespace(data=[])


class _RecordingSupabaseClient:
    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.table_rows: dict[str, list[dict]] = {}

    def table(self, name: str) -> _RecordingQuery:
        return _RecordingQuery(self, name)


def test_live_supabase_omits_none_updated_at_and_filters_soft_deleted_dossiers_thesis() -> None:
    fake = _RecordingSupabaseClient()
    live = LiveSupabaseStore(client=fake)
    try:
        # 1. Postgres 23502 NOT NULL guard: updated_at=None must NOT be sent in payload
        lex = LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma="entrench",
            zh_core_gloss="使根深蒂固",
            updated_at=None,
        )
        live.upsert_lexical_entry(lex)
        lex_payload = fake.calls[-1]["payload"]
        assert "updated_at" not in lex_payload
        assert "context_sentence" not in lex_payload

        dossier_id = str(uuid.uuid4())
        card = ThesisCardRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            dossier_id=dossier_id,
            core_claim="Duration risk reprices quickly.",
            updated_at=None,
        )
        live.upsert_thesis_card(card)
        card_payload = fake.calls[-1]["payload"]
        assert "updated_at" not in card_payload

        # 2. Soft-delete filtering on dossiers & thesis_cards
        now_iso = normalize_utc_iso(datetime.now(timezone.utc))
        active_dos_id = str(uuid.uuid4())
        deleted_dos_id = str(uuid.uuid4())
        fake.table_rows["dossiers"] = [
            {
                "id": active_dos_id,
                "user_id": DEFAULT_USER_ID,
                "slug": "active-dos",
                "title": "Active",
                "domain": "finance",
                "updated_at": now_iso,
                "deleted_at": None,
            },
            {
                "id": deleted_dos_id,
                "user_id": DEFAULT_USER_ID,
                "slug": "deleted-dos",
                "title": "Deleted",
                "domain": "finance",
                "updated_at": now_iso,
                "deleted_at": now_iso,
            },
        ]
        assert live.get_dossier(deleted_dos_id, DEFAULT_USER_ID) is None
        assert live.get_dossier_by_slug(DEFAULT_USER_ID, "deleted-dos") is None
        assert [d.id for d in live.list_dossiers(DEFAULT_USER_ID)] == [active_dos_id]
        assert len(live.list_dossiers(DEFAULT_USER_ID, include_deleted=True)) == 2

        active_card_id = str(uuid.uuid4())
        deleted_card_id = str(uuid.uuid4())
        fake.table_rows["thesis_cards"] = [
            {
                "id": active_card_id,
                "user_id": DEFAULT_USER_ID,
                "dossier_id": active_dos_id,
                "core_claim": "Active claim",
                "created_at": now_iso,
                "deleted_at": None,
            },
            {
                "id": deleted_card_id,
                "user_id": DEFAULT_USER_ID,
                "dossier_id": active_dos_id,
                "core_claim": "Deleted claim",
                "created_at": now_iso,
                "deleted_at": now_iso,
            },
        ]
        assert live.get_thesis_card(deleted_card_id, DEFAULT_USER_ID) is None
        assert [c.id for c in live.list_thesis_cards(DEFAULT_USER_ID)] == [active_card_id]
        assert len(live.list_thesis_cards(DEFAULT_USER_ID, include_deleted=True)) == 2

        # 3. list_daily_metrics_snapshots returns MOST RECENT 30 days in ASC order
        base_day = datetime(2026, 10, 1, tzinfo=timezone.utc)
        fake.table_rows["daily_metrics_snapshots"] = [
            {
                "user_id": DEFAULT_USER_ID,
                "metric_date": (base_day + timedelta(days=i)).strftime("%Y-%m-%d"),
                "coverage_pct": 80.0 + i * 0.2,
                "coverage_is_estimated": True,
                "scaffolds_per_1k": 10.0,
                "reading_wpm": 180.0,
                "articles_sampled": i,
                "ai_stats_json": {},
            }
            for i in range(35)
        ]
        snaps = live.list_daily_metrics_snapshots(DEFAULT_USER_ID, limit=30)
        assert len(snaps) == 30
        assert snaps[0].snapshot_date == (base_day + timedelta(days=5)).strftime("%Y-%m-%d")
        assert snaps[-1].snapshot_date == (base_day + timedelta(days=34)).strftime("%Y-%m-%d")
        assert [s.snapshot_date for s in snaps] == sorted(s.snapshot_date for s in snaps)
    finally:
        live.close()


def test_offline_supabase_soft_delete_commute_flag_columns_recent_metrics_and_legacy_migration(
    tmp_path: Path,
) -> None:
    # Build a legacy SQLite DB missing the 9 contextual lexical_ledger columns
    db_file = tmp_path / "legacy_upgrade.db"
    raw_conn = sqlite3.connect(str(db_file))
    raw_conn.executescript(
        """
        CREATE TABLE user_profiles (
            user_id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL DEFAULT 'Owner',
            lang_profile TEXT NOT NULL,
            commute_prefs TEXT NOT NULL,
            byok_settings TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE lexical_ledger (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            lang TEXT NOT NULL,
            lemma TEXT NOT NULL,
            surface_forms TEXT NOT NULL DEFAULT '[]',
            pos_or_kind TEXT NOT NULL DEFAULT 'vocab',
            zh_core_gloss TEXT NOT NULL,
            spoken_counterpart TEXT,
            false_friend_note TEXT,
            scaffold_tier INTEGER NOT NULL DEFAULT 0,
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
        """
    )
    raw_conn.commit()
    raw_conn.close()

    store = OfflineSupabaseStore(db_path=db_file)
    try:
        # 1. Verify ALTER TABLE added all 9 contextual columns seamlessly
        cols = {
            r["name"]
            for r in store._conn.execute("PRAGMA table_info(lexical_ledger)").fetchall()
        }
        expected_ctx_cols = {
            "context_sentence",
            "context_translation_zh",
            "context_meaning_zh",
            "base_meaning_zh",
            "nuance_bridge_zh",
            "source_article_id",
            "audio_r2_key",
            "audio_clip_start_sec",
            "audio_clip_end_sec",
        }
        assert expected_ctx_cols.issubset(cols)

        # Upsert a lexical row carrying contextual fields via subclass (compatible before & after schema upgrade)
        class _CtxLexicalRow(LexicalLedgerRow):
            context_sentence: str | None = None
            context_translation_zh: str | None = None
            context_meaning_zh: str | None = None
            base_meaning_zh: str | None = None
            nuance_bridge_zh: str | None = None
            source_article_id: str | None = None
            audio_r2_key: str | None = None
            audio_clip_start_sec: float | None = None
            audio_clip_end_sec: float | None = None

        src_art_id = str(uuid.uuid4())
        ctx_row = _CtxLexicalRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma="pare",
            zh_core_gloss="逐步缩减",
            context_sentence="Investors pared back rate-cut bets.",
            context_translation_zh="投资者缩减了降息押注。",
            context_meaning_zh="逐步缩减",
            base_meaning_zh="削皮；修剪",
            nuance_bridge_zh="从修剪边缘引申为温和下调预期",
            source_article_id=src_art_id,
            audio_r2_key=f"users/{DEFAULT_USER_ID}/bundles/2026-11-28/{src_art_id}.opus",
            audio_clip_start_sec=12.5,
            audio_clip_end_sec=16.2,
            next_review_at=datetime.now(timezone.utc),
        )
        store.upsert_lexical_entry(ctx_row)
        raw_saved = store._conn.execute(
            "SELECT * FROM lexical_ledger WHERE user_id = ? AND lemma = 'pare'",
            (DEFAULT_USER_ID,),
        ).fetchone()
        assert raw_saved["context_sentence"] == "Investors pared back rate-cut bets."
        assert raw_saved["base_meaning_zh"] == "削皮；修剪"
        assert raw_saved["audio_clip_start_sec"] == pytest.approx(12.5)
        assert raw_saved["audio_clip_end_sec"] == pytest.approx(16.2)

        # 2. Soft-delete filtering on dossiers & thesis_cards
        now = datetime(2026, 11, 28, 10, 0, 0, tzinfo=timezone.utc)
        d_active = DossierRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            slug="macro-active",
            title="Active Dossier",
            domain="finance",
        )
        d_deleted = DossierRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            slug="macro-deleted",
            title="Deleted Dossier",
            domain="finance",
            deleted_at=now,
        )
        store.upsert_dossier(d_active)
        store.upsert_dossier(d_deleted)
        assert store.get_dossier(d_deleted.id, DEFAULT_USER_ID) is None
        assert store.get_dossier_by_slug(DEFAULT_USER_ID, "macro-deleted") is None
        assert [d.id for d in store.list_dossiers(DEFAULT_USER_ID)] == [d_active.id]
        assert len(store.list_dossiers(DEFAULT_USER_ID, include_deleted=True)) == 2

        c_active = ThesisCardRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            dossier_id=d_active.id,
            core_claim="Active thesis",
        )
        c_deleted = ThesisCardRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            dossier_id=d_active.id,
            core_claim="Deleted thesis",
            deleted_at=now,
        )
        store.upsert_thesis_card(c_active)
        store.upsert_thesis_card(c_deleted)
        assert store.get_thesis_card(c_deleted.id, DEFAULT_USER_ID) is None
        assert [c.id for c in store.list_thesis_cards(DEFAULT_USER_ID)] == [c_active.id]
        assert len(store.list_thesis_cards(DEFAULT_USER_ID, include_deleted=True)) == 2

        # 3. update_commute_flag updates claimed_by, claim_expires_at, attempt_count, last_error
        art = store.upsert_article(
            StudyArticleRow(
                id=src_art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Flag Update Test",
            )
        )
        flag, _ = store.create_commute_flag(
            CommuteFlagRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                article_id=art.id,
                paragraph_id="p1",
                selected_text="test",
            )
        )
        exp = now + timedelta(minutes=3)
        updated_flag = store.update_commute_flag(
            flag.id,
            DEFAULT_USER_ID,
            {
                "inbox_status": "failed",
                "claimed_by": "worker-node-1",
                "claim_expires_at": exp,
                "attempt_count": 2,
                "last_error": "Transient transcription timeout",
            },
        )
        assert updated_flag.inbox_status == "failed"
        assert updated_flag.claimed_by == "worker-node-1"
        assert updated_flag.claim_expires_at == exp
        assert updated_flag.attempt_count == 2
        assert updated_flag.last_error == "Transient transcription timeout"

        # 4. list_daily_metrics_snapshots returns MOST RECENT 30 days in chronological ASC order
        base_day = datetime(2026, 10, 1, tzinfo=timezone.utc)
        for i in range(35):
            day_str = (base_day + timedelta(days=i)).strftime("%Y-%m-%d")
            store.upsert_daily_metrics_snapshot(
                DailyMetricsSnapshotRow(
                    user_id=DEFAULT_USER_ID,
                    snapshot_date=day_str,
                    real_coverage_pct=85.0,
                    articles_completed=i,
                )
            )
        recent = store.list_daily_metrics_snapshots(DEFAULT_USER_ID, limit=30)
        assert len(recent) == 30
        assert recent[0].snapshot_date == (base_day + timedelta(days=5)).strftime("%Y-%m-%d")
        assert recent[-1].snapshot_date == (base_day + timedelta(days=34)).strftime("%Y-%m-%d")
    finally:
        store.close()


# ---------------------------------------------------------------------------
# 2. model_router.py, openai_compat_provider.py, gemini_api_provider.py fixes
# ---------------------------------------------------------------------------


async def test_model_router_passes_supports_json_object_batch_timeout_and_dynamic_media(
    tmp_path: Path,
) -> None:
    assert PURPOSE_TIMEOUT_SECONDS["batch"] == 45.0

    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path))
    initial_tts = TTSProvider(settings=cfg, backend="offline")
    router = ModelRouter(
        settings=cfg,
        routing_config=RoutingConfig(
            deep=RouteTarget(
                provider="openai_compat",
                model="deepseek-reasoner",
                base_url="https://api.deepseek.com/v1",
                supports_vision=False,
                supports_json_schema=False,
            ),
            openai_compat_base_url="https://api.deepseek.com/v1",
        ),
        tts_provider=initial_tts,
    )
    prov = router._get_or_create_provider(router.config.deep, timeout_sec=45.0)
    assert isinstance(prov, OpenAICompatProvider)
    assert prov.supports_json_object is False

    # Dynamic TTS & Transcribe resolution after update_routing_config (non-mock default was cleared)
    router.update_routing_config(
        RoutingConfig(
            tts=RouteTarget(provider="edge_tts", model="edge-neural-v1"),
            transcribe=RouteTarget(provider="gemini_api", model="gemini-3.5-transcribe-v2"),
        ),
        gemini_api_key="dummy-updated-key",
    )
    resolved_tts = router.get_tts_provider()
    assert resolved_tts is not initial_tts
    assert resolved_tts.backend == "edge"
    assert resolved_tts.model == "edge-neural-v1"
    resolved_tr = router.get_transcribe_provider()
    assert resolved_tr.model == "gemini-3.5-transcribe-v2"

    # Explicit custom mock / pinned override stays intact across update_routing_config
    sentinel_tts = SimpleNamespace(tag="custom-mock-tts")
    pinned_router = ModelRouter(settings=cfg, tts_provider=sentinel_tts)  # type: ignore[arg-type]
    pinned_router.update_routing_config(
        RoutingConfig(tts=RouteTarget(provider="edge_tts", model="edge-neural-v1"))
    )
    assert pinned_router.get_tts_provider() is sentinel_tts


async def test_openai_compat_max_tokens_no_json_object_and_socks_safe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured_bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_bodies.append(json.loads(request.read().decode("utf-8")))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": '{"syntax_notes":["ok"],"written_text":"W","spoken_text":"S","false_friends":[]}'
                        }
                    }
                ]
            },
        )

    trusted = TrustedEndpointStore(tmp_path / "trusted.json")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        prov = OpenAICompatProvider(
            base_url="https://api.deepseek.com/v1",
            model="deepseek-reasoner",
            api_key="sk-test",
            trusted_endpoints=trusted,
            supports_json_object=False,
            http_client=client,
        )
        res = await prov.generate_structured("Analyze", TrackAResponse)
        assert res.written_text == "W"
        assert "response_format" not in captured_bodies[0]
        assert captured_bodies[0]["max_tokens"] == DEFAULT_STRUCTURED_MAX_TOKENS

        await prov.generate_structured("Analyze", TrackAResponse, max_tokens=4096)
        assert captured_bodies[1]["max_tokens"] == 4096

    # Verify Windows ALL_PROXY=socks5:// without socksio constructs owned client safely
    monkeypatch.setenv("ALL_PROXY", "socks5://127.0.0.1:7897")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:7897")
    orig_find_spec = importlib.util.find_spec
    monkeypatch.setattr(
        importlib.util,
        "find_spec",
        lambda name, *a, **kw: None if name == "socksio" else orig_find_spec(name, *a, **kw),
    )
    prov_socks = OpenAICompatProvider(
        base_url="https://api.deepseek.com/v1",
        model="deepseek-chat",
        api_key="sk-test",
        trusted_endpoints=trusted,
    )
    owned = prov_socks._get_client()
    assert owned is not None
    await prov_socks.aclose()


async def test_gemini_api_provider_structured_max_output_tokens_and_real_retries() -> None:
    calls: list[dict] = []

    class _RetryingInteractions:
        async def create(self, **kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                return SimpleNamespace(output_text='{"answer_markdown": 123}')
            return SimpleNamespace(
                output_text=(
                    "```json\n"
                    '{"answer_markdown": "Recovered", "causal_points": ["A",], '
                    '"steelman_counter": "Counter", "assumptions": ["X"],}\n'
                    "```"
                )
            )

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_RetryingInteractions()))
    prov = GeminiAPIProvider(model="gemini-3.5-flash", client=fake_client, max_retries=1)
    result = await prov.generate_structured(
        "Explain rate transmission", TrackBResponse, max_retries=2
    )
    assert result.answer_markdown == "Recovered"
    assert len(calls) == 2
    assert calls[0]["generation_config"]["max_output_tokens"] == DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS
    assert "Previous JSON output failed" in calls[1]["input"]


# ---------------------------------------------------------------------------
# 3. storage_sync.py fixes
# ---------------------------------------------------------------------------


async def test_storage_sync_list_prefix_filters_folders_write_mirror_and_callback(
    tmp_path: Path,
) -> None:
    # 1. list_prefix excludes Supabase virtual folder entries (id=None / metadata=None)
    def storage_handler(request: httpx.Request) -> httpx.Response:
        if "/storage/v1/object/list/" in str(request.url):
            return httpx.Response(
                200,
                json=[
                    {"name": "assets", "id": None, "metadata": None},
                    {"name": "subdir/", "id": None, "metadata": None},
                    {"name": ".emptyFolderPlaceholder", "id": "ph-1", "metadata": {"size": 0}},
                    {"name": "bundle.json", "id": "obj-1", "metadata": {"size": 420}},
                    {"name": "narration.opus", "id": "obj-2", "metadata": {"size": 9000}},
                ],
            )
        return httpx.Response(200, content=b"{}")

    live_cfg = WorkerSettings(
        _env_file=None,
        offline_mode="false",
        supabase_url="https://example.supabase.co",
        supabase_service_role_key="service-role-key",
        local_data_dir=str(tmp_path / "live_local"),
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(storage_handler)) as client:
        live_mirror = StorageSyncMirror(settings=live_cfg, http_client=client)
        listed = await live_mirror.list_prefix(f"users/{DEFAULT_USER_ID}/active/art-1")
        assert listed == [
            f"users/{DEFAULT_USER_ID}/active/art-1/bundle.json",
            f"users/{DEFAULT_USER_ID}/active/art-1/narration.opus",
        ]

    # 2. write_bundle_and_mirror & mirror_bundle_only + consume_mobile_uploaded_bundles callback
    off_cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "off"))
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    mirror = StorageSyncMirror(settings=off_cfg)
    try:
        art_id = str(uuid.uuid4())
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="ai",
                title="Sync Helper Test",
            )
        )
        r2_key, mirrored = await write_bundle_and_mirror(
            r2,
            article_id=art_id,
            bundle={"articleId": art_id, "title": "Initial"},
            user_id=DEFAULT_USER_ID,
            sync_mirror=mirror,
            db=db,
        )
        assert r2.exists(r2_key)
        assert mirrored == [f"users/{DEFAULT_USER_ID}/active/{art_id}/bundle.json"]
        updated_art = db.get_article(art_id, DEFAULT_USER_ID)
        assert updated_art is not None and updated_art.bundle_updated_at is not None

        await mirror.mirror_bundle_only(
            art_id, {"articleId": art_id, "title": "Patched"}, user_id=DEFAULT_USER_ID
        )
        active_raw = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{art_id}/bundle.json",
            expected_user_id=DEFAULT_USER_ID,
        )
        assert active_raw is not None and json.loads(active_raw)["title"] == "Patched"

        # Mobile upload callback: upgrade one bundle, defer another (return False)
        mob_ok = str(uuid.uuid4())
        mob_defer = str(uuid.uuid4())
        for aid, title in ((mob_ok, "Mobile Draft OK"), (mob_defer, "Mobile Draft Defer")):
            db.upsert_article(
                StudyArticleRow(
                    id=aid,
                    user_id=DEFAULT_USER_ID,
                    funnel_stage="L2_BUNDLE",
                    ingest_origin="manual_url",
                    lang="en",
                    domain="ai",
                    title=title,
                )
            )
            await mirror.put_bytes(
                f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{aid}.json",
                json.dumps({"articleId": aid, "title": title}).encode("utf-8"),
                content_type="application/json",
            )

        seen_callbacks: list[str] = []

        async def _on_upload(aid: str, payload: dict, _raw: bytes):
            seen_callbacks.append(aid)
            if aid == mob_defer:
                return False
            return {**payload, "upgradedByPc": True}

        records = await mirror.consume_mobile_uploaded_bundles(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            on_mobile_upload=_on_upload,
            return_payloads=True,
        )
        assert set(seen_callbacks) == {mob_ok, mob_defer}
        assert len(records) == 1
        assert records[0]["article_id"] == mob_ok
        assert records[0]["payload"]["upgradedByPc"] is True
        # Deferred item stays in staging; upgraded item deleted from staging & written to active cache
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{mob_defer}.json",
                expected_user_id=DEFAULT_USER_ID,
            )
            is not None
        )
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{mob_ok}.json",
                expected_user_id=DEFAULT_USER_ID,
            )
            is None
        )
        active_ok = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{mob_ok}/bundle.json",
            expected_user_id=DEFAULT_USER_ID,
        )
        assert active_ok is not None and json.loads(active_ok)["upgradedByPc"] is True
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 4. tts_provider.py fixes
# ---------------------------------------------------------------------------


async def test_tts_zh_voice_mapping_bounded_concurrency_and_per_segment_fallback(
    tmp_path: Path,
) -> None:
    assert "zh" in DEFAULT_EDGE_VOICES and DEFAULT_EDGE_VOICES["zh"] == "zh-CN-XiaoxiaoNeural"
    assert "zh" in DEFAULT_EDGE_ALT_VOICES and DEFAULT_EDGE_ALT_VOICES["zh"].startswith("zh-CN-")
    assert "zh" in DEFAULT_GEMINI_VOICES
    zh_seg = TTSSegmentInput(segment_id="p0", text="读前导听：本篇分析流动性拐点。", lang="zh")
    assert _resolve_edge_voice(zh_seg) == "zh-CN-XiaoxiaoNeural"
    zh_host_b = TTSSegmentInput(segment_id="p1", text="进一步看利差传导。", lang="zh", speaker="HostB")
    assert _resolve_edge_voice(zh_host_b) == DEFAULT_EDGE_ALT_VOICES["zh"]

    # Bounded concurrency (<= 3) + per-segment Gemini -> Edge fallback preserving exact order & timings
    wav_gemini = tmp_path / "gem.wav"
    wav_edge = tmp_path / "edge.wav"
    generate_synthetic_wav(wav_gemini, duration_sec=0.30)
    generate_synthetic_wav(wav_edge, duration_sec=0.45)
    b64_gem = base64.b64encode(wav_gemini.read_bytes()).decode("ascii")
    edge_bytes = wav_edge.read_bytes()

    in_flight = 0
    max_in_flight = 0
    edge_called_for: list[tuple[str, str]] = []

    class _ConcurrentInteractions:
        async def create(self, **kwargs):
            nonlocal in_flight, max_in_flight
            in_flight += 1
            max_in_flight = max(max_in_flight, in_flight)
            try:
                await asyncio.sleep(0.03)
                text = kwargs["input"][0]["content"][0]["text"]
                if "SEG_2_FAIL" in text:
                    raise RuntimeError("transient single segment failure")
                return SimpleNamespace(
                    output_audio=SimpleNamespace(data=b64_gem, mime_type="audio/wav")
                )
            finally:
                in_flight -= 1

    class _FakeEdgeComm:
        def __init__(self, text: str, voice: str, proxy: str | None = None) -> None:
            del proxy
            edge_called_for.append((text, voice))

        async def stream(self):
            yield {"type": "audio", "data": edge_bytes}

    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="false",
        supabase_url="https://x.supabase.co",
        supabase_anon_key="anon",
        tts_fallback_enabled=True,
        local_data_dir=str(tmp_path / "tts_local"),
    )
    tts = TTSProvider(
        settings=cfg,
        backend="auto",
        genai_client=SimpleNamespace(aio=SimpleNamespace(interactions=_ConcurrentInteractions())),
        edge_communicator_cls=_FakeEdgeComm,
    )
    segs = [
        TTSSegmentInput(segment_id=f"s{i}", text=(f"SEG_{i}_FAIL" if i == 2 else f"Segment {i} text."), lang=("zh" if i == 2 else "en"))
        for i in range(6)
    ]
    res = await tts.synthesize_segments(segs)
    assert 2 <= max_in_flight <= 3
    assert res.backend_used == "gemini_tts"
    assert res.backend_counts == {"gemini_tts": 5, "edge_tts": 1}
    assert edge_called_for == [("SEG_2_FAIL", "zh-CN-XiaoxiaoNeural")]
    assert [s.segment_id for s in res.segments] == [f"s{i}" for i in range(6)]
    assert res.segments[0].audio_start_sec == 0.0
    for idx in range(1, len(res.segments)):
        assert res.segments[idx].audio_start_sec == res.segments[idx - 1].audio_end_sec
    # Segment 2 used 0.45s edge audio vs 0.30s gemini audio -> order & exact timing preserved
    assert res.segments[2].duration_sec > res.segments[1].duration_sec


# ---------------------------------------------------------------------------
# 5. flag_prewarmer.py fixes
# ---------------------------------------------------------------------------


async def test_flag_prewarmer_claims_atomically_and_isolates_per_flag_failures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local"))
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        art_id = str(uuid.uuid4())
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Prewarmer Resilience",
            )
        )
        bad_flag_id = str(uuid.uuid4())
        good_flag_id = str(uuid.uuid4())
        bad_memo_key = build_memo_audio_key(DEFAULT_USER_ID, bad_flag_id)
        r2.put_bytes(bad_memo_key, b"OggS-corrupt-audio", content_type="audio/ogg")

        db.create_commute_flag(
            CommuteFlagRow(
                id=bad_flag_id,
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                selected_text="failing flag",
                voice_memo_r2_key=bad_memo_key,
                inbox_status="pending",
            )
        )
        db.create_commute_flag(
            CommuteFlagRow(
                id=good_flag_id,
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                selected_text="healthy flag",
                inbox_status="pending",
            )
        )

        claim_called = []
        orig_claim = db.claim_pending_commute_flags

        def spy_claim(*args, **kwargs):
            claim_called.append((args, kwargs))
            return orig_claim(*args, **kwargs)

        monkeypatch.setattr(db, "claim_pending_commute_flags", spy_claim)

        class _BoomTranscribe:
            async def transcribe_voice_memo(self, _path):
                raise RuntimeError("whisper crash on bad memo")

        res = await run_flag_prewarmer(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            transcribe=_BoomTranscribe(),  # type: ignore[arg-type]
            settings=cfg,
        )
        assert len(claim_called) == 1
        assert res.processed_count == 1
        assert res.flag_ids == [good_flag_id]

        bad_after = db.get_commute_flag(bad_flag_id, DEFAULT_USER_ID)
        good_after = db.get_commute_flag(good_flag_id, DEFAULT_USER_ID)
        assert bad_after is not None
        assert bad_after.inbox_status == "failed"
        assert bad_after.attempt_count == 1
        assert bad_after.last_error and "whisper crash" in bad_after.last_error
        assert bad_after.claimed_by is None
        assert good_after is not None and good_after.inbox_status == "prewarmed"
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 6. morning_digest.py fixes
# ---------------------------------------------------------------------------


async def test_morning_digest_word_limits_llm_zh_translations_and_ja_de_language_propagation(
    tmp_path: Path,
) -> None:
    assert DIGEST_MIN_WORDS == 180 and DIGEST_MAX_WORDS == 250
    assert DIGEST_MIN_CHARS == 180 and DIGEST_MAX_CHARS == 250

    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local"))
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        now = datetime(2026, 11, 28, 6, 0, 0, tzinfo=timezone.utc)
        # 1. Seed ONLY a German due word -> prompt, sentence splitter, brief & TTS MUST all use 'de'
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="de",
                lemma="Zinswende",
                surface_forms=["Zinswende"],
                zh_core_gloss="利率转向",
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=4.0,
                next_review_at=now - timedelta(hours=1),
            )
        )

        # Build a valid ~200-word German brief across 2 sentences with real Chinese translations
        de_s1 = (
            "Die Zinswende prägt heute die europäischen Anleihemärkte, während Analysten "
            + " ".join(f"Marktsignal{i}" for i in range(90))
            + "."
        )
        de_s2 = (
            "Banken prüfen neue Finanzierungskosten sowie "
            + " ".join(f"Liquidität{i}" for i in range(95))
            + "."
        )
        fake_draft = _MorningDigestDraft(
            title="德语晨间受控简报",
            core_thesis="围绕 Zinswende 复盘欧洲债市利率转向。",
            causal_chain=["利率转向", "融资成本重估"],
            brief_text=f"{de_s1} {de_s2}",
            sentence_translations=[
                "利率转向主导了今日欧洲债市走势，分析师正评估各项市场信号。",
                "银行正在审视新的融资成本与流动性变化。",
            ],
            dialogue_turns=[
                _DialogueTurnDraft(speaker="HostA", text=de_s1),
                _DialogueTurnDraft(speaker="HostB", text=de_s2),
            ],
        )
        fake_llm = FakeLLMProvider(responses={_MorningDigestDraft: fake_draft})

        captured_tts_langs: list[str] = []
        tts = TTSProvider(settings=cfg, backend="offline")
        orig_synth = tts.synthesize_dialogue

        async def spy_dialogue(turns, speaker_voices, output_path=None):
            captured_tts_langs.extend(t.lang for t in turns)
            return await orig_synth(turns, speaker_voices, output_path=output_path)

        tts.synthesize_dialogue = spy_dialogue  # type: ignore[method-assign]

        res = await run_morning_digest(
            db, r2, user_id=DEFAULT_USER_ID, llm=fake_llm, tts=tts, settings=cfg, now=now
        )
        assert res.bundle.lang == "de"
        assert "German" in fake_llm.calls[0]["prompt"]
        assert captured_tts_langs and all(lg == "de" for lg in captured_tts_langs)
        sents = res.bundle.paragraphs[0].sentences
        assert len(sents) == 2
        assert sents[0].zhTranslation == "利率转向主导了今日欧洲债市走势，分析师正评估各项市场信号。"
        assert sents[0].translationStatus == "ready"
        assert all("【晨间受控复习】" not in s.zhTranslation for s in sents)
        full_de = " ".join(s.rawText for s in sents)
        assert DIGEST_MIN_WORDS <= count_digest_words(full_de, "de") <= DIGEST_MAX_WORDS
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 7. metrics_snapshot.py fixes
# ---------------------------------------------------------------------------


def test_metrics_snapshot_preserves_historical_day_article_counts(tmp_path: Path) -> None:
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        # Seed 2 historical snapshots with 1 and 2 completed articles
        db.upsert_daily_metrics_snapshot(
            DailyMetricsSnapshotRow(
                user_id=DEFAULT_USER_ID,
                snapshot_date="2026-11-20",
                real_coverage_pct=88.0,
                articles_completed=1,
            )
        )
        db.upsert_daily_metrics_snapshot(
            DailyMetricsSnapshotRow(
                user_id=DEFAULT_USER_ID,
                snapshot_date="2026-11-21",
                real_coverage_pct=90.5,
                articles_completed=2,
            )
        )
        # Seed 10 articles today (only 3 completed)
        for idx in range(10):
            db.upsert_article(
                StudyArticleRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    funnel_stage="L2_BUNDLE",
                    ingest_origin="auto_feed",
                    lang="en",
                    domain="finance",
                    title=f"Article {idx}",
                    read_status="completed" if idx < 3 else "unread",
                )
            )

        now = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
        resp = build_dashboard_metrics_response(db, r2, user_id=DEFAULT_USER_ID, now=now)
        by_date = {pt.date: pt.articles_sampled for pt in resp.escape_curve}
        # Historical days MUST NOT be overwritten with len(articles) == 10!
        assert by_date["2026-11-20"] == 1
        assert by_date["2026-11-21"] == 2
        assert by_date["2026-11-28"] == 3
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 8. .github/workflows/test-ci.yml check
# ---------------------------------------------------------------------------


def test_ci_workflow_removes_bogus_httpx2_and_runs_full_worker_suite() -> None:
    ci_path = REPO_ROOT / ".github" / "workflows" / "test-ci.yml"
    content = ci_path.read_text(encoding="utf-8")
    assert "httpx2" not in content
    assert "pytest tests/ -v" in content
