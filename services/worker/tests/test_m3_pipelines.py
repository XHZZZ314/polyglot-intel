"""Isolated tests for M3 pipelines: F10 (sla_annotator), F12 (pdf_cleaner), F11 (ingest_funnel), F13 (morning_digest), F14 (flag_prewarmer)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import io
import json
from pathlib import Path
import random
import types
import uuid

import httpx
import jsonschema
from PIL import Image
import pytest

from config import DEFAULT_USER_ID, REPO_ROOT, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from pipelines.flag_prewarmer import run_flag_prewarmer
from pipelines.fsrs_engine import FSRS6Engine
from pipelines.ingest_funnel import (
    DEFAULT_SOURCE_CATALOG,
    ingest_bookmarklet,
    ingest_pdf_bytes,
    ingest_url,
    run_ingest_pipeline,
    seed_default_subscriptions,
)
from pipelines.morning_digest import (
    DIGEST_MAX_CHARS,
    DIGEST_MAX_WORDS,
    DIGEST_MIN_CHARS,
    DIGEST_MIN_WORDS,
    _DialogueTurnDraft,
    _DigestTargetDraft,
    _MorningDigestDraft,
    _normalize_brief_length,
    count_digest_words,
    run_morning_digest,
)
from pipelines.pdf_cleaner import (
    MAX_WEBP_BYTES,
    MAX_WEBP_DIM,
    build_cpu_docling_converter,
    build_socks_safe_async_client,
    clean_pdf_document,
    clean_pdf_minimal_fallback,
    compress_image_to_webp,
    extract_arxiv_id,
    render_formula_svg,
)
from pipelines.sla_annotator import (
    _LLMArticleAnnotation,
    _LLMParagraphPlan,
    _LLMSentencePlan,
    _LLMTargetChoice,
    annotate_article,
    select_candidate_pool,
)
from providers.llm_base import FakeLLMProvider
from providers.storage_r2 import (
    LocalR2Store,
    build_memo_audio_key,
    build_morning_radio_key,
)
from providers.transcribe_provider import TranscribeProvider
from providers.tts_provider import TTSProvider, encode_audio_segments_to_opus, generate_synthetic_wav
from schemas import (
    ConceptLedgerRow,
    CommuteFlagRow,
    LexicalLedgerRow,
    SatzklammerArc,
    SentenceXray,
    StudyArticleRow,
    StudyBundle,
    SyntaxArc,
    TrackAResponse,
    TrackBResponse,
)

SCHEMA_PATH = REPO_ROOT / "packages" / "contracts" / "study-bundle.schema.json"


def _validate_bundle_against_json_schema(bundle: StudyBundle) -> dict:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    payload = bundle.model_dump(mode="json", by_alias=True)
    StudyBundle.model_validate(payload)
    jsonschema.Draft202012Validator(schema).validate(payload)
    return payload


def _make_settings(tmp_path: Path) -> WorkerSettings:
    return WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
        vault_export_dir=str(tmp_path / "vault_export"),
    )


def _make_minimal_pdf_bytes(text: str) -> bytes:
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET".encode("latin-1")
    return (
        b"%PDF-1.4\n"
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n"
        b"4 0 obj << /Length "
        + str(len(stream)).encode("ascii")
        + b" >> stream\n"
        + stream
        + b"\nendstream\nendobj\n"
        b"trailer << /Root 1 0 R >>\n%%EOF\n"
    )


# ---------------------------------------------------------------------------
# F10: sla_annotator.py
# ---------------------------------------------------------------------------


def test_f10_prefilter_excludes_tier3_and_high_r_and_caps_at_35(tmp_path: Path) -> None:
    now = datetime(2026, 11, 26, 12, 0, 0, tzinfo=timezone.utc)
    engine = FSRS6Engine()
    # Known Tier 3 word + high-R recently reviewed Tier 2 word + critical R in [0.70, 0.89] word
    entries = [
        LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma="inflation",
            zh_core_gloss="通胀",
            scaffold_tier=3,
            fsrs_state=2,
            fsrs_stability=30.0,
            last_review_at=now - timedelta(days=1),
            next_review_at=now + timedelta(days=29),
        ),
        LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma="liquidity",
            zh_core_gloss="流动性",
            scaffold_tier=1,
            fsrs_state=2,
            fsrs_stability=8.0,
            last_review_at=now - timedelta(minutes=30),
            next_review_at=now + timedelta(days=8),
        ),
        LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="en",
            lemma="entrench",
            zh_core_gloss="使根深蒂固",
            scaffold_tier=1,
            fsrs_state=2,
            fsrs_stability=5.0,
            last_review_at=now - timedelta(days=10),
            next_review_at=now - timedelta(days=5),
        ),
    ]
    # Verify liquidity has R > 0.90 and entrench is <= 0.89
    assert engine.get_retrievability(entries[1], now=now) > 0.90
    r_entrench = engine.get_retrievability(entries[2], now=now)
    assert 0.70 <= r_entrench <= 0.89

    # 50+ unique tokens in text
    unique_words = [f"termword{i:02d}" for i in range(45)]
    text = (
        "Inflation and liquidity pressures entrench policy shifts across markets. "
        + " ".join(unique_words)
    )
    pool = select_candidate_pool(
        [text],
        lang="en",
        domain="finance",
        lexical_entries=entries,
        fsrs_engine=engine,
        now=now,
    )
    cand_lemmas = {c.lemma.lower() for c in pool.candidates}
    assert "inflation" not in cand_lemmas
    assert "liquidity" not in cand_lemmas
    assert "entrench" in cand_lemmas
    assert len(pool.candidates) <= 35
    assert pool.excluded_known_count >= 2


@pytest.mark.asyncio
async def test_f10_post_llm_attention_budget_clamp_tiers_xray_folding_and_schema(
    tmp_path: Path,
) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "f10.db")
    try:
        now = datetime(2026, 11, 26, 12, 0, 0, tzinfo=timezone.utc)
        db.ensure_default_profile()
        # Tier 3 leaked lemma + Tier 1 lemma + Tier 2 lemma
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="policy",
                zh_core_gloss="政策",
                scaffold_tier=3,
                fsrs_state=2,
                fsrs_stability=45.0,
                last_review_at=now - timedelta(days=1),
                next_review_at=now + timedelta(days=44),
            )
        )
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="entrench",
                zh_core_gloss="使根深蒂固",
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=5.0,
                last_review_at=now - timedelta(days=8),
                next_review_at=now - timedelta(days=3),
            )
        )
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="collateral",
                zh_core_gloss="抵押品",
                scaffold_tier=2,
                fsrs_state=2,
                fsrs_stability=15.0,
                last_review_at=now - timedelta(days=20),
                next_review_at=now - timedelta(days=5),
            )
        )
        # Depth >= 2 known concept for L1 folding
        db.upsert_concept(
            ConceptLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                canonical_key="yield_curve_inversion",
                domain="finance",
                depth_level=2,
                trilingual_terms={"en": "yield curve inversion", "ja": "逆イールド", "de": "inverse Zinskurve"},
                mastery_notes="长短端利差倒挂反映紧缩预期",
            )
        )

        # Build ~1000-word article across 4 paragraphs
        p1 = (
            "Yield curve inversion often signals tighter credit conditions. "
            "Policy shifts entrench collateral haircuts across overnight funding markets. "
            + " ".join(f"macro{i}" for i in range(230))
        )
        p2 = (
            "Funding desks monitor spreads, leverage, volatility, duration, and issuance tightly. "
            + " ".join(f"spread{i}" for i in range(240))
        )
        p3 = (
            "Global dealers rebalance treasury portfolios as cross-currency basis widens rapidly. "
            + " ".join(f"dealer{i}" for i in range(240))
        )
        p4 = (
            "Long-duration technology valuations adjust when discount rates climb unexpectedly. "
            + " ".join(f"equity{i}" for i in range(240))
        )

        # Adversarial FakeLLM returns 10 targets in p1 (incl. Tier 3 "policy" & out-of-bounds range)
        bad_targets = [
            _LLMTargetChoice(lemma="policy", inlineGloss="政策", mcqChoices=["a", "b"]),  # Tier 3 leak!
            _LLMTargetChoice(lemma="entrench", inlineGloss="使稳固", mcqChoices=[]),  # Tier 1 missing 2-choice MCQ!
            _LLMTargetChoice(lemma="collateral", inlineGloss="抵押品", mcqChoices=["x", "y"]),  # Tier 2 must clear MCQ!
            _LLMTargetChoice(lemma="credit", inlineGloss="信用", charRange=(9999, 10005)),  # out-of-bounds charRange!
            _LLMTargetChoice(lemma="tighter", inlineGloss="更紧", mcqChoices=["a"]),
            _LLMTargetChoice(lemma="signals", inlineGloss="预示", mcqChoices=[]),
            _LLMTargetChoice(lemma="markets", inlineGloss="市场", mcqChoices=[]),
            _LLMTargetChoice(lemma="overnight", inlineGloss="隔夜", mcqChoices=[]),
        ]
        fake_plan = _LLMArticleAnnotation(
            coreThesis="紧缩周期通过抵押品折价率传导至全球久期资产。",
            causalChain=["收益率曲线倒挂", "抵押品折价收紧", "科技估值重估"],
            paragraphs=[
                _LLMParagraphPlan(
                    pid="p1",
                    sentences=[
                        _LLMSentencePlan(
                            sid="p1_s1",
                            zhTranslation="收益率曲线倒挂往往预示信用条件收紧。",
                            xray=SentenceXray(
                                subjectRanges=[(0, 21)],
                                verbRanges=[(28, 35)],
                                objectRanges=[(36, 59)],
                                dimClauseRanges=[(0, 9999)],  # exceeds rawText!
                                syntaxArcs=[SyntaxArc(fromRange=(0, 5), toRange=(28, 9999), label="S-V")],
                            ),
                            selectedTargets=bad_targets,
                        ),
                        _LLMSentencePlan(
                            sid="p1_s2",
                            zhTranslation="政策转向使隔夜融资市场的抵押品折价规则根深蒂固。",
                            selectedTargets=bad_targets[:3],
                        ),
                    ],
                ),
                _LLMParagraphPlan(
                    pid="p2",
                    sentences=[
                        _LLMSentencePlan(
                            sid="p2_s1",
                            zhTranslation="资金交易台密切跟踪利差与久期。",
                            selectedTargets=[
                                _LLMTargetChoice(lemma="leverage", inlineGloss="杠杆"),
                                _LLMTargetChoice(lemma="volatility", inlineGloss="波动率"),
                                _LLMTargetChoice(lemma="duration", inlineGloss="久期"),
                                _LLMTargetChoice(lemma="issuance", inlineGloss="发行量"),
                            ],
                        )
                    ],
                ),
            ],
        )
        fake_llm = FakeLLMProvider(responses={_LLMArticleAnnotation: fake_plan})

        bundle = await annotate_article(
            title="Yield Curve Signals",
            paragraphs=[p1, p2, p3, p4],
            lang="en",
            domain="finance",
            publisher="BIS",
            db=db,
            llm=fake_llm,
            fsrs_engine=FSRS6Engine(),
            now=now,
        )
        _validate_bundle_against_json_schema(bundle)

        assert "yield_curve_inversion" in bundle.executivePulse.knownConceptsFolded
        # Auto-folding paragraphs is disabled: prose always stays unfolded!
        assert bundle.paragraphs[0].isFoldedL1Concept is False
        assert bundle.paragraphs[0].foldedSummaryZh is None

        total_targets = 0
        seen_lemmas: list[str] = []
        for para in bundle.paragraphs:
            para_targets = [t for s in para.sentences for t in s.targets]
            assert len(para_targets) <= 3  # strict <= 3 per paragraph!
            for tgt in para_targets:
                total_targets += 1
                seen_lemmas.append(tgt.lemma.lower())
                assert tgt.scaffoldTier != 3
                if tgt.scaffoldTier == 1:
                    assert len(tgt.mcqChoices) == 2
                elif tgt.scaffoldTier == 2:
                    assert tgt.mcqChoices == []
            for s in para.sentences:
                for tgt in s.targets:
                    assert 0 <= tgt.charRange[0] < tgt.charRange[1] <= len(s.rawText)
                for rng in (
                    s.xray.subjectRanges
                    + s.xray.verbRanges
                    + s.xray.objectRanges
                    + s.xray.dimClauseRanges
                ):
                    assert 0 <= rng[0] <= rng[1] <= len(s.rawText)

        assert "policy" not in seen_lemmas  # Tier 3 leak stripped!
        assert 1 <= total_targets <= 12  # Strictly <= 12 per 1,000 words!
    finally:
        db.close()


@pytest.mark.asyncio
async def test_f10_ja_de_atomic_morphology_false_friends_and_profile_unlocks(
    tmp_path: Path,
) -> None:
    db = OfflineSupabaseStore(db_path=tmp_path / "f10_jade.db")
    try:
        db.ensure_default_profile()
        ja_bundle = await annotate_article(
            title="日銀、追加利上げを検討しつつある",
            paragraphs=["日銀は追加利上げを検討しつつあり、銀行への手当てを急ぐ。"],
            lang="ja",
            domain="finance",
            publisher="RIETI",
            db=db,
        )
        ja_payload = _validate_bundle_against_json_schema(ja_bundle)
        ja_morph = ja_bundle.paragraphs[0].sentences[0].jaDeMorphology
        assert ja_morph is not None
        assert any(ff.term == "検討" for ff in (ja_morph.falseFriends or []))
        assert any(ff.term == "手当て" for ff in (ja_morph.falseFriends or []))
        assert len(ja_morph.activatedKana or []) > 0
        # Unset JA/DE optional arrays must be omitted from JSON (not null)
        raw_morph_dict = ja_payload["paragraphs"][0]["sentences"][0]["jaDeMorphology"]
        assert "compoundSplits" not in raw_morph_dict

        de_sent = "Die Zentralbank hat angesichts der Billion Zinswende Wachstumsbeschleunigungsgesetz beschlossen."
        de_bundle = await annotate_article(
            title="EZB Zinswende",
            paragraphs=[de_sent],
            lang="de",
            domain="finance",
            publisher="Bundesbank",
            db=db,
        )
        _validate_bundle_against_json_schema(de_bundle)
        de_morph = de_bundle.paragraphs[0].sentences[0].jaDeMorphology
        assert de_morph is not None
        assert any(ff.term == "Billion" for ff in (de_morph.falseFriends or []))
        assert len(de_morph.compoundSplits or []) >= 1
        assert de_morph.satzklammerArc is not None
        assert de_morph.satzklammerArc.verbEndRange[1] <= len(
            de_bundle.paragraphs[0].sentences[0].rawText
        )

        profile = db.get_user_profile(DEFAULT_USER_ID)
        assert profile is not None
        assert len(profile.lang_profile["ja"]["unlocked_kana"]) > 0
        assert len(profile.lang_profile["de"]["unlocked_phonemes"]) > 0
    finally:
        db.close()


# ---------------------------------------------------------------------------
# F12: pdf_cleaner.py (Pure CPU)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_f12_arxiv_html_waterfall_and_socks_safety(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Simulate Windows ALL_PROXY=socks5://127.0.0.1:7897 without socksio installed
    monkeypatch.setenv("ALL_PROXY", "socks5://127.0.0.1:7897")
    monkeypatch.delenv("HTTPS_PROXY", raising=False)
    monkeypatch.delenv("HTTP_PROXY", raising=False)

    assert extract_arxiv_id("https://arxiv.org/abs/2501.01234v2") == "2501.01234v2"

    # Build real PNG image bytes in-memory to serve as <figure><img>
    img = Image.new("RGB", (640, 360), (30, 90, 160))
    png_buf = io.BytesIO()
    img.save(png_buf, format="PNG")
    png_bytes = png_buf.getvalue()

    html = """
    <html><body>
      <h1 class="ltx_title">Sparse Attention Inference on Edge CPUs</h1>
      <p class="ltx_p">Block-sparse attention reduces KV cache memory bandwidth pressure during long-context decoding.</p>
      <p class="ltx_p">Empirical measurements show sublinear latency growth across 32k token prompts on pure CPU nodes.</p>
      <figure>
        <img src="fig1.png" />
        <figcaption>Figure 1: Memory Bandwidth vs Context Length</figcaption>
      </figure>
      <math alttext="\\text{Latency} = \\frac{N \\cdot d}{B_{mem}}"></math>
      <table>
        <tr><th>Model</th><th>Tokens/s</th></tr>
        <tr><td>Dense</td><td>14.2</td></tr>
        <tr><td>BlockSparse</td><td>38.6</td></tr>
      </table>
    </body></html>
    """

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://arxiv.org/html/2501.01234v2":
            return httpx.Response(200, text=html)
        if str(request.url) == "https://arxiv.org/html/fig1.png":
            return httpx.Response(200, content=png_bytes)
        return httpx.Response(404)

    cfg = _make_settings(tmp_path)
    r2 = LocalR2Store(tmp_path / "r2")
    client = build_socks_safe_async_client(transport=httpx.MockTransport(handler))
    try:
        cleaned, assets_by_para = await clean_pdf_document(
            url="https://arxiv.org/abs/2501.01234v2",
            r2=r2,
            settings=cfg,
            http_client=client,
        )
    finally:
        await client.aclose()

    assert cleaned.backend_used == "arxiv_html"
    assert len(cleaned.paragraphs) == 2
    all_assets = [a for lst in assets_by_para.values() for a in lst]
    kinds = {a.kind for a in all_assets}
    assert {"figure", "formula", "table"}.issubset(kinds)
    fig_asset = next(a for a in all_assets if a.kind == "figure")
    assert fig_asset.r2ImageKey is not None
    assert r2.exists(fig_asset.r2ImageKey)
    assert len(r2.get_bytes(fig_asset.r2ImageKey)) <= MAX_WEBP_BYTES
    formula_asset = next(a for a in all_assets if a.kind == "formula")
    assert formula_asset.svgFormula is not None and "<svg" in formula_asset.svgFormula


@pytest.mark.asyncio
async def test_f12_docling_cpu_and_minimal_pdf_fallback(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    r2 = LocalR2Store(tmp_path / "r2")

    # Verify real Docling CPU PipelineOptions configures CPU (not CUDA)
    conv_real = build_cpu_docling_converter()
    from docling.datamodel.base_models import InputFormat

    pdf_opt = conv_real.format_to_options[InputFormat.PDF].pipeline_options
    assert str(pdf_opt.accelerator_options.device).lower().endswith("cpu")

    # Test Docling path via lightweight injected DoclingDocument double
    from docling_core.types.doc import DocItemLabel

    big_img = Image.new("RGB", (1800, 1200), (120, 40, 200))
    webp_bytes = compress_image_to_webp(big_img)
    assert len(webp_bytes) <= MAX_WEBP_BYTES

    fake_doc = types.SimpleNamespace(
        texts=[
            types.SimpleNamespace(label=DocItemLabel.TITLE, text="CPU Paper Title"),
            types.SimpleNamespace(
                label=DocItemLabel.TEXT,
                text="Pure CPU parsing avoids CUDA driver lock-in and preserves double-column reading order.",
            ),
            types.SimpleNamespace(label=DocItemLabel.FORMULA, text="E = mc^2"),
        ],
        pictures=[
            types.SimpleNamespace(
                get_image=lambda _doc: big_img,
                caption_text=lambda _doc: "Figure 1: CPU Scaling",
            )
        ],
        tables=[
            types.SimpleNamespace(
                export_to_markdown=lambda doc=None: "| Node | Mem |\n| --- | --- |\n| CPU | 16GB |",
                caption_text=lambda _doc: "Table 1",
            )
        ],
    )
    fake_converter = types.SimpleNamespace(
        convert=lambda _stream: types.SimpleNamespace(document=fake_doc)
    )
    cleaned_doc, assets_map = await clean_pdf_document(
        pdf_bytes=b"%PDF-1.4 dummy",
        filename="paper.pdf",
        r2=r2,
        settings=cfg,
        docling_converter=fake_converter,
    )
    assert cleaned_doc.backend_used == "docling_cpu"
    assert cleaned_doc.title == "CPU Paper Title"
    assert len(assets_map[0]) == 3

    # Test offline fallback when Docling raises
    failing_converter = types.SimpleNamespace(
        convert=lambda _stream: (_ for _ in ()).throw(RuntimeError("No cached weights"))
    )
    pdf_bytes = _make_minimal_pdf_bytes(
        "Minimal synthetic PDF paragraph on central bank liquidity operations."
    )
    fallback_doc, _ = await clean_pdf_document(
        pdf_bytes=pdf_bytes,
        filename="synthetic.pdf",
        r2=r2,
        settings=cfg,
        docling_converter=failing_converter,
    )
    assert fallback_doc.backend_used in ("pypdfium2_fallback", "minimal_pdf_fallback")
    assert any("central bank liquidity" in p for p in fallback_doc.paragraphs)
    assert "<svg" in render_formula_svg("x^2 + y^2 = z^2")


# ---------------------------------------------------------------------------
# F11: ingest_funnel.py
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_f11_seed_trilingual_clustering_l1_l2_podcast_and_ttl(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "f11.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        subs1 = seed_default_subscriptions(db, DEFAULT_USER_ID)
        subs2 = seed_default_subscriptions(db, DEFAULT_USER_ID)
        assert len(subs1) == len(DEFAULT_SOURCE_CATALOG)
        assert len(subs2) == len(DEFAULT_SOURCE_CATALOG)
        assert {s.lang for s in subs1} == {"en", "ja", "de"}
        assert {s.domain for s in subs1} == {"finance", "politics", "ai"}

        # Keep 4 focused test feeds (EN finance, JA finance, DE finance, EN podcast)
        en_sub = next(s for s in subs1 if s.lang == "en" and s.domain == "finance" and s.source_type == "rss_full")
        ja_sub = next(s for s in subs1 if s.lang == "ja" and s.domain == "finance" and s.source_type == "rss_full")
        de_sub = next(s for s in subs1 if s.lang == "de" and s.domain == "finance" and s.source_type == "rss_full")
        pod_sub = next(s for s in subs1 if s.lang == "en" and s.source_type == "podcast_rss")
        for s in subs1:
            if s.id not in {en_sub.id, ja_sub.id, de_sub.id, pod_sub.id}:
                db.upsert_source_subscription(s.model_copy(update={"is_active": False}))

        rss_map = {
            en_sub.feed_url: """<?xml version="1.0"?>
            <rss version="2.0"><channel><title>BIS</title>
            <item>
              <title>BOJ Rate Hike Triggers Yen Carry Trade Unwind Across Global Markets</title>
              <link>https://example.com/en/boj-carry</link>
              <description>Bank of Japan policy rate hike sparks global carry trade volatility and treasury yield adjustments.</description>
            </item></channel></rss>""",
            ja_sub.feed_url: """<?xml version="1.0"?>
            <rss version="2.0"><channel><title>BOJ</title>
            <item>
              <title>日銀、追加利上げと円キャリー巻き戻しの影響を検討</title>
              <link>https://example.com/ja/boj-carry</link>
              <description>日本銀行は政策金利の追加利上げと国債市場への影響を検討している。</description>
            </item></channel></rss>""",
            de_sub.feed_url: """<?xml version="1.0"?>
            <rss version="2.0"><channel><title>Bundesbank</title>
            <item>
              <title>Japanische Notenbank signalisiert Zinswende bei steigenden Anleiherenditen</title>
              <link>https://example.com/de/boj-carry</link>
              <description>Die Bank of Japan hat eine Zinswende für den Leitzins signalisiert.</description>
            </item></channel></rss>""",
            pod_sub.feed_url: """<?xml version="1.0"?>
            <rss version="2.0"><channel><title>FT Briefing</title>
            <item>
              <title>Podcast: Fed Liquidity and Treasury Basis</title>
              <link>https://example.com/pod/fed-basis</link>
              <description>Central banks held policy rates steady. Markets priced slower liquidity expansion.</description>
              <enclosure url="https://example.com/pod/fed.opus" type="audio/ogg" length="12000"/>
            </item></channel></rss>""",
        }

        async def fake_feed_fetcher(sub):
            return rss_map[sub.feed_url]

        wav_path = generate_synthetic_wav(tmp_path / "pod.wav", duration_sec=1.2)
        opus_path = tmp_path / "pod.opus"
        encode_audio_segments_to_opus([wav_path], opus_path)
        sample_opus_bytes = opus_path.read_bytes()

        async def fake_audio_fetcher(_url: str) -> bytes:
            return sample_opus_bytes

        now = datetime(2026, 11, 26, 8, 0, 0, tzinfo=timezone.utc)
        tts = TTSProvider(settings=cfg, backend="offline")
        transcribe = TranscribeProvider(settings=cfg)

        res = await run_ingest_pipeline(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            max_l2=2,
            tts=tts,
            transcribe=transcribe,
            settings=cfg,
            feed_fetcher=fake_feed_fetcher,
            audio_fetcher=fake_audio_fetcher,
            now=now,
        )
        assert res.l0_count == 4
        assert res.l1_count == 4
        assert res.l2_count == 2

        # Second run deduplicates all 4 URLs
        res_dup = await run_ingest_pipeline(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            max_l2=2,
            tts=tts,
            transcribe=transcribe,
            settings=cfg,
            feed_fetcher=fake_feed_fetcher,
            audio_fetcher=fake_audio_fetcher,
            now=now,
        )
        assert res_dup.l0_count == 0

        l2_articles = db.list_articles(DEFAULT_USER_ID, funnel_stage="L2_BUNDLE")
        assert len(l2_articles) == 2
        for art in l2_articles:
            assert art.ingest_origin == "auto_feed"
            assert art.is_pinned is False
            assert art.expires_at is not None
            assert abs((art.expires_at - now).total_seconds() - 72 * 3600) < 5
            assert art.r2_bundle_key and r2.exists(art.r2_bundle_key)
            assert art.r2_audio_key and r2.exists(art.r2_audio_key)
            assert r2.get_bytes(art.r2_audio_key).startswith(b"OggS")
            bundle = StudyBundle.model_validate(r2.get_json(art.r2_bundle_key))
            _validate_bundle_against_json_schema(bundle)

        # Clustered EN article carries TriLingualRelayAttach with JA & DE
        clustered_en = next(a for a in l2_articles if a.lang == "en" and a.same_event_cluster_id)
        clustered_bundle = StudyBundle.model_validate(r2.get_json(clustered_en.r2_bundle_key))
        assert clustered_bundle.triLingualRelayAttach is not None
        assert clustered_bundle.triLingualRelayAttach.jaAtomic is not None
        assert clustered_bundle.triLingualRelayAttach.deAtomic is not None

        # Bookmarklet / manual URL / manual PDF must set is_pinned=True and expires_at=None
        bm = await ingest_bookmarklet(
            db,
            r2,
            url="https://example.com/bm/1",
            title="Bookmarklet Test",
            content_text="Treasury dealers absorb record issuance while term premia widen.",
            tts=tts,
            settings=cfg,
            now=now,
        )
        assert bm.article.ingest_origin == "bookmarklet"
        assert bm.article.is_pinned is True
        assert bm.article.expires_at is None

        pdf_res = await ingest_pdf_bytes(
            db,
            r2,
            pdf_bytes=_make_minimal_pdf_bytes("PDF policy brief on sovereign bond liquidity."),
            filename="brief.pdf",
            tts=tts,
            settings=cfg,
            docling_converter=types.SimpleNamespace(
                convert=lambda _s: (_ for _ in ()).throw(RuntimeError("offline"))
            ),
            now=now,
        )
        assert pdf_res.article.ingest_origin == "manual_pdf"
        assert pdf_res.article.is_pinned is True
        assert pdf_res.article.expires_at is None
    finally:
        db.close()


# ---------------------------------------------------------------------------
# F13: morning_digest.py
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_f13_morning_digest_controlled_vocab_length_and_dual_speaker_opus(
    tmp_path: Path,
) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "f13.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        now = datetime(2026, 11, 26, 6, 30, 0, tzinfo=timezone.utc)
        db.ensure_default_profile()

        # Seed 12 due semi-known words (within +12h, scaffold_tier 1 or 2)
        due_words = [
            ("entrench", 1, 5.0),
            ("unwind", 1, 4.0),
            ("spread", 2, 12.0),
            ("liquidity", 1, 3.0),
            ("yield", 2, 14.0),
            ("repo", 1, 6.0),
            ("basis", 2, 11.0),
            ("tail", 1, 4.5),
            ("surge", 1, 3.5),
            ("brace", 2, 15.0),
            ("hedge", 1, 5.5),
            ("pivot", 2, 16.0),
        ]
        for idx, (lemma, tier, stab) in enumerate(due_words):
            db.upsert_lexical_entry(
                LexicalLedgerRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    lang="en",
                    lemma=lemma,
                    surface_forms=[lemma],
                    zh_core_gloss=f"{lemma}释义",
                    scaffold_tier=tier,
                    fsrs_state=2,
                    fsrs_stability=stab,
                    next_review_at=now + timedelta(hours=idx % 10),
                )
            )
        # Seed 5 Tier 3 known words + 2 non-due future rows (+48h)
        for known in ("market", "policy", "growth", "rates", "banks"):
            db.upsert_lexical_entry(
                LexicalLedgerRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    lang="en",
                    lemma=known,
                    zh_core_gloss=f"{known}熟词",
                    scaffold_tier=3,
                    fsrs_state=2,
                    fsrs_stability=60.0,
                    next_review_at=now + timedelta(days=30),
                )
            )
        for future_w in ("unrelated_alpha", "unrelated_beta"):
            db.upsert_lexical_entry(
                LexicalLedgerRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    lang="en",
                    lemma=future_w,
                    zh_core_gloss="未来复习",
                    scaffold_tier=1,
                    fsrs_state=2,
                    fsrs_stability=5.0,
                    next_review_at=now + timedelta(hours=48),
                )
            )
        # Seed L1_PULSE articles
        db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                funnel_stage="L1_PULSE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="BOJ Policy Signal Watch",
                expires_at=now + timedelta(hours=72),
            )
        )

        tts = TTSProvider(settings=cfg, backend="offline")
        res = await run_morning_digest(
            db, r2, user_id=DEFAULT_USER_ID, tts=tts, settings=cfg, now=now
        )

        assert res.article.funnel_stage == "MORNING_DIGEST"
        expected_radio_key = build_morning_radio_key(
            DEFAULT_USER_ID, date_str=now.strftime("%Y-%m-%d")
        )
        assert res.article.r2_audio_key == expected_radio_key
        assert r2.exists(expected_radio_key)
        assert r2.get_bytes(expected_radio_key).startswith(b"OggS")

        _validate_bundle_against_json_schema(res.bundle)
        brief_text = " ".join(
            s.rawText for p in res.bundle.paragraphs for s in p.sentences
        )
        assert DIGEST_MIN_WORDS <= count_digest_words(brief_text, "en") <= DIGEST_MAX_WORDS
        for p in res.bundle.paragraphs:
            for s in p.sentences:
                assert "【晨间受控复习】" not in s.zhTranslation

        embedded_targets = [
            t
            for p in res.bundle.paragraphs
            for s in p.sentences
            for t in s.targets
        ]
        assert len(embedded_targets) >= 5
        for tgt in embedded_targets:
            assert tgt.scaffoldTier in (1, 2)
            if tgt.scaffoldTier == 1:
                assert len(tgt.mcqChoices) == 2
            else:
                assert tgt.mcqChoices == []
    finally:
        db.close()


@pytest.mark.asyncio
async def test_f13_morning_digest_cold_start_empty_db(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "f13_empty.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        res = await run_morning_digest(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            tts=TTSProvider(settings=cfg, backend="offline"),
            settings=cfg,
        )
        _validate_bundle_against_json_schema(res.bundle)
        brief_text = " ".join(
            s.rawText for p in res.bundle.paragraphs for s in p.sentences
        )
        assert DIGEST_MIN_WORDS <= count_digest_words(brief_text, "en") <= DIGEST_MAX_WORDS
        for p in res.bundle.paragraphs:
            for s in p.sentences:
                assert "【晨间受控复习】" not in s.zhTranslation
    finally:
        db.close()


# ---------------------------------------------------------------------------
# F14: flag_prewarmer.py
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_f14_flag_prewarmer_transcribes_deletes_r2_and_builds_cards(
    tmp_path: Path,
) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "f14.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        db.ensure_default_profile()
        art_id = str(uuid.uuid4())
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Treasury Market Depth",
                is_pinned=True,
            )
        )

        # Create real Opus memo in LocalR2Store
        wav_path = generate_synthetic_wav(tmp_path / "memo.wav", duration_sec=0.8)
        opus_path = tmp_path / "memo.opus"
        encode_audio_segments_to_opus([wav_path], opus_path)
        flag_both_id = str(uuid.uuid4())
        memo_key = build_memo_audio_key(DEFAULT_USER_ID, flag_both_id)
        r2.put_bytes(memo_key, opus_path.read_bytes(), content_type="audio/ogg")

        db.create_commute_flag(
            CommuteFlagRow(
                id=flag_both_id,
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                sentence_id="p1_s1",
                selected_text="Balance sheet constraints amplify tail volatility.",
                audio_sec=14.2,
                track_hint="both",
                voice_memo_r2_key=memo_key,
                inbox_status="pending",
            )
        )
        flag_a_id = str(uuid.uuid4())
        db.create_commute_flag(
            CommuteFlagRow(
                id=flag_a_id,
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                selected_text="Funding spreads widened.",
                track_hint="track_a_lang",
                inbox_status="pending",
            )
        )
        flag_resolved_id = str(uuid.uuid4())
        db.create_commute_flag(
            CommuteFlagRow(
                id=flag_resolved_id,
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                selected_text="Already resolved",
                track_hint="both",
                inbox_status="resolved",
            )
        )

        res = await run_flag_prewarmer(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            transcribe=TranscribeProvider(settings=cfg),
            settings=cfg,
        )
        assert res.processed_count == 2
        assert set(res.flag_ids) == {flag_both_id, flag_a_id}

        # Memo R2 object must be deleted after transcription & voice_memo_r2_key cleared
        assert not r2.exists(memo_key)

        updated_both = db.get_commute_flag(flag_both_id, DEFAULT_USER_ID)
        assert updated_both is not None
        assert updated_both.inbox_status == "prewarmed"
        assert updated_both.voice_memo_r2_key is None
        assert updated_both.voice_memo_transcript is not None
        assert updated_both.prewarmed_blue_card is not None
        assert updated_both.prewarmed_gold_card is not None
        TrackAResponse.model_validate(updated_both.prewarmed_blue_card)
        TrackBResponse.model_validate(updated_both.prewarmed_gold_card)

        updated_a = db.get_commute_flag(flag_a_id, DEFAULT_USER_ID)
        assert updated_a is not None
        assert updated_a.prewarmed_blue_card is not None
        assert updated_a.prewarmed_gold_card is None

        untouched = db.get_commute_flag(flag_resolved_id, DEFAULT_USER_ID)
        assert untouched is not None
        assert untouched.inbox_status == "resolved"
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Regression Tests (Iteration 2 Fixes: F10, F12, F13)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_f10_whitespace_core_thesis_and_empty_title_fallback() -> None:
    fake_plan = _LLMArticleAnnotation(
        coreThesis="   ",
        causalChain=[],
        paragraphs=[
            _LLMParagraphPlan(
                pid="p1",
                sentences=[
                    _LLMSentencePlan(
                        sid="p1_s1",
                        zhTranslation="央行持续监测流动性变化。",
                    )
                ],
            )
        ],
    )
    fake_llm = FakeLLMProvider(responses={_LLMArticleAnnotation: fake_plan})

    bundle_with_title = await annotate_article(
        title="  Valid Macro Title  ",
        paragraphs=["Central banks monitor liquidity closely."],
        lang="en",
        domain="finance",
        publisher="BIS",
        llm=fake_llm,
    )
    _validate_bundle_against_json_schema(bundle_with_title)
    assert bundle_with_title.title == "Valid Macro Title"
    assert bundle_with_title.executivePulse.coreThesis == "Valid Macro Title"

    bundle_empty_title = await annotate_article(
        title="   ",
        paragraphs=["Central banks monitor liquidity closely."],
        lang="en",
        domain="finance",
        publisher="   ",
        llm=fake_llm,
    )
    _validate_bundle_against_json_schema(bundle_empty_title)
    assert bundle_empty_title.title == "Untitled"
    assert bundle_empty_title.executivePulse.coreThesis == "Untitled"
    assert bundle_empty_title.sourceMeta.publisher == "Unknown Source"


def test_f12_compress_tall_high_entropy_rgba_image_under_120kb() -> None:
    rng = random.Random(99)
    raw_rgba = rng.randbytes(1200 * 8000 * 4)
    huge_noisy = Image.frombytes("RGBA", (1200, 8000), raw_rgba)
    out = compress_image_to_webp(huge_noisy)
    assert len(out) <= MAX_WEBP_BYTES
    assert out[:4] == b"RIFF" and out[8:12] == b"WEBP"


def test_f13_normalize_brief_length_strict_180_to_250_words_on_adversarial_inputs() -> None:
    adversarial_inputs = [
        ("A" * 48 + ". ") + ("B" * 160 + " " + "C" * 80 + "."),
        ("A" * 48 + ". ") + ("B" * 155 + ",,,,, " + "C" * 80 + "."),
        "word " * 320 + "ending.",
        "," * 290,
        "Short sentence.",
        "",
        "Z" * 350,
    ]
    assert DIGEST_MIN_CHARS == DIGEST_MIN_WORDS == 180
    assert DIGEST_MAX_CHARS == DIGEST_MAX_WORDS == 250
    for raw in adversarial_inputs:
        normalized = _normalize_brief_length(raw, anchor_words=["market", "policy"], lang="en")
        wc = count_digest_words(normalized, "en")
        assert DIGEST_MIN_WORDS <= wc <= DIGEST_MAX_WORDS, (
            f"Word count {wc} out of bounds for input {raw[:40]!r}: {normalized!r}"
        )


# ---------------------------------------------------------------------------
# Regression Tests (Iteration 3 Fixes: F10, F12, F13)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_f10_empty_and_whitespace_target_lemma_with_valid_char_range() -> None:
    fake_plan = _LLMArticleAnnotation(
        coreThesis="Valid Thesis",
        causalChain=["   ", "Real driver"],
        paragraphs=[
            _LLMParagraphPlan(
                pid="p1",
                sentences=[
                    _LLMSentencePlan(
                        sid="p1_s1",
                        zhTranslation="央行持续监测流动性。",
                        selectedTargets=[
                            _LLMTargetChoice(lemma="", charRange=(0, 5), inlineGloss="   "),
                            _LLMTargetChoice(lemma="   ", charRange=(0, 5), inlineGloss="   "),
                            _LLMTargetChoice(
                                lemma="  monitor  ",
                                charRange=(14, 21),
                                inlineGloss="   ",
                            ),
                        ],
                    )
                ],
            )
        ],
    )
    fake_llm = FakeLLMProvider(responses={_LLMArticleAnnotation: fake_plan})

    bundle = await annotate_article(
        title="Liquidity Watch",
        paragraphs=["Central banks monitor liquidity."],
        lang="en",
        domain="finance",
        publisher="BIS",
        llm=fake_llm,
    )
    _validate_bundle_against_json_schema(bundle)
    assert bundle.executivePulse.causalChain == ["Real driver"]
    targets = [t for p in bundle.paragraphs for s in p.sentences for t in s.targets]
    assert [t.lemma for t in targets] == ["monitor"]
    assert all(t.lemma.strip() and t.inlineGloss.strip() for t in targets)


def test_f12_compress_tall_and_wide_images_exceeding_webp_16383_px_limit() -> None:
    for size in ((800, 20000), (20000, 800)):
        img = Image.new("RGB", size, (120, 60, 200))
        out = compress_image_to_webp(img)
        assert len(out) <= MAX_WEBP_BYTES
        assert out[:4] == b"RIFF" and out[8:12] == b"WEBP"
        with Image.open(io.BytesIO(out)) as decoded:
            decoded.load()
            assert 1 <= decoded.width <= MAX_WEBP_DIM
            assert 1 <= decoded.height <= MAX_WEBP_DIM


@pytest.mark.asyncio
async def test_f13_morning_digest_whitespace_title_thesis_chain_and_turns(
    tmp_path: Path,
) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "f13_ws.db")
    r2 = LocalR2Store(tmp_path / "r2_ws")
    try:
        db.ensure_default_profile()
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="liquidity",
                surface_forms=["liquidity"],
                zh_core_gloss="   ",
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=4.0,
                next_review_at=datetime.now(timezone.utc) + timedelta(hours=2),
            )
        )
        draft = _MorningDigestDraft(
            title="   ",
            core_thesis="   ",
            causal_chain=["   ", "\t"],
            brief_text="Liquidity " + ("X" * 440),
            dialogue_turns=[
                _DialogueTurnDraft(speaker="HostA", text="   "),
                _DialogueTurnDraft(speaker="HostB", text="  Valid spoken line.  "),
            ],
            target_glosses=[
                _DigestTargetDraft(
                    lemma="  liquidity  ",
                    inline_gloss="   ",
                    mcq_choices=["   ", "   "],
                )
            ],
        )
        fake_llm = FakeLLMProvider(responses={_MorningDigestDraft: draft})
        res = await run_morning_digest(
            db=db,
            r2=r2,
            llm=fake_llm,
            tts=TTSProvider(settings=cfg, backend="offline"),
            settings=cfg,
        )
        _validate_bundle_against_json_schema(res.bundle)
        assert res.bundle.title == "Morning Commute Digest"
        assert res.bundle.executivePulse.coreThesis == "Morning Commute Digest"
        assert res.bundle.executivePulse.causalChain == ["Morning Commute Digest"]
        full_brief = " ".join(s.rawText for s in res.bundle.paragraphs[0].sentences)
        assert DIGEST_MIN_WORDS <= count_digest_words(full_brief, "en") <= DIGEST_MAX_WORDS
        assert all(
            t.lemma.strip() and t.inlineGloss.strip()
            for s in res.bundle.paragraphs[0].sentences
            for t in s.targets
        )
    finally:
        db.close()
