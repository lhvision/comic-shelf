"""Base storage provider, filesystem directory mapping, thread synchronization, and metadata persistence."""

from __future__ import annotations

import datetime
import json
import logging
import os
import shutil
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from ..config import (
    COVER_THUMB_WIDTH,
    DATA_DIR,
    LIBRARY_DIR,
)
from ..formatting import format_count, is_comic_completed
from ..models import (
    Chapter,
    ComicDetail,
    ComicMeta,
    DiscoveryFeed,
    FetchedComic,
    PageRecord,
    RemotePage,
)
from .media import read_image_size
from .utils import (
    _SAFE,
    CURRENT_DECODE_VERSION,
    _next_monotonic_timestamp,
    _write_json_atomic,
)

logger = logging.getLogger(__name__)


class ComicStoreBase:
    """Base repository managing filesystem directory structures, thread locks, and album metadata."""

    def __init__(self, root: Path = LIBRARY_DIR) -> None:
        self.root = root
        self._page_locks: dict[tuple[str, str, int] | tuple[str, str], threading.RLock] = {}
        self._locks_guard = threading.Lock()
        self._thumb_semaphore = threading.BoundedSemaphore(int(os.getenv("COMIC_SHELF_THUMB_CONCURRENCY", "4")))
        self._meta_cache: dict[tuple[str, str], tuple[tuple[int, int, int], ComicMeta]] = {}
        self._fetched_cache: dict[
            tuple[str, str], tuple[tuple[int, int, int] | None, list[RemotePage], ComicMeta, FetchedComic]
        ] = {}
        self._cache_guard = threading.Lock()
        self._batch_local = threading.local()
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
        """优雅关停后台宽高回填执行器：取消未开始的排队任务并等待当前任务写盘结束。"""
        self._dim_backfill_executor.shutdown(wait=True, cancel_futures=True)

    # ------------------------------------------------------------------
    # paths
    # ------------------------------------------------------------------
    @staticmethod
    def _safe(value: str) -> str:
        return _SAFE.sub("_", value).strip("._") or "_"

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
        page = next((p for p in meta.pages if p.index == index), None)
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

    def cover_path(self, meta: ComicMeta, index: int, width: int | None = None, ext: str = "jpg") -> Path:
        clean_ext = "webp" if ext.lower().lstrip(".") == "webp" else "jpg"
        suffix = f".{clean_ext}"
        if width and 0 < width <= COVER_THUMB_WIDTH:
            return self.covers_dir(meta.source, meta.source_id) / f"{index:03d}_{width}{suffix}"
        return self.covers_dir(meta.source, meta.source_id) / f"{index:03d}{suffix}"

    def thumbs_dir(self, source: str, source_id: str) -> Path:
        return self.comic_dir(source, source_id) / "thumbs"

    def page_thumb_path(self, meta: ComicMeta, index: int, ext: str = "webp") -> Path:
        page = next((p for p in meta.pages if p.index == index), None)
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

    def reconcile_cached_pages(self, meta: ComicMeta, *, backfill_dims: bool = True) -> int:
        return self.cached_page_count(meta)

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

        with self._locks_guard:
            lock = self._page_locks.setdefault((source, source_id), threading.RLock())
        with lock, comic_asset_lock(self.root, self._safe(source), self._safe(source_id)):
            yield

    def _lock_for_page(self, source: str, source_id: str, index: int) -> threading.RLock:
        with self._locks_guard:
            return self._page_locks.setdefault((source, source_id, index), threading.RLock())

    def _claim_page_download(self, source: str, source_id: str, index: int) -> tuple[threading.Event, bool]:
        key = (source, source_id, index)
        with self._locks_guard:
            existing = self._download_waiters.get(key)
            if existing is not None:
                return existing, False
            event = threading.Event()
            self._download_waiters[key] = event
            return event, True

    def _release_page_download(self, source: str, source_id: str, index: int, event: threading.Event) -> None:
        with self._locks_guard:
            if self._download_waiters.get((source, source_id, index)) is event:
                self._download_waiters.pop((source, source_id, index), None)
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
            self._meta_cache.pop((source, source_id), None)
            self._fetched_cache.pop((source, source_id), None)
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
    def _stat_stamp(path: Path) -> tuple[int, int, int] | None:
        """Single-syscall file identity stamp (inode, mtime_ns, size) for lock-free cache validation."""
        try:
            st = path.stat()
            return (st.st_ino, st.st_mtime_ns, st.st_size)
        except OSError:
            return None

    def _invalidate_cache(self, source: str, source_id: str) -> None:
        with self._cache_guard:
            self._meta_cache.pop((source, source_id), None)
            self._fetched_cache.pop((source, source_id), None)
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
                    meta.pages = existing.pages
                    meta.chapters = existing.chapters
                    meta.page_count = existing.page_count
                    fetched.remote_pages = existing_bundle.remote_pages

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
                    for page in meta.pages:
                        target = self._chapter_page_path(meta, page)
                        page.cached = target.exists() and target.stat().st_size > 0
                        if page.cached and (page.w is None or page.h is None):
                            dims = existing_dims.get((page.chapter, Path(page.file).name))
                            if dims is not None:
                                page.w, page.h = dims
                            else:
                                w, h = read_image_size(target)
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
            self._invalidate_cache(meta.source, meta.source_id)
            return meta

    def retire_auto_update(self, source: str, source_id: str) -> bool:
        """在作品锁内将默认 15 天自动追更归档为 0，淘汰内存缓存后在锁外同步 SQLite 索引。"""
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
                self._meta_cache.pop((source, source_id), None)
                self._fetched_cache.pop((source, source_id), None)
            with self._dim_backfill_guard:
                self._dim_backfill_last_run.pop((source, source_id), None)
        from ..db import retire_comic_auto_update_index

        retire_comic_auto_update_index(source, source_id, mtime=mtime)
        return True

    def record_auto_checked(self, source: str, source_id: str, checked_at: str) -> None:
        """Atomically updates last_auto_checked_at in album.json, cache, and DB index under lock."""
        with self._lock_for(source, source_id):
            meta = self.load_meta(source, source_id)
            if meta is not None:
                meta_copy = meta.model_copy(deep=True)
                meta_copy.last_auto_checked_at = checked_at
                p = self.album_path(source, source_id)
                _write_json_atomic(p, meta_copy.model_dump())
                stamp = self._stat_stamp(p)
                with self._cache_guard:
                    if stamp is not None:
                        self._meta_cache[(source, source_id)] = (stamp, meta_copy)
                    else:
                        self._meta_cache.pop((source, source_id), None)
        from ..db import record_comic_auto_checked

        record_comic_auto_checked(source, source_id, checked_at)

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
        path = self.album_path(source, source_id)
        # 无锁快路径：单次 stat 核验 (ino, mtime_ns, size)，命中内存缓存时免抢文件锁与读盘
        stamp = self._stat_stamp(path)
        if stamp is None:
            return None
        if not verify_cache:
            with self._cache_guard:
                cached = self._meta_cache.get((source, source_id))
                if cached is not None and cached[0] == stamp:
                    return cached[1]
        with self._lock_for(source, source_id):
            stamp = self._stat_stamp(path)
            if stamp is None:
                return None

            if not verify_cache:
                with self._cache_guard:
                    cached = self._meta_cache.get((source, source_id))
                    if cached is not None and cached[0] == stamp:
                        return cached[1]

            try:
                meta = ComicMeta.model_validate(json.loads(path.read_text(encoding="utf-8")))
            except Exception:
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
                self._meta_cache[(source, source_id)] = (stamp, meta)
            return meta

    def load_fetched(self, source: str, source_id: str, verify_cache: bool = False) -> FetchedComic | None:
        """Loads both metadata and remote page descriptors, executing self-healing decode migrations if needed."""
        meta = self.load_meta(source, source_id, verify_cache=verify_cache)
        if meta is None:
            return None

        remote_path = self.remote_path(source, source_id)
        remote_stamp = self._stat_stamp(remote_path)

        # 无锁快路径：remote_pages 仅随 remote.json 变化失效，不因 album.json 缓存标记变动而反复重读解析
        if not verify_cache:
            with self._cache_guard:
                cached = self._fetched_cache.get((source, source_id))
                if cached is not None and cached[0] == remote_stamp:
                    if cached[2] is meta:
                        return cached[3]
                    rebound = FetchedComic.model_construct(meta=meta, remote_pages=cached[1])
                    self._fetched_cache[(source, source_id)] = (remote_stamp, cached[1], meta, rebound)
                    return rebound

        with self._lock_for(source, source_id):
            meta = self.load_meta(source, source_id, verify_cache=verify_cache)
            if meta is None:
                return None

            remote_stamp = self._stat_stamp(remote_path)
            if not verify_cache:
                with self._cache_guard:
                    cached = self._fetched_cache.get((source, source_id))
                    if cached is not None and cached[0] == remote_stamp:
                        if cached[2] is meta:
                            return cached[3]
                        rebound = FetchedComic.model_construct(meta=meta, remote_pages=cached[1])
                        self._fetched_cache[(source, source_id)] = (remote_stamp, cached[1], meta, rebound)
                        return rebound

            pages: list[RemotePage] = []
            data: dict = {}
            if remote_stamp is not None:
                try:
                    data = json.loads(remote_path.read_text(encoding="utf-8"))
                    pages = [RemotePage.model_validate(p) for p in data.get("remote_pages", [])]
                except Exception:
                    data = {}
                    pages = []

            if pages and any(not page.scramble_id for page in pages):
                scramble_id = str((meta.raw or {}).get("album", {}).get("scramble_id") or "")
                for page in pages:
                    if not page.scramble_id:
                        page.scramble_id = scramble_id
                data["remote_pages"] = [page.model_dump() for page in pages]

            version = int(data.get("decode_version", 1) or 1)
            if version < CURRENT_DECODE_VERSION:
                self._migrate_decode_v2(meta, pages, remote_path, data)
                remote_stamp = self._stat_stamp(remote_path)

            fetched = FetchedComic.model_construct(meta=meta, remote_pages=pages)
            with self._cache_guard:
                self._fetched_cache[(source, source_id)] = (remote_stamp, pages, meta, fetched)
            return fetched

    def detail(self, meta: ComicMeta) -> ComicDetail:
        meta_copy = meta.model_copy(deep=True)
        prev_cached = self.cached_page_count(meta_copy)
        from ..jobs import get_job

        active_job = get_job(meta_copy.source, meta_copy.source_id)
        if active_job is not None and active_job.get("running"):
            # 后台存档期间 _meta_cache 已按页原地实时推进，免去重复全目录 os.scandir 扫盘
            cached = prev_cached
        else:
            cached = self.reconcile_cached_pages(meta_copy, backfill_dims=False)
            if cached > prev_cached or any(
                page.cached and (page.w is None or page.h is None) for page in meta_copy.pages
            ):
                self.schedule_dimension_backfill(meta_copy.source, meta_copy.source_id)
        return ComicDetail(
            meta=meta_copy,
            cached_pages=cached,
            cache_complete=cached >= meta_copy.page_count,
            cover_paths=meta_copy.cover_paths(),
        )

    def delete(self, source: str, source_id: str) -> bool:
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
            self._invalidate_cache(source, source_id)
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
            data = json.loads(path.read_text(encoding="utf-8"))
            feed = DiscoveryFeed.model_validate(data)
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
