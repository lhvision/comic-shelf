"""Low-level filesystem helpers, atomic JSON writing, and path traversal security checks."""

from __future__ import annotations

import datetime
import functools
import logging
import os
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Protocol

from .. import file_io
from ..config import DATA_DIR, LIBRARY_DIR, TMP_DIR

_write_bytes_atomic = file_io.write_bytes_atomic
_write_json_atomic = file_io.write_json_atomic

logger = logging.getLogger(__name__)

_SAFE = re.compile(r"[^a-zA-Z0-9._-]+")
_NATURAL_SPLIT = re.compile(r"(\d+)")
IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"})


def _resolve_project_root(module_file: str | Path = __file__) -> Path | None:
    """Resolve the application root from module path, never returning a filesystem root."""
    parents = Path(module_file).resolve().parents
    if len(parents) > 3 and parents[2].name == "backend" and parents[3] != parents[3].parent:
        return parents[3]
    if len(parents) > 2 and parents[2] != parents[2].parent:
        return parents[2]
    return None


_PROJ_ROOT_RESOLVED: Path | None = _resolve_project_root()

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
def _cached_allowed_bases(
    extra_env: str,
    cwd_str: str,
    data_str: str,
    library_str: str,
    tmp_str: str,
    proj_root_str: str = "",
) -> tuple[Path, ...]:
    raw_defaults: list[Path] = [
        Path(data_str).resolve(),
        Path(library_str).resolve(),
        Path(tmp_str).resolve(),
        Path(cwd_str).resolve(),
    ]
    if proj_root_str:
        raw_defaults.append(Path(proj_root_str).resolve())
    # Never admit any filesystem root (e.g. "/") into the import allowlist.
    allowed_bases: list[Path] = [base for base in raw_defaults if base != base.parent]
    if extra_env:
        for p in extra_env.split(os.pathsep):
            stripped = p.strip()
            if stripped:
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
    """Enforces strict path traversal security by checking against whitelisted root directories."""
    allowed_bases = _cached_allowed_bases(
        os.getenv("COMIC_SHELF_ALLOWED_DIRS", "").strip(),
        os.getcwd(),
        str(DATA_DIR),
        str(LIBRARY_DIR),
        str(TMP_DIR),
        str(_PROJ_ROOT_RESOLVED) if _PROJ_ROOT_RESOLVED is not None else "",
    )
    try:
        resolved = path if already_resolved else path.resolve()
        return any(resolved == base or resolved.is_relative_to(base) for base in allowed_bases)
    except Exception:
        return False
