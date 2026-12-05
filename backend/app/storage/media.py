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
from collections.abc import Callable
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
from .utils import CURRENT_DECODE_VERSION, _write_bytes_atomic, _write_json_atomic

logger = logging.getLogger(__name__)


_MAX_IMAGE_DIMENSION = 65535
_DEFAULT_MAX_IMAGE_PIXELS = 89_478_485
_DIM_BACKFILL_COOLDOWN_SEC = 60.0


def read_image_size(path: Path) -> tuple[int | None, int | None]:
    """Read (width, height) from image header without decoding pixels; accounts for EXIF orientation."""
    try:
        with Image.open(path) as img:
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

    def update_page_cached(self: Any, meta: ComicMeta, index: int, cached: bool) -> None:
        """Persist a page flag (and header dimensions) on the latest album without overwriting user edits.

        Updates the caller's snapshot for download progress, then merges only
        the flag whose page index, filename and chapter still match the album.
        """
        with self._lock_for(meta.source, meta.source_id):
            page = next((page for page in meta.pages if page.index == index), None)
            if page is None:
                return
            page.cached = cached
            latest = self.load_meta(meta.source, meta.source_id)
            if latest is None:
                return
            current = next((p for p in latest.pages if p.index == index), None)
            if current is None or (current.file, current.chapter) != (page.file, page.chapter):
                return
            w, h = read_image_size(self.page_path(latest, index)) if cached else (None, None)
            if not cached or (w is not None and h is not None):
                page.w, page.h = w, h
            latest = latest.model_copy(deep=True)
            target_page = next(p for p in latest.pages if p.index == index)
            target_page.cached = cached
            if not cached or (w is not None and h is not None):
                target_page.w, target_page.h = w, h
            album_path = self.album_path(meta.source, meta.source_id)
            try:
                _write_json_atomic(album_path, latest.model_dump())
            except OSError as exc:
                logger.warning("Could not persist page cache for %s/%s: %s", meta.source, meta.source_id, exc)
                return
            with self._cache_guard:
                self._meta_cache[(meta.source, meta.source_id)] = (album_path.stat().st_mtime, latest)
                self._fetched_cache.pop((meta.source, meta.source_id), None)
            try:
                from ..db import update_comic_cached_pages

                update_comic_cached_pages(meta.source, meta.source_id, self.cached_page_count(latest))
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
        owner = False
        waiter: threading.Event | None = None
        try:
            while True:
                with self._lock_for(meta.source, meta.source_id):
                    latest = self.load_meta(meta.source, meta.source_id)
                    if latest is None:
                        raise FileNotFoundError("漫画已删除，取消画页下载")
                    current = next((p for p in latest.pages if p.index == index), None)
                    if current is None:
                        raise FileNotFoundError("画页已删除，取消下载")
                    target = self.page_path(latest, index)
                    if target.exists():
                        if not current.cached:
                            self.update_page_cached(latest, index, True)
                        return target
                    page = next((p for p in fetched.remote_pages if p.index == index), None)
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
                        remote_page = next((p for p in current_bundle.remote_pages if p.index == index), None)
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

            with self._lock_for_page(meta.source, meta.source_id, index):
                if target.exists():
                    return target
                from ..providers.registry import get_provider

                data = get_provider(meta.source).download_page(fetched, page)

            # No page lock may be held here: chapter edits acquire comic then page locks.
            with self._lock_for(meta.source, meta.source_id):
                latest = self.load_meta(meta.source, meta.source_id)
                if latest is None or revision != self._download_revision(meta.source, meta.source_id):
                    raise FileNotFoundError("漫画画卷已变更，取消旧下载")
                current = next((p for p in latest.pages if p.index == index), None)
                if latest.custom_pages or current is None or (current.file, current.chapter) != page_identity:
                    raise FileNotFoundError("画页已变更，取消旧下载")
                target = self.page_path(latest, index)
                if not target.exists():
                    _write_bytes_atomic(target, data)
                self.update_page_cached(latest, index, True)
                # Keep a running job's progress snapshot in sync.
                for record in meta.pages:
                    if record.index == index and (record.file, record.chapter) == page_identity:
                        record.cached = True
                        if current.w is not None and current.h is not None:
                            record.w, record.h = current.w, current.h
                        break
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
    ) -> None:
        """Merge newly discovered page cached flags and dimensions into album.json in a single atomic write."""
        album_path = self.album_path(source, source_id)
        if not album_path.exists():
            return
        with self._lock_for(source, source_id):
            if not album_path.exists():
                return
            try:
                disk_data = json.loads(album_path.read_text(encoding="utf-8"))
            except OSError, ValueError:
                return
            pages_data = disk_data.get("pages") if isinstance(disk_data, dict) else None
            if not isinstance(pages_data, list):
                return
            changed = False
            cached_flipped = False
            for item in pages_data:
                if not isinstance(item, dict):
                    continue
                key = (item.get("index"), item.get("file"), item.get("chapter") or "")
                dims = dims_by_key.get(key)
                if dims is not None and (item.get("w") is None or item.get("h") is None):
                    if not item.get("cached"):
                        cached_flipped = True
                    item["cached"] = True
                    item["w"], item["h"] = dims
                    changed = True
                elif cached_keys and key in cached_keys and not item.get("cached"):
                    item["cached"] = True
                    cached_flipped = True
                    changed = True
            if not changed:
                return
            try:
                _write_json_atomic(album_path, disk_data)
            except OSError as exc:
                logger.warning("Could not persist page dimensions for %s/%s: %s", source, source_id, exc)
                return
            self._invalidate_cache(source, source_id)
            if cached_flipped:
                try:
                    from ..db import update_comic_cached_pages

                    cached_count = sum(1 for it in pages_data if isinstance(it, dict) and it.get("cached"))
                    update_comic_cached_pages(source, source_id, cached_count)
                except Exception:
                    pass

    def schedule_dimension_backfill(self: Any, source: str, source_id: str) -> bool:
        """按书与 album.json 版本去重并带冷却节流地投递异步宽高回填，避免阻塞热路径或对损坏图反复空转。"""
        album_path = self.album_path(source, source_id)
        try:
            current_mtime = album_path.stat().st_mtime
        except OSError:
            return False

        key = (source, source_id)
        now_mono = time.monotonic()
        with self._dim_backfill_guard:
            if key in self._dim_backfill_inflight:
                return False
            last = self._dim_backfill_last_run.get(key)
            if last is not None and last[0] == current_mtime and (now_mono - last[1]) < _DIM_BACKFILL_COOLDOWN_SEC:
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
                try:
                    final_mtime: float | None = album_path.stat().st_mtime
                except OSError:
                    final_mtime = None
                with self._dim_backfill_guard:
                    self._dim_backfill_inflight.discard(key)
                    if final_mtime is not None:
                        self._dim_backfill_last_run[key] = (final_mtime, time.monotonic())
                    else:
                        self._dim_backfill_last_run.pop(key, None)

        try:
            self._dim_backfill_executor.submit(_worker)
            return True
        except RuntimeError:
            with self._dim_backfill_guard:
                self._dim_backfill_inflight.discard(key)
            return False

    def reconcile_cached_pages(self: Any, meta: ComicMeta, *, backfill_dims: bool = True) -> int:
        """Self-heal page.cached and optionally backfill missing (w, h) against disk files in at most one write."""
        if not meta.pages:
            return 0
        if backfill_dims:
            if all(p.cached and p.w is not None and p.h is not None for p in meta.pages):
                return self.cached_page_count(meta)
        elif all(p.cached for p in meta.pages):
            return self.cached_page_count(meta)

        pages_base = self.pages_dir(meta.source, meta.source_id)
        if not pages_base.exists():
            return self.cached_page_count(meta)

        existing_by_dir: dict[Path, set[str]] = {}
        backfilled_dims: dict[tuple[int, str, str], tuple[int, int]] = {}
        flipped_cached_keys: set[tuple[int, str, str]] = set()

        for page in meta.pages:
            needs_dims = backfill_dims and (page.w is None or page.h is None)
            if page.cached and not needs_dims:
                continue
            parent_dir = pages_base / self._safe(page.chapter) if page.chapter else pages_base
            if parent_dir not in existing_by_dir:
                try:
                    if parent_dir.is_dir():
                        existing_by_dir[parent_dir] = {
                            entry.name
                            for entry in os.scandir(parent_dir)
                            if entry.is_file() and entry.stat().st_size > 0
                        }
                    else:
                        existing_by_dir[parent_dir] = set()
                except OSError:
                    existing_by_dir[parent_dir] = set()

            page_name = Path(page.file).name
            if page_name in existing_by_dir[parent_dir]:
                was_cached = page.cached
                page.cached = True
                if not was_cached:
                    flipped_cached_keys.add((page.index, page.file, page.chapter))
                if needs_dims:
                    w, h = read_image_size(parent_dir / page_name)
                    if w is not None and h is not None:
                        page.w, page.h = w, h
                        backfilled_dims[(page.index, page.file, page.chapter)] = (w, h)

        if backfill_dims and (backfilled_dims or flipped_cached_keys):
            self._persist_page_dimensions(
                meta.source,
                meta.source_id,
                backfilled_dims,
                cached_keys=flipped_cached_keys,
            )

        return self.cached_page_count(meta)

    @staticmethod
    def _save_cover(
        source: Path | bytes | BinaryIO,
        target: Path,
        target_width: int | None = COVER_WIDTH,
        fmt: str = "JPEG",
        quality: int | None = None,
    ) -> None:
        """Resize one finished page or raw image bytes into a JPEG or WEBP cover/thumbnail file."""
        fmt_upper = fmt.upper()
        if fmt_upper in ("WEBP", "IMAGE/WEBP") or target.suffix.lower() == ".webp":
            save_quality = quality or COVER_WEBP_QUALITY
            save_kwargs = {"format": "WEBP", "quality": save_quality, "method": 4}
            tmp_suffix = f".tmp.{os.getpid()}.{threading.get_ident()}.webp"
        else:
            save_quality = quality or COVER_QUALITY
            save_kwargs = {"format": "JPEG", "quality": save_quality, "optimize": True, "progressive": True}
            tmp_suffix = f".tmp.{os.getpid()}.{threading.get_ident()}.jpg"

        fp = io.BytesIO(source) if isinstance(source, bytes) else source
        with Image.open(fp) as img:
            img = ImageOps.exif_transpose(img)
            if getattr(img, "is_animated", False):
                img.seek(0)
            if img.mode not in {"RGB", "L"}:
                img = img.convert("RGB")
            if target_width is not None:
                ratio = target_width / max(img.width, 1)
                if ratio < 1:
                    size = (target_width, max(1, round(img.height * ratio)))
                    resample_filter = (
                        Image.Resampling.BILINEAR if target_width <= COVER_THUMB_WIDTH else Image.Resampling.LANCZOS
                    )
                    img = img.resize(size, resample_filter)
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_suffix(tmp_suffix)
            try:
                img.save(tmp, **save_kwargs)
                tmp.replace(target)
            except Exception:
                try:
                    if tmp.exists():
                        tmp.unlink()
                except OSError:
                    pass
                raise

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
        if target_webp.exists() and target_webp.stat().st_size > 0:
            return target_webp
        cls._save_cover(source_path, target_webp, target_width=None, fmt="WEBP", quality=quality)
        return target_webp

    def scale_cover(
        self: Any, source_cover: Path, target: Path, target_width: int = COVER_THUMB_WIDTH, fmt: str = "JPEG"
    ) -> Path:
        """Downscale an existing high-res cover to target_width (e.g. 360px)."""
        if target.exists() and target.stat().st_size > 0:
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
        if target.exists() and target.stat().st_size > 0:
            return target

        with self._lock_for_page(meta.source, meta.source_id, page_index):
            if target.exists() and target.stat().st_size > 0:
                return target

            if wants_webp:
                target_jpg = get_path("jpg", width)
                if target_jpg.exists() and target_jpg.stat().st_size > 0:
                    res = self._convert_image_to_webp(target_jpg, target)
                    try:
                        target_jpg.unlink(missing_ok=True)
                    except OSError:
                        pass
                    return res

                if width and 0 < width <= COVER_THUMB_WIDTH:
                    base_webp = get_path("webp", None)
                    if base_webp.exists() and base_webp.stat().st_size > 0:
                        return self.scale_cover(base_webp, target, target_width=width, fmt="WEBP")
                    base_jpg = get_path("jpg", None)
                    if base_jpg.exists() and base_jpg.stat().st_size > 0:
                        return self.scale_cover(base_jpg, target, target_width=width, fmt="WEBP")
            else:
                if width and 0 < width <= COVER_THUMB_WIDTH:
                    base_cover = get_path("jpg", None)
                    if base_cover.exists() and base_cover.stat().st_size > 0:
                        return self.scale_cover(base_cover, target, target_width=width)

        if fetched is None:
            raise FileNotFoundError(error_msg)
        # Download and update metadata before holding the rendering lock.
        page_path = self.ensure_page(fetched, page_index)
        with self._lock_for_page(meta.source, meta.source_id, page_index):
            if target.exists() and target.stat().st_size > 0:
                return target
            if not wants_webp and width and 0 < width <= COVER_THUMB_WIDTH:
                base_cover = get_path("jpg", None)
                if not (base_cover.exists() and base_cover.stat().st_size > 0):
                    self._save_cover(page_path, base_cover)
                return self.scale_cover(base_cover, target, target_width=width)
            fmt = "WEBP" if wants_webp else "JPEG"
            target_width = width or COVER_WIDTH
            self._save_cover(page_path, target, target_width=target_width, fmt=fmt)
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
        if target.exists() and target.stat().st_size > 0:
            return target

        with self._lock_for_page(meta.source, meta.source_id, index):
            if target.exists() and target.stat().st_size > 0:
                return target

            with self._thumb_semaphore:
                if target.exists() and target.stat().st_size > 0:
                    return target

                if clean_ext == "webp":
                    legacy_jpg = self.page_thumb_path(meta, index, ext="jpg")
                    if legacy_jpg.exists() and legacy_jpg.stat().st_size > 0:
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
            if target.exists() and target.stat().st_size > 0:
                return target
            with Image.open(page_path) as img:
                img = ImageOps.exif_transpose(img)
                if getattr(img, "is_animated", False):
                    img.seek(0)
                if img.mode not in {"RGB", "L"}:
                    img = img.convert("RGB")
                ratio = PAGE_THUMB_WIDTH / max(img.width, 1)
                if ratio < 1:
                    size = (PAGE_THUMB_WIDTH, max(1, round(img.height * ratio)))
                    img = img.resize(size, Image.Resampling.LANCZOS)
                target.parent.mkdir(parents=True, exist_ok=True)
                if clean_ext == "webp":
                    tmp_target = target.with_name(f"{target.name}.tmp.{os.getpid()}.{threading.get_ident()}.webp")
                    try:
                        img.save(
                            tmp_target,
                            format="WEBP",
                            quality=COVER_WEBP_QUALITY,
                            method=4,
                        )
                        os.replace(tmp_target, target)
                        try:
                            legacy_jpg = self.page_thumb_path(meta, index, ext="jpg")
                            legacy_jpg.unlink(missing_ok=True)
                        except OSError:
                            pass
                    finally:
                        tmp_target.unlink(missing_ok=True)
                else:
                    img.save(
                        target,
                        format="JPEG",
                        quality=PAGE_THUMB_QUALITY,
                        optimize=True,
                        progressive=True,
                    )

            return target
