"""Tiny in-process background task manager.

Heavy work (page/cover prefetch) used to run synchronously inside a FastAPI
request, which could keep the HTTP request open for minutes and made the whole
server feel "frozen". These tasks now run on a daemon thread and expose
progress through ``cache_progress`` / ``get_job``, which the UI already polls.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Any

logger = logging.getLogger(__name__)

_locker = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}
_queue: deque[tuple[str, Callable[[dict[str, Any]], None], dict[str, Any]]] = deque()
_worker_thread: threading.Thread | None = None
_MAX_JOBS = 100
_JOB_TTL_SECONDS = 1800  # 30 minutes


def _key(source: str, source_id: str) -> str:
    return f"{source}/{source_id}"


def _cleanup_unlocked() -> None:
    now = time.time()
    # Remove finished jobs older than TTL
    expired = [
        k
        for k, v in _jobs.items()
        if v.get("done") and v.get("finished_at") and (now - float(v["finished_at"])) > _JOB_TTL_SECONDS
    ]
    for k in expired:
        _jobs.pop(k, None)

    # If still above limit, remove oldest finished jobs
    if len(_jobs) > _MAX_JOBS:
        finished = [(k, v.get("finished_at") or 0) for k, v in _jobs.items() if v.get("done")]
        finished.sort(key=lambda item: item[1])
        to_remove = len(_jobs) - _MAX_JOBS
        for k, _ in finished[:to_remove]:
            _jobs.pop(k, None)


def _drain_queue() -> None:
    """Single-worker FIFO consumer ensuring at most one background archiving job runs at a time."""
    global _worker_thread
    while True:
        with _locker:
            if not _queue:
                _worker_thread = None
                return
            _key_name, runner, job = _queue.popleft()
            if job.get("cancelled"):
                continue

        try:
            runner(job)
        except Exception as exc:  # pragma: no cover - defensive
            with _locker:
                job["error"] = str(exc)
        finally:
            with _locker:
                job["running"] = False
                job["done"] = True
                if job.get("finished_at") is None:
                    job["finished_at"] = time.time()
            try:
                from .db import invalidate_facets_cache

                invalidate_facets_cache()
            except Exception:
                pass


def start_job(
    source: str,
    source_id: str,
    runner: Callable[[dict[str, Any]], None],
    *,
    chapter_id: str | None = None,
) -> dict[str, Any]:
    """Queue ``runner(job)`` onto the single serial background worker. Re-uses a running/queued job if present."""
    global _worker_thread
    key = _key(source, source_id)
    worker_to_start: threading.Thread | None = None
    with _locker:
        _cleanup_unlocked()
        existing = _jobs.get(key)
        if existing is not None and existing.get("running"):
            return dict(existing)

        job: dict[str, Any] = {
            "source": source,
            "source_id": source_id,
            "chapter_id": chapter_id,
            "running": True,
            "done": False,
            "total": 0,
            "prefetched": 0,
            "warnings": [],
            "error": "",
            "started_at": time.time(),
            "finished_at": None,
        }
        _jobs[key] = job
        _queue.append((key, runner, job))
        if _worker_thread is None:
            worker_to_start = threading.Thread(
                target=_drain_queue,
                name="prefetch-queue-worker",
                daemon=True,
            )
            _worker_thread = worker_to_start

    if worker_to_start is not None:
        worker_to_start.start()
    return dict(job)


def get_job(source: str, source_id: str) -> dict[str, Any] | None:
    with _locker:
        job = _jobs.get(_key(source, source_id))
        return dict(job) if job is not None else None


def list_running() -> list[dict[str, Any]]:
    """Snapshot of all currently running jobs (for the shelf's live progress)."""
    with _locker:
        return [dict(job) for job in _jobs.values() if job.get("running")]


def cancel_job(source: str, source_id: str) -> None:
    """Cancels and marks any in-flight background job for the comic as terminated."""
    key = _key(source, source_id)
    with _locker:
        job = _jobs.get(key)
        if job is not None:
            job["cancelled"] = True
            job["running"] = False
            job["done"] = True
            job["finished_at"] = time.time()


def is_job_cancelled(source: str, source_id: str) -> bool:
    """Checks whether a job has been cancelled."""
    key = _key(source, source_id)
    with _locker:
        job = _jobs.get(key)
        return bool(job and job.get("cancelled"))


def shutdown_jobs(timeout: float = 15.0) -> bool:
    """停机时取消所有排队及在途后台存档任务，并等待当前任务刷完最后一批 album.json 落盘。

    返回 True 表示后台存档工作线程已彻底退出，False 表示等待超时仍有在途 I/O。
    """
    now = time.time()
    with _locker:
        for job in _jobs.values():
            if job.get("running"):
                job["cancelled"] = True
                job["running"] = False
                job["done"] = True
                if job.get("finished_at") is None:
                    job["finished_at"] = now
        while _queue:
            _k, _runner, queued_job = _queue.popleft()
            queued_job["cancelled"] = True
            queued_job["running"] = False
            queued_job["done"] = True
            if queued_job.get("finished_at") is None:
                queued_job["finished_at"] = now
        worker = _worker_thread
    if worker is not None and worker.is_alive() and worker is not threading.current_thread():
        worker.join(timeout=timeout)
        if worker.is_alive():
            logger.warning("后台存档工作线程在停机等待 %.1fs 后仍未退出（可能阻塞在远端下载）", timeout)
            return False
    return True
