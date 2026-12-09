"""Common dependencies, helpers, and shared store instance for Paper Room routers."""

from __future__ import annotations

import hashlib
import logging
import os
import stat
import time
from collections.abc import Callable
from datetime import UTC
from email.utils import formatdate, parsedate_to_datetime
from pathlib import Path
from types import MappingProxyType
from typing import Any

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, Response

from ..abuse import check_guest_rate_limit
from ..auth import get_current_user_id, get_request_auth_identity, get_user_context, is_auth_required, is_curator
from ..db import is_user_favorite
from ..diagnostics import _mask_diag_text
from ..events import broadcast_event
from ..models import ComicMeta, CompactComicDetail, FetchedComic, JobInfo
from ..providers.registry import PROVIDERS
from ..storage import ComicStore

logger = logging.getLogger(__name__)

_MEDIA_TYPES: dict[str, str] = {
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".avif": "image/avif",
}

_MEDIA_CHUNK_SIZE = 512 * 1024


def _stat_nonempty(path: Path) -> os.stat_result | None:
    """Single-syscall stat returning ``os.stat_result`` when ``path`` is a non-empty regular file."""
    try:
        st = path.stat()
        return st if stat.S_ISREG(st.st_mode) and st.st_size > 0 else None
    except OSError:
        return None


def _compute_etag(st: os.stat_result) -> str:
    """Starlette-identical ETag derived from (mtime, size)."""
    etag_base = f"{st.st_mtime}-{st.st_size}"
    return f'"{hashlib.md5(etag_base.encode(), usedforsecurity=False).hexdigest()}"'


def _is_not_modified(inm: str, ims: str, etag: str, mtime: float) -> bool:
    """RFC 9110 conditional request check for If-None-Match / If-Modified-Since."""
    if inm:
        for raw_tag in inm.split(","):
            tag = raw_tag.strip()
            if tag == "*":
                return True
            if tag.startswith("W/"):
                tag = tag[2:].strip()
            if tag == etag:
                return True
        return False
    if ims:
        try:
            ims_dt = parsedate_to_datetime(ims)
            if ims_dt.tzinfo is None:
                ims_dt = ims_dt.replace(tzinfo=UTC)
            if int(mtime) <= int(ims_dt.timestamp()):
                return True
        except TypeError, ValueError, OverflowError:
            pass
    return False


def _build_media_response(
    path: Path,
    st: os.stat_result | None,
    request: Request | None,
    *,
    media_type: str,
    headers: dict[str, str],
) -> FileResponse | Response:
    """Serve 304 Not Modified on conditional hit, or FileResponse reusing ``stat_result`` (zero duplicate stat)."""
    if st is None:
        st = _stat_nonempty(path)
    if st is not None and request is not None:
        inm = request.headers.get("if-none-match", "")
        ims = request.headers.get("if-modified-since", "")
        if inm or ims:
            etag = _compute_etag(st)
            if _is_not_modified(inm, ims, etag, st.st_mtime):
                resp_headers = dict(headers)
                resp_headers["ETag"] = etag
                resp_headers["Last-Modified"] = formatdate(st.st_mtime, usegmt=True)
                return Response(status_code=304, headers=resp_headers)
    resp = FileResponse(path, media_type=media_type, headers=headers, stat_result=st)
    resp.chunk_size = _MEDIA_CHUNK_SIZE
    return resp


_IMAGE_CACHE_HEADERS_PUBLIC = MappingProxyType(
    {
        "Cache-Control": "public, max-age=2592000, immutable",
        "X-Content-Type-Options": "nosniff",
    }
)
_IMAGE_CACHE_HEADERS_PRIVATE = MappingProxyType(
    {
        "Cache-Control": "private, max-age=2592000, immutable",
        "X-Content-Type-Options": "nosniff",
    }
)
_IMAGE_CACHE_HEADERS_HIDDEN = MappingProxyType(
    {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Paper-Room-Hidden": "1",
    }
)
# Immutable cache control with Vary: Accept for WebP/JPEG content-negotiated responses
CACHE_CONTROL_IMMUTABLE_VARY = MappingProxyType(
    {
        "Cache-Control": "public, max-age=31536000, immutable",
        "Vary": "Accept",
        "X-Content-Type-Options": "nosniff",
    }
)
_IMAGE_CACHE_HEADERS_PRIVATE_VARY = MappingProxyType(
    {
        "Cache-Control": "private, max-age=2592000, immutable",
        "Vary": "Accept",
        "X-Content-Type-Options": "nosniff",
    }
)
_IMAGE_CACHE_HEADERS_HIDDEN_VARY = MappingProxyType(
    {
        "Cache-Control": "private, no-store",
        "Vary": "Accept",
        "X-Content-Type-Options": "nosniff",
        "X-Paper-Room-Hidden": "1",
    }
)


def _is_direct_pass_request(request: Request | None) -> bool:
    """True when the request is authenticated via a single-book temporary direct pass."""
    return request is not None and get_current_user_id(request).startswith("direct:")


def _image_cache_headers(
    *,
    hidden_from_guest: bool = False,
    vary_accept: bool = False,
    is_direct: bool = False,
) -> dict[str, str]:
    """Returns image cache headers, forcing `private, no-store` on hidden comics and `private` under auth/direct-pass.

    Hidden comics emit `Cache-Control: private, no-store` + `X-Paper-Room-Hidden: 1` so neither browser HTTP
    disk caches (even over LAN HTTP where Clear-Site-Data is ignored) nor Workbox retain hidden images across
    identity switches; single-book direct passes emit `X-Paper-Room-Direct: 1` to exclude them from Workbox.
    """
    if hidden_from_guest:
        template = _IMAGE_CACHE_HEADERS_HIDDEN_VARY if vary_accept else _IMAGE_CACHE_HEADERS_HIDDEN
    elif is_direct or is_auth_required():
        template = _IMAGE_CACHE_HEADERS_PRIVATE_VARY if vary_accept else _IMAGE_CACHE_HEADERS_PRIVATE
    else:
        template = CACHE_CONTROL_IMMUTABLE_VARY if vary_accept else _IMAGE_CACHE_HEADERS_PUBLIC
    headers = dict(template)
    if is_direct:
        headers["X-Paper-Room-Direct"] = "1"
    return headers


# Global singleton storage instance
store = ComicStore()


def _require_known_source(source: str) -> None:
    """Validates source provider key against registered provider map in O(1)."""
    if source not in PROVIDERS:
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


def _detail_for_reader(detail: CompactComicDetail, request: Request) -> CompactComicDetail:
    """把详情响应里的喜欢状态换成当前读者自己的；返回已有本子详情的接口（查看、改资料、改章节、增删画页）都经过这里。

    detail.meta 可能源自共享紧凑缓存对象：喜欢属于读者个人，只能设在副本上，否则会跨读者串写或污染缓存（PITFALLS #181）。
    """
    meta = detail.meta
    favorite = is_user_favorite(get_current_user_id(request), meta.source, meta.source_id)
    detail.meta = meta.model_copy(update={"favorite": favorite})
    return detail


def _guess_media_type(suffix: str) -> str:
    """Resolves standard MIME media type from image file suffix."""
    return _MEDIA_TYPES.get(suffix.lower(), "application/octet-stream")


def _client_accepts_webp(request: Request, ext: str | None = None) -> bool:
    """Detects whether client prefers or explicitly requests WebP image format."""
    if ext:
        return ext.lower() == "webp"
    accept = request.headers.get("accept", "")
    return "image/webp" in accept


def _media_error_detail(prefix: str, exc: Exception, request: Request | None, *, fallback_suffix: str = "") -> str:
    """Return sanitized exception detail for curators, or generic message for non-curators to prevent path/proxy leaks."""
    if request is not None and is_curator(request):
        return f"{prefix}：{_mask_diag_text(str(exc))}"
    return f"{prefix}{fallback_suffix}"


def _job_info_for_reader(job: dict[str, Any], request: Request) -> JobInfo:
    """Project a background job dict into ``JobInfo``, redacting error/warning internals for non-curators."""
    raw_err = str(job.get("error") or "")
    raw_warnings = [str(w) for w in (job.get("warnings") or []) if w]
    payload: dict[str, Any] = dict(job)
    if is_curator(request):
        payload["error"] = _mask_diag_text(raw_err)
        payload["warnings"] = [_mask_diag_text(w) for w in raw_warnings]
    else:
        payload["error"] = "缓存任务执行失败，请联系馆长排查" if raw_err else ""
        payload["warnings"] = ["部分画页缓存未完成"] if raw_warnings else []
    return JobInfo(**payload)


def _guest_media_rate_key(
    request: Request,
    *,
    uid: str | None = None,
    role: str | None = None,
) -> int | str | None:
    """Resolve the guest token-bucket key for ``request`` when caller has ``guest`` role, else ``None``."""
    if uid is None or role is None:
        uid, _name, role = get_user_context(request)
    if role != "guest":
        return None
    if uid.startswith("guest:"):
        try:
            return int(uid.split(":", 1)[1])
        except ValueError, IndexError:
            return uid
    if uid.startswith("direct:"):
        ident = get_request_auth_identity(request)
        dp_id = getattr(ident, "direct_pass_id", None)
        return f"direct_pass:{dp_id}" if dp_id else uid
    return None


def _serve_negotiated_image(
    *,
    source: str,
    source_id: str,
    wants_webp: bool,
    get_path: Callable[[str], Path],
    generate_image: Callable[[FetchedComic | None, str], Path],
    error_subject: str = "封面",
    hidden_from_guest: bool = False,
    request: Request | None = None,
    throttle_guest_cache_miss: bool = False,
) -> FileResponse | Response:
    """Serves a content-negotiated image (WebP or JPEG) with 304 fast-path."""
    ext = "webp" if wants_webp else "jpg"
    media_type = "image/webp" if wants_webp else "image/jpeg"
    headers = _image_cache_headers(
        hidden_from_guest=hidden_from_guest,
        vary_accept=True,
        is_direct=_is_direct_pass_request(request),
    )

    existing = get_path(ext)
    existing_st = _stat_nonempty(existing)
    if existing_st is not None:
        return _build_media_response(
            existing,
            existing_st,
            request,
            media_type=media_type,
            headers=headers,
        )

    if throttle_guest_cache_miss and request is not None:
        rate_key = _guest_media_rate_key(request)
        if rate_key is not None and not check_guest_rate_limit(rate_key):
            raise HTTPException(
                status_code=429,
                detail="阅读翻页速率异常（超过 180 页/分钟），请稍憩数秒",
                headers={"Retry-After": "5"},
            )

    fetched = store.load_fetched(source, source_id)
    try:
        path = generate_image(fetched, ext)
    except (FileNotFoundError, KeyError) as exc:
        logger.warning("%s missing for %s/%s: %s", error_subject, source, source_id, _mask_diag_text(str(exc)))
        raise HTTPException(
            status_code=404,
            detail=_media_error_detail(f"{error_subject}不存在或缓存不完整", exc, request),
        ) from None
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning(
            "%s generation failed for %s/%s: %s", error_subject, source, source_id, _mask_diag_text(str(exc))
        )
        raise HTTPException(
            status_code=502,
            detail=_media_error_detail(f"{error_subject}生成失败", exc, request, fallback_suffix="，请稍后重试"),
        ) from None

    return _build_media_response(
        path,
        _stat_nonempty(path),
        request,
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
            cover_meta = store.load_cover_meta(fetched.meta.source, fetched.meta.source_id)
            if cover_meta is not None:
                broadcast_event(
                    "library_changed",
                    {
                        "action": "cache_complete" if is_complete else "cache_partial",
                        "source": fetched.meta.source,
                        "source_id": fetched.meta.source_id,
                        "timestamp": time.time(),
                    },
                    curator_only=bool(cover_meta[0]),
                )
