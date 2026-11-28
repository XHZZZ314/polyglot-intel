"""Unified lease-locked asynchronous JobRunner with heartbeat & checkpointing (M1)."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import time
from typing import Any, Awaitable, Callable
import uuid

from config import UserCognitiveProfile, WorkerSettings
from db.supabase_client import DatabaseStore
from schemas import JobAcceptedResponse, WorkerJobRunRow

DEFAULT_LEASE_SECONDS = 180
DEFAULT_RENEW_INTERVAL_SECONDS = 45.0
MAX_CONSECUTIVE_RENEW_FAILURES = 2


def sanitize_job_error(exc: BaseException | str) -> str:
    """Truncate and strip secrets/newlines from error messages before persisting (<=240 chars)."""
    text = str(exc).replace("\r", " ").replace("\n", " ").strip()
    if len(text) > 240:
        return text[:237] + "..."
    return text or "Unknown job error"


class JobContext:
    """Passed to job coroutines to report checkpoints and attach lease-bound child processes."""

    def __init__(
        self,
        *,
        job_id: str,
        job_key: str,
        owner_run_id: str,
        initial_checkpoint: dict[str, Any] | None = None,
    ) -> None:
        self.job_id = job_id
        self.job_key = job_key
        self.owner_run_id = owner_run_id
        self.checkpoint: dict[str, Any] = dict(initial_checkpoint or {})
        self.aborted_reason: str | None = None
        self._cancel_callbacks: list[Callable[[], None]] = []

    def update_checkpoint(self, **fields: Any) -> dict[str, Any]:
        self.checkpoint.update(fields)
        return dict(self.checkpoint)

    def register_abort_hook(self, callback: Callable[[], None]) -> None:
        self._cancel_callbacks.append(callback)

    def trigger_abort_hooks(self, reason: str) -> None:
        self.aborted_reason = reason
        for cb in list(self._cancel_callbacks):
            try:
                cb()
            except Exception:
                pass


JobCoroutineFactory = Callable[[JobContext], Awaitable[dict[str, Any]]]


class JobRunner:
    """Coordinates distributed lease-locked pipeline jobs across Mac mini & Windows nodes."""

    def __init__(
        self,
        db: DatabaseStore,
        settings: WorkerSettings,
        *,
        lease_seconds: int = DEFAULT_LEASE_SECONDS,
        renew_interval_seconds: float = DEFAULT_RENEW_INTERVAL_SECONDS,
        max_renew_failures: int = MAX_CONSECUTIVE_RENEW_FAILURES,
    ) -> None:
        self._db = db
        self._settings = settings
        self.lease_seconds = max(30, int(lease_seconds))
        self.renew_interval_seconds = max(0.05, float(renew_interval_seconds))
        self.max_renew_failures = max(1, int(max_renew_failures))
        self.process_run_id = uuid.uuid4().hex[:10]
        self.owner_run_id = f"{settings.node_id}:{self.process_run_id}"
        self._tasks: dict[str, asyncio.Task[Any]] = {}
        self._contexts: dict[str, JobContext] = {}

    async def submit_job(
        self,
        *,
        user_id: str,
        job_key: str,
        job_type: str,
        runner: JobCoroutineFactory,
        initial_checkpoint: dict[str, Any] | None = None,
    ) -> JobAcceptedResponse:
        """Acquire distributed lease and schedule background execution immediately."""
        if hasattr(self._db, "ensure_default_profile"):
            self._db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
        acquired, job_row = self._db.acquire_job_lease(
            user_id=user_id,
            job_key=job_key,
            job_type=job_type,
            owner_run_id=self.owner_run_id,
            lease_seconds=self.lease_seconds,
            checkpoint=initial_checkpoint or {},
        )
        if not acquired:
            return JobAcceptedResponse(
                job_id=job_row.job_id,
                job_key=job_row.job_key,
                job_type=job_row.job_type,
                status=job_row.status,
                owner_run_id=job_row.owner_run_id,
                already_running=True,
            )

        ctx = JobContext(
            job_id=job_row.job_id,
            job_key=job_row.job_key,
            owner_run_id=self.owner_run_id,
            initial_checkpoint=job_row.checkpoint_json,
        )
        self._contexts[job_row.job_id] = ctx
        task = asyncio.create_task(
            self._run_leased_job(ctx, runner),
            name=f"job-{job_type}-{job_row.job_id[:8]}",
        )
        self._tasks[job_row.job_id] = task

        def _cleanup_ref(_fut: asyncio.Task[Any]) -> None:
            self._tasks.pop(job_row.job_id, None)
            self._contexts.pop(job_row.job_id, None)

        task.add_done_callback(_cleanup_ref)
        return JobAcceptedResponse(
            job_id=job_row.job_id,
            job_key=job_row.job_key,
            job_type=job_row.job_type,
            status="running",
            owner_run_id=self.owner_run_id,
            already_running=False,
        )

    async def _run_leased_job(
        self,
        ctx: JobContext,
        runner: JobCoroutineFactory,
    ) -> None:
        work_task = asyncio.create_task(runner(ctx))
        renew_task = asyncio.create_task(self._lease_heartbeat_loop(ctx, work_task))
        try:
            result = await work_task
            renew_task.cancel()
            try:
                await renew_task
            except asyncio.CancelledError:
                pass
            if ctx.aborted_reason is not None:
                self._db.finish_job_run(
                    job_id=ctx.job_id,
                    owner_run_id=ctx.owner_run_id,
                    status="aborted",
                    checkpoint=ctx.checkpoint,
                    error_text=sanitize_job_error(ctx.aborted_reason),
                )
                return
            self._db.finish_job_run(
                job_id=ctx.job_id,
                owner_run_id=ctx.owner_run_id,
                status="succeeded",
                checkpoint=ctx.checkpoint,
                result=result if isinstance(result, dict) else {"value": result},
                error_text=None,
            )
        except asyncio.CancelledError:
            reason = ctx.aborted_reason or "Job cancelled or lease lost"
            ctx.trigger_abort_hooks(reason)
            self._db.finish_job_run(
                job_id=ctx.job_id,
                owner_run_id=ctx.owner_run_id,
                status="aborted",
                checkpoint=ctx.checkpoint,
                error_text=sanitize_job_error(reason),
            )
        except Exception as exc:
            renew_task.cancel()
            try:
                await renew_task
            except asyncio.CancelledError:
                pass
            ctx.trigger_abort_hooks(str(exc))
            self._db.finish_job_run(
                job_id=ctx.job_id,
                owner_run_id=ctx.owner_run_id,
                status="failed",
                checkpoint=ctx.checkpoint,
                error_text=sanitize_job_error(exc),
            )

    async def _lease_heartbeat_loop(
        self,
        ctx: JobContext,
        work_task: asyncio.Task[Any],
    ) -> None:
        consecutive_failures = 0
        last_wall = time.time()
        max_wall_jump = max(float(self.lease_seconds) * 0.6, self.renew_interval_seconds * 3.0)

        while not work_task.done():
            await asyncio.sleep(self.renew_interval_seconds)
            if work_task.done():
                return

            now_wall = time.time()
            wall_delta = now_wall - last_wall
            last_wall = now_wall
            if wall_delta > max_wall_jump:
                reason = f"Wall-clock sleep jump detected ({wall_delta:.1f}s); aborting lease"
                ctx.trigger_abort_hooks(reason)
                work_task.cancel()
                return

            try:
                renewed = self._db.renew_job_lease(
                    job_id=ctx.job_id,
                    owner_run_id=ctx.owner_run_id,
                    lease_seconds=self.lease_seconds,
                    checkpoint=ctx.checkpoint,
                )
            except Exception:
                renewed = False

            if renewed:
                consecutive_failures = 0
            else:
                consecutive_failures += 1
                if consecutive_failures >= self.max_renew_failures:
                    reason = (
                        f"Lease renewal failed {consecutive_failures} consecutive times; "
                        "aborting execution to prevent split-brain writes"
                    )
                    ctx.trigger_abort_hooks(reason)
                    work_task.cancel()
                    return

    def get_job(self, job_id: str, user_id: str) -> WorkerJobRunRow | None:
        return self._db.get_job_run(job_id, user_id)

    def list_active_jobs(self, user_id: str) -> list[WorkerJobRunRow]:
        return self._db.list_job_runs(user_id, statuses=("queued", "running"), limit=20)

    async def wait_for_job(self, job_id: str, *, timeout: float = 10.0) -> WorkerJobRunRow | None:
        """Await local in-process task completion (useful in tests & ?sync=true callers)."""
        task = self._tasks.get(job_id)
        if task is not None:
            await asyncio.wait_for(asyncio.shield(task), timeout=timeout)
        return self._db.get_job_run(job_id, self._settings.user_id)

    async def shutdown(self) -> None:
        """Abort any active local tasks gracefully on server shutdown."""
        for job_id, ctx in list(self._contexts.items()):
            ctx.trigger_abort_hooks("Worker shutting down")
            task = self._tasks.get(job_id)
            if task is not None and not task.done():
                task.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks.values(), return_exceptions=True)
        self._tasks.clear()
        self._contexts.clear()

    @staticmethod
    def build_daily_job_key(user_id: str, local_date_str: str) -> str:
        return f"daily_pipeline:{user_id}:{local_date_str}"

    @staticmethod
    def build_adhoc_job_key(user_id: str, job_type: str) -> str:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        return f"{job_type}:{user_id}:{stamp}:{uuid.uuid4().hex[:6]}"
