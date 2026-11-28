"""Deterministic opaque-box test fixtures and authoritative SPEC.md constants."""

from __future__ import annotations

import copy
import io
import math
import re
import struct
import wave
from typing import Any

DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001"
ALT_USER_ID = "11111111-1111-4111-8111-111111111111"

REQUIRED_TABLES: tuple[str, ...] = (
    "user_profiles",
    "source_subscriptions",
    "study_articles",
    "lexical_ledger",
    "concept_ledger",
    "commute_flags",
    "dossiers",
    "thesis_cards",
)

REQUIRED_INDEXES: tuple[str, ...] = (
    "idx_articles_active_magazine",
    "idx_articles_cluster",
    "idx_lexical_due",
)

REQUIRED_ENV_KEYS: tuple[str, ...] = (
    "USER_ID",
    "WORKER_HOST",
    "WORKER_PORT",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET",
    "GEMINI_API_KEY",
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_ANON_KEY",
    "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",
)

REQUIRED_ENV_KEY_ALIASES: tuple[tuple[str, ...], ...] = (
    ("USER_ID", "DEFAULT_USER_ID"),
    ("WORKER_HOST",),
    ("WORKER_PORT",),
    ("SUPABASE_URL",),
    ("SUPABASE_SERVICE_ROLE_KEY",),
    ("R2_ENDPOINT", "R2_ENDPOINT_URL"),
    ("R2_ACCESS_KEY_ID",),
    ("R2_SECRET_ACCESS_KEY",),
    ("R2_BUCKET", "R2_BUCKET_NAME"),
    ("GEMINI_API_KEY",),
    ("VITE_SUPABASE_URL",),
    ("VITE_SUPABASE_ANON_KEY",),
    ("VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",),
)

FORBIDDEN_CUDA_PACKAGES: tuple[str, ...] = (
    "nvidia-",
    "cupy",
    "bitsandbytes",
    "vllm",
    "flash-attn",
    "torch+cu",
    "xformers",
    "triton",
    "deepspeed",
    "mineru",
)

VALID_LANGS: tuple[str, ...] = ("en", "ja", "de", "tri_relay")
VALID_SUB_LANGS: tuple[str, ...] = ("en", "ja", "de")
VALID_DOMAINS: tuple[str, ...] = ("finance", "politics", "ai")
VALID_RENDER_MODES: tuple[str, ...] = (
    "FULL_ARTICLE",
    "PULSE_CARD",
    "DIGLOT_WEAVE",
    "ATOMIC_HEADLINE",
)
VALID_FUNNEL_STAGES: tuple[str, ...] = (
    "L0_RAW",
    "L1_PULSE",
    "L2_BUNDLE",
    "MORNING_DIGEST",
    "COLD_ARCHIVE",
)
VALID_INGEST_ORIGINS: tuple[str, ...] = (
    "auto_feed",
    "bookmarklet",
    "manual_url",
    "manual_pdf",
)
VALID_READ_STATUSES: tuple[str, ...] = (
    "unread",
    "in_progress",
    "completed",
    "fluency_loop",
)
VALID_TRACK_HINTS: tuple[str, ...] = ("track_a_lang", "track_b_domain", "both")

CURRENT_GEMINI_MODELS: tuple[str, ...] = (
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-argon",
    "gemini-3.5-flash-lite",
)

DEPRECATED_GEMINI_MODELS: tuple[str, ...] = (
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.0-flash",
    "gemini-2.0-pro",
    "gemini-1.5-pro",
    "gemini-1.5-flash",
)

CANONICAL_USER_PROFILE_DEFAULTS: dict[str, Any] = {
    "user_id": DEFAULT_USER_ID,
    "display_name": "Owner",
    "lang_profile": {
        "en": {"stage": "L1_SKELETON", "target_budget_per_1k": 10},
        "ja": {"stage": "L0_ICEBREAK", "unlocked_kana": [], "vocab_mastered": 0},
        "de": {"stage": "L0_ICEBREAK", "unlocked_phonemes": [], "vocab_mastered": 0},
    },
    "commute_prefs": {
        "one_way_minutes": 35,
        "daily_l2_quota": 3,
        "daily_pulse_quota": 8,
        "magazine_rolling_days": 3,
        "auto_archive_hours": 72,
    },
    "byok_settings": {},
}

# Verbatim canonical StudyBundle v1.0 from SPEC.md section 5 (lines 317-420).
CANONICAL_STUDY_BUNDLE_V1: dict[str, Any] = {
    "bundleVersion": "1.0",
    "articleId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "lang": "en",
    "renderMode": "FULL_ARTICLE",
    "domain": "finance",
    "title": "Why Japan's Yield Curve Shift Ripples Across Global Tech Valuations",
    "sourceMeta": {
        "publisher": "BIS Quarterly Review",
        "publishedAt": "2026-11-25T14:00:00Z",
        "originalUrl": "https://www.bis.org/publ/qtrpdf/r_qt2611.htm",
        "hasLocalPdf": True,
    },
    "executivePulse": {
        "coreThesis": "日债长端利率抬升正在收紧全球低成本日元融资池，迫使高估值 AI 科技股面临贴现率与套息资金撤出的双重挤压。",
        "causalChain": [
            "日本服务业薪资通胀超预期粘性",
            "日银缩减购债推升10年期日债收益率",
            "美日利差收窄引发日元套息头寸平仓",
            "全球高久期科技资产流动性溢价收缩",
        ],
        "knownConceptsFolded": ["yield_curve_inversion"],
    },
    "audioTrack": {
        "r2Key": "users/00000000-0000-0000-0000-000000000001/bundles/9b1deb4d/narration.opus",
        "durationSec": 512.4,
    },
    "paragraphs": [
        {
            "pid": "p1",
            "isFoldedL1Concept": False,
            "foldedSummaryZh": None,
            "audioStartSec": 0.0,
            "audioEndSec": 24.6,
            "sentences": [
                {
                    "sid": "p1_s1",
                    "audioStartSec": 0.0,
                    "audioEndSec": 11.8,
                    "rawText": "As domestic wage pressures entrench services inflation, the Bank of Japan faces mounting pressure to normalize policy rates.",
                    "zhTranslation": "随着国内薪资压力使服务业通胀根深蒂固，日本央行正面临越来越大的政策利率正常化压力。",
                    "xray": {
                        "subjectRanges": [[56, 73]],
                        "verbRanges": [[74, 79]],
                        "objectRanges": [[80, 97]],
                        "dimClauseRanges": [[0, 55]],
                        "syntaxArcs": [],
                    },
                    "targets": [
                        {
                            "lemma": "entrench",
                            "charRange": [27, 35],
                            "scaffoldTier": 0,
                            "inlineGloss": "使根深蒂固",
                            "mcqChoices": ["使稳固确立/难以逆转", "暂时缓解/削弱"],
                            "etymologyOrTransfer": "en- (进入) + trench (战壕) → 像挖进战壕一样难以撼动",
                            "falseFriendNote": None,
                        }
                    ],
                    "jaDeMorphology": None,
                }
            ],
            "inlineAssets": [
                {
                    "assetId": "fig_1",
                    "kind": "figure",
                    "label": "Figure 1: Yen Carry Trade vs Nasdaq Real Yield Spread",
                    "r2ImageKey": "users/00000000-0000-0000-0000-000000000001/bundles/9b1deb4d/figures/fig_1.webp",
                    "svgFormula": None,
                    "audioIntuitionZh": "图1显示过去18个月每当日债10年期收益率跳升超15个基点，纳斯达克科技权重股在随后两周内平均回撤4.2%。",
                }
            ],
        }
    ],
    "triLingualRelayAttach": {
        "jaAtomic": {
            "headline": "日銀、追加利上げの環境整いつつあるとの認識示す",
            "audioStartSec": 460.0,
            "audioEndSec": 485.0,
            "bunsetsuTokens": [
                {"surface": "日銀", "reading": "にちぎん", "gloss": "日本央行", "hideFurigana": False},
                {"surface": "、", "reading": None, "gloss": None, "hideFurigana": True},
                {"surface": "追加利上げの", "reading": "ついか りあげ の", "gloss": "追加加息的", "hideFurigana": False},
                {"surface": "環境", "reading": "かんきょう", "gloss": None, "hideFurigana": True},
            ],
            "verbLego": [
                {
                    "surface": "整いつつある",
                    "bricks": ["整い (就绪)", "つつある (正在逐步…)"],
                    "meaningZh": "正在逐步成熟/就绪",
                }
            ],
            "falseFriends": [],
            "activatedKana": ["に", "ち", "ぎ", "ん", "つ", "い", "か", "り", "あ", "げ"],
        },
        "deAtomic": {
            "headline": "Die Notenbank hat angesichts hartnäckiger Inflation eine Zinswende signalisiert.",
            "audioStartSec": 485.0,
            "audioEndSec": 512.4,
            "compoundSplits": [
                {"word": "Notenbank", "parts": ["Noten (钞票/notes)", "Bank (银行)"], "meaningZh": "中央银行"},
                {"word": "Zinswende", "parts": ["Zins (利率)", "Wende (转折)"], "meaningZh": "利率转向"},
            ],
            "satzklammerArc": {
                "auxRange": [14, 17],
                "verbEndRange": [67, 79],
                "label": "hat ... signalisiert (释放了信号)",
            },
            "activatedPhonemes": ["ie", "ch", "ä", "z"],
        },
    },
}

SAMPLE_TRILINGUAL_ARTICLES: list[dict[str, Any]] = [
    {
        "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
        "same_event_cluster_id": "22222222-2222-4222-8222-222222222222",
        "lang": "en",
        "domain": "finance",
        "publisher": "BIS Quarterly Review",
        "title": "Why Japan's Yield Curve Shift Ripples Across Global Tech Valuations",
        "original_url": "https://www.bis.org/publ/qtrpdf/r_qt2611.htm",
        "text": (
            "As domestic wage pressures entrench services inflation, the Bank of Japan faces "
            "mounting pressure to normalize policy rates. Higher Japanese government bond yields "
            "compress cross-border yen carry trade spreads and tighten global duration liquidity."
        ),
    },
    {
        "id": "3c9e8b10-4a12-4c88-9a01-333333333302",
        "same_event_cluster_id": "22222222-2222-4222-8222-222222222222",
        "lang": "ja",
        "domain": "finance",
        "publisher": "日銀・日本経済新聞",
        "title": "日銀、追加利上げの環境整いつつあるとの認識示す",
        "original_url": "https://www.boj.or.jp/announcements/release_2026/rel261125.htm",
        "text": (
            "日銀は賃金上昇とサービス価格の持続的な伸びを踏まえ、追加利上げに向けた環境が"
            "整いつつあるとの見解を示し、市場では円キャリー取引の巻き戻しを検討する動きが広がった。"
        ),
    },
    {
        "id": "7f4a2d90-8b21-4e77-8c02-444444444403",
        "same_event_cluster_id": "22222222-2222-4222-8222-222222222222",
        "lang": "de",
        "domain": "finance",
        "publisher": "Bundesbank / Handelsblatt",
        "title": "Die Notenbank hat angesichts hartnäckiger Inflation eine Zinswende signalisiert.",
        "original_url": "https://www.bundesbank.de/de/presse/reden/2026-11-25-zinswende",
        "text": (
            "Die Notenbank hat angesichts hartnäckiger Inflation eine Zinswende signalisiert, "
            "wobei globale Anleihemärkte Kapitalströme in Höhe von einer Billion Euro neu bewerten."
        ),
    },
]

SAMPLE_DOMAIN_SEEDS: dict[str, Any] = {
    "concepts": [
        {
            "canonical_key": "yield_curve_inversion",
            "domain": "finance",
            "depth_level": 2,
            "trilingual_terms": {
                "en": "Yield Curve Inversion",
                "ja": "逆イールド (長短金利逆転)",
                "de": "Inverse Zinsstrukturkurve",
            },
        },
        {
            "canonical_key": "carry_trade_unwind",
            "domain": "finance",
            "depth_level": 1,
            "trilingual_terms": {
                "en": "Yen Carry Trade Unwind",
                "ja": "円キャリー取引の巻き戻し",
                "de": "Auflösung von Yen-Carry-Trades",
            },
        },
        {
            "canonical_key": "moe_load_balancing",
            "domain": "ai",
            "depth_level": 2,
            "trilingual_terms": {
                "en": "Mixture-of-Experts Load Balancing",
                "ja": "MoE 負荷分散ルーティング",
                "de": "MoE-Lastverteilung",
            },
        },
    ],
    "false_friends": {
        "ja": [
            {"term": "検討", "misleadingZh": "中文误以为'自我检讨'", "actualMeaning": "研究、探讨、审议"},
            {"term": "手当て", "misleadingZh": "中文误以为'手头宽裕'", "actualMeaning": "津贴、补贴；应急处理"},
        ],
        "de": [
            {"term": "Billion", "misleadingZh": "英语误以为十亿(10^9)", "actualMeaning": "一万亿 / 一兆 (10^12)"},
            {"term": "aktuell", "misleadingZh": "英语 actual 误以为'实际的'", "actualMeaning": "当前的、最新的 (current)"},
        ],
    },
}


_JA_WORD_CHAR_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")
_EN_WORD_RE = re.compile(r"[A-Za-z0-9'-]+")
_DE_WORD_RE = re.compile(r"[A-Za-zÄÖÜäöüß0-9'-]+")


def count_digest_words(text: str, lang: str = "en") -> int:
    """Count controlled-vocabulary digest words consistently across EN, JA, and DE (v3.1)."""
    cleaned = (text or "").strip()
    if not cleaned:
        return 0
    if lang == "ja":
        cjk_chars = len(_JA_WORD_CHAR_RE.findall(cleaned))
        latin_words = len(_EN_WORD_RE.findall(cleaned))
        return (cjk_chars // 2) + latin_words
    if lang == "de":
        return len(_DE_WORD_RE.findall(cleaned))
    return len(_EN_WORD_RE.findall(cleaned))


def get_canonical_study_bundle() -> dict[str, Any]:
    """Return a deep copy of the canonical StudyBundle v1.0 JSON payload."""
    return copy.deepcopy(CANONICAL_STUDY_BUNDLE_V1)


def get_canonical_study_bundle_v1_1() -> dict[str, Any]:
    """Return a deep copy of a canonical v3.1 StudyBundle v1.1 payload with rich contextual fields."""
    bundle = copy.deepcopy(CANONICAL_STUDY_BUNDLE_V1)
    bundle["bundleVersion"] = "1.1"
    bundle["titleZh"] = "为何日本收益率曲线转向波及全球科技估值"
    bundle["fullTranslationZh"] = (
        "随着国内薪资压力使服务业通胀根深蒂固，日本央行正面临越来越大的政策利率正常化压力。"
    )
    bundle["articleOverview"] = {
        "summaryZh": "本文解析日本国内薪资驱动的服务业通胀如何推升日债收益率，并通过套息平仓传导至全球科技估值。",
        "registerAndToneZh": "央行季度研报体，措辞克制但指向明确。",
        "outline": [
            {
                "titleZh": "薪资粘性与日银政策正常化压力",
                "pids": ["p1"],
                "roleZh": "核心论点提出",
            }
        ],
        "glossary": [
            {
                "term": "entrench",
                "baseMeaningZh": "挖壕沟；使稳固确立",
                "articleTranslationZh": "使（通胀）根深蒂固",
                "noteZh": "金融报道中常用于形容通胀预期固化难以回落。",
            }
        ],
    }
    bundle["articleLexicon"] = {
        "entrench": {
            "lemma": "entrench",
            "pos": "v",
            "ipaOrReading": "/ɪnˈtrentʃ/",
            "genderOrPlural": None,
            "baseMeanings": ["挖壕沟", "使根深蒂固", "确立"],
            "freqBand": "C1",
        },
        "normalize": {
            "lemma": "normalize",
            "pos": "v",
            "ipaOrReading": "/ˈnɔːrməlaɪz/",
            "genderOrPlural": None,
            "baseMeanings": ["使正常化", "恢复常态"],
            "freqBand": "B2",
        },
    }
    para = bundle["paragraphs"][0]
    para["zhTranslation"] = (
        "随着国内薪资压力使服务业通胀根深蒂固，日本央行正面临越来越大的政策利率正常化压力。"
    )
    para["discourseRoleZh"] = "开篇立论：给出宏观触发源与央行约束。"
    para["discourseConnectors"] = ["As"]

    sent = para["sentences"][0]
    sent["tokens"] = [
        {"surface": "As", "lemma": "as", "pos": "SCONJ", "reading": None, "start": 0, "end": 2, "isPunct": False},
        {"surface": "entrench", "lemma": "entrench", "pos": "VERB", "reading": None, "start": 27, "end": 35, "isPunct": False},
    ]
    sent["clauseChunks"] = [
        {
            "text": "As domestic wage pressures entrench services inflation,",
            "roleZh": "背景/原因从句",
            "glossZh": "随着国内薪资压力令服务业通胀固化",
        },
        {
            "text": "the Bank of Japan faces mounting pressure to normalize policy rates.",
            "roleZh": "主句",
            "glossZh": "日本央行面临越来越大的利率正常化压力",
        },
    ]
    sent["literalGlossZh"] = "随着国内薪资压力固化服务业通胀，日本央行面对不断上升的压力去正常化政策利率。"
    sent["discourseNoteZh"] = "用 As 引导因果背景，强调薪资通胀先于政策转向。"
    sent["contextualNotes"] = [
        {
            "id": "note_entrench_p1_s1",
            "surface": "entrench",
            "lemma": "entrench",
            "isPhrase": False,
            "spanStart": 27,
            "spanEnd": 35,
            "pos": "v",
            "ipaOrReading": "/ɪnˈtrentʃ/",
            "contextMeaningZh": "使（服务业通胀）根深蒂固、难以逆转",
            "baseMeaningContrastZh": "基础义为“挖壕沟构筑阵地”，此处引申为价格粘性固化",
            "nuanceBridgeZh": "比 sustain 更强调结构性锁定与政策纠偏难度",
            "grammarRoleZh": "从句谓语动词",
            "collocation": "entrench services inflation",
            "occurrencePids": ["p1"],
            "isHighlightTarget": True,
            "isEphemeral": False,
        }
    ]
    tgt = sent["targets"][0]
    tgt["baseMeaningZh"] = "挖壕沟；确立"
    tgt["contextMeaningZh"] = "使服务业通胀根深蒂固"
    tgt["nuanceBridgeZh"] = "从军事筑壕引申为通胀粘性难以逆转"
    tgt["pos"] = "v"
    tgt["ipaOrReading"] = "/ɪnˈtrentʃ/"
    tgt["collocation"] = "entrench services inflation"
    return bundle


def get_sample_trilingual_articles() -> list[dict[str, Any]]:
    """Return a deep copy of the deterministic EN/JA/DE clustered article seeds."""
    return copy.deepcopy(SAMPLE_TRILINGUAL_ARTICLES)


def generate_pcm_wav_bytes(
    duration_sec: float = 1.0,
    sample_rate: int = 16000,
    freq_hz: float = 440.0,
) -> bytes:
    """Generate a valid mono 16-bit PCM WAV byte stream using Python stdlib only."""
    if duration_sec <= 0:
        raise ValueError("duration_sec must be > 0")
    total_frames = max(1, int(sample_rate * duration_sec))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(total_frames):
            sample = int(12000 * math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)))
            frames.extend(struct.pack("<h", sample))
        wf.writeframes(bytes(frames))
    return buf.getvalue()
