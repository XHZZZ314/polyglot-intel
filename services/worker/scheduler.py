"""Resilient async scheduler: 06:00 local trigger, wake catch-up, 2-min prewarmer & FSRS inbox replay."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
import time
from typing import Any, Awaitable, Callable
from zoneinfo import ZoneInfo

from config import WorkerSettings
from db.supabase_client import DatabaseStore
from job_runner import JobRunner
from pipelines.fsrs_engine import FSRS6Engine
from schemas import FsrsEventItem, FsrsEventsRequest, WorkerNodeRow, WorkerStatusResponse

logger = logging.getLogger(__name__)


class WorkerScheduler:
    """Runs background ticks with full exception isolation so no loop ever dies silently."""

    def __init__(
        self,
        *,
        db: DatabaseStore,
        settings: WorkerSettings,
        job_runner: JobRunner,
        fsrs_engine: FSRS6Engine,
        daily_pipeline_factory: Callable[[str], Callable[..., Awaitable[dict[str, Any]]]],
        prewarm_runner: Callable[[str, str], Awaitable[int]] | None = None,
        tick_interval_seconds: float = 30.0,
        prewarm_interval_seconds: float = 120.0,
        heartbeat_interval_seconds: float = 60.0,
    ) -> None:
        self._db = db
        self._settings = settings
        self._job_runner = job_runner
        self._fsrs_engine = fsrs_engine
        self._daily_pipeline_factory = daily_pipeline_factory
        self._prewarm_runner = prewarm_runner
        self.tick_interval_seconds = max(0.05, float(tick_interval_seconds))
        self.prewarm_interval_seconds = max(0.05, float(prewarm_interval_seconds))
        self.heartbeat_interval_seconds = max(0.05, float(heartbeat_interval_seconds))

        self.last_scheduler_tick_at: datetime | None = None
        self.last_prewarmer_run_at: datetime | None = None
        self.last_fsrs_replay_at: datetime | None = None
        self.last_wake_detected_at: datetime | None = None

        self._last_wall_ts: float = time.time()
        self._last_prewarm_mono: float = 0.0
        self._last_heartbeat_mono: float = 0.0
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()

    def _local_now(self) -> datetime:
        return self._settings.local_now()

    def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.create_task(self._loop(), name="worker-scheduler-loop")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                await self.run_single_tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Unhandled error in WorkerScheduler tick (continuing)")
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(), timeout=self.tick_interval_seconds
                )
            except asyncio.TimeoutError:
                continue

    async def run_single_tick(self, *, force_periodic: bool = False) -> dict[str, Any]:
        """Execute one resilient scheduler cycle (safe to invoke directly in tests)."""
        now_utc = datetime.now(timezone.utc)
        now_wall = time.time()
        now_mono = time.monotonic()

        # 1. Detect laptop lid-close / sleep wake via wall-clock gap
        wake_detected = (now_wall - self._last_wall_ts) > max(
            90.0, self.tick_interval_seconds * 3.0
        )
        self._last_wall_ts = now_wall
        if wake_detected:
            self.last_wake_detected_at = now_utc

        self.last_scheduler_tick_at = now_utc
        summary: dict[str, Any] = {
            "wake_detected": wake_detected,
            "daily_triggered": False,
            "prewarmed_count": 0,
            "fsrs_replayed": 0,
        }

        uid = self._settings.user_id

        # 2. Node heartbeat every 60s
        if force_periodic or wake_detected or (
            now_mono - self._last_heartbeat_mono >= self.heartbeat_interval_seconds
        ):
            self._last_heartbeat_mono = now_mono
            try:
                self.record_heartbeat()
            except Exception:
                logger.exception("Node heartbeat failed")

        # 3. Daily 06:00 local schedule + wake catch-up
        try:
            local_now = self._local_now()
            past_schedule = (
                local_now.hour > self._settings.daily_schedule_hour
                or (
                    local_now.hour == self._settings.daily_schedule_hour
                    and local_now.minute >= self._settings.daily_schedule_minute
                )
            )
            if past_schedule:
                date_str = local_now.strftime("%Y-%m-%d")
                job_key = JobRunner.build_daily_job_key(uid, date_str)
                existing_runs = self._db.list_job_runs(uid, job_key=job_key, limit=5)
                already_done_or_running = any(
                    r.status in ("succeeded", "running", "queued") for r in existing_runs
                )
                if not already_done_or_running:
                    accepted = await self._job_runner.submit_job(
                        user_id=uid,
                        job_key=job_key,
                        job_type="daily_pipeline",
                        runner=self._daily_pipeline_factory(uid),
                        initial_checkpoint={"date": date_str, "trigger": "wake" if wake_detected else "schedule"},
                    )
                    summary["daily_triggered"] = not accepted.already_running
        except Exception:
            logger.exception("Daily schedule check failed")

        # 4. Every 2 minutes: flag prewarmer + FSRS inbox replay
        if force_periodic or wake_detected or (
            now_mono - self._last_prewarm_mono >= self.prewarm_interval_seconds
        ):
            self._last_prewarm_mono = now_mono
            if self._prewarm_runner is not None:
                try:
                    count = await self._prewarm_runner(uid, self._job_runner.owner_run_id)
                    self.last_prewarmer_run_at = datetime.now(timezone.utc)
                    summary["prewarmed_count"] = count
                except Exception:
                    logger.exception("Periodic flag_prewarmer failed")

            try:
                replayed = self.replay_fsrs_inbox(uid)
                self.last_fsrs_replay_at = datetime.now(timezone.utc)
                summary["fsrs_replayed"] = replayed
            except Exception:
                logger.exception("Periodic fsrs_event_inbox replay failed")

        return summary

    def record_heartbeat(self) -> WorkerNodeRow:
        active = self._job_runner.list_active_jobs(self._settings.user_id)
        row = WorkerNodeRow(
            node_id=self._settings.node_id,
            user_id=self._settings.user_id,
            display_name=self._settings.node_display_name,
            tailscale_url=self._settings.tailscale_url,
            priority=self._settings.node_priority,
            last_heartbeat_at=datetime.now(timezone.utc),
            status="busy" if active else "online",
            capabilities_json={
                "cpu_only": self._settings.cpu_only,
                "mode": self._settings.effective_mode,
                "timezone": self._settings.schedule_timezone,
            },
            updated_at=datetime.now(timezone.utc),
        )
        return self._db.upsert_worker_node(row)

    def replay_fsrs_inbox(self, user_id: str, *, limit: int = 100) -> int:
        """Consume unprocessed append-only rows from fsrs_event_inbox with per-event error isolation."""
        pending = self._db.list_unprocessed_fsrs_inbox(user_id, limit=limit)
        if not pending:
            return 0

        applied = 0
        done_ids: list[str] = []

        for row in pending:
            event_id = str(row["event_id"])
            payload = dict(row.get("payload_json") or {})
            payload.setdefault("event_id", event_id)
            try:
                event = FsrsEventItem.model_validate(payload)
            except Exception as exc:
                logger.warning(
                    "Dropping schema-invalid FSRS inbox event %s for user %s: %s",
                    event_id,
                    user_id,
                    exc,
                )
                done_ids.append(event_id)
                continue

            try:
                req = FsrsEventsRequest(user_id=user_id, events=[event])
                res = self._fsrs_engine.apply_events(self._db, req)
                applied += res.applied
                done_ids.append(event_id)
            except (KeyError, ValueError) as exc:
                # Permanent failure (e.g., deleted/missing thesis_card or missing lemma): isolate & mark processed
                logger.warning(
                    "Isolating unreplayable FSRS inbox event %s (kind=%s) for user %s: %s",
                    event_id,
                    event.kind,
                    user_id,
                    exc,
                )
                done_ids.append(event_id)
            except Exception as exc:
                # Transient failure: leave unprocessed for retry, but continue replaying remaining events
                logger.warning(
                    "Transient error replaying FSRS inbox event %s for user %s (will retry): %s",
                    event_id,
                    user_id,
                    exc,
                )

        if done_ids:
            self._db.mark_fsrs_inbox_processed(user_id, done_ids)

        return applied

    def get_status(self, user_id: str | None = None) -> WorkerStatusResponse:
        uid = user_id or self._settings.user_id
        return WorkerStatusResponse(
            node_id=self._settings.node_id,
            display_name=self._settings.node_display_name,
            priority=self._settings.node_priority,
            mode=self._settings.effective_mode,
            timezone=self._settings.schedule_timezone,
            last_scheduler_tick_at=self.last_scheduler_tick_at,
            last_prewarmer_run_at=self.last_prewarmer_run_at,
            last_fsrs_replay_at=self.last_fsrs_replay_at,
            active_jobs=self._job_runner.list_active_jobs(uid),
            nodes=self._db.list_worker_nodes(uid),
        )
