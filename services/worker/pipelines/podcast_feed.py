"""Private-token Podcast RSS publisher (polyglot-podcast bucket) & R2 lifecycle guard (M2)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from html import escape as _xml_escape
from pathlib import Path
from typing import Any, Sequence

import httpx

from config import DEFAULT_USER_ID, WorkerSettings, get_settings
from db.supabase_client import DatabaseStore, normalize_utc_dt
from providers.storage_r2 import R2StorageBackend, S3R2Store
from schemas import StudyArticleRow

PODCAST_BUCKET = "polyglot-podcast"


@dataclass(frozen=True)
class PodcastPublishResult:
    feed_url: str
    feed_token: str
    item_count: int
    uploaded_keys: list[str]
    xml_path: str


def build_podcast_public_url(
    *,
    supabase_url: str | None,
    feed_token: str,
    offline_mode: bool = False,
) -> str:
    """Return unguessable public URL for podcast.xml inside polyglot-podcast bucket."""
    if offline_mode or not supabase_url:
        return f"http://127.0.0.1:8787/api/podcast/feeds/{feed_token}/podcast.xml"
    base = supabase_url.rstrip("/")
    return f"{base}/storage/v1/object/public/{PODCAST_BUCKET}/feeds/{feed_token}/podcast.xml"


def _format_itunes_duration(duration_sec: float | None) -> str:
    total = max(0, int(round(duration_sec or 0.0)))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def build_podcast_rss_xml(
    articles: Sequence[tuple[StudyArticleRow, int]],
    *,
    feed_base_url: str,
    channel_title: str = "语读 · 多语通勤电台",
    channel_description: str = "每日精选英/日/德一手情报与晨间多语播客，仅保留 72 小时动态杂志。",
    channel_link: str = "https://yudu.local",
) -> str:
    """Generate valid RSS 2.0 + iTunes XML for AntennaPod / Pocket Casts / Apple Podcasts."""
    base = feed_base_url.rstrip("/")
    now_rfc = format_datetime(datetime.now(timezone.utc))
    items_xml: list[str] = []

    for art, byte_len in articles:
        audio_url = f"{base}/audio/{art.id}.opus"
        pub_dt = normalize_utc_dt(art.published_at or art.created_at) or datetime.now(timezone.utc)
        pub_rfc = format_datetime(pub_dt)
        summary = ""
        if isinstance(art.pulse_summary_zh, dict):
            summary = str(art.pulse_summary_zh.get("thesis") or "")
        elif art.pulse_summary_zh is not None:
            summary = str(getattr(art.pulse_summary_zh, "thesis", "") or "")
        desc = summary or f"[{art.lang.upper()} · {art.domain}] {art.title}"
        dur = _format_itunes_duration(art.audio_duration_sec)

        items_xml.append(
            "    <item>\n"
            f"      <title>{_xml_escape(art.title)}</title>\n"
            f"      <guid isPermaLink=\"false\">yudu:{_xml_escape(art.id)}</guid>\n"
            f"      <pubDate>{_xml_escape(pub_rfc)}</pubDate>\n"
            f"      <description>{_xml_escape(desc)}</description>\n"
            f"      <enclosure url=\"{_xml_escape(audio_url)}\" length=\"{max(1, byte_len)}\" type=\"audio/ogg\" />\n"
            f"      <itunes:duration>{dur}</itunes:duration>\n"
            f"      <itunes:explicit>false</itunes:explicit>\n"
            "    </item>"
        )

    joined_items = "\n".join(items_xml)
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">\n'
        "  <channel>\n"
        f"    <title>{_xml_escape(channel_title)}</title>\n"
        f"    <link>{_xml_escape(channel_link)}</link>\n"
        f"    <description>{_xml_escape(channel_description)}</description>\n"
        "    <language>zh-cn</language>\n"
        f"    <lastBuildDate>{_xml_escape(now_rfc)}</lastBuildDate>\n"
        "    <itunes:author>语读 Polyglot Intel</itunes:author>\n"
        "    <itunes:explicit>false</itunes:explicit>\n"
        f"{joined_items}\n"
        "  </channel>\n"
        "</rss>\n"
    )


async def _upload_supabase_public_object(
    *,
    supabase_url: str,
    service_role_key: str,
    object_path: str,
    data: bytes,
    content_type: str,
    http_client: httpx.AsyncClient | None = None,
) -> None:
    url = f"{supabase_url.rstrip('/')}/storage/v1/object/{PODCAST_BUCKET}/{object_path.lstrip('/')}"
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Content-Type": content_type,
        "x-upsert": "true",
    }
    owns = http_client is None
    client = http_client or httpx.AsyncClient(timeout=30.0)
    try:
        resp = await client.post(url, content=data, headers=headers)
        resp.raise_for_status()
    finally:
        if owns:
            await client.aclose()


async def publish_podcast_feed(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    user_id: str = DEFAULT_USER_ID,
    settings: WorkerSettings | None = None,
    window_hours: int = 72,
    max_items: int = 20,
    http_client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> PodcastPublishResult:
    """Publish active 72h audio episodes & podcast.xml to polyglot-podcast under stable token path."""
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    cutoff = now_utc - timedelta(hours=max(1, int(window_hours)))

    routing_row = db.get_ai_routing_config(user_id)
    feed_token = str(routing_row.get("podcast_feed_token") or "").strip()
    if not feed_token:
        feed_token = db.rotate_podcast_feed_token(user_id)

    articles = db.list_articles(
        user_id,
        funnel_stages=("MORNING_DIGEST", "L2_BUNDLE"),
        limit=max_items * 2,
    )
    eligible: list[tuple[StudyArticleRow, bytes]] = []
    for art in articles:
        if not art.r2_audio_key:
            continue
        ts = normalize_utc_dt(art.published_at or art.created_at) or now_utc
        if not art.is_pinned and ts < cutoff:
            continue
        try:
            audio_bytes = r2.get_bytes(art.r2_audio_key)
        except FileNotFoundError:
            continue
        if not audio_bytes:
            continue
        eligible.append((art, audio_bytes))
        if len(eligible) >= max_items:
            break

    is_live_upload = (
        not cfg.is_offline_mode
        and bool(cfg.supabase_url)
        and bool(cfg.supabase_service_role_key)
    )
    feed_url = build_podcast_public_url(
        supabase_url=cfg.supabase_url,
        feed_token=feed_token,
        offline_mode=not is_live_upload,
    )
    feed_base_url = feed_url.rsplit("/podcast.xml", 1)[0]
    xml_str = build_podcast_rss_xml(
        [(art, len(blob)) for art, blob in eligible],
        feed_base_url=feed_base_url,
    )
    xml_bytes = xml_str.encode("utf-8")

    uploaded_keys: list[str] = []
    local_root = cfg.resolved_local_data_dir / PODCAST_BUCKET / "feeds" / feed_token
    local_audio_dir = local_root / "audio"
    local_audio_dir.mkdir(parents=True, exist_ok=True)
    local_xml_path = local_root / "podcast.xml"
    local_xml_path.write_bytes(xml_bytes)

    for art, blob in eligible:
        rel_audio = f"feeds/{feed_token}/audio/{art.id}.opus"
        (local_audio_dir / f"{art.id}.opus").write_bytes(blob)
        if is_live_upload:
            assert cfg.supabase_url and cfg.supabase_service_role_key
            await _upload_supabase_public_object(
                supabase_url=cfg.supabase_url,
                service_role_key=cfg.supabase_service_role_key,
                object_path=rel_audio,
                data=blob,
                content_type="audio/ogg",
                http_client=http_client,
            )
        uploaded_keys.append(rel_audio)

    rel_xml = f"feeds/{feed_token}/podcast.xml"
    if is_live_upload:
        assert cfg.supabase_url and cfg.supabase_service_role_key
        await _upload_supabase_public_object(
            supabase_url=cfg.supabase_url,
            service_role_key=cfg.supabase_service_role_key,
            object_path=rel_xml,
            data=xml_bytes,
            content_type="application/rss+xml; charset=utf-8",
            http_client=http_client,
        )
    uploaded_keys.append(rel_xml)

    return PodcastPublishResult(
        feed_url=feed_url,
        feed_token=feed_token,
        item_count=len(eligible),
        uploaded_keys=uploaded_keys,
        xml_path=str(local_xml_path),
    )


def configure_r2_abort_multipart_lifecycle(
    r2: R2StorageBackend,
    *,
    abort_days: int = 1,
) -> dict[str, Any]:
    """Configure 1-day AbortIncompleteMultipartUpload rule on Cloudflare R2 (best-effort)."""
    if not isinstance(r2, S3R2Store):
        return {
            "status": "skipped_local",
            "message": "LocalR2Store does not require multipart lifecycle cleanup.",
        }
    rule_cfg = {
        "Rules": [
            {
                "ID": "yudu-abort-incomplete-multipart-1d",
                "Status": "Enabled",
                "Filter": {"Prefix": ""},
                "AbortIncompleteMultipartUpload": {
                    "DaysAfterInitiation": max(1, int(abort_days))
                },
            }
        ]
    }
    try:
        r2._client.put_bucket_lifecycle_configuration(
            Bucket=r2.bucket,
            LifecycleConfiguration=rule_cfg,
        )
        return {
            "status": "configured",
            "bucket": r2.bucket,
            "abort_days": max(1, int(abort_days)),
        }
    except Exception as exc:
        return {
            "status": "manual_required",
            "bucket": r2.bucket,
            "error": str(exc)[:180],
            "guidance": (
                "Cloudflare R2 token lacks bucket-lifecycle write permission; in Cloudflare Dashboard -> "
                f"R2 -> {r2.bucket} -> Settings -> Object lifecycle rules, add a 1-day Abort incomplete multipart upload rule."
            ),
        }


__all__ = [
    "PODCAST_BUCKET",
    "PodcastPublishResult",
    "build_podcast_public_url",
    "build_podcast_rss_xml",
    "configure_r2_abort_multipart_lifecycle",
    "publish_podcast_feed",
]
