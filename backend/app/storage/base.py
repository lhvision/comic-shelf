"""Base storage provider, filesystem directory mapping, thread synchronization, and metadata persistence."""

from __future__ import annotations

import copy
import datetime
import json
import logging
import os
import shutil
import threading
import uuid
import weakref
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from pydantic import BaseModel

from ..config import (
    COVER_THUMB_WIDTH,
    DATA_DIR,
    LIBRARY_DIR,
)
from ..formatting import format_count, is_comic_completed
from ..models import (
    Chapter,
    ComicMeta,
    CompactComicDetail,
    CompactComicMeta,
    DiscoveryFeed,
    FetchedComic,
    PageRecord,
    RemotePage,
    encode_compact_meta,
)
from .media import read_image_size
from .utils import (
    CURRENT_DECODE_VERSION,
    _find_page,
    _next_monotonic_timestamp,
    _safe_name,
    _write_json_atomic,
)

logger = logging.getLogger(__name__)


class _RemoteManifest(BaseModel):
    """Internal schema for single-pass Rust JSON parsing/serialization of ``remote.json``."""

    decode_version: int | None = 1
    remote_pages: list[RemotePage] | None = None


def _env_int(name: str, default: int, minimum: int) -> int:
    try:
        return max(minimum, int(os.getenv(name, str(default))))
    except ValueError:
        return max(minimum, default)


_META_CACHE_MAX = _env_int("COMIC_SHELF_META_CACHE_MAX", 128, 16)
_FETCHED_CACHE_MAX = _env_int("COMIC_SHELF_FETCHED_CACHE_MAX", 32, 8)
_COVER_META_CACHE_MAX = _env_int("COMIC_SHELF_COVER_META_CACHE_MAX", 4096, 256)


class ComicStoreBase:
    """Base repository managing filesystem directory structures, thread locks, and album metadata."""

    def __init__(self, root: Path = LIBRARY_DIR) -> None:
        self.root = root
        self._page_locks: weakref.WeakValueDictionary[tuple[str, str, int] | tuple[str, str], threading.RLock] = (
            weakref.WeakValueDictionary()
        )
        self._locks_guard = threading.Lock()
        self._meta_cache_max = _META_CACHE_MAX
        self._fetched_cache_max = _FETCHED_CACHE_MAX
        self._cover_meta_cache_max = _COVER_META_CACHE_MAX
        self._meta_cache: OrderedDict[tuple[str, str], tuple[tuple[int, int, int], ComicMeta]] = OrderedDict()
        self._compact_detail_cache: OrderedDict[
            tuple[str, str], tuple[ComicMeta, CompactComicMeta, int, bool, list[str]]
        ] = OrderedDict()
        self._cover_meta_cache: OrderedDict[tuple[str, str], tuple[tuple[int, int, int], tuple[bool, int, int]]] = (
            OrderedDict()
        )
        self._shared_meta_refs: dict[int, weakref.ref[ComicMeta]] = {}
        self._fetched_cache: OrderedDict[
            tuple[str, str], tuple[tuple[int, int, int] | None, list[RemotePage], ComicMeta, FetchedComic]
        ] = OrderedDict()
        self._cache_guard = threading.RLock()
        self._batch_states: dict[tuple[str, str], dict[str, Any]] = {}
        self._batch_guard = threading.Lock()
        self._cover_executor = ThreadPoolExecutor(
            max_workers=int(os.getenv("COMIC_SHELF_COVER_CONCURRENCY", "2")),
            thread_name_prefix="cover-worker",
        )
        self._dim_backfill_inflight: set[tuple[str, str]] = set()
        self._dim_backfill_last_run: dict[tuple[str, str], float] = {}
        self._dim_backfill_guard = threading.Lock()
        self._dim_backfill_executor = ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="dim-backfill",
        )
        self._download_waiters: dict[tuple[str, str, int], threading.Event] = {}

    def shutdown(self) -> None:
        """优雅关停后台执行器（封面预热与宽高回填）：取消未开始的排队任务并等待当前任务写盘结束。"""
        try:
            self._cover_executor.shutdown(wait=True, cancel_futures=True)
        finally:
            self._dim_backfill_executor.shutdown(wait=True, cancel_futures=True)

    # ------------------------------------------------------------------
    # paths
    # ------------------------------------------------------------------
    @staticmethod
    def _safe(value: str) -> str:
        return _safe_name(value)

    @classmethod
    def _is_canonical_key(cls, source: str, source_id: str) -> bool:
        return bool(source and source_id and source == cls._safe(source) and source_id == cls._safe(source_id))

    def comic_dir(self, source: str, source_id: str) -> Path:
        return self.root / self._safe(source) / self._safe(source_id)

    def album_path(self, source: str, source_id: str) -> Path:
        return self.comic_dir(source, source_id) / "album.json"

    def remote_path(self, source: str, source_id: str) -> Path:
        return self.comic_dir(source, source_id) / "remote.json"

    def pages_dir(self, source: str, source_id: str) -> Path:
        return self.comic_dir(source, source_id) / "pages"

    def covers_dir(self, source: str, source_id: str) -> Path:
        return self.comic_dir(source, source_id) / "covers"

    def page_path(self, meta: ComicMeta, index: int) -> Path:
        page = _find_page(meta.pages, index)
        if page is not None:
            return self._chapter_page_path(meta, page)
        return self.pages_dir(meta.source, meta.source_id) / f"{index:05d}.webp"

    def _chapter_page_path(self, meta: ComicMeta, page: PageRecord) -> Path:
        """Route a page to ``pages/<chapter>/<file>`` for multi-chapter albums,
        or the legacy flat ``pages/<file>`` layout for single-chapter albums."""
        base = self.pages_dir(meta.source, meta.source_id)
        filename = Path(page.file).name or f"{page.index:05d}.webp"
        if page.chapter:
            return base / self._safe(page.chapter) / filename
        return base / filename

    def cover_file_path(
        self, source: str, source_id: str, index: int, width: int | None = None, ext: str = "jpg"
    ) -> Path:
        clean_ext = "webp" if ext.lower().lstrip(".") == "webp" else "jpg"
        suffix = f".{clean_ext}"
        if width and 0 < width <= COVER_THUMB_WIDTH:
            return self.covers_dir(source, source_id) / f"{index:03d}_{width}{suffix}"
        return self.covers_dir(source, source_id) / f"{index:03d}{suffix}"

    def cover_path(self, meta: ComicMeta, index: int, width: int | None = None, ext: str = "jpg") -> Path:
        return self.cover_file_path(meta.source, meta.source_id, index, width, ext=ext)

    def thumbs_dir(self, source: str, source_id: str) -> Path:
        return self.comic_dir(source, source_id) / "thumbs"

    def page_thumb_path(self, meta: ComicMeta, index: int, ext: str = "webp") -> Path:
        page = _find_page(meta.pages, index)
        if page is not None:
            return self._chapter_thumb_path(meta, page, ext=ext)
        clean_ext = "webp" if ext.lower().lstrip(".") == "webp" else "jpg"
        return self.thumbs_dir(meta.source, meta.source_id) / f"{index:05d}.{clean_ext}"

    def _chapter_thumb_path(self, meta: ComicMeta, page: PageRecord, ext: str = "webp") -> Path:
        clean_ext = "webp" if ext.lower().lstrip(".") == "webp" else "jpg"
        filename = f"{page.index:05d}.{clean_ext}"
        if page.chapter:
            return self.thumbs_dir(meta.source, meta.source_id) / self._safe(page.chapter) / filename
        return self.thumbs_dir(meta.source, meta.source_id) / filename

    def chapter_covers_dir(self, source: str, source_id: str) -> Path:
        return self.covers_dir(source, source_id) / "chapters"

    def chapter_cover_path(self, meta: ComicMeta, chapter: Chapter, width: int | None = None, ext: str = "jpg") -> Path:
        clean_ext = "webp" if ext.lower().lstrip(".") == "webp" else "jpg"
        suffix = f".{clean_ext}"
        if width and 0 < width <= COVER_THUMB_WIDTH:
            return self.chapter_covers_dir(meta.source, meta.source_id) / f"{self._safe(chapter.id)}_{width}{suffix}"
        return self.chapter_covers_dir(meta.source, meta.source_id) / f"{self._safe(chapter.id)}{suffix}"

    def _unlink_chapter_cover_variants(self, meta: ComicMeta, chapter: Chapter) -> None:
        for ext in ("jpg", "webp"):
            for width in (None, COVER_THUMB_WIDTH):
                self.chapter_cover_path(meta, chapter, width, ext=ext).unlink(missing_ok=True)

    def _reindex_chapter_thumbs(
        self,
        source: str,
        source_id: str,
        old_pages: list[PageRecord],
        new_pages: list[PageRecord],
        skipped_chapters: set[str] | None = None,
    ) -> None:
        """Two-phase rename of existing chapter thumbnails whose global ``page.index`` shifted."""
        skip = skipped_chapters or set()
        old_index_map: dict[tuple[str, str], int] = {
            (p.chapter, Path(p.file).name): p.index for p in old_pages if p.chapter and p.chapter not in skip
        }
        if not old_index_map:
            return

        moves: list[tuple[str, int, int]] = []
        for p in new_pages:
            if not p.chapter or p.chapter in skip:
                continue
            old_idx = old_index_map.get((p.chapter, Path(p.file).name))
            if old_idx is not None and old_idx != p.index:
                moves.append((p.chapter, old_idx, p.index))
        if not moves:
            return

        thumbs_root = self.thumbs_dir(source, source_id)
        if not thumbs_root.is_dir():
            return

        pid = os.getpid()
        staged: list[tuple[Path, Path]] = []
        for cid, old_idx, new_idx in moves:
            chap_thumb_dir = thumbs_root / self._safe(cid)
            if not chap_thumb_dir.is_dir():
                continue
            for ext in ("webp", "jpg"):
                src_thumb = chap_thumb_dir / f"{old_idx:05d}.{ext}"
                if src_thumb.exists():
                    tmp_thumb = chap_thumb_dir / f".reindex.{pid}.{new_idx:05d}.{ext}"
                    dst_thumb = chap_thumb_dir / f"{new_idx:05d}.{ext}"
                    try:
                        os.replace(src_thumb, tmp_thumb)
                        staged.append((tmp_thumb, dst_thumb))
                    except OSError:
                        pass

        for tmp_thumb, dst_thumb in staged:
            try:
                os.replace(tmp_thumb, dst_thumb)
            except OSError:
                tmp_thumb.unlink(missing_ok=True)

    # ------------------------------------------------------------------
    # polymorphic mixin hooks & defaults
    # ------------------------------------------------------------------
    def cached_page_count(self, meta: ComicMeta) -> int:
        return sum(1 for page in meta.pages if page.cached)

    def reconcile_cached_pages(
        self,
        meta: ComicMeta,
        *,
        backfill_dims: bool = True,
        verify_existing: bool = False,
        persist_cached: bool = False,
    ) -> int:
        return self.cached_page_count(meta)

    @staticmethod
    def _scan_nonempty_filenames(parent_dir: Path) -> set[str]:
        return set()

    def schedule_dimension_backfill(self, source: str, source_id: str) -> bool:
        return False

    def _migrate_flat_to_chapter(self, meta: ComicMeta, first_chapter_id: str) -> list[tuple[Path, Path]]:
        return []

    def _migrate_decode_v2(
        self,
        meta: ComicMeta,
        pages: list[RemotePage],
        remote_path: Path,
        data: dict,
    ) -> None:
        pass

    def ensure_webp_cover(
        self,
        meta: ComicMeta,
        fetched: FetchedComic | None = None,
        index: int = 1,
        width: int | None = None,
    ) -> Path:
        return self.cover_path(meta, index, width, ext="webp")

    # ------------------------------------------------------------------
    # locks & cache
    # ------------------------------------------------------------------
    @contextmanager
    def _lock_for(self, source: str, source_id: str):
        """保留线程重入锁，并与本机 OCR 索引提交共用书籍文件锁。"""
        from ..ocr.assets import comic_asset_lock

        safe_src, safe_sid = self._safe(source), self._safe(source_id)
        key = (safe_src, safe_sid)
        with self._locks_guard:
            lock = self._page_locks.get(key)
            if lock is None:
                lock = threading.RLock()
                self._page_locks[key] = lock
        with lock, comic_asset_lock(self.root, safe_src, safe_sid):
            yield

    def _lock_for_page(self, source: str, source_id: str, index: int) -> threading.RLock:
        key = (self._safe(source), self._safe(source_id), index)
        with self._locks_guard:
            lock = self._page_locks.get(key)
            if lock is None:
                lock = threading.RLock()
                self._page_locks[key] = lock
            return lock

    def _claim_page_download(self, source: str, source_id: str, index: int) -> tuple[threading.Event, bool]:
        key = (self._safe(source), self._safe(source_id), index)
        with self._locks_guard:
            existing = self._download_waiters.get(key)
            if existing is not None:
                return existing, False
            event = threading.Event()
            self._download_waiters[key] = event
            return event, True

    def _release_page_download(self, source: str, source_id: str, index: int, event: threading.Event) -> None:
        key = (self._safe(source), self._safe(source_id), index)
        with self._locks_guard:
            if self._download_waiters.get(key) is event:
                self._download_waiters.pop(key, None)
        event.set()

    _SAVE_MARKER = ".in-progress"
    _REPLACED_DIR = "replaced"
    _REPLACED_REL = "replaced.rel"
    _WORK_DIR_NAME = ".work"
    _COMIC_REL = "comic.rel"

    def _work_dir(self) -> Path:
        return self.root / self._WORK_DIR_NAME

    def _ensure_work_dir(self) -> Path:
        path = self._work_dir()
        path.mkdir(exist_ok=True)
        return path

    def _new_work_path(self, prefix: str) -> Path:
        return self._ensure_work_dir() / f"{prefix}-{uuid.uuid4().hex}"

    def _new_work_item(self, prefix: str) -> Path:
        path = self._new_work_path(prefix)
        path.mkdir()
        return path

    def _write_work_comic_rel(self, work_item: Path, source: str, source_id: str) -> None:
        (work_item / self._COMIC_REL).write_text(f"{source}\n{source_id}\n", encoding="utf-8")

    def _comic_dir_from_work_item(self, work_item: Path) -> Path | None:
        rel_file = work_item / self._COMIC_REL
        if not rel_file.exists():
            return None
        lines = [line.strip() for line in rel_file.read_text(encoding="utf-8").splitlines() if line.strip()]
        if len(lines) < 2:
            return None
        source, source_id = lines[0], lines[1]
        if (
            not source
            or not source_id
            or source.startswith(".")
            or source_id.startswith(".")
            or "/" in source
            or "/" in source_id
            or ".." in source
            or ".." in source_id
        ):
            return None
        return self.comic_dir(source, source_id)

    def _begin_metadata_backup(self, album_path: Path, remote_path: Path) -> Path:
        album_path.parent.mkdir(parents=True, exist_ok=True)
        source_id = album_path.parent.name
        source = album_path.parent.parent.name
        backup_dir = self._new_work_item(".save")
        try:
            self._write_work_comic_rel(backup_dir, source, source_id)
            for path in (remote_path, album_path):
                if path.exists():
                    shutil.copy2(path, backup_dir / path.name)
            (backup_dir / self._SAVE_MARKER).write_bytes(b"")
        except OSError:
            shutil.rmtree(backup_dir, ignore_errors=True)
            raise
        return backup_dir

    def _rollback_metadata_backup(
        self,
        backup_dir: Path,
        paths: tuple[Path, Path],
        source: str,
        source_id: str,
        moved: list[tuple[Path, Path]] | None = None,
    ) -> None:
        with self._cache_guard:
            self._evict_meta_caches_unlocked(source, source_id, include_fetched=True)
        for original, destination in reversed(moved or []):
            destination.replace(original)
        for path in paths:
            backup = backup_dir / path.name
            if backup.exists():
                shutil.copy2(backup, path)
            else:
                path.unlink(missing_ok=True)
        self._restore_replaced_dir(backup_dir)
        (backup_dir / self._SAVE_MARKER).unlink(missing_ok=True)
        shutil.rmtree(backup_dir, ignore_errors=True)

    def _finish_metadata_backup(self, backup_dir: Path) -> None:
        (backup_dir / self._SAVE_MARKER).unlink(missing_ok=True)
        shutil.rmtree(backup_dir, ignore_errors=True)

    def _stash_replaced_dir(self, backup_dir: Path, live: Path) -> None:
        comic_dir = self._comic_dir_from_work_item(backup_dir)
        if comic_dir is None:
            raise RuntimeError(f"save backup missing comic pointer: {backup_dir}")
        rel = live.resolve().relative_to(comic_dir.resolve()).as_posix()
        existed = live.exists()
        (backup_dir / self._REPLACED_REL).write_text(f"{rel}\n{int(existed)}\n", encoding="utf-8")
        if existed:
            live.rename(backup_dir / self._REPLACED_DIR)

    def _restore_replaced_dir(self, backup_dir: Path) -> None:
        rel_file = backup_dir / self._REPLACED_REL
        if not rel_file.exists():
            return
        lines = [line.strip() for line in rel_file.read_text(encoding="utf-8").splitlines() if line.strip()]
        if not lines:
            return
        rel = lines[0]
        existed = True if len(lines) < 2 else lines[1] == "1"
        if not rel or rel.startswith("/") or ".." in Path(rel).parts:
            return
        comic_dir = self._comic_dir_from_work_item(backup_dir)
        if comic_dir is None:
            return
        live = comic_dir / rel
        stash = backup_dir / self._REPLACED_DIR
        if stash.exists():
            if live.exists():
                shutil.rmtree(live)
            live.parent.mkdir(parents=True, exist_ok=True)
            stash.rename(live)
        elif not existed and live.exists():
            shutil.rmtree(live)

    def _replace_live_with_staging(self, backup_dir: Path, staging: Path, live: Path) -> None:
        self._stash_replaced_dir(backup_dir, live)
        staging.rename(live)

    def _restore_flat_layout_files(self, meta: ComicMeta) -> None:
        if meta.chapters:
            return
        for directory in (
            self.pages_dir(meta.source, meta.source_id),
            self.thumbs_dir(meta.source, meta.source_id),
        ):
            if not directory.is_dir():
                continue
            for child in list(directory.iterdir()):
                if not child.is_dir() or child.name.startswith("."):
                    continue
                for item in list(child.iterdir()):
                    if item.is_file():
                        destination = directory / item.name
                        if not destination.exists():
                            item.replace(destination)
                try:
                    child.rmdir()
                except OSError:
                    pass

    def recover_interrupted_saves(self) -> None:
        """Restore interrupted saves from library/.work; do not walk comic trees."""
        work = self._work_dir()
        if not work.is_dir():
            return
        failures: list[str] = []
        for backup_dir in sorted(path for path in work.iterdir() if path.is_dir() and not path.is_symlink()):
            name = backup_dir.name
            if name.startswith((".deleted-", ".tmp_")):
                shutil.rmtree(backup_dir, ignore_errors=True)
                continue
            if not name.startswith(".save-"):
                continue
            comic_dir = self._comic_dir_from_work_item(backup_dir)
            if comic_dir is None:
                logger.warning("Removing leftover save backup with no comic pointer: %s", backup_dir)
                shutil.rmtree(backup_dir, ignore_errors=True)
                continue
            source = comic_dir.parent.name
            source_id = comic_dir.name
            marker = backup_dir / self._SAVE_MARKER
            with self._lock_for(source, source_id):
                if not marker.exists():
                    logger.warning("Removing leftover backup after a finished save: %s", backup_dir)
                    shutil.rmtree(backup_dir, ignore_errors=True)
                    continue
                logger.warning("Restoring interrupted save for %s/%s from %s", source, source_id, backup_dir)
                try:
                    had_album = (backup_dir / "album.json").exists()
                    for name in ("remote.json", "album.json"):
                        src = backup_dir / name
                        dest = comic_dir / name
                        if src.exists():
                            shutil.copy2(src, dest)
                        else:
                            dest.unlink(missing_ok=True)
                    if (backup_dir / self._REPLACED_REL).exists():
                        self._restore_replaced_dir(backup_dir)
                    album_path = comic_dir / "album.json"
                    if album_path.exists() and not (backup_dir / self._REPLACED_REL).exists():
                        meta = ComicMeta.model_validate(json.loads(album_path.read_text(encoding="utf-8")))
                        self._restore_flat_layout_files(meta)
                    shutil.rmtree(backup_dir, ignore_errors=True)
                    if not had_album and not album_path.exists():
                        shutil.rmtree(comic_dir, ignore_errors=True)
                        continue
                except Exception:
                    logger.exception("Could not restore %s; leaving it for the next startup", backup_dir)
                    failures.append(str(backup_dir))
                    continue
                self._invalidate_cache(source, source_id)
        if failures:
            raise RuntimeError("Could not restore interrupted saves: " + ", ".join(failures))

    def upsert_index_row(self, meta: ComicMeta, mtime: float) -> None:
        """把一本书的元数据写进 SQLite 影子索引（书架分页、筛选与镜像查重都读它）。"""
        from ..db import upsert_comic_index

        cached_pages = self.cached_page_count(meta)
        upsert_comic_index(
            {
                "source": meta.source,
                "source_id": meta.source_id,
                "display_id": meta.display_id,
                "title": meta.title,
                "authors_json": json.dumps(meta.authors, ensure_ascii=False),
                "works_json": json.dumps(meta.works, ensure_ascii=False),
                "actors_json": json.dumps(meta.actors, ensure_ascii=False),
                "tags_json": json.dumps(meta.tags, ensure_ascii=False),
                "chapter_titles_json": json.dumps([c.title for c in meta.chapters], ensure_ascii=False),
                "page_count": meta.page_count,
                "cached_pages": cached_pages,
                "cover_count": meta.cover_count,
                "cover_indices_json": json.dumps(meta.cover_indices, ensure_ascii=False),
                "views": str(meta.views),
                "likes": str(meta.likes),
                "uploaded_at": meta.published_at,
                "published_at": meta.published_at,
                "updated_at": meta.updated_at,
                "imported_at": meta.imported_at,
                "hidden_from_guest": 1 if getattr(meta, "hidden_from_guest", False) else 0,
                "mtime": mtime,
                "auto_update_interval_days": getattr(meta, "auto_update_interval_days", 15),
                "last_auto_checked_at": getattr(meta, "last_auto_checked_at", ""),
            }
        )

    @staticmethod
    def _stat_stamp_and_mtime(path: Path) -> tuple[tuple[int, int, int], float] | None:
        """Single-syscall file identity stamp (inode, mtime_ns, size) and float mtime."""
        try:
            st = path.stat()
            return ((st.st_ino, st.st_mtime_ns, st.st_size), st.st_mtime)
        except OSError:
            return None

    @staticmethod
    def _stat_stamp(path: Path) -> tuple[int, int, int] | None:
        """Single-syscall file identity stamp (inode, mtime_ns, size) for lock-free cache validation."""
        res = ComicStoreBase._stat_stamp_and_mtime(path)
        return res[0] if res is not None else None

    @staticmethod
    def _cover_meta_from_meta(meta: ComicMeta) -> tuple[bool, int, int]:
        max_covers = len(meta.cover_indices) if meta.cover_indices else meta.cover_count
        return (bool(getattr(meta, "hidden_from_guest", False)), int(meta.page_count), int(max_covers))

    def _evict_meta_caches_unlocked(
        self,
        source: str,
        source_id: str,
        *,
        include_fetched: bool = False,
    ) -> None:
        """从元数据关联内存缓存中统一剔除指定作品（调用方需持有 _cache_guard）。"""
        key = (source, source_id)
        self._meta_cache.pop(key, None)
        self._compact_detail_cache.pop(key, None)
        self._cover_meta_cache.pop(key, None)
        if include_fetched:
            self._fetched_cache.pop(key, None)

    def _cache_cover_meta_unlocked(
        self,
        source: str,
        source_id: str,
        stamp: tuple[int, int, int],
        cover_meta: tuple[bool, int, int],
    ) -> None:
        """写入有界封面轻量元数据缓存（调用方需持有 _cache_guard）。"""
        key = (source, source_id)
        self._cover_meta_cache[key] = (stamp, cover_meta)
        self._cover_meta_cache.move_to_end(key)
        while len(self._cover_meta_cache) > self._cover_meta_cache_max:
            self._cover_meta_cache.popitem(last=False)

    def _cache_meta_unlocked(self, source: str, source_id: str, stamp: tuple[int, int, int], meta: ComicMeta) -> None:
        """登记共享只读快照并写入有界 LRU _meta_cache（调用方需持有 _cache_guard）。

        历史快照与当前快照通过 _copy_meta_with_page_updates 结构共享未变动页的 PageRecord，
        因此凡进入过 _meta_cache 的实例在其存活期内一律视为不可原地修改的共享快照。
        """
        meta_id = id(meta)
        existing_ref = self._shared_meta_refs.get(meta_id)
        if existing_ref is None or existing_ref() is not meta:

            def _evict_ref(ref: weakref.ref[ComicMeta], key: int = meta_id) -> None:
                with self._cache_guard:
                    if self._shared_meta_refs.get(key) is ref:
                        self._shared_meta_refs.pop(key, None)

            self._shared_meta_refs[meta_id] = weakref.ref(meta, _evict_ref)
        canonical_src, canonical_sid = meta.source, meta.source_id
        key = (canonical_src, canonical_sid)
        self._meta_cache[key] = (stamp, meta)
        self._compact_detail_cache.pop(key, None)
        self._meta_cache.move_to_end(key)
        while len(self._meta_cache) > self._meta_cache_max:
            evicted_key, _ = self._meta_cache.popitem(last=False)
            self._compact_detail_cache.pop(evicted_key, None)
        self._cache_cover_meta_unlocked(canonical_src, canonical_sid, stamp, self._cover_meta_from_meta(meta))

    def _cache_fetched_unlocked(
        self,
        source: str,
        source_id: str,
        remote_stamp: tuple[int, int, int] | None,
        pages: list[RemotePage],
        meta: ComicMeta,
        fetched: FetchedComic,
    ) -> None:
        """写入有界 LRU _fetched_cache（调用方需持有 _cache_guard）。"""
        key = (meta.source, meta.source_id)
        self._fetched_cache[key] = (remote_stamp, pages, meta, fetched)
        self._fetched_cache.move_to_end(key)
        while len(self._fetched_cache) > self._fetched_cache_max:
            self._fetched_cache.popitem(last=False)

    def load_cover_meta(self, source: str, source_id: str) -> tuple[bool, int, int] | None:
        """轻量读取封面校验所需的 (hidden_from_guest, page_count, max_covers)。

        优先命中轻量内存缓存与 SQLite 影子索引，避免书架滚动加载数千本千页漫画封面时
        反复解析完整 album.json 或冲刷 _meta_cache。
        """
        if not self._is_canonical_key(source, source_id):
            return None
        path = self.album_path(source, source_id)
        stat_res = self._stat_stamp_and_mtime(path)
        key = (source, source_id)
        if stat_res is None:
            with self._cache_guard:
                self._cover_meta_cache.pop(key, None)
            return None
        stamp, album_mtime = stat_res

        with self._cache_guard:
            cached_cover = self._cover_meta_cache.get(key)
            if cached_cover is not None and cached_cover[0] == stamp:
                self._cover_meta_cache.move_to_end(key)
                return cached_cover[1]
            cached_meta = self._meta_cache.get(key)
            if cached_meta is not None and cached_meta[0] == stamp:
                if cached_meta[1].source != source or cached_meta[1].source_id != source_id:
                    return None
                cover_meta = self._cover_meta_from_meta(cached_meta[1])
                self._cache_cover_meta_unlocked(source, source_id, stamp, cover_meta)
                return cover_meta

        try:
            from ..db import get_comic_cover_index_row

            row = get_comic_cover_index_row(source, source_id)
        except Exception:
            row = None

        if row is not None and row.get("source_id", source_id) == source_id and row.get("source", source) == source:
            row_mtime = float(row.get("mtime") or 0.0)
            if row_mtime > 0.0 and row_mtime == album_mtime:
                cover_indices: list[Any] = []
                raw_indices = row.get("cover_indices_json")
                if raw_indices:
                    try:
                        parsed = json.loads(raw_indices)
                        if isinstance(parsed, list):
                            cover_indices = parsed
                    except ValueError:
                        pass
                cover_count = int(row.get("cover_count") or 0)
                max_covers = len(cover_indices) if cover_indices else cover_count
                cover_meta = (bool(row.get("hidden_from_guest")), int(row.get("page_count") or 0), max_covers)
                with self._cache_guard:
                    existing = self._cover_meta_cache.get(key)
                    if existing is None or existing[0] == stamp or self._stat_stamp(path) == stamp:
                        self._cache_cover_meta_unlocked(source, source_id, stamp, cover_meta)
                return cover_meta

        meta = self.load_meta(source, source_id)
        if meta is None:
            return None
        return self._cover_meta_from_meta(meta)

    def _commit_written_meta(
        self,
        meta: ComicMeta,
        *,
        remote_pages: list[RemotePage] | None = None,
        keep_fetched: bool = False,
    ) -> None:
        """Populate in-memory caches and SQLite index directly after writing ``album.json`` without re-reading disk."""
        source, source_id = meta.source, meta.source_id
        key = (source, source_id)
        album_path = self.album_path(source, source_id)
        stat_res = self._stat_stamp_and_mtime(album_path)
        with self._dim_backfill_guard:
            self._dim_backfill_last_run.pop(key, None)

        if stat_res is None:
            self._invalidate_cache(source, source_id)
            return

        stamp, mtime = stat_res
        # Isolate cached snapshot's mutable fields so caller-side mutations never alias _meta_cache
        cached_meta = meta.model_copy(deep=True)
        cached_meta.views = format_count(cached_meta.views)
        cached_meta.likes = format_count(cached_meta.likes)
        remote_stamp = self._stat_stamp(self.remote_path(source, source_id)) if remote_pages is not None else None
        with self._cache_guard:
            self._cache_meta_unlocked(source, source_id, stamp, cached_meta)
            if remote_pages is not None:
                cached_remote = [p.model_copy(deep=True) for p in remote_pages]
                cached_fetched = FetchedComic.model_construct(meta=cached_meta, remote_pages=cached_remote)
                self._cache_fetched_unlocked(
                    source, source_id, remote_stamp, cached_remote, cached_meta, cached_fetched
                )
            elif keep_fetched:
                existing_fetched = self._fetched_cache.get(key)
                if existing_fetched is not None:
                    rebound = FetchedComic.model_construct(meta=cached_meta, remote_pages=existing_fetched[1])
                    self._cache_fetched_unlocked(
                        source, source_id, existing_fetched[0], existing_fetched[1], cached_meta, rebound
                    )
            else:
                self._fetched_cache.pop(key, None)

        try:
            self.upsert_index_row(cached_meta, mtime)
        except Exception:
            logger.exception("Failed to refresh comic index for %s/%s", source, source_id)

    def _invalidate_cache(self, source: str, source_id: str) -> None:
        with self._cache_guard:
            self._evict_meta_caches_unlocked(source, source_id, include_fetched=True)
        with self._dim_backfill_guard:
            self._dim_backfill_last_run.pop((source, source_id), None)
        try:
            album_path = self.album_path(source, source_id)
            if album_path.exists():
                meta = self.load_meta(source, source_id)
                if meta:
                    try:
                        mtime = album_path.stat().st_mtime
                    except Exception:
                        mtime = 0.0
                    self.upsert_index_row(meta, mtime)
            else:
                from ..db import purge_comic_db_records

                purge_comic_db_records(source, source_id)
        except Exception:
            logger.exception("Failed to refresh comic index for %s/%s", source, source_id)

    # ------------------------------------------------------------------
    # persistence
    # ------------------------------------------------------------------
    @staticmethod
    def _validate_remote_completeness(meta: ComicMeta) -> None:
        """拒绝将空画页或含 0 页空章节的残缺远端作品落盘。"""
        if meta.source == "local":
            return
        if meta.page_count <= 0 and meta.pages:
            meta.page_count = len(meta.pages)
        if meta.page_count <= 0:
            raise ValueError(f"远端作品 {meta.source}/{meta.source_id} 画页为空，拒绝落盘残缺数据")
        if any(chapter.page_count <= 0 for chapter in meta.chapters):
            raise ValueError(f"远端作品 {meta.source}/{meta.source_id} 存在 0 页空章节，拒绝落盘残缺数据")

    @staticmethod
    def validate_auto_update_incoming(existing: ComicMeta | None, incoming: ComicMeta) -> None:
        """无人值守自动追更权威校验：非空画页/章节、零萎缩且既有非空章节不可丢失。"""
        ComicStoreBase._validate_remote_completeness(incoming)
        if existing is None:
            return
        prev_pages = existing.page_count or len(existing.pages)
        incoming_pages = incoming.page_count or len(incoming.pages)
        if incoming_pages < prev_pages:
            raise ValueError(
                f"自动追更拒绝总页数萎缩（{incoming.source}/{incoming.source_id}: {prev_pages} -> {incoming_pages}）"
            )
        if len(incoming.chapters) < len(existing.chapters):
            raise ValueError(
                f"自动追更拒绝章节数减少（{incoming.source}/{incoming.source_id}: "
                f"{len(existing.chapters)} -> {len(incoming.chapters)}）"
            )
        existing_nonempty_ids = {chapter.id for chapter in existing.chapters if chapter.page_count > 0}
        incoming_chap_ids = {chapter.id for chapter in incoming.chapters}
        if not existing_nonempty_ids.issubset(incoming_chap_ids):
            raise ValueError(f"自动追更拒绝丢失既有非空章节（{incoming.source}/{incoming.source_id}）")

    def save_fetched(
        self,
        fetched: FetchedComic,
        refresh: bool = False,
        *,
        backup_dir: Path | None = None,
        reset_custom_pages: bool = False,
        commit_cache: bool = True,
    ) -> ComicMeta:
        """Save metadata and page descriptors under the comic lock.

        Preserve local visibility on refresh. A failed write rolls back JSON and
        this run's file moves. A crash leaves `.save-*/.in-progress` so startup
        can restore the previous JSON and any stashed page directory.
        """
        with self._lock_for(fetched.meta.source, fetched.meta.source_id):
            meta = fetched.meta

            existing_bundle = self.load_fetched(meta.source, meta.source_id)
            existing = existing_bundle.meta if existing_bundle is not None else None

            # existing 取自 existing_bundle.meta，二者同为 None 或同不为 None；补上 existing_bundle 判空仅为类型收窄
            if refresh and existing_bundle is not None and existing is not None:
                if existing.custom_pages and not reset_custom_pages:
                    meta.custom_pages = True
                    meta.pages = [p.model_copy() for p in existing.pages]
                    meta.chapters = [c.model_copy() for c in existing.chapters]
                    meta.page_count = existing.page_count
                    fetched.remote_pages = [rp.model_copy(deep=True) for rp in existing_bundle.remote_pages]

                existing_groups_rev = (existing.raw or {}).get("groups_revision")
                if isinstance(existing_groups_rev, str) and existing_groups_rev:
                    meta.raw = dict(meta.raw or {})
                    if not meta.raw.get("groups_revision"):
                        meta.raw["groups_revision"] = existing_groups_rev

                meta.imported_at = existing.imported_at or meta.imported_at
                meta.favorite = existing.favorite
                meta.hidden_from_guest = existing.hidden_from_guest
                meta.auto_update_interval_days = getattr(existing, "auto_update_interval_days", 15)
                meta.last_auto_checked_at = getattr(meta, "last_auto_checked_at", "") or getattr(
                    existing, "last_auto_checked_at", ""
                )

            if not meta.custom_pages:
                self._validate_remote_completeness(meta)

            # 完结识别自动关停（ADR 0029）：仅对默认 15 天生效，馆长自定义优先
            if getattr(meta, "auto_update_interval_days", 15) == 15 and meta.source != "local":
                if is_comic_completed(meta.title, meta.tags, [c.title for c in meta.chapters]):
                    meta.auto_update_interval_days = 0

            if not meta.imported_at:
                meta.imported_at = datetime.datetime.now(datetime.UTC).isoformat()

            album_path = self.album_path(meta.source, meta.source_id)
            remote_path = self.remote_path(meta.source, meta.source_id)
            paths = (remote_path, album_path)
            if backup_dir is None:
                backup_dir = self._begin_metadata_backup(album_path, remote_path)
            moved: list[tuple[Path, Path]] = []
            try:
                if refresh and existing is not None:
                    if not existing.chapters and meta.chapters:
                        moved = self._migrate_flat_to_chapter(meta, meta.chapters[0].id)
                    existing_dims: dict[tuple[str, str], tuple[int, int]] = {}
                    migrated_chapter = meta.chapters[0].id if (not existing.chapters and meta.chapters) else ""
                    for old_page in existing.pages:
                        if old_page.w is not None and old_page.h is not None:
                            key_chapter = old_page.chapter or migrated_chapter
                            existing_dims[(key_chapter, Path(old_page.file).name)] = (old_page.w, old_page.h)
                    pages_base = self.pages_dir(meta.source, meta.source_id)
                    existing_by_dir: dict[Path, set[str]] = {}
                    for page in meta.pages:
                        parent_dir = pages_base / self._safe(page.chapter) if page.chapter else pages_base
                        dir_files = existing_by_dir.get(parent_dir)
                        if dir_files is None:
                            dir_files = self._scan_nonempty_filenames(parent_dir)
                            existing_by_dir[parent_dir] = dir_files
                        page_name = Path(page.file).name or f"{page.index:05d}.webp"
                        page.cached = page_name in dir_files
                        if page.cached and (page.w is None or page.h is None):
                            dims = existing_dims.get((page.chapter, page_name))
                            if dims is not None:
                                page.w, page.h = dims
                            else:
                                w, h = read_image_size(parent_dir / page_name)
                                if w is not None and h is not None:
                                    page.w, page.h = w, h
                        elif not page.cached:
                            page.w = None
                            page.h = None

                _write_json_atomic(
                    remote_path,
                    {
                        "decode_version": CURRENT_DECODE_VERSION,
                        "remote_pages": [p.model_dump() for p in fetched.remote_pages],
                    },
                )
                _write_json_atomic(album_path, meta.model_dump())
                self._finish_metadata_backup(backup_dir)
            except Exception:
                self._rollback_metadata_backup(backup_dir, paths, meta.source, meta.source_id, moved)
                raise
            if commit_cache:
                self._commit_written_meta(meta, remote_pages=fetched.remote_pages)
            return meta

    def retire_auto_update(self, source: str, source_id: str) -> bool:
        """在作品锁内将默认 15 天自动追更归档为 0，淘汰内存缓存后在锁外同步 SQLite 索引。"""
        if not self._is_canonical_key(source, source_id):
            return False
        album_path = self.album_path(source, source_id)
        if not album_path.exists():
            return False
        mtime: float | None = None
        with self._lock_for(source, source_id):
            if not album_path.exists():
                return False
            try:
                data = json.loads(album_path.read_text(encoding="utf-8"))
            except OSError, ValueError:
                return False
            if not isinstance(data, dict) or data.get("auto_update_interval_days", 15) != 15:
                return False
            data["auto_update_interval_days"] = 0
            _write_json_atomic(album_path, data)
            try:
                mtime = album_path.stat().st_mtime
            except OSError:
                mtime = None
            with self._cache_guard:
                self._evict_meta_caches_unlocked(source, source_id, include_fetched=True)
            with self._dim_backfill_guard:
                self._dim_backfill_last_run.pop((source, source_id), None)
        from ..db import retire_comic_auto_update_index

        retire_comic_auto_update_index(source, source_id, mtime=mtime)
        return True

    def record_auto_checked(self, source: str, source_id: str, checked_at: str) -> None:
        """Atomically updates last_auto_checked_at in album.json, cache, and DB index under lock."""
        new_mtime: float | None = None
        with self._lock_for(source, source_id):
            meta = self.load_meta(source, source_id)
            if meta is not None:
                meta_copy = meta.model_copy(update={"last_auto_checked_at": checked_at})
                p = self.album_path(source, source_id)
                _write_json_atomic(p, meta_copy.model_dump())
                stat_res = self._stat_stamp_and_mtime(p)
                stamp = stat_res[0] if stat_res is not None else None
                new_mtime = stat_res[1] if stat_res is not None else None
                with self._cache_guard:
                    if stamp is not None:
                        self._cache_meta_unlocked(source, source_id, stamp, meta_copy)
                    else:
                        self._evict_meta_caches_unlocked(source, source_id)
        from ..db import record_comic_auto_checked

        record_comic_auto_checked(source, source_id, checked_at, mtime=new_mtime)

    def save_auto_update(self, fetched: FetchedComic, checked_at: str) -> ComicMeta | None:
        """巡检发现新章节时写盘：只换章节与画页，其余资料以锁内重读的最新版为准。

        抓取要花几秒，期间馆长可能改了资料或删了这本；删了就返回 None，不再写回来。
        静默自动追更严格执行零萎缩与非空章节不变量，拒绝覆盖既有完整画卷。
        """
        source, source_id = fetched.meta.source, fetched.meta.source_id
        with self._lock_for(source, source_id):
            latest = self.load_meta(source, source_id)
            if latest is None or latest.custom_pages:
                return None
            self.validate_auto_update_incoming(latest, fetched.meta)

            merged = latest.model_copy(deep=True)
            merged.chapters = fetched.meta.chapters
            merged.pages = fetched.meta.pages
            merged.page_count = fetched.meta.page_count
            if fetched.meta.published_at and fetched.meta.published_at != "0":
                if (
                    not merged.published_at
                    or merged.published_at == "0"
                    or fetched.meta.published_at < merged.published_at
                ):
                    merged.published_at = fetched.meta.published_at
            if fetched.meta.updated_at and fetched.meta.updated_at != "0":
                if not merged.updated_at or merged.updated_at == "0" or fetched.meta.updated_at > merged.updated_at:
                    merged.updated_at = fetched.meta.updated_at
            if (
                merged.published_at
                and merged.published_at != "0"
                and (not merged.updated_at or merged.updated_at == "0" or merged.published_at > merged.updated_at)
            ):
                merged.updated_at = merged.published_at
            merged.last_auto_checked_at = checked_at
            fetched.meta = merged
            return self.save_fetched(fetched, refresh=True)

    def load_meta(self, source: str, source_id: str, verify_cache: bool = False) -> ComicMeta | None:
        """Loads comic metadata from memory cache or album.json with self-healing support."""
        if not self._is_canonical_key(source, source_id):
            return None
        path = self.album_path(source, source_id)
        # 无锁快路径：单次 stat 核验 (ino, mtime_ns, size)，命中内存缓存时免抢文件锁与读盘
        stamp = self._stat_stamp(path)
        if stamp is None:
            return None
        key = (source, source_id)
        if not verify_cache:
            with self._cache_guard:
                cached = self._meta_cache.get(key)
                if cached is not None and cached[0] == stamp:
                    if cached[1].source != source or cached[1].source_id != source_id:
                        return None
                    self._meta_cache.move_to_end(key)
                    return cached[1]
        with self._lock_for(source, source_id):
            stamp = self._stat_stamp(path)
            if stamp is None:
                return None

            if not verify_cache:
                with self._cache_guard:
                    cached = self._meta_cache.get(key)
                    if cached is not None and cached[0] == stamp:
                        if cached[1].source != source or cached[1].source_id != source_id:
                            return None
                        self._meta_cache.move_to_end(key)
                        return cached[1]

            try:
                meta = ComicMeta.model_validate_json(path.read_text(encoding="utf-8"))
            except Exception:
                return None
            if meta.source != source or meta.source_id != source_id:
                return None

            if verify_cache:
                for page in meta.pages:
                    page.cached = self._chapter_page_path(meta, page).exists()

            if not meta.chapters and meta.pages and any(page.chapter for page in meta.pages):
                raw_chapters = (meta.raw or {}).get("chapters") or []
                if raw_chapters:
                    rebuilt: list[Chapter] = []
                    for ordinal, item in enumerate(raw_chapters, start=1):
                        try:
                            chapter = Chapter.model_validate(item)
                        except Exception:
                            continue
                        chapter.title = " ".join(str(chapter.title).split())
                        chapter.index = ordinal
                        rebuilt.append(chapter)
                    if rebuilt:
                        meta.chapters = rebuilt

            # Auto-heal: If PicAcg comic lacks cover_indices, backfill dual-source cover mapping
            if meta.source == "picacg" and not meta.cover_indices and meta.page_count:
                meta.cover_indices = ([1] + list(range(1, meta.cover_count)))[: meta.cover_count]

            # In-memory normalization: If comic lacks imported_at, derive from file mtime or now
            if not meta.imported_at:
                try:
                    file_mtime = path.stat().st_mtime
                    meta.imported_at = datetime.datetime.fromtimestamp(file_mtime, tz=datetime.UTC).isoformat()
                except Exception:
                    meta.imported_at = datetime.datetime.now(datetime.UTC).isoformat()
            elif " " in meta.imported_at:
                iso = meta.imported_at.replace(" ", "T")
                if not (iso.endswith("Z") or "+" in iso[10:] or "-" in iso[10:]):
                    iso += "+00:00"
                meta.imported_at = iso

            # Auto-heal: If comic has chapters but first chapter start > 1 (orphaned flat pages 1..start-1 exist)
            if meta.chapters and meta.pages and meta.chapters[0].start > 1:
                healed = meta.model_copy(deep=True)
                orphaned_count = healed.chapters[0].start - 1
                existing_ids = {chapter.id for chapter in healed.chapters}
                ordinal = 1
                while f"c{ordinal}" in existing_ids:
                    ordinal += 1
                first_id = f"c{ordinal}"
                first = Chapter(id=first_id, index=1, title="第 1 话", page_count=orphaned_count, start=1)
                for page in healed.pages:
                    if page.index <= orphaned_count:
                        page.chapter = first_id
                healed.chapters.insert(0, first)
                for index, chapter in enumerate(healed.chapters, start=1):
                    chapter.index = index
                moved: list[tuple[Path, Path]] = []
                backup_dir: Path | None = None
                try:
                    backup_dir = self._begin_metadata_backup(path, self.remote_path(source, source_id))
                    moved = self._migrate_flat_to_chapter(healed, first_id)
                    _write_json_atomic(path, healed.model_dump())
                    self._finish_metadata_backup(backup_dir)
                    backup_dir = None
                except OSError as exc:
                    if backup_dir is not None:
                        self._rollback_metadata_backup(
                            backup_dir,
                            (self.remote_path(source, source_id), path),
                            source,
                            source_id,
                            moved,
                        )
                    logger.warning("Deferred chapter repair for %s/%s: %s", source, source_id, exc)
                else:
                    meta = healed
                    stamp = self._stat_stamp(path) or stamp

            # Display-only normalization must not rewrite a stale snapshot or require write access.
            meta.views = format_count(meta.views)
            meta.likes = format_count(meta.likes)

            if meta.source != "local":
                zero_chap_count = sum(1 for chapter in meta.chapters if chapter.page_count <= 0)
                if meta.page_count <= 0 or zero_chap_count > 0:
                    logger.warning(
                        "检测到残缺远端作品 %s/%s（page_count=%d, zero_chapters=%d/%d），可在详情页点击「刷新资料」靶向自愈",
                        meta.source,
                        meta.source_id,
                        meta.page_count,
                        zero_chap_count,
                        len(meta.chapters),
                    )

            with self._cache_guard:
                self._cache_meta_unlocked(source, source_id, stamp, meta)
            return meta

    def load_fetched(self, source: str, source_id: str, verify_cache: bool = False) -> FetchedComic | None:
        """Loads both metadata and remote page descriptors, executing self-healing decode migrations if needed."""
        if not self._is_canonical_key(source, source_id):
            return None
        meta = self.load_meta(source, source_id, verify_cache=verify_cache)
        if meta is None:
            return None

        remote_path = self.remote_path(meta.source, meta.source_id)
        remote_stamp = self._stat_stamp(remote_path)

        key = (meta.source, meta.source_id)
        # 无锁快路径：remote_pages 仅随 remote.json 变化失效，不因 album.json 缓存标记变动而反复重读解析；
        # 重绑前必须在 _cache_guard 内核对 meta 仍是最新 _meta_cache 快照，防并发 refresh 拼出旧 meta + 新 remote_pages。
        if not verify_cache:
            with self._cache_guard:
                meta_entry = self._meta_cache.get(key)
                cached = self._fetched_cache.get(key)
                if (
                    cached is not None
                    and cached[0] == remote_stamp
                    and meta_entry is not None
                    and meta_entry[1] is meta
                ):
                    if cached[2] is meta:
                        self._fetched_cache.move_to_end(key)
                        return cached[3]
                    rebound = FetchedComic.model_construct(meta=meta, remote_pages=cached[1])
                    self._cache_fetched_unlocked(source, source_id, remote_stamp, cached[1], meta, rebound)
                    return rebound

        with self._lock_for(source, source_id):
            meta = self.load_meta(source, source_id, verify_cache=verify_cache)
            if meta is None:
                return None

            remote_stamp = self._stat_stamp(remote_path)
            if not verify_cache:
                with self._cache_guard:
                    cached = self._fetched_cache.get(key)
                    if cached is not None and cached[0] == remote_stamp:
                        if cached[2] is meta:
                            self._fetched_cache.move_to_end(key)
                            return cached[3]
                        rebound = FetchedComic.model_construct(meta=meta, remote_pages=cached[1])
                        self._cache_fetched_unlocked(source, source_id, remote_stamp, cached[1], meta, rebound)
                        return rebound

            pages: list[RemotePage] = []
            raw_bytes: bytes | None = None
            version = 1
            manifest_parsed = False
            if remote_stamp is not None:
                try:
                    raw_bytes = remote_path.read_bytes()
                    manifest = _RemoteManifest.model_validate_json(raw_bytes)
                    pages = manifest.remote_pages or []
                    version = int(manifest.decode_version or 1)
                    manifest_parsed = True
                except Exception as exc:
                    logger.warning("Failed to parse remote.json for %s/%s: %s", source, source_id, exc)
                    raw_bytes = None
                    pages = []
                    version = 1

            filled_scramble = False
            if pages and any(not page.scramble_id for page in pages):
                scramble_id = str((meta.raw or {}).get("album", {}).get("scramble_id") or "")
                for page in pages:
                    if not page.scramble_id:
                        page.scramble_id = scramble_id
                filled_scramble = True

            if manifest_parsed and version < CURRENT_DECODE_VERSION:
                data: dict[str, Any] = {}
                if raw_bytes is not None:
                    try:
                        parsed_raw = json.loads(raw_bytes)
                        if isinstance(parsed_raw, dict):
                            data = parsed_raw
                    except Exception:
                        data = {}
                if filled_scramble:
                    data["remote_pages"] = [page.model_dump() for page in pages]
                self._migrate_decode_v2(meta, pages, remote_path, data)
                remote_stamp = self._stat_stamp(remote_path)

            fetched = FetchedComic.model_construct(meta=meta, remote_pages=pages)
            if manifest_parsed or remote_stamp is None:
                with self._cache_guard:
                    self._cache_fetched_unlocked(source, source_id, remote_stamp, pages, meta, fetched)
            return fetched

    def _get_or_build_compact_bundle(self, meta: ComicMeta) -> tuple[CompactComicMeta, int, bool, list[str]]:
        """Return cached or freshly encoded compact wire metadata for the active ``_meta_cache`` snapshot."""
        key = (meta.source, meta.source_id)
        with self._cache_guard:
            cur = self._meta_cache.get(key)
            is_current = cur is not None and cur[1] is meta
            if is_current:
                cached_bundle = self._compact_detail_cache.get(key)
                if cached_bundle is not None and cached_bundle[0] is meta:
                    self._compact_detail_cache.move_to_end(key)
                    return cached_bundle[1], cached_bundle[2], cached_bundle[3], cached_bundle[4]

        compact_meta, cached_count, needs_dim_backfill = encode_compact_meta(meta)
        cover_paths = meta.cover_paths()

        if is_current:
            with self._cache_guard:
                cur = self._meta_cache.get(key)
                if cur is not None and cur[1] is meta:
                    self._compact_detail_cache[key] = (
                        meta,
                        compact_meta,
                        cached_count,
                        needs_dim_backfill,
                        cover_paths,
                    )
                    self._compact_detail_cache.move_to_end(key)
                    while len(self._compact_detail_cache) > self._meta_cache_max:
                        self._compact_detail_cache.popitem(last=False)

        return compact_meta, cached_count, needs_dim_backfill, cover_paths

    @staticmethod
    def _clone_compact_meta_isolated(compact_meta: CompactComicMeta) -> CompactComicMeta:
        """Clone mutable metadata containers while intentionally sharing read-only ``chapters_compact``/``pages_compact``."""
        return compact_meta.model_copy(
            update={
                "authors": list(compact_meta.authors),
                "works": list(compact_meta.works),
                "actors": list(compact_meta.actors),
                "tags": list(compact_meta.tags),
                "cover_indices": list(compact_meta.cover_indices),
                "raw": copy.deepcopy(compact_meta.raw),
            }
        )

    def compact_meta(self, meta: ComicMeta) -> CompactComicMeta:
        """Return an isolated wire-compact ``CompactComicMeta`` without scanning disk or copying pages."""
        compact_meta, _, _, _ = self._get_or_build_compact_bundle(meta)
        return self._clone_compact_meta_isolated(compact_meta)

    def compact_detail(self, meta: ComicMeta) -> CompactComicDetail:
        """Build wire-compact ``CompactComicDetail`` directly from in-memory metadata (zero deep-copy / scandir)."""
        compact_meta, cached, needs_dim_backfill, cover_paths = self._get_or_build_compact_bundle(meta)
        if needs_dim_backfill:
            self.schedule_dimension_backfill(meta.source, meta.source_id)
        return CompactComicDetail.model_construct(
            meta=self._clone_compact_meta_isolated(compact_meta),
            cached_pages=cached,
            cache_complete=cached >= meta.page_count,
            cover_paths=list(cover_paths),
            mirrors=[],
        )

    def delete(self, source: str, source_id: str) -> bool:
        if not self._is_canonical_key(source, source_id):
            return False
        try:
            from ..jobs import cancel_job

            cancel_job(source, source_id)
        except Exception:
            pass
        with self._lock_for(source, source_id):
            target = self.comic_dir(source, source_id)
            existed = target.exists()
            if existed:
                trash = self._new_work_path(".deleted")
                target.rename(trash)
                shutil.rmtree(trash, ignore_errors=True)
            self._invalidate_cache(source, source_id)
            db_purged = False
            try:
                from ..db import purge_comic_db_records

                db_purged = bool(purge_comic_db_records(source, source_id))
            except Exception:
                logger.exception("Failed to purge comic db records for %s/%s", source, source_id)
            return existed or db_purged

    def update_metadata(self, source: str, source_id: str, updates: dict[str, Any]) -> ComicMeta:
        with self._lock_for(source, source_id):
            meta = self.load_meta(source, source_id)
            if meta is None:
                raise HTTPException(status_code=404, detail="漫画不存在")
            meta = meta.model_copy(deep=True)

            for field in (
                "title",
                "authors",
                "works",
                "actors",
                "tags",
                "description",
                "uploader",
                "hidden_from_guest",
                "custom_pages",
                "auto_update_interval_days",
            ):
                if field in updates and updates[field] is not None:
                    setattr(meta, field, updates[field])

            meta.updated_at = _next_monotonic_timestamp(meta.updated_at)

            if "cover_indices" in updates and updates["cover_indices"] is not None:
                raw_indices = updates["cover_indices"]
                max_p = max(1, meta.page_count)
                valid_indices: list[int] = []
                for slot_i, item in enumerate(raw_indices, start=1):
                    default_slot = min(slot_i, max_p)
                    try:
                        val = int(item)
                        if val < 1:
                            val = 1
                        elif val > max_p:
                            val = default_slot
                        valid_indices.append(val)
                    except ValueError, TypeError:
                        valid_indices.append(default_slot)
                meta.cover_indices = valid_indices[:4]
                # Clean old covers so they get regenerated from the new indices
                covers_dir = self.covers_dir(source, source_id)
                if covers_dir.exists():
                    for f in list(covers_dir.iterdir()):
                        if f.is_file() and f.suffix.lower() in {".jpg", ".jpeg", ".webp"}:
                            f.unlink(missing_ok=True)
            _write_json_atomic(self.album_path(source, source_id), meta.model_dump())
            self._commit_written_meta(meta, keep_fetched=True)
            if meta.hidden_from_guest:
                try:
                    from ..db import delete_direct_passes_for_comic

                    delete_direct_passes_for_comic(meta.source, meta.source_id)
                except Exception:
                    logger.exception("Failed to revoke direct passes for hidden comic %s/%s", source, source_id)
        if "cover_indices" in updates and updates["cover_indices"] is not None:
            # Regenerate covers with active pre-warming (both 720px & 360px WEBP + JPEG)
            fetched = self.load_fetched(source, source_id)
            if fetched is not None:
                for idx in range(1, len(meta.cover_paths()) + 1):
                    try:
                        self.ensure_webp_cover(meta, fetched, idx)
                        self.ensure_webp_cover(meta, fetched, idx, COVER_THUMB_WIDTH)
                    except Exception:
                        pass

        return meta

    # ------------------------------------------------------------------
    # discovery feeds & rankings cache
    # ------------------------------------------------------------------
    def discovery_dir(self) -> Path:
        p = DATA_DIR / "discovery"
        p.mkdir(parents=True, exist_ok=True)
        return p

    def discovery_path(self, timeframe: str, source: str = "jm") -> Path:
        return self.discovery_dir() / f"{self._safe(source)}_{self._safe(timeframe)}.json"

    def load_discovery_feed(self, timeframe: str, source: str = "jm") -> DiscoveryFeed | None:
        path = self.discovery_path(timeframe, source)
        legacy_migrated = False
        legacy_path = None
        if not path.exists() and source == "jm":
            candidate = self.discovery_dir() / f"{self._safe(timeframe)}.json"
            if candidate.exists():
                path = candidate
                legacy_path = candidate
                legacy_migrated = True
        if not path.exists():
            return None
        try:
            feed = DiscoveryFeed.model_validate_json(path.read_bytes())
            if legacy_migrated and legacy_path:
                self.save_discovery_feed(feed)
                try:
                    legacy_path.unlink(missing_ok=True)
                except Exception:
                    pass
            # Auto-heal legacy picacomic.com domain to canonical picawang.com
            if feed.source == "picacg":
                pica_healed = False
                for it in feed.items:
                    if it.url and ("picacomic.com/comic/" in it.url):
                        it.url = f"https://picawang.com/comic/{it.source_id}"
                        pica_healed = True
                if pica_healed:
                    self.save_discovery_feed(feed)
            return feed
        except Exception:
            return None

    def save_discovery_feed(self, feed: DiscoveryFeed) -> None:
        src = getattr(feed, "source", "jm") or "jm"
        path = self.discovery_path(feed.timeframe, src)
        _write_json_atomic(path, feed.model_dump())
