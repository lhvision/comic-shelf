import asyncio
import threading
from unittest.mock import AsyncMock, MagicMock

from fastapi import HTTPException

import app.auth as auth_mod
from app.events import broadcast_event, get_active_listener_count, shutdown_events, sse_event_stream


def make_request(authorization: str | None = None, cookies: dict[str, str] | None = None) -> MagicMock:
    """构造一个 `state` 是普通对象、headers/cookies 是真 dict 的请求替身。

    裸 MagicMock 的 `request.state.user_context` 会自动造出属性，让 `get_user_context`
    抄近道读到一个假身份，鉴权断言就此失去鉴别力。
    """
    req = MagicMock()
    req.state = type("State", (), {})()
    req.is_disconnected = AsyncMock(return_value=False)
    req.client = type("Client", (), {"host": "127.0.0.1"})()
    headers = {"authorization": authorization} if authorization else {}
    jar = cookies or {}
    req.headers.get = lambda k, default="": headers.get(k.lower(), default)
    req.cookies.get = lambda k, default="": jar.get(k, default)
    req.query_params.get = lambda k, default="": default
    return req


async def run_events_tests():
    print("Running backend SSE events unit tests...")

    # 1. Listener count when empty
    shutdown_events()
    assert get_active_listener_count() == 0, "Initial listener count should be 0"

    # 2. Broadcasting when no listeners -> returns 0
    delivered = broadcast_event("test_event", {"hello": "world"})
    assert delivered == 0, "Broadcast to empty listeners should return 0"

    # 3. Connect mock SSE client（内网免密模式：AUTH_SECRET 留空即人人可读）
    mock_request = make_request()

    response = await sse_event_stream(mock_request)
    assert response.media_type == "text/event-stream"
    assert response.headers["Cache-Control"] == "no-cache, no-transform"
    assert response.headers["Connection"] == "keep-alive"

    # Verify listener was added during stream
    assert get_active_listener_count() == 1, "Should have 1 active listener"

    # 4. Broadcast event from a background OS thread (simulating _prefetch_worker)
    worker_delivered = 0

    def background_worker():
        nonlocal worker_delivered
        worker_delivered = broadcast_event("library_changed", {"action": "cache_complete"})

    t = threading.Thread(target=background_worker)
    t.start()
    t.join()

    assert worker_delivered == 1, f"Expected 1 delivered event from worker thread, got {worker_delivered}"

    # 5. Read from the generator
    gen = response.body_iterator
    first_chunk = await anext(gen)
    assert "event: ping" in first_chunk
    assert "connected" in first_chunk

    version_chunk = await anext(gen)
    assert "event: system_version" in version_chunk

    third_chunk = await anext(gen)
    assert "event: library_changed" in third_chunk
    assert "cache_complete" in third_chunk

    # 6. Stream finishes and cleanly releases listener on close
    await gen.aclose()

    # Listener should be removed in finally block
    assert get_active_listener_count() == 0, "Listener count should return to 0 after disconnect"

    # 7. Test graceful shutdown terminating active SSE stream immediately
    response2 = await sse_event_stream(mock_request)
    assert get_active_listener_count() == 1
    gen2 = response2.body_iterator
    await anext(gen2)  # ping
    await anext(gen2)  # version

    # Trigger application shutdown
    shutdown_events()
    assert get_active_listener_count() == 0

    # Generator should stop immediately (raising StopAsyncIteration) rather than blocking for 30s
    stopped = False
    try:
        await anext(gen2)
    except StopAsyncIteration:
        stopped = True
    assert stopped, "Active SSE generator should exit immediately upon shutdown_events()"

    # 8. 事件流自带门禁：/api/events 在全站中间件里是提前放行的，长连接又不能被拦截器打断
    auth_mod.AUTH_SECRET = "stream-secret"
    try:
        try:
            await sse_event_stream(make_request())
            assert False, "匿名请求必须被事件流自己挡在门外"
        except HTTPException as exc:
            assert exc.status_code == 401, f"匿名应收到 401，实际 {exc.status_code}"
            assert exc.headers is not None and exc.headers.get("Cache-Control") == "no-store"
        assert get_active_listener_count() == 0, "被拒的连接不该占住监听槽"

        # 携带失效登录 Cookie 的 401 响应必须携带 no-store 与 Set-Cookie(Max-Age=0) 清掉脏 Cookie
        stale_req = make_request(cookies={auth_mod.COOKIE_NAME: "stale-old-secret"})
        stale_req.url = type("Url", (), {"scheme": "http"})()
        try:
            await sse_event_stream(stale_req)
            assert False, "失效 Cookie 必须被事件流 401 拒绝"
        except HTTPException as exc:
            assert exc.status_code == 401
            assert exc.headers is not None and exc.headers.get("Cache-Control") == "no-store"
            sc = exc.headers.get("Set-Cookie", "")
            assert sc.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in sc, sc

        await sse_event_stream(make_request(authorization="Bearer stream-secret"))
        assert get_active_listener_count() == 1, "馆长口令连不进来"
        shutdown_events()

        # 浏览器 EventSource 不能带自定义请求头，只能靠 HttpOnly Cookie——这条路不许被门禁挡死
        await sse_event_stream(make_request(cookies={auth_mod.COOKIE_NAME: "stream-secret"}))
        assert get_active_listener_count() == 1, "网页端 Cookie 会话被事件流门禁挡住，实时流会静默失效"
        shutdown_events()

        # 直达票据只许看那一本：事件广播的是全库书号（含隐藏本），分享出去的链接不能持续旁听
        from unittest.mock import patch

        direct = {"source": "jm", "source_id": "1"}
        with patch.object(auth_mod, "get_direct_pass", lambda t: direct if t == "direct-tok" else None):
            try:
                await sse_event_stream(make_request(authorization="Bearer direct-tok"))
                assert False, "直达票据订阅到了书库事件"
            except HTTPException as exc:
                assert exc.status_code == 403, f"直达票据应收到 403，实际 {exc.status_code}"
        assert get_active_listener_count() == 0

        # 9. 普通访客订阅事件流时，curator_only=True（隐藏作品事件）仅推送给馆长，不泄露给访客
        curator_resp = await sse_event_stream(make_request(authorization="Bearer stream-secret"))
        guest_req = make_request()
        guest_req.state.user_context = ("guest:7", "访客A", "guest")
        guest_resp = await sse_event_stream(guest_req)
        assert get_active_listener_count() == 2

        curator_gen = curator_resp.body_iterator
        guest_gen = guest_resp.body_iterator
        await anext(curator_gen)  # ping
        await anext(curator_gen)  # version
        await anext(guest_gen)  # ping
        await anext(guest_gen)  # version

        # 隐藏作品事件只送达馆长（1/2）
        hidden_delivered = broadcast_event(
            "library_changed",
            {"action": "import", "source": "jm", "source_id": "secret-999"},
            curator_only=True,
        )
        assert hidden_delivered == 1, f"隐藏事件只应送达馆长 1 人，实际 {hidden_delivered}"

        # 公开作品事件送达双方（2/2）
        public_delivered = broadcast_event(
            "library_changed",
            {"action": "import", "source": "jm", "source_id": "public-101"},
            curator_only=False,
        )
        assert public_delivered == 2, f"公开事件应送达 2 人，实际 {public_delivered}"

        curator_msg_1 = await anext(curator_gen)
        curator_msg_2 = await anext(curator_gen)
        guest_msg_1 = await anext(guest_gen)
        assert "secret-999" in curator_msg_1
        assert "public-101" in curator_msg_2
        assert "secret-999" not in guest_msg_1 and "public-101" in guest_msg_1

        await curator_gen.aclose()
        await guest_gen.aclose()
        assert get_active_listener_count() == 0
    finally:
        auth_mod.AUTH_SECRET = ""

    print("All backend SSE events unit tests passed successfully!")


if __name__ == "__main__":
    asyncio.run(run_events_tests())
