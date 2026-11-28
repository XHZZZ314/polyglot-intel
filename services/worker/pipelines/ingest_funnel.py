"""L0 -> L1 -> L2 intelligence ingest funnel, clustering, podcast alignment, and manual ingest (F11)."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html import escape as _xml_escape
import logging
import math
from pathlib import Path
import re
import subprocess
import tempfile
from typing import Any, Awaitable, Callable
import uuid

from bs4 import BeautifulSoup
import feedparser
import httpx
import trafilatura

from config import DEFAULT_USER_ID, UserCognitiveProfile, WorkerSettings, get_settings
from db.supabase_client import DatabaseStore, normalize_utc_dt
from pipelines.fsrs_engine import FSRS6Engine
from pipelines.pdf_cleaner import (
    build_socks_safe_async_client,
    clean_pdf_document,
    extract_arxiv_id,
)
from pipelines.sla_annotator import annotate_article, build_trilingual_relay_attach
from providers.llm_base import LLMProvider
from providers.storage_r2 import (
    R2StorageBackend,
    build_bundle_audio_key,
    build_bundle_json_key,
    build_bundle_primer_audio_key,
)
from providers.storage_sync import StorageSyncMirror
from providers.transcribe_provider import TranscribeProvider
from providers.tts_provider import (
    TTSProvider,
    TTSSegmentInput,
    check_ffmpeg_available,
    encode_audio_segments_to_opus,
    generate_synthetic_wav,
)
from schemas import (
    ArticleBundleResponse,
    AudioChapter,
    AudioTrack,
    BundleLang,
    CoreLang,
    Domain,
    InlineAsset,
    PulseSummaryZh,
    RunIngestResponse,
    SourceSubscriptionRow,
    StudyArticleRow,
    StudyBundle,
    StudyParagraph,
    StudySentence,
    TriLingualRelayAttach,
)
from schemas import ExecutivePulse

DEFAULT_SOURCE_CATALOG: list[dict[str, str]] = [
    # English (finance, politics, ai + podcast)
    {
        "name": "BIS Speeches & Research",
        "lang": "en",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.bis.org/doclist/rss_all_categories.rss",
    },
    {
        "name": "Federal Reserve FEDS Notes",
        "lang": "en",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.federalreserve.gov/feeds/feds_notes.xml",
    },
    {
        "name": "IMF Blog",
        "lang": "en",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.imf.org/en/News/RSS",
    },
    {
        "name": "FT News Briefing",
        "lang": "en",
        "domain": "finance",
        "source_type": "podcast_rss",
        "feed_url": "https://feeds.acast.com/public/shows/ft-news-briefing",
    },
    {
        "name": "Brookings Institution",
        "lang": "en",
        "domain": "politics",
        "source_type": "rss_full",
        "feed_url": "https://www.brookings.edu/feed/",
    },
    {
        "name": "Bruegel Policy Briefs",
        "lang": "en",
        "domain": "politics",
        "source_type": "rss_full",
        "feed_url": "https://www.bruegel.org/rss.xml",
    },
    {
        "name": "arXiv cs.AI & cs.CL",
        "lang": "en",
        "domain": "ai",
        "source_type": "arxiv_api",
        "feed_url": "https://rss.arxiv.org/rss/cs.AI+cs.CL",
    },
    {
        "name": "Hugging Face Daily Papers",
        "lang": "en",
        "domain": "ai",
        "source_type": "rss_full",
        "feed_url": "https://papers.takara.ai/api/feed",
    },
    # Japanese (finance, politics, ai + podcast)
    {
        "name": "Bank of Japan What's New",
        "lang": "ja",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.boj.or.jp/rss/whatsnew.xml",
    },
    {
        "name": "RIETI Policy Columns",
        "lang": "ja",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.rieti.go.jp/jp/rss/columns.xml",
    },
    {
        "name": "Nikkei Headline Radar",
        "lang": "ja",
        "domain": "finance",
        "source_type": "rss_headline_only",
        "feed_url": "https://assets.wor.jp/rss/rdf/nikkei/news.rdf",
    },
    {
        "name": "NHK News Web",
        "lang": "ja",
        "domain": "politics",
        "source_type": "rss_full",
        "feed_url": "https://www.nhk.or.jp/rss/news/cat0.xml",
    },
    {
        "name": "NHK ラジオニュース",
        "lang": "ja",
        "domain": "politics",
        "source_type": "podcast_rss",
        "feed_url": "https://www.nhk.or.jp/r-news/podcast/nhkrnews.xml",
    },
    {
        "name": "Zenn AI Topics",
        "lang": "ja",
        "domain": "ai",
        "source_type": "rss_full",
        "feed_url": "https://zenn.dev/topics/ai/feed",
    },
    # German (finance, politics, ai + podcast)
    {
        "name": "Deutsche Bundesbank",
        "lang": "de",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.bundesbank.de/service/rss/de/633862/feed.xml",
    },
    {
        "name": "Ifo Institut",
        "lang": "de",
        "domain": "finance",
        "source_type": "rss_full",
        "feed_url": "https://www.ifo.de/rss/pressemitteilungen.xml",
    },
    {
        "name": "Tagesschau ARD",
        "lang": "de",
        "domain": "politics",
        "source_type": "rss_full",
        "feed_url": "https://www.tagesschau.de/infoservices/alle-meldungen-100~rss2.xml",
    },
    {
        "name": "DW Langsam gesprochene Nachrichten",
        "lang": "de",
        "domain": "politics",
        "source_type": "podcast_rss",
        "feed_url": "https://rss.dw.com/xml/DKpodcast_lgn_de",
    },
    {
        "name": "Heise Online AI",
        "lang": "de",
        "domain": "ai",
        "source_type": "rss_full",
        "feed_url": "https://www.heise.de/rss/heise-atom.xml",
    },
]

# Cross-lingual canonical concept mapping for clustering same international events across EN/JA/DE
_CROSS_LINGUAL_CONCEPTS: dict[str, tuple[str, ...]] = {
    "boj": ("boj", "bank of japan", "日銀", "日本銀行", "日本央行", "japanische notenbank"),
    "fed": ("fed", "federal reserve", "fomc", "frb", "米連邦準備制度", "美联储"),
    "ecb": ("ecb", "ezb", "european central bank", "notenbank", "欧州中央銀行", "欧洲央行"),
    "rate_hike": (
        "rate hike",
        "rate hikes",
        "tightening",
        "利上げ",
        "追加利上げ",
        "zinswende",
        "leitzins",
        "zinserhöhung",
    ),
    "yen_carry": ("yen", "carry trade", "円安", "円キャリー", "yen-carry"),
    "yield_curve": ("yield curve", "yield", "treasury", "jgb", "国債", "利回り", "anleihe"),
    "inflation": ("inflation", "cpi", "インフレ", "物価", "teuerung"),
    "moe_ai": ("moe", "mixture of experts", "inference", "quantization", "推論", "量子化", "ki-modell"),
    "semiconductor": ("chip", "gpu", "hbm", "nvidia", "tsmc", "半導体", "halbleiter"),
    "tariff_trade": ("tariff", "sanction", "trade", "関税", "制裁", "zoll", "sanktion"),
}

FeedFetcher = Callable[[SourceSubscriptionRow], Awaitable[str]]
AudioFetcher = Callable[[str], Awaitable[bytes]]


_EVENT_STOP_ACRONYMS: frozenset[str] = frozenset(
    {
        "US",
        "UK",
        "EU",
        "UN",
        "CEO",
        "CFO",
        "CTO",
        "GDP",
        "PDF",
        "URL",
        "API",
        "RSS",
        "AI",
        "IT",
        "PM",
        "AM",
        "TV",
        "PR",
        "HR",
        "NEWS",
        "LIVE",
        "NEW",
    }
)
_BARE_YEAR_RE = re.compile(r"^(?:19|20)\d{2}$")

logger = logging.getLogger(__name__)


@dataclass
class RawIngestItem:
    article: StudyArticleRow
    subscription: SourceSubscriptionRow
    paragraphs: list[str]
    audio_enclosure_url: str | None = None
    inline_assets_by_para: dict[int, list[InlineAsset]] = field(default_factory=dict)
    has_local_pdf: bool = False
    needs_pdf_clean: bool = False
    cluster_hint: str | None = None


def seed_default_subscriptions(
    db: DatabaseStore,
    user_id: str = DEFAULT_USER_ID,
) -> list[SourceSubscriptionRow]:
    """Idempotently seed the authoritative EN/JA/DE source catalog into source_subscriptions."""
    db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
    existing = db.list_source_subscriptions(user_id, active_only=False)
    by_url = {sub.feed_url.strip(): sub for sub in existing}

    saved: list[SourceSubscriptionRow] = []
    for spec in DEFAULT_SOURCE_CATALOG:
        url = spec["feed_url"].strip()
        if url in by_url:
            saved.append(by_url[url])
            continue
        row = SourceSubscriptionRow(
            id=str(uuid.uuid4()),
            user_id=user_id,
            name=spec["name"],
            lang=spec["lang"],  # type: ignore[arg-type]
            domain=spec["domain"],  # type: ignore[arg-type]
            source_type=spec["source_type"],  # type: ignore[arg-type]
            feed_url=url,
            is_active=True,
        )
        saved.append(db.upsert_source_subscription(row))
    return saved


def _extract_event_signals(title: str, body: str) -> set[str]:
    combined = f"{title} {body[:500]}"
    low = combined.lower()
    signals: set[str] = set()
    for canon, aliases in _CROSS_LINGUAL_CONCEPTS.items():
        if any(alias in low for alias in aliases):
            signals.add(f"concept:{canon}")
    for tok in re.findall(r"\b[A-Z]{2,6}\b|\b\d+(?:\.\d+)?%", combined):
        if tok in _EVENT_STOP_ACRONYMS or _BARE_YEAR_RE.match(tok):
            continue
        signals.add(f"tok:{tok.lower()}")
    return signals


def cluster_same_event_items(
    items: list[RawIngestItem],
    db: DatabaseStore,
    user_id: str,
) -> dict[str, list[RawIngestItem]]:
    """Group L0 articles covering the same cross-lingual event under a shared same_event_cluster_id."""
    clusters: dict[str, list[RawIngestItem]] = {}
    sigs = [_extract_event_signals(it.article.title, " ".join(it.paragraphs)) for it in items]
    assigned: dict[int, str] = {}

    for i in range(len(items)):
        if i in assigned:
            continue
        group_indices = [i]
        for j in range(i + 1, len(items)):
            if j in assigned:
                continue
            hint_match = bool(
                items[i].cluster_hint
                and items[j].cluster_hint
                and items[i].cluster_hint == items[j].cluster_hint
            )
            if not hint_match:
                if items[i].article.domain != items[j].article.domain:
                    continue
                overlap = sigs[i] & sigs[j]
                concept_hits = sum(1 for s in overlap if s.startswith("concept:"))
                if not (concept_hits >= 2 or len(overlap) >= 3):
                    continue
            group_indices.append(j)

        if len(group_indices) >= 2:
            hints = {items[idx].cluster_hint for idx in group_indices if items[idx].cluster_hint}
            cluster_id = next(iter(hints)) if len(hints) == 1 else str(uuid.uuid4())
            for idx in group_indices:
                assigned[idx] = cluster_id
                updated_art = db.update_article(
                    items[idx].article.id,
                    user_id,
                    {"same_event_cluster_id": cluster_id},
                )
                items[idx].article = updated_art
                clusters.setdefault(cluster_id, []).append(items[idx])

    return clusters


def _extract_paragraphs_from_html(html: str, *, fallback_text: str = "") -> list[str]:
    extracted = ""
    if html and "<" in html and ">" in html:
        try:
            extracted = trafilatura.extract(html) or ""
        except Exception:
            extracted = ""
        if not extracted:
            soup = BeautifulSoup(html, "lxml")
            paras = [
                re.sub(r"\s+", " ", p.get_text(" ", strip=True))
                for p in soup.find_all("p")
            ]
            extracted = "\n\n".join(p for p in paras if len(p) >= 24)
    text = (extracted or html or fallback_text).strip()
    if not text:
        return []
    blocks = [re.sub(r"\s+", " ", b).strip() for b in re.split(r"\n{1,2}", text) if b.strip()]
    return blocks or [text]


def _parse_published_dt(entry: Any) -> datetime:
    parsed = getattr(entry, "published_parsed", None) or getattr(entry, "updated_parsed", None)
    if parsed is not None:
        try:
            return datetime(*parsed[:6], tzinfo=timezone.utc)
        except Exception:
            pass
    return datetime.now(timezone.utc)


def _extract_enclosure_url(entry: Any) -> str | None:
    for enc in getattr(entry, "enclosures", []) or []:
        href = enc.get("href") or enc.get("url")
        if href:
            return str(href).strip()
    for link in getattr(entry, "links", []) or []:
        if link.get("rel") == "enclosure" and link.get("href"):
            return str(link.get("href")).strip()
    return None


def _build_offline_rss_xml(sub: SourceSubscriptionRow) -> str:
    """Deterministic pure-CPU offline RSS feed fixture for active subscriptions."""
    slug = re.sub(r"[^a-z0-9]+", "-", sub.name.lower()).strip("-") or sub.id[:8]
    link = f"https://offline.local/{sub.lang}/{sub.domain}/{slug}"
    if sub.lang == "ja":
        if sub.domain == "finance":
            title = f"{sub.name}: 日銀、追加利上げの環境整いつつあると認識し円キャリー巻き戻しを検討"
            desc = "日本銀行は追加利上げと国債利回り上昇が円キャリー取引と世界の株式市場に与える影響を慎重に検討している。"
        elif sub.domain == "politics":
            title = f"{sub.name}: 経済安全保障と供給網の強靭化方針を公表した"
            desc = "政府は関税および重要半導体の輸出規制を含む二国間の経済安全保障枠組みを公表した。"
        else:
            title = f"{sub.name}: MoE推論と量子化による軽量LLMの高速化が進んでいる"
            desc = "混合エキスパートモデルの推論効率化と量子化技術により、CPU環境でのスループットが大幅に向上している。"
    elif sub.lang == "de":
        if sub.domain == "finance":
            title = f"{sub.name}: Die Notenbank hat angesichts hartnäckiger Inflation eine Zinswende bei Anleiherenditen signalisiert"
            desc = "Die Bank of Japan und europäische Zentralbanken beobachten steigende Anleiherenditen sowie die Umkehr von Yen-Carry-Positionen."
        elif sub.domain == "politics":
            title = f"{sub.name}: Der Bundestag hat über Außenpolitik und Industriestrategie debattiert"
            desc = "Die Koalition diskutiert neue Zölle, Subventionen und die Sicherheit kritischer Lieferketten."
        else:
            title = f"{sub.name}: Neue KI-Modell-Architekturen haben die Inferenz-Latenz durch Quantisierung gesenkt"
            desc = "Neue Verfahren für Mixture-of-Experts-Modelle senken Latenz und Speicherbandbreite auf reiner CPU-Hardware."
    else:
        if sub.domain == "finance":
            title = f"{sub.name}: Bank of Japan Rate Hike and Yield Curve Shift"
            desc = "As Bank of Japan policy normalization lifts long-end yields, yen carry trade unwinds pressure global risk assets."
        elif sub.domain == "politics":
            title = f"{sub.name}: Sovereign Supply Chains and Tariff Calibration"
            desc = "While geopolitical tensions reshape bilateral trade corridors, policy analysts assess tariff escalation and industrial subsidies."
        else:
            title = f"{sub.name}: Auxiliary-Loss-Free MoE Inference Economics"
            desc = "Quantization and sparse routing cut KV-cache memory pressure, enabling lower-latency AI inference across CPU clusters."

    enclosure_tag = (
        f'<enclosure url="https://offline.local/media/{slug}.opus" type="audio/ogg" length="4096"/>'
        if sub.source_type == "podcast_rss"
        else ""
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<rss version="2.0"><channel><title>{_xml_escape(sub.name)}</title>'
        f"<item><title>{_xml_escape(title)}</title><link>{_xml_escape(link)}</link>"
        f"<description>{_xml_escape(desc)}</description>{enclosure_tag}</item>"
        "</channel></rss>"
    )


async def _fetch_feed_xml(
    sub: SourceSubscriptionRow,
    *,
    feed_fetcher: FeedFetcher | None = None,
    http_client: httpx.AsyncClient | None = None,
    offline_mode: bool = False,
) -> str:
    if feed_fetcher is not None:
        return await feed_fetcher(sub)
    if http_client is None and offline_mode:
        return _build_offline_rss_xml(sub)
    owns = http_client is None
    http = http_client or build_socks_safe_async_client(timeout=15.0)
    try:
        last_exc: Exception | None = None
        for attempt in range(2):
            try:
                resp = await http.get(sub.feed_url)
                resp.raise_for_status()
                return resp.text
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_exc = exc
                if attempt == 0:
                    await asyncio.sleep(0.3)
        assert last_exc is not None
        raise last_exc
    finally:
        if owns:
            await http.aclose()


async def _synthesize_l1_pulse(
    item: RawIngestItem,
    *,
    llm: LLMProvider | None = None,
) -> PulseSummaryZh:
    body_preview = " ".join(item.paragraphs)[:600]
    if llm is not None and llm.is_available():
        prompt = (
            f"Summarize this {item.article.lang} {item.article.domain} item into a concise Chinese L1 Pulse card.\n"
            f"Title: {item.article.title}\n"
            f"Content: {body_preview}"
        )
        try:
            return await llm.generate_structured(
                prompt,
                PulseSummaryZh,
                system_instruction="Return JSON matching PulseSummaryZh (thesis, causal_chain, worth_reading_reason).",
            )
        except Exception:
            pass

    snippet = body_preview[:90] or item.article.title
    return PulseSummaryZh(
        thesis=f"[{item.article.lang.upper()}·{item.article.domain}] {item.article.title}：{snippet}",
        causal_chain=[
            f"一手信源动态：{item.subscription.name}",
            "关键机制与政策/技术变量变化",
            "对市场定价或行业演进的二阶传导",
        ],
        worth_reading_reason=(
            f"来自{item.subscription.name}的高信噪比一手情报，适合作为{item.article.domain}主题窄阅读样本。"
        ),
    )


def _build_primer_tts_script(bundle: StudyBundle) -> str:
    """Build concise 35-45s bilingual cognitive primer transcript from bundle.preReadingPrimer."""
    primer = bundle.preReadingPrimer
    if primer is None:
        return ""
    parts: list[str] = [
        f"读前热身：{primer.schemaContextZh}",
    ]
    if primer.preTeachBlockers:
        blocker_bits = [
            f"{b.lemma}，{b.zhGloss}" for b in primer.preTeachBlockers[:4]
        ]
        parts.append("先熟悉这几个关键词：" + "；".join(blocker_bits) + "。")
    parts.append(f"带着这个问题进入正文：{primer.predictionQuestion}")
    return " ".join(parts)


async def _synthesize_independent_primer_audio(
    bundle: StudyBundle,
    *,
    user_id: str,
    day_str: str,
    r2: R2StorageBackend,
    tts_engine: TTSProvider,
    narration_audio_key: str,
    narration_duration_sec: float,
) -> StudyBundle:
    """Synthesize independent primer.opus and attach audioChapters[] while keeping narration.opus 0.0s-anchored."""
    primer = bundle.preReadingPrimer
    if primer is None:
        return bundle
    script = (primer.primerTranscriptZh or "").strip() or _build_primer_tts_script(bundle)
    if not script:
        return bundle
    primer_key = build_bundle_primer_audio_key(user_id, bundle.articleId, date_str=day_str)
    primer_dur = 0.0
    try:
        primer_res = await tts_engine.synthesize_segments(
            [TTSSegmentInput(segment_id="primer", text=script, lang="en")]
        )
        r2.put_bytes(primer_key, primer_res.opus_bytes, content_type="audio/ogg")
        primer_dur = round(max(0.0, primer_res.duration_sec), 4)
    except Exception:
        return bundle

    updated_primer = primer.model_copy(
        update={
            "primerAudioKey": primer_key,
            "primerDurationSec": primer_dur,
            "primerTranscriptZh": script,
        }
    )
    chapters = [
        AudioChapter(
            id="ch-primer",
            kind="primer",
            title="读前热身导听",
            r2Key=primer_key,
            durationSec=primer_dur,
            startSec=0.0,
        ),
        AudioChapter(
            id="ch-narration",
            kind="narration",
            title="原文精听",
            r2Key=narration_audio_key,
            durationSec=round(max(0.0, narration_duration_sec), 4),
            startSec=0.0,
        ),
    ]
    patched = bundle.model_copy(
        update={
            "preReadingPrimer": updated_primer,
            "audioChapters": chapters,
        }
    )
    return StudyBundle.model_validate(patched.model_dump(mode="json", by_alias=True))


def _patch_bundle_audio_timings(
    bundle: StudyBundle,
    *,
    audio_key: str,
    total_duration: float,
    segment_timings: dict[str, tuple[float, float]],
) -> StudyBundle:
    updated_paragraphs: list[StudyParagraph] = []
    for para in bundle.paragraphs:
        new_sents: list[StudySentence] = []
        for sent in para.sentences:
            s_start, s_end = segment_timings.get(
                sent.sid, (sent.audioStartSec, sent.audioEndSec)
            )
            new_sents.append(
                sent.model_copy(
                    update={
                        "audioStartSec": round(max(0.0, s_start), 4),
                        "audioEndSec": round(max(s_start, s_end), 4),
                    }
                )
            )
        p_start = new_sents[0].audioStartSec if new_sents else 0.0
        p_end = new_sents[-1].audioEndSec if new_sents else p_start
        updated_paragraphs.append(
            para.model_copy(
                update={
                    "audioStartSec": p_start,
                    "audioEndSec": max(p_start, p_end),
                    "sentences": new_sents,
                }
            )
        )

    relay = bundle.triLingualRelayAttach
    if relay is not None:
        ja_atomic = relay.jaAtomic
        de_atomic = relay.deAtomic
        if ja_atomic is not None and "__relay_ja" in segment_timings:
            js, je = segment_timings["__relay_ja"]
            ja_atomic = ja_atomic.model_copy(
                update={"audioStartSec": round(js, 4), "audioEndSec": round(max(js, je), 4)}
            )
        if de_atomic is not None and "__relay_de" in segment_timings:
            ds, de = segment_timings["__relay_de"]
            de_atomic = de_atomic.model_copy(
                update={"audioStartSec": round(ds, 4), "audioEndSec": round(max(ds, de), 4)}
            )
        relay = TriLingualRelayAttach(jaAtomic=ja_atomic, deAtomic=de_atomic)

    patched = bundle.model_copy(
        update={
            "audioTrack": AudioTrack(
                r2Key=audio_key, durationSec=round(max(0.0, total_duration), 4)
            ),
            "paragraphs": updated_paragraphs,
            "triLingualRelayAttach": relay,
        }
    )
    return StudyBundle.model_validate(patched.model_dump(mode="json", by_alias=True))


async def _encode_audio_bytes_to_opus(
    audio_bytes: bytes,
    *,
    scratch_dir: Path,
) -> bytes:
    """Ensure enclosure audio is encoded as valid OggS 28kbps Opus."""
    if audio_bytes.startswith(b"OggS"):
        return audio_bytes
    with tempfile.TemporaryDirectory(dir=scratch_dir) as tmp_str:
        tmp_dir = Path(tmp_str)
        src_path = tmp_dir / "enclosure.bin"
        out_path = tmp_dir / "enclosure.opus"
        src_path.write_bytes(audio_bytes)
        try:
            ffmpeg_bin, _ = check_ffmpeg_available()
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-i",
                    str(src_path),
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "28k",
                    "-ac",
                    "1",
                    "-ar",
                    "24000",
                    "-application",
                    "voip",
                    "-f",
                    "opus",
                    str(out_path),
                ],
                capture_output=True,
                check=False,
            )
            if proc.returncode == 0 and out_path.is_file():
                return out_path.read_bytes()
        except Exception:
            pass
        wav_path = generate_synthetic_wav(tmp_dir / "fallback.wav", duration_sec=1.5)
        encode_audio_segments_to_opus([wav_path], out_path)
        return out_path.read_bytes()


async def promote_item_to_l2(
    *,
    article: StudyArticleRow,
    paragraphs: list[str],
    publisher: str,
    db: DatabaseStore,
    r2: R2StorageBackend,
    user_id: str = DEFAULT_USER_ID,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    transcribe: TranscribeProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    settings: WorkerSettings | None = None,
    inline_assets_by_para: dict[int, list[InlineAsset]] | None = None,
    has_local_pdf: bool = False,
    cluster_siblings: list[RawIngestItem] | None = None,
    podcast_audio_url: str | None = None,
    audio_fetcher: AudioFetcher | None = None,
    http_client: httpx.AsyncClient | None = None,
    sync_mirror: StorageSyncMirror | None = None,
    now: datetime | None = None,
) -> ArticleBundleResponse:
    """Compile an article into a full StudyBundle v1.0 + .opus audio, upload to R2, and save L2_BUNDLE."""
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    day_str = now_utc.strftime("%Y-%m-%d")
    core_lang: CoreLang = article.lang if article.lang in ("en", "ja", "de") else "en"

    # Build TriLingualRelayAttach for clustered JA/DE siblings or standalone JA/DE articles
    ja_sib = (
        next((s for s in cluster_siblings if s.article.lang == "ja"), None)
        if cluster_siblings
        else None
    )
    de_sib = (
        next((s for s in cluster_siblings if s.article.lang == "de"), None)
        if cluster_siblings
        else None
    )
    ja_headline = (
        ja_sib.article.title
        if ja_sib
        else (article.title if core_lang == "ja" else None)
    )
    de_headline = (
        de_sib.article.title
        if de_sib
        else (article.title if core_lang == "de" else None)
    )
    relay_attach: TriLingualRelayAttach | None = None
    if ja_headline or de_headline:
        relay_attach = build_trilingual_relay_attach(
            ja_headline=ja_headline,
            de_headline=de_headline,
            db=db,
            user_id=user_id,
        )

    bundle_key = build_bundle_json_key(user_id, article.id, date_str=day_str)
    audio_key = build_bundle_audio_key(user_id, article.id, date_str=day_str)

    # Podcast native audio alignment path (F08 + F11)
    if podcast_audio_url is not None and transcribe is not None:
        raw_audio: bytes | None = None
        if audio_fetcher is not None:
            raw_audio = await audio_fetcher(podcast_audio_url)
        elif podcast_audio_url.startswith(("http://", "https://")):
            owns = http_client is None
            http = http_client or build_socks_safe_async_client(timeout=45.0)
            try:
                resp = await http.get(podcast_audio_url)
                if resp.status_code == 200:
                    raw_audio = resp.content
            except Exception:
                raw_audio = None
            finally:
                if owns:
                    await http.aclose()

        scratch_dir = cfg.resolved_local_data_dir / "tmp"
        scratch_dir.mkdir(parents=True, exist_ok=True)
        if not raw_audio:
            with tempfile.TemporaryDirectory(dir=scratch_dir) as tmp_str:
                wav_p = generate_synthetic_wav(Path(tmp_str) / "podcast.wav", duration_sec=2.0)
                opus_p = Path(tmp_str) / "podcast.opus"
                encode_audio_segments_to_opus([wav_p], opus_p)
                opus_bytes = opus_p.read_bytes()
        else:
            opus_bytes = await _encode_audio_bytes_to_opus(raw_audio, scratch_dir=scratch_dir)

        with tempfile.TemporaryDirectory(dir=scratch_dir) as tmp_str:
            audio_file = Path(tmp_str) / f"{article.id}.opus"
            audio_file.write_bytes(opus_bytes)
            tr_res = await transcribe.transcribe_podcast(
                audio_file,
                sentences=paragraphs or [article.title],
                diarization=True,
                word_timestamps=True,
            )

        aligned_paras = [seg.text for seg in tr_res.segments if seg.text.strip()] or paragraphs or [article.title]
        bundle = await annotate_article(
            article_id=article.id,
            title=article.title,
            paragraphs=aligned_paras,
            lang=core_lang,
            domain=article.domain,
            publisher=publisher,
            published_at=article.published_at or now_utc,
            original_url=article.original_url,
            has_local_pdf=has_local_pdf,
            inline_assets_by_para=inline_assets_by_para,
            tri_lingual_relay=relay_attach,
            db=db,
            user_id=user_id,
            llm=llm,
            fsrs_engine=fsrs_engine,
            now=now_utc,
        )
        timings_map: dict[str, tuple[float, float]] = {}
        for p_idx, para in enumerate(bundle.paragraphs):
            seg = tr_res.segments[min(p_idx, len(tr_res.segments) - 1)] if tr_res.segments else None
            seg_start = seg.start_sec if seg else 0.0
            seg_end = seg.end_sec if seg else max(0.1, tr_res.duration_sec)
            n_sents = max(1, len(para.sentences))
            span = max(0.0, seg_end - seg_start)
            for s_idx, sent in enumerate(para.sentences):
                s0 = seg_start + span * (s_idx / n_sents)
                s1 = seg_start + span * ((s_idx + 1) / n_sents)
                timings_map[sent.sid] = (s0, s1)

        total_dur = max(tr_res.duration_sec, max((v[1] for v in timings_map.values()), default=0.0))
        bundle = _patch_bundle_audio_timings(
            bundle,
            audio_key=audio_key,
            total_duration=total_dur,
            segment_timings=timings_map,
        )
        r2.put_bytes(audio_key, opus_bytes, content_type="audio/ogg")
        r2.put_json(bundle_key, bundle.model_dump(mode="json", by_alias=True))
    else:
        bundle = await annotate_article(
            article_id=article.id,
            title=article.title,
            paragraphs=paragraphs,
            lang=core_lang,
            domain=article.domain,
            publisher=publisher,
            published_at=article.published_at or now_utc,
            original_url=article.original_url,
            has_local_pdf=has_local_pdf,
            inline_assets_by_para=inline_assets_by_para,
            tri_lingual_relay=relay_attach,
            db=db,
            user_id=user_id,
            llm=llm,
            fsrs_engine=fsrs_engine,
            now=now_utc,
        )
        tts_engine = tts or TTSProvider(
            settings=cfg,
            backend="offline" if cfg.is_offline_mode else "auto",
        )
        tts_inputs: list[TTSSegmentInput] = []
        for para in bundle.paragraphs:
            for sent in para.sentences:
                tts_inputs.append(
                    TTSSegmentInput(
                        segment_id=sent.sid,
                        text=sent.rawText,
                        lang=core_lang,
                    )
                )
        if bundle.triLingualRelayAttach is not None:
            if bundle.triLingualRelayAttach.jaAtomic is not None:
                tts_inputs.append(
                    TTSSegmentInput(
                        segment_id="__relay_ja",
                        text=bundle.triLingualRelayAttach.jaAtomic.headline,
                        lang="ja",
                    )
                )
            if bundle.triLingualRelayAttach.deAtomic is not None:
                tts_inputs.append(
                    TTSSegmentInput(
                        segment_id="__relay_de",
                        text=bundle.triLingualRelayAttach.deAtomic.headline,
                        lang="de",
                    )
                )

        tts_res = await tts_engine.synthesize_segments(tts_inputs)
        timings_map = {
            seg.segment_id: (seg.audio_start_sec, seg.audio_end_sec)
            for seg in tts_res.segments
        }
        bundle = _patch_bundle_audio_timings(
            bundle,
            audio_key=audio_key,
            total_duration=tts_res.duration_sec,
            segment_timings=timings_map,
        )
        r2.put_bytes(audio_key, tts_res.opus_bytes, content_type="audio/ogg")
        bundle = await _synthesize_independent_primer_audio(
            bundle,
            user_id=user_id,
            day_str=day_str,
            r2=r2,
            tts_engine=tts_engine,
            narration_audio_key=audio_key,
            narration_duration_sec=tts_res.duration_sec,
        )
        bundle_dump = bundle.model_dump(mode="json", by_alias=True)
        r2.put_json(bundle_key, bundle_dump)

        # M4 Dual-Storage Sync: R2 first (done above), then mirror 72h active cache to polyglot-sync
        mirror = sync_mirror or StorageSyncMirror(settings=cfg)
        try:
            primer_bytes: bytes | None = None
            if bundle.preReadingPrimer and bundle.preReadingPrimer.primerAudioKey:
                try:
                    primer_bytes = r2.get_bytes(bundle.preReadingPrimer.primerAudioKey)
                except FileNotFoundError:
                    primer_bytes = None
            webp_map: dict[str, bytes] = {}
            for p in bundle.paragraphs:
                for asset in p.inlineAssets:
                    if asset.r2ImageKey:
                        try:
                            webp_map[Path(asset.r2ImageKey).name] = r2.get_bytes(asset.r2ImageKey)
                        except FileNotFoundError:
                            pass
            import json as _json_mod

            await mirror.mirror_article_active_cache(
                user_id=user_id,
                article_id=article.id,
                bundle_json_bytes=_json_mod.dumps(bundle_dump, ensure_ascii=False).encode("utf-8"),
                narration_opus_bytes=tts_res.opus_bytes,
                primer_opus_bytes=primer_bytes,
                webp_assets=webp_map,
            )
        except Exception as exc:
            logger.warning("polyglot-sync mirror failed for %s: %s", article.id, exc)

    updated_article = db.update_article(
        article.id,
        user_id,
        {
            "funnel_stage": "L2_BUNDLE",
            "r2_bundle_key": bundle_key,
            "r2_audio_key": audio_key,
            "audio_duration_sec": bundle.audioTrack.durationSec if bundle.audioTrack else 0.0,
            "bundle_updated_at": now_utc,
        },
    )
    return ArticleBundleResponse(article=updated_article, bundle=bundle)


async def run_ingest_pipeline(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    user_id: str = DEFAULT_USER_ID,
    max_l2: int = 3,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    transcribe: TranscribeProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    settings: WorkerSettings | None = None,
    feed_fetcher: FeedFetcher | None = None,
    audio_fetcher: AudioFetcher | None = None,
    docling_converter: Any | None = None,
    http_client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> RunIngestResponse:
    """Execute L0 dedup & cluster -> L1 pulse -> L2 full StudyBundle + .opus pipeline."""
    if max_l2 <= 0:
        raise ValueError(f"max_l2 must be > 0, got {max_l2}")
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)

    profile = db.get_user_profile(user_id)
    if profile is None:
        profile = db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
    prefs = profile.commute_prefs
    auto_archive_hours = int(prefs.get("auto_archive_hours", 72))
    daily_pulse_quota = int(prefs.get("daily_pulse_quota", 8))
    daily_l2_quota = int(prefs.get("daily_l2_quota", 3))
    l2_limit = min(max_l2, daily_l2_quota)

    subscriptions = db.list_source_subscriptions(user_id, active_only=True)
    if not subscriptions:
        subscriptions = seed_default_subscriptions(db, user_id)

    seen_urls: set[str] = set()
    existing_articles = db.list_articles(user_id, include_deleted=True, limit=500)
    existing_urls: set[str] = {
        art.original_url.strip()
        for art in existing_articles
        if art.original_url and art.original_url.strip()
    }
    existing_title_keys: set[tuple[str, str]] = {
        (art.lang, art.title.strip().lower())
        for art in existing_articles
        if not art.original_url
    }
    seen_title_keys: set[tuple[str, str]] = set()
    raw_l0_count = 0
    l0_items: list[RawIngestItem] = []

    # Concurrent RSS fetching with bounded semaphore (M2)
    fetch_sem = asyncio.Semaphore(6)

    async def _fetch_one(sub: SourceSubscriptionRow) -> tuple[SourceSubscriptionRow, str | None]:
        async with fetch_sem:
            try:
                xml_text = await _fetch_feed_xml(
                    sub,
                    feed_fetcher=feed_fetcher,
                    http_client=http_client,
                    offline_mode=cfg.is_offline_mode,
                )
                return sub, xml_text
            except Exception as exc:
                logger.warning("RSS fetch failed for %s (%s): %s", sub.name, sub.feed_url, exc)
                return sub, None

    fetched_feeds = await asyncio.gather(*(_fetch_one(sub) for sub in subscriptions))

    # Parse entries first and batch-deduplicate URLs across the whole run (including deleted tombstones)
    parsed_per_sub: list[tuple[SourceSubscriptionRow, list[Any]]] = []
    candidate_urls: list[str] = []
    for sub, xml_text in fetched_feeds:
        if not xml_text:
            continue
        parsed_feed = feedparser.parse(xml_text)
        entries = list((getattr(parsed_feed, "entries", []) or [])[:20])
        parsed_per_sub.append((sub, entries))
        for entry in entries:
            link = str(getattr(entry, "link", "") or "").strip()
            if link and link not in existing_urls:
                candidate_urls.append(link)

    if candidate_urls:
        batch_existing = db.find_articles_by_urls(
            user_id, candidate_urls, include_deleted=True
        )
        existing_urls.update(batch_existing.keys())

    for sub, entries in parsed_per_sub:
        for entry in entries:
            link = str(getattr(entry, "link", "") or "").strip() or None
            title = str(getattr(entry, "title", "") or "").strip()
            if not title:
                continue
            title_key = (sub.lang, title.lower())
            if link:
                if link in existing_urls:
                    continue
                raw_l0_count += 1
                if link in seen_urls:
                    continue
                seen_urls.add(link)
            else:
                if title_key in existing_title_keys:
                    continue
                raw_l0_count += 1
                if title_key in seen_title_keys:
                    continue
            seen_title_keys.add(title_key)

            cluster_hint: str | None = None
            for tag in getattr(entry, "tags", []) or []:
                if isinstance(tag, dict) and tag.get("scheme") == "polyglot:cluster" and tag.get("term"):
                    raw_cid = str(tag["term"]).strip()
                    try:
                        cluster_hint = str(uuid.UUID(raw_cid))
                        break
                    except ValueError:
                        pass

            summary_html = str(getattr(entry, "summary", "") or "")
            content_blocks = getattr(entry, "content", []) or []
            raw_html = (
                str(content_blocks[0].get("value", ""))
                if content_blocks and isinstance(content_blocks[0], dict)
                else summary_html
            )
            paragraphs = _extract_paragraphs_from_html(
                raw_html,
                fallback_text=BeautifulSoup(summary_html, "lxml").get_text(" ", strip=True)
                or title,
            )
            enclosure_url = _extract_enclosure_url(entry)
            # Defer heavy Docling PDF extraction out of L0 loop until an item is promoted to L2 (M2)
            needs_pdf_clean = bool(
                link
                and (sub.source_type == "arxiv_api" or extract_arxiv_id(link))
                and (http_client is not None or docling_converter is not None or not cfg.is_offline_mode)
            )

            art_row = db.upsert_article(
                StudyArticleRow(
                    id=str(uuid.uuid4()),
                    user_id=user_id,
                    source_id=sub.id,
                    funnel_stage="L0_RAW",
                    ingest_origin="auto_feed",
                    lang=sub.lang,
                    domain=sub.domain,
                    title=title,
                    original_url=link,
                    is_pinned=False,
                    read_status="unread",
                    published_at=_parse_published_dt(entry),
                    expires_at=now_utc + timedelta(hours=auto_archive_hours),
                    created_at=now_utc,
                )
            )
            l0_items.append(
                RawIngestItem(
                    article=art_row,
                    subscription=sub,
                    paragraphs=paragraphs or [title],
                    audio_enclosure_url=enclosure_url if sub.source_type == "podcast_rss" else None,
                    inline_assets_by_para={},
                    has_local_pdf=False,
                    needs_pdf_clean=needs_pdf_clean,
                    cluster_hint=cluster_hint,
                )
            )

    # Same-event clustering across EN/JA/DE
    clusters = cluster_same_event_items(l0_items, db, user_id)

    # Rank items for L1 Pulse promotion (prefer clustered + English anchor + diverse domains)
    def _rank_key(item: RawIngestItem) -> tuple[int, int, int]:
        clustered_bonus = 1 if item.article.same_event_cluster_id else 0
        lang_score = {"en": 3, "ja": 2, "de": 2}.get(item.article.lang, 1)
        body_score = min(1000, sum(len(p) for p in item.paragraphs))
        return (clustered_bonus, lang_score, body_score)

    ranked_items = sorted(l0_items, key=_rank_key, reverse=True)
    l1_candidates = ranked_items[:daily_pulse_quota]
    l1_count = 0
    day_str = now_utc.strftime("%Y-%m-%d")
    for item in l1_candidates:
        pulse = await _synthesize_l1_pulse(item, llm=llm)
        l1_bundle = await annotate_article(
            article_id=item.article.id,
            title=item.article.title,
            paragraphs=item.paragraphs,
            lang=item.subscription.lang,
            domain=item.article.domain,
            publisher=item.subscription.name,
            published_at=item.article.published_at or now_utc,
            original_url=item.article.original_url,
            has_local_pdf=item.has_local_pdf,
            render_mode="PULSE_CARD",
            inline_assets_by_para=item.inline_assets_by_para,
            audio_track=None,
            db=db,
            user_id=user_id,
            llm=None,
            fsrs_engine=fsrs_engine,
            commute_compact=True,
            now=now_utc,
        )
        pulse_thesis = (pulse.thesis or "").strip() or l1_bundle.executivePulse.coreThesis
        pulse_chain = [c.strip() for c in pulse.causal_chain if c and c.strip()] or l1_bundle.executivePulse.causalChain
        l1_bundle = l1_bundle.model_copy(
            update={
                "executivePulse": ExecutivePulse(
                    coreThesis=pulse_thesis,
                    causalChain=pulse_chain,
                    knownConceptsFolded=l1_bundle.executivePulse.knownConceptsFolded,
                )
            }
        )
        l1_bundle = StudyBundle.model_validate(l1_bundle.model_dump(mode="json", by_alias=True))
        l1_bundle_key = build_bundle_json_key(user_id, item.article.id, date_str=day_str)
        r2.put_json(l1_bundle_key, l1_bundle.model_dump(mode="json", by_alias=True))

        item.article = db.update_article(
            item.article.id,
            user_id,
            {
                "funnel_stage": "L1_PULSE",
                "pulse_summary_zh": pulse.model_dump(mode="json"),
                "r2_bundle_key": l1_bundle_key,
            },
        )
        l1_count += 1

    # L2 promotion (up to l2_limit): Pass 1 picks 1 per cluster, Pass 2 fills remaining capacity
    l2_candidates: list[RawIngestItem] = []
    chosen_ids: set[str] = set()
    seen_clusters: set[str] = set()
    for item in l1_candidates:
        if len(l2_candidates) >= l2_limit:
            break
        cid = item.article.same_event_cluster_id
        if cid and cid in seen_clusters:
            continue
        if cid:
            seen_clusters.add(cid)
        l2_candidates.append(item)
        chosen_ids.add(item.article.id)

    if len(l2_candidates) < l2_limit:
        for item in l1_candidates:
            if len(l2_candidates) >= l2_limit:
                break
            if item.article.id in chosen_ids:
                continue
            l2_candidates.append(item)
            chosen_ids.add(item.article.id)

    l2_ids: list[str] = []
    transcribe_engine = transcribe or TranscribeProvider(settings=cfg)
    for item in l2_candidates:
        try:
            # Deferred heavy PDF / arXiv cleaning runs ONLY for the 3-5 promoted L2 candidates
            if item.needs_pdf_clean and item.article.original_url:
                try:
                    cleaned_doc, pdf_assets = await clean_pdf_document(
                        url=item.article.original_url,
                        title=item.article.title,
                        r2=r2,
                        user_id=user_id,
                        llm=llm,
                        settings=cfg,
                        docling_converter=docling_converter,
                        http_client=http_client,
                    )
                    if cleaned_doc.paragraphs:
                        item.paragraphs = cleaned_doc.paragraphs
                        item.inline_assets_by_para = pdf_assets
                        item.has_local_pdf = cleaned_doc.has_local_pdf
                except Exception as exc:
                    logger.warning("Deferred PDF clean failed for %s: %s", item.article.id, exc)

            siblings = clusters.get(item.article.same_event_cluster_id or "", [])
            res = await promote_item_to_l2(
                article=item.article,
                paragraphs=item.paragraphs,
                publisher=item.subscription.name,
                db=db,
                r2=r2,
                user_id=user_id,
                llm=llm,
                tts=tts,
                transcribe=transcribe_engine if item.subscription.source_type == "podcast_rss" else None,
                fsrs_engine=fsrs_engine,
                settings=cfg,
                inline_assets_by_para=item.inline_assets_by_para,
                has_local_pdf=item.has_local_pdf,
                cluster_siblings=siblings,
                podcast_audio_url=item.audio_enclosure_url,
                audio_fetcher=audio_fetcher,
                http_client=http_client,
                now=now_utc,
            )
            l2_ids.append(res.article.id)
        except Exception as exc:
            logger.error("L2 promotion failed for article %s (%s): %s", item.article.id, item.article.title, exc)
            continue

    l2_id_set = set(l2_ids)
    all_article_ids = l2_ids + [
        item.article.id for item in l1_candidates if item.article.id not in l2_id_set
    ]

    return RunIngestResponse(
        l0_count=raw_l0_count,
        l1_count=l1_count,
        l2_count=len(l2_ids),
        article_ids=all_article_ids,
    )


async def ingest_url(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    url: str,
    user_id: str = DEFAULT_USER_ID,
    domain: Domain | None = None,
    lang: BundleLang | None = None,
    title: str | None = None,
    is_pinned: bool = True,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    settings: WorkerSettings | None = None,
    docling_converter: Any | None = None,
    http_client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> ArticleBundleResponse:
    """Direct single-URL manual ingest (`manual_url`, pinned by default with expires_at=None)."""
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))

    resolved_domain: Domain = domain or ("ai" if extract_arxiv_id(url) else "finance")
    resolved_lang: BundleLang = lang or "en"
    resolved_title = (title or "").strip()
    paragraphs: list[str] = []
    inline_assets: dict[int, list[InlineAsset]] = {}
    has_pdf = False
    publisher = "Manual URL"

    if (
        (extract_arxiv_id(url) or url.lower().endswith(".pdf"))
        and (http_client is not None or docling_converter is not None or not cfg.is_offline_mode)
    ):
        try:
            cleaned, inline_assets = await clean_pdf_document(
                url=url,
                title=resolved_title or None,
                r2=r2,
                user_id=user_id,
                llm=llm,
                settings=cfg,
                docling_converter=docling_converter,
                http_client=http_client,
            )
            resolved_title = resolved_title or cleaned.title
            paragraphs = cleaned.paragraphs
            has_pdf = cleaned.has_local_pdf
            publisher = cleaned.publisher
        except Exception:
            pass

    if not paragraphs and (http_client is not None or not cfg.is_offline_mode):
        owns = http_client is None
        http = http_client or build_socks_safe_async_client(timeout=20.0)
        try:
            resp = await http.get(url)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "lxml")
                if not resolved_title and soup.title:
                    resolved_title = soup.title.get_text(" ", strip=True)
                paragraphs = _extract_paragraphs_from_html(resp.text)
        except Exception:
            pass
        finally:
            if owns:
                await http.aclose()

    if not resolved_title:
        resolved_title = url.rstrip("/").split("/")[-1] or "Imported URL Article"
    if not paragraphs:
        paragraphs = [
            f"While global policy conditions evolve rapidly, {resolved_title} highlights structural shifts across {resolved_domain} markets."
        ]

    expires_at = None if is_pinned else (now_utc + timedelta(hours=72))
    article = db.upsert_article(
        StudyArticleRow(
            id=str(uuid.uuid4()),
            user_id=user_id,
            funnel_stage="L1_PULSE",
            ingest_origin="manual_url",
            lang=resolved_lang,
            domain=resolved_domain,
            title=resolved_title,
            original_url=url,
            is_pinned=is_pinned,
            read_status="unread",
            published_at=now_utc,
            expires_at=expires_at,
            created_at=now_utc,
        )
    )
    return await promote_item_to_l2(
        article=article,
        paragraphs=paragraphs,
        publisher=publisher,
        db=db,
        r2=r2,
        user_id=user_id,
        llm=llm,
        tts=tts,
        fsrs_engine=fsrs_engine,
        settings=cfg,
        inline_assets_by_para=inline_assets,
        has_local_pdf=has_pdf,
        now=now_utc,
    )


async def ingest_bookmarklet(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    url: str,
    user_id: str = DEFAULT_USER_ID,
    title: str | None = None,
    content_text: str | None = None,
    domain: Domain | None = None,
    lang: BundleLang | None = None,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    settings: WorkerSettings | None = None,
    http_client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> ArticleBundleResponse:
    """Browser bookmarklet one-click clip (`ingest_origin='bookmarklet'`, `is_pinned=True`, `expires_at=None`)."""
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))

    resolved_domain: Domain = domain or "finance"
    resolved_lang: BundleLang = lang or "en"
    resolved_title = (title or "").strip()
    paragraphs: list[str] = []

    if content_text and content_text.strip():
        paragraphs = [
            re.sub(r"\s+", " ", blk).strip()
            for blk in re.split(r"\r?\n\s*\r?\n|\r?\n", content_text.strip())
            if blk.strip()
        ]
    elif url and (http_client is not None or not cfg.is_offline_mode):
        owns = http_client is None
        http = http_client or build_socks_safe_async_client(timeout=20.0)
        try:
            resp = await http.get(url)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "lxml")
                if not resolved_title and soup.title:
                    resolved_title = soup.title.get_text(" ", strip=True)
                paragraphs = _extract_paragraphs_from_html(resp.text)
        except Exception:
            pass
        finally:
            if owns:
                await http.aclose()

    if not resolved_title:
        resolved_title = "Bookmarked Clip"
    if not paragraphs:
        paragraphs = [
            f"While primary sources track structural developments, {resolved_title} outlines key {resolved_domain} dynamics."
        ]

    article = db.upsert_article(
        StudyArticleRow(
            id=str(uuid.uuid4()),
            user_id=user_id,
            funnel_stage="L1_PULSE",
            ingest_origin="bookmarklet",
            lang=resolved_lang,
            domain=resolved_domain,
            title=resolved_title,
            original_url=url,
            is_pinned=True,
            read_status="unread",
            published_at=now_utc,
            expires_at=None,
            created_at=now_utc,
        )
    )
    return await promote_item_to_l2(
        article=article,
        paragraphs=paragraphs,
        publisher="Bookmarklet Clip",
        db=db,
        r2=r2,
        user_id=user_id,
        llm=llm,
        tts=tts,
        fsrs_engine=fsrs_engine,
        settings=cfg,
        now=now_utc,
    )


async def ingest_pdf_bytes(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    pdf_bytes: bytes,
    filename: str = "document.pdf",
    user_id: str = DEFAULT_USER_ID,
    domain: Domain | None = None,
    title: str | None = None,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    settings: WorkerSettings | None = None,
    docling_converter: Any | None = None,
    now: datetime | None = None,
) -> ArticleBundleResponse:
    """Direct PDF upload ingest (`ingest_origin='manual_pdf'`, `is_pinned=True`, `expires_at=None`)."""
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))

    cleaned, inline_assets = await clean_pdf_document(
        pdf_bytes=pdf_bytes,
        filename=filename,
        title=title,
        r2=r2,
        user_id=user_id,
        llm=llm,
        settings=cfg,
        docling_converter=docling_converter,
    )

    article = db.upsert_article(
        StudyArticleRow(
            id=str(uuid.uuid4()),
            user_id=user_id,
            funnel_stage="L1_PULSE",
            ingest_origin="manual_pdf",
            lang="en",
            domain=domain or "ai",
            title=cleaned.title,
            original_url=cleaned.original_url,
            is_pinned=True,
            read_status="unread",
            published_at=cleaned.published_at,
            expires_at=None,
            created_at=now_utc,
        )
    )
    return await promote_item_to_l2(
        article=article,
        paragraphs=cleaned.paragraphs,
        publisher=cleaned.publisher,
        db=db,
        r2=r2,
        user_id=user_id,
        llm=llm,
        tts=tts,
        fsrs_engine=fsrs_engine,
        settings=cfg,
        inline_assets_by_para=inline_assets,
        has_local_pdf=True,
        now=now_utc,
    )


__all__ = [
    "DEFAULT_SOURCE_CATALOG",
    "RawIngestItem",
    "cluster_same_event_items",
    "ingest_bookmarklet",
    "ingest_pdf_bytes",
    "ingest_url",
    "promote_item_to_l2",
    "run_ingest_pipeline",
    "seed_default_subscriptions",
]
