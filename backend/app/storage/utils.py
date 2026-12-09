"""Low-level filesystem helpers, atomic JSON writing, and path traversal security checks."""

from __future__ import annotations

import datetime
import functools
import logging
import os
import re
import shutil
import threading
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Protocol

from fastapi import HTTPException

from .. import config as _app_config
from .. import file_io
from ..config import DATA_DIR

_write_bytes_atomic = file_io.write_bytes_atomic
_write_json_atomic = file_io.write_json_atomic

logger = logging.getLogger(__name__)

_SAFE = re.compile(r"[^a-zA-Z0-9._-]+")
_NATURAL_SPLIT = re.compile(r"(\d+)")
IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"})


def _thumb_concurrency_default() -> int:
    try:
        return max(1, int(os.getenv("COMIC_SHELF_THUMB_CONCURRENCY", "4")))
    except ValueError:
        return 4


_PILLOW_SEMAPHORE = threading.BoundedSemaphore(_thumb_concurrency_default())

_DISK_SPACE_TTL_SEC = 5.0
_disk_space_lock = threading.Lock()
_disk_space_cache: tuple[str, int, float, int] | None = None


def reset_disk_space_cache() -> None:
    """Clear the cached free-space snapshot (used by unit tests)."""
    global _disk_space_cache
    with _disk_space_lock:
        _disk_space_cache = None


def check_data_dir_free_space(target_dir: Path | None = None) -> None:
    """Enforce a minimum free-space floor on DATA_DIR (5s TTL cached) to protect SQLite WAL from ENOSPC."""
    global _disk_space_cache
    try:
        min_free_mb = int(getattr(_app_config, "MIN_FREE_MB", 512))
    except TypeError, ValueError:
        min_free_mb = 512
    if min_free_mb <= 0:
        return

    probe = Path(target_dir if target_dir is not None else getattr(_app_config, "DATA_DIR", DATA_DIR))
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    probe_key = str(probe)
    usage_fn_id = id(shutil.disk_usage)
    now = time.monotonic()

    free_bytes: int | None = None
    with _disk_space_lock:
        cached = _disk_space_cache
        if (
            cached is not None
            and cached[0] == probe_key
            and cached[1] == usage_fn_id
            and (now - cached[2]) < _DISK_SPACE_TTL_SEC
        ):
            free_bytes = cached[3]

    if free_bytes is None:
        try:
            free_bytes = int(shutil.disk_usage(probe).free)
        except OSError:
            return
        with _disk_space_lock:
            _disk_space_cache = (probe_key, usage_fn_id, now, free_bytes)

    if free_bytes < min_free_mb * 1024 * 1024:
        raise HTTPException(
            status_code=507,
            detail="服务端存储空间不足，已暂停缓存写入以保护数据库",
        )


# v1 stored raw JM images (scrambled). v2 stores de-scrambled images using
# jmcomic's official JmImageTool algorithm. Existing v1 caches are migrated
# locally, without re-downloading anything from the remote site.
CURRENT_DECODE_VERSION = 2


@functools.lru_cache(maxsize=4096)
def _safe_name(value: str) -> str:
    """Cached filesystem-safe identifier sanitizer."""
    return _SAFE.sub("_", value).strip("._") or "_"


class _IndexedPage(Protocol):
    index: int


def _find_page[T: _IndexedPage](pages: Sequence[T], index: int) -> T | None:
    """O(1) lookup for contiguous 1-based page lists with linear fallback."""
    if 1 <= index <= len(pages):
        candidate = pages[index - 1]
        if candidate.index == index:
            return candidate
    for page in pages:
        if page.index == index:
            return page
    return None


def acquire_library_writer_lock(library_dir: Path) -> int:
    """Take an exclusive file lock so only one API process can write a library.

    The returned descriptor must stay open until the process stops serving.
    """
    import fcntl

    library_dir.mkdir(parents=True, exist_ok=True)
    lock_path = library_dir / ".writer.lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        os.close(fd)
        raise RuntimeError(
            "书库已有正在运行的 API 实例。同一书库只能由一个写入进程使用，"
            "请不要使用多个 Uvicorn worker 或多个容器挂载同一目录。"
        ) from exc
    os.ftruncate(fd, 0)
    os.write(fd, str(os.getpid()).encode("ascii"))
    os.fsync(fd)
    return fd


def _next_monotonic_timestamp(prev: str = "") -> str:
    """Return a UTC ``YYYY-MM-DD HH:MM:SS`` timestamp strictly greater than ``prev`` when formatted identically."""
    now_dt = datetime.datetime.now(datetime.UTC).replace(microsecond=0)
    if prev and len(prev) == 19 and prev[10] == " ":
        try:
            prev_dt = datetime.datetime.strptime(prev, "%Y-%m-%d %H:%M:%S").replace(tzinfo=datetime.UTC)
            if now_dt <= prev_dt:
                now_dt = prev_dt + datetime.timedelta(seconds=1)
        except ValueError:
            pass
    return now_dt.strftime("%Y-%m-%d %H:%M:%S")


@functools.lru_cache(maxsize=32)
def _cached_allowed_bases(extra_env: str) -> tuple[Path, ...]:
    if not extra_env:
        return ()
    allowed_bases: list[Path] = []
    for p in extra_env.split(os.pathsep):
        stripped = p.strip()
        if not stripped:
            continue
        try:
            candidate = Path(stripped).expanduser().resolve()
            if candidate != candidate.parent:
                allowed_bases.append(candidate)
            else:
                logger.warning("Ignoring filesystem root in COMIC_SHELF_ALLOWED_DIRS: '%s'", p)
        except Exception as e:
            logger.warning("Failed to parse allowed import path '%s': %s", p, e)
    return tuple(allowed_bases)


def _is_path_allowed(path: Path, *, already_resolved: bool = False) -> bool:
    """Enforces strict path traversal security against explicit COMIC_SHELF_ALLOWED_DIRS roots."""
    allowed_bases = _cached_allowed_bases(os.getenv("COMIC_SHELF_ALLOWED_DIRS", "").strip())
    if not allowed_bases:
        return False
    try:
        resolved = path if already_resolved else path.resolve()
        return any(resolved == base or resolved.is_relative_to(base) for base in allowed_bases)
    except Exception:
        return False
