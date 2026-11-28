"""Weekly error-tag profiler (n >= 10 threshold) with reversible parameter advisory (M3)."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from typing import Any, Literal

from config import DEFAULT_USER_ID, UserCognitiveProfile
from db.supabase_client import DatabaseStore
from schemas import ErrorCategoryTag, ErrorProfileAdvisoryResponse

MIN_ERROR_SAMPLE_THRESHOLD = 10

_ADVISORY_MAP: dict[ErrorCategoryTag, tuple[str, dict[str, Any]]] = {
    "morphology": (
        "近期遗忘集中在「词形/变位」：建议启用更强词根拆解提示，并将英语每千词脚手架微调 +1。",
        {"target_budget_delta": 1, "emphasis": "morphology"},
    ),
    "synonym_nuance": (
        "近期遗忘集中在「近义微差」：建议在词汇卡片中优先展示反例与语域对比，增加自推词比例。",
        {"target_budget_delta": 0, "emphasis": "synonym_nuance"},
    ),
    "syntax_structure": (
        "近期遗忘集中在「句法结构」：建议阅读长难句时默认强化主谓宾透视与框架动词连线提示。",
        {"target_budget_delta": 0, "emphasis": "syntax_structure"},
    ),
}


def build_error_profile_advisory(
    db: DatabaseStore,
    *,
    user_id: str = DEFAULT_USER_ID,
    min_sample_threshold: int = MIN_ERROR_SAMPLE_THRESHOLD,
) -> ErrorProfileAdvisoryResponse:
    """Analyze error_category_tag distribution; only emit advisory once n >= 10."""
    entries = db.list_lexical_entries(user_id)
    counts: Counter[str] = Counter()
    for row in entries:
        tag = (row.error_category_tag or "").strip()
        if tag in _ADVISORY_MAP:
            counts[tag] += 1

    sample_size = sum(counts.values())
    profile = db.get_user_profile(user_id)
    applied_flag = bool(
        profile and isinstance(profile.byok_settings, dict) and profile.byok_settings.get("error_profile_applied")
    )

    if sample_size < min_sample_threshold:
        return ErrorProfileAdvisoryResponse(
            eligible=False,
            sample_size=sample_size,
            min_sample_threshold=min_sample_threshold,
            dominant_category=None,
            category_counts=dict(counts),
            suggestion_zh=None,
            proposed_delta={},
            applied=applied_flag,
        )

    dominant_str, _ = counts.most_common(1)[0]
    dominant: ErrorCategoryTag = dominant_str  # type: ignore[assignment]
    suggestion_zh, proposed_delta = _ADVISORY_MAP[dominant]

    return ErrorProfileAdvisoryResponse(
        eligible=True,
        sample_size=sample_size,
        min_sample_threshold=min_sample_threshold,
        dominant_category=dominant,
        category_counts=dict(counts),
        suggestion_zh=suggestion_zh,
        proposed_delta=dict(proposed_delta),
        applied=applied_flag,
    )


def apply_error_profile_recommendation(
    db: DatabaseStore,
    *,
    user_id: str = DEFAULT_USER_ID,
    action: Literal["accept", "revert"] = "accept",
) -> dict[str, Any]:
    """Apply or revert weekly error-profiler recommendation with explicit backup."""
    profile = db.get_user_profile(user_id)
    if profile is None:
        profile = db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))

    lang_profile = dict(profile.lang_profile)
    byok = dict(profile.byok_settings or {})

    if action == "revert":
        backup = byok.pop("error_profile_backup", None)
        if isinstance(backup, dict) and "en_budget" in backup:
            en = dict(lang_profile.get("en", {}))
            en["target_budget_per_1k"] = int(backup["en_budget"])
            lang_profile["en"] = en
        byok.pop("error_profile_applied", None)
        byok.pop("error_profile_emphasis", None)
        db.upsert_user_profile(
            profile.model_copy(
                update={
                    "lang_profile": lang_profile,
                    "byok_settings": byok,
                    "updated_at": datetime.now(timezone.utc),
                }
            )
        )
        return {"action": "revert", "reverted": True, "lang_profile": lang_profile}

    advisory = build_error_profile_advisory(db, user_id=user_id)
    if not advisory.eligible or not advisory.dominant_category:
        return {
            "action": "accept",
            "applied": False,
            "reason": f"Sample size {advisory.sample_size} < {advisory.min_sample_threshold}",
        }

    en = dict(lang_profile.get("en", {}))
    current_budget = int(en.get("target_budget_per_1k", 10))
    if "error_profile_backup" not in byok:
        byok["error_profile_backup"] = {"en_budget": current_budget}
    delta = int(advisory.proposed_delta.get("target_budget_delta", 0))
    en["target_budget_per_1k"] = max(8, min(12, current_budget + delta))
    lang_profile["en"] = en
    byok["error_profile_applied"] = True
    byok["error_profile_emphasis"] = advisory.dominant_category

    db.upsert_user_profile(
        profile.model_copy(
            update={
                "lang_profile": lang_profile,
                "byok_settings": byok,
                "updated_at": datetime.now(timezone.utc),
            }
        )
    )
    return {
        "action": "accept",
        "applied": True,
        "dominant_category": advisory.dominant_category,
        "lang_profile": lang_profile,
    }


__all__ = [
    "MIN_ERROR_SAMPLE_THRESHOLD",
    "apply_error_profile_recommendation",
    "build_error_profile_advisory",
]
