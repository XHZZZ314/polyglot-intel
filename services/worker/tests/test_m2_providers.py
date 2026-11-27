"""Unit tests for M2 Providers & DB/R2 layers (F04, F05, F06, F07, F08)."""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
import io
import json
from pathlib import Path
import sqlite3
import subprocess
from types import SimpleNamespace
import uuid

from botocore.exceptions import ClientError
import pytest
from pydantic import ValidationError

from config import DEFAULT_USER_ID, UserCognitiveProfile, WorkerSettings
from db.supabase_client import (
    LiveSupabaseStore,
    OfflineSupabaseStore,
    create_db_client,
    normalize_utc_iso,
)
from providers._genai_helpers import build_genai_client, resolve_gemini_api_key
from providers.antigravity_provider import (
    AntigravityProvider,
    extract_json_payload,
    parse_and_validate_json,
    repair_malformed_json,
    strip_markdown_fences,
)
from providers.gemini_api_provider import GeminiAPIProvider
from providers.llm_base import FakeLLMProvider, StructuredOutputError
from providers.storage_r2 import (
    LocalR2Store,
    S3R2Store,
    build_bundle_asset_key,
    build_bundle_audio_key,
    build_bundle_json_key,
    build_memo_audio_key,
    build_morning_radio_key,
    create_r2_store,
    validate_r2_key,
    validate_r2_prefix,
)
from providers.transcribe_provider import (
    TranscribeProvider,
    TranscriptionResult,
    WordTiming,
    align_words_to_sentences,
    extract_word_timings,
    parse_google_duration,
    validate_transcription_options,
)
from providers.tts_provider import (
    TTSProvider,
    TTSSegmentInput,
    generate_synthetic_wav,
    split_text_for_tts,
)
from schemas import (
    CommuteFlagRow,
    ConceptLedgerRow,
    DossierRow,
    LexicalLedgerRow,
    SourceSubscriptionRow,
    StudyArticleRow,
    StudyBundle,
    ThesisCardRow,
    TrackAResponse,
    TrackBResponse,
    UserProfileRow,
)


# ---------------------------------------------------------------------------
# F04: Storage R2 Tests
# ---------------------------------------------------------------------------


def test_r2_key_builders_and_traversal_validation() -> None:
    uid = DEFAULT_USER_ID
    aid = str(uuid.uuid4())
    fid = str(uuid.uuid4())

    assert (
        build_bundle_json_key(uid, aid, date_str="2026-11-26")
        == f"users/{uid}/bundles/2026-11-26/{aid}.json"
    )
    assert (
        build_bundle_audio_key(uid, aid, date_str="2026-11-26")
        == f"users/{uid}/bundles/2026-11-26/{aid}.opus"
    )
    assert (
        build_bundle_asset_key(uid, "fig-1", date_str="2026-11-26")
        == f"users/{uid}/bundles/2026-11-26/assets/fig-1.webp"
    )
    assert (
        build_morning_radio_key(uid, date_str="2026-11-26")
        == f"users/{uid}/briefings/2026-11-26/morning_radio.opus"
    )
    assert build_memo_audio_key(uid, fid) == f"users/{uid}/memos/{fid}.opus"

    for bad_key in (
        "",
        "/users/u1/bundles/a.json",
        "users\\u1\\bundles\\a.json",
        "users/../etc/passwd",
        "users/u1/../../secret.txt",
        "public/bundles/a.json",
        "users/u1",
    ):
        with pytest.raises(ValueError):
            validate_r2_key(bad_key)


def test_local_r2_store_round_trip_and_factory(tmp_path: Path) -> None:
    store = LocalR2Store(tmp_path / "r2")
    uid = DEFAULT_USER_ID
    aid = str(uuid.uuid4())
    json_key = build_bundle_json_key(uid, aid, date_str="2026-11-26")
    opus_key = build_bundle_audio_key(uid, aid, date_str="2026-11-26")

    bundle = StudyBundle(
        articleId=aid,
        lang="en",
        renderMode="FULL_ARTICLE",
        domain="finance",
        title="R2 Bundle Test",
        sourceMeta={
            "publisher": "FT",
            "publishedAt": "2026-11-26T08:00:00Z",
            "originalUrl": "https://example.com/ft",
            "hasLocalPdf": False,
        },
        executivePulse={
            "coreThesis": "Liquidity tightens.",
            "causalChain": ["QT continues", "Term premia rise"],
            "knownConceptsFolded": [],
        },
        paragraphs=[],
    )

    store.put_json(json_key, bundle)
    store.put_bytes(opus_key, b"OggS-test-payload", content_type="audio/opus")

    assert store.exists(json_key) is True
    assert store.get_json(json_key)["articleId"] == aid
    assert store.get_bytes(opus_key) == b"OggS-test-payload"
    assert store.get_object_url(opus_key) == f"/api/media/{opus_key}"
    assert store.list_keys(f"users/{uid}/") == sorted([json_key, opus_key])

    deleted = store.delete_objects([json_key, opus_key, f"users/{uid}/memos/missing.opus"])
    assert deleted == [json_key, opus_key]
    assert store.exists(opus_key) is False
    with pytest.raises(FileNotFoundError):
        store.get_bytes(opus_key)

    offline_settings = WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local_data"),
    )
    assert isinstance(create_r2_store(offline_settings), LocalR2Store)


class _FakeS3Client:
    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.calls: list[tuple[str, dict]] = []

    def put_object(self, **kwargs) -> dict:
        self.calls.append(("put_object", kwargs))
        self.objects[(kwargs["Bucket"], kwargs["Key"])] = kwargs["Body"]
        return {"ETag": '"abc"'}

    def get_object(self, **kwargs) -> dict:
        self.calls.append(("get_object", kwargs))
        pair = (kwargs["Bucket"], kwargs["Key"])
        if pair not in self.objects:
            raise ClientError(
                {"Error": {"Code": "NoSuchKey", "Message": "Not found"}}, "GetObject"
            )
        return {"Body": io.BytesIO(self.objects[pair])}

    def head_object(self, **kwargs) -> dict:
        pair = (kwargs["Bucket"], kwargs["Key"])
        if pair not in self.objects:
            raise ClientError(
                {"Error": {"Code": "404", "Message": "Not found"}}, "HeadObject"
            )
        return {"ContentLength": len(self.objects[pair])}

    def delete_object(self, **kwargs) -> dict:
        self.objects.pop((kwargs["Bucket"], kwargs["Key"]), None)
        return {}

    def delete_objects(self, **kwargs) -> dict:
        deleted = []
        for obj in kwargs["Delete"]["Objects"]:
            key = obj["Key"]
            self.objects.pop((kwargs["Bucket"], key), None)
            deleted.append({"Key": key})
        return {"Deleted": deleted}

    def list_objects_v2(self, **kwargs) -> dict:
        prefix = kwargs["Prefix"]
        contents = [
            {"Key": key}
            for (b, key) in self.objects
            if b == kwargs["Bucket"] and key.startswith(prefix)
        ]
        return {"Contents": contents, "IsTruncated": False}

    def generate_presigned_url(self, operation: str, Params: dict, ExpiresIn: int) -> str:
        return f"https://r2.example.com/{Params['Bucket']}/{Params['Key']}?exp={ExpiresIn}&op={operation}"


def test_s3_r2_store_with_mocked_boto3() -> None:
    fake_s3 = _FakeS3Client()
    store = S3R2Store(bucket="polyglot-test", s3_client=fake_s3)
    key = build_memo_audio_key(DEFAULT_USER_ID, str(uuid.uuid4()))

    store.put_bytes(key, b"OggS123", content_type="audio/opus")
    assert store.exists(key) is True
    assert store.get_bytes(key) == b"OggS123"
    assert key in store.list_keys(f"users/{DEFAULT_USER_ID}/memos/")
    assert "polyglot-test" in store.get_object_url(key, expires_in=600)

    assert store.delete_objects([key]) == [key]
    assert store.exists(key) is False
    with pytest.raises(FileNotFoundError):
        store.get_bytes(key)


# ---------------------------------------------------------------------------
# F05: Supabase Client Wrapper Tests
# ---------------------------------------------------------------------------


def test_offline_supabase_store_constraints_crud_and_metabolism(tmp_path: Path) -> None:
    db_file = tmp_path / "offline.db"
    store = OfflineSupabaseStore(db_path=db_file)
    try:
        # Default user profile auto-seeded
        profile = store.get_user_profile(DEFAULT_USER_ID)
        assert profile is not None
        assert profile.display_name == "Owner"

        # Update lang_profile merges unique kana & phonemes
        updated_prof = store.update_lang_profile(
            DEFAULT_USER_ID,
            unlocked_kana=["あ", "い", "あ"],
            unlocked_phonemes=["ei", "sch"],
            vocab_mastered_delta={"ja": 2},
        )
        assert updated_prof.lang_profile["ja"]["unlocked_kana"] == ["あ", "い"]
        assert updated_prof.lang_profile["ja"]["vocab_mastered"] == 2
        assert updated_prof.lang_profile["de"]["unlocked_phonemes"] == ["ei", "sch"]

        # FK constraint enforcement (unknown user_id fails)
        bad_sub = SourceSubscriptionRow(
            id=str(uuid.uuid4()),
            user_id=str(uuid.uuid4()),
            name="Bad",
            lang="en",
            domain="ai",
            source_type="rss_full",
            feed_url="https://example.com/rss",
        )
        with pytest.raises(sqlite3.IntegrityError):
            store.upsert_source_subscription(bad_sub)

        # CHECK constraint enforcement (invalid scaffold_tier fails)
        with pytest.raises(sqlite3.IntegrityError):
            store._conn.execute(
                """
                INSERT INTO lexical_ledger (
                    id, user_id, lang, lemma, zh_core_gloss, scaffold_tier, next_review_at
                ) VALUES (?, ?, 'en', 'bad', 'bad', 9, ?)
                """,
                (str(uuid.uuid4()), DEFAULT_USER_ID, normalize_utc_iso(datetime.now(timezone.utc))),
            )

        # CRUD across all remaining 7 tables
        sub = SourceSubscriptionRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            name="arXiv AI",
            lang="en",
            domain="ai",
            source_type="arxiv_api",
            feed_url="https://export.arxiv.org/api/query",
        )
        store.upsert_source_subscription(sub)
        assert len(store.list_source_subscriptions(DEFAULT_USER_ID, domain="ai")) == 1

        now = datetime(2026, 11, 26, 12, 0, 0, tzinfo=timezone.utc)
        expired_id = str(uuid.uuid4())
        pinned_id = str(uuid.uuid4())
        in_prog_id = str(uuid.uuid4())
        future_id = str(uuid.uuid4())

        # Mix Z and +02:00 / +00:00 offsets to verify fixed-width UTC normalization
        art_expired = StudyArticleRow(
            id=expired_id,
            user_id=DEFAULT_USER_ID,
            source_id=sub.id,
            funnel_stage="L2_BUNDLE",
            ingest_origin="auto_feed",
            lang="en",
            domain="ai",
            title="Expired Unread",
            original_url="https://example.com/expired",
            r2_audio_key=f"users/{DEFAULT_USER_ID}/bundles/2026-11-23/{expired_id}.opus",
            is_pinned=False,
            read_status="unread",
            expires_at=datetime(2026, 11, 26, 13, 0, 0, tzinfo=timezone(timedelta(hours=2))),  # 11:00Z < 12:00Z
            created_at=now - timedelta(days=3),
        )
        art_pinned = StudyArticleRow(
            id=pinned_id,
            user_id=DEFAULT_USER_ID,
            funnel_stage="L2_BUNDLE",
            ingest_origin="bookmarklet",
            lang="en",
            domain="finance",
            title="Pinned Forever",
            r2_audio_key=f"users/{DEFAULT_USER_ID}/bundles/2026-11-23/{pinned_id}.opus",
            is_pinned=True,
            read_status="unread",
            expires_at=now - timedelta(hours=10),
            created_at=now - timedelta(days=4),
        )
        art_in_prog = StudyArticleRow(
            id=in_prog_id,
            user_id=DEFAULT_USER_ID,
            funnel_stage="L1_PULSE",
            ingest_origin="auto_feed",
            lang="ja",
            domain="politics",
            title="In Progress",
            r2_audio_key=f"users/{DEFAULT_USER_ID}/bundles/2026-11-23/{in_prog_id}.opus",
            is_pinned=False,
            read_status="in_progress",
            expires_at=now - timedelta(hours=5),
            created_at=now - timedelta(days=2),
        )
        art_future = StudyArticleRow(
            id=future_id,
            user_id=DEFAULT_USER_ID,
            funnel_stage="MORNING_DIGEST",
            ingest_origin="auto_feed",
            lang="en",
            domain="finance",
            title="Fresh Digest",
            r2_audio_key=f"users/{DEFAULT_USER_ID}/briefings/2026-11-26/morning_radio.opus",
            is_pinned=False,
            read_status="unread",
            expires_at=now + timedelta(hours=24),
            created_at=now,
        )
        for art in (art_expired, art_pinned, art_in_prog, art_future):
            store.upsert_article(art)

        assert store.find_article_by_url(DEFAULT_USER_ID, "https://example.com/expired") is not None

        # Metabolism test
        purged = store.metabolize_expired_articles(DEFAULT_USER_ID, now=now)
        assert purged == [
            (expired_id, f"users/{DEFAULT_USER_ID}/bundles/2026-11-23/{expired_id}.opus")
        ]
        archived = store.get_article(expired_id, DEFAULT_USER_ID)
        assert archived is not None
        assert archived.funnel_stage == "COLD_ARCHIVE"
        assert archived.r2_audio_key is None
        assert store.get_article(pinned_id, DEFAULT_USER_ID).funnel_stage == "L2_BUNDLE"
        assert store.get_article(in_prog_id, DEFAULT_USER_ID).funnel_stage == "L1_PULSE"
        assert store.get_article(future_id, DEFAULT_USER_ID).funnel_stage == "MORNING_DIGEST"

        # Lexical ledger & due query
        lex = LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma="term premium",
            zh_core_gloss="期限溢价",
            scaffold_tier=1,
            next_review_at=now - timedelta(hours=1),
        )
        store.upsert_lexical_entry(lex)
        assert len(store.list_due_lexical_entries(DEFAULT_USER_ID, before=now)) == 1

        # Concept ledger
        concept = ConceptLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            canonical_key="quantitative_tightening",
            domain="finance",
            depth_level=2,
            trilingual_terms={"en": "QT", "ja": "量的引き締め", "de": "bilanzabbau"},
        )
        store.upsert_concept(concept)
        assert store.get_concept(DEFAULT_USER_ID, "quantitative_tightening") is not None

        # Commute flag idempotent event_id
        flag_req = CommuteFlagRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            article_id=pinned_id,
            paragraph_id="p1",
            selected_text="yield curve control",
        )
        saved_flag, created_first = store.create_commute_flag(flag_req, event_id="flag-evt-1")
        replay_flag, created_second = store.create_commute_flag(flag_req, event_id="flag-evt-1")
        assert created_first is True
        assert created_second is False
        assert saved_flag.id == replay_flag.id

        # Dossier & Thesis card
        dossier = DossierRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            slug="global-liquidity-2026",
            title="Global Liquidity 2026",
            domain="finance",
        )
        store.upsert_dossier(dossier)
        thesis = ThesisCardRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            dossier_id=dossier.id,
            source_article_id=pinned_id,
            paragraph_anchor="p1",
            core_claim="Duration supply shifts push term premia higher.",
            causal_dominoes=["Fiscal issuance", "Dealer balance sheet cap", "Term premium"],
        )
        store.upsert_thesis_card(thesis)
        assert len(store.list_thesis_cards(DEFAULT_USER_ID, dossier_id=dossier.id)) == 1

        # Factory respects offline mode
        cfg = WorkerSettings(
            _env_file=None,
            offline_mode="true",
            local_data_dir=str(tmp_path / "factory_data"),
        )
        factory_db = create_db_client(cfg)
        try:
            assert isinstance(factory_db, OfflineSupabaseStore)
        finally:
            factory_db.close()
    finally:
        store.close()


class _FakeQueryBuilder:
    def __init__(self, client: _FakeSupabaseClient, table_name: str) -> None:
        self._client = client
        self._table = table_name
        self._op = "select"
        self._payload: Any = None
        self._filters: list[tuple[str, str, Any]] = []

    def select(self, *_args) -> _FakeQueryBuilder:
        self._op = "select"
        return self

    def upsert(self, payload: dict, **_kwargs) -> _FakeQueryBuilder:
        self._op = "upsert"
        self._payload = payload
        return self

    def update(self, payload: dict) -> _FakeQueryBuilder:
        self._op = "update"
        self._payload = payload
        return self

    def eq(self, col: str, val: Any) -> _FakeQueryBuilder:
        self._filters.append(("eq", col, val))
        return self

    def in_(self, col: str, vals: list[Any]) -> _FakeQueryBuilder:
        self._filters.append(("in", col, vals))
        return self

    def lt(self, col: str, val: Any) -> _FakeQueryBuilder:
        self._filters.append(("lt", col, val))
        return self

    def lte(self, col: str, val: Any) -> _FakeQueryBuilder:
        self._filters.append(("lte", col, val))
        return self

    def order(self, *_args, **_kwargs) -> _FakeQueryBuilder:
        return self

    def limit(self, *_args) -> _FakeQueryBuilder:
        return self

    def execute(self) -> SimpleNamespace:
        self._client.recorded_queries.append(
            (self._table, self._op, self._payload, list(self._filters))
        )
        if self._op in ("upsert", "update"):
            return SimpleNamespace(data=[self._payload])
        return SimpleNamespace(data=[])


class _FakeRpcCall:
    def __init__(self, data: list[dict]) -> None:
        self._data = data

    def execute(self) -> SimpleNamespace:
        return SimpleNamespace(data=self._data)


class _FakeSupabaseClient:
    def __init__(self) -> None:
        self.recorded_queries: list[tuple] = []
        self.rpc_calls: list[tuple[str, dict]] = []

    def table(self, name: str) -> _FakeQueryBuilder:
        return _FakeQueryBuilder(self, name)

    def rpc(self, fn: str, params: dict) -> _FakeRpcCall:
        self.rpc_calls.append((fn, params))
        return _FakeRpcCall(
            [{"archived_id": str(uuid.uuid4()), "audio_key_to_purge": "users/u/a.opus"}]
        )


def test_live_supabase_store_with_mock_client() -> None:
    fake_client = _FakeSupabaseClient()
    live = LiveSupabaseStore(client=fake_client)
    try:
        purged = live.metabolize_expired_articles(DEFAULT_USER_ID)
        assert len(purged) == 1
        assert purged[0][1] == "users/u/a.opus"
        assert fake_client.rpc_calls == [
            ("metabolize_expired_articles", {"target_user": DEFAULT_USER_ID})
        ]

        dossier = DossierRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            slug="ai-agents",
            title="AI Agents",
            domain="ai",
        )
        saved = live.upsert_dossier(dossier)
        assert saved.slug == "ai-agents"
        assert fake_client.recorded_queries[-1][0] == "dossiers"
        assert fake_client.recorded_queries[-1][1] == "upsert"
    finally:
        live.close()


# ---------------------------------------------------------------------------
# F06: LLM Providers, Proxy Guard, Antigravity Repair, Gemini Interactions
# ---------------------------------------------------------------------------


def test_zero_key_safety_and_socks_proxy_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setenv("ALL_PROXY", "socks5://127.0.0.1:7897")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:7897")

    cfg = WorkerSettings(_env_file=None, gemini_api_key=None)
    assert resolve_gemini_api_key(settings=cfg) is None

    ag = AntigravityProvider(settings=cfg)
    gm = GeminiAPIProvider(settings=cfg)
    tts = TTSProvider(settings=cfg)
    tr = TranscribeProvider(settings=cfg)

    assert ag.is_available() is False
    assert gm.is_available() is False
    assert tts.is_gemini_available() is False
    assert tr.is_available() is False

    # Building genai.Client with explicit dummy key succeeds even under ALL_PROXY=socks5://
    client = build_genai_client(api_key="dummy-key-for-client-init", settings=cfg)
    assert client is not None


async def test_fake_llm_provider_validates_contracts() -> None:
    valid_payload = {
        "syntax_notes": ["Main clause uses inversion."],
        "written_text": "Seldom have central banks tightened so rapidly.",
        "spoken_text": "Central banks rarely raise rates this fast.",
        "false_friends": [],
    }
    fake = FakeLLMProvider(
        responses={TrackAResponse: valid_payload},
        text_responses=["hello world"],
    )
    assert await fake.generate_text("hi") == "hello world"
    parsed = await fake.generate_structured("analyze", TrackAResponse)
    assert isinstance(parsed, TrackAResponse)
    assert parsed.written_text.startswith("Seldom")

    bad_fake = FakeLLMProvider(responses={TrackAResponse: {"syntax_notes": []}})
    with pytest.raises(ValidationError):
        await bad_fake.generate_structured("analyze", TrackAResponse)


def test_antigravity_json_repair_helpers() -> None:
    fenced = 'Sure! Here is the JSON:\n```json\n{"a": "hello, } world", "b": [1, 2,],}\n```\nHope it helps!'
    assert strip_markdown_fences(fenced).startswith("{")
    extracted = extract_json_payload(fenced)
    assert extracted.startswith("{") and extracted.endswith("}")
    repaired = repair_malformed_json(fenced)
    loaded = json.loads(repaired)
    assert loaded == {"a": "hello, } world", "b": [1, 2]}

    parsed = parse_and_validate_json(
        '```json\n{"syntax_notes": ["S-V-O",], "written_text": "W", "spoken_text": "S", "false_friends": [],}\n```',
        TrackAResponse,
    )
    assert parsed.syntax_notes == ["S-V-O"]


async def test_antigravity_provider_retry_and_remote_no_structured_args() -> None:
    seen_prompts: list[str] = []

    async def flaky_runner(prompt: str, _sys: str | None, _schema: type | None) -> str:
        seen_prompts.append(prompt)
        if len(seen_prompts) == 1:
            return '{"syntax_notes": "not-a-list"}'
        if len(seen_prompts) == 2:
            return "not json at all"
        return (
            'Here you go:\n```json\n'
            '{"syntax_notes": ["Clause 1",], "written_text": "Formal", "spoken_text": "Casual", "false_friends": []}\n'
            "```"
        )

    provider = AntigravityProvider(raw_runner=flaky_runner, max_retries=3)
    result = await provider.generate_structured("Break down sentence", TrackAResponse)
    assert len(seen_prompts) == 3
    assert "Previous output failed" in seen_prompts[1]
    assert result.spoken_text == "Casual"

    async def always_bad(_p: str, _s: str | None, _m: type | None) -> str:
        return "broken"

    failing = AntigravityProvider(raw_runner=always_bad, max_retries=2)
    with pytest.raises(StructuredOutputError):
        await failing.generate_structured("Break down", TrackAResponse)

    # Remote mode must NOT pass response_format or temperature
    captured_kwargs: list[dict] = []

    class _FakeInteractions:
        async def create(self, **kwargs):
            captured_kwargs.append(kwargs)
            return SimpleNamespace(
                output_text='{"syntax_notes":["ok"],"written_text":"W","spoken_text":"S","false_friends":[]}'
            )

    remote_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FakeInteractions()))
    remote_provider = AntigravityProvider(mode="remote", genai_client=remote_client)
    remote_res = await remote_provider.generate_structured("Analyze", TrackAResponse)
    assert remote_res.written_text == "W"
    assert captured_kwargs[0]["agent"] == "antigravity-preview-09-2026"
    assert captured_kwargs[0]["environment"] == "remote"
    assert "response_format" not in captured_kwargs[0]
    assert "temperature" not in captured_kwargs[0]


async def test_gemini_api_provider_interactions_structured_output() -> None:
    recorded: list[dict] = []

    class _FakeInteractions:
        async def create(self, **kwargs):
            recorded.append(kwargs)
            if "response_format" in kwargs:
                return SimpleNamespace(
                    output_text=json.dumps(
                        {
                            "answer_markdown": "Margins compress as rates rise.",
                            "causal_points": ["Hike", "Discount rate up"],
                            "steelman_counter": "Pricing power offsets cost.",
                            "assumptions": ["Static leverage"],
                        }
                    )
                )
            return SimpleNamespace(output_text="Plain text answer.")

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FakeInteractions()))
    provider = GeminiAPIProvider(model="gemini-4-hydrogen", client=fake_client)

    txt = await provider.generate_text("Explain QT", temperature=0.2)
    assert txt == "Plain text answer."

    structured = await provider.generate_structured("Explain QT", TrackBResponse)
    assert structured.steelman_counter == "Pricing power offsets cost."
    rf = recorded[-1]["response_format"]
    assert rf["type"] == "text"
    assert rf["mime_type"] == "application/json"
    assert "properties" in rf["schema"]


# ---------------------------------------------------------------------------
# F07: TTS Provider Tests (Real FFmpeg libopus + Mock Gemini + Edge Fallback)
# ---------------------------------------------------------------------------


async def test_tts_offline_real_ffmpeg_opus_and_timings(tmp_path: Path) -> None:
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
    )
    tts = TTSProvider(settings=cfg, backend="offline")
    out_opus = tmp_path / "out" / "article.opus"
    result = await tts.synthesize_segments(
        [
            TTSSegmentInput(segment_id="p1", text="First sentence for commute audio.", lang="en"),
            TTSSegmentInput(segment_id="p2", text="Second sentence with longer duration for testing.", lang="en"),
        ],
        output_path=out_opus,
    )

    assert result.backend_used == "offline_tone"
    assert result.opus_bytes[:4] == b"OggS"
    assert out_opus.is_file()
    assert len(result.segments) == 2
    assert result.segments[0].audio_start_sec == 0.0
    assert result.segments[0].audio_end_sec > 0.0
    assert result.segments[1].audio_start_sec == result.segments[0].audio_end_sec
    assert result.duration_sec > 0.0

    # Verify via ffprobe that actual codec is opus
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(out_opus),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert probe.stdout.strip() == "opus"


async def test_tts_gemini_single_and_multi_speaker_no_double_riff(tmp_path: Path) -> None:
    wav_file = tmp_path / "sample.wav"
    generate_synthetic_wav(wav_file, duration_sec=0.4)
    raw_wav = wav_file.read_bytes()
    assert raw_wav[:4] == b"RIFF"
    b64_wav = base64.b64encode(raw_wav).decode("ascii")

    calls: list[dict] = []

    class _FakeInteractions:
        async def create(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(
                output_audio=SimpleNamespace(data=b64_wav, mime_type="audio/wav")
            )

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FakeInteractions()))
    cfg = WorkerSettings(_env_file=None, local_data_dir=str(tmp_path / "local"))
    tts = TTSProvider(settings=cfg, backend="gemini", genai_client=fake_client)

    single = await tts.synthesize_segments(
        [TTSSegmentInput(segment_id="s1", text="Hello", style="Read briskly", lang="en")]
    )
    assert single.backend_used == "gemini_tts"
    assert single.opus_bytes[:4] == b"OggS"
    assert calls[0]["generation_config"]["speech_config"] == [{"voice": "Kore"}]
    assert calls[0]["response_format"] == {"type": "audio"}

    dialogue = await tts.synthesize_dialogue(
        [
            TTSSegmentInput(segment_id="t1", text="Good morning.", speaker="HostA", style="Upbeat"),
            TTSSegmentInput(segment_id="t2", text="Rates held steady today.", speaker="HostB"),
        ],
        speaker_voices={"HostA": "Kore", "HostB": "Puck"},
    )
    assert dialogue.backend_used == "gemini_tts"
    assert dialogue.opus_bytes[:4] == b"OggS"
    assert len(dialogue.segments) == 2
    assert calls[1]["generation_config"]["speech_config"] == {
        "speakers": [
            {"speaker": "HostA", "voice": "Kore"},
            {"speaker": "HostB", "voice": "Puck"},
        ]
    }

    # Chunking under 8,192-token limit
    long_text = " ".join(["Liquidity tightened across core funding markets."] * 250)
    chunks = split_text_for_tts(long_text)
    assert len(chunks) >= 2


async def test_tts_edge_fallback_when_gemini_fails(tmp_path: Path) -> None:
    wav_file = tmp_path / "edge_like.wav"
    generate_synthetic_wav(wav_file, duration_sec=0.35)
    sample_bytes = wav_file.read_bytes()

    class _FakeEdgeComm:
        def __init__(self, text: str, voice: str, proxy: str | None = None) -> None:
            self.text = text
            self.voice = voice
            self.proxy = proxy

        async def stream(self):
            yield {"type": "audio", "data": sample_bytes}

    class _FailingInteractions:
        async def create(self, **_kwargs):
            raise RuntimeError("Gemini quota exhausted")

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FailingInteractions()))
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="false",
        supabase_url="https://x.supabase.co",
        supabase_anon_key="anon",
        tts_fallback_enabled=True,
        local_data_dir=str(tmp_path / "local"),
    )
    tts = TTSProvider(
        settings=cfg,
        backend="auto",
        genai_client=fake_client,
        edge_communicator_cls=_FakeEdgeComm,
    )
    res = await tts.synthesize_segments(
        [TTSSegmentInput(segment_id="s1", text="Fallback audio test.", lang="de")]
    )
    assert res.backend_used == "edge_tts"
    assert res.opus_bytes[:4] == b"OggS"


# ---------------------------------------------------------------------------
# F08: Transcribe Provider Tests
# ---------------------------------------------------------------------------


def test_transcribe_constraints_and_wordinfo_parsing() -> None:
    assert parse_google_duration("1.250s") == 1.25
    assert parse_google_duration(None) == 0.0

    with pytest.raises(ValueError):
        validate_transcription_options(
            "smart", diarization=False, word_timestamps=True, custom_vocabulary=None
        )
    with pytest.raises(ValueError):
        validate_transcription_options(
            "verbatim",
            diarization=True,
            word_timestamps=True,
            custom_vocabulary=["Satzklammer"],
        )

    fake_interaction = SimpleNamespace(
        steps=[
            SimpleNamespace(
                type="model_output",
                content=[
                    SimpleNamespace(
                        type="text",
                        annotations=[
                            {
                                "type": "word_info",
                                "text": "Hello",
                                "start_offset": "0.100s",
                                "end_offset": "0.400s",
                                "speaker": "spk_1",
                            },
                            {
                                "type": "word_info",
                                "text": "world.",
                                "start_offset": "0.420s",
                                "end_offset": "0.900s",
                                "speaker": "spk_1",
                            },
                        ],
                    )
                ],
            )
        ]
    )
    words = extract_word_timings(fake_interaction, time_offset_sec=10.0)
    assert len(words) == 2
    assert words[0].start_sec == 10.1
    assert words[1].end_sec == 10.9
    assert words[0].speaker == "spk_1"


async def test_transcribe_memo_podcast_and_30min_chunking(tmp_path: Path) -> None:
    # Create a real 2.5s WAV so ffmpeg chunking can genuinely slice it when max_chunk_sec=1.0
    audio_file = tmp_path / "podcast.wav"
    generate_synthetic_wav(audio_file, duration_sec=2.5)

    recorded_calls: list[dict] = []

    class _FakeFiles:
        def upload(self, *, file: str):
            return SimpleNamespace(uri=f"files/{Path(file).name}")

    class _FakeInteractions:
        async def create(self, **kwargs):
            recorded_calls.append(kwargs)
            t_cfg = kwargs["generation_config"]["transcription_config"]
            if t_cfg["mode"] == "smart":
                return SimpleNamespace(output_text="Please compare written vs spoken here.")
            chunk_idx = len(recorded_calls)
            return SimpleNamespace(
                output_text=f"Chunk{chunk_idx}.",
                steps=[
                    SimpleNamespace(
                        type="model_output",
                        content=[
                            SimpleNamespace(
                                type="text",
                                annotations=[
                                    {
                                        "type": "word_info",
                                        "text": "Rates",
                                        "start_offset": "0.100s",
                                        "end_offset": "0.400s",
                                        "speaker": "spk_1",
                                    },
                                    {
                                        "type": "word_info",
                                        "text": "rose.",
                                        "start_offset": "0.450s",
                                        "end_offset": "0.850s",
                                        "speaker": "spk_1",
                                    },
                                ],
                            )
                        ],
                    )
                ],
            )

    fake_client = SimpleNamespace(
        files=_FakeFiles(),
        aio=SimpleNamespace(interactions=_FakeInteractions()),
    )
    cfg = WorkerSettings(_env_file=None, local_data_dir=str(tmp_path / "local"))
    provider = TranscribeProvider(settings=cfg, genai_client=fake_client, max_chunk_sec=1.0)

    memo = await provider.transcribe_voice_memo(audio_file)
    assert memo.text == "Please compare written vs spoken here."
    assert recorded_calls[0]["generation_config"]["transcription_config"]["mode"] == "smart"

    recorded_calls.clear()
    podcast = await provider.transcribe_podcast(
        audio_file,
        sentences=["Rates rose.", "Rates rose.", "Rates rose."],
        diarization=True,
        word_timestamps=True,
    )
    # 2.5s split with max_chunk_sec=1.0 -> 3 real ffmpeg chunks
    assert len(recorded_calls) == 3
    assert len(podcast.words) == 6
    # Chunk 1 offset = 0.0, Chunk 2 offset = 1.0, Chunk 3 offset = 2.0
    assert podcast.words[0].start_sec == 0.1
    assert podcast.words[2].start_sec == 1.1
    assert podcast.words[4].start_sec == 2.1
    assert len(podcast.segments) == 3

    # Offline fallback returns deterministic TranscriptionResult
    offline_cfg = WorkerSettings(
        _env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "off")
    )
    off_provider = TranscribeProvider(settings=offline_cfg)
    off_res = await off_provider.transcribe_podcast(audio_file)
    assert isinstance(off_res, TranscriptionResult)
    assert len(off_res.words) > 0
    assert len(off_res.segments) == 2


# ---------------------------------------------------------------------------
# Iteration 2 Regression Tests (Findings 1, 2, 3, 5, 7, 8)
# ---------------------------------------------------------------------------


def test_r2_validation_rejects_whitespace_and_control_chars() -> None:
    for bad_key in (
        "users/ /b.json",
        "users/ a /b.json",
        "users/a/b\x00c.json",
        "users/a/b\nc.json",
    ):
        with pytest.raises(ValueError):
            validate_r2_key(bad_key)

    for bad_prefix in (
        "users/ /",
        "users/ a/",
        "users/a\x00/",
        "users/u1//",
        "users/ ",
    ):
        with pytest.raises(ValueError):
            validate_r2_prefix(bad_prefix)

    with pytest.raises(ValueError):
        build_memo_audio_key(" user-with-space ", str(uuid.uuid4()))
    with pytest.raises(ValueError):
        build_bundle_asset_key(DEFAULT_USER_ID, "fig\x001", date_str="2026-11-26")


def test_offline_supabase_cross_user_id_collision_raises_permission_error() -> None:
    user_a = DEFAULT_USER_ID
    user_b = "00000000-0000-0000-0000-000000000002"
    store = OfflineSupabaseStore(db_path=":memory:")
    try:
        store.ensure_default_profile(UserCognitiveProfile(user_id=user_b, display_name="User B"))

        sub_id = str(uuid.uuid4())
        store.upsert_source_subscription(
            SourceSubscriptionRow(
                id=sub_id,
                user_id=user_a,
                name="User A Feed",
                lang="en",
                domain="finance",
                source_type="rss_full",
                feed_url="https://example.com/a.xml",
            )
        )
        with pytest.raises(PermissionError):
            store.upsert_source_subscription(
                SourceSubscriptionRow(
                    id=sub_id,
                    user_id=user_b,
                    name="Hijacked Sub",
                    lang="en",
                    domain="finance",
                    source_type="rss_full",
                    feed_url="https://example.com/b.xml",
                )
            )
        subs_a = store.list_source_subscriptions(user_a)
        assert subs_a[0].name == "User A Feed"

        art_id = str(uuid.uuid4())
        store.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=user_a,
                funnel_stage="L2_BUNDLE",
                ingest_origin="auto_feed",
                lang="en",
                domain="ai",
                title="User A Article",
            )
        )
        with pytest.raises(PermissionError):
            store.upsert_article(
                StudyArticleRow(
                    id=art_id,
                    user_id=user_b,
                    funnel_stage="L2_BUNDLE",
                    ingest_origin="auto_feed",
                    lang="en",
                    domain="ai",
                    title="Hijacked by User B",
                )
            )
        art_a = store.get_article(art_id, user_a)
        assert art_a is not None and art_a.title == "User A Article"

        dos_id = str(uuid.uuid4())
        store.upsert_dossier(
            DossierRow(
                id=dos_id,
                user_id=user_a,
                slug="macro-a",
                title="Macro A",
                domain="finance",
            )
        )
        with pytest.raises(PermissionError):
            store.upsert_dossier(
                DossierRow(
                    id=dos_id,
                    user_id=user_b,
                    slug="macro-b",
                    title="Hijacked Dossier",
                    domain="finance",
                )
            )
        assert store.get_dossier(dos_id, user_a).title == "Macro A"

        card_id = str(uuid.uuid4())
        store.upsert_thesis_card(
            ThesisCardRow(
                id=card_id,
                user_id=user_a,
                dossier_id=dos_id,
                core_claim="Original A",
            )
        )
        with pytest.raises(PermissionError):
            store.upsert_thesis_card(
                ThesisCardRow(
                    id=card_id,
                    user_id=user_b,
                    dossier_id=dos_id,
                    core_claim="Hijacked B",
                )
            )
        assert store.get_thesis_card(card_id, user_a).core_claim == "Original A"

        lex_id = str(uuid.uuid4())
        store.upsert_lexical_entry(
            LexicalLedgerRow(
                id=lex_id,
                user_id=user_a,
                lang="en",
                lemma="alpha",
                zh_core_gloss="阿尔法",
                next_review_at=datetime.now(timezone.utc),
            )
        )
        with pytest.raises(PermissionError):
            store.upsert_lexical_entry(
                LexicalLedgerRow(
                    id=lex_id,
                    user_id=user_b,
                    lang="en",
                    lemma="beta",
                    zh_core_gloss="贝塔",
                    next_review_at=datetime.now(timezone.utc),
                )
            )
        assert store.get_lexical_entry(user_a, "en", "alpha") is not None

        con_id = str(uuid.uuid4())
        store.upsert_concept(
            ConceptLedgerRow(
                id=con_id,
                user_id=user_a,
                canonical_key="concept_a",
                domain="ai",
            )
        )
        with pytest.raises(PermissionError):
            store.upsert_concept(
                ConceptLedgerRow(
                    id=con_id,
                    user_id=user_b,
                    canonical_key="concept_b",
                    domain="ai",
                )
            )
        assert store.get_concept(user_a, "concept_a") is not None

        flag_id = str(uuid.uuid4())
        store.create_commute_flag(
            CommuteFlagRow(
                id=flag_id,
                user_id=user_a,
                article_id=art_id,
                paragraph_id="p1",
            )
        )
        with pytest.raises(PermissionError):
            store.create_commute_flag(
                CommuteFlagRow(
                    id=flag_id,
                    user_id=user_b,
                    article_id=art_id,
                    paragraph_id="p1",
                )
            )
    finally:
        store.close()


def test_antigravity_prose_citation_prefix_and_smart_quotes_repair() -> None:
    prose_prefixed = (
        'Note [1]: {"syntax_notes": ["S-V-O"], "written_text": "W", '
        '"spoken_text": "S", "false_friends": []}'
    )
    extracted = extract_json_payload(prose_prefixed)
    assert extracted.startswith("{")
    parsed = parse_and_validate_json(prose_prefixed, TrackAResponse)
    assert parsed.syntax_notes == ["S-V-O"]

    smart_quote_payload = (
        '{"syntax_notes": ["He said \u201chi\u201d"], "written_text": "W", '
        '"spoken_text": "S", "false_friends": [], "extra_ok": True}'
    )
    repaired = repair_malformed_json(smart_quote_payload)
    loaded = json.loads(repaired)
    assert loaded["syntax_notes"] == ["He said \u201chi\u201d"]
    assert loaded["extra_ok"] is True

    # Structural smart quotes outside ASCII strings are still repaired safely
    structural_smart = (
        '{\u201csyntax_notes\u201d: [\u201cS-V-O\u201d], \u201cwritten_text\u201d: "He said \u201cgo\u201d", '
        '\u201cspoken_text\u201d: "S", \u201cfalse_friends\u201d: [],}'
    )
    parsed_structural = parse_and_validate_json(structural_smart, TrackAResponse)
    assert parsed_structural.written_text == "He said \u201cgo\u201d"


async def test_tts_dialogue_fallback_preserves_speaker_voices_and_backend(
    tmp_path: Path,
) -> None:
    wav_file = tmp_path / "edge_voice.wav"
    generate_synthetic_wav(wav_file, duration_sec=0.35)
    sample_bytes = wav_file.read_bytes()

    captured_voices: list[tuple[str, str]] = []

    class _FakeEdgeComm:
        def __init__(self, text: str, voice: str, proxy: str | None = None) -> None:
            del proxy
            captured_voices.append((text, voice))

        async def stream(self):
            yield {"type": "audio", "data": sample_bytes}

    class _FailingInteractions:
        async def create(self, **_kwargs):
            raise RuntimeError("Gemini TTS unavailable")

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FailingInteractions()))
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="false",
        supabase_url="https://x.supabase.co",
        supabase_anon_key="anon",
        tts_fallback_enabled=True,
        local_data_dir=str(tmp_path / "local"),
    )
    tts = TTSProvider(
        settings=cfg,
        backend="auto",
        genai_client=fake_client,
        edge_communicator_cls=_FakeEdgeComm,
    )
    res = await tts.synthesize_dialogue(
        [
            TTSSegmentInput(segment_id="t1", text="Host A speaks.", speaker="HostA", lang="en"),
            TTSSegmentInput(segment_id="t2", text="Host B replies.", speaker="HostB", lang="en"),
        ],
        speaker_voices={
            "HostA": "en-US-JennyNeural",
            "HostB": "en-US-GuyNeural",
        },
    )
    assert res.backend_used == "edge_tts"
    assert tts.backend == "auto"
    assert captured_voices == [
        ("Host A speaks.", "en-US-JennyNeural"),
        ("Host B replies.", "en-US-GuyNeural"),
    ]


def test_transcribe_align_words_to_unspaced_japanese_sentences() -> None:
    ja_words = [
        WordTiming(text="日銀", start_sec=0.0, end_sec=0.3, speaker="spk_1"),
        WordTiming(text="は", start_sec=0.3, end_sec=0.4, speaker="spk_1"),
        WordTiming(text="利上げ", start_sec=0.4, end_sec=0.8, speaker="spk_1"),
        WordTiming(text="を", start_sec=0.8, end_sec=0.9, speaker="spk_1"),
        WordTiming(text="決定した。", start_sec=0.9, end_sec=1.4, speaker="spk_1"),
        WordTiming(text="円", start_sec=1.5, end_sec=1.7, speaker="spk_2"),
        WordTiming(text="相場", start_sec=1.7, end_sec=2.0, speaker="spk_2"),
        WordTiming(text="は", start_sec=2.0, end_sec=2.1, speaker="spk_2"),
        WordTiming(text="急伸した。", start_sec=2.1, end_sec=2.7, speaker="spk_2"),
    ]
    aligned = align_words_to_sentences(
        ja_words,
        sentences=["日銀は利上げを決定した。", "円相場は急伸した。"],
    )
    assert len(aligned) == 2
    assert aligned[0].start_sec == 0.0
    assert aligned[0].end_sec == 1.4
    assert len(aligned[0].words) == 5
    assert aligned[1].start_sec == 1.5
    assert aligned[1].end_sec == 2.7
    assert len(aligned[1].words) == 4


# ---------------------------------------------------------------------------
# Iteration 3 Regression Tests (Smart-Quote Brace Splitting & TTS Edge Voices)
# ---------------------------------------------------------------------------


def test_antigravity_structural_smart_quotes_with_inner_brace() -> None:
    payload = (
        '{\u201csyntax_notes\u201d: [\u201ca}b\u201d], '
        '\u201cwritten_text\u201d: "He said \u201cgo\u201d", '
        '\u201cspoken_text\u201d: "S", '
        '\u201cfalse_friends\u201d: []}'
    )
    extracted = extract_json_payload(payload)
    assert extracted.startswith("{")
    parsed_extracted = json.loads(repair_malformed_json(payload))
    assert parsed_extracted["syntax_notes"] == ["a}b"]

    validated = parse_and_validate_json(payload, TrackAResponse)
    assert validated.syntax_notes == ["a}b"]
    assert validated.written_text == "He said \u201cgo\u201d"
    assert validated.spoken_text == "S"

    # Also succeeds when preceded by an unrelated valid dict citation
    prefixed = f'Note [1]: {{"note": "prefix"}} then {payload}'
    validated_prefixed = parse_and_validate_json(prefixed, TrackAResponse)
    assert validated_prefixed.syntax_notes == ["a}b"]


async def test_tts_dialogue_gemini_speaker_voices_fallback_to_valid_edge_voices(
    tmp_path: Path,
) -> None:
    wav_file = tmp_path / "edge_fallback.wav"
    generate_synthetic_wav(wav_file, duration_sec=0.3)
    sample_bytes = wav_file.read_bytes()

    captured_voices: list[tuple[str, str]] = []

    class _FakeEdgeComm:
        def __init__(self, text: str, voice: str, proxy: str | None = None) -> None:
            del proxy
            captured_voices.append((text, voice))

        async def stream(self):
            yield {"type": "audio", "data": sample_bytes}

    class _FailingInteractions:
        async def create(self, **_kwargs):
            raise RuntimeError("Gemini TTS quota exceeded")

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FailingInteractions()))
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="false",
        supabase_url="https://x.supabase.co",
        supabase_anon_key="anon",
        tts_fallback_enabled=True,
        local_data_dir=str(tmp_path / "local"),
    )
    tts = TTSProvider(
        settings=cfg,
        backend="auto",
        genai_client=fake_client,
        edge_communicator_cls=_FakeEdgeComm,
    )
    res = await tts.synthesize_dialogue(
        [
            TTSSegmentInput(segment_id="t1", text="Host A opens.", speaker="HostA", lang="en"),
            TTSSegmentInput(segment_id="t2", text="Host B answers.", speaker="HostB", lang="en"),
        ],
        speaker_voices={"HostA": "Kore", "HostB": "Puck"},
    )
    assert res.backend_used == "edge_tts"
    assert tts.backend == "auto"
    assert len(captured_voices) == 2
    voice_a = captured_voices[0][1]
    voice_b = captured_voices[1][1]
    assert voice_a not in ("Kore", "Puck")
    assert voice_b not in ("Kore", "Puck")
    assert "Neural" in voice_a and "-" in voice_a
    assert "Neural" in voice_b and "-" in voice_b
    assert voice_a != voice_b
