"""Unit tests for FSRS-6 Engine and 4-tier scaffold state machine (F09)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import math
import uuid

import pytest

from config import DEFAULT_USER_ID
from db.supabase_client import OfflineSupabaseStore
from pipelines.fsrs_engine import (
    FSRS6Engine,
    MASTERED_STABILITY_DAYS,
    compute_scaffold_tier,
    resolve_interaction_rating,
)
from schemas import (
    DossierRow,
    FsrsEventItem,
    FsrsEventsRequest,
    LexicalLedgerRow,
    ThesisCardRow,
)


def _make_lexical_row(**overrides) -> LexicalLedgerRow:
    defaults = {
        "id": str(uuid.uuid4()),
        "user_id": DEFAULT_USER_ID,
        "lang": "en",
        "lemma": "yield curve inversion",
        "zh_core_gloss": "收益率曲线倒挂",
        "scaffold_tier": 0,
        "fsrs_state": 0,
        "fsrs_stability": 0.0,
        "fsrs_difficulty": 5.0,
        "reps": 0,
        "lapses": 0,
        "next_review_at": datetime(2026, 11, 26, 8, 0, 0, tzinfo=timezone.utc),
        "fsrs_card_raw": {},
    }
    defaults.update(overrides)
    return LexicalLedgerRow(**defaults)


@pytest.mark.parametrize(
    ("stability", "expected_tier"),
    [
        (0.0, 0),
        (1.99, 0),
        (2.0, 1),
        (9.99, 1),
        (10.0, 2),
        (20.99, 2),
        (21.0, 3),
        (365.0, 3),
    ],
)
def test_compute_scaffold_tier_exact_boundaries(
    stability: float, expected_tier: int
) -> None:
    assert compute_scaffold_tier(stability) == expected_tier


def test_compute_scaffold_tier_rejects_nan_and_inf() -> None:
    with pytest.raises(ValueError):
        compute_scaffold_tier(math.nan)
    with pytest.raises(ValueError):
        compute_scaffold_tier(math.inf)


def test_interaction_rating_mappings_and_validation() -> None:
    from fsrs import Rating

    assert resolve_interaction_rating("paragraph_pass") == Rating.Good
    assert resolve_interaction_rating("read_unclicked") == Rating.Good
    assert resolve_interaction_rating("mcq_correct") == Rating.Good
    assert resolve_interaction_rating("mcq_answer", is_correct=True) == Rating.Good

    assert resolve_interaction_rating("lookup") == Rating.Again
    assert resolve_interaction_rating("unblur") == Rating.Again
    assert resolve_interaction_rating("mcq_wrong") == Rating.Again
    assert resolve_interaction_rating("mcq_answer", is_correct=False) == Rating.Again

    assert resolve_interaction_rating("slash_mastered") == "MASTERED_SWIPE"
    assert resolve_interaction_rating("mastered_swipe") == "MASTERED_SWIPE"

    for num, expected in (
        (1, Rating.Again),
        (2, Rating.Hard),
        (3, Rating.Good),
        (4, Rating.Easy),
    ):
        assert resolve_interaction_rating("card_review", rating=num) == expected

    with pytest.raises(ValueError):
        resolve_interaction_rating("card_review", rating=5)
    with pytest.raises(ValueError):
        resolve_interaction_rating("unknown_event")


def test_fast_deck_ratings_ordering_and_card_raw_round_trip() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    now = datetime(2026, 11, 26, 9, 0, 0, tzinfo=timezone.utc)
    base = _make_lexical_row(next_review_at=now)

    assert engine.get_retrievability(base, now=now) == 0.0

    r_again = engine.review_lexical_entry(base, kind="card_review", rating=1, now=now)
    r_hard = engine.review_lexical_entry(base, kind="card_review", rating=2, now=now)
    r_good = engine.review_lexical_entry(base, kind="card_review", rating=3, now=now)
    r_easy = engine.review_lexical_entry(base, kind="card_review", rating=4, now=now)

    assert (
        r_again.fsrs_stability
        < r_hard.fsrs_stability
        < r_good.fsrs_stability
        < r_easy.fsrs_stability
    )
    assert r_again.lapses == 1
    assert r_good.lapses == 0
    assert r_good.scaffold_tier == compute_scaffold_tier(r_good.fsrs_stability)
    assert r_good.fsrs_card_raw["state"] in (1, 2, 3)

    # Multi-step review using fsrs_card_raw preserves card_id and climbs to Tier 2/3
    step2 = engine.review_lexical_entry(
        r_easy,
        kind="paragraph_pass",
        surface_form="inverted yield curve",
        now=r_easy.next_review_at,
    )
    assert step2.fsrs_card_raw["card_id"] == r_easy.fsrs_card_raw["card_id"]
    assert step2.fsrs_stability > r_easy.fsrs_stability
    assert "inverted yield curve" in step2.surface_forms
    assert 0.0 < engine.get_retrievability(step2, now=step2.last_review_at) <= 1.0


def test_slash_mastered_and_tier3_lapse_protection() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    t0 = datetime(2026, 11, 26, 8, 0, 0, tzinfo=timezone.utc)
    row = _make_lexical_row(next_review_at=t0)

    mastered = engine.review_lexical_entry(row, kind="slash_mastered", now=t0)
    assert mastered.scaffold_tier == 3
    assert mastered.fsrs_stability == MASTERED_STABILITY_DAYS
    assert mastered.fsrs_state == 2

    # Same-day lapse on Tier 3 (S=365.0) 5 minutes later MUST drop to Tier 0/1
    same_day_lapse = engine.review_lexical_entry(
        mastered, kind="lookup", now=t0 + timedelta(minutes=5)
    )
    assert same_day_lapse.scaffold_tier <= 1
    assert same_day_lapse.fsrs_stability < 10.0
    assert same_day_lapse.lapses == 1

    # Multi-day lapse on Tier 3 also drops back to Tier 0/1
    multi_day_lapse = engine.review_lexical_entry(
        mastered, kind="unblur", now=t0 + timedelta(days=30)
    )
    assert multi_day_lapse.scaffold_tier <= 1
    assert multi_day_lapse.lapses == 1


def test_thesis_card_scheduling_and_idempotent_apply_events() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    store = OfflineSupabaseStore(db_path=":memory:")
    try:
        t0 = datetime(2026, 11, 26, 10, 0, 0, tzinfo=timezone.utc)
        dossier = DossierRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            slug="monetary-transmission",
            title="Monetary Transmission",
            domain="finance",
        )
        store.upsert_dossier(dossier)
        thesis = ThesisCardRow(
            id=str(uuid.uuid4()),
            user_id=DEFAULT_USER_ID,
            dossier_id=dossier.id,
            core_claim="Higher front-end yields tighten bank deposit beta.",
            causal_dominoes=["Policy hike", "MMF inflows", "Deposit beta up"],
            fsrs_stability=3.0,
            created_at=t0 - timedelta(days=3),
            next_review_at=t0,
        )
        store.upsert_thesis_card(thesis)

        req = FsrsEventsRequest(
            user_id=DEFAULT_USER_ID,
            events=[
                FsrsEventItem(
                    event_id="evt-1",
                    kind="lookup",
                    lang="de",
                    lemma="Leitzins",
                    surface_form="Leitzinsen",
                    created_at=t0,
                ),
                FsrsEventItem(
                    event_id="evt-2",
                    kind="slash_mastered",
                    lang="en",
                    lemma="basis point",
                    created_at=t0,
                ),
                FsrsEventItem(
                    event_id="evt-3",
                    kind="thesis_review",
                    thesis_card_id=thesis.id,
                    rating=4,
                    created_at=t0,
                ),
                # Duplicate event_id replays (must be skipped cleanly)
                FsrsEventItem(
                    event_id="evt-1",
                    kind="lookup",
                    lang="de",
                    lemma="Leitzins",
                    created_at=t0,
                ),
                FsrsEventItem(
                    event_id="evt-3",
                    kind="thesis_review",
                    thesis_card_id=thesis.id,
                    rating=1,
                    created_at=t0,
                ),
            ],
        )

        resp = engine.apply_events(store, req, now=t0)
        assert resp.applied == 3
        assert resp.skipped_duplicates == 2
        assert len(resp.updated_items) == 3

        de_row = store.get_lexical_entry(DEFAULT_USER_ID, "de", "Leitzins")
        assert de_row is not None
        assert de_row.reps == 1
        assert de_row.lapses == 1
        assert "Leitzinsen" in de_row.surface_forms

        en_row = store.get_lexical_entry(DEFAULT_USER_ID, "en", "basis point")
        assert en_row is not None
        assert en_row.scaffold_tier == 3
        assert en_row.fsrs_stability == 365.0

        updated_thesis = store.get_thesis_card(thesis.id, DEFAULT_USER_ID)
        assert updated_thesis is not None
        assert updated_thesis.fsrs_stability > 3.0
        assert updated_thesis.next_review_at is not None
        assert updated_thesis.next_review_at > t0
        assert "card_id" in updated_thesis.fsrs_card_raw
    finally:
        store.close()


def test_reconstruct_card_survives_corrupted_fsrs_card_raw() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    t0 = datetime(2026, 11, 26, 10, 0, 0, tzinfo=timezone.utc)

    corrupted_payloads = [
        {"card_id": "not-an-int", "state": "corrupt", "due": "not-a-date"},
        {
            "card_id": 999,
            "state": 2,
            "due": "invalid-date",
            "stability": "bad",
            "difficulty": None,
        },
        {"card_id": None, "state": 99, "due": 12345},
    ]
    for payload in corrupted_payloads:
        row = _make_lexical_row(
            fsrs_state=2,
            fsrs_stability=12.5,
            fsrs_difficulty=4.5,
            last_review_at=t0 - timedelta(days=2),
            next_review_at=t0,
            fsrs_card_raw=payload,
        )
        card = engine.reconstruct_card(
            card_id_seed=row.id,
            fsrs_card_raw=row.fsrs_card_raw,
            fsrs_state=row.fsrs_state,
            fsrs_stability=row.fsrs_stability,
            fsrs_difficulty=row.fsrs_difficulty,
            last_review_at=row.last_review_at,
            next_review_at=row.next_review_at,
            fallback_now=t0,
        )
        assert card.stability == 12.5
        updated = engine.review_lexical_entry(row, kind="paragraph_pass", now=t0)
        assert updated.fsrs_stability > 12.5


def test_apply_events_concurrent_duplicate_event_id_is_atomic() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    store = OfflineSupabaseStore(db_path=":memory:")
    try:
        t0 = datetime(2026, 11, 26, 11, 0, 0, tzinfo=timezone.utc)
        seeded = _make_lexical_row(
            lemma="concurrency",
            scaffold_tier=3,
            fsrs_state=2,
            fsrs_stability=45.0,
            last_review_at=t0 - timedelta(days=5),
            next_review_at=t0,
        )
        store.upsert_lexical_entry(seeded)

        req = FsrsEventsRequest(
            user_id=DEFAULT_USER_ID,
            events=[
                FsrsEventItem(
                    event_id="same-concurrent-evt",
                    kind="lookup",
                    lang="en",
                    lemma="concurrency",
                    created_at=t0,
                )
            ],
        )

        def _run_one():
            return engine.apply_events(store, req, now=t0)

        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: _run_one(), range(8)))

        assert sum(r.applied for r in results) == 1
        assert sum(r.skipped_duplicates for r in results) == 7

        final_row = store.get_lexical_entry(DEFAULT_USER_ID, "en", "concurrency")
        assert final_row is not None
        assert final_row.reps == 1
        assert final_row.lapses == 1
        assert final_row.scaffold_tier <= 1

        # Error before persistence releases the claim so a subsequent retry succeeds
        bad_req = FsrsEventsRequest(
            user_id=DEFAULT_USER_ID,
            events=[
                FsrsEventItem(
                    event_id="recoverable-err-evt",
                    kind="thesis_review",
                    thesis_card_id=str(uuid.uuid4()),
                    rating=3,
                    created_at=t0,
                )
            ],
        )
        with pytest.raises(KeyError):
            engine.apply_events(store, bad_req, now=t0)
        assert store.has_processed_event(DEFAULT_USER_ID, "recoverable-err-evt") is False
    finally:
        store.close()


@pytest.mark.parametrize(
    "corrupt_raw",
    [
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": 0.0, "difficulty": 5.0},
        {"card_id": 123, "state": 3, "due": "2026-11-26T00:00:00Z", "stability": 0.0, "difficulty": 5.0},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": None, "difficulty": 5.0},
        {"card_id": 123, "state": 3, "due": "2026-11-26T00:00:00Z", "stability": None, "difficulty": None},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": True, "difficulty": 5.0},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": 0.0},
        {"card_id": 123, "state": 3, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": 0.0},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": None},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": -10.0},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": 999.0},
        {"card_id": 123, "state": 2, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": False},
        {"card_id": 123, "state": 1, "due": "2026-11-26T00:00:00Z", "stability": True, "difficulty": False},
        {"card_id": 123, "state": 99, "due": "2026-11-26T00:00:00Z", "stability": 5.0, "difficulty": 5.0},
    ],
)
def test_reconstruct_card_rejects_out_of_domain_values_on_lexical_and_thesis(
    corrupt_raw: dict,
) -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    t0 = datetime(2026, 11, 26, 12, 0, 0, tzinfo=timezone.utc)

    lex = _make_lexical_row(
        scaffold_tier=2,
        fsrs_state=2,
        fsrs_stability=12.5,
        fsrs_difficulty=4.5,
        last_review_at=t0 - timedelta(days=2),
        next_review_at=t0,
        fsrs_card_raw=corrupt_raw,
    )
    reconstructed = engine.reconstruct_card(
        card_id_seed=lex.id,
        fsrs_card_raw=lex.fsrs_card_raw,
        fsrs_state=lex.fsrs_state,
        fsrs_stability=lex.fsrs_stability,
        fsrs_difficulty=lex.fsrs_difficulty,
        last_review_at=lex.last_review_at,
        next_review_at=lex.next_review_at,
        fallback_now=t0,
    )
    assert reconstructed.state.value == 2
    assert reconstructed.stability == 12.5
    assert reconstructed.difficulty == 4.5

    after_lookup = engine.review_lexical_entry(lex, kind="lookup", now=t0)
    assert after_lookup.lapses == 1
    assert after_lookup.fsrs_stability <= 9.5

    after_pass = engine.review_lexical_entry(lex, kind="paragraph_pass", now=t0)
    assert after_pass.fsrs_stability > 12.5

    thesis = ThesisCardRow(
        id=str(uuid.uuid4()),
        user_id=DEFAULT_USER_ID,
        dossier_id=str(uuid.uuid4()),
        core_claim="Corrupt raw payload fallback test",
        fsrs_stability=3.5,
        created_at=t0 - timedelta(days=3),
        next_review_at=t0,
        fsrs_card_raw=corrupt_raw,
    )
    updated_thesis = engine.review_thesis_card(thesis, rating=3, now=t0)
    assert updated_thesis.fsrs_stability > 3.5
    assert updated_thesis.next_review_at is not None


def test_reconstruct_card_legacy_state_zero_and_scalar_fallback_hardening() -> None:
    engine = FSRS6Engine(enable_fuzzing=False)
    t0 = datetime(2026, 11, 26, 12, 0, 0, tzinfo=timezone.utc)

    # Legacy state=0 in fsrs_card_raw converts cleanly to fresh State.Learning
    legacy_card = engine.reconstruct_card(
        card_id_seed="legacy-1",
        fsrs_card_raw={"card_id": 42, "state": 0, "due": "2026-11-26T12:00:00Z"},
        fallback_now=t0,
    )
    assert legacy_card.state.value == 1
    assert legacy_card.stability is None
    assert legacy_card.difficulty is None

    # Invalid scalar columns never emit a broken Card
    bad_scalar_card = engine.reconstruct_card(
        card_id_seed="bad-scalar",
        fsrs_card_raw=None,
        fsrs_state=2,
        fsrs_stability=math.nan,
        fsrs_difficulty=999.0,
        fallback_now=t0,
    )
    assert bad_scalar_card.state.value == 1
    assert bad_scalar_card.stability is None

    clamped_scalar = engine.reconstruct_card(
        card_id_seed="clamped-scalar",
        fsrs_card_raw=None,
        fsrs_state=2,
        fsrs_stability=6.0,
        fsrs_difficulty=999.0,
        fallback_now=t0,
    )
    assert clamped_scalar.state.value == 2
    assert clamped_scalar.stability == 6.0
    assert clamped_scalar.difficulty == 10.0

    # End-to-end apply_events recovers cleanly from corrupted fsrs_card_raw in DB
    store = OfflineSupabaseStore(db_path=":memory:")
    try:
        corrupt_row = _make_lexical_row(
            lemma="resilient",
            scaffold_tier=2,
            fsrs_state=2,
            fsrs_stability=12.5,
            fsrs_difficulty=4.5,
            last_review_at=t0 - timedelta(days=2),
            next_review_at=t0,
            fsrs_card_raw={
                "card_id": 123,
                "state": 2,
                "due": "2026-11-26T00:00:00Z",
                "stability": 0.0,
                "difficulty": -10.0,
            },
        )
        store.upsert_lexical_entry(corrupt_row)
        req = FsrsEventsRequest(
            user_id=DEFAULT_USER_ID,
            events=[
                FsrsEventItem(
                    event_id="evt-recover-corrupt",
                    kind="lookup",
                    lang="en",
                    lemma="resilient",
                    created_at=t0,
                )
            ],
        )
        resp = engine.apply_events(store, req, now=t0)
        assert resp.applied == 1
        saved = store.get_lexical_entry(DEFAULT_USER_ID, "en", "resilient")
        assert saved is not None
        assert saved.lapses == 1
    finally:
        store.close()
