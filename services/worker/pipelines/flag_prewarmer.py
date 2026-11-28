"""Commute flag pre-warmer: 10s voice memo transcription + R2 cleanup + Blue/Gold dual-track drafts (F14)."""

from __future__ import annotations

import logging
from pathlib import Path
import re
import tempfile
from typing import Any
import uuid

from config import DEFAULT_USER_ID, WorkerSettings, get_settings

logger = logging.getLogger(__name__)
from db.supabase_client import DatabaseStore
from pipelines.sla_annotator import FALSE_FRIENDS_DE, FALSE_FRIENDS_JA
from providers.llm_base import LLMProvider
from providers.storage_r2 import R2StorageBackend, validate_r2_key
from providers.storage_sync import SYNC_SCHEME_PREFIX, StorageSyncMirror
from providers.transcribe_provider import TranscribeProvider
from schemas import (
    CommuteFlagRow,
    CoreLang,
    Domain,
    FalseFriendAlert,
    RunFlagPrewarmerResponse,
    StudyBundle,
    TrackAResponse,
    TrackBResponse,
)


def _detect_false_friends(text: str, lang: CoreLang) -> list[FalseFriendAlert]:
    alerts: list[FalseFriendAlert] = []
    if lang == "ja":
        for term, alert in FALSE_FRIENDS_JA.items():
            if term in text:
                alerts.append(alert)
    elif lang == "de":
        for term, alert in FALSE_FRIENDS_DE.items():
            if re.search(rf"\b{re.escape(term)}\b", text):
                alerts.append(alert)
    return alerts


def build_offline_track_a(
    *,
    selected_text: str,
    lang: CoreLang,
    question: str | None = None,
    transcript: str | None = None,
) -> TrackAResponse:
    """Deterministic Track A (written vs spoken register + syntax + false friends) offline fallback."""
    snippet = selected_text.strip() or "Selected passage"
    memo_hint = f"（关联语音备忘：{transcript.strip()}）" if transcript else ""
    q_hint = f"；追问聚焦：{question.strip()}" if question else ""

    if lang == "ja":
        spoken = f"カフェ風の口語なら「{snippet[:40]}って要するに市場が次の動きを織り込み始めたってことだよ」。"
    elif lang == "de":
        spoken = f"Im Café würde ein Analyst sagen: Im Grunde preist der Markt {snippet[:40]} bereits ein."
    else:
        spoken = (
            f"Over coffee, an analyst would put it plainly: "
            f"\"Basically, '{snippet[:60]}' means funding pressure is starting to bite risk assets.\""
        )

    alerts = _detect_false_friends(f"{snippet} {question or ''} {transcript or ''}", lang)
    seen_terms = {a.term for a in alerts}
    if lang == "ja":
        for core_term in ("検討", "手当て"):
            if core_term not in seen_terms and core_term in FALSE_FRIENDS_JA:
                alerts.append(FALSE_FRIENDS_JA[core_term])
                seen_terms.add(core_term)
    elif lang == "de":
        for core_term in ("Billion", "aktuell"):
            if core_term not in seen_terms and core_term in FALSE_FRIENDS_DE:
                alerts.append(FALSE_FRIENDS_DE[core_term])
                seen_terms.add(core_term)

    return TrackAResponse(
        syntax_notes=[
            f"句法骨架：提取核心主谓宾与让步/因果从句边界{memo_hint}{q_hint}。",
            f"高复用表达拆解：重点关注「{snippet[:48]}」在正式研报中的因果动词搭配。",
        ],
        written_text=snippet,
        spoken_text=spoken,
        false_friends=alerts,
    )


def build_offline_track_b(
    *,
    domain: Domain,
    selected_text: str,
    question: str | None = None,
    transcript: str | None = None,
    chip_type: str | None = None,
    context_text: str | None = None,
) -> TrackBResponse:
    """Deterministic Track B (causal dominoes + Steelman counter + hidden assumptions) offline fallback."""
    snippet = selected_text.strip() or context_text or "核心论断"
    focus = (question or transcript or chip_type or "传导机制与隐含假设").strip()

    return TrackBResponse(
        answer_markdown=(
            f"### 领域推演（{domain.upper()} · {focus}）\n\n"
            f"围绕原文锚点「{snippet[:90]}」：\n"
            "1. **一阶冲击**：流动性边际变化与政策预期重定价率先作用于短端定价锚。\n"
            "2. **二阶传导**：跨市场利差与融资成本上升挤压高久期资产或边缘供给产能。\n"
            "3. **反转条件**：若核心约束指标出现反向脉冲，该因果链将被迅速对冲抵消。"
        ),
        causal_points=[
            f"触发源：{snippet[:42]}",
            f"传导枢纽（{domain}）：成本/贴现率或政策博弈重定价",
            "终端结果：风险溢价与资源配置结构性再平衡",
        ],
        steelman_counter=(
            "最强反方（Steelman）：当前市场定价可能已充分计入该冲击，"
            "且政策当局具备充足的流动性缓冲或逆周期对冲工具，从而截断二阶负反馈。"
        ),
        assumptions=[
            "假设1：主导变量的冲击具有持续性而非一次性季节噪音。",
            "假设2：跨市场传导渠道在压力情景下不发生监管干预阻断。",
        ],
    )


def _extract_bundle_context(
    r2: R2StorageBackend,
    r2_bundle_key: str | None,
    paragraph_id: str,
    sentence_id: str | None,
) -> str:
    if not r2_bundle_key:
        return ""
    try:
        if not r2.exists(r2_bundle_key):
            return ""
        bundle = StudyBundle.model_validate(r2.get_json(r2_bundle_key))
        for para in bundle.paragraphs:
            if para.pid == paragraph_id:
                if sentence_id:
                    for sent in para.sentences:
                        if sent.sid == sentence_id:
                            return sent.rawText
                return " ".join(s.rawText for s in para.sentences)
    except Exception:
        return ""
    return ""


async def run_flag_prewarmer(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    user_id: str = DEFAULT_USER_ID,
    llm: LLMProvider | None = None,
    transcribe: TranscribeProvider | None = None,
    settings: WorkerSettings | None = None,
    sync_mirror: StorageSyncMirror | None = None,
    limit: int = 50,
    owner_run_id: str | None = None,
    claim_seconds: int = 180,
    max_attempts: int = 3,
) -> RunFlagPrewarmerResponse:
    """Atomically claim pending commute_flags, transcribe memos & purge staging, prewarm Blue/Gold cards."""
    cfg = settings or get_settings()
    run_id = owner_run_id or f"prewarmer-{uuid.uuid4().hex[:12]}"
    claimed_atomically = False
    claim_fn = getattr(db, "claim_pending_commute_flags", None)
    if callable(claim_fn):
        try:
            pending_flags: list[CommuteFlagRow] = claim_fn(
                user_id,
                run_id,
                limit=limit,
                claim_seconds=claim_seconds,
                max_attempts=max_attempts,
            )
            claimed_atomically = True
        except NotImplementedError:
            pending_flags = db.list_commute_flags(
                user_id, inbox_status="pending", limit=limit
            )
    else:
        pending_flags = db.list_commute_flags(
            user_id, inbox_status="pending", limit=limit
        )

    transcribe_engine = transcribe or TranscribeProvider(settings=cfg)
    mirror = sync_mirror or StorageSyncMirror(settings=cfg)
    scratch_dir = cfg.resolved_local_data_dir / "tmp"
    scratch_dir.mkdir(parents=True, exist_ok=True)

    processed_ids: list[str] = []

    for flag in pending_flags:
        try:
            transcript = flag.voice_memo_transcript
            next_memo_key: str | None = flag.voice_memo_r2_key

            if flag.voice_memo_r2_key:
                if flag.voice_memo_r2_key.startswith(SYNC_SCHEME_PREFIX):
                    sync_path, memo_bytes = await mirror.fetch_mobile_memo(
                        flag.voice_memo_r2_key, user_id=user_id
                    )
                    if memo_bytes:
                        suffix = Path(sync_path).suffix.lower()
                        if suffix not in {".opus", ".webm", ".m4a"}:
                            suffix = ".opus"
                        with tempfile.TemporaryDirectory(dir=scratch_dir) as tmp_str:
                            memo_path = Path(tmp_str) / f"{flag.id}{suffix}"
                            memo_path.write_bytes(memo_bytes)
                            tr_res = await transcribe_engine.transcribe_voice_memo(memo_path)
                            transcript = tr_res.text.strip() or transcript
                        await mirror.delete_paths([sync_path])
                    next_memo_key = None
                else:
                    valid_key = validate_r2_key(flag.voice_memo_r2_key)
                    if not valid_key.startswith(f"users/{user_id}/"):
                        raise PermissionError(
                            f"Cross-user voice memo R2 key rejected for user {user_id}: {valid_key!r}"
                        )
                    try:
                        memo_bytes = r2.get_bytes(valid_key)
                        with tempfile.TemporaryDirectory(dir=scratch_dir) as tmp_str:
                            memo_path = Path(tmp_str) / f"{flag.id}.opus"
                            memo_path.write_bytes(memo_bytes)
                            tr_res = await transcribe_engine.transcribe_voice_memo(memo_path)
                            transcript = tr_res.text.strip() or transcript
                        # Clean up R2 memo object only after successful transcription
                        r2.delete_object(valid_key)
                        next_memo_key = None
                    except FileNotFoundError:
                        next_memo_key = None

            article = db.get_article(flag.article_id, user_id)
            lang: CoreLang = (
                article.lang if article and article.lang in ("en", "ja", "de") else "en"
            )
            domain: Domain = article.domain if article else "finance"
            ctx_text = _extract_bundle_context(
                r2,
                article.r2_bundle_key if article else None,
                flag.paragraph_id,
                flag.sentence_id,
            )
            anchor_text = (flag.selected_text or "").strip() or ctx_text or (
                article.title if article else "Flagged segment"
            )

            blue_card: dict[str, Any] | None = None
            gold_card: dict[str, Any] | None = None

            if flag.track_hint in ("track_a_lang", "both"):
                track_a: TrackAResponse | None = None
                if llm is not None and llm.is_available():
                    prompt_a = (
                        f"Analyze Track A (written vs spoken register + syntax + false friends) for {lang}.\n"
                        f"Passage: {anchor_text}\n"
                        f"Context: {ctx_text}\n"
                        f"User voice memo: {transcript or 'none'}"
                    )
                    try:
                        track_a = await llm.generate_structured(prompt_a, TrackAResponse)
                    except Exception:
                        track_a = None
                if track_a is None:
                    track_a = build_offline_track_a(
                        selected_text=anchor_text,
                        lang=lang,
                        transcript=transcript,
                    )
                blue_card = track_a.model_dump(mode="json")

            if flag.track_hint in ("track_b_domain", "both"):
                track_b: TrackBResponse | None = None
                if llm is not None and llm.is_available():
                    prompt_b = (
                        f"Analyze Track B ({domain} causal transmission, Steelman counter, hidden assumptions).\n"
                        f"Passage: {anchor_text}\n"
                        f"Context: {ctx_text}\n"
                        f"User voice memo: {transcript or 'none'}"
                    )
                    try:
                        track_b = await llm.generate_structured(prompt_b, TrackBResponse)
                    except Exception:
                        track_b = None
                if track_b is None:
                    track_b = build_offline_track_b(
                        domain=domain,
                        selected_text=anchor_text,
                        transcript=transcript,
                        context_text=ctx_text,
                    )
                gold_card = track_b.model_dump(mode="json")

            db.update_commute_flag(
                flag.id,
                user_id,
                {
                    "voice_memo_r2_key": next_memo_key,
                    "voice_memo_transcript": transcript,
                    "prewarmed_blue_card": blue_card,
                    "prewarmed_gold_card": gold_card,
                    "inbox_status": "prewarmed",
                    "claimed_by": None,
                    "claim_expires_at": None,
                    "last_error": None,
                },
            )
            processed_ids.append(flag.id)
        except PermissionError as exc:
            # Preserve strict security rejection for cross-user key attempts
            if claimed_atomically:
                try:
                    db.update_commute_flag(
                        flag.id,
                        user_id,
                        {
                            "inbox_status": "pending",
                            "claimed_by": None,
                            "claim_expires_at": None,
                            "last_error": str(exc)[:240],
                        },
                    )
                except Exception:
                    pass
            raise
        except Exception as exc:
            logger.warning("Failed prewarming commute_flag %s: %s", flag.id, exc)
            next_attempt_count = (
                int(flag.attempt_count or 0)
                if claimed_atomically
                else int(flag.attempt_count or 0) + 1
            )
            try:
                db.update_commute_flag(
                    flag.id,
                    user_id,
                    {
                        "inbox_status": "failed",
                        "claimed_by": None,
                        "claim_expires_at": None,
                        "attempt_count": max(1, next_attempt_count),
                        "last_error": str(exc)[:240],
                    },
                )
            except Exception as upd_exc:
                logger.warning(
                    "Failed recording failed status for commute_flag %s: %s",
                    flag.id,
                    upd_exc,
                )

    return RunFlagPrewarmerResponse(
        processed_count=len(processed_ids),
        flag_ids=processed_ids,
    )


__all__ = [
    "build_offline_track_a",
    "build_offline_track_b",
    "run_flag_prewarmer",
]
