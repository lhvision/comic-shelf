import asyncio
import json
import threading
import time
from collections.abc import AsyncGenerator
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse

from .auth import (
    can_read,
    clear_auth_cookie,
    get_client_ip,
    get_current_user_id,
    is_curator,
    is_request_secure,
    resolve_request_auth_async,
)
from .config import COOKIE_NAME

router = APIRouter(prefix="/api/events", tags=["events"])

# Concurrency limits for SSE stream protection
_MAX_TOTAL_LISTENERS = 200
_MAX_IP_LISTENERS = 30

# Stores (queue, event_loop, client_ip, is_curator) tuples for thread-safe broadcasting, per-IP accounting, and guest privacy filtering
_listeners: set[tuple[asyncio.Queue[str | None], asyncio.AbstractEventLoop, str, bool]] = set()
_ip_counts: dict[str, int] = {}
_pool_lock = threading.Lock()


def broadcast_event(
    event_type: str,
    data: dict[str, Any] | None = None,
    *,
    curator_only: bool = False,
) -> int:
    """Broadcast an SSE event payload to eligible connected clients in O(1) in-memory queues.

    Thread-safe: can be called from FastAPI coroutines or background worker threads.
    When ``curator_only`` is True (e.g. events for ``hidden_from_guest`` comics), guest
    listeners are skipped to prevent existence side-channel leaks.
    Returns the number of active listeners reached.
    """
    with _pool_lock:
        if not _listeners:
            return 0
        current_listeners = list(_listeners)

    payload_data = json.dumps(data or {})
    sse_message = f"event: {event_type}\ndata: {payload_data}\n\n"

    dead_entries: list[tuple[asyncio.Queue[str | None], asyncio.AbstractEventLoop, str, bool]] = []
    delivered = 0

    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    for entry in current_listeners:
        queue, loop, _ip, is_cur = entry
        if curator_only and not is_cur:
            continue
        if loop.is_closed():
            dead_entries.append(entry)
            continue
        try:
            if current_loop is loop:
                queue.put_nowait(sse_message)
            else:
                loop.call_soon_threadsafe(queue.put_nowait, sse_message)
            delivered += 1
        except asyncio.QueueFull, RuntimeError:
            dead_entries.append(entry)

    if dead_entries:
        with _pool_lock:
            for dead in dead_entries:
                if dead in _listeners:
                    _listeners.discard(dead)
                    dead_ip = dead[2]
                    if dead_ip in _ip_counts:
                        _ip_counts[dead_ip] -= 1
                        if _ip_counts[dead_ip] <= 0:
                            del _ip_counts[dead_ip]

    return delivered


def get_active_listener_count() -> int:
    """Return the number of currently connected SSE clients."""
    with _pool_lock:
        return len(_listeners)


def shutdown_events() -> None:
    """Close and clear all active SSE listener queues on application shutdown."""
    with _pool_lock:
        current_listeners = list(_listeners)
        _listeners.clear()
        _ip_counts.clear()

    def _deliver_poison_pill(q: asyncio.Queue[str | None]) -> None:
        try:
            q.put_nowait(None)
        except asyncio.QueueFull:
            try:
                q.get_nowait()
                q.put_nowait(None)
            except Exception:
                pass

    for queue, loop, _ip, _is_cur in current_listeners:
        if not loop.is_closed():
            try:
                loop.call_soon_threadsafe(_deliver_poison_pill, queue)
            except Exception:
                pass


@router.get("/stream")
async def sse_event_stream(request: Request) -> StreamingResponse:
    """Persistent Server-Sent Events stream for real-time frontend notifications.

    Zero polling, 0 CPU idle load, per-IP connection limits and native auto-reconnect support.
    """
    # 该前缀在全站鉴权中间件里是提前放行的（长连接不能被拦截器打断），所以门禁得自己做：
    # 事件里带着"刚收录了哪本书"，匿名旁听等于持续读取私密书架。
    await resolve_request_auth_async(request)
    if not can_read(request):
        headers = {"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"}
        if request.cookies.get(COOKIE_NAME):
            tmp = Response()
            clear_auth_cookie(tmp, secure=is_request_secure(request))
            if set_cookie := tmp.headers.get("set-cookie"):
                headers["Set-Cookie"] = set_cookie
        raise HTTPException(
            status_code=401,
            detail="事件流需要有效的通行口令或访客设备会话",
            headers=headers,
        )
    # 直达票据只许看那一本：事件广播的是全库（含隐藏本）的书号，不能让分享出去的链接持续旁听
    if get_current_user_id(request).startswith("direct:"):
        raise HTTPException(status_code=403, detail="临时直达通行证仅限阅读指定画集，不能订阅书库事件")

    client_ip = get_client_ip(request)
    is_cur = is_curator(request)
    loop = asyncio.get_running_loop()

    with _pool_lock:
        if len(_listeners) >= _MAX_TOTAL_LISTENERS:
            raise HTTPException(status_code=429, detail="系统并发连接已达上限，请稍后再试")
        if _ip_counts.get(client_ip, 0) >= _MAX_IP_LISTENERS:
            raise HTTPException(status_code=429, detail="单设备事件流连接数已达上限")

        queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=100)
        entry = (queue, loop, client_ip, is_cur)
        _listeners.add(entry)
        _ip_counts[client_ip] = _ip_counts.get(client_ip, 0) + 1

    async def event_generator() -> AsyncGenerator[str]:
        try:
            # Send initial connection handshake
            yield f"event: ping\ndata: {json.dumps({'status': 'connected', 'timestamp': time.time()})}\n\n"
            yield f"event: system_version\ndata: {json.dumps({'version': 'latest', 'timestamp': time.time()})}\n\n"

            while True:
                if await request.is_disconnected():
                    break
                try:
                    # Suspend with 0 CPU load until an event is pushed or timeout triggers
                    msg = await asyncio.wait_for(queue.get(), timeout=30.0)
                    if msg is None:
                        break
                    yield msg
                except TimeoutError:
                    # 30s keepalive heartbeat preventing proxy timeouts and speeding up dead connection reclamation
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            with _pool_lock:
                if entry in _listeners:
                    _listeners.discard(entry)
                    if client_ip in _ip_counts:
                        _ip_counts[client_ip] -= 1
                        if _ip_counts[client_ip] <= 0:
                            del _ip_counts[client_ip]

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
