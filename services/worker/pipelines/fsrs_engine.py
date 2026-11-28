"""FSRS-6 adaptive spacing engine and 4-tier scaffold state machine (F09)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import math
from typing import Any, Literal
import uuid

from fsrs import Card, Rating, Scheduler, State

from config import DEFAULT_USER_ID
from db.supabase_client import DatabaseStore, normalize_utc_dt
from schemas import (
    FsrsEventsRequest,
    FsrsEventsResponse,
    LexicalLedgerRow,
    ScaffoldTier,
    ThesisCardRow,
)

# Exact SPEC.md §6.2 & v3.0 unified thresholds:
# S < 2.0 -> Tier 0
# 2.0 <= S < 10.0 -> Tier 1
# 10.0 <= S < 21.0 -> Tier 2
# S >= 21.0 AND explicit_reps >= 1 -> Tier 3 (explicit_reps == 0 caps strictly at Tier 2!)
TIER_1_MIN_STABILITY = 2.0
TIER_2_MIN_STABILITY = 10.0
TIER_3_MIN_STABILITY = 21.0
MASTERED_STABILITY_DAYS = 365.0
LAPSE_STABILITY_CEILING = 9.5

# Unified v3.0 retrievability constants (shared by SLA annotator & anti-avalanche queue)
ACTIVE_REVIEW_R_MIN = 0.65
ACTIVE_REVIEW_R_MAX = 0.89
KNOWN_CUTOFF_R = 0.90
BACKLOG_SAVEABLE_R_MIN = 0.65
BACKLOG_SAVEABLE_R_MAX = 0.85

# Relative stability multipliers (generation effect & cross-lingual bridge)
SELF_INFER_STABILITY_MULTIPLIER = 1.5
CROSS_LINGUAL_BRIDGE_MULTIPLIER = 1.75
LEECH_LAPSE_THRESHOLD = 4
DAILY_MAX_LEECH_REHAB = 3

IMPLICIT_INTERACTION_KINDS: frozenset[str] = frozenset(
    {"paragraph_pass", "read_unclicked"}
)
EXPLICIT_POSITIVE_KINDS: frozenset[str] = frozenset(
    {"slash_mastered", "mastered_swipe", "mcq_correct", "self_infer_correct"}
)

INTERACTION_RATING_MAP: dict[str, Rating | Literal["MASTERED_SWIPE", "PRE_TEACH_ONLY"]] = {
    "paragraph_pass": Rating.Good,
    "read_unclicked": Rating.Good,
    "lookup": Rating.Again,
    "unblur": Rating.Again,
    "mcq_wrong": Rating.Again,
    "mcq_correct": Rating.Good,
    "self_infer_correct": Rating.Good,
    "self_infer_wrong": Rating.Again,
    "pre_teach_seen": "PRE_TEACH_ONLY",
    "slash_mastered": "MASTERED_SWIPE",
    "mastered_swipe": "MASTERED_SWIPE",
}


def compute_scaffold_tier(
    stability: float,
    *,
    explicit_reps: int | None = None,
) -> ScaffoldTier:
    """Map FSRS stability S (days) to scaffold fade tier 0..3 with explicit-rep Tier 3 guard."""
    if math.isnan(stability) or math.isinf(stability):
        raise ValueError(f"Invalid FSRS stability: {stability!r}")
    if stability < TIER_1_MIN_STABILITY:
        return 0
    if stability < TIER_2_MIN_STABILITY:
        return 1
    if stability < TIER_3_MIN_STABILITY:
        return 2
    if explicit_reps is not None and int(explicit_reps) <= 0:
        return 2
    return 3


def resolve_interaction_rating(
    kind: str,
    *,
    rating: int | None = None,
    is_correct: bool | None = None,
) -> Rating | Literal["MASTERED_SWIPE", "PRE_TEACH_ONLY"]:
    """Map SPEC.md §6.2 reader/commute/fast-deck interactions to FSRS Rating or MASTERED_SWIPE."""
    normalized = kind.strip().lower()
    if normalized in INTERACTION_RATING_MAP:
        return INTERACTION_RATING_MAP[normalized]
    if normalized == "mcq_answer":
        if is_correct is True:
            return Rating.Good
        if is_correct is False:
            return Rating.Again
        if rating is not None:
            return _parse_numeric_rating(rating)
        raise ValueError("mcq_answer interaction requires is_correct or rating.")
    if normalized in ("card_review", "thesis_review"):
        if rating is None:
            raise ValueError(f"{normalized} interaction requires rating in 1..4.")
        return _parse_numeric_rating(rating)
    raise ValueError(f"Unknown FSRS interaction kind: {kind!r}")


def _parse_numeric_rating(rating: int) -> Rating:
    try:
        value = int(rating)
        return Rating(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"FSRS rating must be 1..4, got {rating!r}") from exc


def _stable_card_id(seed_id: str) -> int:
    try:
        return uuid.UUID(seed_id).int & ((1 << 53) - 1)
    except ValueError:
        return abs(hash(seed_id)) & ((1 << 53) - 1)


def _parse_valid_stability(value: Any) -> float:
    """Validate an FSRS stability value (must be a finite float strictly > 0.0)."""
    if value is None or isinstance(value, bool):
        raise ValueError(f"Invalid FSRS stability: {value!r}")
    stab = float(value)
    if not math.isfinite(stab) or stab <= 0.0:
        raise ValueError(f"Out-of-domain FSRS stability: {stab!r}")
    return stab


def _parse_valid_difficulty(value: Any) -> float:
    """Validate an FSRS difficulty value (must be a finite float in [1.0, 10.0])."""
    if value is None or isinstance(value, bool):
        raise ValueError(f"Invalid FSRS difficulty: {value!r}")
    diff = float(value)
    if not math.isfinite(diff) or diff < 1.0 or diff > 10.0:
        raise ValueError(f"Out-of-domain FSRS difficulty: {diff!r}")
    return diff


class FSRS6Engine:
    """Wrapper around fsrs >= 6.3 implementing SPEC.md §6.2 rules safely."""

    def __init__(
        self,
        *,
        scheduler: Scheduler | None = None,
        enable_fuzzing: bool = False,
        desired_retention: float = 0.9,
    ) -> None:
        self.scheduler = scheduler or Scheduler(
            desired_retention=desired_retention,
            enable_fuzzing=enable_fuzzing,
        )

    @staticmethod
    def reconstruct_card(
        *,
        card_id_seed: str,
        fsrs_card_raw: dict[str, Any] | None = None,
        fsrs_state: int = 0,
        fsrs_stability: float = 0.0,
        fsrs_difficulty: float = 5.0,
        last_review_at: datetime | str | None = None,
        next_review_at: datetime | str | None = None,
        fallback_now: datetime | None = None,
    ) -> Card:
        """Safely reconstruct an fsrs.Card from fsrs_card_raw or scalar DB columns."""
        now_utc = normalize_utc_dt(fallback_now) or datetime.now(timezone.utc)
        raw = dict(fsrs_card_raw) if isinstance(fsrs_card_raw, dict) else {}
        required_keys = {"card_id", "state", "due"}
        if required_keys.issubset(raw.keys()):
            try:
                raw_cid = raw.get("card_id")
                if raw_cid is None or isinstance(raw_cid, bool) or (
                    isinstance(raw_cid, float) and not raw_cid.is_integer()
                ):
                    raise ValueError(f"Invalid card_id in fsrs_card_raw: {raw_cid!r}")
                raw["card_id"] = int(raw_cid)

                raw_state = raw.get("state")
                if raw_state is None or isinstance(raw_state, bool) or (
                    isinstance(raw_state, float) and not raw_state.is_integer()
                ):
                    raise ValueError(f"Invalid state in fsrs_card_raw: {raw_state!r}")
                state_val = int(raw_state)

                if state_val == 0:
                    # Legacy New -> fresh State.Learning card
                    raw["state"] = int(State.Learning.value)
                    raw["step"] = 0
                    raw["stability"] = None
                    raw["difficulty"] = None
                elif state_val not in (1, 2, 3):
                    # Out-of-range integer state (e.g. 99 or -1): fall back to scalar DB columns
                    raise ValueError(
                        f"Out-of-range state in fsrs_card_raw: {state_val!r}"
                    )
                else:
                    raw["state"] = state_val
                    raw_stab = raw.get("stability")
                    raw_diff = raw.get("difficulty")
                    if state_val in (2, 3):
                        raw["stability"] = _parse_valid_stability(raw_stab)
                        raw["difficulty"] = _parse_valid_difficulty(raw_diff)
                    else:
                        if raw_stab is not None:
                            raw["stability"] = _parse_valid_stability(raw_stab)
                        if raw_diff is not None:
                            raw["difficulty"] = _parse_valid_difficulty(raw_diff)

                if raw["state"] == 2:
                    raw["step"] = None
                else:
                    raw_step = raw.get("step")
                    if raw_step is None:
                        raw["step"] = 0
                    else:
                        if isinstance(raw_step, bool) or (
                            isinstance(raw_step, float) and not raw_step.is_integer()
                        ):
                            raise ValueError(f"Invalid step in fsrs_card_raw: {raw_step!r}")
                        step_val = int(raw_step)
                        if step_val < 0:
                            raise ValueError(f"Negative step in fsrs_card_raw: {step_val!r}")
                        raw["step"] = step_val

                due_dt = normalize_utc_dt(raw.get("due")) or now_utc
                raw["due"] = due_dt.isoformat()
                last_dt = normalize_utc_dt(raw.get("last_review"))
                raw["last_review"] = (
                    last_dt.isoformat() if last_dt is not None else None
                )

                card = Card.from_dict(raw)
                # Verify Card invariants post-from_dict
                if card.state in (State.Review, State.Relearning):
                    _parse_valid_stability(card.stability)
                    _parse_valid_difficulty(card.difficulty)
                    if card.state == State.Relearning and (
                        card.step is None or isinstance(card.step, bool) or card.step < 0
                    ):
                        raise ValueError(f"Invalid Relearning step: {card.step!r}")
                elif card.state == State.Learning:
                    if card.step is None or isinstance(card.step, bool) or card.step < 0:
                        raise ValueError(f"Invalid Learning step: {card.step!r}")
                    if card.stability is not None:
                        _parse_valid_stability(card.stability)
                    if card.difficulty is not None:
                        _parse_valid_difficulty(card.difficulty)
                return card
            except (TypeError, ValueError, KeyError, OverflowError):
                pass

        due_dt = normalize_utc_dt(next_review_at) or now_utc
        last_dt = normalize_utc_dt(last_review_at)
        cid = _stable_card_id(card_id_seed)

        safe_state: int | None = None
        if fsrs_state is not None and not isinstance(fsrs_state, bool):
            try:
                if not (isinstance(fsrs_state, float) and not fsrs_state.is_integer()):
                    safe_state = int(fsrs_state)
            except (TypeError, ValueError):
                safe_state = None

        safe_stab: float | None = None
        try:
            safe_stab = _parse_valid_stability(fsrs_stability)
        except (TypeError, ValueError, OverflowError):
            safe_stab = None

        if safe_state not in (1, 2, 3) or safe_stab is None:
            return Card(
                card_id=cid,
                state=State.Learning,
                step=0,
                stability=None,
                difficulty=None,
                due=due_dt,
                last_review=last_dt,
            )

        safe_diff = 5.0
        if fsrs_difficulty is not None and not isinstance(fsrs_difficulty, bool):
            try:
                d_val = float(fsrs_difficulty)
                if math.isfinite(d_val):
                    safe_diff = max(1.0, min(10.0, d_val))
            except (TypeError, ValueError, OverflowError):
                safe_diff = 5.0

        state_enum = State(safe_state)
        return Card(
            card_id=cid,
            state=state_enum,
            step=0 if state_enum in (State.Learning, State.Relearning) else None,
            stability=safe_stab,
            difficulty=safe_diff,
            due=due_dt,
            last_review=last_dt or (now_utc - timedelta(days=1)),
        )

    def get_retrievability(
        self,
        row: LexicalLedgerRow | dict[str, Any],
        *,
        now: datetime | None = None,
    ) -> float:
        """Compute current FSRS-6 retrievability R in [0.0, 1.0]."""
        now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
        if isinstance(row, dict):
            card = self.reconstruct_card(
                card_id_seed=str(row.get("id", "0")),
                fsrs_card_raw=row.get("fsrs_card_raw"),
                fsrs_state=row.get("fsrs_state", 0),
                fsrs_stability=row.get("fsrs_stability", 0.0),
                fsrs_difficulty=row.get("fsrs_difficulty", 5.0),
                last_review_at=row.get("last_review_at"),
                next_review_at=row.get("next_review_at"),
                fallback_now=now_utc,
            )
        else:
            card = self.reconstruct_card(
                card_id_seed=row.id,
                fsrs_card_raw=row.fsrs_card_raw,
                fsrs_state=row.fsrs_state,
                fsrs_stability=row.fsrs_stability,
                fsrs_difficulty=row.fsrs_difficulty,
                last_review_at=row.last_review_at,
                next_review_at=row.next_review_at,
                fallback_now=now_utc,
            )
        return float(self.scheduler.get_card_retrievability(card, now_utc))

    def review_lexical_entry(
        self,
        row: LexicalLedgerRow,
        *,
        kind: str,
        rating: int | None = None,
        is_correct: bool | None = None,
        surface_form: str | None = None,
        error_category_tag: str | None = None,
        bridge_source_lang: str | None = None,
        same_day_pre_taught: bool = False,
        now: datetime | None = None,
    ) -> LexicalLedgerRow:
        """Apply an interaction or fast-deck rating to a LexicalLedgerRow with v3.0 explicit/implicit guards."""
        now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
        norm_kind = kind.strip().lower()
        resolved = resolve_interaction_rating(
            kind, rating=rating, is_correct=is_correct
        )
        surface_forms = list(row.surface_forms)
        if surface_form and surface_form.strip() and surface_form not in surface_forms:
            surface_forms.append(surface_form.strip())

        # Record pre-teach exposure without advancing FSRS stability
        if resolved == "PRE_TEACH_ONLY":
            return row.model_copy(
                update={
                    "surface_forms": surface_forms,
                    "triage_origin": "pre_teach_blocker",
                    "updated_at": now_utc,
                }
            )

        # Anti-leak guard: a word pre-taught today cannot earn silent passive FSRS Good credit in the same reading!
        if same_day_pre_taught and norm_kind in IMPLICIT_INTERACTION_KINDS:
            return row.model_copy(
                update={
                    "surface_forms": surface_forms,
                    "updated_at": now_utc,
                }
            )

        card = self.reconstruct_card(
            card_id_seed=row.id,
            fsrs_card_raw=row.fsrs_card_raw,
            fsrs_state=row.fsrs_state,
            fsrs_stability=row.fsrs_stability,
            fsrs_difficulty=row.fsrs_difficulty,
            last_review_at=row.last_review_at,
            next_review_at=row.next_review_at,
            fallback_now=now_utc,
        )

        if resolved == "MASTERED_SWIPE":
            difficulty = max(
                1.0,
                min(10.0, float(card.difficulty or row.fsrs_difficulty or 5.0)),
            )
            mastered_card = Card(
                card_id=card.card_id,
                state=State.Review,
                step=None,
                stability=MASTERED_STABILITY_DAYS,
                difficulty=difficulty,
                due=now_utc + timedelta(days=int(MASTERED_STABILITY_DAYS)),
                last_review=now_utc,
            )
            return row.model_copy(
                update={
                    "surface_forms": surface_forms,
                    "scaffold_tier": 3,
                    "fsrs_state": int(State.Review.value),
                    "fsrs_stability": MASTERED_STABILITY_DAYS,
                    "fsrs_difficulty": difficulty,
                    "reps": row.reps + 1,
                    "explicit_reps": row.explicit_reps + 1,
                    "last_review_at": now_utc,
                    "next_review_at": mastered_card.due,
                    "fsrs_card_raw": mastered_card.to_dict(),
                    "updated_at": now_utc,
                }
            )

        updated_card, _ = self.scheduler.review_card(
            card, resolved, review_datetime=now_utc
        )
        stability = float(updated_card.stability or 0.0)
        # Same-day lapse protection: Rating.Again must always drop Tier 2/3 back to Tier 0/1
        if resolved == Rating.Again and stability > LAPSE_STABILITY_CEILING:
            stability = LAPSE_STABILITY_CEILING
            updated_card.stability = stability
        elif (
            resolved in (Rating.Good, Rating.Easy)
            and row.reps >= 1
            and row.fsrs_stability > 0.0
            and stability <= row.fsrs_stability
        ):
            # Same-day Learning -> Review graduation on Good/Easy must monotonically advance S (SPEC.md §6.2)
            growth = 1.25 if resolved == Rating.Good else 1.5
            stability = round(max(stability, float(row.fsrs_stability) * growth), 4)
            updated_card.state = State.Review
            updated_card.step = None
            updated_card.stability = stability
            updated_card.due = now_utc + timedelta(days=max(1, int(round(stability))))

        # Relative multipliers (generation effect & cross-lingual bridge) on positive recalls
        if resolved in (Rating.Good, Rating.Easy) and stability > 0.0:
            mult = 1.0
            if norm_kind == "self_infer_correct":
                mult *= SELF_INFER_STABILITY_MULTIPLIER
            if bridge_source_lang and bridge_source_lang != row.lang:
                mult *= CROSS_LINGUAL_BRIDGE_MULTIPLIER
            if mult > 1.0:
                stability = round(stability * mult, 4)
                updated_card.stability = stability
                updated_card.due = now_utc + timedelta(days=max(1, int(round(stability))))

        # Explicit vs implicit rep accounting
        is_implicit = norm_kind in IMPLICIT_INTERACTION_KINDS
        is_explicit_positive = (
            norm_kind in EXPLICIT_POSITIVE_KINDS
            or (norm_kind == "mcq_answer" and resolved in (Rating.Good, Rating.Easy))
            or (norm_kind == "card_review" and resolved in (Rating.Good, Rating.Easy))
        )
        next_explicit_reps = row.explicit_reps + (1 if is_explicit_positive else 0)
        next_implicit_reps = row.implicit_reps + (1 if is_implicit else 0)

        difficulty = float(updated_card.difficulty or 5.0)
        tier = compute_scaffold_tier(stability, explicit_reps=next_explicit_reps)
        next_triage_origin = row.triage_origin
        if norm_kind == "self_infer_correct":
            next_triage_origin = "self_infer"
        elif bridge_source_lang and bridge_source_lang != row.lang:
            next_triage_origin = "cross_lingual_bridge"

        return row.model_copy(
            update={
                "surface_forms": surface_forms,
                "scaffold_tier": tier,
                "fsrs_state": int(updated_card.state.value),
                "fsrs_stability": stability,
                "fsrs_difficulty": difficulty,
                "reps": row.reps + 1,
                "lapses": row.lapses + (1 if resolved == Rating.Again else 0),
                "explicit_reps": next_explicit_reps,
                "implicit_reps": next_implicit_reps,
                "triage_origin": next_triage_origin,
                "bridge_source_lang": bridge_source_lang or row.bridge_source_lang,
                "error_category_tag": error_category_tag or row.error_category_tag,
                "last_review_at": now_utc,
                "next_review_at": updated_card.due,
                "fsrs_card_raw": updated_card.to_dict(),
                "updated_at": now_utc,
            }
        )

    def build_anti_avalanche_queue(
        self,
        entries: list[LexicalLedgerRow],
        *,
        now: datetime | None = None,
        max_daily_reviews: int = 40,
    ) -> dict[str, list[LexicalLedgerRow]]:
        """4-layer anti-avalanche review scheduler (fresh due -> saveable backlog -> leech rehab -> drip)."""
        now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
        fresh_cutoff = now_utc - timedelta(hours=24)

        fresh_due: list[LexicalLedgerRow] = []
        saveable_backlog: list[tuple[float, LexicalLedgerRow]] = []
        leech_rehab: list[LexicalLedgerRow] = []
        hard_backlog: list[tuple[float, LexicalLedgerRow]] = []

        for row in entries:
            if row.scaffold_tier >= 3:
                continue
            due_dt = normalize_utc_dt(row.next_review_at)
            if due_dt is None or due_dt > now_utc:
                continue
            r_val = self.get_retrievability(row, now=now_utc)
            if row.lapses >= LEECH_LAPSE_THRESHOLD:
                leech_rehab.append(row)
                continue
            if due_dt >= fresh_cutoff:
                fresh_due.append(row)
            elif BACKLOG_SAVEABLE_R_MIN <= r_val <= BACKLOG_SAVEABLE_R_MAX:
                saveable_backlog.append((r_val, row))
            else:
                hard_backlog.append((r_val, row))

        # Prioritize highest-R saveable items first so they are rescued before collapsing
        saveable_backlog.sort(key=lambda x: x[0], reverse=True)
        hard_backlog.sort(key=lambda x: x[0], reverse=True)
        leech_rehab.sort(key=lambda r: (r.leech_rehab_count, -r.lapses))

        selected_leeches = leech_rehab[:DAILY_MAX_LEECH_REHAB]
        ordered: list[LexicalLedgerRow] = []
        for bucket in (
            fresh_due,
            [r for _, r in saveable_backlog],
            selected_leeches,
            [r for _, r in hard_backlog],
        ):
            for item in bucket:
                if len(ordered) >= max(1, int(max_daily_reviews)):
                    break
                ordered.append(item)

        return {
            "queue": ordered,
            "fresh_due": fresh_due,
            "saveable_backlog": [r for _, r in saveable_backlog],
            "leech_rehab": selected_leeches,
            "hard_backlog": [r for _, r in hard_backlog],
        }

    def review_thesis_card(
        self,
        row: ThesisCardRow,
        *,
        rating: int,
        now: datetime | None = None,
    ) -> ThesisCardRow:
        """Apply long-cycle FSRS-6 scheduling to a ThesisCardRow."""
        fsrs_rating = _parse_numeric_rating(rating)
        now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
        try:
            base_stab = _parse_valid_stability(row.fsrs_stability)
        except (TypeError, ValueError, OverflowError):
            base_stab = 3.0
        card = self.reconstruct_card(
            card_id_seed=row.id,
            fsrs_card_raw=row.fsrs_card_raw,
            fsrs_state=int(State.Review.value),
            fsrs_stability=max(1.0, base_stab),
            fsrs_difficulty=5.0,
            last_review_at=row.created_at or (now_utc - timedelta(days=3)),
            next_review_at=row.next_review_at or now_utc,
            fallback_now=now_utc,
        )
        updated_card, _ = self.scheduler.review_card(
            card, fsrs_rating, review_datetime=now_utc
        )
        stability = float(updated_card.stability or 0.0)
        return row.model_copy(
            update={
                "fsrs_stability": stability,
                "next_review_at": updated_card.due,
                "fsrs_card_raw": updated_card.to_dict(),
            }
        )

    def apply_events(
        self,
        db: DatabaseStore,
        request: FsrsEventsRequest,
        *,
        now: datetime | None = None,
    ) -> FsrsEventsResponse:
        """Apply a batch of idempotent FSRS events against a DatabaseStore."""
        user_id = request.user_id or DEFAULT_USER_ID
        applied = 0
        skipped_duplicates = 0
        updated_items: list[dict[str, Any]] = []

        with db.event_guard(user_id):
            seen_event_ids: set[str] = set()
            for item in request.events:
                if item.event_id in seen_event_ids or db.has_processed_event(
                    user_id, item.event_id
                ):
                    continue
                seen_event_ids.add(item.event_id)
                resolve_interaction_rating(
                    item.kind, rating=item.rating, is_correct=item.is_correct
                )
                if item.kind == "thesis_review":
                    if not item.thesis_card_id or item.rating is None:
                        raise ValueError(
                            "thesis_review event requires thesis_card_id and rating."
                        )
                    if db.get_thesis_card(item.thesis_card_id, user_id) is None:
                        raise KeyError(
                            f"ThesisCard {item.thesis_card_id} not found for user {user_id}"
                        )
                else:
                    if not item.lang or not item.lemma or not item.lemma.strip():
                        raise ValueError(
                            f"Lexical FSRS event {item.kind!r} requires both lang and lemma."
                        )

            with db.transaction():
                for item in request.events:
                    if not db.claim_processed_event(
                        user_id, item.event_id, kind=item.kind
                    ):
                        skipped_duplicates += 1
                        continue

                    try:
                        event_dt = (
                            normalize_utc_dt(item.created_at)
                            or normalize_utc_dt(now)
                            or datetime.now(timezone.utc)
                        )

                        if item.kind == "thesis_review":
                            if not item.thesis_card_id or item.rating is None:
                                raise ValueError(
                                    "thesis_review event requires thesis_card_id and rating."
                                )
                            existing_card = db.get_thesis_card(
                                item.thesis_card_id, user_id
                            )
                            if existing_card is None:
                                raise KeyError(
                                    f"ThesisCard {item.thesis_card_id} not found for user {user_id}"
                                )
                            updated_card = self.review_thesis_card(
                                existing_card, rating=item.rating, now=event_dt
                            )
                            saved_card = db.update_thesis_card(
                                updated_card.id,
                                user_id,
                                {
                                    "fsrs_stability": updated_card.fsrs_stability,
                                    "next_review_at": updated_card.next_review_at,
                                    "fsrs_card_raw": updated_card.fsrs_card_raw,
                                },
                            )
                            summary: dict[str, Any] = {
                                "kind": "thesis_review",
                                "thesis_card_id": saved_card.id,
                                "fsrs_stability": saved_card.fsrs_stability,
                                "next_review_at": (
                                    saved_card.next_review_at.isoformat()
                                    if saved_card.next_review_at
                                    else None
                                ),
                            }
                            db.finalize_processed_event(
                                user_id, item.event_id, kind=item.kind, result=summary
                            )
                            applied += 1
                            updated_items.append(summary)
                            continue

                        if not item.lang or not item.lemma or not item.lemma.strip():
                            raise ValueError(
                                f"Lexical FSRS event {item.kind!r} requires both lang and lemma."
                            )
                        existing_lex = db.get_lexical_entry(
                            user_id, item.lang, item.lemma
                        )
                        if existing_lex is None:
                            existing_lex = LexicalLedgerRow(
                                id=str(uuid.uuid4()),
                                user_id=user_id,
                                lang=item.lang,
                                lemma=item.lemma,
                                surface_forms=[item.surface_form]
                                if item.surface_form
                                else [],
                                zh_core_gloss="(待补充)",
                                next_review_at=event_dt,
                            )
                        updated_lex = self.review_lexical_entry(
                            existing_lex,
                            kind=item.kind,
                            rating=item.rating,
                            is_correct=item.is_correct,
                            surface_form=item.surface_form,
                            error_category_tag=item.error_category_tag,
                            bridge_source_lang=item.bridge_source_lang,
                            same_day_pre_taught=item.same_day_pre_taught,
                            now=event_dt,
                        )
                        saved_lex = db.upsert_lexical_entry(updated_lex)
                        summary = {
                            "kind": item.kind,
                            "id": saved_lex.id,
                            "lang": saved_lex.lang,
                            "lemma": saved_lex.lemma,
                            "scaffold_tier": saved_lex.scaffold_tier,
                            "fsrs_stability": saved_lex.fsrs_stability,
                            "reps": saved_lex.reps,
                            "explicit_reps": saved_lex.explicit_reps,
                            "implicit_reps": saved_lex.implicit_reps,
                            "lapses": saved_lex.lapses,
                            "next_review_at": (
                                saved_lex.next_review_at.isoformat()
                                if saved_lex.next_review_at
                                else None
                            ),
                        }
                        db.finalize_processed_event(
                            user_id, item.event_id, kind=item.kind, result=summary
                        )
                        applied += 1
                        updated_items.append(summary)
                    except Exception:
                        db.release_processed_event(user_id, item.event_id)
                        raise

        return FsrsEventsResponse(
            applied=applied,
            skipped_duplicates=skipped_duplicates,
            updated_items=updated_items,
        )


__all__ = [
    "ACTIVE_REVIEW_R_MAX",
    "ACTIVE_REVIEW_R_MIN",
    "BACKLOG_SAVEABLE_R_MAX",
    "BACKLOG_SAVEABLE_R_MIN",
    "CROSS_LINGUAL_BRIDGE_MULTIPLIER",
    "DAILY_MAX_LEECH_REHAB",
    "EXPLICIT_POSITIVE_KINDS",
    "FSRS6Engine",
    "IMPLICIT_INTERACTION_KINDS",
    "INTERACTION_RATING_MAP",
    "KNOWN_CUTOFF_R",
    "LAPSE_STABILITY_CEILING",
    "LEECH_LAPSE_THRESHOLD",
    "MASTERED_STABILITY_DAYS",
    "SELF_INFER_STABILITY_MULTIPLIER",
    "TIER_1_MIN_STABILITY",
    "TIER_2_MIN_STABILITY",
    "TIER_3_MIN_STABILITY",
    "compute_scaffold_tier",
    "resolve_interaction_rating",
]
