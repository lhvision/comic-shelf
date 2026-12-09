from __future__ import annotations

import asyncio
import json
import threading
import time
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse

from .auth import (
    can_read,
    clear_auth_cookie,
    get_client_ip,
    get_current_user_id,
    get_request_auth_identity,
    is_curator,
    is_request_secure,
    normalize_rate_limit_ip,
    resolve_request_auth_async,
)
from .config import COOKIE_NAME

router = APIRouter(prefix="/api/events", tags=["events"])

# Concurrency limits for SSE stream protection
_MAX_TOTAL_LISTENERS = 200
_MAX_IP_LISTENERS = 30


@dataclass(eq=False)
class _ListenerEntry:
    """Active SSE listener handle tagged with principal metadata for instant zero-DB revocation."""

    queue: asyncio.Queue[str | None]
    loop: asyncio.AbstractEventLoop
    rate_ip: str
    is_curator: bool
    session_token: str | None = None
    pass_id: int | None = None
    device_id: int | None = None
    expires_at: float | None = None


_listeners: set[_ListenerEntry] = set()
_ip_counts: dict[str, int] = {}
_pool_lock = threading.Lock()


def _parse_expires_at(raw: Any) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return float(raw) if raw > 0 else None
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return None
        try:
            val = float(s)
            return val if val > 0 else None
        except ValueError:
            try:
                return datetime.fromisoformat(s).timestamp()
            except ValueError:
                return None
    return None


def _deliver_poison_pill(q: asyncio.Queue[str | None]) -> None:
    while not q.empty():
        try:
            q.get_nowait()
        except Exception:
            break
    try:
        q.put_nowait(None)
    except Exception:
        pass


def _discard_entry_locked(entry: _ListenerEntry) -> None:
    if entry in _listeners:
        _listeners.discard(entry)
        if entry.rate_ip in _ip_counts:
            _ip_counts[entry.rate_ip] -= 1
            if _ip_counts[entry.rate_ip] <= 0:
                del _ip_counts[entry.rate_ip]


def _evict_matching_listeners(predicate: Callable[[_ListenerEntry], bool]) -> int:
    with _pool_lock:
        matched = [entry for entry in _listeners if predicate(entry)]
        for entry in matched:
            _discard_entry_locked(entry)

    if not matched:
        return 0

    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    for entry in matched:
        if entry.loop.is_closed():
            continue
        try:
            if current_loop is entry.loop:
                _deliver_poison_pill(entry.queue)
            else:
                entry.loop.call_soon_threadsafe(_deliver_poison_pill, entry.queue)
        except Exception:
            pass
    return len(matched)


def revoke_curator_session_streams(token: str | None = None, *, all_curator: bool = False) -> int:
    """Disconnect active SSE streams authenticated via a revoked/evicted curator browser session."""
    if all_curator:
        return _evict_matching_listeners(lambda e: e.is_curator and bool(e.session_token))
    clean = (token or "").strip()
    if not clean:
        return 0
    return _evict_matching_listeners(lambda e: e.session_token == clean)


def revoke_guest_pass_streams(pass_id: int) -> int:
    """Disconnect all active SSE streams belonging to a disabled, reset, or deleted guest pass."""
    return _evict_matching_listeners(lambda e: e.pass_id == pass_id)


def revoke_guest_device_streams(device_id: int) -> int:
    """Disconnect active SSE streams belonging to a kicked or LRU-evicted guest device."""
    return _evict_matching_listeners(lambda e: e.device_id == device_id)


def sync_guest_pass_stream_expiry(pass_id: int, expires_at: float | None) -> None:
    """Update cached expiration deadline on live guest-pass SSE streams without DB polling."""
    parsed = _parse_expires_at(expires_at)
    if parsed is not None and parsed <= time.time():
        revoke_guest_pass_streams(pass_id)
        return
    with _pool_lock:
        for entry in _listeners:
            if entry.pass_id == pass_id:
                entry.expires_at = parsed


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
    now = time.time()

    dead_entries: list[_ListenerEntry] = []
    delivered = 0

    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    for entry in current_listeners:
        if entry.expires_at is not None and now >= entry.expires_at:
            dead_entries.append(entry)
            if not entry.loop.is_closed():
                try:
                    if current_loop is entry.loop:
                        _deliver_poison_pill(entry.queue)
                    else:
                        entry.loop.call_soon_threadsafe(_deliver_poison_pill, entry.queue)
                except Exception:
                    pass
            continue
        if curator_only and not entry.is_curator:
            continue
        if entry.loop.is_closed():
            dead_entries.append(entry)
            continue
        try:
            if current_loop is entry.loop:
                entry.queue.put_nowait(sse_message)
            else:
                entry.loop.call_soon_threadsafe(entry.queue.put_nowait, sse_message)
            delivered += 1
        except asyncio.QueueFull, RuntimeError:
            dead_entries.append(entry)

    if dead_entries:
        with _pool_lock:
            for dead in dead_entries:
                _discard_entry_locked(dead)

    return delivered


def get_active_listener_count() -> int:
    """Return the number of currently connected SSE clients."""
    with _pool_lock:
        return len(_listeners)


def shutdown_events() -> None:
    """Close and clear all active SSE listener queues on application shutdown."""
    _evict_matching_listeners(lambda _e: True)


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
    uid = get_current_user_id(request)
    if uid.startswith("direct:"):
        raise HTTPException(status_code=403, detail="临时直达通行证仅限阅读指定画集，不能订阅书库事件")

    rate_ip = normalize_rate_limit_ip(get_client_ip(request))
    is_cur = is_curator(request)
    ident = get_request_auth_identity(request)
    session_token = getattr(ident, "session_token", None)
    pass_id = getattr(ident, "pass_id", None)
    if pass_id is None and uid.startswith("guest:"):
        try:
            pass_id = int(uid.split(":", 1)[1])
        except ValueError, IndexError:
            pass_id = None
    device_id = getattr(ident, "device_id", None)
    if device_id is None:
        device_id = getattr(request.state, "device_id", None)
    expires_at = _parse_expires_at(getattr(ident, "expires_at", None))
    loop = asyncio.get_running_loop()

    with _pool_lock:
        if len(_listeners) >= _MAX_TOTAL_LISTENERS:
            raise HTTPException(status_code=429, detail="系统并发连接已达上限，请稍后再试")
        if _ip_counts.get(rate_ip, 0) >= _MAX_IP_LISTENERS:
            raise HTTPException(status_code=429, detail="单设备事件流连接数已达上限")

        queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=100)
        entry = _ListenerEntry(
            queue=queue,
            loop=loop,
            rate_ip=rate_ip,
            is_curator=is_cur,
            session_token=session_token,
            pass_id=pass_id,
            device_id=device_id,
            expires_at=expires_at,
        )
        _listeners.add(entry)
        _ip_counts[rate_ip] = _ip_counts.get(rate_ip, 0) + 1

    async def event_generator() -> AsyncGenerator[str]:
        try:
            yield f"event: ping\ndata: {json.dumps({'status': 'connected', 'timestamp': time.time()})}\n\n"
            yield f"event: system_version\ndata: {json.dumps({'version': 'latest', 'timestamp': time.time()})}\n\n"

            while True:
                if entry.expires_at is not None and time.time() >= entry.expires_at:
                    break
                try:
                    disconnected = await request.is_disconnected()
                except RuntimeError:
                    disconnected = False
                if disconnected:
                    break
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=30.0)
                    if msg is None:
                        break
                    if entry.expires_at is not None and time.time() >= entry.expires_at:
                        break
                    yield msg
                except TimeoutError:
                    if entry.expires_at is not None and time.time() >= entry.expires_at:
                        break
                    # 30s keepalive heartbeat (zero SQLite touch/polling)
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            with _pool_lock:
                _discard_entry_locked(entry)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
