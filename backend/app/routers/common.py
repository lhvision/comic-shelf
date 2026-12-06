"""Common dependencies, helpers, and shared store instance for Paper Room routers."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse

from ..auth import get_current_user_id, is_curator
from ..db import is_user_favorite
from ..events import broadcast_event
from ..models import ComicDetail, ComicMeta, FetchedComic
from ..providers import provider_list
from ..storage import ComicStore
from ..storage.media import _file_nonempty

logger = logging.getLogger(__name__)

_IMAGE_CACHE_HEADERS_PUBLIC = {
    "Cache-Control": "public, max-age=2592000, immutable",
    "X-Content-Type-Options": "nosniff",
}
_IMAGE_CACHE_HEADERS_PRIVATE = {
    "Cache-Control": "private, max-age=2592000, immutable",
    "X-Content-Type-Options": "nosniff",
}
# Immutable cache control with Vary: Accept for WebP/JPEG content-negotiated responses
CACHE_CONTROL_IMMUTABLE_VARY = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Vary": "Accept",
    "X-Content-Type-Options": "nosniff",
}
_IMAGE_CACHE_HEADERS_PRIVATE_VARY = {
    "Cache-Control": "private, max-age=2592000, immutable",
    "Vary": "Accept",
    "X-Content-Type-Options": "nosniff",
}


def _image_cache_headers(*, hidden_from_guest: bool = False, vary_accept: bool = False) -> dict[str, str]:
    """Returns immutable image cache headers, forcing `private` for hidden comics to prevent CDN leaks."""
    if vary_accept:
        return _IMAGE_CACHE_HEADERS_PRIVATE_VARY if hidden_from_guest else CACHE_CONTROL_IMMUTABLE_VARY
    return _IMAGE_CACHE_HEADERS_PRIVATE if hidden_from_guest else _IMAGE_CACHE_HEADERS_PUBLIC


# Global singleton storage instance
store = ComicStore()


def _require_known_source(source: str) -> None:
    """Validates source provider key against registered provider list."""
    if source not in {p["key"] for p in provider_list()}:
        raise HTTPException(status_code=404, detail=f"未知来源：{source}")


def _require_meta(source: str, source_id: str, request: Request | None = None) -> ComicMeta:
    """Loads comic metadata from disk, enforcing guest privacy boundaries."""
    _require_known_source(source)
    meta = store.load_meta(source, source_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")
    if request is not None and not is_curator(request) and getattr(meta, "hidden_from_guest", False):
        raise HTTPException(status_code=404, detail="本子还没有导入本地书库")
    return meta


def _detail_for_reader(detail: ComicDetail, request: Request) -> ComicDetail:
    """把详情响应里的喜欢状态换成当前读者自己的；返回已有本子详情的接口（查看、改资料、改章节、增删画页）都经过这里。

    detail.meta 是全体读者共享的缓存对象：喜欢属于读者个人，只能设在副本上，否则会随下一次元数据保存落进 album.json（PITFALLS #181）。
    """
    meta = detail.meta
    favorite = is_user_favorite(get_current_user_id(request), meta.source, meta.source_id)
    detail.meta = meta.model_copy(update={"favorite": favorite})
    return detail


def _guess_media_type(suffix: str) -> str:
    """Resolves standard MIME media type from image file suffix."""
    return {
        ".webp": "image/webp",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".gif": "image/gif",
        ".bmp": "image/bmp",
        ".avif": "image/avif",
    }.get(suffix.lower(), "application/octet-stream")


def _client_accepts_webp(request: Request, ext: str | None = None) -> bool:
    """Detects whether client prefers or explicitly requests WebP image format."""
    if ext:
        return ext.lower() == "webp"
    accept = request.headers.get("accept", "")
    return "image/webp" in accept


def _serve_negotiated_image(
    *,
    source: str,
    source_id: str,
    wants_webp: bool,
    get_path: Callable[[str], Path],
    generate_image: Callable[[FetchedComic | None, str], Path],
    error_subject: str = "封面",
    hidden_from_guest: bool = False,
) -> FileResponse:
    """Serves a content-negotiated image (WebP or JPEG), generating it on-demand if missing."""
    ext = "webp" if wants_webp else "jpg"
    media_type = "image/webp" if wants_webp else "image/jpeg"
    headers = _image_cache_headers(hidden_from_guest=hidden_from_guest, vary_accept=True)

    existing = get_path(ext)
    if _file_nonempty(existing):
        return FileResponse(
            existing,
            media_type=media_type,
            headers=headers,
        )

    fetched = store.load_fetched(source, source_id)
    try:
        path = generate_image(fetched, ext)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=f"{error_subject}不存在或缓存不完整：{exc}") from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"{error_subject}生成失败：{exc}") from exc

    return FileResponse(
        path,
        media_type=media_type,
        headers=headers,
    )


def _prefetch_worker(
    job: dict[str, Any],
    fetched: FetchedComic,
    cover_count: int,
    prefetch_all: bool,
    *,
    reconciled: bool = False,
) -> None:
    """Run inside a background thread; keeps job progress fresh for polling."""
    meta = fetched.meta
    if meta.custom_pages:
        job["status"] = "done"
        job["prefetched"] = meta.page_count
        job["total"] = meta.page_count
        return

    if not reconciled:
        store.reconcile_cached_pages(meta, backfill_dims=False, verify_existing=True, persist_cached=True)
    initial_cached = store.cached_page_count(meta)
    job["total"] = meta.page_count
    job["prefetched"] = initial_cached

    def _on_progress(batch_done: int, batch_total: int) -> None:
        job["prefetched"] = min(initial_cached + batch_done, meta.page_count)
        job["total"] = meta.page_count

    warnings: list[str] = []
    try:
        _done, warnings = store.prefetch(
            fetched,
            cover_count=cover_count,
            prefetch_all=prefetch_all,
            on_progress=_on_progress,
            reconcile=False,
            is_cancelled=lambda: bool(job.get("cancelled")),
        )
    finally:
        if not job.get("cancelled"):
            final_cached = store.cached_page_count(meta)
            job["prefetched"] = final_cached
            job["total"] = meta.page_count
            job["warnings"] = warnings
            if any(page.cached and (page.w is None or page.h is None) for page in meta.pages):
                store.schedule_dimension_backfill(fetched.meta.source, fetched.meta.source_id, ignore_active_job=True)
            is_complete = final_cached >= meta.page_count
            broadcast_event(
                "library_changed",
                {
                    "action": "cache_complete" if is_complete else "cache_partial",
                    "source": fetched.meta.source,
                    "source_id": fetched.meta.source_id,
                    "timestamp": time.time(),
                },
            )
