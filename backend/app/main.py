"""FastAPI application entry point for Paper Room (纸间).

Assembles modular routers, security middleware, and SPA static hosting.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import posixpath
import re
import threading
import time
from collections.abc import Mapping
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES
from starlette.responses import FileResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import auth as _auth_mod
from . import config as _config_mod
from .abuse import RequestBodyTimeoutError, RequestBodyTooLargeError, check_guest_rate_limit
from .auth import (
    check_cookie_csrf,
    check_hotlink_protection,
    clear_auth_cookie,
    get_user_context,
    is_auth_required,
    is_request_secure,
    resolve_request_auth_async,
)
from .auto_update import auto_update_worker
from .config import (
    COOKIE_NAME,
    ENABLE_AUTO_UPDATE,
    ENABLE_DOCS,
    LIBRARY_DIR,
    get_cors_settings,
    resolve_dist_dir,
    validate_security_config,
)
from .db import (
    clean_expired_curator_sessions,
    clean_expired_direct_passes,
    close_all_db_connections,
    get_all_indexed_mtimes,
    init_db,
    list_suspect_corrupted_comics,
    purge_comic_db_records,
)
from .events import router as events_router
from .events import shutdown_events
from .jobs import shutdown_jobs
from .providers import shutdown_providers
from .routers import (
    auth_router,
    chapters_router,
    library_router,
    local_comic_router,
    mcp_router,
    media_router,
    search_router,
    system_router,
)
from .routers.auth import auth_login
from .routers.chapters import chapter_cover
from .routers.common import _guest_media_rate_key, store
from .routers.library import delete_comic
from .routers.media import cover_file, page_info, page_thumbnail
from .routers.search import search_dialogue_endpoint
from .storage import ComicStore
from .storage.utils import _write_json_atomic, acquire_library_writer_lock

logger = logging.getLogger(__name__)


def sync_library_index(store: ComicStore) -> None:
    """Syncs existing album.json files on disk into comics_index if missing or modified."""
    try:
        if not store.root.exists():
            return
        existing_mtimes = get_all_indexed_mtimes()
        disk_keys: set[tuple[str, str]] = set()
        corrupted_display_ids: set[str] = set()

        with os.scandir(store.root) as src_entries:
            for src_entry in src_entries:
                if src_entry.name.startswith(".") or not src_entry.is_dir():
                    continue
                source = src_entry.name
                with os.scandir(src_entry.path) as comic_entries:
                    for comic_entry in comic_entries:
                        if comic_entry.name.startswith(".") or not comic_entry.is_dir():
                            continue
                        source_id = comic_entry.name
                        key = (source, source_id)
                        disk_keys.add(key)
                        album_path = Path(comic_entry.path) / "album.json"
                        try:
                            mtime = os.stat(album_path).st_mtime
                        except FileNotFoundError:
                            continue
                        except OSError:
                            mtime = 0.0

                        prev_mtime = existing_mtimes.get(key)
                        if prev_mtime is not None and prev_mtime == mtime:
                            continue

                        meta = store.load_meta(source, source_id)
                        if meta is None:
                            continue
                        if meta.source != "local" and (
                            meta.page_count <= 0 or any(chapter.page_count <= 0 for chapter in meta.chapters)
                        ):
                            corrupted_display_ids.add(f"{meta.source}/{meta.source_id} ({meta.display_id})")

                        # 仅对未入库或被 get_all_indexed_mtimes 标记为脏时间戳 (-1.0) 的条目检查磁盘自愈，
                        # 消除正常变更漫画的双重 album.json 读盘解析
                        healed_persisted = False
                        if prev_mtime is None or prev_mtime == -1.0:
                            try:
                                raw_data = json.loads(album_path.read_text(encoding="utf-8"))
                                raw_imp = raw_data.get("imported_at")
                                if not raw_imp or " " in str(raw_imp):
                                    raw_data["imported_at"] = meta.imported_at
                                    _write_json_atomic(album_path, raw_data)
                                    store._invalidate_cache(source, source_id)
                                    healed_persisted = True
                            except Exception as exc:
                                logger.warning(
                                    "Failed to persist healed imported_at in sync_library_index for %s/%s: %s",
                                    source,
                                    source_id,
                                    exc,
                                )

                        if healed_persisted:
                            continue

                        store.upsert_index_row(meta, mtime)

        for source, source_id in set(existing_mtimes.keys()) - disk_keys:
            purge_comic_db_records(source, source_id)

        for row in list_suspect_corrupted_comics():
            corrupted_display_ids.add(f"{row['source']}/{row['source_id']} ({row['display_id']})")
        if corrupted_display_ids:
            sample = ", ".join(sorted(corrupted_display_ids)[:20])
            suffix = f" 等共 {len(corrupted_display_ids)} 部" if len(corrupted_display_ids) > 20 else ""
            logger.warning(
                "启动扫库检测到 %d 部疑似残缺远端作品（存在 0 页或空章节）: %s%s；可在详情页点击「刷新资料」靶向补全",
                len(corrupted_display_ids),
                sample,
                suffix,
            )
    except Exception as exc:
        logger.warning("sync_library_index error: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_security_config()
    lock_fd = acquire_library_writer_lock(LIBRARY_DIR)
    auto_update_stop_event = threading.Event()
    auto_update_thread: threading.Thread | None = None
    try:
        try:
            init_db()
            clean_expired_direct_passes()
            clean_expired_curator_sessions()
        except Exception as exc:
            logger.warning("Startup initialization error: %s", exc)
        store.recover_interrupted_saves()
        try:
            sync_library_index(store)
            store._cleanup_staged_pdfs(max_age_seconds=0)
        except Exception as exc:
            logger.warning("Startup initialization error: %s", exc)

        # Start periodic auto-update inspection thread for multi-chapter comics (ADR 0029)
        if ENABLE_AUTO_UPDATE:
            auto_update_thread = threading.Thread(
                target=auto_update_worker,
                args=(store, auto_update_stop_event),
                name="auto-update",
                daemon=True,
            )
            auto_update_thread.start()

        yield
    finally:
        # 巡检、后台存档与异步宽高回填线程写完手上这本才能放写锁，否则新起的实例会和它同时写书库
        auto_update_stop_event.set()
        if auto_update_thread is not None:
            await asyncio.to_thread(auto_update_thread.join)
        await asyncio.to_thread(shutdown_jobs)
        await asyncio.to_thread(store.shutdown)
        await asyncio.to_thread(shutdown_providers)
        await asyncio.to_thread(close_all_db_connections)
        os.close(lock_fd)
        shutdown_events()


app = FastAPI(
    title="Paper Room API",
    description="Local-first comic archive API (纸间). Provider: JMComic, extensible to other sites.",
    version="0.1.0",
    docs_url="/docs" if ENABLE_DOCS else None,
    redoc_url="/redoc" if ENABLE_DOCS else None,
    openapi_url="/openapi.json" if ENABLE_DOCS else None,
    lifespan=lifespan,
)

# ----------------------------------------------------------------------
# Register modular routers
# ----------------------------------------------------------------------
app.include_router(events_router)
app.include_router(auth_router)
app.include_router(system_router)
app.include_router(library_router)
app.include_router(chapters_router)
app.include_router(local_comic_router)
app.include_router(media_router)
app.include_router(search_router)
app.include_router(mcp_router)

# ----------------------------------------------------------------------
# Middlewares
# ----------------------------------------------------------------------
_GZIP_EXCLUDED_CONTENT_TYPES = (
    *DEFAULT_EXCLUDED_CONTENT_TYPES,
    "image/bmp",
    "application/octet-stream",
)
# compresslevel=4 比默认 9 快 ~2.5x，JSON 压缩率仅差 <0.6%，大幅减轻事件循环 CPU 占用
app.add_middleware(
    GZipMiddleware,
    minimum_size=1000,
    compresslevel=4,
    exclude_content_types=_GZIP_EXCLUDED_CONTENT_TYPES,
)

PUBLIC_AUTH_PATHS = frozenset(
    {
        "/api/health",
        "/api/auth/status",
        "/api/auth/login",
        "/api/auth/claim",
        "/api/auth/logout",
    }
)
_PUBLIC_AUTH_PREFIXES = ("/api/events", "/api/mcp", "/mcp")
_BINARY_MEDIA_STEMS = frozenset({"file", "thumbnail", "cover"})
_RATE_LIMITED_MEDIA_STEMS = frozenset({"file", "thumbnail"})
_WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_AUTHED_ROLES = frozenset({"admin", "guest", "machine"})

_FAVORITE_MUTATION_RE = re.compile(r"^/api/library/[^/]+/[^/]+/favorite$")
_PROGRESS_MUTATION_RE = re.compile(r"^/api/library/[^/]+/[^/]+/progress$")
_MACHINE_LOCAL_UPLOAD_RE = re.compile(r"^/api/library/local/[^/]+/(?:upload-pages|replace-pages)$")
_MULTIPART_UPLOAD_RE = re.compile(r"^/api/library/[^/]+/[^/]+/(?:upload-pages|replace-pages)$")

_DEFAULT_BODY_LIMIT_BYTES = 1 * 1024 * 1024  # 1 MiB
_DEFAULT_BODY_TIMEOUT_SECONDS = 15.0
_IMAGE_SEARCH_BODY_LIMIT_BYTES = 16 * 1024 * 1024  # 16 MiB
_IMAGE_SEARCH_BODY_TIMEOUT_SECONDS = 30.0
_MCP_BODY_LIMIT_BYTES = 21 * 1024 * 1024  # 21 MiB
_MCP_BODY_TIMEOUT_SECONDS = 30.0
_UPLOAD_BODY_LIMIT_BYTES = int(1.1 * 1024 * 1024 * 1024)  # ~1.1 GiB
_UPLOAD_BODY_TIMEOUT_SECONDS = 300.0

PRODUCTION_CSP_VALUE = (
    "default-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' blob: data:; "
    "font-src 'self' data:; "
    "connect-src 'self' blob: data:; "
    "worker-src 'self' blob:; "
    "media-src 'self' blob:; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)
_PRODUCTION_CSP_BYTES = PRODUCTION_CSP_VALUE.encode("latin-1")
_BASE_SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-frame-options", b"DENY"),
)


def _is_docs_path(path: str) -> bool:
    return path in ("/docs", "/redoc", "/openapi.json") or path.startswith(("/docs/", "/redoc/"))


def _is_mcp_path(path: str) -> bool:
    return path in ("/mcp", "/api/mcp") or path.startswith(("/api/mcp/", "/mcp/"))


def _is_public_or_passthrough_path(path: str) -> bool:
    if _is_docs_path(path):
        return False
    return not path.startswith("/api/") or path in PUBLIC_AUTH_PATHS or path.startswith(_PUBLIC_AUTH_PREFIXES)


def _resolve_body_limits(method: str, path: str) -> tuple[int, float]:
    if method == "POST":
        if path == "/api/library/local/inspect-pdf" or _MULTIPART_UPLOAD_RE.match(path):
            return _UPLOAD_BODY_LIMIT_BYTES, _UPLOAD_BODY_TIMEOUT_SECONDS
        if path == "/api/search/image":
            return _IMAGE_SEARCH_BODY_LIMIT_BYTES, _IMAGE_SEARCH_BODY_TIMEOUT_SECONDS
    if _is_mcp_path(path):
        return _MCP_BODY_LIMIT_BYTES, _MCP_BODY_TIMEOUT_SECONDS
    return _DEFAULT_BODY_LIMIT_BYTES, _DEFAULT_BODY_TIMEOUT_SECONDS


def _blocked_response(
    status_code: int,
    detail: Any,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    """统一构造带 Cache-Control: no-store 的拦截 JSON 响应，避免 401/403/429 与 Set-Cookie 被缓存。"""
    merged = dict(headers) if headers else {}
    merged.setdefault("Cache-Control", "no-store")
    return JSONResponse(status_code=status_code, content={"detail": detail}, headers=merged)


def _unauthorized(request: Request, detail: str) -> JSONResponse:
    """401 时顺手清掉失效的登录 Cookie：浏览器否则会带着它把每张画页都当一次失败尝试，几秒就锁死本 IP。"""
    resp = _blocked_response(401, detail, {"WWW-Authenticate": "Bearer"})
    if request.cookies.get(COOKIE_NAME):
        clear_auth_cookie(resp, secure=is_request_secure(request))
    return resp


async def _enforce_auth_and_security(request: Request, path: str) -> JSONResponse | None:
    """执行全站鉴权、防盗链、访客画页限流、角色矩阵与单本沙箱隔离；放行返回 None。"""
    try:
        await resolve_request_auth_async(request)
    except HTTPException as exc:
        return _blocked_response(exc.status_code, exc.detail, exc.headers)

    try:
        check_cookie_csrf(request)
    except HTTPException as exc:
        return _blocked_response(exc.status_code, exc.detail, exc.headers)

    uid, _name, role = get_user_context(request)

    if _is_docs_path(path):
        if not is_auth_required() or role == "admin":
            return None
        if role in _AUTHED_ROLES:
            return _blocked_response(403, "接口文档仅对馆长开放")
        return _unauthorized(request, "未授权访问，需要提供有效的通行口令")

    # Check hotlink protection for image binary endpoints (including static extension aliases).
    # 路由的 `file.{ext}` / `thumbnail.{ext}` / `cover.{ext}` 接受任意后缀，故按末段首个 "." 之前判定，
    # 否则 `file.avif`、`file.webp.x` 之类可绕过防盗链与访客限速
    last_segment = path.rsplit("/", 1)[-1]
    dot_idx = last_segment.find(".")
    stem = last_segment if dot_idx < 0 else last_segment[:dot_idx]
    if stem in _BINARY_MEDIA_STEMS:
        try:
            check_hotlink_protection(request)
        except HTTPException as exc:
            return _blocked_response(exc.status_code, exc.detail)

        # Rate limiting for guest readers on reading page binary endpoints (180 P/min + 100 P burst)
        # Note: /covers/{index}/file* and /chapters/*/cover* are excluded so bookshelf grid loading won't trip rate limit
        path_tail = path.rsplit("/", 3)
        is_cover_file = len(path_tail) >= 3 and path_tail[-3] == "covers"
        if role == "guest" and stem in _RATE_LIMITED_MEDIA_STEMS and not is_cover_file:
            rate_key = _guest_media_rate_key(request, uid=uid, role=role)
            if rate_key is not None and not check_guest_rate_limit(rate_key):
                return _blocked_response(
                    429,
                    "阅读翻页速率异常（超过 180 页/分钟），请稍憩数秒",
                    {"Retry-After": "5"},
                )

    method = request.method
    # Allow guest-permitted mutating operations strictly on canonical user state & image search routes
    is_fav_or_progress = (method == "PATCH" and bool(_FAVORITE_MUTATION_RE.match(path))) or (
        method == "PUT" and bool(_PROGRESS_MUTATION_RE.match(path))
    )
    is_user_mutation = (method == "POST" and path == "/api/search/image") or is_fav_or_progress

    is_write = method in _WRITE_METHODS and not is_user_mutation
    if is_write:
        if role != "admin":
            if role == "machine":
                # Machine token is strictly scoped to POST local comic creation and local page uploads (ADR 0008)
                is_machine_allowed_write = method == "POST" and (
                    path == "/api/library/local/create" or bool(_MACHINE_LOCAL_UPLOAD_RE.match(path))
                )
                if not is_machine_allowed_write:
                    return _blocked_response(
                        403,
                        "机器密钥仅限执行作品创作入库与画页上传，禁止执行全站管理或删除操作",
                    )
            elif role == "guest":
                return _blocked_response(
                    403,
                    "访客模式下禁止执行修改操作，请先解锁馆长权限",
                )
            else:
                return _unauthorized(request, "未授权访问，需要提供有效的通行口令")
    else:
        # Read or guest-allowed mutation: require valid curator, machine, or guest token
        if role not in _AUTHED_ROLES:
            detail = "通行证已过期，请联系馆长续期" if role == "expired" else "未授权访问，需要提供有效的通行口令"
            return _unauthorized(request, detail)

        # Single-Book Sandbox constraint for temporary direct-pass readers (strictly read-only)
        if uid.startswith("direct:"):
            if is_fav_or_progress:
                return _blocked_response(403, "单本直达链接为只读模式")
            parts = uid.split(":", 2)
            if len(parts) < 3 or not parts[1] or not parts[2]:
                return _blocked_response(403, "临时直达通行证格式非法")
            allowed_src, allowed_sid = parts[1], parts[2]
            norm_path = posixpath.normpath(path)
            allowed_prefix = f"/api/library/{allowed_src}/{allowed_sid}"
            if norm_path != allowed_prefix and not norm_path.startswith(f"{allowed_prefix}/"):
                return _blocked_response(403, "临时直达通行证仅限阅读指定画集，禁止访问书库全景")

    return None


def _parse_content_length(raw_headers: list[tuple[bytes, bytes]] | tuple[tuple[bytes, bytes], ...]) -> int | None:
    """Parse Content-Length header(s), raising ValueError on negative, non-numeric, or conflicting duplicates."""
    seen: int | None = None
    for k, v in raw_headers:
        if k.lower() != b"content-length":
            continue
        val_str = v.decode("latin-1").strip()
        if not val_str:
            continue
        parsed = int(val_str)
        if parsed < 0 or (seen is not None and seen != parsed):
            raise ValueError("Invalid Content-Length")
        seen = parsed
    return seen


class AuthAndSecurityMiddleware:
    """Pure ASGI 鉴权与安全中间件：免去 BaseHTTPMiddleware 的 TaskGroup/内存流拷贝，保留 FileResponse pathsend 零拷贝。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path: str = scope.get("path", "")
        method: str = str(scope.get("method", "GET")).upper()
        needs_api_no_store = path.startswith("/api/") or _is_mcp_path(path) or _is_docs_path(path)
        response_started = False

        async def send_with_security_headers(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                raw_headers: list[tuple[bytes, bytes]] | tuple[tuple[bytes, bytes], ...] = message.get("headers") or ()
                existing_keys = {k.lower() for k, _ in raw_headers}
                headers: list[tuple[bytes, bytes]] = list(raw_headers)
                if needs_api_no_store and b"cache-control" not in existing_keys:
                    headers.append((b"cache-control", b"no-store"))
                for sec_k, sec_v in _BASE_SECURITY_HEADERS:
                    if sec_k not in existing_keys:
                        headers.append((sec_k, sec_v))
                if not (_config_mod.DEV_MODE or _auth_mod.DEV_MODE) and b"content-security-policy" not in existing_keys:
                    headers.append((b"content-security-policy", _PRODUCTION_CSP_BYTES))
                message = {**message, "headers": headers}
            await send(message)

        max_body_bytes, max_body_seconds = _resolve_body_limits(method, path)
        raw_req_headers = scope.get("headers") or ()
        try:
            content_length = _parse_content_length(raw_req_headers)
        except ValueError:
            bad_cl = _blocked_response(400, "请求头 Content-Length 格式非法")
            await bad_cl(scope, receive, send_with_security_headers)
            return

        if content_length is not None and content_length > max_body_bytes:
            too_large = _blocked_response(413, "请求体体积超出接口安全上限")
            await too_large(scope, receive, send_with_security_headers)
            return

        total_received = 0
        body_complete = False
        body_deadline = time.monotonic() + max_body_seconds

        async def bounded_receive() -> Message:
            nonlocal total_received, body_complete
            if body_complete or response_started:
                return await receive()
            remaining = body_deadline - time.monotonic()
            if remaining <= 0:
                raise RequestBodyTimeoutError()
            try:
                msg = await asyncio.wait_for(receive(), timeout=remaining)
            except TimeoutError as exc:
                raise RequestBodyTimeoutError() from exc
            if msg.get("type") == "http.request":
                chunk = msg.get("body", b"")
                if chunk:
                    total_received += len(chunk)
                    if total_received > max_body_bytes:
                        raise RequestBodyTooLargeError()
                if not msg.get("more_body", False):
                    body_complete = True
            return msg

        if not _is_public_or_passthrough_path(path):
            request = Request(scope, receive=bounded_receive)
            blocked = await _enforce_auth_and_security(request, path)
            if blocked is not None:
                await blocked(scope, bounded_receive, send_with_security_headers)
                return

        try:
            await self.app(scope, bounded_receive, send_with_security_headers)
        except RequestBodyTooLargeError:
            if not response_started:
                too_large = _blocked_response(413, "请求体体积超出接口安全上限")
                await too_large(scope, receive, send_with_security_headers)
        except RequestBodyTimeoutError:
            if not response_started:
                timed_out = _blocked_response(408, "请求体读取超时")
                await timed_out(scope, receive, send_with_security_headers)


# Starlette 中间件按 LIFO 包裹：CORSMiddleware 必须晚于 AuthAndSecurityMiddleware 注册，
# 使其位于最外层，保证跨域预检 OPTIONS 放行且 401/403/429 拦截响应带 Access-Control-Allow-Origin。
# 生产态托管内置 dist/ 时默认关闭宽泛 LAN 正则放行，仅认显式 COMIC_SHELF_CORS_ORIGINS（开发态或显式 opt-in 才开启）。
_cors_allow_origins, _cors_allow_origin_regex = get_cors_settings()
app.add_middleware(AuthAndSecurityMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_allow_origins,
    allow_origin_regex=_cors_allow_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ----------------------------------------------------------------------
# SPA Static file mounting (All-in-one / NAS single-container deployment)
# ----------------------------------------------------------------------
import mimetypes

from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.staticfiles import StaticFiles

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/avif", ".avif")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/octet-stream", ".onnx")


_SPA_STATIC_CHUNK_SIZE = 512 * 1024


class SPAStaticFiles(StaticFiles):
    """SPA-aware static file handler: falls back to index.html for client routes on 404."""

    def file_response(
        self,
        full_path: str | os.PathLike[str],
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = 200,
    ) -> Response:
        # 512 KiB 分块使 >64 KiB 且 <512 KiB 的 SPA JS/CSS 资源在 GZipMiddleware 下单块压缩并保留
        # 精确的压缩后 Content-Length（>512 KiB 的 .wasm/.onnx 大文件仍按 512 KiB 流式分块，不整包驻留内存）
        response = super().file_response(full_path, stat_result, scope, status_code)
        if isinstance(response, FileResponse):
            response.chunk_size = _SPA_STATIC_CHUNK_SIZE
        return response

    async def get_response(self, path: str, scope):
        try:
            response = await super().get_response(path, scope)
        except (HTTPException, StarletteHTTPException) as ex:
            if ex.status_code == 404:
                filename = Path(path).name
                # If target has a file extension (e.g. .js, .png, .json), it is a missing static file -> keep 404
                is_file_request = "." in filename and not filename.startswith(".")
                if not is_file_request:
                    response = await super().get_response("index.html", scope)
                    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                    return response
            raise

        clean_path = path.replace("\\", "/").strip("/")
        # Starlette StaticFiles.get_path() 经 os.path.normpath 会把根路径 "/" 规范化为 "."，
        # 若漏判 "." 将导致 GET / 缺失 Cache-Control 而被浏览器按 Last-Modified 启发式缓存旧 index.html
        if clean_path in ("", ".", "index.html", "sw.js", "registerSW.js", "manifest.webmanifest"):
            response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        elif clean_path.startswith(("assets/", "workbox-")):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"

        if clean_path == "sw.js":
            response.headers["Service-Worker-Allowed"] = "/"

        if clean_path == "manifest.webmanifest":
            response.headers["Access-Control-Allow-Origin"] = "*"
            response.headers["Content-Type"] = "application/manifest+json"

        return response


_DIST_DIR = resolve_dist_dir()

if _DIST_DIR.exists() and (_DIST_DIR / "index.html").exists():
    app.mount(
        "/",
        SPAStaticFiles(directory=str(_DIST_DIR), html=True),
        name="spa",
    )


# Re-export public symbols for backward-compatibility with tests and external consumers
__all__ = [
    "AuthAndSecurityMiddleware",
    "SPAStaticFiles",
    "app",
    "auth_login",
    "chapter_cover",
    "cover_file",
    "delete_comic",
    "page_info",
    "page_thumbnail",
    "search_dialogue_endpoint",
    "store",
]
