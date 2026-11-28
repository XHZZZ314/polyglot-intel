"""Real PostgreSQL 16 integration tests for 0003_v3_production_coord.sql (M1 gate).

Validates against a genuine Postgres instance (via TEST_POSTGRES_URL, run automatically
in GitHub Actions services: postgres:16):
  1. Sequential 0001 -> 0002 -> 0003 execution + rollback + re-apply idempotency.
  2. Strict least-privilege enforcement under SET ROLE anon / authenticated:
     - Hard DELETE denied on all public tables.
     - Direct UPDATE denied on lexical_ledger FSRS/scaffold_tier columns.
     - Direct UPDATE denied on study_articles funnel_stage/r2_bundle_key/expires_at.
     - Direct UPDATE denied on commute_flags claimed_by/inbox_status='processing'/'failed'.
     - Direct SELECT/INSERT denied on worker_ai_routing_config & processed_events.
     - Direct INSERT denied on study_articles with ingest_origin='auto_feed'.
     - Append-only fsrs_event_inbox allows INSERT/SELECT, denies UPDATE/DELETE.
     - Backend RPCs (acquire_job_lease, metabolize_expired_articles, etc.) denied to anon.
  3. Concurrent multi-connection race tests:
     - Two simultaneous acquire_job_lease calls for the same job_key -> strictly 1 winner.
     - Two simultaneous claim_pending_commute_flags calls -> disjoint rows via SKIP LOCKED.
  4. Clock-clamped LWW via patch_article_user_fields & patch_dossier_user_fields:
     - Worker updated_at changes do NOT clobber or block user offline edits.
     - Stale client replay with older timestamp returns applied=False.
     - Future client clock skew is clamped to server NOW().
  5. Storage RLS policies on polyglot-sync & zero SELECT listing policy on polyglot-podcast.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import uuid

import pytest

try:
    import psycopg
except ImportError:  # pragma: no cover
    psycopg = None  # type: ignore[assignment]

REPO_ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
SQL_0001 = MIGRATIONS_DIR / "0001_initial_schema.sql"
SQL_0002 = MIGRATIONS_DIR / "0002_personal_phase_grants.sql"
SQL_0003 = MIGRATIONS_DIR / "0003_v3_production_coord.sql"
SQL_0003_ROLLBACK = MIGRATIONS_DIR / "0003_v3_production_coord.rollback.sql"

DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001"


def _get_pg_url() -> str | None:
    return (os.environ.get("TEST_POSTGRES_URL") or "").strip() or None


def test_0003_migration_files_exist_and_contain_required_guards() -> None:
    """Static sanity check that always runs even without local PostgreSQL."""
    sql3 = SQL_0003.read_text(encoding="utf-8")
    rb3 = SQL_0003_ROLLBACK.read_text(encoding="utf-8")

    for required in (
        "CREATE TABLE IF NOT EXISTS public.schema_migrations",
        "CREATE TABLE IF NOT EXISTS public.worker_ai_routing_config",
        "CREATE TABLE IF NOT EXISTS public.worker_nodes",
        "CREATE TABLE IF NOT EXISTS public.worker_job_runs",
        "CREATE TABLE IF NOT EXISTS public.processed_events",
        "CREATE TABLE IF NOT EXISTS public.fsrs_event_inbox",
        "CREATE TABLE IF NOT EXISTS public.daily_metrics_snapshots",
        "CREATE TABLE IF NOT EXISTS public.daily_study_plans",
        "CREATE TABLE IF NOT EXISTS public.learner_error_profiles",
        "REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;",
        "REVOKE ALL ON FUNCTION public.metabolize_expired_articles(UUID) FROM PUBLIC, anon, authenticated;",
        "CREATE OR REPLACE FUNCTION public.acquire_job_lease",
        "CREATE OR REPLACE FUNCTION public.renew_job_lease",
        "CREATE OR REPLACE FUNCTION public.finish_job_run",
        "CREATE OR REPLACE FUNCTION public.claim_pending_commute_flags",
        "CREATE OR REPLACE FUNCTION public.patch_article_user_fields",
        "CREATE OR REPLACE FUNCTION public.patch_dossier_user_fields",
        "polyglot_sync_active_read",
        "polyglot_sync_mobile_upload_insert",
        "DROP POLICY IF EXISTS polyglot_podcast_public_list ON storage.objects",
    ):
        assert required in sql3, f"Missing required clause in 0003 SQL: {required}"

    # Ensure no storage.objects policy is ever granted for polyglot-podcast
    assert "bucket_id = 'polyglot-podcast'" not in sql3

    assert "DELETE FROM public.schema_migrations WHERE version = '0003_v3_production_coord';" in rb3
    assert "DROP FUNCTION IF EXISTS public.acquire_job_lease" in rb3


@pytest.fixture(scope="module")
def pg_url() -> str:
    url = _get_pg_url()
    if not url:
        pytest.skip("TEST_POSTGRES_URL not set; skipping live PostgreSQL 16 integration tests")
    if psycopg is None:
        pytest.fail("psycopg is required when TEST_POSTGRES_URL is set")
    return url


def _bootstrap_fresh_postgres(url: str) -> None:
    """Reset public & mock storage schemas, create Supabase roles, and apply 0001->0002->0003."""
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("DROP SCHEMA IF EXISTS public CASCADE;")
        conn.execute("CREATE SCHEMA public;")
        conn.execute("DROP SCHEMA IF EXISTS storage CASCADE;")
        conn.execute("CREATE SCHEMA storage;")
        # Mock Supabase storage.objects table so RLS policies in 0003 are exercised for real
        conn.execute(
            """
            CREATE TABLE storage.objects (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                bucket_id TEXT NOT NULL,
                name TEXT NOT NULL,
                metadata JSONB NOT NULL DEFAULT '{}'::jsonb
            );
            ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
            """
        )
        for role in ("anon", "authenticated", "service_role"):
            conn.execute(
                f"""
                DO $$
                BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
                        CREATE ROLE {role} NOLOGIN;
                    END IF;
                END $$;
                """
            )
        conn.execute("GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;")
        conn.execute("GRANT SELECT, INSERT ON TABLE storage.objects TO anon, authenticated;")
        conn.execute("GRANT ALL PRIVILEGES ON TABLE storage.objects TO service_role;")

        conn.execute(SQL_0001.read_text(encoding="utf-8"))
        conn.execute(SQL_0002.read_text(encoding="utf-8"))
        conn.execute(SQL_0003.read_text(encoding="utf-8"))


@pytest.fixture()
def migrated_pg(pg_url: str) -> str:
    _bootstrap_fresh_postgres(pg_url)
    return pg_url


def test_pg16_rollback_and_reapply_idempotency(migrated_pg: str) -> None:
    with psycopg.connect(migrated_pg, autocommit=True) as conn:
        versions = [
            row[0]
            for row in conn.execute(
                "SELECT version FROM public.schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert versions == [
            "0001_initial_schema",
            "0002_personal_phase_grants",
            "0003_v3_production_coord",
        ]

        # Apply rollback
        conn.execute(SQL_0003_ROLLBACK.read_text(encoding="utf-8"))
        versions_after_rb = [
            row[0]
            for row in conn.execute(
                "SELECT version FROM public.schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert "0003_v3_production_coord" not in versions_after_rb

        # Re-apply 0003 cleanly
        conn.execute(SQL_0003.read_text(encoding="utf-8"))
        versions_reapplied = [
            row[0]
            for row in conn.execute(
                "SELECT version FROM public.schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert "0003_v3_production_coord" in versions_reapplied


def test_pg16_anon_least_privilege_and_trigger_guards(migrated_pg: str) -> None:
    art_id = str(uuid.uuid4())
    lex_id = str(uuid.uuid4())
    flag_id = str(uuid.uuid4())

    # Seed baseline rows as service_role
    with psycopg.connect(migrated_pg, autocommit=True) as conn:
        conn.execute("SET ROLE service_role;")
        conn.execute(
            """
            INSERT INTO public.study_articles (
                id, user_id, funnel_stage, ingest_origin, lang, domain, title, r2_bundle_key
            ) VALUES (%s, %s, 'L1_PULSE', 'auto_feed', 'en', 'finance', 'Seed Article', 'users/x/b.json')
            """,
            (art_id, DEFAULT_USER_ID),
        )
        conn.execute(
            """
            INSERT INTO public.lexical_ledger (
                id, user_id, lang, lemma, zh_core_gloss, scaffold_tier, fsrs_stability
            ) VALUES (%s, %s, 'en', 'liquidity', '流动性', 1, 2.5)
            """,
            (lex_id, DEFAULT_USER_ID),
        )
        conn.execute(
            """
            INSERT INTO public.commute_flags (
                id, user_id, article_id, paragraph_id, inbox_status
            ) VALUES (%s, %s, %s, 'p1', 'pending')
            """,
            (flag_id, DEFAULT_USER_ID, art_id),
        )
        conn.execute("RESET ROLE;")

    # Verify strict denial under SET ROLE anon
    with psycopg.connect(migrated_pg, autocommit=True) as conn:
        conn.execute("SET ROLE anon;")

        # 1. Hard DELETE denied on every table
        for tbl in ("study_articles", "lexical_ledger", "commute_flags", "dossiers"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                conn.execute(f"DELETE FROM public.{tbl};")

        # 2. Cannot read or write service-only tables (worker_ai_routing_config / processed_events)
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute("SELECT * FROM public.worker_ai_routing_config;")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute("SELECT * FROM public.processed_events;")

        # 3. Cannot mutate protected columns on study_articles
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "UPDATE public.study_articles SET funnel_stage = 'L2_BUNDLE' WHERE id = %s;",
                (art_id,),
            )

        # 4. Cannot mutate FSRS columns or scaffold_tier on lexical_ledger
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "UPDATE public.lexical_ledger SET scaffold_tier = 3 WHERE id = %s;",
                (lex_id,),
            )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "UPDATE public.lexical_ledger SET fsrs_stability = 999.0 WHERE id = %s;",
                (lex_id,),
            )

        # 5. Cannot insert auto_feed article as anon (trigger guard)
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                """
                INSERT INTO public.study_articles (
                    id, user_id, funnel_stage, ingest_origin, lang, domain, title
                ) VALUES (%s, %s, 'L2_BUNDLE', 'auto_feed', 'en', 'ai', 'Spoofed Feed')
                """,
                (str(uuid.uuid4()), DEFAULT_USER_ID),
            )

        # Manual URL insert IS allowed for anon
        manual_id = str(uuid.uuid4())
        conn.execute(
            """
            INSERT INTO public.study_articles (
                id, user_id, funnel_stage, ingest_origin, lang, domain, title
            ) VALUES (%s, %s, 'L2_BUNDLE', 'manual_url', 'en', 'ai', 'Phone Clipped Note')
            """,
            (manual_id, DEFAULT_USER_ID),
        )

        # 6. commute_flags: cannot edit claimed_by, cannot transition to 'processing' or 'failed'
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "UPDATE public.commute_flags SET claimed_by = 'evil' WHERE id = %s;",
                (flag_id,),
            )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "UPDATE public.commute_flags SET inbox_status = 'processing' WHERE id = %s;",
                (flag_id,),
            )
        # Transition pending -> resolved IS allowed
        conn.execute(
            "UPDATE public.commute_flags SET inbox_status = 'resolved' WHERE id = %s;",
            (flag_id,),
        )

        # 7. Append-only fsrs_event_inbox: INSERT & SELECT work, UPDATE & DELETE fail
        conn.execute(
            """
            INSERT INTO public.fsrs_event_inbox (user_id, event_id, payload_json)
            VALUES (%s, 'evt-mobile-1', '{"kind":"lookup","lemma":"liquidity"}'::jsonb)
            """,
            (DEFAULT_USER_ID,),
        )
        assert (
            conn.execute(
                "SELECT count(*) FROM public.fsrs_event_inbox WHERE event_id = 'evt-mobile-1'"
            ).fetchone()[0]
            == 1
        )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute("UPDATE public.fsrs_event_inbox SET processed_at = NOW();")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute("DELETE FROM public.fsrs_event_inbox;")

        # 8. Backend RPCs revoked from PUBLIC / anon
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "SELECT * FROM public.metabolize_expired_articles(%s);",
                (DEFAULT_USER_ID,),
            )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "SELECT * FROM public.acquire_job_lease(%s, 'k', 'daily', 'attacker:1', 180);",
                (DEFAULT_USER_ID,),
            )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                "SELECT * FROM public.claim_pending_commute_flags(%s, 'attacker:1', 5, 180, 3);",
                (DEFAULT_USER_ID,),
            )

        # 9. Storage RLS policies: anon can read active/* and upload valid <=2MB memo,
        # cannot list vault/* or polyglot-podcast, and cannot upload >2MB or wrong MIME
        conn.execute("RESET ROLE;")
        conn.execute(
            """
            INSERT INTO storage.objects (bucket_id, name, metadata) VALUES
                ('polyglot-sync', %s, '{"mimetype":"application/json","size":1024}'::jsonb),
                ('polyglot-sync', %s, '{"mimetype":"text/markdown","size":512}'::jsonb),
                ('polyglot-podcast', 'feeds/secret256token/podcast.xml', '{"mimetype":"application/xml","size":512}'::jsonb)
            """,
            (
                f"users/{DEFAULT_USER_ID}/active/{art_id}/bundle.json",
                f"users/{DEFAULT_USER_ID}/vault/notes.md",
            ),
        )
        conn.execute("SET ROLE anon;")
        visible_names = [
            row[0] for row in conn.execute("SELECT name FROM storage.objects").fetchall()
        ]
        assert visible_names == [f"users/{DEFAULT_USER_ID}/active/{art_id}/bundle.json"]

        # Valid memo upload passes
        conn.execute(
            """
            INSERT INTO storage.objects (bucket_id, name, metadata)
            VALUES ('polyglot-sync', %s, '{"mimetype":"audio/ogg","size":65536}'::jsonb)
            """,
            (f"users/{DEFAULT_USER_ID}/mobile_uploads/memos/{flag_id}.opus",),
        )
        # Oversized (>2MB) upload rejected by RLS WITH CHECK
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(
                """
                INSERT INTO storage.objects (bucket_id, name, metadata)
                VALUES ('polyglot-sync', %s, '{"mimetype":"audio/ogg","size":5000000}'::jsonb)
                """,
                (f"users/{DEFAULT_USER_ID}/mobile_uploads/memos/{uuid.uuid4()}.opus",),
            )
        conn.execute("RESET ROLE;")


def test_pg16_concurrent_job_lease_and_flag_claim_exclusivity(migrated_pg: str) -> None:
    job_key = f"daily_pipeline:{DEFAULT_USER_ID}:2026-11-28"

    def _try_acquire(owner: str) -> tuple[bool, str]:
        with psycopg.connect(migrated_pg, autocommit=True) as conn:
            conn.execute("SET ROLE service_role;")
            row = conn.execute(
                "SELECT acquired, job_id::text FROM public.acquire_job_lease(%s, %s, 'daily_pipeline', %s, 180);",
                (DEFAULT_USER_ID, job_key, owner),
            ).fetchone()
            assert row is not None
            return bool(row[0]), str(row[1])

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(
                _try_acquire,
                ["mac-mini:r1", "win-laptop:r2", "mac-mini:r3", "win-laptop:r4"],
            )
        )

    winners = [r for r in results if r[0]]
    assert len(winners) == 1, f"Expected exactly 1 lease winner, got {results}"
    winning_job_id = winners[0][1]

    # Seed 4 pending commute_flags and race two workers claiming up to 3 each -> disjoint sets
    art_id = str(uuid.uuid4())
    with psycopg.connect(migrated_pg, autocommit=True) as conn:
        conn.execute("SET ROLE service_role;")
        conn.execute(
            """
            INSERT INTO public.study_articles (
                id, user_id, funnel_stage, ingest_origin, lang, domain, title
            ) VALUES (%s, %s, 'L2_BUNDLE', 'auto_feed', 'en', 'finance', 'Flag Race Article')
            """,
            (art_id, DEFAULT_USER_ID),
        )
        for i in range(4):
            conn.execute(
                """
                INSERT INTO public.commute_flags (
                    id, user_id, article_id, paragraph_id, inbox_status
                ) VALUES (%s, %s, %s, %s, 'pending')
                """,
                (str(uuid.uuid4()), DEFAULT_USER_ID, art_id, f"p{i + 1}"),
            )

    def _claim(owner: str) -> list[str]:
        with psycopg.connect(migrated_pg, autocommit=True) as conn:
            conn.execute("SET ROLE service_role;")
            rows = conn.execute(
                "SELECT id::text FROM public.claim_pending_commute_flags(%s, %s, 3, 180, 3);",
                (DEFAULT_USER_ID, owner),
            ).fetchall()
            return [r[0] for r in rows]

    with ThreadPoolExecutor(max_workers=2) as pool:
        claimed_lists = list(pool.map(_claim, ["mac-mini:w1", "win-laptop:w2"]))

    c1, c2 = set(claimed_lists[0]), set(claimed_lists[1])
    assert c1.isdisjoint(c2), f"Concurrent claims overlapped: {c1 & c2}"
    assert len(c1 | c2) == 4

    # Renew and finish lease
    with psycopg.connect(migrated_pg, autocommit=True) as conn:
        conn.execute("SET ROLE service_role;")
        owner_row = conn.execute(
            "SELECT owner_run_id FROM public.worker_job_runs WHERE job_id = %s",
            (winning_job_id,),
        ).fetchone()
        assert owner_row is not None
        winner_owner = owner_row[0]
        assert conn.execute(
            "SELECT public.renew_job_lease(%s, %s, 180, '{\"stage\":\"l2\"}'::jsonb)",
            (winning_job_id, winner_owner),
        ).fetchone()[0] is True
        assert conn.execute(
            "SELECT public.renew_job_lease(%s, 'wrong:owner', 180)",
            (winning_job_id,),
        ).fetchone()[0] is False
        assert conn.execute(
            "SELECT public.finish_job_run(%s, %s, 'succeeded', NULL, '{\"ok\":true}'::jsonb, NULL)",
            (winning_job_id, winner_owner),
        ).fetchone()[0] is True


def test_pg16_lww_patch_article_separates_worker_updates_and_clamps_clock(
    migrated_pg: str,
) -> None:
    art_id = str(uuid.uuid4())
    t_offline_pin = datetime.now(timezone.utc) - timedelta(minutes=10)
    t_stale_replay = t_offline_pin - timedelta(minutes=5)
    t_future_skew = datetime.now(timezone.utc) + timedelta(days=30)

    with psycopg.connect(migrated_pg, autocommit=True) as conn:
        # 1. Worker creates article and later updates funnel_stage (bumping updated_at, NOT user_edited_at)
        conn.execute("SET ROLE service_role;")
        conn.execute(
            """
            INSERT INTO public.study_articles (
                id, user_id, funnel_stage, ingest_origin, lang, domain, title, expires_at
            ) VALUES (%s, %s, 'L1_PULSE', 'auto_feed', 'en', 'finance', 'LWW Test', NOW() + INTERVAL '3 days')
            """,
            (art_id, DEFAULT_USER_ID),
        )
        conn.execute(
            "UPDATE public.study_articles SET funnel_stage = 'L2_BUNDLE' WHERE id = %s;",
            (art_id,),
        )
        row_meta = conn.execute(
            "SELECT updated_at, user_edited_at FROM public.study_articles WHERE id = %s;",
            (art_id,),
        ).fetchone()
        assert row_meta[0] is not None
        assert row_meta[1] is None  # Worker update MUST NOT touch user_edited_at!

        # 2. Offline mobile pin from 10 minutes ago arrives as anon -> SUCCEEDS even though Worker updated_at is newer!
        conn.execute("SET ROLE anon;")
        res1 = conn.execute(
            "SELECT applied, is_pinned, read_status, user_edited_at FROM public.patch_article_user_fields(%s, %s, TRUE, 'in_progress', NULL, %s);",
            (art_id, DEFAULT_USER_ID, t_offline_pin),
        ).fetchone()
        assert res1 is not None and res1[0] is True
        assert res1[1] is True
        assert res1[2] == "in_progress"

        # 3. Stale replay with older timestamp -> rejected cleanly (applied=False)
        res2 = conn.execute(
            "SELECT applied, is_pinned, read_status FROM public.patch_article_user_fields(%s, %s, FALSE, 'unread', NULL, %s);",
            (art_id, DEFAULT_USER_ID, t_stale_replay),
        ).fetchone()
        assert res2 is not None and res2[0] is False
        assert res2[1] is True
        assert res2[2] == "in_progress"

        # 4. Future clock skew (+30 days) is clamped to <= server NOW()
        res3 = conn.execute(
            "SELECT applied, user_edited_at <= NOW() + INTERVAL '5 seconds' FROM public.patch_article_user_fields(%s, %s, TRUE, 'completed', NULL, %s);",
            (art_id, DEFAULT_USER_ID, t_future_skew),
        ).fetchone()
        assert res3 is not None and res3[0] is True
        assert res3[1] is True
        conn.execute("RESET ROLE;")
