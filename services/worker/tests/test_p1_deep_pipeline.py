"""Comprehensive Phase B tests: Pass 0 + 2-Pass LLM, morphology DP/furigana, dual-write sync,
live contextual word lookup, mobile capture -> PC L2 deep compute, and P0/P1 server/scheduler fixes."""

from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timedelta, timezone
import json
import logging
from pathlib import Path
import sqlite3
import types
import uuid

from fastapi.testclient import TestClient
import httpx
import jsonschema
import pytest

from config import DEFAULT_USER_ID, REPO_ROOT, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from job_runner import JobRunner
from pipelines.fsrs_engine import FSRS6Engine
from pipelines.ingest_funnel import (
    IngestFetchError,
    ingest_bookmarklet,
    ingest_pdf_bytes,
    ingest_url,
    process_mobile_upload_queue,
    process_mobile_upload_to_l2,
    promote_item_to_l2,
)
from pipelines.local_dictionary import LocalDictionaryStore
from pipelines.morphology import build_ja_bunsetsu_tokens, split_de_compounds
from pipelines.sla_annotator import (
    CHUNK_CONCURRENCY,
    CHUNK_TIMEOUT_SEC,
    MAX_COMPLEX_CLAUSE_SENTENCES,
    _LLMArticleAnnotation,
    _LLMContextualNoteDraft,
    _LLMLookupWordResult,
    _LLMParagraphPlan,
    _LLMSentencePlan,
    _LLMTargetChoice,
    _Pass1MacroPlan,
    _Pass1ParagraphMacro,
    _RealtimeSentenceTranslation,
    _normalize_lemma,
    annotate_article,
    lookup_word_in_context,
    split_into_sentences,
    translate_sentence_realtime,
)
from providers.llm_base import FakeLLMProvider, LLMProvider
from providers.model_router import PURPOSE_TIMEOUT_SECONDS
from providers.storage_r2 import LocalR2Store
from providers.storage_sync import StorageSyncMirror
from providers.transcribe_provider import TranscribeProvider
from providers.tts_provider import TTSProvider, encode_audio_segments_to_opus, generate_synthetic_wav
from scheduler import WorkerScheduler
from schemas import (
    ArticleGlossaryItem,
    ArticleOutlineItem,
    ClauseChunk,
    ComprehensionCheck,
    ConceptLedgerRow,
    LexicalLedgerRow,
    LookupWordRequest,
    PreTeachBlocker,
    StudyArticleRow,
    StudyBundle,
)
from server import create_app

SCHEMA_PATH = REPO_ROOT / "packages" / "contracts" / "study-bundle.schema.json"


def _validate_bundle_schema(bundle: StudyBundle) -> dict:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    payload = bundle.model_dump(mode="json", by_alias=True)
    StudyBundle.model_validate(payload)
    jsonschema.Draft202012Validator(schema).validate(payload)
    return payload


def _make_cfg(tmp_path: Path, **overrides) -> WorkerSettings:
    params = dict(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
        vault_export_dir=str(tmp_path / "vault_export"),
    )
    params.update(overrides)
    return WorkerSettings(**params)


def _create_mini_dict_store(tmp_path: Path) -> LocalDictionaryStore:
    dict_dir = tmp_path / "dicts"
    dict_dir.mkdir(parents=True, exist_ok=True)

    # Mini EN dictionary (ECDICT schema)
    en_conn = sqlite3.connect(str(dict_dir / "en.sqlite"))
    en_conn.executescript(
        """
        CREATE TABLE entries (
            word TEXT PRIMARY KEY,
            phonetic TEXT,
            pos TEXT,
            translation TEXT,
            definition TEXT,
            collins INTEGER,
            bnc INTEGER,
            frq INTEGER,
            exchange TEXT
        );
        CREATE TABLE lemma_map (
            form TEXT PRIMARY KEY,
            lemma TEXT NOT NULL
        );
        INSERT INTO entries VALUES
            ('pare', 'peə(r)', 'v:100', 'v. 削皮; 修剪; 逐步缩减', 'trim away outer edge', 3, 4500, 4200, 'd:pared/i:paring/3:pares'),
            ('entrench', 'ɪnˈtrentʃ', 'v:100', 'v. 使根深蒂固; 确立', 'establish firmly', 2, 7000, 6800, 'd:entrenched/i:entrenching'),
            ('yield', 'jiːld', 'n:60/v:40', 'n. 产量; 收益率\\nv. 产生; 屈服', 'return on bond', 4, 1500, 1400, 's:yields/d:yielded'),
            ('headwind', 'ˈhedwɪnd', 'n:100', 'n. 逆风; 阻力', 'wind blowing against course', 2, 9500, 9000, 's:headwinds'),
            ('collateral', 'kəˈlætərəl', 'n:70/a:30', 'n. 抵押品; 担保品', 'security pledged for loan', 3, 5500, 5200, '');
        INSERT INTO lemma_map VALUES
            ('pared', 'pare'),
            ('entrenched', 'entrench'),
            ('yields', 'yield'),
            ('headwinds', 'headwind');
        """
    )
    en_conn.commit()
    en_conn.close()

    # Mini DE dictionary
    de_conn = sqlite3.connect(str(dict_dir / "de.sqlite"))
    de_conn.executescript(
        """
        CREATE TABLE entries (
            lemma TEXT PRIMARY KEY,
            pos TEXT,
            gender_plural TEXT,
            ipa TEXT,
            zh_meanings TEXT,
            en_meanings TEXT
        );
        INSERT INTO entries VALUES
            ('Wachstum', 'n', 'das; -', 'ˈvakstuːm', '["增长"]', '["growth"]'),
            ('Beschleunigung', 'n', 'die; -en', 'bəˈʃlɔɪ̯nɪɡʊŋ', '["加速"]', '["acceleration"]'),
            ('Gesetz', 'n', 'das; -e', 'ɡəˈzɛts', '["法律"]', '["law"]'),
            ('Zins', 'n', 'der; -en', 'tsɪns', '["利率", "利息"]', '["interest rate"]'),
            ('Wende', 'n', 'die; -n', 'ˈvɛndə', '["转折", "转向"]', '["turnaround"]'),
            ('Speicher', 'n', 'der; -', 'ˈʃpaɪ̯çɐ', '["存储", "内存"]', '["memory"]'),
            ('Band', 'n', 'das; Bänder', 'bant', '["带宽"]', '["band"]'),
            ('Breite', 'n', 'die; -n', 'ˈbʁaɪ̯tə', '["宽度"]', '["width"]');
        """
    )
    de_conn.commit()
    de_conn.close()

    return LocalDictionaryStore(dict_dir)


# ---------------------------------------------------------------------------
# 1. Morphology: DE DP Compound Splitting & JA Furigana Reading Retention
# ---------------------------------------------------------------------------


def test_morphology_de_compound_dp_and_ja_retains_reading_for_known_words(tmp_path: Path) -> None:
    store = _create_mini_dict_store(tmp_path)
    try:
        # Known compound with Fugenelemente splits via DP with real Chinese glosses (NO fake "复合词拆解"!)
        splits = split_de_compounds(
            "Das Wachstumsbeschleunigungsgesetz und die Zinswende sowie Xylophonquarzblubbern.",
            dict_store=store,
        )
        by_word = {s.word: s for s in splits}
        assert "Wachstumsbeschleunigungsgesetz" in by_word
        w_split = by_word["Wachstumsbeschleunigungsgesetz"]
        assert len(w_split.parts) >= 3
        assert "复合词拆解" not in w_split.meaningZh
        assert "增长" in w_split.meaningZh and "法律" in w_split.meaningZh
        # Unknown gibberish long word MUST NOT be blindly sliced at len // 2!
        assert "Xylophonquarzblubbern" not in by_word

        # JA bunsetsu tokens MUST keep accurate hiragana reading even when known_tier >= 1!
        mastered_row = LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="ja",
            lemma="日本",
            zh_core_gloss="日本",
            scaffold_tier=2,
            next_review_at=datetime.now(timezone.utc),
        )
        bank_row = LexicalLedgerRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            lang="ja",
            lemma="銀行",
            zh_core_gloss="银行",
            scaffold_tier=1,
            next_review_at=datetime.now(timezone.utc),
        )
        tokens = build_ja_bunsetsu_tokens(
            "日本銀行は追加利上げを検討している。",
            ledger_map={"日本": (mastered_row, 0.85), "銀行": (bank_row, 0.80)},
        )
        known_kanji_tokens = [t for t in tokens if t.surface in ("日本", "銀行")]
        assert known_kanji_tokens
        for tok in known_kanji_tokens:
            assert tok.hideFurigana is True
            assert tok.reading is not None and len(tok.reading) >= 2
            assert not any("\u4e00" <= ch <= "\u9fff" for ch in tok.reading)
    finally:
        store.close()


# ---------------------------------------------------------------------------
# 2. Pass 0: Multilingual Sentence Splitting, Lemmatization, Tokens & Lexicon
# ---------------------------------------------------------------------------


def test_pass0_sentence_splitter_en_de_ja_and_real_lemmatizer(tmp_path: Path) -> None:
    store = _create_mini_dict_store(tmp_path)
    try:
        # EN abbreviations, decimals, quotes
        en_para = (
            'The U.S. Federal Reserve raised rates by 3.5% today. '
            'Dr. Smith and Ms. Li cited Apple Inc. vs. Acme Ltd. in U.K. markets, e.g. Treasury yields and i.e. repo spreads. '
            'Prof. Chen said, "Rates will hold." Mr. Powell and Mrs. Lagarde agreed.'
        )
        en_sents = split_into_sentences(en_para, "en")
        assert len(en_sents) == 4
        assert en_sents[0] == "The U.S. Federal Reserve raised rates by 3.5% today."
        assert "Dr. Smith" in en_sents[1] and "U.K. markets" in en_sents[1]
        assert en_sents[2] == 'Prof. Chen said, "Rates will hold."'
        assert en_sents[3] == "Mr. Powell and Mrs. Lagarde agreed."

        # DE abbreviations & ordinals vs real sentence ends
        de_para = (
            "Die EZB plant z.B. neue Maßnahmen, d.h. eine straffere Geldpolitik. "
            "Am 3. März stieg Nr. 4 auf 2,5 Mrd. Euro und 15 Mio. Konten im 2. Quartal. "
            "Im Jahr 2025. Die Bank erhöhte den Leitzins."
        )
        de_sents = split_into_sentences(de_para, "de")
        assert len(de_sents) == 4
        assert "z.B." in de_sents[0] and "d.h." in de_sents[0]
        assert "3. März" in de_sents[1] and "Nr. 4" in de_sents[1] and "2. Quartal." in de_sents[1]
        assert de_sents[2] == "Im Jahr 2025."
        assert de_sents[3] == "Die Bank erhöhte den Leitzins."

        # JA sentence boundaries including inline quotes
        ja_para = "日銀は「追加利上げを検討する。」と述べた。市場は即座に反応した！今後はどうなるか？"
        ja_sents = split_into_sentences(ja_para, "ja")
        assert ja_sents == [
            "日銀は「追加利上げを検討する。」と述べた。",
            "市場は即座に反応した！",
            "今後はどうなるか？",
        ]

        # Lemmatization uses local_dictionary (NOT broken 4-rule stemmer!)
        assert _normalize_lemma("pared", "en", dict_store=store) == "pare"
        assert _normalize_lemma("went", "en", dict_store=store) == "go"
        assert _normalize_lemma("rose", "en", dict_store=store) == "rise"
        assert _normalize_lemma("series", "en", dict_store=store) == "series"
    finally:
        store.close()


# ---------------------------------------------------------------------------
# 3. Full Pass 0 + 2-Pass LLM Pipeline, Caps, Concurrency, Timeouts & Honest Offline
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_two_pass_llm_full_article_v11_contract_caps_and_tier_gloss_retention(
    tmp_path: Path,
) -> None:
    assert CHUNK_TIMEOUT_SEC == 150.0
    assert CHUNK_TIMEOUT_SEC > PURPOSE_TIMEOUT_SECONDS["batch"]
    assert CHUNK_CONCURRENCY == 3

    store = _create_mini_dict_store(tmp_path)
    db = OfflineSupabaseStore(db_path=":memory:")
    try:
        now = datetime(2026, 11, 28, 8, 0, 0, tzinfo=timezone.utc)
        db.ensure_default_profile()
        # Tier 1 & Tier 2 words must RETAIN inlineGloss!
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="pare",
                zh_core_gloss="逐步缩减",
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=5.0,
                last_review_at=now - timedelta(days=8),
                next_review_at=now - timedelta(days=2),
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
                fsrs_stability=14.0,
                last_review_at=now - timedelta(days=18),
                next_review_at=now - timedelta(days=4),
            )
        )
        # Depth >= 2 concept MUST NOT fold paragraphs anymore!
        db.upsert_concept(
            ConceptLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                canonical_key="yield_curve",
                domain="finance",
                depth_level=2,
                trilingual_terms={"en": "yield", "ja": "利回り", "de": "Rendite"},
            )
        )

        filler = " ".join(f"market{i}" for i in range(110))
        paras = [
            f"Investors pared rate-cut bets as U.S. Treasury yields climbed 3.5% this quarter. Strong headwinds remain across {filler}.",
            f"Dealers tightened collateral haircuts across repo desks to guard against entrenched volatility across {filler}.",
        ]

        pass1 = _Pass1MacroPlan(
            titleZh="美债收益率走高之际投资者削减降息押注",
            coreThesis="长端美债收益率抬升迫使市场下调降息预期并收紧回购抵押品折扣。",
            causalChain=["收益率上行", "降息押注缩减", "抵押品折价收紧"],
            summaryZh="本文分析美债收益率走高如何通过回购市场折价率向风险资产传导。",
            registerAndToneZh="机构财经分析口吻，措辞克制偏谨慎。",
            outline=[
                ArticleOutlineItem(titleZh="利率预期重估", pids=["p1"], roleZh="背景与核心事件"),
                ArticleOutlineItem(titleZh="回购抵押品传导", pids=["p2"], roleZh="机制拆解"),
            ],
            glossary=[
                ArticleGlossaryItem(
                    term="pare",
                    baseMeaningZh="削皮；修剪",
                    articleTranslationZh="逐步削减",
                    noteZh="金融语境指温和下调仓位或预期",
                ),
                ArticleGlossaryItem(
                    term="headwind",
                    baseMeaningZh="逆风",
                    articleTranslationZh="增长阻力",
                ),
            ],
            paragraphs=[
                _Pass1ParagraphMacro(
                    pid="p1",
                    zhTranslation="随着本季度美债收益率上升3.5%，投资者削减了降息押注。强劲阻力依然存在。",
                    discourseRoleZh="引出核心市场异动",
                    discourseConnectors=["as"],
                ),
                _Pass1ParagraphMacro(
                    pid="p2",
                    zhTranslation="交易商收紧回购柜台的抵押品折价率，以防范根深蒂固的波动。",
                    discourseRoleZh="展开流动性传导机制",
                    discourseConnectors=["to guard against"],
                ),
            ],
            schemaContextZh="美债长端收益率与回购融资折价存在直接联动。",
            predictionQuestion="投资者为何在收益率上行时同步收紧抵押品折价？",
            preTeachBlockers=[
                PreTeachBlocker(
                    lemma="headwind",
                    zhGloss="逆风阻力",
                    whyBlockerZh="文章用气象隐喻概括宏观制约因素。",
                )
            ],
            comprehensionChecks=[
                ComprehensionCheck(
                    questionZh="交易商收紧抵押品折价的直接目的是什么？",
                    options=["防范持续市场波动", "扩大杠杆投放"],
                    answerIndex=0,
                    explanationZh="原文明确指出 to guard against entrenched volatility。",
                )
            ],
            shadowingSentenceIds=["p1_s1", "p2_s1"],
            transferPromptZh="用一句话说明收益率上行如何影响回购融资成本。",
        )

        # Intentionally pass misaligned/missing spanStart on contextualNote to verify deterministic span fixing!
        pass2 = _LLMArticleAnnotation(
            paragraphs=[
                _LLMParagraphPlan(
                    pid="p1",
                    sentences=[
                        _LLMSentencePlan(
                            sid="p1_s1",
                            zhTranslation="随着本季度美债收益率上升3.5%，投资者逐步削减了降息押注。",
                            contextualNotes=[
                                _LLMContextualNoteDraft(
                                    surface="pared",
                                    lemma="pare",
                                    spanStart=0,
                                    spanEnd=2,  # deliberately wrong -> must be auto-fixed!
                                    contextMeaningZh="逐步削减（预期/仓位）",
                                    baseMeaningContrastZh="削皮；修剪",
                                    nuanceBridgeZh="从“修剪边缘”引申为在风险升温时温和下调降息押注。",
                                    grammarRoleZh="及物动词过去式",
                                    collocation="pare rate-cut bets",
                                    isHighlightTarget=True,
                                ),
                                _LLMContextualNoteDraft(
                                    surface="rate-cut bets",
                                    lemma="rate-cut bet",
                                    isPhrase=True,
                                    contextMeaningZh="降息押注",
                                    nuanceBridgeZh="金融新闻惯用语，指衍生品市场对央行降息的定价头寸。",
                                    isHighlightTarget=True,
                                ),
                            ],
                            clauseChunks=[
                                ClauseChunk(
                                    text="Investors pared rate-cut bets",
                                    roleZh="主句",
                                    glossZh="投资者削减降息押注",
                                ),
                                ClauseChunk(
                                    text="as U.S. Treasury yields climbed 3.5% this quarter",
                                    roleZh="原因/时间状语从句",
                                    glossZh="因本季度美债收益率攀升3.5%",
                                ),
                            ],
                            literalGlossZh="投资者削减降息押注 / 随着美债收益率本季攀升3.5%",
                            discourseNoteZh="as 引导同步因果背景",
                            selectedTargets=[
                                _LLMTargetChoice(
                                    lemma="pare",
                                    inlineGloss="逐步削减",
                                    contextMeaningZh="逐步削减",
                                    baseMeaningZh="削皮；修剪",
                                    nuanceBridgeZh="温和下调预期",
                                    collocation="pare rate-cut bets",
                                )
                            ],
                        ),
                        _LLMSentencePlan(
                            sid="p1_s2",
                            zhTranslation="强劲的宏观阻力依然存在。",
                            contextualNotes=[
                                _LLMContextualNoteDraft(
                                    surface="headwinds",
                                    lemma="headwind",
                                    contextMeaningZh="增长阻力",
                                    nuanceBridgeZh="借用航空逆风意象描述拖累盈利的宏观压力。",
                                    isHighlightTarget=True,
                                )
                            ],
                        ),
                    ],
                ),
                _LLMParagraphPlan(
                    pid="p2",
                    sentences=[
                        _LLMSentencePlan(
                            sid="p2_s1",
                            zhTranslation="交易商收紧回购柜台的抵押品折价率，以防范根深蒂固的波动。",
                            selectedTargets=[
                                _LLMTargetChoice(
                                    lemma="collateral",
                                    inlineGloss="抵押品",
                                    contextMeaningZh="回购抵押品",
                                    collocation="collateral haircuts",
                                )
                            ],
                        )
                    ],
                ),
            ]
        )

        fake_llm = FakeLLMProvider(
            responses={
                _Pass1MacroPlan: pass1,
                _LLMArticleAnnotation: pass2,
            }
        )

        bundle = await annotate_article(
            title="Investors Pare Rate-Cut Bets",
            paragraphs=paras,
            lang="en",
            domain="finance",
            publisher="BIS",
            db=db,
            llm=fake_llm,
            dict_store=store,
            now=now,
        )
        _validate_bundle_schema(bundle)

        # v1.1 contract & Pass 1 macro fields
        assert bundle.bundleVersion == "1.1"
        assert bundle.titleZh == pass1.titleZh
        assert bundle.articleOverview is not None
        assert bundle.articleOverview.summaryZh == pass1.summaryZh
        assert len(bundle.articleOverview.glossary) == 2
        assert bundle.fullTranslationZh == (
            "随着本季度美债收益率上升3.5%，投资者削减了降息押注。强劲阻力依然存在。\n\n"
            "交易商收紧回购柜台的抵押品折价率，以防范根深蒂固的波动。"
        )
        assert bundle.preReadingPrimer is not None
        assert bundle.postReadingLoop is not None

        # Pass 0 outputs: tokens & articleLexicon populated
        assert bundle.articleLexicon is not None
        assert "pare" in bundle.articleLexicon
        assert bundle.articleLexicon["pare"].ipaOrReading == "/peə(r)/"
        p1_s1 = bundle.paragraphs[0].sentences[0]
        assert p1_s1.tokens is not None and len(p1_s1.tokens) > 5

        # Verify Pass 2 prompt received titleZh, Pass 1 glossary, Pass 1 para translation & locked sids!
        pass2_call = next(c for c in fake_llm.calls if c["schema_model"] is _LLMArticleAnnotation)
        assert pass1.titleZh in pass2_call["prompt"]
        assert "pare: 逐步削减" in pass2_call["prompt"]
        assert "[p1_s1]" in pass2_call["prompt"]
        assert "[p1_s2]" in pass2_call["prompt"]
        assert "随着本季度美债收益率上升3.5%" in pass2_call["prompt"]

        # Verify ContextualNote span was strictly fixed against rawText!
        assert p1_s1.contextualNotes is not None
        pare_note = next(n for n in p1_s1.contextualNotes if n.lemma == "pare")
        assert pare_note.spanStart is not None and pare_note.spanEnd is not None
        assert p1_s1.rawText[pare_note.spanStart : pare_note.spanEnd] == "pared"
        assert pare_note.nuanceBridgeZh is not None
        assert "p1" in (pare_note.occurrencePids or [])

        # Phrase contextual note verified
        phrase_note = next(n for n in p1_s1.contextualNotes if n.isPhrase)
        assert p1_s1.rawText[phrase_note.spanStart : phrase_note.spanEnd] == "rate-cut bets"

        # Verify NO auto-folding & NO fake deterministic X-Ray!
        for para in bundle.paragraphs:
            assert para.isFoldedL1Concept is False
            assert para.foldedSummaryZh is None
            for sent in para.sentences:
                assert sent.xray.subjectRanges == []
                assert sent.xray.verbRanges == []

        # Verify Tier 1 & Tier 2 targets RETAIN inlineGloss & enriched fields!
        all_targets = [t for p in bundle.paragraphs for s in p.sentences for t in s.targets]
        pare_tgt = next(t for t in all_targets if t.lemma == "pare")
        coll_tgt = next(t for t in all_targets if t.lemma == "collateral")
        assert pare_tgt.scaffoldTier == 1 and pare_tgt.inlineGloss == "逐步削减"
        assert pare_tgt.baseMeaningZh == "削皮；修剪"
        assert pare_tgt.ipaOrReading == "/peə(r)/"
        assert coll_tgt.scaffoldTier == 2 and coll_tgt.inlineGloss == "回购抵押品"

        # Verify visual highlight cap on contextualNotes (<= 12/1k words, here <= 3 for ~250 words)
        highlighted_notes = [
            n
            for p in bundle.paragraphs
            for s in p.sentences
            for n in (s.contextualNotes or [])
            if n.isHighlightTarget
        ]
        assert len(highlighted_notes) <= 3
    finally:
        db.close()
        store.close()


@pytest.mark.asyncio
async def test_pass1_long_article_splits_into_2_parts_with_carried_glossary_and_pass2_bounded_concurrency(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Build 18 paragraphs totaling >2,600 words -> triggers 2-part Pass 1 + 4 Pass 2 chunks (5,5,5,3 -> or 5,5,4,4)
    paras = [
        f"Paragraph {i} examines liquidity transmission across sovereign yield curves. "
        + " ".join(f"macroterm{i}_{j}" for j in range(150))
        + "."
        for i in range(1, 19)
    ]

    pass1_prompts: list[str] = []
    pass2_in_flight = 0
    pass2_max_in_flight = 0
    pass2_call_count = 0

    class _ConcurrencyTrackingLLM(LLMProvider):
        @property
        def provider_name(self) -> str:
            return "tracking"

        def is_available(self) -> bool:
            return True

        async def generate_text(self, prompt: str, **kwargs) -> str:
            return "ok"

        async def describe_figure(self, image_bytes: bytes, mime_type: str, prompt: str) -> str:
            return "ok"

        async def generate_structured(self, prompt: str, schema_model, **kwargs):
            nonlocal pass2_in_flight, pass2_max_in_flight, pass2_call_count
            if schema_model is _Pass1MacroPlan:
                pass1_prompts.append(prompt)
                if "Part 1/2" in prompt:
                    return _Pass1MacroPlan(
                        titleZh="超长宏观分析报告",
                        coreThesis="长文核心论点",
                        summaryZh="超长文章摘要",
                        glossary=[
                            ArticleGlossaryItem(
                                term="liquidity transmission",
                                baseMeaningZh="流动性传导",
                                articleTranslationZh="流动性跨市场传导",
                            )
                        ],
                        paragraphs=[
                            _Pass1ParagraphMacro(pid=f"p{i}", zhTranslation=f"第{i}段译文。")
                            for i in range(1, 10)
                        ],
                    )
                return _Pass1MacroPlan(
                    paragraphs=[
                        _Pass1ParagraphMacro(pid=f"p{i}", zhTranslation=f"第{i}段译文。")
                        for i in range(10, 19)
                    ],
                )

            if schema_model is _LLMArticleAnnotation:
                pass2_call_count += 1
                pass2_in_flight += 1
                pass2_max_in_flight = max(pass2_max_in_flight, pass2_in_flight)
                try:
                    await asyncio.sleep(0.03)
                    # Fail chunk 2 intentionally to verify warning log + isolated chunk fallback!
                    if "chunk 2 " in prompt:
                        raise RuntimeError("Simulated transient chunk 2 error")
                    # Emit clauseChunks on every sentence in surviving chunks to test Top <= 6 cap!
                    import re as _re

                    sids = _re.findall(r"\[(p\d+_s\d+)\]", prompt)
                    by_pid: dict[str, list[_LLMSentencePlan]] = {}
                    for sid in sids:
                        pid = sid.split("_", 1)[0]
                        by_pid.setdefault(pid, []).append(
                            _LLMSentencePlan(
                                sid=sid,
                                zhTranslation=f"译文 {sid}",
                                clauseChunks=[
                                    ClauseChunk(text="clause A", roleZh="主句", glossZh="主句义")
                                ],
                            )
                        )
                    return _LLMArticleAnnotation(
                        paragraphs=[
                            _LLMParagraphPlan(pid=pid, sentences=sents)
                            for pid, sents in by_pid.items()
                        ]
                    )
                finally:
                    pass2_in_flight -= 1
            raise RuntimeError(f"Unexpected schema {schema_model}")

    with caplog.at_level(logging.WARNING):
        bundle = await annotate_article(
            title="Long Form Macro Liquidity Study",
            paragraphs=paras,
            lang="en",
            domain="finance",
            publisher="BIS",
            llm=_ConcurrencyTrackingLLM(),
        )

    # Pass 1 split into exactly 2 calls and carried Part 1 glossary into Part 2!
    assert len(pass1_prompts) == 2
    assert "Part 1/2" in pass1_prompts[0]
    assert "Part 2/2" in pass1_prompts[1]
    assert "liquidity transmission: 流动性跨市场传导" in pass1_prompts[1]

    # Pass 2 had 4 chunks (5+5+5+3 = 18 paras) and NEVER exceeded Semaphore(3)!
    assert pass2_call_count == 4
    assert 1 <= pass2_max_in_flight <= 3

    # Failing chunk 2 logged a structured warning (NEVER silently swallowed!) and didn't wipe chunks 1/3/4
    assert any("Pass 2 chunk 1" in rec.message for rec in caplog.records)
    assert bundle.paragraphs[0].sentences[0].zhTranslation == "译文 p1_s1"
    assert bundle.paragraphs[-1].sentences[0].zhTranslation == "译文 p18_s1"
    assert bundle.aiMeta is not None and bundle.aiMeta.isFallback is True

    # clauseChunks strictly capped at <= 6 complex sentences across the entire article!
    clause_count = sum(
        1 for p in bundle.paragraphs for s in p.sentences if s.clauseChunks
    )
    assert clause_count == MAX_COMPLEX_CLAUSE_SENTENCES


@pytest.mark.asyncio
async def test_offline_mode_honest_no_fake_blockers_or_fake_mcqs() -> None:
    bundle = await annotate_article(
        title="Tariff Policy Shift",
        paragraphs=["Higher tariff walls reshape global supply chains across manufacturing corridors."],
        lang="en",
        domain="politics",
        publisher="Brookings",
        llm=None,
    )
    _validate_bundle_schema(bundle)
    assert bundle.bundleVersion == "1.1"
    assert bundle.preReadingPrimer is None
    assert bundle.postReadingLoop is None
    assert bundle.articleOverview is None
    assert bundle.titleZh is None
    assert bundle.fullTranslationZh is None
    raw_json = json.dumps(bundle.model_dump(mode="json", by_alias=True), ensure_ascii=False)
    assert "高频语境词" not in raw_json
    assert "与本文主题无关的短期噪音" not in raw_json


# ---------------------------------------------------------------------------
# 4. Realtime Translation Context & lookup_word_in_context 3-Tier Waterfall
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_realtime_translation_context_and_lookup_word_waterfall(tmp_path: Path) -> None:
    store = _create_mini_dict_store(tmp_path)
    try:
        # 1. translate_sentence_realtime passes full context + glossary to LLM
        fake_tr_llm = FakeLLMProvider(
            responses={
                _RealtimeSentenceTranslation: {
                    "zhTranslation": "投资者削减了降息押注。",
                    "plainL2Paraphrase": "Investors reduced bets on rate cuts.",
                }
            }
        )
        zh, plain, status, _ = await translate_sentence_realtime(
            "Investors pared rate-cut bets.",
            lang="en",
            llm=fake_tr_llm,
            article_title="Treasury Repricing",
            paragraph_text="Markets moved quickly. Investors pared rate-cut bets. Yields rose.",
            prev_sentence="Markets moved quickly.",
            next_sentence="Yields rose.",
            glossary=[
                ArticleGlossaryItem(
                    term="pare", baseMeaningZh="削皮", articleTranslationZh="削减"
                )
            ],
        )
        assert status == "ready" and "降息押注" in zh and plain is not None
        tr_prompt = fake_tr_llm.calls[0]["prompt"]
        assert "Treasury Repricing" in tr_prompt
        assert "Markets moved quickly." in tr_prompt
        assert "Yields rose." in tr_prompt
        assert "pare=削减" in tr_prompt

        # 2. lookup_word_in_context: dict fallback (offline) -> LLM (mutates bundle) -> bundle cache hit!
        bundle = await annotate_article(
            title="Treasury Repricing",
            paragraphs=["Investors pared rate-cut bets amidst persistent headwinds."],
            lang="en",
            domain="finance",
            publisher="BIS",
            llm=None,
            dict_store=store,
        )
        # Clear auto targets on p1_s1 so we exercise clean dict -> llm -> bundle waterfall
        bundle.paragraphs[0].sentences[0].targets = []

        # Offline dict lookup -> source="dict", mutated=False
        res_dict, mutated_dict = await lookup_word_in_context(
            bundle,
            LookupWordRequest(surface="pared", sentenceId="p1_s1", paragraphId="p1"),
            llm=None,
            dict_store=store,
        )
        assert res_dict.source == "dict"
        assert mutated_dict is False
        assert res_dict.lemma == "pare"
        assert res_dict.ipaOrReading == "/peə(r)/"
        assert len(res_dict.baseMeanings) >= 1

        # Live LLM lookup -> source="llm", mutated=True, appends ContextualNote to bundle!
        lookup_llm = FakeLLMProvider(
            responses={
                _LLMLookupWordResult: {
                    "lemma": "pare",
                    "pos": "v",
                    "ipaOrReading": "/peə(r)/",
                    "contextMeaningZh": "逐步削减（降息预期）",
                    "baseMeaningContrastZh": "削皮；修剪",
                    "nuanceBridgeZh": "从修剪表层引申为温和下调仓位或预期。",
                    "grammarRoleZh": "谓语动词（过去式）",
                    "collocation": "pare rate-cut bets",
                }
            }
        )
        res_llm, mutated_llm = await lookup_word_in_context(
            bundle,
            LookupWordRequest(surface="pared", sentenceId="p1_s1", paragraphId="p1"),
            llm=lookup_llm,
            dict_store=store,
        )
        assert res_llm.source == "llm"
        assert mutated_llm is True
        assert res_llm.contextMeaningZh == "逐步削减（降息预期）"
        assert len(lookup_llm.calls) == 1
        assert bundle.paragraphs[0].sentences[0].contextualNotes is not None

        # Second lookup hits bundle cache -> source="bundle", mutated=False, ZERO extra LLM calls!
        res_cached, mutated_cached = await lookup_word_in_context(
            bundle,
            LookupWordRequest(surface="pared", sentenceId="p1_s1", paragraphId="p1"),
            llm=lookup_llm,
            dict_store=store,
        )
        assert res_cached.source == "bundle"
        assert mutated_cached is False
        assert len(lookup_llm.calls) == 1
        assert res_cached.contextMeaningZh == "逐步削减（降息预期）"
    finally:
        store.close()


# ---------------------------------------------------------------------------
# 5. Ingest Funnel: Honest Fetch Errors, PDF lang, Podcast Dual-Write, Mobile Queue L2
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ingest_fetch_errors_pdf_lang_podcast_sync_and_mobile_queue_l2(
    tmp_path: Path,
) -> None:
    cfg = _make_cfg(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "ingest_p1.db")
    r2 = LocalR2Store(tmp_path / "r2")
    mirror = StorageSyncMirror(settings=cfg)
    tts = TTSProvider(settings=cfg, backend="offline")
    transcribe = TranscribeProvider(settings=cfg)

    try:
        # 1. ingest_url & ingest_bookmarklet MUST raise IngestFetchError on HTTP 500 (never fake English prose!)
        def failing_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, text="Internal Server Error")

        async with httpx.AsyncClient(transport=httpx.MockTransport(failing_handler)) as bad_client:
            with pytest.raises(IngestFetchError):
                await ingest_url(
                    db,
                    r2,
                    url="https://broken.example.com/article",
                    settings=cfg,
                    http_client=bad_client,
                )
            with pytest.raises(IngestFetchError):
                await ingest_bookmarklet(
                    db,
                    r2,
                    url="https://broken.example.com/clip",
                    content_text=None,
                    settings=cfg,
                    http_client=bad_client,
                )

        # 2. ingest_pdf_bytes respects caller's lang parameter (e.g., "de")!
        pdf_bytes = (
            b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
            b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
            b"3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n"
            b"4 0 obj << /Length 48 >> stream\n"
            b"BT /F1 12 Tf 72 720 Td (Bundesbank Zinswende Bericht) Tj ET\n"
            b"endstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"
        )
        pdf_res = await ingest_pdf_bytes(
            db,
            r2,
            pdf_bytes=pdf_bytes,
            filename="bundesbank.pdf",
            domain="finance",
            lang="de",
            tts=tts,
            settings=cfg,
            sync_mirror=mirror,
            docling_converter=types.SimpleNamespace(
                convert=lambda _s: (_ for _ in ()).throw(RuntimeError("offline"))
            ),
        )
        assert pdf_res.article.lang == "de"
        assert pdf_res.bundle.lang == "de"
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/active/{pdf_res.article.id}/bundle.json",
                expected_user_id=DEFAULT_USER_ID,
            )
            is not None
        )

        # 3. Podcast L2 path mirrors BOTH bundle.json and narration.opus to polyglot-sync (and NO primer.opus!)
        wav_path = generate_synthetic_wav(tmp_path / "pod.wav", duration_sec=0.8)
        opus_path = tmp_path / "pod.opus"
        encode_audio_segments_to_opus([wav_path], opus_path)
        pod_opus = opus_path.read_bytes()

        pod_art = db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                funnel_stage="L1_PULSE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="Podcast Sync Check",
            )
        )

        async def _fetch_pod(_url: str) -> bytes:
            return pod_opus

        pod_res = await promote_item_to_l2(
            article=pod_art,
            paragraphs=["Central banks held policy rates steady."],
            publisher="FT",
            db=db,
            r2=r2,
            transcribe=transcribe,
            podcast_audio_url="https://example.com/pod.opus",
            audio_fetcher=_fetch_pod,
            settings=cfg,
            sync_mirror=mirror,
        )
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/active/{pod_res.article.id}/bundle.json",
                expected_user_id=DEFAULT_USER_ID,
            )
            is not None
        )
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/active/{pod_res.article.id}/narration.opus",
                expected_user_id=DEFAULT_USER_ID,
            )
            is not None
        )
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/active/{pod_res.article.id}/primer.opus",
                expected_user_id=DEFAULT_USER_ID,
            )
            is None
        )

        # 4. Mobile lightweight capture -> PC deep compute -> R2 + polyglot-sync + deep_analysis_status transitions!
        status_history: list[str] = []
        orig_update_article = db.update_article

        def spy_update_article(aid: str, uid: str, patch: dict):
            if "deep_analysis_status" in patch:
                status_history.append(f"{aid}:{patch['deep_analysis_status']}")
            return orig_update_article(aid, uid, patch)

        db.update_article = spy_update_article  # type: ignore[method-assign]

        def ok_html_handler(request: httpx.Request) -> httpx.Response:
            if "ok-capture" in str(request.url):
                return httpx.Response(
                    200,
                    text=(
                        "<html><head><title>Fetched Mobile Article</title></head><body>"
                        "<p>Global sovereign bond yields adjusted sharply after policy guidance shifted.</p>"
                        "<p>Cross-currency basis spreads narrowed across Tokyo and Frankfurt funding desks.</p>"
                        "</body></html>"
                    ),
                )
            return httpx.Response(404, text="Not Found")

        mob_ok_id = str(uuid.uuid4())
        mob_fail_id = str(uuid.uuid4())
        await mirror.put_bytes(
            f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{mob_ok_id}.json",
            json.dumps(
                {
                    "article_id": mob_ok_id,
                    "url": "https://news.example.com/ok-capture",
                    "lang": "en",
                    "domain": "finance",
                }
            ).encode("utf-8"),
            content_type="application/json",
        )
        await mirror.put_bytes(
            f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{mob_fail_id}.json",
            json.dumps(
                {
                    "article_id": mob_fail_id,
                    "url": "https://news.example.com/404-missing",
                    "lang": "en",
                    "domain": "finance",
                }
            ).encode("utf-8"),
            content_type="application/json",
        )

        async with httpx.AsyncClient(transport=httpx.MockTransport(ok_html_handler)) as mob_client:
            queue_res = await process_mobile_upload_queue(
                db,
                r2,
                user_id=DEFAULT_USER_ID,
                tts=tts,
                settings=cfg,
                sync_mirror=mirror,
                http_client=mob_client,
            )

        assert queue_res["processed_count"] == 1
        assert queue_res["article_ids"] == [mob_ok_id]
        assert queue_res["failed_ids"] == [mob_fail_id]
        assert f"{mob_ok_id}:processing" in status_history
        assert f"{mob_ok_id}:ready" in status_history
        assert f"{mob_fail_id}:processing" in status_history
        assert f"{mob_fail_id}:failed" in status_history

        # Succeeded mobile capture has full v1.1 bundle + narration.opus in BOTH R2 and polyglot-sync & staging removed!
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{mob_ok_id}.json",
                expected_user_id=DEFAULT_USER_ID,
            )
            is None
        )
        active_mob_bundle = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{mob_ok_id}/bundle.json",
            expected_user_id=DEFAULT_USER_ID,
        )
        active_mob_audio = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{mob_ok_id}/narration.opus",
            expected_user_id=DEFAULT_USER_ID,
        )
        assert active_mob_bundle is not None
        parsed_mob = StudyBundle.model_validate(json.loads(active_mob_bundle))
        assert parsed_mob.bundleVersion == "1.1"
        assert len(parsed_mob.paragraphs) == 2
        assert active_mob_audio is not None and active_mob_audio.startswith(b"OggS")
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 6. Server & Scheduler P0/P1 Fixes
# ---------------------------------------------------------------------------


def test_server_dynamic_router_lookup_word_translate_sync_export_memo_mime_and_timezone(
    tmp_path: Path,
) -> None:
    # Use Pacific/Kiritimati (UTC+14) so local_date_str can differ from UTC date; also verify exact match with cfg.local_date_str()
    cfg = _make_cfg(tmp_path, schedule_timezone="Pacific/Kiritimati")
    db = OfflineSupabaseStore(db_path=tmp_path / "srv_p1.db")
    r2 = LocalR2Store(tmp_path / "r2")
    mirror = StorageSyncMirror(settings=cfg)

    try:
        # 1. Dynamic model_router (NO llm_provider=None startup lock!)
        app_dynamic = create_app(settings=cfg, db=db, r2=r2, sync_mirror=mirror, start_scheduler=False)
        with TestClient(app_dynamic) as client:
            h1 = client.get("/health").json()
            assert h1["providers"]["llm"] == "model_router"
            assert h1["providers"]["llm_available"] is False

            # Live AI config update immediately flips llm_available=True & updates TTS/Transcribe dynamically!
            upd = client.post(
                "/api/worker/ai-config",
                json={
                    "routing": {
                        "fast": {"provider": "openai_compat", "model": "deepseek-chat", "base_url": "https://api.deepseek.com/v1"},
                        "tts": {"provider": "edge_tts", "model": "edge-neural-v2"},
                        "transcribe": {"provider": "gemini_api", "model": "gemini-3.5-transcribe-live"},
                        "openai_compat_base_url": "https://api.deepseek.com/v1",
                    },
                    "openai_compat_api_key": "sk-live-dynamic-key",
                },
            )
            assert upd.status_code == 200
            h2 = client.get("/health").json()
            assert h2["providers"]["llm_available"] is True
            assert h2["providers"]["tts"] == "edge"
            assert h2["providers"]["transcribe"] == "gemini-3.5-transcribe-live"

            # 2. api_run_daily uses local schedule_timezone date for job_key!
            r_daily = client.post("/api/pipelines/run-daily", json={"user_id": DEFAULT_USER_ID})
            assert r_daily.status_code == 202
            expected_day = cfg.local_date_str()
            assert r_daily.json()["job_key"] == JobRunner.build_daily_job_key(DEFAULT_USER_ID, expected_day)

        # 3. Lookup-word, translate-sentence mirror, async export-markdown mirror, voice memo MIME, mobile queue endpoint
        fake_llm = FakeLLMProvider(
            responses={
                _LLMLookupWordResult: {
                    "lemma": "entrench",
                    "pos": "v",
                    "ipaOrReading": "/ɪnˈtrentʃ/",
                    "contextMeaningZh": "使通胀预期固化",
                    "baseMeaningContrastZh": "挖壕沟；确立",
                    "nuanceBridgeZh": "从军事构筑坚固阵地引申为预期难以逆转。",
                    "grammarRoleZh": "谓语动词",
                    "collocation": "entrench inflation",
                },
                _RealtimeSentenceTranslation: {
                    "zhTranslation": "通胀预期可能持续固化。",
                    "plainL2Paraphrase": "Inflation expectations may become stuck.",
                },
            }
        )
        app = create_app(
            settings=cfg,
            db=db,
            r2=r2,
            llm=fake_llm,
            tts=TTSProvider(settings=cfg, backend="offline"),
            sync_mirror=mirror,
            start_scheduler=False,
        )
        with TestClient(app) as client:
            # Create article via bookmarklet
            ing = client.post(
                "/api/ingest/bookmarklet",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://bis.org/p1-server-test",
                    "title": "Inflation Dynamics",
                    "content_text": "Supply shocks may entrench inflation expectations across service sectors.",
                    "domain": "finance",
                    "lang": "en",
                },
            )
            assert ing.status_code == 200
            art_id = ing.json()["article"]["id"]

            # Clear any auto-selected target on p1_s1 so lookup-word goes straight to LLM -> bundle persistence
            art_row = db.get_article(art_id, DEFAULT_USER_ID)
            assert art_row and art_row.r2_bundle_key
            raw_b = r2.get_json(art_row.r2_bundle_key)
            raw_b["paragraphs"][0]["sentences"][0]["targets"] = []
            r2.put_json(art_row.r2_bundle_key, raw_b)

            # POST /api/articles/{id}/lookup-word -> source="llm", writes to BOTH R2 and polyglot-sync!
            r_lu1 = client.post(
                f"/api/articles/{art_id}/lookup-word",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "surface": "entrench",
                    "sentenceId": "p1_s1",
                    "paragraphId": "p1",
                },
            )
            assert r_lu1.status_code == 200
            assert r_lu1.json()["source"] == "llm"
            assert r_lu1.json()["contextMeaningZh"] == "使通胀预期固化"

            # Verify polyglot-sync active bundle contains the persisted contextual note!
            sync_bundle_path = (
                cfg.resolved_local_data_dir
                / "polyglot-sync"
                / "users"
                / DEFAULT_USER_ID
                / "active"
                / art_id
                / "bundle.json"
            )
            sync_b = json.loads(sync_bundle_path.read_text(encoding="utf-8"))
            assert any(
                n["lemma"] == "entrench"
                for n in (sync_b["paragraphs"][0]["sentences"][0].get("contextualNotes") or [])
            )

            # Second call hits cached bundle note (source="bundle")!
            r_lu2 = client.post(
                f"/api/articles/{art_id}/lookup-word",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "surface": "entrench",
                    "sentenceId": "p1_s1",
                    "paragraphId": "p1",
                },
            )
            assert r_lu2.status_code == 200
            assert r_lu2.json()["source"] == "bundle"

            # POST /api/articles/{id}/translate-sentence passes article title & mirrors to polyglot-sync!
            r_tr = client.post(
                f"/api/articles/{art_id}/translate-sentence",
                json={"user_id": DEFAULT_USER_ID, "sentence_id": "p1_s1", "mode": "fast"},
            )
            assert r_tr.status_code == 200
            assert r_tr.json()["zh_translation"] == "通胀预期可能持续固化。"
            tr_calls = [c for c in fake_llm.calls if c["schema_model"] is _RealtimeSentenceTranslation]
            assert tr_calls and "Inflation Dynamics" in tr_calls[-1]["prompt"]
            sync_b_after_tr = json.loads(sync_bundle_path.read_text(encoding="utf-8"))
            assert sync_b_after_tr["paragraphs"][0]["sentences"][0]["zhTranslation"] == "通胀预期可能持续固化。"

            # POST /api/commute/flags honors voice_memo_mime_type (audio/mp4 -> .m4a, audio/webm -> .webm)!
            for mime, expected_ext, expected_ct in (
                ("audio/mp4; codecs=mp4a.40.2", ".m4a", "audio/mp4"),
                ("audio/webm; codecs=opus", ".webm", "audio/webm"),
            ):
                r_flag = client.post(
                    "/api/commute/flags",
                    json={
                        "user_id": DEFAULT_USER_ID,
                        "article_id": art_id,
                        "paragraph_id": "p1",
                        "selected_text": "entrench inflation",
                        "voice_memo_base64": base64.b64encode(b"fake-audio-payload").decode("ascii"),
                        "voice_memo_mime_type": mime,
                    },
                )
                assert r_flag.status_code == 200
                memo_key = r_flag.json()["flag"]["voice_memo_r2_key"]
                assert memo_key.endswith(expected_ext)
                r_media = client.get(f"/api/media/{memo_key}")
                assert r_media.status_code == 200
                assert r_media.headers["content-type"].startswith(expected_ct)

            # POST /api/dossiers/{id}/export-markdown awaits mirror_vault_markdown cleanly!
            pur = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "async-vault-mirror",
                    "dossier_title": "Async Vault Mirror",
                    "domain": "finance",
                    "core_claim": "Service inflation stays sticky.",
                    "causal_dominoes": ["Wage growth", "Sticky services"],
                },
            )
            assert pur.status_code == 200
            did = pur.json()["dossier"]["id"]
            exp = client.post(f"/api/dossiers/{did}/export-markdown", json={"user_id": DEFAULT_USER_ID})
            assert exp.status_code == 200
            mirrored_md = (
                cfg.resolved_local_data_dir
                / "polyglot-sync"
                / "users"
                / DEFAULT_USER_ID
                / "vault"
                / "async-vault-mirror.md"
            )
            assert mirrored_md.is_file()
            assert "Service inflation stays sticky." in mirrored_md.read_text(encoding="utf-8")

            # POST /api/pipelines/process-mobile-queue?sync=true processes staged mobile text capture!
            mob_id = str(uuid.uuid4())
            staging_file = (
                cfg.resolved_local_data_dir
                / "polyglot-sync"
                / "users"
                / DEFAULT_USER_ID
                / "mobile_uploads"
                / "bundles"
                / f"{mob_id}.json"
            )
            staging_file.parent.mkdir(parents=True, exist_ok=True)
            staging_file.write_text(
                json.dumps(
                    {
                        "article_id": mob_id,
                        "title": "Mobile Raw Text Capture",
                        "lang": "en",
                        "domain": "ai",
                        "text": "Sparse mixture-of-experts routing improves CPU throughput significantly.",
                    }
                ),
                encoding="utf-8",
            )
            r_mob = client.post(
                "/api/pipelines/process-mobile-queue?sync=true",
                json={"user_id": DEFAULT_USER_ID},
            )
            assert r_mob.status_code == 200
            assert r_mob.json()["processed_count"] == 1
            assert r_mob.json()["article_ids"] == [mob_id]
            assert not staging_file.exists()
            assert client.get(f"/api/articles/{mob_id}/bundle").status_code == 200

            # POST /api/ingest/pdf accepts lang="ja" form field!
            pdf_bytes = (
                b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
                b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
                b"3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n"
                b"4 0 obj << /Length 36 >> stream\n"
                b"BT /F1 12 Tf 72 720 Td (BOJ Policy Note) Tj ET\n"
                b"endstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"
            )
            r_pdf = client.post(
                "/api/ingest/pdf",
                files={"file": ("boj.pdf", pdf_bytes, "application/pdf")},
                data={"user_id": DEFAULT_USER_ID, "domain": "finance", "lang": "ja", "title": "日銀PDF"},
            )
            assert r_pdf.status_code == 200
            assert r_pdf.json()["article"]["lang"] == "ja"
    finally:
        db.close()


def test_scheduler_fsrs_inbox_isolates_poison_deleted_thesis_card_event(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "sched_iso.db")
    fsrs = FSRS6Engine()
    try:
        db.ensure_default_profile()
        runner = JobRunner(db, cfg)
        sched = WorkerScheduler(
            db=db,
            settings=cfg,
            job_runner=runner,
            fsrs_engine=fsrs,
            daily_pipeline_factory=lambda _uid: (lambda _ctx: asyncio.sleep(0)),  # type: ignore[arg-type]
        )

        # Enqueue 1 valid event, 1 poison event referencing a deleted/nonexistent thesis_card, and 1 more valid event!
        assert db.enqueue_fsrs_inbox_event(
            DEFAULT_USER_ID,
            "evt-good-1",
            {"kind": "lookup", "lang": "en", "lemma": "disinflation"},
        )
        assert db.enqueue_fsrs_inbox_event(
            DEFAULT_USER_ID,
            "evt-poison-deleted-card",
            {
                "kind": "thesis_review",
                "thesis_card_id": str(uuid.uuid4()),
                "rating": 3,
            },
        )
        assert db.enqueue_fsrs_inbox_event(
            DEFAULT_USER_ID,
            "evt-good-2",
            {"kind": "lookup", "lang": "en", "lemma": "headwind"},
        )

        applied = sched.replay_fsrs_inbox(DEFAULT_USER_ID)
        assert applied == 2
        assert db.get_lexical_entry(DEFAULT_USER_ID, "en", "disinflation") is not None
        assert db.get_lexical_entry(DEFAULT_USER_ID, "en", "headwind") is not None
        # Poison event was isolated & marked processed so inbox is completely drained!
        assert db.list_unprocessed_fsrs_inbox(DEFAULT_USER_ID) == []
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 7. Integration Seam Regressions: SQLite deep_analysis_status & Long URL Capture
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_offline_sqlite_deep_analysis_status_persistence_and_db_queue_scan(
    tmp_path: Path,
) -> None:
    cfg = _make_cfg(tmp_path)
    db_path = tmp_path / "deep_status_roundtrip.db"
    r2 = LocalR2Store(tmp_path / "r2_status")
    mirror = StorageSyncMirror(settings=cfg)
    tts = TTSProvider(settings=cfg, backend="offline")

    # 1. Verify legacy SQLite table without deep_analysis_status auto-migrates cleanly!
    legacy_conn = sqlite3.connect(str(db_path))
    legacy_conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS user_profiles (
            user_id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL DEFAULT 'Owner',
            lang_profile TEXT NOT NULL DEFAULT '{}',
            commute_prefs TEXT NOT NULL DEFAULT '{}',
            byok_settings TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS study_articles (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            source_id TEXT,
            same_event_cluster_id TEXT,
            funnel_stage TEXT NOT NULL,
            ingest_origin TEXT NOT NULL,
            lang TEXT NOT NULL,
            domain TEXT NOT NULL,
            title TEXT NOT NULL,
            original_url TEXT,
            pulse_summary_zh TEXT,
            r2_bundle_key TEXT,
            r2_audio_key TEXT,
            audio_duration_sec REAL,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            read_status TEXT NOT NULL DEFAULT 'unread',
            published_at TEXT,
            expires_at TEXT,
            created_at TEXT NOT NULL
        );
        """
    )
    legacy_id = str(uuid.uuid4())
    legacy_conn.execute(
        """
        INSERT INTO study_articles (
            id, user_id, funnel_stage, ingest_origin, lang, domain, title, created_at
        ) VALUES (?, ?, 'L2_BUNDLE', 'manual_url', 'en', 'finance', 'Legacy Row', '2026-11-28T00:00:00Z')
        """,
        (legacy_id, DEFAULT_USER_ID),
    )
    legacy_conn.commit()
    legacy_conn.close()

    # Open via OfflineSupabaseStore -> migrates deep_analysis_status and persists all transitions!
    art_ok_id = str(uuid.uuid4())
    art_fail_id = str(uuid.uuid4())
    db1 = OfflineSupabaseStore(db_path=db_path)
    try:
        legacy_loaded = db1.get_article(legacy_id, DEFAULT_USER_ID)
        assert legacy_loaded is not None
        assert legacy_loaded.deep_analysis_status == "ready"

        queued_row = db1.upsert_article(
            StudyArticleRow(
                id=art_ok_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L1_PULSE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="db-queued.example.com 待解析文章",
                original_url="https://db-queued.example.com/articles/rate-policy-shift",
                deep_analysis_status="queued",
            )
        )
        assert queued_row.deep_analysis_status == "queued"

        fail_row = db1.upsert_article(
            StudyArticleRow(
                id=art_fail_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L1_PULSE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Failure Lifecycle Article",
                deep_analysis_status="queued",
            )
        )
        assert fail_row.deep_analysis_status == "queued"
        proc_row = db1.update_article(art_fail_id, DEFAULT_USER_ID, {"deep_analysis_status": "processing"})
        assert proc_row.deep_analysis_status == "processing"
    finally:
        db1.close()

    # Reopen from disk to prove SQLite actually persisted queued & processing (not Pydantic default!)
    db2 = OfflineSupabaseStore(db_path=db_path)
    try:
        reloaded_ok = db2.get_article(art_ok_id, DEFAULT_USER_ID)
        reloaded_fail = db2.get_article(art_fail_id, DEFAULT_USER_ID)
        assert reloaded_ok is not None and reloaded_ok.deep_analysis_status == "queued"
        assert reloaded_fail is not None and reloaded_fail.deep_analysis_status == "processing"

        failed_row = db2.update_article(art_fail_id, DEFAULT_USER_ID, {"deep_analysis_status": "failed"})
        assert failed_row.deep_analysis_status == "failed"

        # 2. Verify process_mobile_upload_queue() DB scan picks up art_ok_id with NO staging file!
        def html_handler(request: httpx.Request) -> httpx.Response:
            if "rate-policy-shift" in str(request.url):
                return httpx.Response(
                    200,
                    text=(
                        "<html><head><title>Real DB Queued Article Title</title></head><body>"
                        "<p>Central bank liquidity operations stabilized overnight funding rates.</p>"
                        "<p>Primary dealers gradually rebuilt term repo capacity into quarter-end.</p>"
                        "</body></html>"
                    ),
                )
            return httpx.Response(404, text="Not Found")

        async with httpx.AsyncClient(transport=httpx.MockTransport(html_handler)) as client:
            res = await process_mobile_upload_queue(
                db2,
                r2,
                user_id=DEFAULT_USER_ID,
                tts=tts,
                settings=cfg,
                sync_mirror=mirror,
                http_client=client,
            )

        assert res["processed_count"] == 1
        assert res["article_ids"] == [art_ok_id]
        assert res["failed_ids"] == []
    finally:
        db2.close()

    # Final reload from fresh SQLite connection to prove ready & failed persisted cleanly
    db3 = OfflineSupabaseStore(db_path=db_path)
    try:
        final_ok = db3.get_article(art_ok_id, DEFAULT_USER_ID)
        final_fail = db3.get_article(art_fail_id, DEFAULT_USER_ID)
        assert final_ok is not None
        assert final_ok.deep_analysis_status == "ready"
        assert final_ok.funnel_stage == "L2_BUNDLE"
        assert final_ok.title == "Real DB Queued Article Title"
        assert final_fail is not None
        assert final_fail.deep_analysis_status == "failed"
    finally:
        db3.close()


@pytest.mark.asyncio
async def test_mobile_url_only_capture_long_url_triggers_pc_fetch_not_placeholder(
    tmp_path: Path,
) -> None:
    cfg = _make_cfg(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "long_url_capture.db")
    r2 = LocalR2Store(tmp_path / "r2_long_url")
    mirror = StorageSyncMirror(settings=cfg)
    tts = TTSProvider(settings=cfg, backend="offline")

    long_url = (
        "https://example.com/very/long/path/2026/11/28/"
        "global-treasury-basis-trade-and-cross-currency-liquidity-report-1234567890"
    )
    placeholder_line = f"Queued URL for PC deep analysis: {long_url}"
    assert len(long_url) > 100
    assert len(placeholder_line) > 140

    fetched_urls: list[str] = []

    def long_url_handler(request: httpx.Request) -> httpx.Response:
        fetched_urls.append(str(request.url))
        return httpx.Response(
            200,
            text=(
                "<html><head><title>Global Treasury Basis Trade Analysis</title></head><body>"
                "<p>Leveraged funds adjusted Treasury futures basis positions as funding spreads shifted.</p>"
                "<p>Cross-currency swap desks reported calmer dollar liquidity across Tokyo and Frankfurt.</p>"
                "</body></html>"
            ),
        )

    try:
        # Case A: 120+ char URL-only draft bundle WITHOUT explicit fetch_url flag (placeholder stripped!)
        art_no_flag_id = str(uuid.uuid4())
        payload_without_flag = {
            "bundleVersion": "1.1",
            "articleId": art_no_flag_id,
            "lang": "en",
            "domain": "finance",
            "title": "example.com 待解析文章",
            "sourceMeta": {
                "publisher": "example.com",
                "originalUrl": long_url,
            },
            "paragraphs": [
                {
                    "pid": "p1",
                    "sentences": [
                        {
                            "sid": "s1",
                            "rawText": placeholder_line,
                        }
                    ],
                }
            ],
        }

        # Case B: 120+ char URL-only draft bundle WITH explicit fetch_url=True (matching readerSlice.ts)
        art_with_flag_id = str(uuid.uuid4())
        payload_with_flag = {
            **payload_without_flag,
            "articleId": art_with_flag_id,
            "fetch_url": True,
        }

        async with httpx.AsyncClient(transport=httpx.MockTransport(long_url_handler)) as client:
            res_a = await process_mobile_upload_to_l2(
                db,
                r2,
                article_id=art_no_flag_id,
                payload=payload_without_flag,
                user_id=DEFAULT_USER_ID,
                tts=tts,
                settings=cfg,
                sync_mirror=mirror,
                http_client=client,
            )
            res_b = await process_mobile_upload_to_l2(
                db,
                r2,
                article_id=art_with_flag_id,
                payload=payload_with_flag,
                user_id=DEFAULT_USER_ID,
                tts=tts,
                settings=cfg,
                sync_mirror=mirror,
                http_client=client,
            )

        assert len(fetched_urls) == 2
        for res in (res_a, res_b):
            assert res.article.deep_analysis_status == "ready"
            assert res.article.title == "Global Treasury Basis Trade Analysis"
            assert len(res.bundle.paragraphs) == 2
            full_text = " ".join(
                s.rawText for p in res.bundle.paragraphs for s in p.sentences
            )
            assert "Leveraged funds adjusted Treasury futures basis positions" in full_text
            assert "Queued URL for PC deep analysis" not in full_text
    finally:
        db.close()
