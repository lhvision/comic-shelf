"""Media streaming, page binary delivery, thumbnails, covers, and cache progress router."""

from __future__ import annotations

import logging
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response

from ..auth import is_curator, require_curator
from ..config import COVER_THUMB_WIDTH
from ..diagnostics import _mask_diag_text
from ..jobs import get_job, start_job
from ..models import CacheProgress, FetchedComic, JobInfo, PageResponse
from ..storage.utils import _find_page
from .common import (
    _build_media_response,
    _client_accepts_webp,
    _guess_media_type,
    _image_cache_headers,
    _is_direct_pass_request,
    _job_info_for_reader,
    _media_error_detail,
    _prefetch_worker,
    _require_known_source,
    _require_meta,
    _serve_negotiated_image,
    _stat_nonempty,
    store,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["media"])


@router.get("/api/library/{source}/{source_id}/cache", response_model=CacheProgress)
def cache_progress(source: str, source_id: str, request: Request) -> CacheProgress:
    """Returns the caching progress of the whole comic."""
    meta = _require_meta(source, source_id, request)
    cached = store.cached_page_count(meta)
    return CacheProgress(
        cached=cached,
        total=meta.page_count,
        complete=cached >= meta.page_count,
    )


@router.post(
    "/api/library/{source}/{source_id}/cache",
    response_model=CacheProgress,
    dependencies=[Depends(require_curator)],
)
def cache_all(source: str, source_id: str, request: Request) -> CacheProgress:
    """Triggers background prefetching of all pages and covers in a comic."""
    require_curator(request)
    _require_meta(source, source_id, request)
    fetched = store.load_fetched(source, source_id)
    if fetched is None:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")

    if fetched.meta.custom_pages:
        raise HTTPException(status_code=400, detail="该漫画画页已由馆长重新装订保护，禁止远端自动覆盖。")

    prev_cached = store.cached_page_count(fetched.meta)
    meta_copy = fetched.meta.model_copy(deep=True)
    # 显式存档触发时双向核验并单次落盘：既把历史磁盘已有页记入 album.json/SQLite，又自愈断电遗留的 0 字节残页
    cached = store.reconcile_cached_pages(
        meta_copy,
        backfill_dims=False,
        verify_existing=True,
        persist_cached=True,
    )
    if cached >= meta_copy.page_count:
        if cached > prev_cached or any(page.cached and (page.w is None or page.h is None) for page in meta_copy.pages):
            store.schedule_dimension_backfill(source, source_id)
        return CacheProgress(cached=cached, total=meta_copy.page_count, complete=True)

    fetched_copy = FetchedComic.model_construct(meta=meta_copy, remote_pages=fetched.remote_pages)
    start_job(
        source,
        source_id,
        lambda job: _prefetch_worker(job, fetched_copy, meta_copy.cover_count, True, reconciled=True),
    )

    return CacheProgress(cached=cached, total=meta_copy.page_count, complete=False)


@router.get("/api/library/{source}/{source_id}/cache/job", response_model=JobInfo)
def cache_job(source: str, source_id: str, request: Request) -> JobInfo:
    """Poll an in-flight prefetch job (the UI already polls cache_progress)."""
    _require_meta(source, source_id, request)
    job = get_job(source, source_id)
    if job is None:
        return JobInfo(source=source, source_id=source_id, running=False, done=True, total=0, prefetched=0)
    return _job_info_for_reader(job, request)


@router.get("/api/library/{source}/{source_id}/pages/{index}", response_model=PageResponse)
def page_info(source: str, source_id: str, index: int, request: Request) -> PageResponse:
    """Returns page file link and local cache status for reader navigation."""
    meta = _require_meta(source, source_id, request)
    if index < 1 or index > meta.page_count:
        raise HTTPException(status_code=404, detail=f"页 {index} 不存在")
    page = _find_page(meta.pages, index)
    return PageResponse(
        index=index,
        url=f"/api/library/{source}/{source_id}/pages/{index}/file",
        cached=page.cached if page is not None else False,
    )


@router.get("/api/library/{source}/{source_id}/pages/{index}/file")
@router.get("/api/library/{source}/{source_id}/pages/{index}/file.{ext}")
def page_file(source: str, source_id: str, index: int, request: Request, ext: str | None = None) -> Response:
    """Streams original decoded page image with 304 ETag fast-path and long-lived immutable caching."""
    meta = _require_meta(source, source_id, request)
    if index < 1 or index > meta.page_count:
        raise HTTPException(status_code=404, detail=f"页 {index} 不存在")

    headers = _image_cache_headers(
        hidden_from_guest=meta.hidden_from_guest,
        is_direct=_is_direct_pass_request(request),
    )
    page_path = store.page_path(meta, index)
    page_st = _stat_nonempty(page_path)
    if page_st is not None:
        return _build_media_response(
            page_path,
            page_st,
            request,
            media_type=_guess_media_type(page_path.suffix),
            headers=headers,
        )

    fetched = store.load_fetched(source, source_id)
    if fetched is None:
        raise HTTPException(status_code=404, detail="本子缓存不完整，请先刷新导入")

    try:
        path = store.ensure_page(fetched, index)
    except HTTPException:
        raise
    except (FileNotFoundError, KeyError) as exc:
        logger.warning("Page %d missing for %s/%s: %s", index, source, source_id, _mask_diag_text(str(exc)))
        raise HTTPException(
            status_code=404,
            detail=_media_error_detail("页面文件不存在", exc, request),
        ) from None
    except Exception as exc:
        logger.warning("Page %d download failed for %s/%s: %s", index, source, source_id, _mask_diag_text(str(exc)))
        raise HTTPException(
            status_code=502,
            detail=_media_error_detail("页面下载失败", exc, request, fallback_suffix="，请稍后重试"),
        ) from None
    return _build_media_response(
        path,
        _stat_nonempty(path),
        request,
        media_type=_guess_media_type(path.suffix),
        headers=headers,
    )


@router.get("/api/library/{source}/{source_id}/pages/{index}/thumbnail")
@router.get("/api/library/{source}/{source_id}/pages/{index}/thumbnail.{ext}")
def page_thumbnail(source: str, source_id: str, index: int, request: Request, ext: str | None = None) -> Response:
    """Lightweight WebP/JPEG for the detail-page page-index grid (`ext` bound for CDN caching)."""
    meta = _require_meta(source, source_id, request)
    if index < 1 or index > meta.page_count:
        raise HTTPException(status_code=404, detail=f"页 {index} 不存在")

    wants_webp = _client_accepts_webp(request, ext)
    target_ext = "webp" if wants_webp else "jpg"
    media_type = "image/webp" if wants_webp else "image/jpeg"

    headers = _image_cache_headers(
        hidden_from_guest=meta.hidden_from_guest,
        vary_accept=True,
        is_direct=_is_direct_pass_request(request),
    )
    thumb_path = store.page_thumb_path(meta, index, ext=target_ext)
    thumb_st = _stat_nonempty(thumb_path)
    if thumb_st is not None:
        return _build_media_response(
            thumb_path,
            thumb_st,
            request,
            media_type=media_type,
            headers=headers,
        )

    fetched = store.load_fetched(source, source_id)
    if fetched is None:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")

    try:
        path = store.ensure_page_thumb(meta, fetched, index, ext=target_ext)
    except HTTPException:
        raise
    except (FileNotFoundError, KeyError) as exc:
        logger.warning("Thumb %d missing for %s/%s: %s", index, source, source_id, _mask_diag_text(str(exc)))
        raise HTTPException(
            status_code=404,
            detail=_media_error_detail("缩略图源文件不存在", exc, request),
        ) from None
    except Exception as exc:
        logger.warning("Thumb %d generation failed for %s/%s: %s", index, source, source_id, _mask_diag_text(str(exc)))
        raise HTTPException(
            status_code=502,
            detail=_media_error_detail("页面缩略图生成失败", exc, request, fallback_suffix="，请稍后重试"),
        ) from None
    return _build_media_response(
        path,
        _stat_nonempty(path),
        request,
        media_type=media_type,
        headers=headers,
    )


@router.get("/api/library/{source}/{source_id}/covers/{index}/file")
@router.get("/api/library/{source}/{source_id}/covers/{index}/file.{ext}")
def cover_file(
    source: str,
    source_id: str,
    index: int,
    request: Request,
    v: str | None = None,
    ext: str | None = None,
    w: int | None = None,
) -> Response:
    """Streams comic cover thumbnail with WebP/JPEG negotiation, 304 fast-path, and width adaptation."""
    _require_known_source(source)
    cover_meta = store.load_cover_meta(source, source_id)
    if cover_meta is None:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")
    hidden_from_guest, page_count, max_covers = cover_meta
    if not is_curator(request) and hidden_from_guest:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")
    if index < 1 or index > max_covers or index > page_count:
        raise HTTPException(status_code=404, detail=f"封面 {index} 不存在")

    target_width = COVER_THUMB_WIDTH if (w is not None and w == COVER_THUMB_WIDTH) else None
    wants_webp = _client_accepts_webp(request, ext)

    def _generate_cover(fetched: FetchedComic | None, target_ext: str) -> Path:
        meta = fetched.meta if fetched is not None else store.load_meta(source, source_id)
        if meta is None:
            raise HTTPException(status_code=404, detail="本子还没有导入本地书库")
        if target_ext == "webp":
            return store.ensure_webp_cover(meta, fetched, index, target_width)
        return store.ensure_cover(meta, fetched, index, target_width)

    return _serve_negotiated_image(
        source=source,
        source_id=source_id,
        wants_webp=wants_webp,
        get_path=lambda target_ext: store.cover_file_path(source, source_id, index, target_width, ext=target_ext),
        generate_image=_generate_cover,
        error_subject=f"封面 {index}",
        hidden_from_guest=hidden_from_guest,
        request=request,
    )
