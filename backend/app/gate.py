"""Runtime-adjustable download concurrency gate.

``COMIC_SHELF_MAX_CONCURRENT_DOWNLOADS`` provides the default / hard ceiling.
The in-app setting (persisted to DATA_DIR/settings.json, backed by localStorage)
adjusts the live limit at runtime without needing a restart. When the env var is
explicitly set it wins and the UI reports ``env_controlled``.
"""

from __future__ import annotations

import json
import os
import threading
from collections.abc import Generator
from contextlib import contextmanager
from typing import Self

from .config import DATA_DIR, MAX_CONCURRENT_DOWNLOADS

_SETTINGS_FILE = DATA_DIR / "settings.json"
_SETTINGS_KEY = "download_concurrency"
_ENV = "COMIC_SHELF_MAX_CONCURRENT_DOWNLOADS"
_MIN = 1
_MAX = 16


class ConcurrencyGate:
    """A priority-aware semaphore whose limit can change while threads are waiting.

    Foreground image requests always take priority over background archiving jobs,
    and when ``limit >= 2`` background jobs are capped at ``limit - 1`` so at least
    one fast-lane slot remains reserved for interactive reading/covers.
    """

    def __init__(self, limit: int) -> None:
        self._limit = max(_MIN, int(limit))
        self._active = 0
        self._bg_active = 0
        self._fg_waiters = 0
        self._cond = threading.Condition()
        self._local = threading.local()

    def set_limit(self, limit: int) -> int:
        with self._cond:
            self._limit = max(_MIN, int(limit))
            self._cond.notify_all()
            return self._limit

    def limit(self) -> int:
        with self._cond:
            return self._limit

    @contextmanager
    def background(self) -> Generator[None]:
        """Mark downloads inside this block on the current thread as background priority."""
        depth = int(getattr(self._local, "bg_depth", 0))
        self._local.bg_depth = depth + 1
        try:
            yield
        finally:
            self._local.bg_depth = depth

    def _is_background(self) -> bool:
        return int(getattr(self._local, "bg_depth", 0)) > 0

    def _acquire(self) -> None:
        is_bg = self._is_background()
        with self._cond:
            if is_bg:
                while self._fg_waiters > 0 or self._active >= self._limit or self._bg_active >= max(1, self._limit - 1):
                    self._cond.wait()
                self._active += 1
                self._bg_active += 1
            else:
                self._fg_waiters += 1
                acquired = False
                try:
                    while self._active >= self._limit:
                        self._cond.wait()
                    self._active += 1
                    acquired = True
                finally:
                    self._fg_waiters -= 1
                    if not acquired and self._fg_waiters == 0:
                        self._cond.notify_all()
        stack: list[bool] | None = getattr(self._local, "acquired_bg", None)
        if stack is None:
            stack = []
            self._local.acquired_bg = stack
        stack.append(is_bg)

    def _release(self) -> None:
        stack: list[bool] | None = getattr(self._local, "acquired_bg", None)
        was_bg = stack.pop() if stack else False
        with self._cond:
            self._active -= 1
            if was_bg:
                self._bg_active -= 1
            # Wake all waiters so foreground threads always beat background threads
            self._cond.notify_all()

    def __enter__(self) -> Self:
        self._acquire()
        return self

    def __exit__(self, *exc: object) -> None:
        self._release()


def _env_explicit() -> bool:
    return _ENV in os.environ


_settings_lock = threading.Lock()


def _read_settings_unlocked() -> dict:
    if _SETTINGS_FILE.exists():
        try:
            data = json.loads(_SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            return {}
    return {}


def _write_settings_atomic_unlocked(data: dict) -> None:
    _SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = _SETTINGS_FILE.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(_SETTINGS_FILE)


def _load_persisted() -> int | None:
    with _settings_lock:
        try:
            data = _read_settings_unlocked()
            value = int(data.get(_SETTINGS_KEY) or 0)
            return max(_MIN, value) if value > 0 else None
        except Exception:
            return None


def _save_persisted(limit: int) -> None:
    with _settings_lock:
        try:
            data = _read_settings_unlocked()
            data[_SETTINGS_KEY] = limit
            _write_settings_atomic_unlocked(data)
        except Exception:
            pass


# Startup priority: explicit env var > persisted in-app choice > default.
if _env_explicit():
    _initial = MAX_CONCURRENT_DOWNLOADS
else:
    _initial = _load_persisted() or MAX_CONCURRENT_DOWNLOADS

download_gate = ConcurrencyGate(_initial)


def get_download_concurrency() -> int:
    return download_gate.limit()


def set_download_concurrency(limit: int) -> int:
    value = max(_MIN, min(int(limit), _MAX))
    # An explicitly set env var is the hard ceiling; never go above it.
    if _env_explicit():
        value = min(value, MAX_CONCURRENT_DOWNLOADS)
    _save_persisted(value)
    return download_gate.set_limit(value)


_GUEST_HIDE_NEW_KEY = "guest_hide_new_comics"


def get_guest_hide_new_comics() -> bool:
    with _settings_lock:
        try:
            data = _read_settings_unlocked()
            return bool(data.get(_GUEST_HIDE_NEW_KEY, False))
        except Exception:
            return False


def set_guest_hide_new_comics(hide: bool) -> bool:
    with _settings_lock:
        try:
            data = _read_settings_unlocked()
            data[_GUEST_HIDE_NEW_KEY] = bool(hide)
            _write_settings_atomic_unlocked(data)
            return bool(hide)
        except Exception:
            return False
