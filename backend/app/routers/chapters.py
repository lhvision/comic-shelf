"""Chapter management, title updating, deletion, cover serving, and prefetch router."""

from __future__ import annotations

import shutil
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response

from ..auth import require_curator
from ..config import COVER_THUMB_WIDTH
from ..db import sync_comic_dialogues
from ..events import broadcast_event
from ..jobs import cancel_job, start_job
from ..models import (
    CacheProgress,
    Chapter,
    ChapterUpdateRequest,
    ComicMeta,
    CompactComicDetail,
    FetchedComic,
    PageRecord,
    UpdateGroupsRequest,
)
from ..providers import get_provider
from ..storage.utils import _next_monotonic_timestamp
from .common import (
    _client_accepts_webp,
    _detail_for_reader,
    _require_known_source,
    _require_meta,
    _serve_negotiated_image,
    store,
)

router = APIRouter(tags=["chapters"])


def _chapter_pages_slice(meta: ComicMeta, chapter: Chapter) -> list[PageRecord]:
    """O(chapter_pages) slice when pages are contiguous in ``meta.pages``, with linear fallback."""
    start_idx = chapter.start - 1
    end_idx = start_idx + chapter.page_count
    if 0 <= start_idx <= end_idx <= len(meta.pages):
        cand = meta.pages[start_idx:end_idx]
        if not cand or (cand[0].chapter == chapter.id and cand[-1].chapter == chapter.id):
            if all(p.chapter == chapter.id for p in cand):
                return cand
    return [p for p in meta.pages if p.chapter == chapter.id]


@router.patch(
    "/api/library/{source}/{source_id}/chapters/{chapter_id}",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def update_chapter_title(
    source: str,
    source_id: str,
    chapter_id: str,
    req: ChapterUpdateRequest,
    request: Request,
) -> CompactComicDetail:
    """Updates the title of a specific chapter within a comic."""
    require_curator(request)
    _require_known_source(source)
    meta = store.update_chapter_title(source, source_id, chapter_id, req.title)
    broadcast_event(
        "library_changed",
        {
            "action": "update_chapter",
            "source": source,
            "source_id": source_id,
            "chapter_id": chapter_id,
            "timestamp": time.time(),
        },
        curator_only=bool(meta.hidden_from_guest),
    )
    return _detail_for_reader(store.compact_detail(meta), request)


@router.delete(
    "/api/library/{source}/{source_id}/chapters/{chapter_id}",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def delete_chapter(source: str, source_id: str, chapter_id: str, request: Request) -> CompactComicDetail:
    """Deletes a specific chapter from a comic, purging its page files and re-indexing remaining pages."""
    require_curator(request)
    _require_known_source(source)
    meta = store.delete_chapter(source, source_id, chapter_id)
    sync_comic_dialogues(source, source_id)
    broadcast_event(
        "library_changed",
        {
            "action": "delete_chapter",
            "source": source,
            "source_id": source_id,
            "chapter_id": chapter_id,
            "timestamp": time.time(),
        },
        curator_only=bool(meta.hidden_from_guest),
    )
    return _detail_for_reader(store.compact_detail(meta), request)


@router.get("/api/library/{source}/{source_id}/chapters/{chapter_id}/cache", response_model=CacheProgress)
def chapter_cache_progress(source: str, source_id: str, chapter_id: str, request: Request) -> CacheProgress:
    """Returns the caching/prefetch progress of a specific chapter."""
    meta = _require_meta(source, source_id, request)
    chapter = next((c for c in (meta.chapters or []) if c.id == chapter_id), None)
    if chapter is None:
        raise HTTPException(status_code=404, detail=f"未找到章节 {chapter_id}")
    cached = sum(1 for p in _chapter_pages_slice(meta, chapter) if p.cached)
    return CacheProgress(
        cached=cached,
        total=chapter.page_count,
        complete=cached >= chapter.page_count,
    )


@router.post(
    "/api/library/{source}/{source_id}/chapters/{chapter_id}/cache",
    response_model=CacheProgress,
    dependencies=[Depends(require_curator)],
)
def cache_chapter(source: str, source_id: str, chapter_id: str, request: Request) -> CacheProgress:
    """Triggers background prefetch for a specific chapter."""
    require_curator(request)
    _require_meta(source, source_id, request)
    fetched = store.load_fetched(source, source_id)
    if fetched is None:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")
    if fetched.meta.custom_pages:
        raise HTTPException(status_code=400, detail="该漫画画页已由馆长重新装订保护，禁止远端自动覆盖。")

    chapter = next((c for c in (fetched.meta.chapters or []) if c.id == chapter_id), None)
    if chapter is None:
        raise HTTPException(status_code=404, detail=f"未找到章节 {chapter_id}")

    # 单次 os.scandir 核验本话磁盘文件并按需写时拷贝，避免深拷贝整本千页元数据与逐页 stat
    chap_pages = _chapter_pages_slice(fetched.meta, chapter)
    chap_dir = store.pages_dir(source, source_id) / store._safe(chapter_id)
    dir_files = store._scan_nonempty_filenames(chap_dir)
    flipped_keys: set[tuple[int, str, str]] = set()
    cleared_keys: set[tuple[int, str, str]] = set()
    updates_by_key: dict[tuple[int, str, str], tuple[bool, int | None, int | None]] = {}
    cached = 0
    needs_dim_backfill = False

    for p in chap_pages:
        page_name = Path(p.file).name or f"{p.index:05d}.webp"
        nonempty = page_name in dir_files
        key = (p.index, p.file, p.chapter)
        if nonempty:
            cached += 1
            if not p.cached:
                flipped_keys.add(key)
                updates_by_key[key] = (True, p.w, p.h)
            if p.w is None or p.h is None:
                needs_dim_backfill = True
        elif p.cached:
            cleared_keys.add(key)
            updates_by_key[key] = (False, None, None)

    if flipped_keys or cleared_keys:
        store._persist_page_dimensions(
            source,
            source_id,
            {},
            cached_keys=flipped_keys,
            cleared_cached_keys=cleared_keys,
        )

    if cached >= chapter.page_count:
        if flipped_keys or needs_dim_backfill:
            store.schedule_dimension_backfill(source, source_id)
        return CacheProgress(cached=cached, total=chapter.page_count, complete=True)

    meta_cow = store._copy_meta_with_page_updates(fetched.meta, updates_by_key) if updates_by_key else fetched.meta
    meta_copy = meta_cow.model_copy(update={"pages": [p.model_copy() for p in meta_cow.pages]})
    fetched_copy = FetchedComic.model_construct(meta=meta_copy, remote_pages=fetched.remote_pages)

    def _chapter_worker(job: dict) -> None:
        def _on_progress(done: int, total: int) -> None:
            job["prefetched"] = done
            job["total"] = total

        done, warnings = store.prefetch_chapter(
            fetched_copy,
            chapter,
            on_progress=_on_progress,
            is_cancelled=lambda: bool(job.get("cancelled")),
        )
        job["prefetched"] = done
        job["total"] = chapter.page_count
        job["warnings"] = warnings
        if job.get("cancelled"):
            return
        if any(p.cached and (p.w is None or p.h is None) for p in _chapter_pages_slice(meta_copy, chapter)):
            store.schedule_dimension_backfill(source, source_id, ignore_active_job=True)
        cover_meta = store.load_cover_meta(source, source_id)
        if cover_meta is not None:
            broadcast_event(
                "library_changed",
                {
                    "action": "chapter_cache_complete" if done >= chapter.page_count else "chapter_cache_partial",
                    "source": source,
                    "source_id": source_id,
                    "chapter_id": chapter_id,
                    "timestamp": time.time(),
                },
                curator_only=bool(cover_meta[0]),
            )

    start_job(source, source_id, _chapter_worker, chapter_id=chapter_id)
    return CacheProgress(
        cached=cached,
        total=chapter.page_count,
        complete=False,
    )


@router.get("/api/library/{source}/{source_id}/chapters/{chapter_id}/cover")
@router.get("/api/library/{source}/{source_id}/chapters/{chapter_id}/cover.{ext}")
def chapter_cover(
    source: str,
    source_id: str,
    chapter_id: str,
    request: Request,
    ext: str | None = None,
    w: int | None = None,
) -> Response:
    """T17：章节目录封面（该话第一页），池化在 covers/chapters/ 下，失败前端回落占位。支持 WebP 内容协商。"""
    meta = _require_meta(source, source_id, request)
    chapter = next((c for c in meta.chapters if c.id == chapter_id), None)
    if chapter is None:
        raise HTTPException(status_code=404, detail="没有这个章节")

    target_width = COVER_THUMB_WIDTH if (w is not None and w == COVER_THUMB_WIDTH) else None
    wants_webp = _client_accepts_webp(request, ext)

    return _serve_negotiated_image(
        source=source,
        source_id=source_id,
        wants_webp=wants_webp,
        get_path=lambda target_ext: store.chapter_cover_path(meta, chapter, target_width, ext=target_ext),
        generate_image=lambda fetched, target_ext: (
            store.ensure_webp_chapter_cover(meta, fetched, chapter, target_width)
            if target_ext == "webp"
            else store.ensure_chapter_cover(meta, fetched, chapter, target_width)
        ),
        error_subject=f"章节封面 {chapter_id}",
        hidden_from_guest=meta.hidden_from_guest,
        request=request,
        throttle_guest_cache_miss=True,
    )


@router.post(
    "/api/library/{source}/{source_id}/groups",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def update_comic_groups(
    source: str,
    source_id: str,
    req: UpdateGroupsRequest,
    request: Request,
) -> CompactComicDetail:
    """Updates the selected chapter groups for a comic (e.g. including or excluding tankobon)."""
    require_curator(request)
    _require_known_source(source)
    provider = get_provider(source)
    if provider is None:
        raise HTTPException(status_code=400, detail=f"未找到来源适配器: {source}")

    if not getattr(provider, "supports_groups", False):
        raise HTTPException(status_code=400, detail=f"图源「{source}」不支持章节多分组动态调整")

    existing = store.load_fetched(source, source_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")

    # Cancel any in-flight download jobs to prevent race conditions during group reorganization
    cancel_job(source, source_id)

    # 1. Fetch with requested groups
    try:
        fetched = provider.fetch(source_id, existing=existing, groups_to_fetch=req.selected_groups)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"更新章节分组失败：{exc}") from exc

    # Identify removed chapters safely by checking both chapters and pages
    existing_cids = {p.chapter for p in (existing.meta.pages or []) if p.chapter} or {
        c.id for c in (existing.meta.chapters or [])
    }
    new_cids = {p.chapter for p in (fetched.meta.pages or []) if p.chapter} or {
        c.id for c in (fetched.meta.chapters or [])
    }
    removed_cids = existing_cids - new_cids

    old_pages = list(existing.meta.pages or [])
    old_pos = {(p.chapter, p.file): p.index for p in old_pages if p.chapter}
    indices_shifted = bool(removed_cids) or any(
        old_pos.get((p.chapter, p.file)) not in (None, p.index) for p in (fetched.meta.pages or [])
    )
    if indices_shifted:
        prev_rev = str((existing.meta.raw or {}).get("groups_revision") or existing.meta.updated_at or "")
        fetched.meta.raw = dict(fetched.meta.raw or {})
        fetched.meta.raw["groups_revision"] = _next_monotonic_timestamp(prev_rev)

    # 2. Transactionally save updated metadata, purge/reindex removed chapters & thumbs, then publish cache under lock
    with store._lock_for(source, source_id):
        try:
            meta = store.save_fetched(fetched, refresh=True, reset_custom_pages=True, commit_cache=False)
        except ValueError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        try:
            for cid in removed_cids:
                safe_cid = store._safe(cid)
                chap_dir = store.pages_dir(source, source_id) / safe_cid
                thumb_dir = store.thumbs_dir(source, source_id) / safe_cid
                if chap_dir.exists():
                    shutil.rmtree(chap_dir, ignore_errors=True)
                if thumb_dir.exists():
                    shutil.rmtree(thumb_dir, ignore_errors=True)

            store._reindex_chapter_thumbs(
                source,
                source_id,
                old_pages,
                meta.pages,
                skipped_chapters=removed_cids,
            )

            for ch in existing.meta.chapters or []:
                if ch.id in removed_cids:
                    try:
                        store._unlink_chapter_cover_variants(existing.meta, ch)
                    except Exception:
                        pass
        finally:
            store._commit_written_meta(meta, remote_pages=fetched.remote_pages)

    sync_comic_dialogues(source, source_id)
    broadcast_event(
        "library_changed",
        {
            "action": "update_groups",
            "source": source,
            "source_id": source_id,
            "timestamp": time.time(),
        },
        curator_only=bool(meta.hidden_from_guest),
    )
    return _detail_for_reader(store.compact_detail(meta), request)
