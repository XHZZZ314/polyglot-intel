"""Lease-bound child process lifecycle manager (stdin EOF watchdog + JobObject/pgroup)."""

from __future__ import annotations

import ctypes
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time
from typing import Any, Sequence


def start_parent_stdin_watchdog(*, exit_code: int = 137) -> threading.Thread:
    """Spawn a daemon thread that exits immediately when parent closes stdin pipe.

    Prevents zombie child processes from writing to Supabase or R2 after the parent
    loses its distributed job lease or crashes unexpectedly.
    """

    def _watch() -> None:
        try:
            while True:
                chunk = sys.stdin.buffer.read(1)
                if not chunk:
                    os._exit(exit_code)
        except Exception:
            os._exit(exit_code)

    thread = threading.Thread(
        target=_watch,
        name="parent-stdin-eof-watchdog",
        daemon=True,
    )
    thread.start()
    return thread


def _attach_windows_kill_on_close_job(pid: int) -> int | None:
    """Bind a child process to a Windows Job Object with KILL_ON_JOB_CLOSE."""
    if sys.platform != "win32":
        return None
    try:
        kernel32 = ctypes.windll.kernel32
        job = kernel32.CreateJobObjectW(None, None)
        if not job:
            return None

        class _IO_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("ReadOperationCount", ctypes.c_uint64),
                ("WriteOperationCount", ctypes.c_uint64),
                ("OtherOperationCount", ctypes.c_uint64),
                ("ReadTransferCount", ctypes.c_uint64),
                ("WriteTransferCount", ctypes.c_uint64),
                ("OtherTransferCount", ctypes.c_uint64),
            ]

        class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_int64),
                ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32),
                ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t),
                ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t),
                ("PriorityClass", ctypes.c_uint32),
                ("SchedulingClass", ctypes.c_uint32),
            ]

        class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
                ("IoInfo", _IO_COUNTERS),
                ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000

        info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE

        ok_set = kernel32.SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            ctypes.byref(info),
            ctypes.sizeof(info),
        )
        if not ok_set:
            kernel32.CloseHandle(job)
            return None

        PROCESS_SET_QUOTA = 0x0100
        PROCESS_TERMINATE = 0x0001
        proc_handle = kernel32.OpenProcess(
            PROCESS_SET_QUOTA | PROCESS_TERMINATE, False, int(pid)
        )
        if not proc_handle:
            kernel32.CloseHandle(job)
            return None
        try:
            ok_assign = kernel32.AssignProcessToJobObject(job, proc_handle)
            if not ok_assign:
                kernel32.CloseHandle(job)
                return None
        finally:
            kernel32.CloseHandle(proc_handle)

        return int(job)
    except Exception:
        return None


def _close_windows_job(job_handle: int | None) -> None:
    if sys.platform != "win32" or not job_handle:
        return
    try:
        ctypes.windll.kernel32.CloseHandle(int(job_handle))
    except Exception:
        pass


class LeaseBoundChildProcess:
    """Spawn and manage a child Python process whose lifetime is bound to a lease."""

    def __init__(
        self,
        cmd: Sequence[str],
        *,
        cwd: str | Path | None = None,
        env: dict[str, str] | None = None,
    ) -> None:
        self.cmd = list(cmd)
        kwargs: dict[str, Any] = {
            "stdin": subprocess.PIPE,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "cwd": str(cwd) if cwd else None,
            "env": env,
        }
        if sys.platform != "win32":
            kwargs["start_new_session"] = True

        self.proc = subprocess.Popen(self.cmd, **kwargs)
        self._job_handle = _attach_windows_kill_on_close_job(self.proc.pid)
        self._closed = False

    @property
    def pid(self) -> int:
        return self.proc.pid

    def poll(self) -> int | None:
        return self.proc.poll()

    def close_lease_pipe(self) -> None:
        """Close stdin pipe so child's stdin EOF watchdog terminates via os._exit(137)."""
        if self.proc.stdin is not None:
            try:
                self.proc.stdin.close()
            except Exception:
                pass
            self.proc.stdin = None

    def terminate_immediately(self, *, grace_sec: float = 1.5) -> int | None:
        """Immediately cut the lease pipe, wait briefly for EOF self-exit, then hard kill."""
        self.close_lease_pipe()
        try:
            rc = self.proc.wait(timeout=grace_sec)
            self._cleanup()
            return rc
        except subprocess.TimeoutExpired:
            pass

        if self._job_handle is not None:
            _close_windows_job(self._job_handle)
            self._job_handle = None
        elif sys.platform != "win32":
            try:
                os.killpg(os.getpgid(self.proc.pid), signal.SIGKILL)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass
        else:
            try:
                self.proc.kill()
            except Exception:
                pass

        try:
            rc = self.proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            rc = self.proc.poll()
        self._cleanup()
        return rc

    def wait_json_result(self, *, timeout: float | None = None) -> tuple[int, dict[str, Any]]:
        """Wait for normal child completion and parse final JSON line from stdout."""
        try:
            stdout_bytes, stderr_bytes = self.proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.terminate_immediately()
            raise
        finally:
            self._cleanup()

        rc = self.proc.returncode
        text = (stdout_bytes or b"").decode("utf-8", errors="replace").strip()
        parsed: dict[str, Any] = {}
        if text:
            for line in reversed(text.splitlines()):
                candidate = line.strip()
                if candidate.startswith("{") and candidate.endswith("}"):
                    try:
                        parsed = json.loads(candidate)
                        break
                    except Exception:
                        continue
        if rc != 0 and "stderr" not in parsed:
            parsed["stderr"] = (stderr_bytes or b"").decode("utf-8", errors="replace")[-500:]
        return int(rc or 0), parsed

    def _cleanup(self) -> None:
        if self._closed:
            return
        self._closed = True
        self.close_lease_pipe()
        if self._job_handle is not None:
            _close_windows_job(self._job_handle)
            self._job_handle = None


def _main(argv: Sequence[str]) -> int:
    start_parent_stdin_watchdog(exit_code=137)
    task = argv[0] if argv else "probe_sleep"

    if task == "probe_sleep":
        seconds = float(argv[1]) if len(argv) > 1 else 30.0
        marker_file = Path(argv[2]) if len(argv) > 2 else None
        if marker_file is not None:
            marker_file.write_text("started", encoding="utf-8")
        print(json.dumps({"ready": True}), flush=True)
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            time.sleep(0.05)
        if marker_file is not None:
            marker_file.write_text("completed", encoding="utf-8")
        print(json.dumps({"ok": True, "task": "probe_sleep"}), flush=True)
        return 0

    print(json.dumps({"ok": False, "error": f"Unknown batch_child task: {task}"}), flush=True)
    return 2


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
