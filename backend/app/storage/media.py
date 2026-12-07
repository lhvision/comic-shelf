"""Media mixin handling image downloading, decoding migration, Pillow WebP/JPEG scaling, covers, and thumbnails."""

from __future__ import annotations

import io
import json
import logging
import os
import shutil
import struct
import threading
import time
from collections.abc import Callable, Generator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, BinaryIO

from PIL import Image, ImageOps

from ..config import (
    COVER_QUALITY,
    COVER_THUMB_WIDTH,
    COVER_WEBP_QUALITY,
    COVER_WIDTH,
    PAGE_THUMB_QUALITY,
    PAGE_THUMB_WIDTH,
)
from ..models import Chapter, ComicMeta, FetchedComic, RemotePage
from .utils import CURRENT_DECODE_VERSION, _find_page, _write_bytes_atomic, _write_json_atomic

logger = logging.getLogger(__name__)


_MAX_IMAGE_DIMENSION = 65535
_DEFAULT_MAX_IMAGE_PIXELS = 89_478_485
_DIM_BACKFILL_COOLDOWN_SEC = 60.0
_BATCH_FLUSH_PAGES = 20
_BATCH_FLUSH_INTERVAL_SEC = 5.0


def _file_nonempty(path: Path) -> bool:
    """Single-syscall check that a file exists and has non-zero size."""
    try:
        return path.stat().st_size > 0
    except OSError:
        return False


def read_image_size(source: Path | bytes) -> tuple[int | None, int | None]:
    """Read (width, height) from image header without decoding pixels; accepts Path or in-memory bytes."""
    try:
        fp: Path | io.BytesIO = io.BytesIO(source) if isinstance(source, bytes) else source
        with Image.open(fp) as img:
            w, h = int(img.size[0]), int(img.size[1])
            max_pixels = Image.MAX_IMAGE_PIXELS or _DEFAULT_MAX_IMAGE_PIXELS
            if not (1 <= w <= _MAX_IMAGE_DIMENSION and 1 <= h <= _MAX_IMAGE_DIMENSION and w * h <= max_pixels):
                return (None, None)
            try:
                if img.getexif().get(274) in (5, 6, 7, 8):
                    w, h = h, w
            except OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, struct.error:
                pass
            return (w, h)
    except OSError, ValueError, SyntaxError, RuntimeError, TypeError, struct.error, Image.DecompressionBombError:
        return (None, None)


def _prepare_image_for_resize(img: Image.Image) -> Image.Image:
    """Apply animated frame-0 seek, conditional EXIF transpose (skip copy on orientation 1), and RGB normalization."""
    orientation = 1
    try:
        orientation = int(img.getexif().get(274, 1) or 1)
    except OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, struct.error:
        orientation = 1

    if getattr(img, "is_animated", False):
        img.seek(0)
    if orientation in (2, 3, 4, 5, 6, 7, 8):
        img = ImageOps.exif_transpose(img)
    if img.mode not in {"RGB", "L"}:
        img = img.convert("RGB")
    return img


def _resize_to_width(img: Image.Image, target_width: int | None) -> Image.Image:
    if target_width is None:
        return img
    ratio = target_width / max(img.width, 1)
    if ratio >= 1:
        return img
    size = (target_width, max(1, round(img.height * ratio)))
    return img.resize(size, Image.Resampling.LANCZOS)


def _atomic_save_pil(img: Image.Image, target: Path, tmp_suffix: str, save_kwargs: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f"{target.name}{tmp_suffix}")
    needs_unlink = True
    try:
        img.save(tmp, **save_kwargs)
        os.replace(tmp, target)
        needs_unlink = False
    finally:
        if needs_unlink:
            tmp.unlink(missing_ok=True)


class ComicStoreMediaMixin:
    """Provides Pillow image processing, WebP transcoding, and on-demand page/cover fetching."""

    def _migrate_decode_v2(
        self: Any,
        meta: ComicMeta,
        pages: list[RemotePage],
        remote_path: Path,
        data: dict,
    ) -> None:
        """Decode already-cached v1 page files without touching the network.

        The v1 provider saved raw images. ``JmImageTool.decode_and_save`` is the
        same routine ``JmDownloader`` uses, so we can recover correct pages from
        the existing local files instead of re-downloading them.
        """
        from jmcomic import JmImageTool

        if remote_path.exists():
            try:
                latest = json.loads(remote_path.read_text(encoding="utf-8"))
                if int(latest.get("decode_version", 1) or 1) >= CURRENT_DECODE_VERSION:
                    return
                decode_state = latest.get("decode_state") or {}
                data = latest
            except Exception:
                decode_state = data.get("decode_state") or {}
        else:
            decode_state = data.get("decode_state") or {}

        decoded: set[int] = {int(index) for index in decode_state.get("decoded", [])}

        pages_dir = self.pages_dir(meta.source, meta.source_id)
        for page in pages:
            if page.chapter:
                target = pages_dir / self._safe(page.chapter) / page.file
            else:
                target = pages_dir / page.file
            if not target.exists() or page.index in decoded:
                continue
            if not page.scramble_id:
                continue

            url = page.url.split("?", 1)[0]
            num = JmImageTool.get_num_by_url(page.scramble_id, url)
            if num != 0:
                target.parent.mkdir(parents=True, exist_ok=True)
                ext = page.ext or ".webp"
                tmp_path = target.parent / f".{target.name}.decode.{os.getpid()}_{time.time_ns()}{ext}"
                try:
                    source = JmImageTool.open_image(str(target))
                    try:
                        JmImageTool.decode_and_save(num, source, str(tmp_path))
                    finally:
                        source.close()
                    os.replace(tmp_path, target)
                finally:
                    tmp_path.unlink(missing_ok=True)

            decoded.add(page.index)
            data["decode_state"] = {"decoded": sorted(decoded)}
            _write_json_atomic(remote_path, data)

        covers_dir = self.covers_dir(meta.source, meta.source_id)
        if covers_dir.exists():
            shutil.rmtree(covers_dir)

        data["decode_version"] = CURRENT_DECODE_VERSION
        data.pop("decode_state", None)
        _write_json_atomic(remote_path, data)
        self._invalidate_cache(meta.source, meta.source_id)

    def _get_batch_state(self: Any, source: str, source_id: str) -> dict[str, Any] | None:
        with self._batch_guard:
            state = self._batch_states.get((source, source_id))
            return state if (state is not None and state["depth"] > 0) else None

    @contextmanager
    def _batch_persist_context(self: Any, source: str, source_id: str) -> Generator[None]:
        """后台批量存档期间合并 album.json 与 SQLite 刷盘（每 20 页 / 5 秒 + 退出兜底），避免每页双 fsync。

        共享按书索引的批次状态，支持并发预取工作线程合并同一本漫画的刷盘；任一重入/并发上下文将
        ``depth`` 递减归零时负责刷盘并在确认无活跃引用与待写缓冲后清理状态，杜绝泄漏与丢页。
        """
        key = (source, source_id)
        with self._batch_guard:
            existing = self._batch_states.get(key)
            if existing is not None:
                existing["depth"] += 1
            else:
                self._batch_states[key] = {
                    "depth": 1,
                    "dims": {},
                    "cached": set(),
                    "count": 0,
                    "last_flush": time.monotonic(),
                    "flush_lock": threading.Lock(),
                }
        try:
            yield
        finally:
            should_flush = False
            with self._batch_guard:
                cur = self._batch_states.get(key)
                if cur is not None:
                    cur["depth"] -= 1
                    should_flush = cur["depth"] <= 0
            if should_flush:
                invalidate_stale = False
                try:
                    while True:
                        ok = self._flush_batch_persist(source, source_id)
                        with self._batch_guard:
                            cur = self._batch_states.get(key)
                            if cur is None or cur["depth"] > 0:
                                break
                            if not cur["dims"] and not cur["cached"]:
                                self._batch_states.pop(key, None)
                                break
                            if not ok:
                                self._batch_states.pop(key, None)
                                invalidate_stale = True
                                break
                except BaseException:
                    with self._batch_guard:
                        cur = self._batch_states.get(key)
                        if cur is not None and cur["depth"] <= 0:
                            self._batch_states.pop(key, None)
                            invalidate_stale = True
                    raise
                finally:
                    if invalidate_stale:
                        with self._cache_guard:
                            self._meta_cache.pop(key, None)
                            self._compact_detail_cache.pop(key, None)
                            self._cover_meta_cache.pop(key, None)
                            self._fetched_cache.pop(key, None)

    def _flush_batch_persist(self: Any, source: str, source_id: str, *, blocking: bool = True) -> bool:
        """将当前累积的已存档页标记与尺寸一次性原子合并写入 album.json 与 SQLite。"""
        with self._batch_guard:
            state = self._batch_states.get((source, source_id))
        if state is None:
            return True
        flush_lock: threading.Lock = state["flush_lock"]
        if not flush_lock.acquire(blocking=blocking):
            return True
        try:
            with self._batch_guard:
                dims: dict[tuple[int, str, str], tuple[int, int]] = state["dims"]
                cached_keys: set[tuple[int, str, str]] = state["cached"]
                if not dims and not cached_keys:
                    state["count"] = 0
                    state["last_flush"] = time.monotonic()
                    return True
                dims_snapshot = dict(dims)
                cached_snapshot = set(cached_keys)
                dims.clear()
                cached_keys.clear()
                state["count"] = 0
                state["last_flush"] = time.monotonic()
            ok = self._persist_page_dimensions(source, source_id, dims_snapshot, cached_keys=cached_snapshot)
            if not ok:
                # 写盘遇瞬态 OSError 时把未落盘批次合回缓冲，留待后续刷盘或退出 finally 重试
                with self._batch_guard:
                    dims = state["dims"]
                    cached_keys = state["cached"]
                    for key, dim_val in dims_snapshot.items():
                        dims.setdefault(key, dim_val)
                    cached_keys.update(cached_snapshot)
                    state["count"] = max(state["count"], len(cached_keys))
            return bool(ok)
        finally:
            flush_lock.release()

    def _maybe_flush_batch_persist(self: Any, source: str, source_id: str) -> None:
        with self._batch_guard:
            state = self._batch_states.get((source, source_id))
            if state is None:
                return
            should_flush = (
                state["count"] >= _BATCH_FLUSH_PAGES
                or (time.monotonic() - state["last_flush"]) >= _BATCH_FLUSH_INTERVAL_SEC
            )
        if should_flush:
            self._flush_batch_persist(source, source_id, blocking=False)

    @staticmethod
    def _copy_meta_with_page_updates(
        base_meta: ComicMeta,
        updates_by_key: dict[tuple[int, str, str], tuple[bool, int | None, int | None]],
    ) -> ComicMeta:
        """浅拷贝 pages 列表并仅对变动页执行 model_copy，保证既有引用不可变且避免千页深拷贝开销。"""
        if not updates_by_key:
            return base_meta

        def _apply_one(p: Any, upd: tuple[bool, int | None, int | None]) -> Any:
            cached_flag, w, h = upd
            patch_fields: dict[str, Any] = {"cached": cached_flag}
            if not cached_flag:
                patch_fields["w"] = None
                patch_fields["h"] = None
            elif w is not None and h is not None:
                patch_fields["w"] = w
                patch_fields["h"] = h
            return p.model_copy(update=patch_fields)

        pages = base_meta.pages
        new_pages: list[Any] | None = None
        remaining: dict[tuple[int, str, str], tuple[bool, int | None, int | None]] | None = None
        for key, upd in updates_by_key.items():
            idx, file_name, chap = key
            if 1 <= idx <= len(pages):
                cand = pages[idx - 1]
                if cand.index == idx and cand.file == file_name and cand.chapter == chap:
                    if new_pages is None:
                        new_pages = list(pages)
                    new_pages[idx - 1] = _apply_one(cand, upd)
                    continue
            if remaining is None:
                remaining = {}
            remaining[key] = upd

        if remaining:
            for i, p in enumerate(pages):
                upd = remaining.get((p.index, p.file, p.chapter))
                if upd is None:
                    continue
                if new_pages is None:
                    new_pages = list(pages)
                new_pages[i] = _apply_one(p, upd)

        if new_pages is None:
            return base_meta
        return base_meta.model_copy(update={"pages": new_pages})

    def _is_shared_cached_meta(self: Any, meta: ComicMeta) -> bool:
        """检查传入的 ComicMeta 是否曾进入 _meta_cache（含已退位的历史快照，因其与活跃快照共享 PageRecord）。"""
        with self._cache_guard:
            ref = self._shared_meta_refs.get(id(meta))
            if ref is not None and ref() is meta:
                return True
            cached = self._meta_cache.get((meta.source, meta.source_id))
            return cached is not None and cached[1] is meta

    def _sync_private_page_record(
        self: Any,
        meta: ComicMeta,
        index: int,
        page_identity: tuple[str, str],
        dims: tuple[int | None, int | None] | None,
    ) -> None:
        """仅当调用方持有私有 ComicMeta 副本时同步单页进度，严禁原地修改任何共享快照。"""
        if self._is_shared_cached_meta(meta):
            return
        record = _find_page(meta.pages, index)
        if record is not None and (record.file, record.chapter) == page_identity:
            record.cached = True
            if dims is not None and dims[0] is not None and dims[1] is not None:
                record.w, record.h = dims

    def update_page_cached(
        self: Any,
        meta: ComicMeta,
        index: int,
        cached: bool,
        *,
        dims: tuple[int | None, int | None] | None = None,
    ) -> None:
        """Persist a page flag (and header dimensions) on the latest album without overwriting user edits.

        Updates the caller's private snapshot for download progress (never mutating
        a shared ``_meta_cache`` instance in place), then merges only the flag whose
        page index, filename and chapter still match the album. Inside a batch archiving
        context, defers album.json / SQLite writes and updates in-memory cache immediately
        to avoid per-page fsync and lock contention.
        """
        page = _find_page(meta.pages, index)
        if page is None:
            return

        can_mutate_caller = not self._is_shared_cached_meta(meta)

        # 尽量在锁外解析尺寸，避免在作品文件锁内执行 Pillow I/O
        resolved_dims = dims
        if cached and resolved_dims is None:
            resolved_dims = read_image_size(self.page_path(meta, index))

        w, h = resolved_dims if (cached and resolved_dims is not None) else (None, None)
        batched = False
        page_key = (page.index, page.file, page.chapter)
        if cached:
            with self._batch_guard:
                batch_state = self._batch_states.get((meta.source, meta.source_id))
                if batch_state is not None and batch_state["depth"] > 0:
                    batch_state["cached"].add(page_key)
                    if w is not None and h is not None:
                        batch_state["dims"][page_key] = (w, h)
                    batch_state["count"] += 1
                    batched = True
        if batched:
            if can_mutate_caller:
                page.cached = True
                if w is not None and h is not None:
                    page.w, page.h = w, h
            # 原地刷新内存 _meta_cache（沿用当前磁盘 stamp），让进度接口零读盘零加锁实时可见
            with self._cache_guard:
                cached_entry = self._meta_cache.get((meta.source, meta.source_id))
                if cached_entry is not None:
                    updated_cached = self._copy_meta_with_page_updates(
                        cached_entry[1],
                        {page_key: (True, w, h)},
                    )
                    self._cache_meta_unlocked(meta.source, meta.source_id, cached_entry[0], updated_cached)
            return

        cached_count_to_sync: int | None = None
        new_mtime: float | None = None
        with self._lock_for(meta.source, meta.source_id):
            if can_mutate_caller:
                page.cached = cached
            latest = self.load_meta(meta.source, meta.source_id)
            if latest is None:
                return
            current = _find_page(latest.pages, index)
            if current is None or (current.file, current.chapter) != (page.file, page.chapter):
                return
            if cached and (w is None or h is None):
                latest_path = self.page_path(latest, index)
                if latest_path != self.page_path(meta, index):
                    w, h = read_image_size(latest_path)
            if can_mutate_caller and (not cached or (w is not None and h is not None)):
                page.w, page.h = w, h
            updated = self._copy_meta_with_page_updates(
                latest,
                {(current.index, current.file, current.chapter): (cached, w, h)},
            )
            album_path = self.album_path(meta.source, meta.source_id)
            try:
                _write_json_atomic(album_path, updated.model_dump())
            except OSError as exc:
                logger.warning("Could not persist page cache for %s/%s: %s", meta.source, meta.source_id, exc)
                return
            new_stat = self._stat_stamp_and_mtime(album_path)
            new_stamp = new_stat[0] if new_stat is not None else None
            new_mtime = new_stat[1] if new_stat is not None else None
            with self._cache_guard:
                if new_stamp is not None:
                    self._cache_meta_unlocked(meta.source, meta.source_id, new_stamp, updated)
                else:
                    self._meta_cache.pop((meta.source, meta.source_id), None)
                    self._compact_detail_cache.pop((meta.source, meta.source_id), None)
                    self._cover_meta_cache.pop((meta.source, meta.source_id), None)
            cached_count_to_sync = self.cached_page_count(updated)

        if cached_count_to_sync is not None:
            try:
                from ..db import update_comic_cached_pages

                if cached:
                    update_comic_cached_pages(meta.source, meta.source_id, cached_count_to_sync, mtime=new_mtime)
                else:
                    update_comic_cached_pages(
                        meta.source, meta.source_id, cached_count_to_sync, allow_decrease=True, mtime=new_mtime
                    )
            except Exception:
                pass

    def _download_revision(self: Any, source: str, source_id: str) -> tuple[int, ...]:
        """Identify the archive and remote descriptor file for an in-flight download.

        Metadata edits and cache flags do not change this revision. Replacing
        pages, refreshing URLs, or deleting/recreating the archive does.
        Caller must hold the comic lock; a missing archive raises OSError.
        """
        directory = self.comic_dir(source, source_id).stat()
        remote_path = self.remote_path(source, source_id)
        remote = remote_path.stat() if remote_path.exists() else None
        return (
            directory.st_dev,
            directory.st_ino,
            remote.st_ino if remote else 0,
            remote.st_mtime_ns if remote else 0,
            remote.st_size if remote else 0,
        )

    def ensure_page(self: Any, fetched: FetchedComic, index: int) -> Path:
        """Download a missing page and commit it only while its archive is current.

        Network I/O holds only the page lock. The commit holds the comic lock,
        rechecks the archive revision and never replaces an existing page.
        Stale downloads raise FileNotFoundError without modifying the archive.
        """
        meta = fetched.meta
        # 无锁快路径：基于热缓存 meta 确认该页已标记 cached 且磁盘文件非空，直接返回，免抢文件锁
        fast_latest = self.load_meta(meta.source, meta.source_id)
        if fast_latest is not None:
            fast_current = _find_page(fast_latest.pages, index)
            if fast_current is not None and fast_current.cached:
                fast_target = self._chapter_page_path(fast_latest, fast_current)
                if _file_nonempty(fast_target):
                    self._sync_private_page_record(
                        meta,
                        index,
                        (fast_current.file, fast_current.chapter),
                        (fast_current.w, fast_current.h),
                    )
                    return fast_target

        owner = False
        waiter: threading.Event | None = None
        try:
            existing_target: Path | None = None
            existing_needs_mark = False
            existing_latest: ComicMeta | None = None
            existing_identity: tuple[str, str] | None = None
            existing_dims_cached: tuple[int | None, int | None] | None = None
            while True:
                with self._lock_for(meta.source, meta.source_id):
                    latest = self.load_meta(meta.source, meta.source_id)
                    if latest is None:
                        raise FileNotFoundError("漫画已删除，取消画页下载")
                    current = _find_page(latest.pages, index)
                    if current is None:
                        raise FileNotFoundError("画页已删除，取消下载")
                    target = self.page_path(latest, index)
                    if _file_nonempty(target):
                        existing_target = target
                        existing_needs_mark = not current.cached
                        existing_latest = latest
                        existing_identity = (current.file, current.chapter)
                        existing_dims_cached = (current.w, current.h)
                        break
                    page = _find_page(fetched.remote_pages, index)
                    if page is None:
                        raise KeyError(f"页 {index} 不存在（共 {meta.page_count} 页）")
                    if latest.custom_pages or not page.url:
                        raise FileNotFoundError(f"本地页面文件不存在：{target}")
                    # Metadata owns the local path; legacy remote descriptors can still
                    # name the flat layout after a local chapter migration.
                    page_identity = (current.file, current.chapter)
                    # A queued job may already contain outdated URLs before it starts.
                    current_bundle = self.load_fetched(meta.source, meta.source_id)
                    if current_bundle and current_bundle.remote_pages:
                        remote_page = _find_page(current_bundle.remote_pages, index)
                        if remote_page is None or (
                            remote_page.url,
                            remote_page.file,
                            remote_page.chapter or "",
                        ) != (page.url, page.file, page.chapter or ""):
                            raise FileNotFoundError("画页来源已变更，取消旧下载")
                    revision = self._download_revision(meta.source, meta.source_id)
                    page = page.model_copy(deep=True)
                    waiter, owner = self._claim_page_download(meta.source, meta.source_id, index)
                    if owner:
                        break
                waiter.wait()
                waiter = None

            if existing_target is not None:
                if existing_needs_mark and existing_latest is not None and existing_identity is not None:
                    # 锁外读取图像尺寸并落盘/入批，避免在 _lock_for 内执行 Pillow 与 SQLite I/O
                    existing_dims = read_image_size(existing_target)
                    in_batch = self._get_batch_state(meta.source, meta.source_id) is not None
                    self.update_page_cached(existing_latest, index, True, dims=existing_dims)
                    self._sync_private_page_record(meta, index, existing_identity, existing_dims)
                    if in_batch:
                        self._maybe_flush_batch_persist(meta.source, meta.source_id)
                elif existing_identity is not None:
                    self._sync_private_page_record(meta, index, existing_identity, existing_dims_cached)
                return existing_target

            with self._lock_for_page(meta.source, meta.source_id, index):
                if _file_nonempty(target):
                    return target
                from ..providers.registry import get_provider

                data = get_provider(meta.source).download_page(fetched, page)

            # 直接在锁外从内存字节解析尺寸，零额外磁盘重读、零持锁 Pillow 开销
            in_mem_dims = read_image_size(data)
            in_batch = self._get_batch_state(meta.source, meta.source_id) is not None

            # No page lock may be held here: chapter edits acquire comic then page locks.
            with self._lock_for(meta.source, meta.source_id):
                latest = self.load_meta(meta.source, meta.source_id)
                if latest is None or revision != self._download_revision(meta.source, meta.source_id):
                    raise FileNotFoundError("漫画画卷已变更，取消旧下载")
                current = _find_page(latest.pages, index)
                if latest.custom_pages or current is None or (current.file, current.chapter) != page_identity:
                    raise FileNotFoundError("画页已变更，取消旧下载")
                target = self.page_path(latest, index)
                if not _file_nonempty(target):
                    # 远端画页可由 remote.json 随时自愈重下，同目录原子替换免逐页 fsync 刷盘屏障
                    _write_bytes_atomic(target, data, fsync=False)
                if in_batch:
                    self.update_page_cached(latest, index, True, dims=in_mem_dims)
                self._sync_private_page_record(meta, index, page_identity, in_mem_dims)
            if in_batch:
                self._maybe_flush_batch_persist(meta.source, meta.source_id)
            else:
                self.update_page_cached(latest, index, True, dims=in_mem_dims)
            return target
        finally:
            if owner and waiter is not None:
                self._release_page_download(meta.source, meta.source_id, index, waiter)

    def cached_page_count(self: Any, meta: ComicMeta) -> int:
        return sum(1 for page in meta.pages if page.cached)

    def _persist_page_dimensions(
        self: Any,
        source: str,
        source_id: str,
        dims_by_key: dict[tuple[int, str, str], tuple[int, int]],
        cached_keys: set[tuple[int, str, str]] | None = None,
        cleared_cached_keys: set[tuple[int, str, str]] | None = None,
    ) -> bool:
        """Merge newly discovered page cached flags and dimensions into album.json in a single atomic write."""
        album_path = self.album_path(source, source_id)
        if self._stat_stamp(album_path) is None:
            return True
        cached_count_to_sync: int | None = None
        new_mtime: float | None = None
        allow_decrease = False
        with self._lock_for(source, source_id):
            pre_stamp = self._stat_stamp(album_path)
            if pre_stamp is None:
                return True
            try:
                disk_data = json.loads(album_path.read_text(encoding="utf-8"))
            except OSError, ValueError:
                return False
            pages_data = disk_data.get("pages") if isinstance(disk_data, dict) else None
            if not isinstance(pages_data, list):
                return True
            changed = False
            applied_updates: dict[tuple[int, str, str], tuple[bool, int | None, int | None]] = {}
            for item in pages_data:
                if not isinstance(item, dict):
                    continue
                idx = item.get("index")
                file_name = item.get("file")
                if not isinstance(idx, int) or not isinstance(file_name, str):
                    continue
                chap = str(item.get("chapter") or "")
                key = (idx, file_name, chap)
                dims = dims_by_key.get(key)
                if cleared_cached_keys and key in cleared_cached_keys and item.get("cached"):
                    item["cached"] = False
                    item["w"] = None
                    item["h"] = None
                    applied_updates[key] = (False, None, None)
                    allow_decrease = True
                    changed = True
                elif dims is not None and (item.get("w") is None or item.get("h") is None):
                    item["cached"] = True
                    item["w"], item["h"] = dims
                    applied_updates[key] = (True, dims[0], dims[1])
                    changed = True
                elif cached_keys and key in cached_keys and not item.get("cached"):
                    item["cached"] = True
                    w_val = item.get("w") if isinstance(item.get("w"), int) else None
                    h_val = item.get("h") if isinstance(item.get("h"), int) else None
                    applied_updates[key] = (True, w_val, h_val)
                    changed = True
            if not changed:
                return True
            try:
                _write_json_atomic(album_path, disk_data)
            except OSError as exc:
                logger.warning("Could not persist page dimensions for %s/%s: %s", source, source_id, exc)
                return False
            new_stat = self._stat_stamp_and_mtime(album_path)
            new_stamp = new_stat[0] if new_stat is not None else None
            new_mtime = new_stat[1] if new_stat is not None else None
            # 仅就地推进 _meta_cache，严禁触发 _invalidate_cache 导致重读 album.json、淘汰 _fetched_cache 或重复全量 upsert SQLite
            with self._cache_guard:
                cached_entry = self._meta_cache.get((source, source_id))
                if new_stamp is not None and cached_entry is not None and cached_entry[0] == pre_stamp:
                    updated_meta = self._copy_meta_with_page_updates(cached_entry[1], applied_updates)
                    self._cache_meta_unlocked(source, source_id, new_stamp, updated_meta)
                else:
                    self._meta_cache.pop((source, source_id), None)
                    self._compact_detail_cache.pop((source, source_id), None)
                    self._cover_meta_cache.pop((source, source_id), None)
            cached_count_to_sync = sum(1 for it in pages_data if isinstance(it, dict) and it.get("cached"))

        if cached_count_to_sync is not None:
            try:
                from ..db import update_comic_cached_pages

                if allow_decrease:
                    update_comic_cached_pages(
                        source, source_id, cached_count_to_sync, allow_decrease=True, mtime=new_mtime
                    )
                else:
                    update_comic_cached_pages(source, source_id, cached_count_to_sync, mtime=new_mtime)
            except Exception:
                pass
        return True

    def schedule_dimension_backfill(
        self: Any,
        source: str,
        source_id: str,
        *,
        ignore_active_job: bool = False,
    ) -> bool:
        """按书去重并带 60s 冷却节流地投递异步宽高回填；后台存档运行中自动避让，避免反复扫盘。"""
        if not ignore_active_job:
            from ..jobs import get_job

            active_job = get_job(source, source_id)
            if active_job is not None and active_job.get("running"):
                return False

        album_path = self.album_path(source, source_id)
        if self._stat_stamp(album_path) is None:
            return False

        key = (source, source_id)
        now_mono = time.monotonic()
        with self._dim_backfill_guard:
            if key in self._dim_backfill_inflight:
                return False
            last = self._dim_backfill_last_run.get(key)
            # 冷却期内直接跳过（结构变动已由 _invalidate_cache 清空 _dim_backfill_last_run，存档刷新 mtime 不再击穿节流）
            if last is not None and (now_mono - last) < _DIM_BACKFILL_COOLDOWN_SEC:
                return False
            self._dim_backfill_inflight.add(key)

        def _worker() -> None:
            try:
                latest = self.load_meta(source, source_id)
                if latest is not None:
                    self.reconcile_cached_pages(latest.model_copy(deep=True), backfill_dims=True)
            except Exception as exc:
                logger.warning("Background dimension backfill failed for %s/%s: %s", source, source_id, exc)
            finally:
                exists = self._stat_stamp(album_path) is not None
                with self._dim_backfill_guard:
                    self._dim_backfill_inflight.discard(key)
                    if exists:
                        self._dim_backfill_last_run[key] = time.monotonic()
                    else:
                        self._dim_backfill_last_run.pop(key, None)

        try:
            self._dim_backfill_executor.submit(_worker)
            return True
        except RuntimeError:
            with self._dim_backfill_guard:
                self._dim_backfill_inflight.discard(key)
            return False

    @staticmethod
    def _scan_nonempty_filenames(parent_dir: Path) -> set[str]:
        """Single-scandir listing of non-empty regular filenames without a separate is_dir() stat."""
        try:
            it = os.scandir(parent_dir)
        except OSError:
            return set()
        names: set[str] = set()
        with it as entries:
            for entry in entries:
                if entry.name.startswith("."):
                    continue
                try:
                    if entry.is_file() and entry.stat().st_size > 0:
                        names.add(entry.name)
                except OSError:
                    continue
        return names

    def reconcile_cached_pages(
        self: Any,
        meta: ComicMeta,
        *,
        backfill_dims: bool = True,
        verify_existing: bool = False,
        persist_cached: bool = False,
    ) -> int:
        """Self-heal page.cached and optionally backfill missing (w, h) against disk files in at most one write."""
        if not meta.pages:
            return 0
        if not verify_existing:
            if backfill_dims:
                if all(p.cached and p.w is not None and p.h is not None for p in meta.pages):
                    return len(meta.pages)
            elif all(p.cached for p in meta.pages):
                return len(meta.pages)

        pages_base = self.pages_dir(meta.source, meta.source_id)
        if not pages_base.exists():
            if not verify_existing:
                return self.cached_page_count(meta)
            cleared_cached_keys = {(p.index, p.file, p.chapter) for p in meta.pages if p.cached}
            if cleared_cached_keys:
                for p in meta.pages:
                    if p.cached:
                        p.cached = False
                        p.w = None
                        p.h = None
                if backfill_dims or persist_cached:
                    self._persist_page_dimensions(
                        meta.source,
                        meta.source_id,
                        {},
                        cleared_cached_keys=cleared_cached_keys,
                    )
            return 0

        existing_by_dir: dict[Path, set[str]] = {}
        backfilled_dims: dict[tuple[int, str, str], tuple[int, int]] = {}
        flipped_cached_keys: set[tuple[int, str, str]] = set()
        cleared_cached_keys: set[tuple[int, str, str]] = set()
        cached_count = 0

        for page in meta.pages:
            needs_dims = backfill_dims and (page.w is None or page.h is None)
            if page.cached and not needs_dims and not verify_existing:
                cached_count += 1
                continue
            parent_dir = pages_base / self._safe(page.chapter) if page.chapter else pages_base
            dir_files = existing_by_dir.get(parent_dir)
            if dir_files is None:
                dir_files = self._scan_nonempty_filenames(parent_dir)
                existing_by_dir[parent_dir] = dir_files

            page_name = Path(page.file).name
            if page_name in dir_files:
                cached_count += 1
                was_cached = page.cached
                page.cached = True
                if not was_cached:
                    flipped_cached_keys.add((page.index, page.file, page.chapter))
                if needs_dims:
                    w, h = read_image_size(parent_dir / page_name)
                    if w is not None and h is not None:
                        page.w, page.h = w, h
                        backfilled_dims[(page.index, page.file, page.chapter)] = (w, h)
            elif verify_existing and page.cached:
                page.cached = False
                page.w = None
                page.h = None
                cleared_cached_keys.add((page.index, page.file, page.chapter))
            elif page.cached:
                cached_count += 1

        if (backfill_dims or persist_cached) and (backfilled_dims or flipped_cached_keys or cleared_cached_keys):
            self._persist_page_dimensions(
                meta.source,
                meta.source_id,
                backfilled_dims,
                cached_keys=flipped_cached_keys,
                cleared_cached_keys=cleared_cached_keys,
            )

        return cached_count

    @staticmethod
    def _save_cover(
        source: Path | bytes | BinaryIO,
        target: Path,
        target_width: int | None = COVER_WIDTH,
        fmt: str = "JPEG",
        quality: int | None = None,
        *,
        also_thumb: tuple[Path, int] | None = None,
    ) -> None:
        """Resize one finished page or raw image bytes into a JPEG or WEBP cover/thumbnail file.

        Uses conditional EXIF transpose, LANCZOS resampling, high-quality WebP/progressive JPEG encoding,
        and optional single-decode dual-size emission (e.g. 720px + 360px) to eliminate redundant decodes.
        """
        is_webp = fmt.upper() in ("WEBP", "IMAGE/WEBP") or target.suffix.lower() == ".webp"
        pid = os.getpid()
        tid = threading.get_ident()
        if is_webp:
            save_kwargs: dict[str, Any] = {"format": "WEBP", "quality": quality or COVER_WEBP_QUALITY, "method": 4}
            tmp_suffix = f".tmp.{pid}.{tid}.webp"
        else:
            save_kwargs = {
                "format": "JPEG",
                "quality": quality or COVER_QUALITY,
                "optimize": True,
                "progressive": True,
            }
            tmp_suffix = f".tmp.{pid}.{tid}.jpg"

        fp = io.BytesIO(source) if isinstance(source, bytes) else source
        with Image.open(fp) as raw_img:
            img = _prepare_image_for_resize(raw_img)
            resized = _resize_to_width(img, target_width)
            _atomic_save_pil(resized, target, tmp_suffix, save_kwargs)

            if also_thumb is not None:
                thumb_target, thumb_width = also_thumb
                if not _file_nonempty(thumb_target):
                    thumb_img = _resize_to_width(resized, thumb_width)
                    _atomic_save_pil(thumb_img, thumb_target, tmp_suffix, save_kwargs)

    @classmethod
    def _save_cover_pair(
        cls,
        source: Path | bytes | BinaryIO,
        base_target: Path,
        thumb_target: Path,
        *,
        base_width: int = COVER_WIDTH,
        thumb_width: int = COVER_THUMB_WIDTH,
        fmt: str = "WEBP",
        quality: int | None = None,
    ) -> None:
        """Single-decode generation of both full cover and thumbnail variants."""
        cls._save_cover(
            source,
            base_target,
            target_width=base_width,
            fmt=fmt,
            quality=quality,
            also_thumb=(thumb_target, thumb_width),
        )

    @staticmethod
    def _resolve_cover_page_index(meta: ComicMeta, index: int) -> int:
        """Map a 1-based cover ordinal to the corresponding 1-based page index using meta.cover_indices."""
        if meta.cover_indices and 1 <= index <= len(meta.cover_indices):
            page_index = meta.cover_indices[index - 1]
        else:
            page_index = index
        return max(1, min(page_index, meta.page_count or 1))

    @classmethod
    def _convert_image_to_webp(cls, source_path: Path, target_webp: Path, quality: int | None = None) -> Path:
        """Fast-path: directly transcode an existing JPEG thumbnail to WEBP without resizing (2~5ms)."""
        if _file_nonempty(target_webp):
            return target_webp
        cls._save_cover(source_path, target_webp, target_width=None, fmt="WEBP", quality=quality)
        return target_webp

    def scale_cover(
        self: Any, source_cover: Path, target: Path, target_width: int = COVER_THUMB_WIDTH, fmt: str = "JPEG"
    ) -> Path:
        """Downscale an existing high-res cover to target_width (e.g. 360px)."""
        if _file_nonempty(target):
            return target
        self._save_cover(source_cover, target, target_width=target_width, fmt=fmt)
        return target

    def _ensure_cover_variant(
        self: Any,
        meta: ComicMeta,
        fetched: FetchedComic | None,
        page_index: int,
        width: int | None,
        wants_webp: bool,
        get_path: Callable[[str, int | None], Path],
        error_msg: str,
    ) -> Path:
        """Unified 4-tier cover and thumbnail caching pipeline."""
        ext = "webp" if wants_webp else "jpg"
        target = get_path(ext, width)
        if _file_nonempty(target):
            return target

        with self._lock_for_page(meta.source, meta.source_id, page_index):
            if _file_nonempty(target):
                return target

            if wants_webp:
                target_jpg = get_path("jpg", width)
                if _file_nonempty(target_jpg):
                    res = self._convert_image_to_webp(target_jpg, target)
                    try:
                        target_jpg.unlink(missing_ok=True)
                    except OSError:
                        pass
                    return res

                if width and 0 < width <= COVER_THUMB_WIDTH:
                    base_webp = get_path("webp", None)
                    if _file_nonempty(base_webp):
                        return self.scale_cover(base_webp, target, target_width=width, fmt="WEBP")
                    base_jpg = get_path("jpg", None)
                    if _file_nonempty(base_jpg):
                        return self.scale_cover(base_jpg, target, target_width=width, fmt="WEBP")
            else:
                if width and 0 < width <= COVER_THUMB_WIDTH:
                    base_cover = get_path("jpg", None)
                    if _file_nonempty(base_cover):
                        return self.scale_cover(base_cover, target, target_width=width)

        if fetched is None:
            raise FileNotFoundError(error_msg)
        # Download and update metadata before holding the rendering lock.
        page_path = self.ensure_page(fetched, page_index)
        with self._lock_for_page(meta.source, meta.source_id, page_index):
            if _file_nonempty(target):
                return target
            if not wants_webp and width and 0 < width <= COVER_THUMB_WIDTH:
                base_cover = get_path("jpg", None)
                if not _file_nonempty(base_cover):
                    self._save_cover(page_path, base_cover, also_thumb=(target, width))
                    return target
                return self.scale_cover(base_cover, target, target_width=width)
            fmt = "WEBP" if wants_webp else "JPEG"
            target_width = width or COVER_WIDTH
            also_thumb = (
                (get_path("webp", COVER_THUMB_WIDTH), COVER_THUMB_WIDTH) if (wants_webp and width is None) else None
            )
            self._save_cover(page_path, target, target_width=target_width, fmt=fmt, also_thumb=also_thumb)
            return target

    def ensure_cover(
        self: Any, meta: ComicMeta, fetched: FetchedComic | None = None, index: int = 1, width: int | None = None
    ) -> Path:
        """Ensure a JPEG cover exists at either 720px or 360px."""
        page_index = self._resolve_cover_page_index(meta, index)
        return self._ensure_cover_variant(
            meta=meta,
            fetched=fetched,
            page_index=page_index,
            width=width,
            wants_webp=False,
            get_path=lambda ext, w: self.cover_path(meta, index, w, ext=ext),
            error_msg="无法生成封面：本子缓存不完整",
        )

    def ensure_webp_cover(
        self: Any, meta: ComicMeta, fetched: FetchedComic | None = None, index: int = 1, width: int | None = None
    ) -> Path:
        """Ensure a WebP cover/thumbnail exists with fast-path downscaling and caching."""
        page_index = self._resolve_cover_page_index(meta, index)
        return self._ensure_cover_variant(
            meta=meta,
            fetched=fetched,
            page_index=page_index,
            width=width,
            wants_webp=True,
            get_path=lambda ext, w: self.cover_path(meta, index, w, ext=ext),
            error_msg="无法生成封面：本子缓存不完整，且未找到已有封面或缩略图",
        )

    def ensure_chapter_cover(
        self: Any,
        meta: ComicMeta,
        fetched: FetchedComic | None = None,
        chapter: Chapter | None = None,
        width: int | None = None,
    ) -> Path:
        """JPEG cover for a chapter = its first page, pooled under covers/chapters/."""
        if chapter is None:
            raise ValueError("chapter 不能为空")
        return self._ensure_cover_variant(
            meta=meta,
            fetched=fetched,
            page_index=chapter.start,
            width=width,
            wants_webp=False,
            get_path=lambda ext, w: self.chapter_cover_path(meta, chapter, w, ext=ext),
            error_msg="无法生成章节封面：本子缓存不完整",
        )

    def ensure_webp_chapter_cover(
        self: Any,
        meta: ComicMeta,
        fetched: FetchedComic | None = None,
        chapter: Chapter | None = None,
        width: int | None = None,
    ) -> Path:
        """Ensure a WebP chapter cover/thumbnail exists with fast-path downscaling and caching."""
        if chapter is None:
            raise ValueError("chapter 不能为空")
        return self._ensure_cover_variant(
            meta=meta,
            fetched=fetched,
            page_index=chapter.start,
            width=width,
            wants_webp=True,
            get_path=lambda ext, w: self.chapter_cover_path(meta, chapter, w, ext=ext),
            error_msg="无法生成章节封面：本子缓存不完整，且未找到已有封面或缩略图",
        )

    def ensure_page_thumb(
        self: Any,
        meta: ComicMeta,
        fetched: FetchedComic,
        index: int,
        ext: str = "webp",
    ) -> Path:
        """WebP/JPEG thumbnail used by the detail-page index grid with fast-path migration."""
        clean_ext = "webp" if ext.lower().lstrip(".") == "webp" else "jpg"
        target = self.page_thumb_path(meta, index, ext=clean_ext)
        if _file_nonempty(target):
            return target

        with self._lock_for_page(meta.source, meta.source_id, index):
            if _file_nonempty(target):
                return target

            with self._thumb_semaphore:
                if _file_nonempty(target):
                    return target

                if clean_ext == "webp":
                    legacy_jpg = self.page_thumb_path(meta, index, ext="jpg")
                    if _file_nonempty(legacy_jpg):
                        try:
                            res = self._convert_image_to_webp(legacy_jpg, target)
                            try:
                                legacy_jpg.unlink(missing_ok=True)
                            except OSError:
                                pass
                            return res
                        except Exception:
                            pass

        page_path = self.ensure_page(fetched, index)
        with self._lock_for_page(meta.source, meta.source_id, index), self._thumb_semaphore:
            if _file_nonempty(target):
                return target
            with Image.open(page_path) as raw_img:
                img = _prepare_image_for_resize(raw_img)
                img = _resize_to_width(img, PAGE_THUMB_WIDTH)
                pid = os.getpid()
                tid = threading.get_ident()
                if clean_ext == "webp":
                    _atomic_save_pil(
                        img,
                        target,
                        f".tmp.{pid}.{tid}.webp",
                        {"format": "WEBP", "quality": COVER_WEBP_QUALITY, "method": 4},
                    )
                    try:
                        legacy_jpg = self.page_thumb_path(meta, index, ext="jpg")
                        legacy_jpg.unlink(missing_ok=True)
                    except OSError:
                        pass
                else:
                    _atomic_save_pil(
                        img,
                        target,
                        f".tmp.{pid}.{tid}.jpg",
                        {"format": "JPEG", "quality": PAGE_THUMB_QUALITY, "optimize": True, "progressive": True},
                    )

            return target
