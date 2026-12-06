"""Prefetch mixin managing batch background page preheating and chapter prefetching."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from typing import Any

from ..config import COVER_THUMB_WIDTH, COVER_WIDTH, MAX_PREFETCH
from ..gate import download_gate
from ..models import Chapter, FetchedComic
from .media import _file_nonempty

logger = logging.getLogger(__name__)


class ComicStorePrefetchMixin:
    """Provides concurrent batch prefetching for entire comics or isolated chapters."""

    def prefetch(
        self: Any,
        fetched: FetchedComic,
        *,
        cover_count: int,
        prefetch_all: bool,
        on_progress: Callable[[int, int], None] | None = None,
        reconcile: bool = True,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> tuple[int, list[str]]:
        """Download cover pages eagerly; optionally cache the whole book."""
        meta = fetched.meta
        warnings: list[str] = []
        done = 0

        cover_count = max(0, min(cover_count, meta.page_count or 0))
        if cover_count == 0 and meta.page_count > 0:
            cover_count = min(4, meta.page_count)

        indexes: list[int]
        if prefetch_all:
            if reconcile:
                self.reconcile_cached_pages(meta, backfill_dims=False, verify_existing=True, persist_cached=True)
            if meta.pages:
                uncached = [p.index for p in meta.pages if not p.cached]
            else:
                uncached = list(range(1, (meta.page_count or 0) + 1))
            limit = MAX_PREFETCH
            indexes = uncached[:limit]
            remaining = len(uncached) - len(indexes)
            if remaining > 0:
                warnings.append(
                    f"已达单批次预缓存上限（{limit} 页），全书尚余 {remaining} 页待缓存，可再次点击“缓存全部”继续顺延"
                )
        else:
            indexes = list(range(1, cover_count + 1))

        total = len(indexes)
        chapter_by_start = {chapter.start: chapter for chapter in meta.chapters}

        def _is_aborted() -> bool:
            if is_cancelled is not None and is_cancelled():
                return True
            from ..jobs import is_job_cancelled

            return not self.album_path(meta.source, meta.source_id).exists() or is_job_cancelled(
                meta.source, meta.source_id
            )

        with download_gate.background(), self._batch_persist_context(meta.source, meta.source_id):
            # 仅在官方封面或缩略图尚未落盘时生成：已有大图仅缺缩略图时本地缩放，免重下远端原图
            if not _is_aborted():
                try:
                    base_cover = self.cover_path(meta, 1, ext="webp")
                    thumb_cover = self.cover_path(meta, 1, COVER_THUMB_WIDTH, ext="webp")
                    need_base = not _file_nonempty(base_cover)
                    need_thumb = not _file_nonempty(thumb_cover)
                    if not need_base and need_thumb:
                        self.scale_cover(base_cover, thumb_cover, target_width=COVER_THUMB_WIDTH, fmt="WEBP")
                        need_thumb = False
                    if need_base or need_thumb:
                        from ..providers.registry import get_provider

                        prov = get_provider(meta.source)
                        if hasattr(prov, "download_cover"):
                            official_cover_bytes = prov.download_cover(fetched)
                            if official_cover_bytes:
                                if need_base:
                                    self._save_cover(
                                        official_cover_bytes, base_cover, target_width=COVER_WIDTH, fmt="WEBP"
                                    )
                                if need_thumb:
                                    self._save_cover(
                                        official_cover_bytes, thumb_cover, target_width=COVER_THUMB_WIDTH, fmt="WEBP"
                                    )
                except Exception as exc:
                    logger.warning("预热官方封面异常，降级使用画页第一页: %s", exc)

            for index in indexes:
                if _is_aborted():
                    logger.info("Prefetch aborted for deleted/cancelled comic %s/%s", meta.source, meta.source_id)
                    break
                success = False
                last_exc = None
                for attempt in range(2):
                    try:
                        self.ensure_page(fetched, index)
                        if index <= min(meta.cover_count, meta.page_count):
                            self.ensure_webp_cover(fetched.meta, fetched, index)
                            self.ensure_webp_cover(fetched.meta, fetched, index, COVER_THUMB_WIDTH)
                        chapter = chapter_by_start.get(index)
                        if chapter is not None:
                            self.ensure_webp_chapter_cover(fetched.meta, fetched, chapter)
                            self.ensure_webp_chapter_cover(fetched.meta, fetched, chapter, COVER_THUMB_WIDTH)
                        done += 1
                        success = True
                        break
                    except Exception as exc:
                        last_exc = exc
                        if attempt == 0:
                            time.sleep(0.3)
                if not success:
                    warnings.append(f"第 {index} 页缓存失败：{last_exc}")
                    if index == 1 and last_exc is not None:
                        raise last_exc
                if on_progress is not None:
                    on_progress(done, total)

        return done, warnings

    def prefetch_chapter(
        self: Any,
        fetched: FetchedComic,
        chapter: Chapter,
        *,
        on_progress: Callable[[int, int], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> tuple[int, list[str]]:
        """Download all uncached pages of a specific chapter eagerly."""
        meta = fetched.meta
        warnings: list[str] = []
        all_indexes = list(range(chapter.start, chapter.start + chapter.page_count))
        total = len(all_indexes)
        page_by_index = {p.index: p for p in meta.pages}

        # 跳过已标记缓存且磁盘非空的页，避免单话续存对已存在页反复加锁与查盘
        indexes: list[int] = []
        done = 0
        for idx in all_indexes:
            rec = page_by_index.get(idx)
            if rec is not None and rec.cached and _file_nonempty(self._chapter_page_path(meta, rec)):
                done += 1
            else:
                indexes.append(idx)

        if done > 0 and on_progress is not None:
            on_progress(done, total)

        def _is_aborted() -> bool:
            if is_cancelled is not None and is_cancelled():
                return True
            from ..jobs import is_job_cancelled

            return not self.album_path(meta.source, meta.source_id).exists() or is_job_cancelled(
                meta.source, meta.source_id
            )

        aborted = False
        with download_gate.background(), self._batch_persist_context(meta.source, meta.source_id):
            for index in indexes:
                if _is_aborted():
                    logger.info(
                        "Prefetch chapter aborted for deleted/cancelled comic %s/%s", meta.source, meta.source_id
                    )
                    aborted = True
                    break
                success = False
                last_exc = None
                for attempt in range(2):
                    try:
                        self.ensure_page(fetched, index)
                        done += 1
                        success = True
                        break
                    except Exception as exc:
                        last_exc = exc
                        if attempt == 0:
                            time.sleep(0.3)
                if not success:
                    warnings.append(f"第 {index} 页缓存失败：{last_exc}")
                if on_progress is not None:
                    on_progress(done, total)

            if not aborted and not _is_aborted():
                try:
                    self.ensure_webp_chapter_cover(meta, fetched, chapter)
                    self.ensure_webp_chapter_cover(meta, fetched, chapter, COVER_THUMB_WIDTH)
                except Exception:
                    pass

        return done, warnings
