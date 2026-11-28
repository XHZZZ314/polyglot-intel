"""Milestone M2 tests: ModelRouter, secret/SSRF store, vision/TTS/Docling fixes, morphology, ingest perf & podcast RSS."""

from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
import uuid
import xml.etree.ElementTree as ET

from fastapi.testclient import TestClient
import httpx
import pytest

from config import DEFAULT_USER_ID, WorkerSettings
from db.async_facade import AsyncStoreFacade
from db.supabase_client import OfflineSupabaseStore
from pipelines.ingest_funnel import (
    _extract_event_signals,
    cluster_same_event_items,
    run_ingest_pipeline,
)
from pipelines.morphology import (
    build_ja_bunsetsu_tokens,
    detect_de_satzklammer,
    katakana_to_hiragana,
    lemmatize_de,
    morphology_capabilities,
    split_de_compounds,
)
from pipelines.pdf_cleaner import (
    CleanedAsset,
    CleanedDocument,
    generate_asset_intuition,
    get_shared_cpu_docling_converter,
)
from pipelines.podcast_feed import (
    build_podcast_rss_xml,
    configure_r2_abort_multipart_lifecycle,
    publish_podcast_feed,
)
from providers.antigravity_provider import AntigravityProvider
from providers.llm_base import FakeLLMProvider, LLMProvider
from providers.model_router import (
    CircuitBreakerRegistry,
    ModelRouter,
    RouteTarget,
    RoutingConfig,
)
from providers.openai_compat_provider import OpenAICompatProvider
from providers.secret_store import (
    EndpointNotTrustedError,
    LocalSecretStore,
    TrustedEndpointStore,
    mask_secret,
)
from providers.storage_r2 import LocalR2Store, build_bundle_audio_key
from providers.tts_provider import TTSProvider, TTSSegmentInput, generate_synthetic_wav
from schemas import (
    LexicalLedgerRow,
    SourceSubscriptionRow,
    StudyArticleRow,
    TrackAResponse,
)
from server import create_app


# ---------------------------------------------------------------------------
# 1. LocalSecretStore + TrustedEndpointStore SSRF Guard
# ---------------------------------------------------------------------------


def test_local_secret_store_and_trusted_endpoint_ssrf_guard(tmp_path: Path) -> None:
    secrets = LocalSecretStore(fallback_path=tmp_path / "secrets.json", use_keyring=False)
    secrets.set_secret("gemini_api_key", "AIzaSySecretKey123456")
    assert secrets.get_secret("gemini_api_key") == "AIzaSySecretKey123456"
    assert mask_secret("AIzaSySecretKey123456") == "AIza...3456"
    assert mask_secret("") == ""

    trusted = TrustedEndpointStore(tmp_path / "trusted.json")
    assert trusted.is_allowed("https://api.openai.com/v1") is True
    assert trusted.is_allowed("https://api.deepseek.com/v1") is True
    assert trusted.is_allowed("http://127.0.0.1:11434/v1") is True
    # Untrusted external URL must be blocked!
    assert trusted.is_allowed("https://evil-exfil.example.com/v1") is False
    with pytest.raises(EndpointNotTrustedError):
        trusted.assert_allowed("https://evil-exfil.example.com/v1")
    # Plain HTTP on non-loopback is rejected even on explicit approval
    with pytest.raises(EndpointNotTrustedError):
        trusted.approve_origin("http://my-remote-proxy.example.com/v1")
    # Explicit HTTPS approval succeeds and persists across reload
    origin = trusted.approve_origin("https://relay.my-company.example/v1")
    assert origin == "https://relay.my-company.example"
    reloaded = TrustedEndpointStore(tmp_path / "trusted.json")
    assert reloaded.is_allowed("https://relay.my-company.example/v1/chat/completions") is True


# ---------------------------------------------------------------------------
# 2. ModelRouter: Fault-Domain Failover, 401/403 Instant Jump, 429 & Circuit Breaker
# ---------------------------------------------------------------------------


class _FailingProvider(LLMProvider):
    def __init__(self, name: str, exc: Exception) -> None:
        self._name = name
        self._exc = exc
        self.calls = 0

    @property
    def provider_name(self) -> str:
        return self._name

    def is_available(self) -> bool:
        return True

    async def generate_text(self, prompt: str, **kwargs) -> str:
        self.calls += 1
        raise self._exc

    async def generate_structured(self, prompt: str, schema_model, **kwargs):
        self.calls += 1
        raise self._exc

    async def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
        self.calls += 1
        raise self._exc


async def test_model_router_auth_jumps_fault_domain_and_429_tries_same_domain(tmp_path: Path) -> None:
    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path))
    routing = RoutingConfig(
        fast=RouteTarget(provider="antigravity", model="gemini-3.5-flash"),
        openai_compat_base_url="https://api.deepseek.com/v1",
        openai_compat_default_model="deepseek-chat",
        openai_compat_supports_vision=False,
    )

    # Case A: 401/403 on Google domain must skip other Google candidates and jump straight to openai_compat!
    ag_auth_fail = _FailingProvider("antigravity", RuntimeError("HTTP 401 Unauthorized invalid api key"))
    gm_same_domain = _FailingProvider("gemini_api", RuntimeError("should not be called"))
    oai_ok = FakeLLMProvider(text_responses=["Recovered from DeepSeek"])

    router_auth = ModelRouter(
        settings=cfg,
        routing_config=routing,
        provider_overrides={
            ("antigravity", "gemini-3.5-flash"): ag_auth_fail,
            ("gemini_api", "gemini-4-hydrogen"): gm_same_domain,
            ("gemini_api", "gemini-3.5-flash"): gm_same_domain,
            ("openai_compat", "deepseek-chat"): oai_ok,
        },
    )
    txt, meta = await router_auth.generate_text_with_meta("Summarize", purpose="fast")
    assert txt == "Recovered from DeepSeek"
    assert meta.provider == "openai_compat"
    assert meta.model == "deepseek-chat"
    assert meta.is_fallback is True
    assert ag_auth_fail.calls == 1
    assert gm_same_domain.calls == 0  # Skipped same fault domain immediately!

    # Case B: 429 rate limit tries alternate model in same fault domain first
    ag_429 = _FailingProvider("antigravity", RuntimeError("429 RESOURCE_EXHAUSTED rate limit"))
    gm_alt_ok = FakeLLMProvider(text_responses=["Recovered from Gemini alt model"])
    router_429 = ModelRouter(
        settings=cfg,
        routing_config=routing,
        provider_overrides={
            ("antigravity", "gemini-3.5-flash"): ag_429,
            ("gemini_api", "gemini-4-hydrogen"): gm_alt_ok,
            ("openai_compat", "deepseek-chat"): oai_ok,
        },
    )
    txt2, meta2 = await router_429.generate_text_with_meta("Summarize", purpose="fast")
    assert txt2 == "Recovered from Gemini alt model"
    assert meta2.provider == "gemini_api"
    assert meta2.model == "gemini-4-hydrogen"
    assert meta2.is_fallback is True
    assert router_429.get_ai_stats_snapshot()["gemini_api:gemini-4-hydrogen"]["fallbacks"] == 1


def test_circuit_breaker_opens_and_recovers() -> None:
    now = [100.0]
    cb = CircuitBreakerRegistry(
        failure_threshold=2,
        default_cooldown_sec=30.0,
        auth_cooldown_sec=120.0,
        clock=lambda: now[0],
    )
    assert cb.is_open("antigravity", "gemini-3.5-flash") is False
    cb.record_failure("antigravity", "gemini-3.5-flash", "503")
    assert cb.is_open("antigravity", "gemini-3.5-flash") is False
    cb.record_failure("antigravity", "gemini-3.5-flash", "503")
    assert cb.is_open("antigravity", "gemini-3.5-flash") is True
    now[0] += 31.0
    assert cb.is_open("antigravity", "gemini-3.5-flash") is False
    cb.record_failure("antigravity", "gemini-3.5-flash", "401", hard_auth_or_quota=True)
    assert cb.is_open("antigravity", "gemini-3.5-flash") is True
    cb.record_success("antigravity", "gemini-3.5-flash")
    assert cb.is_open("antigravity", "gemini-3.5-flash") is False


async def test_openai_compat_provider_chat_structured_and_discover_models(tmp_path: Path) -> None:
    trusted = TrustedEndpointStore(tmp_path / "trusted.json")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "deepseek-chat"}, {"id": "deepseek-reasoner"}]})
        if request.url.path.endswith("/chat/completions"):
            body = request.read().decode("utf-8")
            if "syntax_notes" in body or "JSON" in body:
                return httpx.Response(
                    200,
                    json={
                        "choices": [
                            {
                                "message": {
                                    "content": '{"syntax_notes":["Inversion"],"written_text":"W","spoken_text":"S","false_friends":[]}'
                                }
                            }
                        ]
                    },
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": "Hello from OpenAI compat"}}]},
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        prov = OpenAICompatProvider(
            base_url="https://api.deepseek.com/v1",
            model="deepseek-chat",
            api_key="sk-test-1234",
            trusted_endpoints=trusted,
            http_client=client,
        )
        models = await prov.discover_models()
        assert "deepseek-chat" in models and "deepseek-reasoner" in models
        assert await prov.generate_text("Hi") == "Hello from OpenAI compat"
        parsed = await prov.generate_structured("Analyze", TrackAResponse)
        assert parsed.written_text == "W"


# ---------------------------------------------------------------------------
# 3. Vision (Antigravity ga.Image), TTS Clean Whole-Article Fallback, Docling Singleton
# ---------------------------------------------------------------------------


async def test_antigravity_describe_figure_sends_real_ga_image_and_pdf_uses_llm(monkeypatch: pytest.MonkeyPatch) -> None:
    import google.antigravity as ga

    captured_inputs: list = []
    captured_cfgs: list = []

    class _FakeResp:
        async def text(self) -> str:
            return "Chart shows yield curve steepening after BOJ hike."

    class _FakeAgent:
        def __init__(self, cfg) -> None:
            captured_cfgs.append(cfg)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        async def chat(self, prompt_input):
            captured_inputs.append(prompt_input)
            return _FakeResp()

    monkeypatch.setattr(ga, "Agent", _FakeAgent)
    prov = AntigravityProvider(api_key="dummy-key", mode="local")
    desc = await prov.describe_figure(b"\x89PNG\r\n\x1a\nfake", "image/png", "Explain chart")
    assert "steepening" in desc
    assert isinstance(captured_inputs[0], list)
    assert len(captured_inputs[0]) == 2
    assert isinstance(captured_inputs[0][1], ga.Image)
    assert captured_inputs[0][1].mime_type == "image/png"
    assert captured_cfgs[0].retry_config.api_retry.max_retries == 1

    # pdf_cleaner.generate_asset_intuition routes through llm.describe_figure (not direct genai client)
    fake_llm = FakeLLMProvider(text_responses=["LLM routed figure intuition"])
    sample_asset = CleanedAsset(
        asset_id="fig-1",
        kind="figure",
        label="Figure 1",
        paragraph_index=0,
        image_bytes_webp=b"RIFF\x00\x00\x00\x00WEBPfake",
    )
    out = await generate_asset_intuition(
        sample_asset,
        llm=fake_llm,
    )
    assert out == "LLM routed figure intuition"


async def test_tts_mid_article_gemini_failure_falls_back_per_segment(tmp_path: Path) -> None:
    wav_file = tmp_path / "ok.wav"
    generate_synthetic_wav(wav_file, duration_sec=0.3)
    b64_wav = base64.b64encode(wav_file.read_bytes()).decode("ascii")

    class _FlakyInteractions:
        async def create(self, **kwargs):
            text = kwargs["input"][0]["content"][0]["text"]
            if "First sentence" in text:
                return SimpleNamespace(
                    output_audio=SimpleNamespace(data=b64_wav, mime_type="audio/wav")
                )
            raise RuntimeError("500 internal error mid-article")

    fake_client = SimpleNamespace(aio=SimpleNamespace(interactions=_FlakyInteractions()))
    cfg = WorkerSettings(_env_file=None, local_data_dir=str(tmp_path / "local"))
    tts = TTSProvider(settings=cfg, backend="auto", genai_client=fake_client)

    async def _fail_edge(*args, **kwargs):
        raise RuntimeError("edge offline in unit test")

    tts._synthesize_edge_chunk = _fail_edge  # type: ignore[method-assign]

    res = await tts.synthesize_segments(
        [
            TTSSegmentInput(segment_id="s1", text="First sentence.", lang="en"),
            TTSSegmentInput(segment_id="s2", text="Second sentence fails on Gemini.", lang="en"),
        ]
    )
    # Per-segment fallback: segment 1 keeps Gemini TTS, segment 2 falls back without discarding segment 1!
    assert res.backend_counts == {"gemini_tts": 1, "offline_tone": 1}
    assert len(res.segments) == 2
    assert res.segments[0].audio_start_sec == 0.0
    assert res.segments[1].audio_start_sec == res.segments[0].audio_end_sec
    assert res.opus_bytes[:4] == b"OggS"


def test_shared_docling_converter_returns_singleton_instance() -> None:
    c1 = get_shared_cpu_docling_converter()
    c2 = get_shared_cpu_docling_converter()
    assert c1 is c2


# ---------------------------------------------------------------------------
# 4. JA/DE Morphology (fugashi + Satori compound rule, simplemma + Satzklammer)
# ---------------------------------------------------------------------------


def test_ja_fugashi_morphology_and_satori_compound_rule() -> None:
    caps = morphology_capabilities()
    assert caps["ja"] == "fugashi_unidic_lite"
    assert caps["de"] in ("simplemma_rules", "spacy_de_core_news_sm")
    assert katakana_to_hiragana("キンユウ") == "きんゆう"

    # Mastered single kanji "日" does NOT hide furigana on unknown compound "日本銀行"!
    known_single = LexicalLedgerRow(
        id=str(uuid.uuid4()),
        user_id=DEFAULT_USER_ID,
        lang="ja",
        lemma="日",
        zh_core_gloss="日",
        scaffold_tier=2,
        next_review_at=datetime.now(timezone.utc),
    )
    tokens = build_ja_bunsetsu_tokens(
        "日本銀行は追加利上げを検討している。",
        ledger_map={"日": (known_single, 0.85)},
    )
    assert len(tokens) >= 5
    # Verify exact text roundtrip
    assert "".join(t.surface for t in tokens) == "日本銀行は追加利上げを検討している。"
    kanji_tokens = [t for t in tokens if any("\u4e00" <= ch <= "\u9fff" for ch in t.surface)]
    assert kanji_tokens
    # Kanji tokens receive real hiragana readings (not raw kanji!) and keep furigana visible
    for kt in kanji_tokens:
        assert kt.hideFurigana is False
        assert kt.reading is not None
        assert not any("\u4e00" <= ch <= "\u9fff" for ch in kt.reading)


def test_de_simplemma_satzklammer_separable_verbs_and_compounds() -> None:
    assert lemmatize_de("angekündigt") in ("ankündigen", "angekündigt")

    # Auxiliary Satzklammer
    arc_aux, _ = detect_de_satzklammer("Die Bundesbank hat gestern eine Zinswende angekündigt.")
    assert arc_aux is not None
    assert "hat" in arc_aux.label and "angekündigt" in arc_aux.label

    # Separable verb Satzklammer (kündigt ... an)
    arc_svp, _ = detect_de_satzklammer("Die Zentralbank kündigt heute neue Maßnahmen an.")
    assert arc_svp is not None
    assert "kündigt" in arc_svp.label and "an" in arc_svp.label

    # Compound splitter
    splits = split_de_compounds("Das Wachstumsbeschleunigungsgesetz stärkt die Speicherbandbreite.")
    words = {s.word for s in splits}
    assert "Wachstumsbeschleunigungsgesetz" in words
    assert "Speicherbandbreite" in words


# ---------------------------------------------------------------------------
# 5. Ingest Funnel: Event Signal Hygiene, Batch Dedup, Deferred PDF Clean & Error Isolation
# ---------------------------------------------------------------------------


def test_event_signals_strip_bare_years_and_stop_acronyms() -> None:
    sigs = _extract_event_signals(
        "US GDP outlook for 2026 in AI PDF report",
        "EU and UK CEO survey released in 2025.",
    )
    assert "tok:2026" not in sigs
    assert "tok:2025" not in sigs
    assert "tok:us" not in sigs
    assert "tok:gdp" not in sigs
    assert "tok:ai" not in sigs
    assert "tok:pdf" not in sigs


async def test_ingest_batch_dedup_deferred_pdf_and_l2_isolation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local"))

    try:
        # Seed 2 subscriptions: one arxiv with 5 entries, one finance RSS with 2 entries
        sub_arxiv = db.upsert_source_subscription(
            SourceSubscriptionRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                name="arXiv AI",
                lang="en",
                domain="ai",
                source_type="arxiv_api",
                feed_url="https://arxiv.example/rss",
            )
        )
        sub_fin = db.upsert_source_subscription(
            SourceSubscriptionRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                name="BIS Finance",
                lang="en",
                domain="finance",
                source_type="rss_full",
                feed_url="https://bis.example/rss",
            )
        )

        # Pre-seed a soft-deleted tombstone URL -> must NOT be re-ingested!
        deleted_art = db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                source_id=sub_fin.id,
                funnel_stage="L1_PULSE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="Deleted Story",
                original_url="https://bis.example/deleted-1",
            )
        )
        db.delete_article(deleted_art.id, DEFAULT_USER_ID)

        async def fake_fetcher(sub: SourceSubscriptionRow) -> str:
            if sub.source_type == "arxiv_api":
                items = "".join(
                    f"<item><title>Paper {i} MoE Quantization</title>"
                    f"<link>https://arxiv.org/abs/2611.0000{i}</link>"
                    f"<description>Detailed abstract {i} on sparse routing and quantization.</description></item>"
                    for i in range(1, 6)
                )
                return f'<?xml version="1.0"?><rss version="2.0"><channel>{items}</channel></rss>'
            return (
                '<?xml version="1.0"?><rss version="2.0"><channel>'
                '<item><title>Deleted Story</title><link>https://bis.example/deleted-1</link><description>Should skip.</description></item>'
                '<item><title>Fresh BIS Yield Note</title><link>https://bis.example/fresh-1</link><description>Yield curve dynamics across G10 economies and liquidity transmission.</description></item>'
                "</channel></rss>"
            )

        # Spy on clean_pdf_document to ensure it runs ONLY for L2-promoted arXiv items (<= max_l2), NOT all 5 L0 items!
        pdf_clean_calls: list[str] = []

        async def spy_clean_pdf(**kwargs):
            pdf_clean_calls.append(str(kwargs.get("url")))
            return (
                CleanedDocument(
                    title=str(kwargs.get("title") or "Paper"),
                    paragraphs=["Cleaned full paper paragraph on MoE inference throughput."],
                    publisher="arXiv",
                    published_at=datetime.now(timezone.utc),
                    original_url=kwargs.get("url"),
                    has_local_pdf=True,
                ),
                {},
            )

        import pipelines.ingest_funnel as inf_mod

        monkeypatch.setattr(inf_mod, "clean_pdf_document", spy_clean_pdf)

        # Track batch dedup usage (find_article_by_url should NOT be called N times directly)
        batch_calls: list[int] = []
        orig_batch = db.find_articles_by_urls

        def spy_batch(uid, urls, *, include_deleted=True):
            batch_calls.append(len(urls))
            return orig_batch(uid, urls, include_deleted=include_deleted)

        monkeypatch.setattr(db, "find_articles_by_urls", spy_batch)

        res = await run_ingest_pipeline(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            max_l2=2,
            settings=cfg,
            feed_fetcher=fake_fetcher,
            docling_converter=object(),
        )
        assert batch_calls  # Single batch dedup executed
        assert res.l0_count == 6  # 5 arxiv + 1 fresh BIS (deleted-1 skipped!)
        assert res.l2_count == 2
        assert len(pdf_clean_calls) <= 2  # Deferred to L2 ONLY, never all 5 in L0!

        # Verify AsyncStoreFacade works cleanly
        facade = AsyncStoreFacade(db, r2, llm_concurrency=2)
        arts = await facade.run_db(db.list_articles, DEFAULT_USER_ID)
        assert all(a.original_url != "https://bis.example/deleted-1" for a in arts)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 6. Podcast RSS Publisher & M2 Server Endpoints
# ---------------------------------------------------------------------------


async def test_podcast_rss_publish_token_rotation_and_server_ai_config_endpoints(tmp_path: Path) -> None:
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    cfg = WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
    )

    try:
        art_id = str(uuid.uuid4())
        audio_key = build_bundle_audio_key(DEFAULT_USER_ID, art_id, date_str="2026-11-27")
        r2.put_bytes(audio_key, b"OggS-fake-podcast-opus", content_type="audio/ogg")
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="BOJ Policy Shift Audio Briefing",
                r2_audio_key=audio_key,
                audio_duration_sec=125.0,
                published_at=datetime.now(timezone.utc),
            )
        )

        pub = await publish_podcast_feed(db, r2, user_id=DEFAULT_USER_ID, settings=cfg)
        assert pub.item_count == 1
        xml_text = Path(pub.xml_path).read_text(encoding="utf-8")
        root = ET.fromstring(xml_text)
        enclosure = root.find("./channel/item/enclosure")
        assert enclosure is not None
        assert enclosure.attrib["type"] == "audio/ogg"
        assert art_id in enclosure.attrib["url"]

        lifecycle = configure_r2_abort_multipart_lifecycle(r2)
        assert lifecycle["status"] == "skipped_local"

        # FastAPI M2 endpoints
        app = create_app(settings=cfg, db=db, r2=r2, start_scheduler=False)
        with TestClient(app) as client:
            r_models = client.get("/api/worker/models")
            assert r_models.status_code == 200
            assert "antigravity" in r_models.json()["providers"]

            r_cfg = client.get("/api/worker/ai-config")
            assert r_cfg.status_code == 200
            assert r_cfg.json()["routing"]["deep"]["model"] == "gemini-4-hydrogen"
            assert r_cfg.json()["morphology"]["ja"] == "fugashi_unidic_lite"

            # Untrusted OpenAI base_url without explicit approval -> 400
            r_bad = client.post(
                "/api/worker/ai-config",
                json={
                    "routing": {
                        "openai_compat_base_url": "https://untrusted-attacker.example/v1",
                    }
                },
            )
            assert r_bad.status_code == 400

            # Trusted update + custom model ID + local-only secret (NEVER written to DB routing_json!)
            r_ok = client.post(
                "/api/worker/ai-config",
                json={
                    "routing": {
                        "fast": {"provider": "gemini_api", "model": "gemini-3.5-flash"},
                        "deep": {"provider": "openai_compat", "model": "deepseek-reasoner", "base_url": "https://api.deepseek.com/v1"},
                        "openai_compat_base_url": "https://api.deepseek.com/v1",
                        "custom_models": ["my-custom-model-v1"],
                    },
                    "openai_compat_api_key": "sk-secret-local-only-9999",
                },
            )
            assert r_ok.status_code == 200
            body = r_ok.json()
            assert body["routing"]["deep"]["model"] == "deepseek-reasoner"
            assert body["masked_secrets"]["openai_compat_api_key"] == "sk-s...9999"
            db_row = db.get_ai_routing_config(DEFAULT_USER_ID)
            assert "sk-secret-local-only-9999" not in str(db_row)

            # Podcast URL + token rotation
            r_pod = client.get("/api/worker/podcast-url")
            assert r_pod.status_code == 200
            old_url = r_pod.json()["feed_url"]

            r_rot = client.post("/api/worker/podcast-token/rotate")
            assert r_rot.status_code == 200
            assert r_rot.json()["feed_url"] != old_url
    finally:
        db.close()
