import tempfile
import time
from pathlib import Path

from starlette.exceptions import HTTPException

import app.db as db_mod


def test_db_and_passes_crud():
    temp_dir = tempfile.mkdtemp()
    temp_db = Path(temp_dir) / "test_passes.db"
    db_mod.init_db(temp_db)

    # 1. Create pass
    p1 = db_mod.create_guest_pass("Alice", expires_days=7)
    assert p1["id"] is not None
    assert p1["username"] == "Alice"
    assert p1["is_active"] is True
    assert p1["is_expired"] is False
    assert len(p1["token"]) == 32

    # 2. Get by token
    p1_found = db_mod.get_guest_pass_by_token(p1["token"])
    assert p1_found is not None
    assert p1_found["id"] == p1["id"]

    # 3. Update / Renew pass
    p1_renewed = db_mod.update_guest_pass(p1["id"], extend_days=30)
    assert p1_renewed is not None
    assert p1_renewed["expires_at"] > p1["expires_at"]

    # 4. Reset token
    p1_reset = db_mod.update_guest_pass(p1["id"], reset_token=True)
    assert p1_reset is not None
    assert p1_reset["token"] != p1["token"]
    assert db_mod.get_guest_pass_by_token(p1["token"]) is None
    assert db_mod.get_guest_pass_by_token(p1_reset["token"]) is not None

    # 5. Disable pass
    p1_dis = db_mod.update_guest_pass(p1["id"], is_active=False)
    assert p1_dis is not None
    assert p1_dis["is_active"] is False

    # 6. Reading progress upsert
    db_mod.set_user_progress("guest:1", "local", "demo1", last_page=5, total_pages=20)
    prog = db_mod.get_user_progress("guest:1", "local", "demo1")
    assert prog is not None
    assert prog["last_page"] == 5
    assert prog["total_pages"] == 20

    db_mod.set_user_progress("guest:1", "local", "demo1", last_page=12)
    prog2 = db_mod.get_user_progress("guest:1", "local", "demo1")
    assert prog2 is not None
    assert prog2["last_page"] == 12
    assert prog2["total_pages"] == 20

    # 7. Delete pass
    assert db_mod.delete_guest_pass(p1["id"]) is True
    assert db_mod.get_guest_pass_by_id(p1["id"]) is None

    # 8. Token conflict handling
    db_mod.create_guest_pass("Bob", custom_token="unique_token_xyz", max_devices=2)
    try:
        db_mod.create_guest_pass("Charlie", custom_token="unique_token_xyz")
        assert False, "Should raise ValueError for duplicate token"
    except ValueError as exc:
        assert "存在" in str(exc)

    # 9. Device slots & activation states lifecycle
    bob_pass = db_mod.get_guest_pass_by_token("unique_token_xyz")
    assert bob_pass is not None
    assert bob_pass["activation_status"] == "pending"  # 0 devices = pending
    assert bob_pass["device_count"] == 0

    # Register Device 1 (iPhone)
    d1 = db_mod.register_guest_device(
        bob_pass["id"],
        user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
        ip="192.168.1.100",
    )
    assert d1["device_name"] == "iPhone · Safari"
    bob_pass = db_mod.get_guest_pass_by_id(bob_pass["id"])
    assert bob_pass["activation_status"] == "active"  # 1 of 2 devices
    assert bob_pass["device_count"] == 1

    time.sleep(0.01)

    # Register Device 2 (Windows Chrome)
    d2 = db_mod.register_guest_device(
        bob_pass["id"],
        user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        ip="10.0.0.50",
    )
    assert d2["device_name"] == "Windows · Chrome"
    bob_pass = db_mod.get_guest_pass_by_id(bob_pass["id"])
    assert bob_pass["activation_status"] == "full"  # 2 of 2 devices (quota reached)
    assert bob_pass["device_count"] == 2

    time.sleep(0.01)

    # 10. LRU Eviction: Register Device 3 (MacBook Safari), d1 should be evicted automatically
    d3 = db_mod.register_guest_device(
        bob_pass["id"],
        user_agent="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
        ip="172.16.0.1",
    )
    assert d3["device_name"] == "macOS · Safari"
    bob_pass = db_mod.get_guest_pass_by_id(bob_pass["id"])
    assert bob_pass["device_count"] == 2  # Still 2
    assert bob_pass["activation_status"] == "full"

    # d1 should be gone from DB
    assert db_mod.get_device_by_token(d1["device_token"]) is None
    # d2 and d3 should still exist
    assert db_mod.get_device_by_token(d2["device_token"]) is not None
    assert db_mod.get_device_by_token(d3["device_token"]) is not None

    # 11. Delete single device (curator kicks d2)
    assert db_mod.delete_guest_device(d2["id"], pass_id=bob_pass["id"]) is True
    bob_pass = db_mod.get_guest_pass_by_id(bob_pass["id"])
    assert bob_pass["device_count"] == 1
    assert bob_pass["activation_status"] == "active"

    # 12. Reset token invalidates all devices
    bob_reset = db_mod.update_guest_pass(bob_pass["id"], reset_token=True)
    assert bob_reset is not None
    assert bob_reset["device_count"] == 0
    assert bob_reset["activation_status"] == "pending"
    assert db_mod.get_device_by_token(d3["device_token"]) is None

    # 13. Delete pass cleans up devices, favorites and reading progress
    guest_uid = f"guest:{bob_pass['id']}"
    db_mod.set_user_favorite(guest_uid, "jm", "12345", favorite=True)
    db_mod.set_user_progress(guest_uid, "jm", "12345", 5, 20)
    assert len(db_mod.get_user_favorites(guest_uid)) == 1
    assert db_mod.get_user_progress(guest_uid, "jm", "12345") is not None

    db_mod.delete_guest_pass(bob_pass["id"])
    assert len(db_mod.get_user_favorites(guest_uid)) == 0
    assert db_mod.get_user_progress(guest_uid, "jm", "12345") is None

    # 14. Eviction Cooling Lock: 5 min > 3 evictions triggers lock
    from app.abuse import check_guest_rate_limit, clear_cooling_lock, is_eviction_cooling_locked
    from app.gate import get_guest_hide_new_comics, set_guest_hide_new_comics

    p_test = db_mod.create_guest_pass(username="Eve", max_devices=1)
    pid = p_test["id"]
    clear_cooling_lock(pid)

    # Initial device (1 of 1)
    db_mod.register_guest_device(pid, user_agent="dev0")
    # Eviction 1
    db_mod.register_guest_device(pid, user_agent="dev1")
    assert not is_eviction_cooling_locked(pid)
    # Eviction 2
    db_mod.register_guest_device(pid, user_agent="dev2")
    assert not is_eviction_cooling_locked(pid)
    # Eviction 3
    db_mod.register_guest_device(pid, user_agent="dev3")
    assert not is_eviction_cooling_locked(pid)
    # Eviction 4 (> 3) triggers cooling lock
    db_mod.register_guest_device(pid, user_agent="dev4")
    assert is_eviction_cooling_locked(pid)

    # Subsequent eviction attempt is blocked while locked
    try:
        db_mod.register_guest_device(pid, user_agent="dev5_attacker")
        assert False, "Should have been blocked by cooling lock"
    except ValueError as exc:
        assert "频繁" in str(exc) or "安全保护锁定" in str(exc)

    # Pass status reflects cooling lock
    p_info = db_mod.get_guest_pass_by_id(pid)
    assert p_info["is_cooling_locked"] is True

    # Reset token clears cooling lock
    db_mod.update_guest_pass(pid, reset_token=True)
    assert not is_eviction_cooling_locked(pid)
    p_info = db_mod.get_guest_pass_by_id(pid)
    assert p_info["is_cooling_locked"] is False

    # 15. Guest Rate Limiting: 100 burst + refill
    assert check_guest_rate_limit(pid) is True
    # Consume remaining 99 tokens
    for _ in range(99):
        assert check_guest_rate_limit(pid) is True
    # 101st request exceeds burst capacity
    assert check_guest_rate_limit(pid) is False
    p_info = db_mod.get_guest_pass_by_id(pid)
    assert p_info["is_rate_limited"] is True

    # 16. Guest Privacy Settings
    orig_privacy = get_guest_hide_new_comics()
    set_guest_hide_new_comics(True)
    assert get_guest_hide_new_comics() is True
    set_guest_hide_new_comics(False)
    assert get_guest_hide_new_comics() is False
    set_guest_hide_new_comics(orig_privacy)

    db_mod.delete_guest_pass(pid)

    # 17. Client IP truncation in get_client_ip
    from unittest.mock import MagicMock

    from app.auth import get_client_ip, get_user_context

    req_long_ip = MagicMock()
    req_long_ip.headers.get = lambda k, default="": "192.168.1.1" + "a" * 100 if k.lower() == "x-forwarded-for" else ""
    client_ip = get_client_ip(req_long_ip)
    assert len(client_ip) <= 45
    assert client_ip.startswith("192.168.1.1")

    # 18. Concurrent Device Registration Race Prevention
    from concurrent.futures import ThreadPoolExecutor

    p_race = db_mod.create_guest_pass(username="RaceUser", max_devices=2)
    race_pid = p_race["id"]

    def _reg(idx: int):
        try:
            return db_mod.register_guest_device(race_pid, user_agent=f"agent_{idx}")
        except ValueError:
            return None

    with ThreadPoolExecutor(max_workers=5) as executor:
        futures = [executor.submit(_reg, i) for i in range(5)]
        for f in futures:
            f.result()

    race_pass = db_mod.get_guest_pass_by_id(race_pid)
    assert race_pass["device_count"] <= 2, f"Expected <= 2 devices, got {race_pass['device_count']}"
    assert len(race_pass["devices"]) <= 2

    # 19. Same-device Re-login Reuses Existing Device Token
    from fastapi import Response

    import app.auth as auth_mod
    from app.main import auth_login
    from app.models import LoginRequest

    auth_mod.AUTH_SECRET = "curator-test-secret"
    p_relogin = db_mod.create_guest_pass(username="ReloginUser", max_devices=2, pin="1234")
    relogin_token = p_relogin["token"]

    req_login1 = MagicMock()
    req_login1.headers.get = lambda k, default="": "Mozilla/5.0 (iPhone) Safari" if k.lower() == "user-agent" else ""
    req_login1.cookies.get = lambda k, default="": ""
    req_login1.client.host = "127.0.0.1"

    resp1 = Response()
    res1 = auth_login(LoginRequest(secret=relogin_token, pin="1234"), req_login1, resp1)
    dev1_token = res1.device_token
    assert dev1_token

    # Re-login with the same device cookie
    req_login2 = MagicMock()
    req_login2.headers.get = lambda k, default="": "Mozilla/5.0 (iPhone) Safari" if k.lower() == "user-agent" else ""
    req_login2.cookies.get = lambda k, default="": dev1_token if k == "comic_shelf_device" else ""
    req_login2.client.host = "127.0.0.1"

    resp2 = Response()
    res2 = auth_login(LoginRequest(secret=relogin_token), req_login2, resp2)
    assert res2.device_token == dev1_token, "Same-device re-login must reuse existing device token"
    p_after_relogin = db_mod.get_guest_pass_by_id(p_relogin["id"])
    assert p_after_relogin["device_count"] == 1, "Should not allocate extra device row on re-login"

    # 20. Direct Pass Token Access Without Device Session Is Blocked; Device Session Access Is Authorized
    req_unauth_pass = MagicMock()
    req_unauth_pass.state = type("State", (), {})()
    req_unauth_pass.url.path = "/api/library"
    req_unauth_pass.headers.get = lambda k, default="": (
        f"Bearer {relogin_token}" if k.lower() == "authorization" else ""
    )
    req_unauth_pass.cookies.get = lambda k, default="": ""
    req_unauth_pass.query_params.get = lambda k, default="": ""
    assert get_user_context(req_unauth_pass)[2] == "unauthorized"

    req_direct = MagicMock()
    req_direct.state = type("State", (), {})()
    req_direct.url.path = "/api/library"
    req_direct.headers.get = lambda k, default="": dev1_token if k.lower() == "x-device-token" else ""
    req_direct.cookies.get = lambda k, default="": ""
    req_direct.query_params.get = lambda k, default="": ""
    req_direct.client.host = "127.0.0.1"

    for _ in range(10):
        # Clear cached state on request to simulate separate requests
        req_direct.state = type("State", (), {})()
        ctx = get_user_context(req_direct)
        assert ctx[2] == "guest"
        assert ctx[0] == f"guest:{p_relogin['id']}"

    p_check = db_mod.get_guest_pass_by_id(p_relogin["id"])
    assert p_check["device_count"] == 1
    assert p_check["is_cooling_locked"] is False

    # 21. Reader Pass Claiming & PIN Verification
    p_pin = db_mod.create_guest_pass(username="PinUser", max_devices=2)
    assert p_pin["is_claimed"] is False
    assert p_pin["activation_status"] == "pending"
    assert db_mod.verify_guest_pass_pin(p_pin["id"], "1234") is False

    # First-time user claims with PIN "2026"
    p_claimed = db_mod.claim_guest_pass(p_pin["id"], "2026", username="PinUserCustom")
    assert p_claimed["is_claimed"] is True
    assert p_claimed["username"] == "PinUserCustom"
    assert db_mod.verify_guest_pass_pin(p_pin["id"], "2026") is True
    assert db_mod.verify_guest_pass_pin(p_pin["id"], "9999") is False

    # Cannot claim an already claimed pass
    try:
        db_mod.claim_guest_pass(p_pin["id"], "5678")
        assert False, "Should raise ValueError for claiming already claimed pass"
    except ValueError as exc:
        assert "已被认领" in str(exc)

    # 22. Anti-Group-Spam & PIN-Guarded Login
    req_stranger = MagicMock()
    req_stranger.headers.get = lambda k, default="": (
        "Mozilla/5.0 (iPhone) Stranger" if k.lower() == "user-agent" else ""
    )
    req_stranger.cookies.get = lambda k, default="": ""
    req_stranger.client.host = "1.2.3.4"
    resp_stranger = Response()

    # Stranger opens pass link without PIN -> returns requires_pin=True (cannot enter or evict!)
    res_stranger = auth_login(LoginRequest(secret=p_claimed["token"]), req_stranger, resp_stranger)
    assert res_stranger.ok is False
    assert res_stranger.requires_pin is True

    # Stranger tries wrong PIN -> 401
    try:
        auth_login(LoginRequest(secret=p_claimed["token"], pin="0000"), req_stranger, resp_stranger)
        assert False, "Should raise 401 for wrong PIN"
    except HTTPException as exc:
        assert exc.status_code == 401
        assert "PIN" in exc.detail

    # Legitimate owner enters correct PIN -> succeeds and registers device
    res_owner = auth_login(LoginRequest(secret=p_claimed["token"], pin="2026"), req_stranger, resp_stranger)
    assert res_owner.ok is True
    assert res_owner.device_token != ""

    # 23. Curator Reset PIN cleans all devices & restores pass to pending
    p_reset_pin = db_mod.update_guest_pass(p_claimed["id"], reset_pin=True)
    assert p_reset_pin is not None
    assert p_reset_pin["is_claimed"] is False
    assert p_reset_pin["activation_status"] == "pending"
    assert p_reset_pin["device_count"] == 0

    # 24. PIN Brute-force rate limiting: 5 wrong attempts trigger 429 lock
    p_brute = db_mod.create_guest_pass("BruteUser", max_devices=2, pin="8888")
    for _ in range(4):
        try:
            auth_login(LoginRequest(secret=p_brute["token"], pin="1111"), req_stranger, resp_stranger)
        except HTTPException as exc:
            assert exc.status_code == 401
    try:
        auth_login(LoginRequest(secret=p_brute["token"], pin="1111"), req_stranger, resp_stranger)
        assert False, "5th wrong attempt must trigger 429"
    except HTTPException as exc:
        assert exc.status_code == 429
        assert "锁定" in exc.detail

    # 25. Dual-Key Anti-DoS: Stranger IP (1.2.3.4) is locked, but Legitimate Owner IP (5.6.7.8) can still enter with correct PIN
    req_owner_device = MagicMock()
    req_owner_device.headers.get = lambda k, default="": (
        "Mozilla/5.0 (iPhone) Owner" if k.lower() == "user-agent" else ""
    )
    req_owner_device.cookies.get = lambda k, default="": ""
    req_owner_device.client.host = "5.6.7.8"
    resp_owner_device = Response()

    res_owner_brute = auth_login(LoginRequest(secret=p_brute["token"], pin="8888"), req_owner_device, resp_owner_device)
    assert res_owner_brute.ok is True, "Legitimate owner on different IP must not be DoS locked by stranger"

    # 26. IP-level Login Brute-Force Limiter: 10 wrong secrets from same IP trigger 429
    req_bot = MagicMock()
    req_bot.headers.get = lambda k, default="": ""
    req_bot.cookies.get = lambda k, default="": ""
    req_bot.client.host = "9.9.9.9"
    resp_bot = Response()

    for i in range(9):
        try:
            auth_login(LoginRequest(secret=f"bad-guess-{i}"), req_bot, resp_bot)
        except HTTPException as exc:
            assert exc.status_code == 401
    try:
        auth_login(LoginRequest(secret="bad-guess-10"), req_bot, resp_bot)
        assert False, "10th bad login from same IP must trigger 429"
    except HTTPException as exc:
        assert exc.status_code == 429
        assert "网络地址已临时锁定" in exc.detail

    # 27. Username XSS, Control Characters & Formula Injection Sanitization
    p_xss = db_mod.create_guest_pass(username="<script>alert(1)</script>Legit", max_devices=2)
    assert "<" not in p_xss["username"]
    assert ">" not in p_xss["username"]
    assert p_xss["username"] == "scriptalert(1)/scrip"

    p_claimed_xss = db_mod.claim_guest_pass(
        p_xss["id"],
        "2026",
        username="=cmd|' /C calc'!A0<img src=x onerror=alert(1)>Alice\r\n\x00\x08",
    )
    assert "<" not in p_claimed_xss["username"]
    assert ">" not in p_claimed_xss["username"]
    assert "\r" not in p_claimed_xss["username"]
    assert "\n" not in p_claimed_xss["username"]
    assert "\x00" not in p_claimed_xss["username"]
    assert not p_claimed_xss["username"].startswith("=")
    assert len(p_claimed_xss["username"]) <= 20
    db_mod.delete_guest_pass(p_xss["id"])

    db_mod.delete_guest_pass(race_pid)
    db_mod.delete_guest_pass(p_relogin["id"])
    db_mod.delete_guest_pass(p_pin["id"])
    db_mod.delete_guest_pass(p_brute["id"])


def test_comics_index_and_pagination():
    temp_dir = tempfile.mkdtemp()
    temp_db = Path(temp_dir) / "test_comics_index.db"
    db_mod.init_db(temp_db)

    # 1. Upsert 3 comics
    db_mod.upsert_comic_index(
        {
            "source": "local",
            "source_id": "c1",
            "display_id": "LOC_c1",
            "title": "Alpha Comic",
            "authors_json": '["Author A"]',
            "works_json": "[]",
            "actors_json": "[]",
            "tags_json": '["同人", "全彩", "t1", "t2", "t3"]',
            "chapter_titles_json": '["第 1 话"]',
            "page_count": 20,
            "cached_pages": 20,
            "cover_count": 4,
            "cover_indices_json": "[]",
            "views": "100",
            "likes": "50",
            "uploaded_at": "2026-01-01",
            "published_at": "2026-01-01",
            "updated_at": "2026-01-01",
            "imported_at": "2026-01-01T10:00:00",
            "hidden_from_guest": 0,
            "mtime": 100.0,
            "auto_update_interval_days": 15,
            "last_auto_checked_at": "",
        }
    )

    db_mod.upsert_comic_index(
        {
            "source": "local",
            "source_id": "c2",
            "display_id": "LOC_c2",
            "title": "Beta Comic",
            "authors_json": '["Author B"]',
            "works_json": "[]",
            "actors_json": "[]",
            "tags_json": '["同人"]',
            "chapter_titles_json": "[]",
            "page_count": 30,
            "cached_pages": 30,
            "cover_count": 4,
            "cover_indices_json": "[]",
            "views": "200",
            "likes": "60",
            "uploaded_at": "2026-01-02",
            "published_at": "2026-01-02",
            "updated_at": "2026-01-02",
            "imported_at": "2026-01-02T10:00:00",
            "hidden_from_guest": 0,
            "mtime": 200.0,
            "auto_update_interval_days": 15,
            "last_auto_checked_at": "",
        }
    )

    db_mod.upsert_comic_index(
        {
            "source": "local",
            "source_id": "c3",
            "display_id": "LOC_c3",
            "title": "Gamma Secret",
            "authors_json": '["Author C"]',
            "works_json": "[]",
            "actors_json": "[]",
            "tags_json": '["短篇"]',
            "chapter_titles_json": "[]",
            "page_count": 15,
            "cached_pages": 15,
            "cover_count": 4,
            "cover_indices_json": "[]",
            "views": "50",
            "likes": "10",
            "uploaded_at": "2026-01-03",
            "published_at": "2026-01-03",
            "updated_at": "2026-01-03",
            "imported_at": "2026-01-03T10:00:00",
            "hidden_from_guest": 1,
            "mtime": 300.0,
            "auto_update_interval_days": 15,
            "last_auto_checked_at": "",
        }
    )

    # Set reading progress: c2 is reading (page 10 / 30), c3 is completed (page 15 / 15)
    db_mod.set_user_progress("u1", "local", "c2", last_page=10, total_pages=30)
    db_mod.set_user_progress("u1", "local", "c3", last_page=15, total_pages=15)
    db_mod.set_user_favorite("u1", "local", "c1", favorite=True)

    # 2. Query as curator
    items, total = db_mod.query_library_index("u1", is_curator=True, page=1, page_size=10, status="all")
    assert total == 3
    assert len(items) == 3

    # Guest query (c3 is hidden_from_guest)
    items_guest, total_guest = db_mod.query_library_index("u1", is_curator=False, page=1, page_size=10)
    assert total_guest == 2
    assert all(it["source_id"] in ("c1", "c2") for it in items_guest)

    # Status: reading -> only c2
    items_reading, total_reading = db_mod.query_library_index("u1", is_curator=True, status="reading")
    assert total_reading == 1
    assert items_reading[0]["source_id"] == "c2"

    # Status: completed -> only c3
    items_comp, total_comp = db_mod.query_library_index("u1", is_curator=True, status="completed")
    assert total_comp == 1
    assert items_comp[0]["source_id"] == "c3"

    # Status: unread -> only c1
    items_unread, total_unread = db_mod.query_library_index("u1", is_curator=True, status="unread")
    assert total_unread == 1
    assert items_unread[0]["source_id"] == "c1"

    # Tag filter
    items_tag, total_tag = db_mod.query_library_index("u1", is_curator=True, tag="全彩")
    assert total_tag == 1
    assert items_tag[0]["source_id"] == "c1"

    # Multi-tag compound filter (AND intersection: c1 has 同人 + 全彩, c2 has only 同人)
    items_multi, total_multi = db_mod.query_library_index("u1", is_curator=True, tags="同人,全彩")
    assert total_multi == 1
    assert items_multi[0]["source_id"] == "c1"

    items_multi_list, total_multi_list = db_mod.query_library_index("u1", is_curator=True, tags=["同人", "全彩"])
    assert total_multi_list == 1
    assert items_multi_list[0]["source_id"] == "c1"

    # No comic has both 同人 and 短篇
    _items_multi_miss, total_multi_miss = db_mod.query_library_index("u1", is_curator=True, tags=["同人", "短篇"])
    assert total_multi_miss == 0

    # Defensive truncation: passing > 5 tags truncates to first 5 tags (6th tag '短篇' is dropped)
    items_truncated, _ = db_mod.query_library_index(
        "u1", is_curator=True, tags=["同人", "全彩", "t1", "t2", "t3", "短篇"]
    )
    assert len(items_truncated) == 1
    assert items_truncated[0]["source_id"] == "c1"

    # Keyword search
    items_search, total_search = db_mod.query_library_index("u1", is_curator=True, q="Beta")
    assert total_search == 1
    assert items_search[0]["source_id"] == "c2"

    # Chapter title search
    items_chap, total_chap = db_mod.query_library_index("u1", is_curator=True, q="第 1 话")
    assert total_chap == 1
    assert items_chap[0]["source_id"] == "c1"

    # Scoped search: author
    items_auth, total_auth = db_mod.query_library_index("u1", is_curator=True, q="Author A", scope="author")
    assert total_auth == 1 and items_auth[0]["source_id"] == "c1"
    _, total_auth_miss = db_mod.query_library_index("u1", is_curator=True, q="Alpha", scope="author")
    assert total_auth_miss == 0

    # Scoped search: tag
    items_tag_scoped, total_tag_scoped = db_mod.query_library_index("u1", is_curator=True, q="全彩", scope="tag")
    assert total_tag_scoped == 1 and items_tag_scoped[0]["source_id"] == "c1"
    _, total_tag_miss = db_mod.query_library_index("u1", is_curator=True, q="Alpha", scope="tag")
    assert total_tag_miss == 0

    # Scoped search: id
    items_id_scoped, total_id_scoped = db_mod.query_library_index("u1", is_curator=True, q="LOC_c2", scope="id")
    assert total_id_scoped == 1 and items_id_scoped[0]["source_id"] == "c2"
    _, total_id_miss = db_mod.query_library_index("u1", is_curator=True, q="Beta", scope="id")
    assert total_id_miss == 0

    # Scoped search: title_id
    items_tid, total_tid = db_mod.query_library_index("u1", is_curator=True, q="Beta", scope="title_id")
    assert total_tid == 1 and items_tid[0]["source_id"] == "c2"
    _, total_tid_miss = db_mod.query_library_index("u1", is_curator=True, q="Author B", scope="title_id")
    assert total_tid_miss == 0

    # Case-insensitive exact match in relevance tier 0
    items_exact_ci, total_exact_ci = db_mod.query_library_index("u1", is_curator=True, q="loc_c2")
    assert total_exact_ci == 1 and items_exact_ci[0]["source_id"] == "c2"

    # Wildcard search with literal % and _: should not act as arbitrary match-all
    items_wildcard, total_wildcard = db_mod.query_library_index("u1", is_curator=True, q="%nonexistent%")
    assert total_wildcard == 0
    assert len(items_wildcard) == 0

    # 简繁双向归一：c1 的章节标题存的是简体「第 1 话」，用繁体「第 1 話」也必须命中。
    # 台词检索一直展开变体，书架这条以前只 LIKE 原样输入 —— 于是"元数据恰好存了哪种字形"
    # 决定搜不搜得到（真库实测「咲恋」1 本 / 「咲戀」4 本，合起来 5 本谁都不全）。
    items_trad, total_trad = db_mod.query_library_index("u1", is_curator=True, q="第 1 話")
    assert total_trad == 1 and items_trad[0]["source_id"] == "c1", f"书架关键词搜索没做简繁归一: {total_trad}"

    # Favorite filter
    items_fav, total_fav = db_mod.query_library_index("u1", is_curator=True, favorite=True)
    assert total_fav == 1
    assert items_fav[0]["source_id"] == "c1"

    # Sorting recent: c2 (in-progress) and c1 (unread) come first, c3 (completed) sinks to bottom
    items_sort, _ = db_mod.query_library_index("u1", is_curator=True, sort="recent")
    assert items_sort[-1]["source_id"] == "c3"

    # When c3 gets new chapters appended (page_count 15 -> 25 while total_pages was 15):
    # c3 should be prioritized to the very top (Tier 0) in recent sort!
    db_mod.upsert_comic_index(
        {
            "source": "local",
            "source_id": "c3",
            "display_id": "LOC_c3",
            "title": "Gamma Secret",
            "authors_json": '["Author C"]',
            "works_json": "[]",
            "actors_json": "[]",
            "tags_json": '["短篇"]',
            "chapter_titles_json": "[]",
            "page_count": 25,
            "cached_pages": 15,
            "cover_count": 4,
            "cover_indices_json": "[]",
            "views": "50",
            "likes": "10",
            "uploaded_at": "2026-01-03",
            "published_at": "2026-01-03",
            "updated_at": "2026-01-04",
            "imported_at": "2026-01-03T10:00:00",
            "hidden_from_guest": 0,
            "mtime": 999.0,
            "auto_update_interval_days": 15,
            "last_auto_checked_at": "",
        }
    )
    items_sort_updated, _ = db_mod.query_library_index("u1", is_curator=True, sort="recent")
    assert items_sort_updated[0]["source_id"] == "c3", "有新章节未读的作品必须置顶排在最前 (Tier 0)"
    assert items_sort_updated[0]["read_total_pages"] == 15
    assert items_sort_updated[0]["page_count"] == 25

    # 还原 c3 原始数据，保持后续 facets 统计不受影响
    db_mod.upsert_comic_index(
        {
            "source": "local",
            "source_id": "c3",
            "display_id": "LOC_c3",
            "title": "Gamma Secret",
            "authors_json": '["Author C"]',
            "works_json": "[]",
            "actors_json": "[]",
            "tags_json": '["短篇"]',
            "chapter_titles_json": "[]",
            "page_count": 15,
            "cached_pages": 15,
            "cover_count": 4,
            "cover_indices_json": "[]",
            "views": "50",
            "likes": "10",
            "uploaded_at": "2026-01-03",
            "published_at": "2026-01-03",
            "updated_at": "2026-01-03",
            "imported_at": "2026-01-03T10:00:00",
            "hidden_from_guest": 1,
            "mtime": 300.0,
            "auto_update_interval_days": 15,
            "last_auto_checked_at": "",
        }
    )

    # Pagination: page 1 (size 2) -> 2 items, page 2 (size 2) -> 1 item
    p1_items, p1_total = db_mod.query_library_index("u1", is_curator=True, page=1, page_size=2)
    assert p1_total == 3
    assert len(p1_items) == 2
    p2_items, p2_total = db_mod.query_library_index("u1", is_curator=True, page=2, page_size=2)
    assert p2_total == 3
    assert len(p2_items) == 1

    # Facets
    facets = db_mod.get_library_facets(is_curator=True)
    assert facets["stats"]["total_books"] == 3
    assert facets["stats"]["total_pages"] == 65
    assert facets["stats"]["cached_pages"] == 65
    tags_dict = dict(facets["top_tags"])
    assert tags_dict["同人"] == 2
    assert tags_dict["全彩"] == 1
    assert tags_dict["短篇"] == 1

    # Delete
    db_mod.delete_comic_index("local", "c3")
    assert db_mod.get_comic_index_count() == 2


def test_curator_sessions_and_zero_exposure():
    from unittest.mock import MagicMock

    from fastapi import Response

    import app.auth as auth_mod
    from app.models import LoginRequest
    from app.routers import auth as auth_router_mod

    temp_dir = tempfile.mkdtemp()
    temp_db = Path(temp_dir) / "test_curator_sessions.db"
    db_mod.init_db(temp_db)

    # 1. Direct DB session creation & verification
    token = db_mod.create_curator_session(client_ip="192.168.1.50", user_agent="Mozilla/5.0")
    assert token.startswith("cs_curator_")
    assert len(token) > 30

    assert db_mod.verify_and_touch_curator_session(token) is True
    assert db_mod.verify_and_touch_curator_session("cs_curator_invalid") is False
    assert db_mod.verify_and_touch_curator_session("") is False

    # 2. Sliding window expiration touch
    now = int(time.time())
    with db_mod.get_db() as conn:
        conn.execute("UPDATE curator_sessions SET last_active_at = ? WHERE token = ?", (now - 7200, token))
        conn.commit()
    # 模拟 2 小时流逝（超过 30s 内存缓存窗口），清掉前置热缓存以验证滑动续期写库
    db_mod.invalidate_auth_session_cache()

    assert db_mod.verify_and_touch_curator_session(token) is True
    with db_mod.get_db() as conn:
        row = conn.execute(
            "SELECT last_active_at, expires_at FROM curator_sessions WHERE token = ?", (token,)
        ).fetchone()
        assert row["last_active_at"] >= now

    # 3. Expiration and clean_expired_curator_sessions
    token_exp = db_mod.create_curator_session(client_ip="192.168.1.51")
    with db_mod.get_db() as conn:
        conn.execute("UPDATE curator_sessions SET expires_at = ? WHERE token = ?", (now - 100, token_exp))
        conn.commit()

    assert db_mod.verify_and_touch_curator_session(token_exp) is False
    cleaned = db_mod.clean_expired_curator_sessions()
    assert cleaned >= 1

    # 4. Deletion
    assert db_mod.delete_curator_session(token) is True
    assert db_mod.verify_and_touch_curator_session(token) is False
    assert db_mod.delete_curator_session("non_existent") is False

    # 5. Zero-exposure login & logout integration
    curator_secret = "master-secret-password-xyz"
    auth_mod.AUTH_SECRET = curator_secret
    auth_router_mod.AUTH_SECRET = curator_secret

    req_login = MagicMock()
    req_login.headers.get = lambda k, default="": "Curator Browser UA" if k.lower() == "user-agent" else ""
    req_login.cookies.get = lambda k, default="": ""
    req_login.client.host = "10.0.0.1"
    req_login.url.scheme = "https"
    resp_login = Response()

    from http.cookies import SimpleCookie

    res = auth_router_mod.auth_login(LoginRequest(secret=curator_secret), req_login, resp_login)
    assert res.ok is True
    assert res.role == "admin"
    # ADR 0044: Curator login is pure HttpOnly Cookie-only — JSON response never exposes cs_curator_* or master secret
    assert res.token == ""

    # Check cookie was set with session token, not master secret
    cookie_headers = [v.decode("latin-1") for k, v in resp_login.raw_headers if k == b"set-cookie"]
    assert not any(curator_secret in c for c in cookie_headers)
    parsed_cookie = SimpleCookie()
    for hdr in cookie_headers:
        parsed_cookie.load(hdr)
    assert auth_mod.COOKIE_NAME in parsed_cookie
    session_token = parsed_cookie[auth_mod.COOKIE_NAME].value
    assert session_token.startswith("cs_curator_")
    assert session_token != curator_secret

    # 6. Session token (Cookie) authenticates user as curator
    req_curator = MagicMock()
    req_curator.state = type("State", (), {})()
    req_curator.headers.get = lambda k, default="": ""
    req_curator.cookies.get = lambda k, default="": session_token if k == auth_mod.COOKIE_NAME else ""
    req_curator.client.host = "10.0.0.1"
    u_id, u_name, u_role = auth_mod.get_user_context(req_curator)
    assert u_role == "admin"
    assert u_name == "馆长"
    assert u_id == "curator"

    # 7. Dual-track fallback: raw master secret still works for scripts / automation
    req_script = MagicMock()
    req_script.state = type("State", (), {})()
    req_script.headers.get = lambda k, default="": f"Bearer {curator_secret}" if k.lower() == "authorization" else ""
    req_script.cookies.get = lambda k, default="": ""
    req_script.client.host = "10.0.0.2"
    _s_id, s_name, s_role = auth_mod.get_user_context(req_script)
    assert s_role == "admin"
    assert s_name == "馆长"

    # 8. Curator logout revokes session
    req_logout = MagicMock()
    req_logout.headers.get = lambda k, default="": ""
    req_logout.cookies.get = lambda k, default="": session_token if k == auth_mod.COOKIE_NAME else ""
    req_logout.client.host = "10.0.0.1"
    req_logout.url.scheme = "https"
    resp_logout = Response()

    logout_res = auth_router_mod.auth_logout(req_logout, resp_logout)
    assert logout_res.get("ok") is True
    # Verify session is deleted
    assert db_mod.verify_and_touch_curator_session(session_token) is False
    # Subsequent request with revoked session fails
    req_revoked = MagicMock()
    req_revoked.state = type("State", (), {})()
    req_revoked.headers.get = lambda k, default="": ""
    req_revoked.cookies.get = lambda k, default="": session_token if k == auth_mod.COOKIE_NAME else ""
    req_revoked.client.host = "10.0.0.1"
    _r_id, _r_name, r_role = auth_mod.get_user_context(req_revoked)
    assert r_role != "admin"

    # 9. Password Rotation: If master secret is rotated, old sessions are automatically purged
    t_rot = db_mod.create_curator_session(client_ip="1.1.1.1", current_secret="old-secret-111")
    assert db_mod.verify_and_touch_curator_session(t_rot, current_secret="old-secret-111") is True
    # Now simulate master secret rotated in .env to "new-secret-222"
    assert db_mod.verify_and_touch_curator_session(t_rot, current_secret="new-secret-222") is False
    # Verify old session was automatically purged on sight
    with db_mod.get_db() as conn:
        assert conn.execute("SELECT id FROM curator_sessions WHERE token = ?", (t_rot,)).fetchone() is None

    # 10. Capacity Cap & LRU Eviction: Creating > 20 sessions keeps at most 20 active sessions
    for i in range(25):
        db_mod.create_curator_session(client_ip=f"10.0.1.{i}")
    with db_mod.get_db() as conn:
        active_cnt = conn.execute("SELECT COUNT(*) as cnt FROM curator_sessions").fetchone()["cnt"]
        assert active_cnt <= 20

    # 11. Logout All Devices
    # 11.a Unauthenticated request to logout all devices must be rejected (401)
    req_unauth_all = MagicMock()
    req_unauth_all.state = type("State", (), {})()
    req_unauth_all.headers.get = lambda k, default="": ""
    req_unauth_all.cookies.get = lambda k, default="": ""
    req_unauth_all.query_params.get = lambda k, default="": "1" if k == "all" else default
    req_unauth_all.client.host = "10.0.0.9"
    resp_unauth = Response()
    try:
        auth_router_mod.auth_logout(req_unauth_all, resp_unauth, all=True)
        assert False, "Unauthenticated logout all should have raised HTTPException(401)"
    except HTTPException as exc:
        assert exc.status_code == 401

    # 11.b Authenticated curator can successfully logout all devices
    tok_all = db_mod.create_curator_session(client_ip="10.0.0.1", current_secret=curator_secret)
    req_logout_all = MagicMock()
    req_logout_all.state = type("State", (), {})()
    req_logout_all.headers.get = lambda k, default="": f"Bearer {tok_all}" if k.lower() == "authorization" else ""
    req_logout_all.cookies.get = lambda k, default="": ""
    req_logout_all.query_params.get = lambda k, default="": "1" if k == "all" else default
    req_logout_all.url.scheme = "https"
    req_logout_all.client.host = "10.0.0.1"
    resp_logout_all = Response()
    auth_router_mod.auth_logout(req_logout_all, resp_logout_all, all=True)
    with db_mod.get_db() as conn:
        assert conn.execute("SELECT COUNT(*) as cnt FROM curator_sessions").fetchone()["cnt"] == 0

    # 12. ADR 0044: No Bearer-to-Cookie Self-Healing on auth_status
    tok_heal = db_mod.create_curator_session(client_ip="10.0.0.5", current_secret=curator_secret)
    req_heal = MagicMock()
    req_heal.state = type("State", (), {})()
    req_heal.headers.get = lambda k, default="": f"Bearer {tok_heal}" if k.lower() == "authorization" else ""
    req_heal.cookies.get = lambda k, default="": ""  # Missing Cookie!
    req_heal.query_params.get = lambda k, default="": ""
    req_heal.client.host = "10.0.0.5"
    req_heal.url.scheme = "https"
    resp_heal = Response()

    st = auth_router_mod.auth_status(req_heal, resp_heal)
    assert st.authenticated is True
    assert st.role == "admin"
    # Verify auth_status does NOT self-heal Bearer tokens into Set-Cookie
    heal_cookie_headers = [v.decode("latin-1") for k, v in resp_heal.raw_headers if k == b"set-cookie"]
    assert heal_cookie_headers == []

    # 13. Zero-Exposure on auth_status: raw master secret Bearer MUST NOT trigger Set-Cookie with master secret
    req_status_raw = MagicMock()
    req_status_raw.state = type("State", (), {})()
    req_status_raw.headers.get = lambda k, default="": (
        f"Bearer {curator_secret}" if k.lower() == "authorization" else ""
    )
    req_status_raw.cookies.get = lambda k, default="": ""
    req_status_raw.query_params.get = lambda k, default="": ""
    req_status_raw.client.host = "10.0.0.6"
    req_status_raw.url.scheme = "https"
    resp_status_raw = Response()

    st_raw = auth_router_mod.auth_status(req_status_raw, resp_status_raw)
    assert st_raw.authenticated is True
    assert st_raw.role == "admin"
    raw_cookie_headers = [v.decode("latin-1") for k, v in resp_status_raw.raw_headers if k == b"set-cookie"]
    assert not any(curator_secret in c for c in raw_cookie_headers)


def test_query_library_index_guest_visibility_and_schema_cleanup():
    temp_dir = tempfile.mkdtemp()
    temp_db = Path(temp_dir) / "test_recent_vis.db"
    db_mod.init_db(temp_db)

    # Verify comics_search_norm and redundant indexes were removed/not created
    with db_mod.get_db() as conn:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        indexes = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()}
        assert "comics_search_norm" not in tables
        assert "comic_tags" in tables
        assert "comics_search_fts" in tables
        for dropped in (
            "idx_comics_index_imported",
            "idx_comics_index_source",
            "idx_comics_index_title",
            "idx_comics_index_pages",
            "idx_comics_index_cached",
            "idx_comics_progress_cover",
        ):
            assert dropped not in indexes, f"Redundant index still present: {dropped}"
        assert "idx_user_progress_recent" in indexes

    base = {
        "source": "local",
        "authors_json": '["Author"]',
        "works_json": "[]",
        "actors_json": "[]",
        "tags_json": '["同人"]',
        "chapter_titles_json": "[]",
        "page_count": 20,
        "cached_pages": 20,
        "cover_count": 1,
        "cover_indices_json": "[]",
        "views": "0",
        "likes": "0",
        "uploaded_at": "2026-01-01",
        "published_at": "2026-01-01",
        "updated_at": "2026-01-01",
        "imported_at": "2026-01-01T10:00:00Z",
        "mtime": 100.0,
        "auto_update_interval_days": 15,
        "last_auto_checked_at": "",
    }
    db_mod.upsert_comic_index(
        {**base, "source_id": "vis1", "display_id": "V1", "title": "Visible Book 頭髮", "hidden_from_guest": 0}
    )
    db_mod.upsert_comic_index(
        {**base, "source_id": "hid1", "display_id": "H1", "title": "Hidden Book", "hidden_from_guest": 1}
    )
    db_mod.set_user_progress("guest:1", "local", "vis1", last_page=5, total_pages=20)
    db_mod.set_user_progress("guest:1", "local", "hid1", last_page=10, total_pages=20)

    # Guest queries enforce hidden_from_guest = 0 across unfiltered, tag, short-query, and FTS5 paths
    for kwargs in (
        {"sort": "recent"},
        {"sort": "recent", "tag": "同人"},
        {"sort": "title"},
        {"sort": "recent", "q": "Bo"},
        {"sort": "recent", "q": "Book"},
    ):
        rows, total = db_mod.query_library_index(user_id="guest:1", is_curator=False, **kwargs)
        assert total == 1, (kwargs, total)
        assert [r["source_id"] for r in rows] == ["vis1"], (kwargs, rows)

    # 3+ char FTS5 trigram simplified query matches Traditional Chinese title
    rows_fts, total_fts = db_mod.query_library_index(user_id="guest:1", is_curator=False, q="ook 头发")
    assert total_fts == 1 and [r["source_id"] for r in rows_fts] == ["vis1"]

    # Curator sees both visible and hidden comics
    rows_cur, total_cur = db_mod.query_library_index(user_id="curator", is_curator=True, sort="recent")
    assert total_cur == 2
    assert {r["source_id"] for r in rows_cur} == {"vis1", "hid1"}

    # Hiding vis1 immediately removes it from guest queries
    with db_mod.get_db() as conn:
        conn.execute("UPDATE comics_index SET hidden_from_guest = 1 WHERE source = 'local' AND source_id = 'vis1'")
        conn.commit()
    rows_after, total_after = db_mod.query_library_index(user_id="guest:1", is_curator=False, sort="recent")
    assert total_after == 0 and rows_after == []


def test_connection_pool_reclaims_thread_slots_and_closes_on_pragma_error():
    """验证 WeakSet 连接池在临时线程退出后自动回收槽位并关闭连接，且 PRAGMA 失败不泄漏 FD、超时口径一致。"""
    import gc
    import sqlite3
    import threading
    from unittest.mock import MagicMock, patch

    from app.db import connection as conn_mod

    temp_dir = tempfile.mkdtemp()
    temp_db = Path(temp_dir) / "test_pool_reclaim.db"
    db_mod.init_db(temp_db)
    conn_mod.close_all_db_connections()
    # 清除主线程本地 slot 引用，确保 _slots 基线为空
    conn_mod._main_pool._local.slot = None
    conn_mod._dialogue_pool._local.slot = None
    gc.collect()
    assert len(conn_mod._main_pool._slots) == 0
    assert len(conn_mod._dialogue_pool._slots) == 0

    captured_main: list[sqlite3.Connection] = []
    captured_diag: list[sqlite3.Connection] = []
    busy_timeouts: list[int] = []
    cap_lock = threading.Lock()

    def _worker() -> None:
        with db_mod.get_db() as c_main:
            bt = int(c_main.execute("PRAGMA busy_timeout").fetchone()[0])
            with cap_lock:
                captured_main.append(c_main)
                busy_timeouts.append(bt)
        with db_mod.get_dialogue_db() as c_diag:
            c_diag.execute("SELECT 1").fetchone()
            with cap_lock:
                captured_diag.append(c_diag)

    threads = [threading.Thread(target=_worker) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    gc.collect()
    assert len(captured_main) == 8
    assert len(captured_diag) == 8
    assert all(bt == conn_mod._SQLITE_BUSY_TIMEOUT_MS for bt in busy_timeouts), busy_timeouts
    assert len(conn_mod._main_pool._slots) == 0, f"主库池未回收已退出线程槽位: {len(conn_mod._main_pool._slots)}"
    assert len(conn_mod._dialogue_pool._slots) == 0, (
        f"台词库池未回收已退出线程槽位: {len(conn_mod._dialogue_pool._slots)}"
    )

    for c in (*captured_main, *captured_diag):
        try:
            c.execute("SELECT 1")
            assert False, "已回收线程槽位的底层 sqlite3.Connection 必须已被关闭"
        except sqlite3.ProgrammingError:
            pass
    captured_main.clear()
    captured_diag.clear()

    # PRAGMA 初始化失败时必须立即关闭连接，不得泄漏文件描述符
    fake_conn = MagicMock()
    fake_conn.execute.side_effect = sqlite3.OperationalError("simulated pragma failure")
    with patch.object(conn_mod.sqlite3, "connect", return_value=fake_conn):
        try:
            conn_mod._main_pool._open_connection(temp_db, fresh=False)
            assert False, "Expected sqlite3.OperationalError on failed PRAGMA"
        except sqlite3.OperationalError:
            pass
    fake_conn.close.assert_called_once()

    # 若调用方在 with 块内意外关闭连接，pooled 与 fresh 路径都必须正确复位 slot.in_use 并自愈重开
    try:
        with db_mod.get_db() as c_break:
            c_break.close()
    except sqlite3.ProgrammingError:
        pass
    assert getattr(conn_mod._main_pool._local, "slot", None) is None
    with db_mod.get_db() as c_recovered:
        assert c_recovered.execute("SELECT 1").fetchone()[0] == 1
    recovered_slot = getattr(conn_mod._main_pool._local, "slot", None)
    assert recovered_slot is not None and recovered_slot.in_use is False

    try:
        with db_mod.get_db(fresh=True) as c_fresh_break:
            c_fresh_break.close()
    except sqlite3.ProgrammingError:
        pass
    with db_mod.get_db() as c_after_fresh:
        assert c_after_fresh.execute("SELECT 1").fetchone()[0] == 1

    # 若空闲池化连接在再次 acquire 前已被外部关闭，before_changes = conn.total_changes 抛错时绝不遗留 slot.in_use=True
    idle_slot = getattr(conn_mod._main_pool._local, "slot", None)
    assert idle_slot is not None and idle_slot.in_use is False
    idle_slot.conn.close()
    try:
        with db_mod.get_db():
            assert False, "Expected sqlite3.ProgrammingError on pre-closed pooled connection"
    except sqlite3.ProgrammingError:
        pass
    assert idle_slot.in_use is False, "Closed pooled connection stranded slot.in_use=True"
    assert getattr(conn_mod._main_pool._local, "slot", None) is None
    with db_mod.get_db() as c_reopened:
        assert c_reopened.execute("SELECT 1").fetchone()[0] == 1
    reopened_slot = getattr(conn_mod._main_pool._local, "slot", None)
    assert reopened_slot is not None and reopened_slot.in_use is False


def test_facets_delta_tag_normalization_and_cold_migration():
    """验证 _apply_facets_delta 与 _parse_json_str_list 一致、bypass_cache=True 强制修复标签漂移、以及冷升级不重复重建。"""
    from unittest.mock import patch

    from app.db import index as index_mod
    from app.db import schema as schema_mod

    temp_dir = tempfile.mkdtemp()
    temp_db = Path(temp_dir) / "test_facets_drift.db"
    db_mod.init_db(temp_db)

    base = {
        "source": "local",
        "source_id": "t1",
        "display_id": "T1",
        "title": "Tag Normalization Book",
        "authors_json": '["Author"]',
        "works_json": "[]",
        "actors_json": "[]",
        "chapter_titles_json": "[]",
        "page_count": 10,
        "cached_pages": 10,
        "cover_count": 1,
        "cover_indices_json": "[]",
        "views": "0",
        "likes": "0",
        "uploaded_at": "2026-01-01",
        "published_at": "2026-01-01",
        "updated_at": "2026-01-01",
        "imported_at": "2026-01-01T10:00:00Z",
        "hidden_from_guest": 0,
        "mtime": 100.0,
        "auto_update_interval_days": 15,
        "last_auto_checked_at": "",
    }

    # 1. Mixed types in tags_json ([123, null, "", "正常"]) normalize consistently across comic_tags & library_tag_counts
    db_mod.upsert_comic_index({**base, "tags_json": '[123, null, "", "正常"]'})
    facets1 = db_mod.get_library_facets(is_curator=True)
    assert dict(facets1["top_tags"]) == {"123": 1, "正常": 1}

    # Updating to non-list JSON safely decrements old tags without raising TypeError
    db_mod.upsert_comic_index({**base, "tags_json": '{"not": "a list"}'})
    facets2 = db_mod.get_library_facets(is_curator=True)
    assert facets2["top_tags"] == []

    # Restore valid tag, warm guest & per-source facets caches, then simulate in-place SQL drift
    db_mod.upsert_comic_index({**base, "tags_json": '["旧标签"]'})
    assert dict(db_mod.get_library_facets(is_curator=False)["top_tags"]) == {"旧标签": 1}
    assert dict(db_mod.get_library_facets(is_curator=True, source="local")["top_tags"]) == {"旧标签": 1}
    with db_mod.get_db() as conn:
        conn.execute(
            "UPDATE comics_index SET tags_json = ? WHERE source = 'local' AND source_id = 't1'",
            ('["漂移修复标签"]',),
        )
        conn.commit()
    facets_repaired = db_mod.get_library_facets(is_curator=True, bypass_cache=True)
    assert dict(facets_repaired["top_tags"]) == {"漂移修复标签": 1}
    # bypass_cache=True 必须同时失效其他已预热的 (is_curator, source) 缓存键
    assert dict(db_mod.get_library_facets(is_curator=False)["top_tags"]) == {"漂移修复标签": 1}
    assert dict(db_mod.get_library_facets(is_curator=True, source="local")["top_tags"]) == {"漂移修复标签": 1}

    # 2. Cold migration (user_version < 3 AND empty snapshot) rebuilds search/tags ONCE before snapshot
    with db_mod.get_db() as conn:
        conn.execute("DELETE FROM library_stats_snapshot")
        conn.execute("DELETE FROM library_tag_counts")
        conn.execute("DELETE FROM comic_tags")
        conn.execute("PRAGMA user_version = 0")
        conn.commit()

    calls = 0
    orig_rebuild = index_mod.rebuild_comics_search_and_tags

    def _counting_rebuild(conn):
        nonlocal calls
        calls += 1
        return orig_rebuild(conn)

    with (
        patch.object(schema_mod, "rebuild_comics_search_and_tags", side_effect=_counting_rebuild),
        patch.object(index_mod, "rebuild_comics_search_and_tags", side_effect=_counting_rebuild),
    ):
        db_mod.init_db(temp_db)

    assert calls == 1, f"Cold migration should rebuild search/tags once, got {calls}"
    facets_cold = db_mod.get_library_facets(is_curator=True)
    assert dict(facets_cold["top_tags"]) == {"漂移修复标签": 1}


if __name__ == "__main__":
    test_db_and_passes_crud()
    test_comics_index_and_pagination()
    test_curator_sessions_and_zero_exposure()
    test_query_library_index_guest_visibility_and_schema_cleanup()
    test_connection_pool_reclaims_thread_slots_and_closes_on_pragma_error()
    test_facets_delta_tag_normalization_and_cold_migration()
    print("Database and passes unit tests passed!")
