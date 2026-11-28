"""Daily adaptive study planner generating 10m / 20m / 45m cognitive sessions (M3)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from config import DEFAULT_USER_ID
from db.supabase_client import DatabaseStore, normalize_utc_dt
from pipelines.fsrs_engine import FSRS6Engine
from providers.llm_base import LLMProvider
from schemas import DailyStudyPlanRow, StudyPlanMode

MODE_BUDGETS: dict[StudyPlanMode, dict[str, Any]] = {
    "COMMUTE_10M": {
        "label_zh": "10分通勤",
        "target_minutes": 10,
        "max_l2_articles": 0,
        "include_morning_digest": True,
        "max_review_cards": 8,
        "include_inbox_triage": False,
    },
    "FOCUS_20M": {
        "label_zh": "20分精读",
        "target_minutes": 20,
        "max_l2_articles": 1,
        "include_morning_digest": True,
        "max_review_cards": 15,
        "include_inbox_triage": True,
    },
    "DEEP_45M": {
        "label_zh": "45分深研",
        "target_minutes": 45,
        "max_l2_articles": 2,
        "include_morning_digest": True,
        "max_review_cards": 30,
        "include_inbox_triage": True,
    },
}


async def generate_daily_study_plan(
    db: DatabaseStore,
    *,
    user_id: str = DEFAULT_USER_ID,
    mode: StudyPlanMode = "FOCUS_20M",
    llm: LLMProvider | None = None,
    fsrs_engine: FSRS6Engine | None = None,
    now: datetime | None = None,
) -> DailyStudyPlanRow:
    """Build and persist an actionable daily study plan for COMMUTE_10M / FOCUS_20M / DEEP_45M."""
    del llm  # Deterministic & instant planner backed by real FSRS + active articles
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    plan_date = now_utc.strftime("%Y-%m-%d")
    cfg = MODE_BUDGETS[mode]
    engine = fsrs_engine or FSRS6Engine()

    articles = db.list_articles(user_id, limit=40)
    morning_digest = next(
        (a for a in articles if a.funnel_stage == "MORNING_DIGEST"), None
    )
    l2_unread = [
        a
        for a in articles
        if a.funnel_stage == "L2_BUNDLE" and a.read_status in ("unread", "in_progress")
    ]
    if not l2_unread:
        l2_unread = [a for a in articles if a.funnel_stage == "L2_BUNDLE"]
    l1_pulses = [a for a in articles if a.funnel_stage == "L1_PULSE"][:3]

    lexical = db.list_lexical_entries(user_id)
    queue_info = engine.build_anti_avalanche_queue(
        lexical, now=now_utc, max_daily_reviews=int(cfg["max_review_cards"])
    )
    pending_flags = db.list_commute_flags(user_id, inbox_status="prewarmed", limit=10)
    if not pending_flags:
        pending_flags = db.list_commute_flags(user_id, inbox_status="pending", limit=10)

    blocks: list[dict[str, Any]] = []
    if cfg["include_morning_digest"] and morning_digest is not None:
        blocks.append(
            {
                "kind": "morning_digest",
                "title": morning_digest.title,
                "article_id": morning_digest.id,
                "est_minutes": 4,
                "reason_zh": "晨间受控复习播客，热身今日高频词与昨日遗忘点。",
            }
        )

    for art in l2_unread[: int(cfg["max_l2_articles"])]:
        blocks.append(
            {
                "kind": "deep_read",
                "title": art.title,
                "article_id": art.id,
                "lang": art.lang,
                "domain": art.domain,
                "est_minutes": 10 if mode == "FOCUS_20M" else 14,
                "reason_zh": f"精选 {art.lang.upper()}·{art.domain} 一手精读，含读前热身与 60 秒巩固。",
            }
        )

    due_queue = queue_info["queue"]
    if due_queue:
        blocks.append(
            {
                "kind": "fsrs_review",
                "title": f"精准复习 {len(due_queue)} 张到期词卡",
                "count": len(due_queue),
                "saveable_backlog": len(queue_info["saveable_backlog"]),
                "leech_rehab": len(queue_info["leech_rehab"]),
                "lemmas": [r.lemma for r in due_queue[:10]],
                "est_minutes": max(2, min(8, len(due_queue) // 3 + 1)),
                "reason_zh": "按四层防雪崩队列优先抢救 R=0.65–0.85 的临界记忆。",
            }
        )

    if cfg["include_inbox_triage"] and pending_flags:
        blocks.append(
            {
                "kind": "inbox_triage",
                "title": f"处理 {len(pending_flags)} 条通勤收藏标记",
                "count": len(pending_flags),
                "flag_ids": [f.id for f in pending_flags[:5]],
                "est_minutes": 3 if mode == "FOCUS_20M" else 6,
                "reason_zh": "已预热的语言/专业双轨解析待你一键沉淀进笔记本。",
            }
        )

    if mode == "COMMUTE_10M" and l1_pulses:
        blocks.append(
            {
                "kind": "pulse_scan",
                "title": f"速览 {len(l1_pulses)} 条中文脉冲卡片",
                "article_ids": [p.id for p in l1_pulses],
                "est_minutes": 3,
                "reason_zh": "快速捕捉全球政经与 AI 增量变化，决定晚间是否深读。",
            }
        )

    plan_json = {
        "mode": mode,
        "label_zh": cfg["label_zh"],
        "target_minutes": cfg["target_minutes"],
        "blocks": blocks,
        "stats": {
            "due_total": len(due_queue),
            "leech_rehab_count": len(queue_info["leech_rehab"]),
            "l2_available": len(l2_unread),
            "pending_flags": len(pending_flags),
        },
    }
    row = DailyStudyPlanRow(
        user_id=user_id,
        plan_date=plan_date,
        mode=mode,
        plan_json=plan_json,
        ai_meta={"generator": "deterministic_planner", "generated_at": now_utc.isoformat()},
        updated_at=now_utc,
    )
    return db.upsert_daily_study_plan(row)


__all__ = ["MODE_BUDGETS", "generate_daily_study_plan"]
