"""Library browsing, indexing, faceted search, discovery ranking, comic imports, and metadata management router."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict
from datetime import UTC, datetime
from functools import lru_cache
from typing import Any

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from ..abuse import check_user_mutation_rate_limit
from ..auth import get_current_user_id, is_curator, require_curator
from ..db import (
    batch_existing_comic_keys,
    batch_find_comic_mirrors,
    find_comic_mirrors,
    get_library_facets,
    get_user_progress,
    query_library_index,
    set_user_favorite,
    set_user_progress,
)
from ..diagnostics import log_import_diag
from ..events import broadcast_event
from ..gate import get_guest_hide_new_comics
from ..jobs import start_job
from ..models import (
    CompactComicDetail,
    DeleteResponse,
    DiscoveryFeed,
    DuplicateCheckMatch,
    FavoriteRequest,
    FavoriteResponse,
    FetchedComic,
    ImportRequest,
    ImportResult,
    LibraryFacetsResponse,
    LibraryPageResponse,
    LibraryStats,
    LibrarySummary,
    MetadataUpdateRequest,
    ReadingProgressRequest,
    ReadingProgressResponse,
)
from ..providers import get_provider
from ..providers.base import is_avif_bytes
from .common import _detail_for_reader, _prefetch_worker, _require_known_source, _require_meta, store

router = APIRouter(tags=["library"])

SUPPORTED_DISCOVERY_SOURCES = ("jm", "picacg")
DISCOVERY_SOURCE_PATTERN = f"^({'|'.join(SUPPORTED_DISCOVERY_SOURCES)})$"


@lru_cache(maxsize=4096)
def _cover_version_tag(updated_at: str) -> str:
    return f"?v={hashlib.md5(updated_at.encode()).hexdigest()[:8]}"


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw or raw == "[]":
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _row_to_library_summary(row: dict[str, Any]) -> LibrarySummary:
    """Transforms an indexed SQLite row into a strongly typed LibrarySummary schema."""
    source = row["source"]
    source_id = row["source_id"]
    page_count = int(row["page_count"])
    cover_count = int(row["cover_count"])
    cover_indices = _parse_json_list(row.get("cover_indices_json"))
    updated_at = row.get("updated_at") or ""

    count = len(cover_indices) if cover_indices else min(cover_count, page_count)
    v_tag = _cover_version_tag(updated_at) if updated_at else ""
    cover_paths = (
        [f"/api/library/{source}/{source_id}/covers/{index}/file.webp{v_tag}" for index in range(1, max(1, count) + 1)]
        if page_count > 0
        else []
    )
    interval_raw = row.get("auto_update_interval_days")
    return LibrarySummary(
        source=source,
        source_id=source_id,
        display_id=row["display_id"],
        title=row["title"],
        authors=_parse_json_list(row["authors_json"]),
        works=_parse_json_list(row["works_json"]),
        actors=_parse_json_list(row["actors_json"]),
        tags=_parse_json_list(row["tags_json"]),
        chapter_titles=_parse_json_list(row["chapter_titles_json"]),
        auto_update_interval_days=int(interval_raw) if interval_raw is not None else 15,
        page_count=page_count,
        cached_pages=int(row["cached_pages"]),
        cover_count=cover_count,
        views=str(row["views"]),
        likes=str(row["likes"]),
        uploaded_at=str(row.get("uploaded_at") or ""),
        published_at=str(row.get("published_at") or ""),
        updated_at=updated_at,
        imported_at=str(row.get("imported_at") or ""),
        hidden_from_guest=bool(row["hidden_from_guest"]),
        favorite=bool(row["is_favorite"]),
        last_page=int(row["last_page"]),
        read_total_pages=int(row.get("read_total_pages") or 0),
        read_updated_at=int(row.get("read_updated_at") or 0),
        cover_paths=cover_paths,
    )


@router.get("/api/library", response_model=LibraryPageResponse)
async def library(
    request: Request,
    page: int = Query(default=1, ge=1, description="当前页码"),
    page_size: int = Query(default=24, ge=1, le=120, description="每页条数"),
    status: str = Query(default="all", pattern="^(all|reading|completed|unread)$", description="阅读状态"),
    favorite: bool = Query(default=False, description="只看喜欢"),
    source: str | None = Query(default=None, description="来源过滤 (jm, picacg, local)"),
    q: str | None = Query(default=None, max_length=200, description="标题/作者/标签过滤"),
    scope: str = Query(
        default="all",
        pattern="^(all|title_id|id|author|tag)$",
        description="检索范围限制 (all, title_id, id, author, tag)",
    ),
    tag: str | None = Query(default=None, description="单标签过滤"),
    tags: str | None = Query(default=None, description="逗号分隔的多标签交集过滤（最多支持 5 个）"),
    sort: str = Query(default="recent", pattern="^(recent|title|pages|cached)$", description="排序方式"),
    ids: str | None = Query(default=None, description="指定逗号分隔的 source:source_id 列表，精准获取目标漫画"),
    offset: int | None = Query(default=None, ge=0, description="显式偏移量（支持平滑流式追加）"),
) -> LibraryPageResponse:
    """Queries indexed library items with multi-dimensional filtering, pagination, and sorting."""
    user_id = get_current_user_id(request)
    is_cur = is_curator(request)
    rows, total = await anyio.to_thread.run_sync(
        lambda: query_library_index(
            user_id=user_id,
            is_curator=is_cur,
            page=page,
            page_size=page_size,
            status=status,
            favorite=favorite,
            source=source,
            q=q,
            scope=scope,
            tag=tag,
            tags=tags,
            sort=sort,
            ids=ids,
            offset=offset,
        )
    )
    items = [_row_to_library_summary(r) for r in rows]
    actual_offset = offset if offset is not None else (page - 1) * page_size
    has_more = (actual_offset + len(items)) < total
    return LibraryPageResponse(
        items=items,
        total=total,
        page=page,
        page_size=page_size,
        has_more=has_more,
    )


@router.get("/api/library/facets", response_model=LibraryFacetsResponse)
async def library_facets(
    request: Request,
    source: str | None = Query(default=None, description="来源过滤"),
    bypass_cache: bool = Query(default=False, description="是否跳过进程内存缓存强制重算"),
) -> LibraryFacetsResponse:
    """Aggregates bookshelf facets, reading status statistics, and top tags."""
    if source:
        _require_known_source(source)
    is_cur = is_curator(request)
    can_bypass = is_cur and bypass_cache
    data = await anyio.to_thread.run_sync(
        lambda: get_library_facets(is_curator=is_cur, source=source, bypass_cache=can_bypass)
    )
    return LibraryFacetsResponse(
        stats=LibraryStats(**data["stats"]),
        top_tags=data["top_tags"],
    )


@router.get("/api/discovery/ranking", response_model=DiscoveryFeed)
def discovery_ranking(
    request: Request,
    source: str = Query(default="jm", pattern=DISCOVERY_SOURCE_PATTERN),
    timeframe: str = Query(default="week", pattern="^(week|month|day)$"),
    refresh: bool = False,
) -> DiscoveryFeed:
    """Fetches trending or popular comic rankings from upstream providers (curator only)."""
    require_curator(request)

    now_ts = time.time()
    cached_feed = store.load_discovery_feed(timeframe, source=source)
    feed: DiscoveryFeed | None = None
    provider = get_provider(source)

    if not refresh and cached_feed is not None:
        try:
            if cached_feed.updated_at:
                feed_dt = datetime.fromisoformat(cached_feed.updated_at)
                feed_ts = feed_dt.timestamp()
                time_diff = now_ts - feed_ts
                if -60 <= time_diff < 12 * 3600:
                    feed = cached_feed
        except Exception:
            pass

    if feed is None:
        try:
            items = provider.fetch_ranking(timeframe=timeframe)
            if not items and cached_feed is not None:
                feed = cached_feed
            else:
                feed = DiscoveryFeed(
                    source=source,
                    timeframe=timeframe,
                    updated_at=datetime.now(UTC).isoformat(),
                    items=items,
                )
                if items:
                    store.save_discovery_feed(feed)
        except Exception as exc:
            if cached_feed is not None:
                feed = cached_feed
            else:
                raise HTTPException(status_code=502, detail=f"拉取排行榜失败：{exc}") from exc
    # Self-heal historical cached feeds missing cover_url via provider hook
    if feed is not None and hasattr(provider, "format_cover_url"):
        for item in feed.items:
            if not item.cover_url:
                item.cover_url = provider.format_cover_url(item.source_id)

    # Populate in_library status via single batch SQL check (eliminating N+1 load_cover_meta queries)
    cur_is_curator = is_curator(request)
    existing_keys = batch_existing_comic_keys([(item.source, item.source_id) for item in feed.items])
    missing_items: list[tuple[str, str, str]] = []
    for item in feed.items:
        in_lib = (item.source, item.source_id) in existing_keys or store.album_path(
            item.source, item.source_id
        ).is_file()
        item.in_library = in_lib
        if not in_lib:
            missing_items.append((item.source, item.source_id, item.title))

    if missing_items:
        mirrors_map = batch_find_comic_mirrors(missing_items, is_curator=cur_is_curator)
        for item in feed.items:
            if not item.in_library:
                match = mirrors_map.get((item.source, item.source_id))
                if match:
                    item.mirror_source = match["source"]
                    item.mirror_source_id = match["source_id"]

    return feed


# In-memory true LRU cache for discovery covers (zero disk write under Scheme A)
# Key: f"{source}:{source_id}" -> (timestamp: float, content: bytes, media_type: str)
_discovery_cover_cache: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()
_discovery_cover_inflight: dict[str, threading.Event] = {}
_discovery_cover_lock = threading.Lock()
_DISCOVERY_COVER_CACHE_MAX = 100
_DISCOVERY_COVER_TTL = 3600.0  # 1 hour


def _sniff_image_media_type(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if is_avif_bytes(data):
        return "image/avif"
    return "image/jpeg"


def _discovery_cover_headers(cache_state: str) -> dict[str, str]:
    return {
        "Cache-Control": "private, max-age=3600",
        "X-Discovery-Cover-Cache": cache_state,
        "X-Content-Type-Options": "nosniff",
    }


@router.get("/api/discovery/cover")
def discovery_cover(
    request: Request,
    source: str = Query(default="jm", pattern=DISCOVERY_SOURCE_PATTERN),
    source_id: str = Query(...),
    cover_url: str | None = None,
) -> Response:
    """Proxies and caches remote discovery cover images in memory only (curator only).
    Zero disk writes under Scheme A (on-demand viewing).
    """
    require_curator(request)

    cache_key = f"{source}:{source_id}"
    now = time.time()

    with _discovery_cover_lock:
        if cache_key in _discovery_cover_cache:
            cached_ts, cached_data, cached_type = _discovery_cover_cache[cache_key]
            if now - cached_ts < _DISCOVERY_COVER_TTL:
                _discovery_cover_cache.move_to_end(cache_key)
                return Response(
                    content=cached_data,
                    media_type=cached_type,
                    headers=_discovery_cover_headers("HIT"),
                )
            else:
                _discovery_cover_cache.pop(cache_key, None)

        # Singleflight: coordinate concurrent requests for the same cover
        if cache_key in _discovery_cover_inflight:
            event = _discovery_cover_inflight[cache_key]
            is_leader = False
        else:
            event = threading.Event()
            _discovery_cover_inflight[cache_key] = event
            is_leader = True

    if not is_leader:
        # Wait for the in-flight leader to finish downloading
        event.wait(timeout=20.0)
        with _discovery_cover_lock:
            if cache_key in _discovery_cover_cache:
                cached_ts, cached_data, cached_type = _discovery_cover_cache[cache_key]
                if time.time() - cached_ts < _DISCOVERY_COVER_TTL:
                    _discovery_cover_cache.move_to_end(cache_key)
                    return Response(
                        content=cached_data,
                        media_type=cached_type,
                        headers=_discovery_cover_headers("HIT"),
                    )

    provider = get_provider(source)
    try:
        # Resolve target cover_url if not explicitly provided
        resolved_cover_url = cover_url.strip() if isinstance(cover_url, str) else ""
        if not resolved_cover_url:
            for tf in ("week", "month", "day"):
                cached_feed = store.load_discovery_feed(tf, source=source)
                if cached_feed:
                    for item in cached_feed.items:
                        if item.source_id == source_id and item.cover_url:
                            resolved_cover_url = item.cover_url
                            break
                if resolved_cover_url:
                    break

        if not resolved_cover_url and hasattr(provider, "format_cover_url"):
            try:
                resolved_cover_url = provider.format_cover_url(source_id)
            except Exception:
                resolved_cover_url = ""

        if not resolved_cover_url:
            raise HTTPException(status_code=404, detail="未找到该条目的封面图片地址")

        if not hasattr(provider, "download_cover_by_url"):
            raise HTTPException(status_code=400, detail=f"图源 {source} 不支持直接封面代理")

        try:
            data = provider.download_cover_by_url(resolved_cover_url)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"拉取封面失败: {exc}") from exc

        if not data:
            raise HTTPException(status_code=404, detail="无法下载该漫画封面或封面已失效")

        media_type = _sniff_image_media_type(data)

        with _discovery_cover_lock:
            if cache_key in _discovery_cover_cache:
                _discovery_cover_cache.move_to_end(cache_key)
            elif len(_discovery_cover_cache) >= _DISCOVERY_COVER_CACHE_MAX:
                _discovery_cover_cache.popitem(last=False)
            _discovery_cover_cache[cache_key] = (now, data, media_type)

        return Response(
            content=data,
            media_type=media_type,
            headers=_discovery_cover_headers("MISS"),
        )
    finally:
        if is_leader:
            with _discovery_cover_lock:
                _discovery_cover_inflight.pop(cache_key, None)
            event.set()


@router.post(
    "/api/library/import",
    response_model=ImportResult,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def import_comic(req: ImportRequest) -> ImportResult:
    """Imports remote comic metadata into local library and initiates background page caching."""
    t_start = time.perf_counter()
    log_import_diag("IMPORT-START", f"source={req.source} id={req.id} refresh={req.refresh}")
    provider = get_provider(req.source)
    try:
        source_id = provider.normalize_id(req.id)
    except ValueError as exc:
        log_import_diag("IMPORT-ERROR", f"source={req.source} id={req.id} stage=normalize_id error={exc}")
        raise HTTPException(status_code=400, detail=str(exc))

    effective_refresh = req.refresh
    existing: FetchedComic | None = None

    if not req.refresh:
        cached = store.load_fetched(req.source, source_id)
        has_broken_chapters = cached is not None and any(chapter.page_count <= 0 for chapter in cached.meta.chapters)
        # 重新装订受保护作品绝不走远端覆写自愈；正常完整作品直接命中本地缓存
        if cached is not None and (
            cached.meta.custom_pages or (cached.meta.page_count > 0 and not has_broken_chapters)
        ):
            elapsed_ms = int((time.perf_counter() - t_start) * 1000)
            log_import_diag("IMPORT-HIT-CACHE", f"source={req.source} id={source_id} elapsed_ms={elapsed_ms}")
            mirrors = find_comic_mirrors(req.source, source_id, title=cached.meta.title, is_curator=True)
            cross_matches = [DuplicateCheckMatch(**m) for m in mirrors]
            return ImportResult(
                meta=store.compact_meta(cached.meta),
                from_cache=True,
                prefetched=0,
                warnings=[],
                cross_matches=cross_matches,
            )
        # 存量残缺档案（整书 0 页或含 0 页空话）自愈时保持 refresh 语义以保留本地元数据；
        # 仅在已有非空页时透传 existing 复用既有非空章节
        if cached is not None:
            effective_refresh = True
            if has_broken_chapters and cached.meta.page_count > 0:
                existing = cached
    else:
        cached_bundle = store.load_fetched(req.source, source_id)
        if cached_bundle is not None and cached_bundle.meta.page_count > 0:
            if cached_bundle.meta.custom_pages:
                raise HTTPException(
                    status_code=400,
                    detail="该漫画画页已由馆长重新装订保护，禁止远端重刷覆盖。如需更新元数据，请在详情页直接编辑资料。",
                )
            existing = cached_bundle

    # Metadata + URL discovery happen on the request thread: fast and necessary
    # for a useful response. Page/cover downloads are the slow part, so they're
    # pushed to a background daemon thread and the UI polls cache_progress.
    t_fetch = time.perf_counter()
    try:
        fetched = provider.fetch(source_id, existing=existing)
    except ValueError as exc:
        fetch_ms = int((time.perf_counter() - t_fetch) * 1000)
        log_import_diag("IMPORT-FETCH-FAIL", f"source={req.source} id={source_id} fetch_ms={fetch_ms} error={exc}")
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        fetch_ms = int((time.perf_counter() - t_fetch) * 1000)
        log_import_diag("IMPORT-FETCH-FAIL", f"source={req.source} id={source_id} fetch_ms={fetch_ms} error={exc}")
        raise HTTPException(status_code=502, detail=f"从来源获取漫画失败：{exc}") from exc

    fetch_ms = int((time.perf_counter() - t_fetch) * 1000)
    log_import_diag(
        "IMPORT-FETCH-SUCCESS",
        f"source={req.source} id={source_id} fetch_ms={fetch_ms} pages={len(fetched.remote_pages)} chapters={len(fetched.meta.chapters)}",
    )

    t_save = time.perf_counter()
    fetched.meta.cover_count = max(1, min(req.prefetch_covers or fetched.meta.cover_count, fetched.meta.page_count))
    now_iso = datetime.now(UTC).isoformat()
    fetched.meta.last_auto_checked_at = now_iso
    if not effective_refresh and existing is None and get_guest_hide_new_comics():
        fetched.meta.hidden_from_guest = True
    try:
        meta = store.save_fetched(fetched, refresh=effective_refresh)
    except ValueError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    fetched.meta = meta
    compact_meta = store.compact_meta(meta)
    save_ms = int((time.perf_counter() - t_save) * 1000)
    log_import_diag("IMPORT-SAVE-SUCCESS", f"source={req.source} id={source_id} save_ms={save_ms}")

    broadcast_event(
        "library_changed",
        {"action": "import", "source": req.source, "source_id": source_id, "timestamp": time.time()},
        curator_only=bool(fetched.meta.hidden_from_guest),
    )

    cover_count = fetched.meta.cover_count if req.prefetch_all else (req.prefetch_covers or fetched.meta.cover_count)
    start_job(req.source, source_id, lambda job: _prefetch_worker(job, fetched, cover_count, req.prefetch_all))

    total_ms = int((time.perf_counter() - t_start) * 1000)
    log_import_diag(
        "IMPORT-COMPLETE",
        f"source={req.source} id={source_id} total_ms={total_ms} fetch_ms={fetch_ms} save_ms={save_ms}",
    )

    mirrors = find_comic_mirrors(req.source, source_id, title=compact_meta.title, is_curator=True)
    cross_matches = [DuplicateCheckMatch(**m) for m in mirrors]

    return ImportResult(
        meta=compact_meta,
        from_cache=False,
        prefetched=0,
        warnings=[],
        background=True,
        cross_matches=cross_matches,
    )


@router.get("/api/library/{source}/{source_id}", response_model=CompactComicDetail, response_model_exclude_none=True)
def comic_detail(source: str, source_id: str, request: Request) -> CompactComicDetail:
    """Returns wire-compact comic details, chapter index, RLE page descriptor, and user favorite status."""
    meta = _require_meta(source, source_id, request)
    detail = _detail_for_reader(store.compact_detail(meta), request)
    if get_current_user_id(request).startswith("direct:"):
        detail.mirrors = []
    else:
        is_cur = is_curator(request)
        mirrors = find_comic_mirrors(source, source_id, title=meta.title, is_curator=is_cur)
        detail.mirrors = [DuplicateCheckMatch(**m) for m in mirrors]
    return detail


@router.delete(
    "/api/library/{source}/{source_id}",
    response_model=DeleteResponse,
    dependencies=[Depends(require_curator)],
)
def delete_comic(source: str, source_id: str) -> DeleteResponse:
    """Permanently deletes a comic from the local library, purging FTS dialogues, index, and cached images."""
    _require_known_source(source)
    cover_meta = store.load_cover_meta(source, source_id)
    was_hidden = bool(cover_meta[0]) if cover_meta is not None else False
    ok = store.delete(source, source_id)
    if ok:
        broadcast_event(
            "library_changed",
            {"action": "delete", "source": source, "source_id": source_id, "timestamp": time.time()},
            curator_only=was_hidden,
        )
    return DeleteResponse(ok=ok, source=source, source_id=source_id)


@router.patch(
    "/api/library/{source}/{source_id}/metadata",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def update_comic_metadata(
    source: str, source_id: str, req: MetadataUpdateRequest, request: Request
) -> CompactComicDetail:
    """Updates editable metadata fields (title, authors, tags, works, actors) of a comic."""
    require_curator(request)
    _require_known_source(source)
    cover_meta = store.load_cover_meta(source, source_id)
    was_hidden = bool(cover_meta[0]) if cover_meta is not None else False
    updates = req.model_dump(exclude_unset=True)
    meta = store.update_metadata(source, source_id, updates)
    broadcast_event(
        "library_changed",
        {"action": "update_metadata", "source": source, "source_id": source_id, "timestamp": time.time()},
        curator_only=was_hidden and bool(meta.hidden_from_guest),
    )
    return _detail_for_reader(store.compact_detail(meta), request)


@router.patch("/api/library/{source}/{source_id}/favorite", response_model=FavoriteResponse)
def set_favorite(source: str, source_id: str, req: FavoriteRequest, request: Request) -> FavoriteResponse:
    """Toggles or updates the favorite status of a comic for the authenticated user."""
    user_id = get_current_user_id(request)
    if user_id.startswith("direct:"):
        raise HTTPException(status_code=403, detail="单本直达链接为只读模式，不支持修改喜欢状态")
    if not check_user_mutation_rate_limit(user_id):
        raise HTTPException(
            status_code=429,
            detail="收藏操作过于频繁，请稍后重试",
            headers={"Retry-After": "2"},
        )
    meta = _require_meta(source, source_id, request)
    new_fav = set_user_favorite(user_id, meta.source, meta.source_id, req.favorite)
    return FavoriteResponse(ok=True, favorite=new_fav)


@router.get("/api/library/{source}/{source_id}/progress", response_model=ReadingProgressResponse)
def get_reading_progress_api(source: str, source_id: str, request: Request) -> ReadingProgressResponse:
    """Fetches current user's reading progress for a given comic."""
    user_id = get_current_user_id(request)
    if user_id.startswith("direct:"):
        raise HTTPException(status_code=403, detail="单本直达链接为只读模式，不保存服务端阅读进度")
    meta = _require_meta(source, source_id, request)
    prog = get_user_progress(user_id, meta.source, meta.source_id)
    if prog is None:
        return ReadingProgressResponse(ok=True, last_page=0, total_pages=meta.page_count, updated_at=0)
    return ReadingProgressResponse(
        ok=True,
        last_page=prog["last_page"],
        total_pages=prog["total_pages"],
        updated_at=prog["updated_at"],
    )


@router.put("/api/library/{source}/{source_id}/progress", response_model=ReadingProgressResponse)
def save_reading_progress_api(
    source: str,
    source_id: str,
    req: ReadingProgressRequest,
    request: Request,
) -> ReadingProgressResponse:
    """Records updated reading progress for the authenticated user."""
    user_id = get_current_user_id(request)
    if user_id.startswith("direct:"):
        raise HTTPException(status_code=403, detail="单本直达链接为只读模式，不保存服务端阅读进度")
    if not check_user_mutation_rate_limit(user_id):
        raise HTTPException(
            status_code=429,
            detail="阅读进度上报过于频繁，请稍后重试",
            headers={"Retry-After": "2"},
        )
    meta = _require_meta(source, source_id, request)
    safe_total = meta.page_count if meta.page_count > 0 else max(0, min(req.total_pages, 1_000_000))
    prog = set_user_progress(user_id, meta.source, meta.source_id, req.page, safe_total)
    return ReadingProgressResponse(ok=True, **prog)
