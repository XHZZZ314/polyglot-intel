"""M1 unit & integration tests: default-deny auth, rate limit, JobRunner leases,
stdin-EOF lease-bound child self-termination, soft-delete tombstones, and scheduler."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import time
import uuid

from fastapi.testclient import TestClient
import pytest

from auth import TokenBucketRateLimiter
from batch_child import LeaseBoundChildProcess
from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from job_runner import JobContext, JobRunner
from pipelines.fsrs_engine import FSRS6Engine
from providers.storage_r2 import LocalR2Store
from scheduler import WorkerScheduler
from schemas import CommuteFlagRow, StudyArticleRow
from server import create_app


def _make_cfg(tmp_path: Path, **overrides) -> WorkerSettings:
    params = dict(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
        vault_export_dir=str(tmp_path / "vault"),
        node_id="win-test-node",
        node_display_name="Windows Test Laptop",
        node_priority=20,
        allowed_tailscale_logins="owner@example.com,mac@example.com",
        worker_bearer_token="super-secret-owner-token-123",
    )
    params.update(overrides)
    return WorkerSettings(**params)


def test_default_deny_auth_covers_all_routes_except_health(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "auth.db")
    r2 = LocalR2Store(tmp_path / "r2")
    app = create_app(settings=cfg, db=db, r2=r2)
    try:
        with TestClient(app) as client:
            # 1. GET /health always accessible even with proxy headers
            r_health = client.get("/health", headers={"X-Forwarded-For": "203.0.113.9"})
            assert r_health.status_code == 200

            # 2. Proxied GET /api/articles, GET /api/worker/status, GET /api/media/* denied without identity
            for route in (
                "/api/articles",
                "/api/worker/status",
                "/api/commute/inbox",
                f"/api/media/users/{DEFAULT_USER_ID}/bundles/a.json",
            ):
                denied = client.get(route, headers={"X-Forwarded-For": "203.0.113.9"})
                assert denied.status_code == 401, f"Expected 401 on proxied {route}, got {denied.status_code}"

            # 3. Unknown Tailscale-User-Login rejected with 403
            r_bad_ts = client.get(
                "/api/articles",
                headers={"Tailscale-User-Login": "intruder@evil.com"},
            )
            assert r_bad_ts.status_code == 403

            # 4. Authorized Tailscale-User-Login allowed
            r_good_ts = client.get(
                "/api/articles",
                headers={"Tailscale-User-Login": "Owner@Example.com"},
            )
            assert r_good_ts.status_code == 200

            # 5. Wrong Bearer token rejected with 403; valid Bearer token allowed
            r_bad_bearer = client.get(
                "/api/articles",
                headers={"Authorization": "Bearer wrong-token", "X-Forwarded-For": "203.0.113.9"},
            )
            assert r_bad_bearer.status_code == 403

            r_good_bearer = client.get(
                "/api/articles",
                headers={
                    "Authorization": "Bearer super-secret-owner-token-123",
                    "X-Forwarded-For": "203.0.113.9",
                },
            )
            assert r_good_bearer.status_code == 200

            # 6. Direct unproxied loopback allowed
            assert client.get("/api/articles").status_code == 200
    finally:
        db.close()


def test_ai_route_rate_limiter_enforces_429(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "rl.db")
    r2 = LocalR2Store(tmp_path / "r2")
    limiter = TokenBucketRateLimiter(capacity=2.0, refill_per_sec=0.01)
    app = create_app(settings=cfg, db=db, r2=r2, rate_limiter=limiter)
    try:
        with TestClient(app) as client:
            body = {"user_id": DEFAULT_USER_ID, "selected_text": "liquidity trap", "lang": "en"}
            assert client.post("/api/workbench/track-a", json=body).status_code == 200
            assert client.post("/api/workbench/track-a", json=body).status_code == 200
            r3 = client.post("/api/workbench/track-a", json=body)
            assert r3.status_code == 429
            assert "retry-after" in {k.lower() for k in r3.headers.keys()}
    finally:
        db.close()


@pytest.mark.asyncio
async def test_job_runner_lease_exclusivity_and_abort_on_renew_failure(tmp_path: Path) -> None:
    cfg_mac = _make_cfg(tmp_path, node_id="mac-mini", node_priority=10)
    cfg_win = _make_cfg(tmp_path, node_id="win-laptop", node_priority=20)
    db = OfflineSupabaseStore(db_path=tmp_path / "jobs.db")
    try:
        runner_mac = JobRunner(db, cfg_mac, lease_seconds=60, renew_interval_seconds=0.1)
        runner_win = JobRunner(db, cfg_win, lease_seconds=60, renew_interval_seconds=0.1)

        gate = asyncio.Event()
        started = asyncio.Event()

        async def _slow_work(ctx: JobContext) -> dict:
            ctx.update_checkpoint(stage="working")
            started.set()
            await gate.wait()
            return {"done": True}

        job_key = JobRunner.build_daily_job_key(DEFAULT_USER_ID, "2026-11-28")
        first = await runner_mac.submit_job(
            user_id=DEFAULT_USER_ID,
            job_key=job_key,
            job_type="daily_pipeline",
            runner=_slow_work,
        )
        assert first.already_running is False
        await started.wait()

        # Second node racing for same job_key must be rejected cleanly (already_running=True)
        second = await runner_win.submit_job(
            user_id=DEFAULT_USER_ID,
            job_key=job_key,
            job_type="daily_pipeline",
            runner=_slow_work,
        )
        assert second.already_running is True
        assert second.job_id == first.job_id

        gate.set()
        finished = await runner_mac.wait_for_job(first.job_id, timeout=5.0)
        assert finished is not None
        assert finished.status == "succeeded"
        assert finished.result_json == {"done": True}

        # Now test 2 consecutive renewal failures aborting execution & triggering abort hook
        aborted_hook_fired = False
        orig_renew = db.renew_job_lease
        db.renew_job_lease = lambda **_kw: False  # type: ignore[method-assign]
        try:
            async def _hang_until_abort(ctx: JobContext) -> dict:
                nonlocal aborted_hook_fired
                ctx.register_abort_hook(lambda: _set_aborted())
                await asyncio.sleep(10.0)
                return {"should_not_finish": True}

            def _set_aborted() -> None:
                nonlocal aborted_hook_fired
                aborted_hook_fired = True

            abort_runner = JobRunner(
                db, cfg_mac, lease_seconds=60, renew_interval_seconds=0.06, max_renew_failures=2
            )
            acc = await abort_runner.submit_job(
                user_id=DEFAULT_USER_ID,
                job_key="abort_test_key",
                job_type="test_abort",
                runner=_hang_until_abort,
            )
            row = await abort_runner.wait_for_job(acc.job_id, timeout=5.0)
            assert row is not None
            assert row.status == "aborted"
            assert aborted_hook_fired is True
        finally:
            db.renew_job_lease = orig_renew  # type: ignore[method-assign]
    finally:
        db.close()


def test_lease_bound_child_process_exits_immediately_on_stdin_eof(tmp_path: Path) -> None:
    """Real subprocess verification: closing stdin lease pipe triggers immediate os._exit(137)."""
    worker_dir = Path(__file__).resolve().parents[1]
    marker = tmp_path / "child_marker.txt"
    child = LeaseBoundChildProcess(
        [sys.executable, "-m", "batch_child", "probe_sleep", "30", str(marker)],
        cwd=worker_dir,
    )
    try:
        # Wait until child confirms stdin watchdog is live and stdout printed ready
        line = child.proc.stdout.readline() if child.proc.stdout else b""
        assert b"ready" in line
        assert marker.read_text(encoding="utf-8") == "started"

        t0 = time.monotonic()
        child.close_lease_pipe()
        rc = child.proc.wait(timeout=3.0)
        elapsed = time.monotonic() - t0
        assert rc == 137, f"Expected immediate os._exit(137) on stdin EOF, got {rc}"
        assert elapsed < 2.5
        # Child MUST NOT have written "completed"
        assert marker.read_text(encoding="utf-8") == "started"
    finally:
        child.terminate_immediately()


def test_soft_delete_hides_article_from_lists_but_preserves_url_tombstone(tmp_path: Path) -> None:
    db = OfflineSupabaseStore(db_path=tmp_path / "softdel.db")
    try:
        art_id = str(uuid.uuid4())
        url = "https://example.com/do-not-refetch"
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="User Deleted Article",
                original_url=url,
            )
        )
        assert db.get_article(art_id, DEFAULT_USER_ID) is not None
        assert len(db.list_articles(DEFAULT_USER_ID)) == 1

        # First delete succeeds; second delete returns False (404)
        assert db.delete_article(art_id, DEFAULT_USER_ID) is True
        assert db.delete_article(art_id, DEFAULT_USER_ID) is False

        # Hidden from normal reads & list queries
        assert db.get_article(art_id, DEFAULT_USER_ID) is None
        assert db.list_articles(DEFAULT_USER_ID) == []

        # Tombstone STILL found by URL dedup so daily ingest never resurrects it!
        tombstone = db.find_article_by_url(DEFAULT_USER_ID, url)
        assert tombstone is not None
        assert tombstone.deleted_at is not None
        batch_map = db.find_articles_by_urls(DEFAULT_USER_ID, [url, "https://example.com/new"])
        assert url in batch_map
        assert "https://example.com/new" not in batch_map
    finally:
        db.close()


@pytest.mark.asyncio
async def test_scheduler_heartbeat_claim_flags_and_fsrs_inbox_replay(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path, daily_schedule_hour=23, daily_schedule_minute=59)
    db = OfflineSupabaseStore(db_path=tmp_path / "sched.db")
    fsrs = FSRS6Engine()
    try:
        runner = JobRunner(db, cfg)
        prewarm_called_with: list[str] = []

        async def _fake_prewarm(uid: str, owner: str) -> int:
            claimed = db.claim_pending_commute_flags(uid, owner, limit=5)
            prewarm_called_with.extend(f.id for f in claimed)
            return len(claimed)

        async def _noop_daily(_ctx: JobContext) -> dict:
            return {"ok": True}

        # Seed an article + 1 pending flag + 1 unprocessed mobile FSRS inbox event
        art_id = str(uuid.uuid4())
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="auto_feed",
                lang="en",
                domain="ai",
                title="Scheduler Test Article",
            )
        )
        flag_id = str(uuid.uuid4())
        db.create_commute_flag(
            CommuteFlagRow(
                id=flag_id,
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                inbox_status="pending",
            )
        )
        assert db.enqueue_fsrs_inbox_event(
            DEFAULT_USER_ID,
            "mobile-evt-1",
            {"kind": "lookup", "lang": "en", "lemma": "disinflation"},
        ) is True

        sched = WorkerScheduler(
            db=db,
            settings=cfg,
            job_runner=runner,
            fsrs_engine=fsrs,
            daily_pipeline_factory=lambda _uid: _noop_daily,
            prewarm_runner=_fake_prewarm,
        )
        summary = await sched.run_single_tick(force_periodic=True)
        assert summary["prewarmed_count"] == 1
        assert summary["fsrs_replayed"] == 1
        assert prewarm_called_with == [flag_id]

        # Node heartbeat recorded & FSRS event applied + marked processed
        nodes = db.list_worker_nodes(DEFAULT_USER_ID)
        assert len(nodes) == 1
        assert nodes[0].node_id == "win-test-node"
        assert db.get_lexical_entry(DEFAULT_USER_ID, "en", "disinflation") is not None
        assert db.list_unprocessed_fsrs_inbox(DEFAULT_USER_ID) == []

        status = sched.get_status(DEFAULT_USER_ID)
        assert status.node_id == "win-test-node"
        assert status.last_scheduler_tick_at is not None
        assert status.last_prewarmer_run_at is not None
        assert status.last_fsrs_replay_at is not None
    finally:
        db.close()
