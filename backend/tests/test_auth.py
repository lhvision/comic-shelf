import asyncio
import json
import tempfile
from pathlib import Path
from unittest.mock import MagicMock

from fastapi import HTTPException, Response

import app.auth as auth_mod
import app.config as config_mod
import app.db as db_mod

# Point db to a temp sqlite database for tests
_temp_dir = tempfile.mkdtemp()
_temp_db = Path(_temp_dir) / "test_comic_shelf.db"
db_mod.init_db(_temp_db)


def make_mock_request(
    path="/api/library",
    headers=None,
    cookies=None,
    query_params=None,
):
    req = MagicMock()
    req.state = type("State", (), {})()
    req.url.path = path
    headers_dict = {k.lower(): v for k, v in (headers or {}).items()}
    req.headers.get = lambda k, default="": headers_dict.get(k.lower(), default)
    req.cookies.get = lambda k, default="": (cookies or {}).get(k, default)
    req.query_params.get = lambda k, default="": (query_params or {}).get(k, default)
    return req


async def run_auth_middleware(
    path="/api/library",
    method="GET",
    headers=None,
    cookies=None,
    query_params=None,
    scheme="http",
    client_host="127.0.0.1",
    downstream_headers=None,
):
    """直接驱动生产纯 ASGI AuthAndSecurityMiddleware，返回响应与下游调用态。"""
    from urllib.parse import urlencode

    from app.main import AuthAndSecurityMiddleware

    raw_req_headers: list[tuple[bytes, bytes]] = []
    for k, v in (headers or {}).items():
        raw_req_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))
    if cookies:
        cookie_str = "; ".join(f"{k}={v}" for k, v in cookies.items())
        raw_req_headers.append((b"cookie", cookie_str.encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": scheme,
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": urlencode(query_params or {}).encode("utf-8"),
        "headers": raw_req_headers,
        "client": (client_host, 12345),
        "server": ("testserver", 80),
        "state": {},
    }

    downstream_called = False
    downstream_raw_headers: list[tuple[bytes, bytes]] = [
        (k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in (downstream_headers or {}).items()
    ]

    async def downstream_app(_scope, _receive, send):
        nonlocal downstream_called
        downstream_called = True
        await send({"type": "http.response.start", "status": 200, "headers": downstream_raw_headers})
        await send({"type": "http.response.body", "body": b"{}"})

    sent_status = 0
    sent_raw_headers: list[tuple[bytes, bytes]] = []
    sent_body = bytearray()

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        nonlocal sent_status, sent_raw_headers
        if message["type"] == "http.response.start":
            sent_status = message["status"]
            sent_raw_headers = list(message.get("headers", ()))
        elif message["type"] == "http.response.body":
            sent_body.extend(message.get("body", b""))

    mw = AuthAndSecurityMiddleware(downstream_app)
    await mw(scope, receive, send)

    headers_map: dict[str, str] = {}
    for k, v in sent_raw_headers:
        headers_map[k.decode("latin-1").lower()] = v.decode("latin-1")

    return {
        "status_code": sent_status,
        "headers": headers_map,
        "raw_headers": sent_raw_headers,
        "body": bytes(sent_body),
        "downstream_called": downstream_called,
        "downstream_raw_headers": downstream_raw_headers,
        "state": scope["state"],
    }


def test_auth_logic():
    # 1. No secret configured -> open access
    auth_mod.AUTH_SECRET = ""
    assert auth_mod.is_auth_required() is False
    req = make_mock_request("/api/library")
    assert auth_mod.is_authenticated(req) is True
    assert auth_mod.is_curator(req) is True
    assert auth_mod.can_read(req) is True

    # 2. Curator + Guest Pass configured
    auth_mod.AUTH_SECRET = "admin-secret-123"
    assert auth_mod.is_auth_required() is True

    # Create active guest pass
    active_pass = db_mod.create_guest_pass("TestGuest", expires_days=30, custom_token="guest-secret-456")
    assert active_pass["token"] == "guest-secret-456"

    # Create expired guest pass
    db_mod.create_guest_pass("ExpiredGuest", expires_days=-1, custom_token="expired-secret-789")

    # Create disabled guest pass
    dis_pass = db_mod.create_guest_pass("DisabledGuest", expires_days=30, custom_token="disabled-secret-000")
    db_mod.update_guest_pass(dis_pass["id"], is_active=False)

    req_empty = make_mock_request("/api/library")
    assert auth_mod.is_authenticated(req_empty) is False
    assert auth_mod.is_curator(req_empty) is False
    assert auth_mod.is_guest(req_empty) is False
    assert auth_mod.can_read(req_empty) is False

    # Wrong Bearer token -> False
    req_wrong = make_mock_request(
        "/api/library",
        headers={"Authorization": "Bearer wrong-secret"},
    )
    assert auth_mod.is_authenticated(req_wrong) is False
    assert auth_mod.can_read(req_wrong) is False

    # Bare guest pass token alone without verified device session -> unauthenticated
    req_bare_pass = make_mock_request(
        "/api/library",
        headers={"Authorization": "Bearer guest-secret-456"},
    )
    assert auth_mod.is_authenticated(req_bare_pass) is False
    assert auth_mod.can_read(req_bare_pass) is False

    # Authenticated guest device session -> is_guest=True, is_curator=False, can_read=True
    dev_guest = db_mod.register_guest_device(active_pass["id"])
    req_guest = make_mock_request(
        "/api/library",
        headers={"X-Device-Token": dev_guest["device_token"]},
    )
    assert auth_mod.is_authenticated(req_guest) is True
    assert auth_mod.is_guest(req_guest) is True
    assert auth_mod.is_curator(req_guest) is False
    assert auth_mod.can_read(req_guest) is True
    uid, uname, role = auth_mod.get_user_context(req_guest)
    assert uid == f"guest:{active_pass['id']}"
    assert uname == "TestGuest"
    assert role == "guest"

    # Expired token -> is_authenticated=False
    req_expired = make_mock_request(
        "/api/library",
        headers={"Authorization": "Bearer expired-secret-789"},
    )
    assert auth_mod.is_authenticated(req_expired) is False
    try:
        auth_mod.require_curator(req_expired)
        assert False, "Should raise 401 for expired token"
    except HTTPException as exc:
        assert exc.status_code == 401
        assert "过期" in exc.detail

    # Disabled token -> is_authenticated=False
    req_disabled = make_mock_request(
        "/api/library",
        headers={"Authorization": "Bearer disabled-secret-000"},
    )
    assert auth_mod.is_authenticated(req_disabled) is False

    # Curator Bearer token -> is_curator=True, is_guest=False, can_read=True
    req_curator = make_mock_request(
        "/api/library",
        headers={"Authorization": "Bearer admin-secret-123"},
    )
    assert auth_mod.is_authenticated(req_curator) is True
    assert auth_mod.is_curator(req_curator) is True
    assert auth_mod.can_read(req_curator) is True
    c_uid, _c_name, c_role = auth_mod.get_user_context(req_curator)
    assert c_uid == "curator"
    assert c_role == "admin"

    # require_curator on guest raises 403 Forbidden
    try:
        auth_mod.require_curator(req_guest)
        assert False, "Should have raised 403 Forbidden"
    except HTTPException as exc:
        assert exc.status_code == 403
        assert "访客模式" in exc.detail

    # require_curator on unauthenticated raises 401 Unauthorized
    try:
        auth_mod.require_curator(req_empty)
        assert False, "Should have raised 401 Unauthorized"
    except HTTPException as exc:
        assert exc.status_code == 401

    # require_curator on curator passes
    auth_mod.require_curator(req_curator)

    # 3. Test user isolation for favorites and reading progress
    db_mod.set_user_favorite("curator", "jm", "12345", True)
    assert db_mod.is_user_favorite("curator", "jm", "12345") is True
    assert db_mod.is_user_favorite(f"guest:{active_pass['id']}", "jm", "12345") is False

    db_mod.set_user_progress(f"guest:{active_pass['id']}", "jm", "12345", 18, 100)
    prog_guest = db_mod.get_user_progress(f"guest:{active_pass['id']}", "jm", "12345")
    assert prog_guest is not None and prog_guest["last_page"] == 18
    assert db_mod.get_user_progress("curator", "jm", "12345") is None


def test_hotlink_protection():
    auth_mod.ENABLE_HOTLINK_PROTECTION = True

    # 1. Sec-Fetch-Site: cross-site -> blocked
    req_cross = make_mock_request(
        "/api/library/jm/1/covers/1/file",
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    try:
        auth_mod.check_hotlink_protection(req_cross)
        assert False, "Should have raised HTTPException 403"
    except HTTPException as exc:
        assert exc.status_code == 403
        assert "防盗链保护" in exc.detail

    # 2. Referer from unknown external domain -> blocked
    req_bad_ref = make_mock_request(
        "/api/library/jm/1/covers/1/file",
        headers={
            "Sec-Fetch-Site": "same-origin",
            "Referer": "https://malicious-thief.com/comic",
            "Host": "localhost:8000",
        },
    )
    try:
        auth_mod.check_hotlink_protection(req_bad_ref)
        assert False, "Should have raised HTTPException 403"
    except HTTPException as exc:
        assert exc.status_code == 403
        assert "防盗链保护" in exc.detail

    # 3. Referer from localhost dev -> allowed in DEV_MODE, blocked cross-port when DEV_MODE=False
    req_dev_ref = make_mock_request(
        "/api/library/jm/1/covers/1/file",
        headers={
            "Sec-Fetch-Site": "same-origin",
            "Referer": "http://localhost:5173/comic/jm/1",
            "Host": "localhost:8000",
        },
    )
    orig_dev = auth_mod.DEV_MODE
    try:
        auth_mod.DEV_MODE = True
        auth_mod.check_hotlink_protection(req_dev_ref)
        auth_mod.DEV_MODE = False
        try:
            auth_mod.check_hotlink_protection(req_dev_ref)
            assert False, "Cross-port dev Referer must be rejected when DEV_MODE=False"
        except HTTPException as exc:
            assert exc.status_code == 403
    finally:
        auth_mod.DEV_MODE = orig_dev

    # 4. Same host referer -> allowed
    req_same_ref = make_mock_request(
        "/api/library/jm/1/covers/1/file",
        headers={
            "Sec-Fetch-Site": "same-origin",
            "Referer": "https://my-nas.lan:8000/comic/jm/1",
            "Host": "my-nas.lan:8000",
        },
    )
    # Should not raise
    auth_mod.check_hotlink_protection(req_same_ref)

    # 5. X-Forwarded-Host must be ignored unless TRUST_FORWARDED_HEADERS is True
    orig_trust = auth_mod.TRUST_FORWARDED_HEADERS
    try:
        req_spoof_xfh = make_mock_request(
            "/api/library/jm/1/covers/1/file",
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Referer": "https://evil-proxy.example/comic/jm/1",
                "Host": "my-nas.lan:8000",
                "X-Forwarded-Host": "evil-proxy.example",
            },
        )
        auth_mod.TRUST_FORWARDED_HEADERS = False
        try:
            auth_mod.check_hotlink_protection(req_spoof_xfh)
            assert False, "X-Forwarded-Host must not bypass hotlink protection when TRUST_FORWARDED_HEADERS=False"
        except HTTPException as exc:
            assert exc.status_code == 403

        auth_mod.TRUST_FORWARDED_HEADERS = True
        auth_mod.check_hotlink_protection(req_spoof_xfh)

        # 6. Multi-value X-Forwarded-Host must only trust the rightmost proxy-written host (never client-prepended evil host)
        req_prepended_xfh = make_mock_request(
            "/api/library/jm/1/covers/1/file",
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Referer": "https://evil-prepended.example/comic/jm/1",
                "Host": "internal:8000",
                "X-Forwarded-Host": "evil-prepended.example, my-public-nas.example",
            },
        )
        try:
            auth_mod.check_hotlink_protection(req_prepended_xfh)
            assert False, "Client-prepended host in X-Forwarded-Host must be rejected"
        except HTTPException as exc:
            assert exc.status_code == 403

        req_rightmost_xfh = make_mock_request(
            "/api/library/jm/1/covers/1/file",
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Referer": "https://my-public-nas.example/comic/jm/1",
                "Host": "internal:8000",
                "X-Forwarded-Host": "evil-prepended.example, my-public-nas.example",
            },
        )
        auth_mod.check_hotlink_protection(req_rightmost_xfh)

        # 7. Bracketed IPv6 Host and Referer userinfo spoofing must be handled accurately
        req_ipv6_ok = make_mock_request(
            "/api/library/jm/1/covers/1/file",
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Referer": "https://[::1]:8000/comic/jm/1",
                "Host": "[::1]:8000",
            },
        )
        auth_mod.check_hotlink_protection(req_ipv6_ok)

        req_ipv6_bad = make_mock_request(
            "/api/library/jm/1/covers/1/file",
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Referer": "https://evil.example/comic/jm/1",
                "Host": "[::1]:8000",
            },
        )
        try:
            auth_mod.check_hotlink_protection(req_ipv6_bad)
            assert False, "External Referer must be rejected under IPv6 Host"
        except HTTPException as exc:
            assert exc.status_code == 403

        req_userinfo_spoof = make_mock_request(
            "/api/library/jm/1/covers/1/file",
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Referer": "https://my-nas.lan:x@evil.example/comic/jm/1",
                "Host": "my-nas.lan:8000",
            },
        )
        try:
            auth_mod.check_hotlink_protection(req_userinfo_spoof)
            assert False, "Referer userinfo spoofing must be rejected"
        except HTTPException as exc:
            assert exc.status_code == 403
    finally:
        auth_mod.TRUST_FORWARDED_HEADERS = orig_trust


def test_guest_visibility_and_discovery_auth():
    auth_mod.AUTH_SECRET = "admin-secret-123"

    # Curator request
    req_curator = make_mock_request(
        "/api/discovery/ranking",
        headers={"Authorization": "Bearer admin-secret-123"},
    )
    assert auth_mod.is_curator(req_curator) is True
    # require_curator passes for curator
    auth_mod.require_curator(req_curator)

    # Guest request (using guest-secret-456 registered device)
    g_pass = db_mod.get_guest_pass_by_token("guest-secret-456")
    dev_ranking = db_mod.register_guest_device(g_pass["id"], user_agent="RankingDevice")
    req_guest = make_mock_request(
        "/api/discovery/ranking",
        headers={"X-Device-Token": dev_ranking["device_token"]},
    )
    assert auth_mod.is_curator(req_guest) is False
    assert auth_mod.is_guest(req_guest) is True
    try:
        auth_mod.require_curator(req_guest)
        assert False, "Should have raised 403 Forbidden for guest"
    except HTTPException as exc:
        assert exc.status_code == 403


def test_auth_and_security_middleware():
    from unittest.mock import patch

    # Ensure guest-key-999 exists in test DB with an active device session
    mid_pass = db_mod.get_guest_pass_by_token("guest-key-999")
    if not mid_pass:
        mid_pass = db_mod.create_guest_pass("MidGuest", expires_days=30, custom_token="guest-key-999")
    mid_dev = db_mod.register_guest_device(mid_pass["id"], user_agent="MidDevice")
    mid_dev_token = mid_dev["device_token"]

    async def run_cases():
        # Case 1: Open access (no secret configured)
        auth_mod.AUTH_SECRET = ""
        res = await run_auth_middleware("/api/library/import", method="POST")
        assert res["status_code"] == 200 and res["downstream_called"], (
            "Open access should allow POST /api/library/import"
        )

        # Case 2: Protected mode (Curator + Guest Pass)
        auth_mod.AUTH_SECRET = "curator-key-888"

        # 2a. Unauthenticated POST -> 401 + Cache-Control: no-store
        res_401 = await run_auth_middleware("/api/library/import", method="POST")
        assert res_401["status_code"] == 401 and not res_401["downstream_called"]
        assert res_401["headers"].get("cache-control") == "no-store"

        # 2b. Guest attempting POST /api/library/import -> 403 + Cache-Control: no-store
        res_403 = await run_auth_middleware(
            "/api/library/import",
            method="POST",
            headers={"X-Device-Token": mid_dev_token},
        )
        assert res_403["status_code"] == 403 and not res_403["downstream_called"]
        assert res_403["headers"].get("cache-control") == "no-store"

        # 2c. Curator POST /api/library/import -> OK
        res_ok = await run_auth_middleware(
            "/api/library/import",
            method="POST",
            headers={"Authorization": "Bearer curator-key-888"},
        )
        assert res_ok["status_code"] == 200 and res_ok["downstream_called"]

        # 2d. Guest GET /api/library -> OK + no-store + does NOT mutate downstream's raw_headers list in place
        res_get_ok = await run_auth_middleware(
            "/api/library",
            method="GET",
            headers={"X-Device-Token": mid_dev_token},
            downstream_headers={"X-Test": "1"},
        )
        assert res_get_ok["status_code"] == 200 and res_get_ok["downstream_called"]
        # 内容随身份而变的 /api 响应必须不可被共享缓存复用（书架带喜欢/进度，台词检索带个性化排序）
        assert res_get_ok["headers"]["cache-control"] == "no-store", "已过鉴权的 /api 响应没补 no-store"
        assert res_get_ok["downstream_raw_headers"] == [(b"x-test", b"1")], (
            "send_with_cache_control 原地改写了下游头列表"
        )

        # 2e. Image search POST is allowed for guest
        res_search_ok = await run_auth_middleware(
            "/api/search/image",
            method="POST",
            headers={"X-Device-Token": mid_dev_token},
        )
        assert res_search_ok["status_code"] == 200 and res_search_ok["downstream_called"]

        # 2e'. 处理器自己写过的缓存头一律不覆盖（封面/画页靠 private,max-age 才不用每页重拉）
        res_cached = await run_auth_middleware(
            "/api/library/jm/1/pages/1/file",
            method="GET",
            headers={"Authorization": "Bearer curator-key-888"},
            downstream_headers={"Cache-Control": "private, max-age=3600"},
        )
        assert res_cached["status_code"] == 200 and res_cached["downstream_called"]
        assert res_cached["headers"]["cache-control"] == "private, max-age=3600", "中间件覆盖了处理器的缓存策略"

        # 2f. Public endpoints bypass auth
        for pub_path in ("/api/auth/status", "/api/health", "/api/auth/login", "/api/auth/claim", "/api/auth/logout"):
            method = "POST" if "login" in pub_path or "claim" in pub_path or "logout" in pub_path else "GET"
            res_pub = await run_auth_middleware(pub_path, method=method)
            assert res_pub["status_code"] == 200 and res_pub["downstream_called"], (
                f"Endpoint {pub_path} should bypass middleware"
            )

        # 2f'. 免鉴权的 /api/health 不得报出宿主机路径（开源仓库 + 公网反代下等于送地图）
        from app.routers.system import health

        probe = json.dumps(health())
        assert "/home" not in probe and "backend/data" not in probe, f"health 泄露宿主机路径: {probe}"
        assert "auth_required" in probe and "providers" in probe, "health 丢掉了巡检字段"

        # 2g. Image binary endpoints with static extension aliases trigger hotlink check
        for img_ext_path in (
            "/api/library/jm/1/covers/1/file.jpg",
            "/api/library/jm/1/covers/1/file.webp",
            "/api/library/jm/1/pages/1/file",
            "/api/library/jm/1/pages/1/file.webp",
            "/api/library/jm/1/pages/1/thumbnail.jpg",
            "/api/library/jm/1/pages/1/thumbnail.webp",
            "/api/library/jm/1/chapters/chap1/cover.jpg",
            "/api/library/jm/1/chapters/chap1/cover.webp",
            # 任意后缀别名不得绕过防盗链（路由 `{ext}` 接受任意值）
            "/api/library/jm/1/pages/1/file.avif",
            "/api/library/jm/1/pages/1/file.webp.x",
            "/api/library/jm/1/pages/1/thumbnail.gif",
            "/api/library/jm/1/covers/1/file.AVIF",
            "/api/library/jm/1/chapters/chap1/cover.bmp",
        ):
            res_cross = await run_auth_middleware(
                img_ext_path,
                method="GET",
                headers={
                    "Authorization": "Bearer guest-key-999",
                    "Sec-Fetch-Site": "cross-site",
                },
            )
            assert res_cross["status_code"] == 403 and not res_cross["downstream_called"], (
                f"Cross-site access to {img_ext_path} should be blocked (403)"
            )
            assert res_cross["headers"].get("cache-control") == "no-store"

        # 2h. 访客翻页限速不得被任意后缀绕过，且书架封面 /covers/{index}/file* 免受翻页限速误杀
        with (
            patch("app.main.get_user_context", return_value=("guest:1", "MidGuest", "guest")),
            patch("app.main.check_guest_rate_limit", return_value=False) as rate_limit,
        ):
            for limited_path in (
                "/api/library/jm/1/pages/1/file",
                "/api/library/jm/1/pages/1/file.avif",
                "/api/library/jm/1/pages/1/file.webp.x",
                "/api/library/jm/1/pages/1/thumbnail.gif",
                # 即便本子 source_id 叫 covers，翻页路径末三段为 pages/1/file，仍必须限速
                "/api/library/local/covers/pages/1/file",
            ):
                rate_limit.reset_mock()
                res_limited = await run_auth_middleware(limited_path, method="GET")
                assert res_limited["status_code"] == 429 and not res_limited["downstream_called"], (
                    f"Guest rate limit must apply to {limited_path}"
                )
                assert res_limited["headers"].get("cache-control") == "no-store"
                rate_limit.assert_called_once_with(1)

            for exempt_cover_path in (
                "/api/library/jm/1/covers/1/file",
                "/api/library/jm/1/covers/1/file.webp",
                "/api/library/jm/1/covers/2/file.jpg",
                "/api/library/jm/1/chapters/chap1/cover.webp",
            ):
                rate_limit.reset_mock()
                res_cover = await run_auth_middleware(exempt_cover_path, method="GET")
                assert res_cover["status_code"] == 200 and res_cover["downstream_called"], (
                    f"Bookshelf cover {exempt_cover_path} must NOT be rate-limited"
                )
                rate_limit.assert_not_called()

    asyncio.run(run_cases())


def test_quiet_access_log_filter():
    import logging

    from server import QuietAccessLogFilter

    f = QuietAccessLogFilter()

    # Health probe 200 OK should be silenced regardless of client IP (e.g. 10.0.0.1, 192.168.x, 172.x, IPv6)
    for probe_ip in ("10.0.0.1", "192.168.1.100", "172.20.0.2", "127.0.0.1", "::1"):
        rec_health = logging.LogRecord(
            "uvicorn.access",
            logging.INFO,
            "",
            0,
            '%s - "%s %s HTTP/%s" %d',
            (probe_ip, "GET", "/api/health", "1.1", 200),
            None,
        )
        assert f.filter(rec_health) is False, f"Probe from {probe_ip} should be silenced"

    # Image search status probe 200 OK should be silenced
    rec_status_200 = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("192.168.1.50", "GET", "/api/search/image/status", "1.1", 200),
        None,
    )
    assert f.filter(rec_status_200) is False

    # Health probe with 500 error should be preserved
    rec_health_500 = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("10.0.0.2", "GET", "/api/health", "1.1", 500),
        None,
    )
    assert f.filter(rec_health_500) is True

    # Real image request 200 OK should be preserved
    rec_img_200 = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("192.168.1.200", "GET", "/api/library/jm/148952/pages/23/thumbnail.jpg", "1.1", 200),
        None,
    )
    assert f.filter(rec_img_200) is True


def test_access_log_redacts_query_credentials():
    """访问日志长期留存：请求行里凭据类查询参数的值必须打码，其余参数一个字都不能动。"""
    import logging

    from server import QuietAccessLogFilter

    rec = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        (
            "10.0.0.3",
            "POST",
            "/api/mcp/messages?session_id=abc123&token=s3cret&page=2&temp_token=t0k&my_token=keep",
            "1.1",
            202,
        ),
        None,
    )
    assert QuietAccessLogFilter().filter(rec) is True
    line = rec.getMessage()
    assert "abc123" not in line and "s3cret" not in line and "t0k" not in line, f"凭据进了访问日志: {line}"
    assert "/api/mcp/messages?session_id=***&token=***&page=2&temp_token=***&my_token=keep" in line, line


def test_stepped_covers():
    import tempfile

    from PIL import Image

    from app.models import ComicMeta
    from app.storage import ComicStore

    with tempfile.TemporaryDirectory() as td:
        store = ComicStore(root=Path(td))
        meta = ComicMeta(
            source="test",
            source_id="123",
            display_id="123",
            title="Stepped Cover Test",
            page_count=1,
        )
        # Create a mock base 720px cover
        base_cov = store.cover_path(meta, 1)
        base_cov.parent.mkdir(parents=True, exist_ok=True)
        with Image.new("RGB", (720, 1000), color="blue") as img:
            img.save(base_cov, format="JPEG")

        # Check 360px stepped path
        thumb_cov = store.cover_path(meta, 1, width=360)
        assert thumb_cov.name == "001_360.jpg"
        assert not thumb_cov.exists()

        # Downscale cover
        scaled_res = store.scale_cover(base_cov, thumb_cov, target_width=360)
        assert scaled_res.exists()
        with Image.open(scaled_res) as simg:
            assert simg.width == 360
            assert simg.height == 500


def test_custom_cookie_names():
    # 1. Verify sanitization in config
    assert config_mod._sanitize_cookie_name("valid_name-123", "default") == "valid_name-123"
    assert config_mod._sanitize_cookie_name("invalid name with spaces", "default") == "default"
    assert config_mod._sanitize_cookie_name("invalid;semi=equal", "default") == "default"
    assert config_mod._sanitize_cookie_name("", "default") == "default"

    # 2. Verify custom cookie extraction and cookie setting
    orig_cookie = auth_mod.COOKIE_NAME
    orig_dev_cookie = auth_mod.DEVICE_COOKIE_NAME
    try:
        auth_mod.COOKIE_NAME = "custom_vault_token"
        auth_mod.DEVICE_COOKIE_NAME = "custom_vault_device"

        req = make_mock_request(
            "/api/library",
            cookies={"custom_vault_token": "secret-val-999"},
        )
        assert auth_mod.extract_token(req) == "secret-val-999"

        req_dev = make_mock_request(
            "/api/library",
            cookies={"custom_vault_device": "dev-token-888"},
        )
        assert auth_mod.extract_device_token(req_dev) == "dev-token-888"

        # Check response cookie setting
        resp = Response()
        auth_mod.set_auth_cookie(resp, "test-token", secure=True)
        set_cookie_header = resp.headers.get("set-cookie", "")
        assert "custom_vault_token=test-token" in set_cookie_header

        # Check response cookie clearing with secure flag
        resp_clear = Response()
        auth_mod.clear_auth_cookie(resp_clear, secure=True)
        auth_mod.clear_device_cookie(resp_clear, secure=True)
        clear_cookie_raw = resp_clear.raw_headers
        clear_headers = [v.decode("latin-1") for k, v in clear_cookie_raw if k.lower() == b"set-cookie"]
        all_clear = " ".join(clear_headers)
        assert "custom_vault_token=" in all_clear
        assert "custom_vault_device=" in all_clear
        assert "secure" in all_clear.lower()
        assert "httponly" in all_clear.lower()
    finally:
        auth_mod.COOKIE_NAME = orig_cookie
        auth_mod.DEVICE_COOKIE_NAME = orig_dev_cookie


def test_rest_credential_bruteforce_lockout():
    """任何 /api 接口都会拿 token 比馆长口令：猜错必须计入与登录同一个 IP 锁，锁住后连正确口令也挡。"""
    from app.abuse import clear_ip_login_failures

    ip = "203.0.113.7"
    auth_mod.AUTH_SECRET = "curator-key-888"
    clear_ip_login_failures(ip)

    guest = db_mod.create_guest_pass("LockGuest", expires_days=30, custom_token="lock-guest-token")
    dev = db_mod.register_guest_device(guest["id"], user_agent="LockDevice")

    async def run_cases():
        # 真凭据（访客证 + 设备、馆长口令）不计失败
        for _ in range(12):
            ok = await run_auth_middleware(
                "/api/library",
                headers={
                    "X-Forwarded-For": ip,
                    "Authorization": "Bearer lock-guest-token",
                    "X-Device-Token": dev["device_token"],
                },
            )
            assert ok["status_code"] == 200
        assert (
            await run_auth_middleware(
                "/api/library",
                headers={"X-Forwarded-For": ip, "Authorization": "Bearer curator-key-888"},
            )
        )["status_code"] == 200

        # 持有访客设备会话的人拿 token 猜馆长口令：身份仍是访客，但这次猜测要记账
        guessing_res = await run_auth_middleware(
            "/api/library",
            headers={
                "X-Forwarded-For": ip,
                "Authorization": "Bearer guess-0",
                "X-Device-Token": dev["device_token"],
            },
        )
        assert guessing_res["status_code"] == 200
        assert guessing_res["state"].get("bad_credential") is True

        statuses = []
        for i in range(1, 12):
            res = await run_auth_middleware(
                "/api/library",
                headers={"X-Forwarded-For": ip, "Authorization": f"Bearer guess-{i}"},
            )
            statuses.append(res["status_code"])
        assert statuses[:8] == [401] * 8 and statuses[-1] == 429, f"错误口令没有计入 IP 锁: {statuses}"

        # 锁期内连正确口令也回 429，否则锁住的 IP 还能继续试
        locked = await run_auth_middleware(
            "/api/library",
            headers={"X-Forwarded-For": ip, "Authorization": "Bearer curator-key-888"},
        )
        assert locked["status_code"] == 429
        assert locked["headers"].get("retry-after") == "300"
        assert locked["headers"].get("cache-control") == "no-store"

    try:
        asyncio.run(run_cases())
    finally:
        clear_ip_login_failures(ip)


def test_same_bad_credential_counted_once():
    """改口令后旧 Cookie 随每个请求重放：同一个错误凭据窗口内只计一次，不能把馆长自己锁在门外。"""
    from app.abuse import clear_ip_login_failures

    ip = "203.0.113.9"
    auth_mod.AUTH_SECRET = "curator-key-888"
    clear_ip_login_failures(ip)

    async def run_cases():
        statuses = [
            (
                await run_auth_middleware(
                    "/api/library",
                    headers={"X-Forwarded-For": ip},
                    cookies={auth_mod.COOKIE_NAME: "old-secret"},
                )
            )["status_code"]
            for _ in range(12)
        ]
        assert statuses == [401] * 12, f"同一个旧 Cookie 被逐次计数，锁住了本 IP: {statuses}"
        fresh = await run_auth_middleware(
            "/api/library",
            headers={"X-Forwarded-For": ip, "Authorization": "Bearer curator-key-888"},
        )
        assert fresh["status_code"] == 200, "旧 Cookie 重放之后，新口令进不来"

    try:
        asyncio.run(run_cases())
    finally:
        clear_ip_login_failures(ip)


def test_unauthorized_clears_stale_cookie():
    """401 时清掉失效的登录 Cookie，免得浏览器带着它把每张画页都算成一次失败。"""
    from app.abuse import clear_ip_login_failures

    auth_mod.AUTH_SECRET = "curator-key-888"
    try:
        res = asyncio.run(
            run_auth_middleware(
                "/api/library",
                headers={"X-Forwarded-For": "203.0.113.8"},
                cookies={auth_mod.COOKIE_NAME: "old-secret"},
            )
        )
        assert res["status_code"] == 401
        assert res["headers"].get("cache-control") == "no-store"
        cleared = [v.decode("latin-1") for k, v in res["raw_headers"] if k == b"set-cookie"]
        assert any(c.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in c for c in cleared), cleared
    finally:
        clear_ip_login_failures("203.0.113.8")


def test_is_request_secure_trust_forwarded_headers():
    """验证 is_request_secure 在受信任代理与 TRUST_FORWARDED_HEADERS / TRUST_CLOUDFLARE 下的行为。"""
    orig_trust = auth_mod.TRUST_FORWARDED_HEADERS
    orig_cf = auth_mod.TRUST_CLOUDFLARE
    try:
        # 1. 开启信任代理且来源为受信任代理：支持反代注入的 https 协议头；CF-Visitor 需显式开启 TRUST_CLOUDFLARE
        auth_mod.TRUST_FORWARDED_HEADERS = True
        auth_mod.TRUST_CLOUDFLARE = False
        req_https_url = make_mock_request()
        req_https_url.url.scheme = "https"
        assert auth_mod.is_request_secure(req_https_url) is True

        req_proto = make_mock_request(headers={"X-Forwarded-Proto": "https"})
        req_proto.url.scheme = "http"
        assert auth_mod.is_request_secure(req_proto) is True

        req_scheme = make_mock_request(headers={"X-Forwarded-Scheme": "https"})
        req_scheme.url.scheme = "http"
        assert auth_mod.is_request_secure(req_scheme) is True

        req_cf = make_mock_request(headers={"CF-Visitor": '{"scheme":"https"}'})
        req_cf.url.scheme = "http"
        assert auth_mod.is_request_secure(req_cf) is False
        auth_mod.TRUST_CLOUDFLARE = True
        assert auth_mod.is_request_secure(req_cf) is True
        auth_mod.TRUST_CLOUDFLARE = False

        # 非受信任直连 peer 伪造的 X-Forwarded-Proto 必须忽略
        req_untrusted_proto = make_mock_request(headers={"X-Forwarded-Proto": "https"})
        req_untrusted_proto.url.scheme = "http"
        req_untrusted_proto.client.host = "203.0.113.55"
        assert auth_mod.is_request_secure(req_untrusted_proto) is False

        req_plain = make_mock_request()
        req_plain.url.scheme = "http"
        assert auth_mod.is_request_secure(req_plain) is False

        # 2. 关闭信任代理（未配反代环境）：忽略所有转发协议头，仅认物理连接
        auth_mod.TRUST_FORWARDED_HEADERS = False
        auth_mod.TRUST_CLOUDFLARE = True
        assert auth_mod.is_request_secure(req_https_url) is True
        assert auth_mod.is_request_secure(req_proto) is False
        assert auth_mod.is_request_secure(req_scheme) is False
        assert auth_mod.is_request_secure(req_cf) is False
    finally:
        auth_mod.TRUST_FORWARDED_HEADERS = orig_trust
        auth_mod.TRUST_CLOUDFLARE = orig_cf


def test_machine_token_permission_boundaries():
    """验证机器密钥 (MACHINE_TOKEN) 的严格权限收敛：仅放行创建/上传/同步，阻断全目录导入与删除。"""
    auth_mod.AUTH_SECRET = "curator-key-999"
    config_mod.AUTH_SECRET = "curator-key-999"
    auth_mod.MACHINE_TOKEN = "machine-token-abc"
    config_mod.MACHINE_TOKEN = "machine-token-abc"

    try:
        # 1. 允许：创建本地漫画
        res_create = asyncio.run(
            run_auth_middleware(
                "/api/library/local/create",
                method="POST",
                headers={"X-Machine-Token": "machine-token-abc"},
            )
        )
        assert res_create["status_code"] == 200 and res_create["downstream_called"]

        # 2. 允许：上传与替换本地自建作品画页
        res_upload = asyncio.run(
            run_auth_middleware(
                "/api/library/local/c1/upload-pages",
                method="POST",
                headers={"X-Machine-Token": "machine-token-abc"},
            )
        )
        assert res_upload["status_code"] == 200 and res_upload["downstream_called"]

        # 2b. 拒绝：禁止机器密钥修改非 local 源作品的画页
        for non_local_path in (
            "/api/library/jm/523607/upload-pages",
            "/api/library/jm/523607/replace-pages",
        ):
            res_non_local = asyncio.run(
                run_auth_middleware(
                    non_local_path,
                    method="POST",
                    headers={"X-Machine-Token": "machine-token-abc"},
                )
            )
            assert res_non_local["status_code"] == 403 and not res_non_local["downstream_called"]

        # 3. 拒绝：禁止机器密钥直接触发整目录导入 (import-path)
        res_import = asyncio.run(
            run_auth_middleware(
                "/api/library/local/import-path",
                method="POST",
                headers={"X-Machine-Token": "machine-token-abc"},
            )
        )
        assert res_import["status_code"] == 403
        assert "仅限执行作品创作入库与画页上传" in res_import["body"].decode("utf-8")
        assert not res_import["downstream_called"]

        # 4. 拒绝：禁止机器密钥执行删除
        res_del = asyncio.run(
            run_auth_middleware(
                "/api/library/local/c1",
                method="DELETE",
                headers={"X-Machine-Token": "machine-token-abc"},
            )
        )
        assert res_del["status_code"] == 403
        assert not res_del["downstream_called"]
    finally:
        auth_mod.AUTH_SECRET = ""
        config_mod.AUTH_SECRET = ""
        auth_mod.MACHINE_TOKEN = ""
        config_mod.MACHINE_TOKEN = ""


def test_auth_session_memory_cache_hits_and_immediate_invalidation():
    """验证 30s 鉴权会话内存缓存零 SQLite 命中及登出/停用/踢设备/删书时的同步即时逐出。"""
    from unittest.mock import patch

    from app.db import (
        create_curator_session,
        create_direct_pass,
        create_guest_pass,
        delete_curator_session,
        delete_guest_device,
        get_device_by_token,
        get_direct_pass,
        invalidate_auth_session_cache,
        purge_comic_db_records,
        register_guest_device,
        update_guest_pass,
        verify_and_touch_curator_session,
    )
    from app.db import passes as passes_mod

    invalidate_auth_session_cache()
    auth_mod.AUTH_SECRET = "cache-test-secret"
    config_mod.AUTH_SECRET = "cache-test-secret"

    try:
        # 1. 馆长会话：首次查库，二次纯内存零 SQLite，登出即刻失效
        curator_tok = create_curator_session(current_secret="cache-test-secret")
        assert verify_and_touch_curator_session(curator_tok, current_secret="cache-test-secret") is True
        with patch.object(passes_mod, "get_db", side_effect=AssertionError("expected curator cache hit")):
            assert verify_and_touch_curator_session(curator_tok, current_secret="cache-test-secret") is True
            assert passes_mod.has_cached_curator_session(curator_tok, current_secret="cache-test-secret") is True

        assert delete_curator_session(curator_tok) is True
        assert passes_mod.has_cached_curator_session(curator_tok, current_secret="cache-test-secret") is False
        assert verify_and_touch_curator_session(curator_tok, current_secret="cache-test-secret") is False

        # 2. 访客设备会话：首次查库，二次纯内存零 SQLite，停用通行证/踢设备即刻逐出
        gp = create_guest_pass("缓存访客", max_devices=2)
        dev = register_guest_device(gp["id"], user_agent="Chrome", ip="127.0.0.1")
        dev_tok = dev["device_token"]
        assert get_device_by_token(dev_tok) is not None
        with patch.object(passes_mod, "get_db", side_effect=AssertionError("expected device cache hit")):
            cached_dev = get_device_by_token(dev_tok)
            assert cached_dev is not None and cached_dev["pass_is_active"] == 1

        update_guest_pass(gp["id"], is_active=False)
        reloaded_dev = get_device_by_token(dev_tok)
        assert reloaded_dev is not None and reloaded_dev["pass_is_active"] == 0

        delete_guest_device(dev["id"], pass_id=gp["id"])
        assert get_device_by_token(dev_tok) is None

        # 3. 单本直达票据：首次查库，二次纯内存零 SQLite，删书级联即刻逐出
        dp = create_direct_pass("jm", "991234", ttl_seconds=3600)
        dp_tok = dp["token"]
        assert get_direct_pass(dp_tok) is not None
        with patch.object(passes_mod, "get_db", side_effect=AssertionError("expected direct pass cache hit")):
            assert get_direct_pass(dp_tok) is not None
            assert passes_mod.get_cached_direct_pass(dp_tok) is not None

        purge_comic_db_records("jm", "991234")
        assert passes_mod.get_cached_direct_pass(dp_tok) is None
        assert get_direct_pass(dp_tok) is None
    finally:
        invalidate_auth_session_cache()
        auth_mod.AUTH_SECRET = ""
        config_mod.AUTH_SECRET = ""


def test_auth_session_cache_generation_blocks_stale_repopulation_on_concurrent_revoke():
    """验证读库期间并发吊销（登出/踢设备/删书）不会把旧库快照重新回填进内存缓存，并验证单树异步快路径。"""
    from contextlib import contextmanager
    from unittest.mock import patch

    from app.db import (
        create_curator_session,
        create_direct_pass,
        create_guest_pass,
        delete_curator_session,
        delete_guest_device,
        get_cached_device_by_token,
        get_cached_direct_pass,
        get_device_by_token,
        get_direct_pass,
        has_cached_curator_session,
        invalidate_auth_session_cache,
        purge_comic_db_records,
        register_guest_device,
        verify_and_touch_curator_session,
    )
    from app.db import passes as passes_mod

    invalidate_auth_session_cache()
    auth_mod.AUTH_SECRET = "gen-test-secret"
    config_mod.AUTH_SECRET = "gen-test-secret"
    orig_get_db = passes_mod.get_db

    try:
        # 1. 馆长会话：读库刚退出、尚未回填缓存前发生并发登出 -> 禁止旧结果写回缓存
        curator_tok = create_curator_session(current_secret="gen-test-secret")
        revoked_during_read = False

        @contextmanager
        def get_db_revoke_curator():
            nonlocal revoked_during_read
            with orig_get_db() as conn:
                yield conn
            if not revoked_during_read:
                revoked_during_read = True
                delete_curator_session(curator_tok)

        with patch.object(passes_mod, "get_db", side_effect=get_db_revoke_curator):
            assert verify_and_touch_curator_session(f"  {curator_tok}  ", current_secret="gen-test-secret") is True
        assert has_cached_curator_session(curator_tok, current_secret="gen-test-secret") is False
        assert verify_and_touch_curator_session(curator_tok, current_secret="gen-test-secret") is False

        # 2. 访客设备：读库期间被并发踢下线 -> 禁止回填缓存
        gp = create_guest_pass("并发访客", max_devices=2)
        dev = register_guest_device(gp["id"], user_agent="Chrome", ip="127.0.0.1")
        dev_tok = dev["device_token"]
        kicked_during_read = False

        @contextmanager
        def get_db_kick_device():
            nonlocal kicked_during_read
            with orig_get_db() as conn:
                yield conn
            if not kicked_during_read:
                kicked_during_read = True
                delete_guest_device(dev["id"], pass_id=gp["id"])

        with patch.object(passes_mod, "get_db", side_effect=get_db_kick_device):
            assert get_device_by_token(dev_tok) is not None
        assert get_cached_device_by_token(dev_tok) is None
        assert get_device_by_token(dev_tok) is None

        # 3. 单本直达票据：读库期间作品被删除 -> 禁止回填缓存
        dp = create_direct_pass("jm", "991235", ttl_seconds=3600)
        dp_tok = dp["token"]
        purged_during_read = False

        @contextmanager
        def get_db_purge_direct():
            nonlocal purged_during_read
            with orig_get_db() as conn:
                yield conn
            if not purged_during_read:
                purged_during_read = True
                purge_comic_db_records("jm", "991235")

        with patch.object(passes_mod, "get_db", side_effect=get_db_purge_direct):
            assert get_direct_pass(dp_tok) is not None
        assert get_cached_direct_pass(dp_tok) is None
        assert get_direct_pass(dp_tok) is None

        # 4. 单一判定树 resolve_request_auth_async：命中缓存零 SQLite，未命中平滑走线程池
        fresh_tok = create_curator_session(current_secret="gen-test-secret")
        assert verify_and_touch_curator_session(fresh_tok, current_secret="gen-test-secret") is True

        req_hit = make_mock_request(headers={"authorization": f"Bearer {fresh_tok}"})
        with patch.object(passes_mod, "get_db", side_effect=AssertionError("expected zero SQLite on fast path")):
            ctx = asyncio.run(auth_mod.resolve_request_auth_async(req_hit))
        assert ctx[2] == "admin"

        invalidate_auth_session_cache()
        req_miss = make_mock_request(headers={"authorization": f"Bearer {fresh_tok}"})
        ctx_miss = asyncio.run(auth_mod.resolve_request_auth_async(req_miss))
        assert ctx_miss[2] == "admin"
    finally:
        invalidate_auth_session_cache()
        auth_mod.AUTH_SECRET = ""
        config_mod.AUTH_SECRET = ""


def test_non_ascii_secret_and_token_comparison():
    """非 ASCII/孤立代理项口令或客户端传入中文/Emoji 凭据时不得触发 TypeError/UnicodeEncodeError (500)。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    import app.routers.auth as auth_router_mod
    import app.routers.mcp as mcp_router_mod
    from app.abuse import clear_ip_login_failures, record_ip_login_failure_and_check_lock
    from app.db import (
        create_guest_pass,
        delete_curator_session,
        delete_guest_pass,
        invalidate_auth_session_cache,
        register_guest_device,
    )
    from app.models import LoginRequest

    assert auth_mod.safe_compare_digest("馆长口令🔑", "馆长口令🔑") is True
    assert auth_mod.safe_compare_digest("馆长口令🔑", "wrong-secret") is False
    assert auth_mod.safe_compare_digest("ascii", "中文") is False
    assert auth_mod.safe_compare_digest("\ud800", "ascii") is False
    assert auth_mod.safe_compare_digest("\ud800", "\ud800") is True

    ip = "203.0.113.42"
    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg_auth = config_mod.AUTH_SECRET
    orig_router_auth = auth_router_mod.AUTH_SECRET
    orig_machine = auth_mod.MACHINE_TOKEN
    orig_mcp = mcp_router_mod.MCP_TOKEN
    created_session_token = ""
    created_pass_id: int | None = None
    try:
        clear_ip_login_failures(ip)
        clear_ip_login_failures(f"mcp:{ip}")
        assert record_ip_login_failure_and_check_lock(ip, "\ud800") is False
        clear_ip_login_failures(ip)

        # 1. ASCII secret + non-ASCII submitted token -> clean 401/unauthorized, never TypeError
        auth_mod.AUTH_SECRET = "ascii-curator-secret"
        config_mod.AUTH_SECRET = "ascii-curator-secret"
        auth_router_mod.AUTH_SECRET = "ascii-curator-secret"
        auth_mod.MACHINE_TOKEN = "ascii-machine-token"
        mcp_router_mod.MCP_TOKEN = "ascii-mcp-token"

        # Real FastAPI HTTP stack: raw JSON lone UTF-16 surrogate must return 401, never 500
        surrogate_app = FastAPI()
        surrogate_app.include_router(auth_router_mod.router)
        surrogate_client = TestClient(surrogate_app, raise_server_exceptions=False)
        surrogate_resp = surrogate_client.post(
            "/api/auth/login",
            content=b'{"secret": "\\ud800"}',
            headers={"Content-Type": "application/json", "X-Forwarded-For": ip},
        )
        assert surrogate_resp.status_code == 401, f"Expected 401 for lone surrogate, got {surrogate_resp.status_code}"
        clear_ip_login_failures(ip)

        req_bad = make_mock_request(
            "/api/library",
            headers={"Authorization": "Bearer 错了的中文口令", "X-Machine-Token": "机器🔑", "X-Forwarded-For": ip},
        )
        assert auth_mod.is_authenticated(req_bad) is False

        # Device session + mismatched non-ASCII token hits auth.py device pass_token comparison cleanly
        gp = create_guest_pass(username="NonAsciiDevGuest", expires_days=7, max_devices=2)
        created_pass_id = gp["id"]
        dev = register_guest_device(gp["id"], "TestUA", ip)
        req_dev_non_ascii = make_mock_request(
            "/api/library",
            headers={
                "Authorization": "Bearer 错的中文通行证🔑",
                "X-Device-Token": dev["device_token"],
                "X-Forwarded-For": ip,
            },
        )
        assert auth_mod.is_guest(req_dev_non_ascii) is True
        assert getattr(req_dev_non_ascii.state, "bad_credential", False) is True

        req_login = make_mock_request("/api/auth/login", headers={"X-Forwarded-For": ip})
        req_login.url.scheme = "http"
        try:
            auth_router_mod.auth_login(LoginRequest(secret="中文错误口令"), req_login, Response())
            assert False, "Expected 401 for wrong non-ASCII secret"
        except HTTPException as exc:
            assert exc.status_code == 401

        req_mcp_bad = make_mock_request(
            "/api/mcp/rpc",
            headers={"Authorization": "Bearer 中文错误令牌", "X-Forwarded-For": ip},
        )
        try:
            asyncio.run(mcp_router_mod._require_mcp_auth_async(req_mcp_bad))
            assert False, "Expected 401 for wrong non-ASCII MCP token"
        except HTTPException as exc:
            assert exc.status_code == 401

        # 2. Non-ASCII configured secrets work end-to-end across auth, login, and MCP
        clear_ip_login_failures(ip)
        clear_ip_login_failures(f"mcp:{ip}")
        auth_mod.AUTH_SECRET = "馆长专属口令-2026"
        config_mod.AUTH_SECRET = "馆长专属口令-2026"
        auth_router_mod.AUTH_SECRET = "馆长专属口令-2026"
        auth_mod.MACHINE_TOKEN = "机器令牌-2026"
        mcp_router_mod.MCP_TOKEN = "智能体令牌-2026"

        req_curator = make_mock_request("/api/library", headers={"Authorization": "Bearer 馆长专属口令-2026"})
        assert auth_mod.is_curator(req_curator) is True

        req_machine = make_mock_request("/api/library", headers={"X-Machine-Token": "机器令牌-2026"})
        assert auth_mod.is_machine(req_machine) is True

        req_login_ok = make_mock_request("/api/auth/login", headers={"X-Forwarded-For": ip})
        req_login_ok.url.scheme = "http"
        login_res = auth_router_mod.auth_login(LoginRequest(secret="馆长专属口令-2026"), req_login_ok, Response())
        assert login_res.ok is True and login_res.role == "admin"
        created_session_token = login_res.token

        req_mcp_ok = make_mock_request(
            "/api/mcp/rpc",
            headers={"Authorization": "Bearer 智能体令牌-2026", "X-Forwarded-For": ip},
        )
        asyncio.run(mcp_router_mod._require_mcp_auth_async(req_mcp_ok))
    finally:
        if created_session_token:
            delete_curator_session(created_session_token)
        if created_pass_id is not None:
            delete_guest_pass(created_pass_id)
        invalidate_auth_session_cache()
        clear_ip_login_failures(ip)
        clear_ip_login_failures(f"mcp:{ip}")
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg_auth
        auth_router_mod.AUTH_SECRET = orig_router_auth
        auth_mod.MACHINE_TOKEN = orig_machine
        mcp_router_mod.MCP_TOKEN = orig_mcp


def test_cors_outermost_auth_status_no_store_and_challenge_clears_cookies():
    """验证 CORSMiddleware 最外层生效、/api/auth/status 带 no-store、以及馆长打开访客认领/PIN 链接会清掉馆长 Cookie。"""
    from fastapi.testclient import TestClient

    import app.main as main_mod
    import app.routers.auth as auth_router_mod

    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg = config_mod.AUTH_SECRET
    orig_router = auth_router_mod.AUTH_SECRET
    unclaimed_id: int | None = None
    claimed_id: int | None = None

    try:
        auth_mod.AUTH_SECRET = "cors-curator-secret"
        config_mod.AUTH_SECRET = "cors-curator-secret"
        auth_router_mod.AUTH_SECRET = "cors-curator-secret"

        client = TestClient(main_mod.app)

        # 1. Verify CORSMiddleware is outermost on main_mod.app (before AuthAndSecurityMiddleware)
        from fastapi.middleware.cors import CORSMiddleware

        assert main_mod.app.user_middleware[0].cls is CORSMiddleware
        assert main_mod.app.user_middleware[1].cls is main_mod.AuthAndSecurityMiddleware

        # When serving built dist/ in production mode (DEV_MODE=False, no CORS_ORIGINS), LAN/localhost cross-origin
        # preflights must be handled by outermost CORSMiddleware (400, not 401) and MUST NOT emit Allow-Origin.
        preflight = client.options(
            "/api/library",
            headers={
                "Origin": "http://192.168.1.10:3000",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization",
            },
        )
        unauth_resp = client.get("/api/library", headers={"Origin": "http://192.168.1.10:3000"})
        assert unauth_resp.status_code == 401
        assert unauth_resp.headers.get("cache-control") == "no-store"
        if config_mod.DEV_MODE or config_mod.CORS_ALLOW_LAN:
            assert preflight.status_code == 200
            assert preflight.headers.get("access-control-allow-origin") == "http://192.168.1.10:3000"
            assert unauth_resp.headers.get("access-control-allow-origin") == "http://192.168.1.10:3000"
        else:
            assert preflight.status_code == 400
            assert "access-control-allow-origin" not in preflight.headers
            assert "access-control-allow-origin" not in unauth_resp.headers

        # 3. GET /api/auth/status carries Cache-Control: no-store
        status_resp = client.get("/api/auth/status")
        assert status_resp.status_code == 200
        assert status_resp.headers.get("cache-control") == "no-store"

        # 4. Curator logs in -> receives HttpOnly curator session cookie + no-store
        login_curator = client.post("/api/auth/login", json={"secret": "cors-curator-secret"})
        assert login_curator.status_code == 200 and login_curator.json()["ok"] is True
        assert login_curator.headers.get("cache-control") == "no-store"
        assert client.cookies.get(auth_mod.COOKIE_NAME, "").startswith("cs_curator_")

        # 5. Curator opens an unclaimed guest pass (?token=...) -> requires_claim clears curator cookie!
        unclaimed = db_mod.create_guest_pass("UnclaimedChallenge", expires_days=7)
        unclaimed_id = unclaimed["id"]
        resp_claim = client.post("/api/auth/login", json={"secret": unclaimed["token"]})
        assert resp_claim.status_code == 200
        claim_body = resp_claim.json()
        assert claim_body["ok"] is False and claim_body["requires_claim"] is True
        set_cookies = resp_claim.headers.get_list("set-cookie")
        assert any(c.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in c for c in set_cookies), set_cookies
        assert any(c.startswith(f"{auth_mod.DEVICE_COOKIE_NAME}=") and "Max-Age=0" in c for c in set_cookies), (
            set_cookies
        )
        # Subsequent request with client cookie jar must NOT retain curator auth
        assert client.get("/api/library").status_code == 401

        # 6. Curator logs in again, then opens a claimed guest pass without PIN -> requires_pin clears curator cookie!
        login_curator_2 = client.post("/api/auth/login", json={"secret": "cors-curator-secret"})
        assert login_curator_2.status_code == 200 and login_curator_2.json()["ok"] is True
        assert client.cookies.get(auth_mod.COOKIE_NAME, "").startswith("cs_curator_")

        claimed = db_mod.create_guest_pass("ClaimedChallenge", expires_days=7, pin="2468")
        claimed_id = claimed["id"]
        resp_pin = client.post("/api/auth/login", json={"secret": claimed["token"]})
        assert resp_pin.status_code == 200
        pin_body = resp_pin.json()
        assert pin_body["ok"] is False and pin_body["requires_pin"] is True
        set_cookies_pin = resp_pin.headers.get_list("set-cookie")
        assert any(c.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in c for c in set_cookies_pin), (
            set_cookies_pin
        )
        assert any(c.startswith(f"{auth_mod.DEVICE_COOKIE_NAME}=") and "Max-Age=0" in c for c in set_cookies_pin), (
            set_cookies_pin
        )
        assert client.get("/api/library").status_code == 401

        # 7. POST /api/auth/logout emits Cache-Control: no-store and Clear-Site-Data: "cache"
        logout_resp = client.post("/api/auth/logout")
        assert logout_resp.status_code == 200
        assert logout_resp.headers.get("cache-control") == "no-store"
        assert logout_resp.headers.get("clear-site-data") == '"cache"'

        # 8. Bypassed /api/auth/*, /api/events/stream, /api/mcp/sse error paths MUST emit Cache-Control: no-store
        #    and /api/events/stream 401 with stale cookie must clear COOKIE_NAME
        bad_login = client.post("/api/auth/login", json={"secret": "definitely-wrong-secret"})
        assert bad_login.status_code == 401
        assert bad_login.headers.get("cache-control") == "no-store"

        bad_logout_all = client.post("/api/auth/logout?all=true")
        assert bad_logout_all.status_code == 401
        assert bad_logout_all.headers.get("cache-control") == "no-store"

        stale_events = client.get(
            "/api/events/stream",
            cookies={auth_mod.COOKIE_NAME: "stale-sse-cookie"},
        )
        assert stale_events.status_code == 401
        assert stale_events.headers.get("cache-control") == "no-store"
        sse_set_cookies = stale_events.headers.get_list("set-cookie")
        assert any(c.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in c for c in sse_set_cookies), (
            sse_set_cookies
        )

        unauth_mcp = client.get("/api/mcp/sse")
        assert unauth_mcp.status_code == 401
        assert unauth_mcp.headers.get("cache-control") == "no-store"
    finally:
        if unclaimed_id is not None:
            db_mod.delete_guest_pass(unclaimed_id)
        if claimed_id is not None:
            db_mod.delete_guest_pass(claimed_id)
        db_mod.delete_all_curator_sessions()
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg
        auth_router_mod.AUTH_SECRET = orig_router


def test_extract_token_whitespace_fallback_and_immutable_cache_headers():
    """验证空白 ?token= 不遮蔽 ?temp_token=，以及 _image_cache_headers 返回独立副本且模板不可变。"""
    from starlette.requests import Request as StarletteRequest

    from app.routers import common as common_mod

    req_ws = StarletteRequest(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/library/jm/1",
            "query_string": b"token=%20%20&temp_token=valid-temp-token-xyz",
            "headers": [],
        }
    )
    assert auth_mod.extract_token(req_ws) == "valid-temp-token-xyz"

    h1 = common_mod._image_cache_headers(hidden_from_guest=False, vary_accept=True)
    h1["X-Injected"] = "mutated"
    h2 = common_mod._image_cache_headers(hidden_from_guest=False, vary_accept=True)
    assert "X-Injected" not in h2
    assert "X-Paper-Room-Direct" not in h2
    assert h1 is not h2

    h_hidden = common_mod._image_cache_headers(hidden_from_guest=True, vary_accept=True)
    assert h_hidden["Cache-Control"] == "private, no-store"
    assert h_hidden["X-Paper-Room-Hidden"] == "1"

    h_direct = common_mod._image_cache_headers(hidden_from_guest=False, vary_accept=True, is_direct=True)
    assert h_direct["X-Paper-Room-Direct"] == "1"
    assert h_direct["Cache-Control"].startswith("private, ")
    try:
        common_mod._IMAGE_CACHE_HEADERS_PUBLIC["X-Bad"] = "1"  # type: ignore[index]
        assert False, "Module-level cache header template must be immutable MappingProxyType"
    except TypeError:
        pass


def test_running_cache_jobs_filters_hidden_comics_for_guests():
    """GET /api/cache/jobs 必须对非馆长过滤 hidden_from_guest 与已删作品任务，避免旁路泄露隐藏书号。"""
    from unittest.mock import patch

    from app.routers import system as system_router

    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg = config_mod.AUTH_SECRET
    fake_jobs = [
        {
            "source": "jm",
            "source_id": "pub-1",
            "chapter_id": None,
            "running": True,
            "done": False,
            "total": 10,
            "prefetched": 3,
            "warnings": [],
            "error": "",
        },
        {
            "source": "jm",
            "source_id": "secret-2",
            "chapter_id": None,
            "running": True,
            "done": False,
            "total": 20,
            "prefetched": 5,
            "warnings": [],
            "error": "",
        },
        {
            "source": "jm",
            "source_id": "deleted-3",
            "chapter_id": None,
            "running": True,
            "done": False,
            "total": 5,
            "prefetched": 1,
            "warnings": [],
            "error": "",
        },
    ]

    def _fake_cover_meta(source: str, source_id: str):
        if source_id == "pub-1":
            return (False, 10, 4)
        if source_id == "secret-2":
            return (True, 20, 4)
        return None

    try:
        auth_mod.AUTH_SECRET = "jobs-curator-secret"
        config_mod.AUTH_SECRET = "jobs-curator-secret"

        req_curator = make_mock_request("/api/cache/jobs", headers={"Authorization": "Bearer jobs-curator-secret"})
        req_guest = make_mock_request("/api/cache/jobs")
        req_guest.state.user_context = ("guest:42", "Guest", "guest")

        with (
            patch.object(system_router, "list_running", return_value=fake_jobs),
            patch.object(system_router.store, "load_cover_meta", side_effect=_fake_cover_meta),
        ):
            curator_jobs = system_router.running_cache_jobs(req_curator)
            guest_jobs = system_router.running_cache_jobs(req_guest)

        assert [j.source_id for j in curator_jobs] == ["pub-1", "secret-2", "deleted-3"]
        assert [j.source_id for j in guest_jobs] == ["pub-1"]
    finally:
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg


def test_auth_status_and_logout_all_rate_limit_and_cookie_cleanup():
    """验证 /api/auth/status 与 /api/auth/logout?all=1 接入 IP 锁与凭据防爆破，匿名查询免计罚，过期 Cookie 自动清理。"""
    from fastapi.testclient import TestClient

    import app.main as main_mod
    import app.routers.auth as auth_router_mod
    from app.abuse import clear_ip_login_failures, is_ip_login_locked

    ip_status = "203.0.113.61"
    ip_logout = "203.0.113.62"
    ip_stale = "203.0.113.63"
    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg = config_mod.AUTH_SECRET
    orig_router = auth_router_mod.AUTH_SECRET
    unclaimed_id: int | None = None

    try:
        auth_mod.AUTH_SECRET = "oracle-guard-secret"
        config_mod.AUTH_SECRET = "oracle-guard-secret"
        auth_router_mod.AUTH_SECRET = "oracle-guard-secret"
        for ip in (ip_status, ip_logout, ip_stale):
            clear_ip_login_failures(ip)

        unclaimed = db_mod.create_guest_pass("EnumGuest", expires_days=7, custom_token="9876")
        unclaimed_id = unclaimed["id"]

        client = TestClient(main_mod.app)

        # 1. Anonymous GET /api/auth/status incurs 0 penalty and stays 200 { authenticated: false }
        for _ in range(15):
            r_anon = client.get("/api/auth/status", headers={"X-Forwarded-For": ip_status})
            assert r_anon.status_code == 200
            assert r_anon.json()["authenticated"] is False
        assert not is_ip_login_locked(ip_status)

        # 2. Stale invalid cookie on unlocked /api/auth/status clears COOKIE_NAME & dedups replay without locking IP
        for _ in range(12):
            r_stale = client.get(
                "/api/auth/status",
                headers={"X-Forwarded-For": ip_stale},
                cookies={auth_mod.COOKIE_NAME: "stale-revoked-cookie"},
            )
            assert r_stale.status_code == 200
            assert r_stale.json()["authenticated"] is False
            set_cookies = r_stale.headers.get_list("set-cookie")
            assert any(c.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in c for c in set_cookies), set_cookies
        assert not is_ip_login_locked(ip_stale)
        # Valid curator credential from same IP still works cleanly
        r_valid_after_stale = client.get(
            "/api/auth/status",
            headers={"X-Forwarded-For": ip_stale, "Authorization": "Bearer oracle-guard-secret"},
        )
        assert r_valid_after_stale.status_code == 200 and r_valid_after_stale.json()["authenticated"] is True

        # 3. 10 distinct wrong tokens on GET /api/auth/status lock IP on 10th (429 + Retry-After: 300)
        statuses = []
        retry_after = None
        for i in range(10):
            r_guess = client.get(
                "/api/auth/status",
                headers={"X-Forwarded-For": ip_status, "Authorization": f"Bearer status-guess-{i}"},
            )
            statuses.append(r_guess.status_code)
            if r_guess.status_code == 429:
                retry_after = r_guess.headers.get("retry-after")
        assert statuses == [200] * 9 + [429], statuses
        assert retry_after == "300"

        # While locked, valid curator secret & valid unclaimed guest pass MUST return 429 (never act as oracle!)
        for cred in ("oracle-guard-secret", "9876"):
            r_locked = client.get(
                "/api/auth/status",
                headers={"X-Forwarded-For": ip_status, "Authorization": f"Bearer {cred}"},
            )
            assert r_locked.status_code == 429
            assert r_locked.headers.get("retry-after") == "300"

        # Anonymous GET /api/auth/status STILL returns 200 { authenticated: false } even if IP is locked
        r_anon_locked = client.get("/api/auth/status", headers={"X-Forwarded-For": ip_status})
        assert r_anon_locked.status_code == 200
        assert r_anon_locked.json()["authenticated"] is False

        # 4. POST /api/auth/logout?all=1 brute-force lockout & no oracle / no session wipe while locked
        sess_tok = db_mod.create_curator_session(client_ip="10.0.0.1", current_secret="oracle-guard-secret")
        logout_statuses = []
        logout_retry = None
        for i in range(10):
            r_lo = client.post(
                "/api/auth/logout?all=1",
                headers={"X-Forwarded-For": ip_logout, "Authorization": f"Bearer logout-guess-{i}"},
            )
            logout_statuses.append(r_lo.status_code)
            if r_lo.status_code == 429:
                logout_retry = r_lo.headers.get("retry-after")
        assert logout_statuses == [401] * 9 + [429], logout_statuses
        assert logout_retry == "300"

        # Locked IP presenting valid curator secret OR anonymous to logout?all=1 gets 429 and preserves sessions
        r_lo_valid = client.post(
            "/api/auth/logout?all=1",
            headers={"X-Forwarded-For": ip_logout, "Authorization": "Bearer oracle-guard-secret"},
        )
        assert r_lo_valid.status_code == 429 and r_lo_valid.headers.get("retry-after") == "300"
        r_lo_anon = client.post("/api/auth/logout?all=1", headers={"X-Forwarded-For": ip_logout})
        assert r_lo_anon.status_code == 429 and r_lo_anon.headers.get("retry-after") == "300"
        assert db_mod.verify_and_touch_curator_session(sess_tok, current_secret="oracle-guard-secret") is True
    finally:
        if unclaimed_id is not None:
            db_mod.delete_guest_pass(unclaimed_id)
        db_mod.delete_all_curator_sessions()
        for ip in (ip_status, ip_logout, ip_stale):
            clear_ip_login_failures(ip)
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg
        auth_router_mod.AUTH_SECRET = orig_router


def test_get_client_ip_proxy_spoofing_protection():
    """验证受信任代理 CIDR 门禁、从右向左剥离 XFF 以及 CF-Connecting-IP 来源校验。"""
    orig_trust_fwd = auth_mod.TRUST_FORWARDED_HEADERS
    orig_trust_cf = auth_mod.TRUST_CLOUDFLARE
    try:
        # 1. Default: TRUST_CLOUDFLARE=False, TRUST_FORWARDED_HEADERS=True
        assert config_mod.TRUST_CLOUDFLARE is False
        auth_mod.TRUST_CLOUDFLARE = False
        auth_mod.TRUST_FORWARDED_HEADERS = True

        # Untrusted direct peer (10.0.0.5 is NOT in default 127.0.0.1,::1,172.16.0.0/12) MUST ignore XFF & CF headers
        req_untrusted_peer = make_mock_request(
            headers={
                "CF-Connecting-IP": "198.51.100.99",
                "X-Forwarded-For": "1.1.1.1, 192.0.2.77",
            }
        )
        req_untrusted_peer.client.host = "10.0.0.5"
        assert auth_mod.get_client_ip(req_untrusted_peer) == "10.0.0.5"

        # Trusted Docker bridge proxy peer (172.18.0.2): ignores CF-Connecting-IP when TRUST_CLOUDFLARE=False, peels XFF
        req_cf_spoof = make_mock_request(headers={"CF-Connecting-IP": "198.51.100.99"})
        req_cf_spoof.client.host = "172.18.0.2"
        assert auth_mod.get_client_ip(req_cf_spoof) == "172.18.0.2"

        req_cf_and_xff = make_mock_request(
            headers={
                "CF-Connecting-IP": "198.51.100.99",
                "X-Forwarded-For": "1.1.1.1, 192.0.2.77, 172.68.10.25",
            }
        )
        req_cf_and_xff.client.host = "172.18.0.2"
        assert auth_mod.get_client_ip(req_cf_and_xff) == "172.68.10.25"

        # Trailing blanks / commas in X-Forwarded-For still pick rightmost non-trusted value
        req_xff_trailing = make_mock_request(headers={"X-Forwarded-For": "1.1.1.1, 192.0.2.88,  , "})
        req_xff_trailing.client.host = "172.18.0.2"
        assert auth_mod.get_client_ip(req_xff_trailing) == "192.0.2.88"

        # Pure comma/whitespace X-Forwarded-For falls back to client.host (never returns "")
        req_xff_empty = make_mock_request(headers={"X-Forwarded-For": " , , "})
        req_xff_empty.client.host = "172.18.0.2"
        assert auth_mod.get_client_ip(req_xff_empty) == "172.18.0.2"

        # 2. Explicit opt-in TRUST_CLOUDFLARE=True honors CF-Connecting-IP when outer hop is a Cloudflare CIDR
        auth_mod.TRUST_CLOUDFLARE = True
        assert auth_mod.get_client_ip(req_cf_and_xff) == "198.51.100.99"

        req_cf_blank = make_mock_request(headers={"CF-Connecting-IP": "   ", "X-Forwarded-For": "1.1.1.1, 192.0.2.44"})
        req_cf_blank.client.host = "172.18.0.2"
        assert auth_mod.get_client_ip(req_cf_blank) == "192.0.2.44"

        # 3. TRUST_FORWARDED_HEADERS=False & TRUST_CLOUDFLARE=False ignores all proxy headers even from trusted peer
        auth_mod.TRUST_CLOUDFLARE = False
        auth_mod.TRUST_FORWARDED_HEADERS = False
        assert auth_mod.get_client_ip(req_cf_and_xff) == "172.18.0.2"
    finally:
        auth_mod.TRUST_FORWARDED_HEADERS = orig_trust_fwd
        auth_mod.TRUST_CLOUDFLARE = orig_trust_cf


def test_production_cors_and_cookie_csrf_protection():
    """验证生产 CORS 收紧（默认关闭 LAN 正则，支持显式 CORS_ORIGINS）与 Cookie 写请求 CSRF 防护（含 logout）。"""
    from fastapi import FastAPI
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.testclient import TestClient

    import app.main as main_mod
    import app.routers.auth as auth_router_mod

    # 1. Pure config resolution for CORS
    assert config_mod.get_cors_settings(dev_mode=False, cors_origins=(), allow_lan=False) == ([], None)
    assert config_mod.get_cors_settings(
        dev_mode=False,
        cors_origins=("https://reader.example.com/", "https://reader.example.com"),
        allow_lan=False,
    ) == (["https://reader.example.com"], None)
    dev_origins, dev_regex = config_mod.get_cors_settings(dev_mode=True, cors_origins=(), allow_lan=False)
    assert "http://localhost:5173" in dev_origins and dev_regex == config_mod.DEV_LAN_ORIGIN_REGEX
    optin_origins, optin_regex = config_mod.get_cors_settings(dev_mode=False, cors_origins=(), allow_lan=True)
    assert "http://localhost:5173" in optin_origins and optin_regex == config_mod.DEV_LAN_ORIGIN_REGEX

    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg = config_mod.AUTH_SECRET
    orig_router = auth_router_mod.AUTH_SECRET
    orig_cors = auth_mod.CORS_ORIGINS
    orig_dev = auth_mod.DEV_MODE
    orig_lan = auth_mod.CORS_ALLOW_LAN
    orig_trust = auth_mod.TRUST_FORWARDED_HEADERS
    guest_id: int | None = None

    try:
        auth_mod.AUTH_SECRET = "csrf-curator-secret"
        config_mod.AUTH_SECRET = "csrf-curator-secret"
        auth_router_mod.AUTH_SECRET = "csrf-curator-secret"
        auth_mod.CORS_ORIGINS = ()
        auth_mod.DEV_MODE = False
        auth_mod.CORS_ALLOW_LAN = False
        auth_mod.TRUST_FORWARDED_HEADERS = True

        # 2. Explicit CORS_ORIGINS app with outermost CORSMiddleware + AuthAndSecurityMiddleware
        cors_app = FastAPI()

        @cors_app.get("/api/library")
        def _dummy_lib():
            return {"ok": True}

        @cors_app.post("/api/library/import")
        def _dummy_import():
            return {"ok": True}

        allow_origins, allow_regex = config_mod.get_cors_settings(
            dev_mode=False,
            cors_origins=("https://allowed.example",),
            allow_lan=False,
        )
        cors_app.add_middleware(main_mod.AuthAndSecurityMiddleware)
        cors_app.add_middleware(
            CORSMiddleware,
            allow_origins=allow_origins,
            allow_origin_regex=allow_regex,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )
        cors_client = TestClient(cors_app)

        # Allowed explicit origin passes preflight & gets ACAO on 401
        r_pre_ok = cors_client.options(
            "/api/library",
            headers={
                "Origin": "https://allowed.example",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization",
            },
        )
        assert r_pre_ok.status_code == 200
        assert r_pre_ok.headers.get("access-control-allow-origin") == "https://allowed.example"
        assert r_pre_ok.headers.get("access-control-allow-credentials") == "true"

        r_401_ok = cors_client.get("/api/library", headers={"Origin": "https://allowed.example"})
        assert r_401_ok.status_code == 401
        assert r_401_ok.headers.get("access-control-allow-origin") == "https://allowed.example"
        assert r_401_ok.headers.get("cache-control") == "no-store"

        # Unlisted LAN/localhost origins get NO ACAO in production mode
        for bad_origin in ("http://192.168.1.10:3000", "http://localhost:3000", "http://localhost:5173"):
            r_pre_bad = cors_client.options(
                "/api/library",
                headers={"Origin": bad_origin, "Access-Control-Request-Method": "GET"},
            )
            assert r_pre_bad.status_code == 400
            assert "access-control-allow-origin" not in r_pre_bad.headers

        # 3. Cookie write CSRF checks across middleware-protected writes
        sess_tok = db_mod.create_curator_session(client_ip="127.0.0.1", current_secret="csrf-curator-secret")

        async def _csrf_cases():
            # Cross-site / same-site Sec-Fetch-Site blocked (403)
            for sfs in ("cross-site", "same-site"):
                r = await run_auth_middleware(
                    "/api/library/import",
                    method="POST",
                    headers={"Host": "192.168.1.10:8000", "Sec-Fetch-Site": sfs},
                    cookies={auth_mod.COOKIE_NAME: sess_tok},
                )
                assert r["status_code"] == 403 and not r["downstream_called"], (sfs, r["status_code"])

            # Mismatched Origin (different port, cross-subdomain, null, prepended XFH) blocked (403)
            for hdrs in (
                {"Host": "192.168.1.10:8000", "Origin": "http://192.168.1.10:3000"},
                {
                    "Host": "127.0.0.1:8000",
                    "X-Forwarded-Host": "comic.example.com",
                    "Origin": "https://other.example.com",
                },
                {
                    "Host": "127.0.0.1:8000",
                    "X-Forwarded-Host": "evil.example, comic.example.com",
                    "Origin": "https://evil.example",
                },
                {"Host": "comic.example.com", "Origin": "null"},
            ):
                r = await run_auth_middleware(
                    "/api/library/import",
                    method="POST",
                    headers=hdrs,
                    cookies={auth_mod.COOKIE_NAME: sess_tok},
                )
                assert r["status_code"] == 403 and not r["downstream_called"], (hdrs, r["status_code"])

            # Untrusted X-Forwarded-Host when TRUST_FORWARDED_HEADERS=False blocked (403)
            auth_mod.TRUST_FORWARDED_HEADERS = False
            r_untrusted_xfh = await run_auth_middleware(
                "/api/library/import",
                method="POST",
                headers={
                    "Host": "internal:8000",
                    "X-Forwarded-Host": "evil.example",
                    "Origin": "https://evil.example",
                },
                cookies={auth_mod.COOKIE_NAME: sess_tok},
            )
            assert r_untrusted_xfh["status_code"] == 403
            auth_mod.TRUST_FORWARDED_HEADERS = True

            # Same-origin Host / rightmost X-Forwarded-Host / IPv6 / default port allowed (200)
            for hdrs in (
                {"Host": "192.168.1.10:8000", "Sec-Fetch-Site": "same-origin", "Origin": "http://192.168.1.10:8000"},
                {
                    "Host": "127.0.0.1:8000",
                    "X-Forwarded-Host": "spoof.example, comic.example.com:443",
                    "Sec-Fetch-Site": "same-origin",
                    "Origin": "https://comic.example.com",
                },
                {"Host": "[::1]:8000", "Sec-Fetch-Site": "same-origin", "Origin": "http://[::1]:8000"},
                # Non-browser client omitting both Sec-Fetch-Site and Origin
                {"Host": "192.168.1.10:8000"},
            ):
                r_ok = await run_auth_middleware(
                    "/api/library/import",
                    method="POST",
                    headers=hdrs,
                    cookies={auth_mod.COOKIE_NAME: sess_tok},
                )
                assert r_ok["status_code"] == 200 and r_ok["downstream_called"], (hdrs, r_ok["status_code"])

            # Explicit Authorization header bypasses cookie-only CSRF check (Chrome extension / API client)
            r_hdr = await run_auth_middleware(
                "/api/library/import",
                method="POST",
                headers={
                    "Host": "192.168.1.10:8000",
                    "Authorization": f"Bearer {sess_tok}",
                    "Sec-Fetch-Site": "cross-site",
                    "Origin": "chrome-extension://abcdefghijklmnop",
                },
                cookies={auth_mod.COOKIE_NAME: sess_tok},
            )
            assert r_hdr["status_code"] == 200 and r_hdr["downstream_called"]

            # Explicit CORS_ORIGINS allows matching Origin even with browser Sec-Fetch-Site: cross-site / same-site
            auth_mod.CORS_ORIGINS = ("https://allowed.example",)
            for sfs in ("", "cross-site", "same-site"):
                hdrs = {"Host": "api.example", "Origin": "https://allowed.example"}
                if sfs:
                    hdrs["Sec-Fetch-Site"] = sfs
                r_cors_ok = await run_auth_middleware(
                    "/api/library/import",
                    method="POST",
                    headers=hdrs,
                    cookies={auth_mod.COOKIE_NAME: sess_tok},
                )
                assert r_cors_ok["status_code"] == 200 and r_cors_ok["downstream_called"], (
                    sfs,
                    r_cors_ok["status_code"],
                )
            # Unlisted origin with cross-site Sec-Fetch-Site stays blocked (403) even when CORS_ORIGINS is non-empty
            r_cors_unlisted = await run_auth_middleware(
                "/api/library/import",
                method="POST",
                headers={
                    "Host": "api.example",
                    "Sec-Fetch-Site": "cross-site",
                    "Origin": "https://evil.example",
                },
                cookies={auth_mod.COOKIE_NAME: sess_tok},
            )
            assert r_cors_unlisted["status_code"] == 403 and not r_cors_unlisted["downstream_called"]
            auth_mod.CORS_ORIGINS = ()

            # Dev mode allows Vite proxy (same-origin) AND direct LAN cross-port (same-site), while still blocking evil Origin
            auth_mod.DEV_MODE = True
            for hdrs in (
                {
                    "Host": "127.0.0.1:8000",
                    "Sec-Fetch-Site": "same-origin",
                    "Origin": "https://127.0.0.1:5173",
                },
                {
                    "Host": "192.168.1.10:8000",
                    "Sec-Fetch-Site": "same-site",
                    "Origin": "http://192.168.1.10:5173",
                },
            ):
                r_dev_ok = await run_auth_middleware(
                    "/api/library/import",
                    method="POST",
                    headers=hdrs,
                    cookies={auth_mod.COOKIE_NAME: sess_tok},
                )
                assert r_dev_ok["status_code"] == 200 and r_dev_ok["downstream_called"], (hdrs, r_dev_ok["status_code"])
            r_dev_evil = await run_auth_middleware(
                "/api/library/import",
                method="POST",
                headers={
                    "Host": "127.0.0.1:8000",
                    "Sec-Fetch-Site": "cross-site",
                    "Origin": "https://evil.example",
                },
                cookies={auth_mod.COOKIE_NAME: sess_tok},
            )
            assert r_dev_evil["status_code"] == 403 and not r_dev_evil["downstream_called"]
            auth_mod.DEV_MODE = False

            # Guest device-cookie PATCH /favorite & PUT /progress also protected by CSRF
            gp = db_mod.create_guest_pass("CsrfGuest", expires_days=7)
            nonlocal guest_id
            guest_id = gp["id"]
            dev = db_mod.register_guest_device(gp["id"], user_agent="CsrfDev")
            r_guest_csrf = await run_auth_middleware(
                "/api/library/jm/1/favorite",
                method="PATCH",
                headers={
                    "Host": "comic.example.com",
                    "Sec-Fetch-Site": "same-site",
                    "Origin": "https://other.example.com",
                },
                cookies={auth_mod.DEVICE_COOKIE_NAME: dev["device_token"]},
            )
            assert r_guest_csrf["status_code"] == 403 and not r_guest_csrf["downstream_called"]

        asyncio.run(_csrf_cases())

        # 4. Bypassed POST /api/auth/logout and POST /api/auth/logout?all=1 also enforce Cookie CSRF!
        main_client = TestClient(main_mod.app)
        r_lo_csrf = main_client.post(
            "/api/auth/logout?all=1",
            headers={
                "Host": "comic.example.com",
                "Sec-Fetch-Site": "same-site",
                "Origin": "https://other.example.com",
            },
            cookies={auth_mod.COOKIE_NAME: sess_tok},
        )
        assert r_lo_csrf.status_code == 403
        assert r_lo_csrf.headers.get("cache-control") == "no-store"
        # Curator session MUST still be intact after blocked CSRF logout!
        assert db_mod.verify_and_touch_curator_session(sess_tok, current_secret="csrf-curator-secret") is True

        r_lo_single_csrf = main_client.post(
            "/api/auth/logout",
            headers={"Host": "192.168.1.10:8000", "Origin": "http://192.168.1.10:3000"},
            cookies={auth_mod.COOKIE_NAME: sess_tok},
        )
        assert r_lo_single_csrf.status_code == 403
        assert db_mod.verify_and_touch_curator_session(sess_tok, current_secret="csrf-curator-secret") is True

        # Same-origin cookie logout succeeds and revokes session
        r_lo_ok = main_client.post(
            "/api/auth/logout",
            headers={
                "Host": "comic.example.com",
                "Sec-Fetch-Site": "same-origin",
                "Origin": "https://comic.example.com",
            },
            cookies={auth_mod.COOKIE_NAME: sess_tok},
        )
        assert r_lo_ok.status_code == 200
        assert db_mod.verify_and_touch_curator_session(sess_tok, current_secret="csrf-curator-secret") is False
    finally:
        if guest_id is not None:
            db_mod.delete_guest_pass(guest_id)
        db_mod.delete_all_curator_sessions()
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg
        auth_router_mod.AUTH_SECRET = orig_router
        auth_mod.CORS_ORIGINS = orig_cors
        auth_mod.DEV_MODE = orig_dev
        auth_mod.CORS_ALLOW_LAN = orig_lan
        auth_mod.TRUST_FORWARDED_HEADERS = orig_trust


if __name__ == "__main__":
    test_auth_logic()
    test_hotlink_protection()
    test_guest_visibility_and_discovery_auth()
    test_auth_and_security_middleware()
    test_rest_credential_bruteforce_lockout()
    test_same_bad_credential_counted_once()
    test_unauthorized_clears_stale_cookie()
    test_quiet_access_log_filter()
    test_access_log_redacts_query_credentials()
    test_stepped_covers()
    test_custom_cookie_names()
    test_is_request_secure_trust_forwarded_headers()
    test_machine_token_permission_boundaries()
    test_auth_session_memory_cache_hits_and_immediate_invalidation()
    test_auth_session_cache_generation_blocks_stale_repopulation_on_concurrent_revoke()
    test_non_ascii_secret_and_token_comparison()
    test_cors_outermost_auth_status_no_store_and_challenge_clears_cookies()
    test_extract_token_whitespace_fallback_and_immutable_cache_headers()
    test_running_cache_jobs_filters_hidden_comics_for_guests()
    test_auth_status_and_logout_all_rate_limit_and_cookie_cleanup()
    test_get_client_ip_proxy_spoofing_protection()
    test_production_cors_and_cookie_csrf_protection()
    print("All backend auth, middleware & hotlink protection tests passed!")
