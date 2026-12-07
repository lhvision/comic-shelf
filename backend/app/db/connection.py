from __future__ import annotations

import sqlite3
import threading
import weakref
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

from ..config import DATA_DIR

DEFAULT_DB_PATH = DATA_DIR / "comic_shelf.db"
_DB_PATH: Path = DEFAULT_DB_PATH
_DATA_DIR: Path = DATA_DIR

DEFAULT_DIALOGUE_DB_PATH = DATA_DIR / "comic_dialogues.db"
_DIALOGUE_DB_PATH: Path = DEFAULT_DIALOGUE_DB_PATH

# 16 MiB SQLite page cache & 256 MiB shared mmap per persistent thread-local connection
_SQLITE_CACHE_SIZE_KB = -16000
_SQLITE_MMAP_SIZE_BYTES = 268435456
_SQLITE_BUSY_TIMEOUT_MS = 15_000


class _PooledSlot:
    """Thread-owned SQLite connection handle with generation tracking for safe invalidation."""

    __slots__ = ("__weakref__", "closed", "conn", "conn_seq", "gen", "in_use", "path")

    def __init__(self, conn: sqlite3.Connection, path: Path, gen: int, conn_seq: int) -> None:
        self.conn = conn
        self.path = path
        self.gen = gen
        self.conn_seq = conn_seq
        self.in_use = False
        self.closed = False

    def _close_conn(self) -> None:
        try:
            self.conn.close()
        except sqlite3.Error:
            pass

    def __del__(self) -> None:
        # 自动回收已结束工作线程遗留的连接，且不拿 pool._lock 避免 GC 在持锁期重入死锁
        if not self.closed:
            self.closed = True
            self._close_conn()


class _ConnectionPool:
    """Lightweight thread-local SQLite connection pool with generation-based invalidation."""

    def __init__(self, *, ensure_parent_dir: bool = False) -> None:
        self._ensure_parent_dir = ensure_parent_dir
        self._lock = threading.Lock()
        self._local = threading.local()
        self._slots: weakref.WeakSet[_PooledSlot] = weakref.WeakSet()
        self._gen = 0
        self._write_gen = 0
        self._conn_seq = 0

    def write_gen(self) -> int:
        return self._write_gen

    def bump_write_gen(self) -> None:
        with self._lock:
            self._write_gen += 1

    def _next_conn_seq(self) -> int:
        with self._lock:
            self._conn_seq += 1
            return self._conn_seq

    def _active_seqs(self) -> dict[int, int]:
        seqs: dict[int, int] | None = getattr(self._local, "active_seqs", None)
        if seqs is None:
            seqs = {}
            self._local.active_seqs = seqs
        return seqs

    def active_conn_seq(self, conn: sqlite3.Connection | None = None) -> int:
        """返回指定（或当前线程活跃）连接的单调递增序号，用于缓存键隔离。"""
        if conn is None:
            return int(getattr(self._local, "active_conn_seq", 0))
        seqs: dict[int, int] | None = getattr(self._local, "active_seqs", None)
        if seqs is not None and (seq := seqs.get(id(conn))) is not None:
            return seq
        slot: _PooledSlot | None = getattr(self._local, "slot", None)
        if slot is not None and slot.conn is conn:
            return slot.conn_seq
        return -id(conn)

    def close_all(self) -> None:
        """Invalidate and close all idle pooled connections across threads (active ones close on exit)."""
        to_close: list[_PooledSlot] = []
        with self._lock:
            self._gen += 1
            self._write_gen += 1
            for slot in list(self._slots):
                if not slot.in_use:
                    self._slots.discard(slot)
                    if not slot.closed:
                        slot.closed = True
                        to_close.append(slot)
        for slot in to_close:
            slot._close_conn()

    def _open_connection(self, path: Path, *, fresh: bool) -> sqlite3.Connection:
        if self._ensure_parent_dir:
            path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(path, timeout=_SQLITE_BUSY_TIMEOUT_MS / 1000.0, check_same_thread=False)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA synchronous = NORMAL")
            conn.execute(f"PRAGMA busy_timeout = {_SQLITE_BUSY_TIMEOUT_MS}")
            conn.execute(f"PRAGMA mmap_size = {_SQLITE_MMAP_SIZE_BYTES}")
            conn.execute(f"PRAGMA cache_size = {_SQLITE_CACHE_SIZE_KB}")
            if not fresh:
                conn.execute("PRAGMA temp_store = MEMORY")
        except BaseException:
            conn.close()
            raise
        return conn

    @contextmanager
    def acquire(self, path: Path, *, fresh: bool = False) -> Generator[sqlite3.Connection]:
        slot: _PooledSlot | None = getattr(self._local, "slot", None)
        if fresh or (slot is not None and slot.in_use):
            # fresh=True 或同线程重入（嵌套 with get_db()）：独立短连接隔离事务边界，防内层 commit 提前提交外层
            conn = self._open_connection(path, fresh=True)
            active_seqs = self._active_seqs()
            prev_seq = getattr(self._local, "active_conn_seq", 0)
            before_changes = 0
            try:
                conn_seq = self._next_conn_seq()
                active_seqs[id(conn)] = conn_seq
                self._local.active_conn_seq = conn_seq
                before_changes = conn.total_changes
                with conn:
                    yield conn
            finally:
                active_seqs.pop(id(conn), None)
                self._local.active_conn_seq = prev_seq
                changed = False
                try:
                    changed = conn.total_changes != before_changes
                except sqlite3.Error:
                    pass
                try:
                    conn.close()
                except sqlite3.Error:
                    pass
                if changed:
                    self.bump_write_gen()
            return

        stale: _PooledSlot | None = None
        open_gen = 0
        with self._lock:
            cur_gen = self._gen
            if slot is not None and (slot.closed or slot.gen != cur_gen or slot.path != path):
                self._slots.discard(slot)
                if not slot.closed:
                    slot.closed = True
                    stale = slot
                slot = None
                self._local.slot = None

            if slot is not None:
                slot.in_use = True
            else:
                open_gen = cur_gen

        if stale is not None:
            stale._close_conn()

        if slot is None:
            conn = self._open_connection(path, fresh=False)
            with self._lock:
                self._conn_seq += 1
                slot = _PooledSlot(conn, path, open_gen, self._conn_seq)
                slot.in_use = True
                self._slots.add(slot)
            self._local.slot = slot

        conn = slot.conn
        active_seqs = self._active_seqs()
        prev_seq = getattr(self._local, "active_conn_seq", 0)
        before_changes = 0
        should_close = False
        try:
            active_seqs[id(conn)] = slot.conn_seq
            self._local.active_conn_seq = slot.conn_seq
            before_changes = conn.total_changes
            with conn:
                yield conn
        finally:
            active_seqs.pop(id(conn), None)
            self._local.active_conn_seq = prev_seq
            conn_broken = False
            try:
                if conn.in_transaction:
                    conn.rollback()
            except sqlite3.Error:
                conn_broken = True
            changed = False
            if not conn_broken:
                try:
                    changed = conn.total_changes != before_changes
                except sqlite3.Error:
                    conn_broken = True
            with self._lock:
                if changed:
                    self._write_gen += 1
                slot.in_use = False
                if conn_broken or slot.gen != self._gen or slot.path != path or slot.closed:
                    self._slots.discard(slot)
                    if getattr(self._local, "slot", None) is slot:
                        self._local.slot = None
                    if not slot.closed:
                        slot.closed = True
                        should_close = True
            if should_close:
                slot._close_conn()


_main_pool = _ConnectionPool(ensure_parent_dir=False)
_dialogue_pool = _ConnectionPool(ensure_parent_dir=True)


def close_db_connections() -> None:
    """关闭所有空闲主库池化连接（切库、建表重载或停机时调用）。"""
    _main_pool.close_all()


def close_dialogue_db_connections() -> None:
    """关闭所有空闲台词库池化连接（切库、建表重载或停机时调用）。"""
    _dialogue_pool.close_all()


def close_all_db_connections() -> None:
    """关闭主库与台词库的全部空闲池化连接（应用停机时调用）。"""
    _main_pool.close_all()
    _dialogue_pool.close_all()


def get_dialogue_write_gen() -> int:
    """返回本进程台词库的写变更代数，供状态缓存感知任意事务/裸 SQL 改动。"""
    return _dialogue_pool.write_gen()


def get_active_dialogue_conn_seq(conn: sqlite3.Connection | None = None) -> int:
    """返回台词库连接的单调递增序号，消除 fresh 连接地址复用导致的线程缓存键碰撞。"""
    return _dialogue_pool.active_conn_seq(conn)


def get_data_dir() -> Path:
    """当前生效的数据目录（台词伴生文件从它下面的 library/ 读取）。"""
    return _DATA_DIR


def set_data_dir(path: Path) -> None:
    """重定向数据目录，供测试使用；与 set_db_path() 一样必须显式调用，不要给模块属性赋值。"""
    global _DATA_DIR
    _DATA_DIR = Path(path)


def set_db_path(path: Path) -> None:
    global _DB_PATH, _DIALOGUE_DB_PATH
    _DB_PATH = path
    if "comic_shelf" in path.name:
        _DIALOGUE_DB_PATH = path.parent / path.name.replace("comic_shelf", "comic_dialogues")
    else:
        _DIALOGUE_DB_PATH = path.parent / f"{path.stem}_dialogues.db"
    close_all_db_connections()
    try:
        from .index import invalidate_facets_cache

        invalidate_facets_cache(force=True)
    except ImportError:
        pass
    try:
        from .passes import invalidate_auth_session_cache

        invalidate_auth_session_cache()
    except ImportError:
        pass


def get_db_path() -> Path:
    return _DB_PATH


def set_dialogue_db_path(path: Path) -> None:
    global _DIALOGUE_DB_PATH
    _DIALOGUE_DB_PATH = path
    close_dialogue_db_connections()


def get_dialogue_db_path() -> Path:
    return _DIALOGUE_DB_PATH


@contextmanager
def get_dialogue_db(*, fresh: bool = False) -> Generator[sqlite3.Connection]:
    with _dialogue_pool.acquire(_DIALOGUE_DB_PATH, fresh=fresh) as conn:
        yield conn


@contextmanager
def get_db(*, fresh: bool = False) -> Generator[sqlite3.Connection]:
    with _main_pool.acquire(_DB_PATH, fresh=fresh) as conn:
        yield conn


def _escape_like(text: str) -> str:
    """转义 SQLite LIKE 查询中的特殊通配符 %、_ 与转义符自身。"""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
