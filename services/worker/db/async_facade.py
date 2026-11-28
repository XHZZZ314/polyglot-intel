"""Async concurrency facade wrapping sync DB/R2 calls and bounding LLM fan-out (M2)."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Callable, TypeVar

from db.supabase_client import DatabaseStore
from providers.storage_r2 import R2StorageBackend

T = TypeVar("T")


class AsyncStoreFacade:
    """Offloads sync DB & R2 I/O to worker threads and bounds concurrent AI calls."""

    def __init__(
        self,
        db: DatabaseStore,
        r2: R2StorageBackend,
        *,
        llm_concurrency: int = 4,
        io_concurrency: int = 8,
    ) -> None:
        self.db = db
        self.r2 = r2
        self._llm_sem = asyncio.Semaphore(max(1, int(llm_concurrency)))
        self._io_sem = asyncio.Semaphore(max(1, int(io_concurrency)))

    async def run_db(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
        async with self._io_sem:
            return await asyncio.to_thread(fn, *args, **kwargs)

    async def run_r2(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
        async with self._io_sem:
            return await asyncio.to_thread(fn, *args, **kwargs)

    @asynccontextmanager
    async def llm_slot(self) -> AsyncIterator[None]:
        async with self._llm_sem:
            yield


__all__ = ["AsyncStoreFacade"]
