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

    # 3. Referer from localhost dev -> allowed
    req_dev_ref = make_mock_request(
        "/api/library/jm/1/covers/1/file",
        headers={
            "Sec-Fetch-Site": "same-origin",
            "Referer": "http://localhost:5173/comic/jm/1",
            "Host": "localhost:8000",
        },
    )
    # Should not raise
    auth_mod.check_hotlink_protection(req_dev_ref)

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
    from unittest.mock import AsyncMock

    from app.main import auth_and_security_middleware

    # Ensure guest-key-999 exists in test DB with an active device session
    mid_pass = db_mod.get_guest_pass_by_token("guest-key-999")
    if not mid_pass:
        mid_pass = db_mod.create_guest_pass("MidGuest", expires_days=30, custom_token="guest-key-999")
    mid_dev = db_mod.register_guest_device(mid_pass["id"], user_agent="MidDevice")
    mid_dev_token = mid_dev["device_token"]

    async def run_cases():
        # 中间件会往经过它的响应上补缓存头，所以 mock 必须交还真 Response 对象：
        # 用字符串当响应测不到这段行为，而且每个用例都要换一个新对象，
        # 否则上一个用例写进去的 no-store 会让下一个用例误判"头本来就有"
        def ok_response(**headers):
            return Response(content=b"{}", headers=headers or None)

        # Case 1: Open access (no secret configured)
        auth_mod.AUTH_SECRET = ""
        call_next = AsyncMock(return_value=ok_response())

        req_post = make_mock_request("/api/library/import")
        req_post.method = "POST"
        res = await auth_and_security_middleware(req_post, call_next)
        assert res is not None, "Open access should allow POST /api/library/import"

        # Case 2: Protected mode (Curator + Guest Pass)
        auth_mod.AUTH_SECRET = "curator-key-888"

        # 2a. Unauthenticated POST -> 401
        call_next.reset_mock()
        req_unauth_post = make_mock_request("/api/library/import")
        req_unauth_post.method = "POST"
        res_401 = await auth_and_security_middleware(req_unauth_post, call_next)
        assert getattr(res_401, "status_code", None) == 401

        # 2b. Guest attempting POST /api/library/import -> 403
        call_next.reset_mock()
        req_guest_post = make_mock_request(
            "/api/library/import",
            headers={"X-Device-Token": mid_dev_token},
        )
        req_guest_post.method = "POST"
        res_403 = await auth_and_security_middleware(req_guest_post, call_next)
        assert getattr(res_403, "status_code", None) == 403

        # 2c. Curator POST /api/library/import -> OK
        call_next.reset_mock()
        passthrough = ok_response()
        call_next.return_value = passthrough
        req_curator_post = make_mock_request(
            "/api/library/import",
            headers={"Authorization": "Bearer curator-key-888"},
        )
        req_curator_post.method = "POST"
        res_ok = await auth_and_security_middleware(req_curator_post, call_next)
        assert res_ok is passthrough

        # 2d. Guest GET /api/library -> OK
        call_next.reset_mock()
        passthrough = ok_response()
        call_next.return_value = passthrough
        req_guest_get = make_mock_request(
            "/api/library",
            headers={"X-Device-Token": mid_dev_token},
        )
        req_guest_get.method = "GET"
        res_get_ok = await auth_and_security_middleware(req_guest_get, call_next)
        assert res_get_ok is passthrough
        # 内容随身份而变的 /api 响应必须不可被共享缓存复用（书架带喜欢/进度，台词检索带个性化排序）
        assert passthrough.headers["cache-control"] == "no-store", "已过鉴权的 /api 响应没补 no-store"

        # 2e. Image search POST is allowed for guest
        call_next.reset_mock()
        passthrough = ok_response()
        call_next.return_value = passthrough
        req_img_search = make_mock_request(
            "/api/search/image",
            headers={"X-Device-Token": mid_dev_token},
        )
        req_img_search.method = "POST"
        res_search_ok = await auth_and_security_middleware(req_img_search, call_next)
        assert res_search_ok is passthrough

        # 2e'. 处理器自己写过的缓存头一律不覆盖（封面/画页靠 private,max-age 才不用每页重拉）
        call_next.reset_mock()
        cached = ok_response(**{"Cache-Control": "private, max-age=3600"})
        call_next.return_value = cached
        req_cover = make_mock_request(
            "/api/library/jm/1/pages/1/file",
            headers={"Authorization": "Bearer curator-key-888"},
        )
        req_cover.method = "GET"
        res_cached = await auth_and_security_middleware(req_cover, call_next)
        assert res_cached is cached
        assert res_cached.headers["cache-control"] == "private, max-age=3600", "中间件覆盖了处理器的缓存策略"

        # 2f. Public endpoints bypass auth
        for pub_path in ("/api/auth/status", "/api/health", "/api/auth/login", "/api/auth/claim", "/api/auth/logout"):
            call_next.reset_mock()
            call_next.return_value = ok_response()
            req_pub = make_mock_request(pub_path)
            req_pub.method = "POST" if "login" in pub_path or "claim" in pub_path or "logout" in pub_path else "GET"
            res_pub = await auth_and_security_middleware(req_pub, call_next)
            assert res_pub is not None, f"Endpoint {pub_path} should bypass middleware"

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
            call_next.reset_mock()
            req_img_cross = make_mock_request(
                img_ext_path,
                headers={
                    "Authorization": "Bearer guest-key-999",
                    "Sec-Fetch-Site": "cross-site",
                },
            )
            req_img_cross.method = "GET"
            res_cross = await auth_and_security_middleware(req_img_cross, call_next)
            assert getattr(res_cross, "status_code", None) == 403, (
                f"Cross-site access to {img_ext_path} should be blocked (403)"
            )

        # 2h. 访客翻页限速同样不得被任意后缀绕过
        from unittest.mock import patch

        with (
            patch("app.main.get_user_context", return_value=("guest:1", "MidGuest", "guest")),
            patch("app.main.check_guest_rate_limit", return_value=False) as rate_limit,
        ):
            for limited_path in (
                "/api/library/jm/1/pages/1/file",
                "/api/library/jm/1/pages/1/file.avif",
                "/api/library/jm/1/pages/1/file.webp.x",
                "/api/library/jm/1/pages/1/thumbnail.gif",
            ):
                call_next.reset_mock()
                rate_limit.reset_mock()
                req_limited = make_mock_request(limited_path)
                req_limited.method = "GET"
                res_limited = await auth_and_security_middleware(req_limited, call_next)
                assert getattr(res_limited, "status_code", None) == 429, (
                    f"Guest rate limit must apply to {limited_path}"
                )
                rate_limit.assert_called_once_with(1)
                call_next.assert_not_called()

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
    from unittest.mock import AsyncMock

    from app.abuse import clear_ip_login_failures
    from app.main import auth_and_security_middleware

    ip = "203.0.113.7"
    auth_mod.AUTH_SECRET = "curator-key-888"
    clear_ip_login_failures(ip)

    guest = db_mod.create_guest_pass("LockGuest", expires_days=30, custom_token="lock-guest-token")
    dev = db_mod.register_guest_device(guest["id"], user_agent="LockDevice")

    def req(**headers):
        r = make_mock_request("/api/library", headers={"CF-Connecting-IP": ip, **headers})
        r.method = "GET"
        return r

    async def run_cases():
        call_next = AsyncMock(side_effect=lambda _r: Response(content=b"{}"))

        # 真凭据（访客证 + 设备、馆长口令）不计失败
        for _ in range(12):
            ok = await auth_and_security_middleware(
                req(Authorization="Bearer lock-guest-token", **{"X-Device-Token": dev["device_token"]}), call_next
            )
            assert ok.status_code == 200
        assert (
            await auth_and_security_middleware(req(Authorization="Bearer curator-key-888"), call_next)
        ).status_code == 200

        # 持有访客设备会话的人拿 token 猜馆长口令：身份仍是访客，但这次猜测要记账
        guessing_guest = req(Authorization="Bearer guess-0", **{"X-Device-Token": dev["device_token"]})
        assert (await auth_and_security_middleware(guessing_guest, call_next)).status_code == 200
        assert guessing_guest.state.bad_credential is True

        statuses = []
        for i in range(1, 12):
            res = await auth_and_security_middleware(req(Authorization=f"Bearer guess-{i}"), call_next)
            statuses.append(res.status_code)
        assert statuses[:8] == [401] * 8 and statuses[-1] == 429, f"错误口令没有计入 IP 锁: {statuses}"

        # 锁期内连正确口令也回 429，否则锁住的 IP 还能继续试
        locked = await auth_and_security_middleware(req(Authorization="Bearer curator-key-888"), call_next)
        assert locked.status_code == 429
        assert locked.headers.get("retry-after") == "300"

    try:
        asyncio.run(run_cases())
    finally:
        clear_ip_login_failures(ip)


def test_same_bad_credential_counted_once():
    """改口令后旧 Cookie 随每个请求重放：同一个错误凭据窗口内只计一次，不能把馆长自己锁在门外。"""
    from unittest.mock import AsyncMock

    from app.abuse import clear_ip_login_failures
    from app.main import auth_and_security_middleware

    ip = "203.0.113.9"
    auth_mod.AUTH_SECRET = "curator-key-888"
    clear_ip_login_failures(ip)

    def req(cookies=None, bearer=""):
        headers = {"CF-Connecting-IP": ip, **({"Authorization": f"Bearer {bearer}"} if bearer else {})}
        r = make_mock_request("/api/library", headers=headers, cookies=cookies)
        r.method = "GET"
        r.url.scheme = "http"
        return r

    async def run_cases():
        call_next = AsyncMock(side_effect=lambda _r: Response(content=b"{}"))
        statuses = [
            (
                await auth_and_security_middleware(req(cookies={auth_mod.COOKIE_NAME: "old-secret"}), call_next)
            ).status_code
            for _ in range(12)
        ]
        assert statuses == [401] * 12, f"同一个旧 Cookie 被逐次计数，锁住了本 IP: {statuses}"
        fresh = await auth_and_security_middleware(req(bearer="curator-key-888"), call_next)
        assert fresh.status_code == 200, "旧 Cookie 重放之后，新口令进不来"

    try:
        asyncio.run(run_cases())
    finally:
        clear_ip_login_failures(ip)


def test_unauthorized_clears_stale_cookie():
    """401 时清掉失效的登录 Cookie，免得浏览器带着它把每张画页都算成一次失败。"""
    from unittest.mock import AsyncMock

    from app.abuse import clear_ip_login_failures
    from app.main import auth_and_security_middleware

    auth_mod.AUTH_SECRET = "curator-key-888"
    r = make_mock_request(
        "/api/library",
        headers={"CF-Connecting-IP": "203.0.113.8"},
        cookies={auth_mod.COOKIE_NAME: "old-secret"},
    )
    r.method = "GET"
    r.url.scheme = "http"
    try:
        res = asyncio.run(auth_and_security_middleware(r, AsyncMock()))
        assert res.status_code == 401
        cleared = [v.decode("latin-1") for k, v in res.raw_headers if k == b"set-cookie"]
        assert any(c.startswith(f"{auth_mod.COOKIE_NAME}=") and "Max-Age=0" in c for c in cleared), cleared
    finally:
        clear_ip_login_failures("203.0.113.8")


def test_is_request_secure_trust_forwarded_headers():
    """验证 is_request_secure 在开启/关闭 TRUST_FORWARDED_HEADERS 时的行为。"""
    # 1. 开启信任代理（生产默认）：支持 Cloudflare / 反代注入的 https 协议头
    auth_mod.TRUST_FORWARDED_HEADERS = True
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
    assert auth_mod.is_request_secure(req_cf) is True

    req_plain = make_mock_request()
    req_plain.url.scheme = "http"
    assert auth_mod.is_request_secure(req_plain) is False

    # 2. 关闭信任代理（未配反代环境）：忽略客户端伪造的转发协议头，仅认物理连接
    auth_mod.TRUST_FORWARDED_HEADERS = False
    assert auth_mod.is_request_secure(req_https_url) is True
    assert auth_mod.is_request_secure(req_proto) is False
    assert auth_mod.is_request_secure(req_scheme) is False
    assert auth_mod.is_request_secure(req_cf) is False

    # 还原配置
    auth_mod.TRUST_FORWARDED_HEADERS = True


def test_machine_token_permission_boundaries():
    """验证机器密钥 (MACHINE_TOKEN) 的严格权限收敛：仅放行创建/上传/同步，阻断全目录导入与删除。"""
    from unittest.mock import AsyncMock

    from app.main import auth_and_security_middleware

    auth_mod.AUTH_SECRET = "curator-key-999"
    config_mod.AUTH_SECRET = "curator-key-999"
    auth_mod.MACHINE_TOKEN = "machine-token-abc"
    config_mod.MACHINE_TOKEN = "machine-token-abc"

    try:
        call_next = AsyncMock()

        # 1. 允许：创建本地漫画
        r_create = make_mock_request(
            "/api/library/local/create",
            headers={"X-Machine-Token": "machine-token-abc"},
        )
        r_create.method = "POST"
        asyncio.run(auth_and_security_middleware(r_create, call_next))
        assert call_next.called

        # 2. 允许：上传画页
        call_next.reset_mock()
        r_upload = make_mock_request(
            "/api/library/local/c1/upload-pages",
            headers={"X-Machine-Token": "machine-token-abc"},
        )
        r_upload.method = "POST"
        asyncio.run(auth_and_security_middleware(r_upload, call_next))
        assert call_next.called

        # 3. 拒绝：禁止机器密钥直接触发整目录导入 (import-path)
        call_next.reset_mock()
        r_import = make_mock_request(
            "/api/library/local/import-path",
            headers={"X-Machine-Token": "machine-token-abc"},
        )
        r_import.method = "POST"
        res_import = asyncio.run(auth_and_security_middleware(r_import, call_next))
        assert res_import.status_code == 403
        assert "仅限执行作品创作入库与画页上传" in res_import.body.decode("utf-8")
        assert not call_next.called

        # 4. 拒绝：禁止机器密钥执行删除
        call_next.reset_mock()
        r_del = make_mock_request(
            "/api/library/local/c1",
            headers={"X-Machine-Token": "machine-token-abc"},
        )
        r_del.method = "DELETE"
        res_del = asyncio.run(auth_and_security_middleware(r_del, call_next))
        assert res_del.status_code == 403
        assert not call_next.called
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
            headers={"Content-Type": "application/json", "CF-Connecting-IP": ip},
        )
        assert surrogate_resp.status_code == 401, f"Expected 401 for lone surrogate, got {surrogate_resp.status_code}"
        clear_ip_login_failures(ip)

        req_bad = make_mock_request(
            "/api/library",
            headers={"Authorization": "Bearer 错了的中文口令", "X-Machine-Token": "机器🔑", "CF-Connecting-IP": ip},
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
                "CF-Connecting-IP": ip,
            },
        )
        assert auth_mod.is_guest(req_dev_non_ascii) is True
        assert getattr(req_dev_non_ascii.state, "bad_credential", False) is True

        req_login = make_mock_request("/api/auth/login", headers={"CF-Connecting-IP": ip})
        req_login.url.scheme = "http"
        try:
            auth_router_mod.auth_login(LoginRequest(secret="中文错误口令"), req_login, Response())
            assert False, "Expected 401 for wrong non-ASCII secret"
        except HTTPException as exc:
            assert exc.status_code == 401

        req_mcp_bad = make_mock_request(
            "/api/mcp/rpc",
            headers={"Authorization": "Bearer 中文错误令牌", "CF-Connecting-IP": ip},
        )
        try:
            mcp_router_mod._require_mcp_auth(req_mcp_bad)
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

        req_login_ok = make_mock_request("/api/auth/login", headers={"CF-Connecting-IP": ip})
        req_login_ok.url.scheme = "http"
        login_res = auth_router_mod.auth_login(LoginRequest(secret="馆长专属口令-2026"), req_login_ok, Response())
        assert login_res.ok is True and login_res.role == "admin"
        created_session_token = login_res.token

        req_mcp_ok = make_mock_request(
            "/api/mcp/rpc",
            headers={"Authorization": "Bearer 智能体令牌-2026", "CF-Connecting-IP": ip},
        )
        mcp_router_mod._require_mcp_auth(req_mcp_ok)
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
    print("All backend auth, middleware & hotlink protection tests passed!")
