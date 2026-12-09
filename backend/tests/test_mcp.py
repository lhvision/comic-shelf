"""Unit and integration tests for Paper Room MCP Server & Single-Book Direct Pass Sandbox."""

from __future__ import annotations

import asyncio
import base64
import json
import shutil
import tempfile
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import app.auth as auth_mod
import app.config as config_mod
import app.db as db_mod
import app.routers.mcp as mcp_mod
from app.abuse import clear_ip_login_failures
from app.db import (
    create_direct_pass,
    get_direct_pass,
    init_db,
    set_db_path,
    set_dialogue_db_path,
    upsert_comic_index,
)
from app.main import AuthAndSecurityMiddleware, store
from app.models import ComicMeta
from app.routers.mcp import (
    execute_tool,
    mcp_direct_rpc_endpoint,
    mcp_messages_endpoint,
    mcp_sse_endpoint,
    process_jsonrpc_request,
)


def make_mock_request(
    path: str = "/api/library",
    method: str = "GET",
    headers: dict[str, str] | None = None,
    cookies: dict[str, str] | None = None,
    query_params: dict[str, str] | None = None,
    json_body: Any = None,
) -> MagicMock:
    req = MagicMock()
    req.state = type("State", (), {})()
    req.url.path = path
    req.method = method
    req.client = type("Client", (), {"host": "127.0.0.1"})()
    headers_dict = {k.lower(): v for k, v in (headers or {}).items()}
    req.headers.get = lambda k, default="": headers_dict.get(k.lower(), default)
    req.cookies.get = lambda k, default="": (cookies or {}).get(k, default)
    req.query_params.get = lambda k, default="": (query_params or {}).get(k, default)
    if json_body is not None:
        req.json = AsyncMock(return_value=json_body)
    return req


def setup_test_env():
    tmp_dir = Path(tempfile.mkdtemp(prefix="test_mcp_"))
    db_file = tmp_dir / "comic_shelf.db"
    diag_db_file = tmp_dir / "comic_dialogues.db"
    set_db_path(db_file)
    set_dialogue_db_path(diag_db_file)
    init_db(db_file)

    # Seed mock comic
    mock_meta = {
        "source": "local",
        "source_id": "mcp_test_comic",
        "display_id": "LOCAL-MCP-01",
        "title": "MCP 测试漫画特刊",
        "authors_json": json.dumps(["测试社团"]),
        "works_json": json.dumps(["原创"]),
        "actors_json": json.dumps(["主角A"]),
        "tags_json": json.dumps(["全彩", "纯爱"]),
        "chapter_titles_json": json.dumps(["第一话"]),
        "page_count": 20,
        "cached_pages": 20,
        "cover_count": 1,
        "cover_indices_json": json.dumps([1]),
        "views": "100",
        "likes": "50",
        "uploaded_at": "2026-01-01",
        "published_at": "2026-01-01",
        "updated_at": "2026-01-01",
        "imported_at": "2026-01-01T00:00:00Z",
        "hidden_from_guest": 0,
        "mtime": 100.0,
        "auto_update_interval_days": 15,
        "last_auto_checked_at": "",
    }
    upsert_comic_index(mock_meta)

    # Save meta into store
    album_p = store.album_path("local", "mcp_test_comic")
    album_p.parent.mkdir(parents=True, exist_ok=True)
    meta_obj = ComicMeta(
        source="local",
        source_id="mcp_test_comic",
        display_id="LOCAL-MCP-01",
        title="MCP 测试漫画特刊",
        authors=["测试社团"],
        tags=["全彩", "纯爱"],
        page_count=20,
        pages=[],
        chapters=[],
    )
    with open(album_p, "w", encoding="utf-8") as f:
        json.dump(meta_obj.model_dump(), f, ensure_ascii=False)

    return tmp_dir


def test_mcp_protocol_initialize_and_tools():
    tmp_dir = setup_test_env()
    try:
        # 1. Test initialize
        init_resp = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {},
                }
            )
        )
        assert init_resp is not None
        assert init_resp["id"] == 1
        assert "serverInfo" in init_resp["result"]
        assert init_resp["result"]["serverInfo"]["name"] == "paper-room-mcp"
        assert init_resp["result"]["capabilities"]["tools"] is not None

        # 2. Test ping
        ping_resp = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "ping",
                }
            )
        )
        assert ping_resp == {"jsonrpc": "2.0", "id": 2, "result": {}}

        # 3. Test tools/list (exact read-only / direct-pass allowlist — no silent write tools)
        tools_resp = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/list",
                }
            )
        )
        assert tools_resp is not None
        tools = tools_resp["result"]["tools"]
        tool_names = {t["name"] for t in tools}
        expected_tools = {
            "search_by_image",
            "search_by_dialogue",
            "search_by_meaning",
            "query_shelf",
            "get_comic_detail",
            "recommend_unread",
            "create_direct_pass",
            "get_shelf_stats",
            "get_story_context",
        }
        assert tool_names == expected_tools, f"MCP 工具清单漂移: {tool_names ^ expected_tools}"
        assert set(mcp_mod.TOOL_HANDLERS) == expected_tools

        # 4. Test JSON-RPC 2.0 batch array request
        batch_resp = asyncio.run(
            process_jsonrpc_request(
                [
                    {"jsonrpc": "2.0", "id": 41, "method": "ping"},
                    {"jsonrpc": "2.0", "id": 42, "method": "ping"},
                ]
            )
        )
        assert isinstance(batch_resp, list)
        assert len(batch_resp) == 2
        assert batch_resp[0] == {"jsonrpc": "2.0", "id": 41, "result": {}}
        assert batch_resp[1] == {"jsonrpc": "2.0", "id": 42, "result": {}}

        # 5. Test JSON-RPC 2.0 invalid non-dict request defense
        invalid_resp = asyncio.run(process_jsonrpc_request("not-a-dict"))
        assert invalid_resp["error"]["code"] == -32600
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_tool_execution():
    tmp_dir = setup_test_env()
    try:
        # 1. get_shelf_stats
        res_stats = asyncio.run(execute_tool("get_shelf_stats", {}))
        assert not res_stats["isError"]
        data = json.loads(res_stats["content"][0]["text"])
        assert data["total_books"] >= 1

        # 2. query_shelf
        res_query = asyncio.run(
            execute_tool(
                "query_shelf",
                {"keyword": "测试", "tag": "全彩", "limit": 10},
            )
        )
        assert not res_query["isError"]
        query_data = json.loads(res_query["content"][0]["text"])
        assert query_data["total"] >= 1
        assert query_data["items"][0]["source_id"] == "mcp_test_comic"

        # 3. get_comic_detail
        res_detail = asyncio.run(
            execute_tool(
                "get_comic_detail",
                {"source": "local", "source_id": "mcp_test_comic"},
            )
        )
        assert not res_detail["isError"]
        detail_data = json.loads(res_detail["content"][0]["text"])
        assert detail_data["title"] == "MCP 测试漫画特刊"

        # 4. create_direct_pass
        res_pass = asyncio.run(
            execute_tool(
                "create_direct_pass",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "page_index": 5,
                    "ttl_seconds": 3600,
                },
            )
        )
        assert not res_pass["isError"]
        pass_data = json.loads(res_pass["content"][0]["text"])
        assert "token" in pass_data
        assert pass_data["direct_url"].startswith("/comic/local/mcp_test_comic/read/5?temp_token=")
        assert pass_data["direct_path"].startswith("/comic/local/mcp_test_comic/read/5?temp_token=")
        assert pass_data["direct_url"] == pass_data["direct_path"]

        # 4b. create_direct_pass with base_url argument
        res_pass_base = asyncio.run(
            execute_tool(
                "create_direct_pass",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "page_index": 5,
                    "ttl_seconds": 3600,
                    "base_url": "https://comic.test/",
                },
            )
        )
        assert not res_pass_base["isError"]
        pass_data_base = json.loads(res_pass_base["content"][0]["text"])
        assert pass_data_base["direct_url"].startswith(
            "https://comic.test/comic/local/mcp_test_comic/read/5?temp_token="
        )
        assert pass_data_base["direct_path"].startswith("/comic/local/mcp_test_comic/read/5?temp_token=")

        # 4c. create_direct_pass with PUBLIC_URL env (must also override caller-supplied base_url)
        with patch("app.routers.mcp.PUBLIC_URL", "https://env-manga.example.com"):
            res_pass_env = asyncio.run(
                execute_tool(
                    "create_direct_pass",
                    {
                        "source": "local",
                        "source_id": "mcp_test_comic",
                        "page_index": 5,
                    },
                )
            )
            assert not res_pass_env["isError"]
            pass_data_env = json.loads(res_pass_env["content"][0]["text"])
            assert pass_data_env["direct_url"].startswith(
                "https://env-manga.example.com/comic/local/mcp_test_comic/read/5?temp_token="
            )

            res_pass_override = asyncio.run(
                execute_tool(
                    "create_direct_pass",
                    {
                        "source": "local",
                        "source_id": "mcp_test_comic",
                        "page_index": 5,
                        "base_url": "https://attacker-override.example.org",
                    },
                )
            )
            assert not res_pass_override["isError"]
            pass_data_override = json.loads(res_pass_override["content"][0]["text"])
            assert pass_data_override["direct_url"].startswith(
                "https://env-manga.example.com/comic/local/mcp_test_comic/read/5?temp_token="
            )

        # 4d. create_direct_pass with invalid malicious base_url
        res_pass_bad = asyncio.run(
            execute_tool(
                "create_direct_pass",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "page_index": 5,
                    "base_url": "javascript:alert(1)",
                },
            )
        )
        assert res_pass_bad["isError"]
        assert "base_url 必须是以 http:// 或 https:// 开头的合法基准地址" in res_pass_bad["content"][0]["text"]

        # 4e. create_direct_pass with CRLF / whitespace in base_url
        res_pass_crlf = asyncio.run(
            execute_tool(
                "create_direct_pass",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "base_url": "https://example.com\r\nX-Bad: 1",
                },
            )
        )
        assert res_pass_crlf["isError"]
        assert "base_url 包含非法空白字符" in res_pass_crlf["content"][0]["text"]

        # 4f. create_direct_pass with missing hostname
        res_pass_nohost = asyncio.run(
            execute_tool(
                "create_direct_pass",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "base_url": "http://:80",
                },
            )
        )
        assert res_pass_nohost["isError"]
        assert "base_url 必须是以 http:// 或 https:// 开头的合法基准地址" in res_pass_nohost["content"][0]["text"]

        # Verify pass in DB
        dp = get_direct_pass(pass_data["token"])
        assert dp is not None
        assert dp["source"] == "local"
        assert dp["source_id"] == "mcp_test_comic"

        # 5. search_by_image
        with patch("app.routers.mcp.check_imsearch_status") as mock_im_status:
            # 5a. Offline sidecar
            mock_im_status.return_value = {"available": False}
            res_offline = asyncio.run(
                execute_tool("search_by_image", {"image_base64": base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()})
            )
            assert res_offline["isError"]
            assert "以图搜图服务未启动" in res_offline["content"][0]["text"]

            # 5b. Invalid format
            mock_im_status.return_value = {"available": True}
            res_bad_fmt = asyncio.run(
                execute_tool("search_by_image", {"image_base64": base64.b64encode(b"not-an-image").decode()})
            )
            assert res_bad_fmt["isError"]
            assert "不支持的图片格式" in res_bad_fmt["content"][0]["text"]

            # 5b2. Corrupt AVIF surfaces error instead of silently returning 0 hits
            corrupt_avif = b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00mif1avifcorrupt"
            res_bad_avif = asyncio.run(
                execute_tool("search_by_image", {"image_base64": base64.b64encode(corrupt_avif).decode()})
            )
            assert res_bad_avif["isError"]
            assert "AVIF" in res_bad_avif["content"][0]["text"]

            # 5c. Valid image with mocked search_imsearch
            with patch("app.routers.mcp.search_imsearch") as mock_im_search:
                from app.models import ImageSearchItem

                mock_im_search.return_value = [
                    ImageSearchItem(source="local", source_id="mcp_test_comic", page_index=1, is_cover=True, score=0.95)
                ]
                res_valid = asyncio.run(
                    execute_tool(
                        "search_by_image", {"image_base64": base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()}
                    )
                )
                assert not res_valid["isError"]
                match_data = json.loads(res_valid["content"][0]["text"])
                assert match_data["total_matched"] == 1
                assert match_data["hits"][0]["source_id"] == "mcp_test_comic"
                assert match_data["hits"][0]["title"] == "MCP 测试漫画特刊"

                # Negative limit is clamped to >= 1 instead of Python negative-slice raw_results[:-1]
                res_neg_limit = asyncio.run(
                    execute_tool(
                        "search_by_image",
                        {"image_base64": base64.b64encode(b"\xff\xd8\xff\xe0fake").decode(), "limit": -1},
                    )
                )
                assert not res_neg_limit["isError"]
                assert json.loads(res_neg_limit["content"][0]["text"])["total_matched"] == 1

                # Unexpected internal RuntimeError is sanitized without leaking internal trace text
                mock_im_search.side_effect = RuntimeError("internal-secret-db-path:/var/secret")
                res_internal_err = asyncio.run(
                    execute_tool(
                        "search_by_image",
                        {"image_base64": base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()},
                    )
                )
                assert res_internal_err["isError"]
                assert "internal-secret-db-path" not in res_internal_err["content"][0]["text"]

            # 5d. Oversized Base64 string rejected BEFORE base64.b64decode runs
            from app.imsearch import MAX_SEARCH_IMAGE_SIZE, try_acquire_image_search_slot

            oversized_chars = (MAX_SEARCH_IMAGE_SIZE * 4) // 3 + 5000
            with patch("app.routers.mcp.base64.b64decode") as spy_b64:
                res_huge = asyncio.run(execute_tool("search_by_image", {"image_base64": "A" * oversized_chars}))
                assert res_huge["isError"]
                assert "图片体积超过" in res_huge["content"][0]["text"]
                assert spy_b64.call_count == 0

            # 5e. Busy concurrency gate returns friendly busy error without invoking search_imsearch
            import threading

            with (
                patch("app.imsearch._IMAGE_SEARCH_SLOTS", threading.BoundedSemaphore(2)),
                patch("app.routers.mcp.search_imsearch") as spy_imsearch,
            ):
                with try_acquire_image_search_slot(), try_acquire_image_search_slot():
                    res_busy = asyncio.run(
                        execute_tool(
                            "search_by_image",
                            {"image_base64": base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()},
                        )
                    )
                    assert res_busy["isError"]
                    assert "繁忙" in res_busy["content"][0]["text"]
                    assert spy_imsearch.call_count == 0
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_resources_and_prompts():
    tmp_dir = setup_test_env()
    try:
        # 1. resources/list
        r_list = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 10,
                    "method": "resources/list",
                }
            )
        )
        assert r_list is not None
        uris = [r["uri"] for r in r_list["result"]["resources"]]
        assert "shelf://stats" in uris
        assert "shelf://providers" in uris

        # 2. resources/read
        r_read = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 11,
                    "method": "resources/read",
                    "params": {"uri": "shelf://stats"},
                }
            )
        )
        assert r_read is not None
        assert "contents" in r_read["result"]

        # 3. prompts/list & get
        p_list = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 12,
                    "method": "prompts/list",
                }
            )
        )
        assert p_list is not None
        assert len(p_list["result"]["prompts"]) >= 2

        p_get = asyncio.run(
            process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 13,
                    "method": "prompts/get",
                    "params": {"name": "find_comic_by_scene", "arguments": {"clue": "最后的波纹"}},
                }
            )
        )
        assert p_get is not None
        assert "messages" in p_get["result"]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_http_direct_rpc_and_sandbox_middleware():
    tmp_dir = setup_test_env()
    auth_mod.AUTH_SECRET = "super-secret-curator-key"

    try:
        # 1a. Direct JSON-RPC endpoint without auth -> 401 Unauthorized
        req_rpc_unauth = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            json_body={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": "get_shelf_stats", "arguments": {}},
            },
        )
        try:
            asyncio.run(mcp_direct_rpc_endpoint(req_rpc_unauth))
            assert False, "Should raise HTTPException 401 when unauthenticated"
        except Exception as exc:
            from fastapi import HTTPException

            assert isinstance(exc, HTTPException)
            assert exc.status_code == 401

        # 1b. Direct JSON-RPC endpoint with curator Bearer token -> 200 OK
        req_rpc = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            headers={"Authorization": "Bearer super-secret-curator-key"},
            json_body={
                "jsonrpc": "2.0",
                "id": 42,
                "method": "tools/call",
                "params": {
                    "name": "get_shelf_stats",
                    "arguments": {},
                },
            },
        )
        rpc_resp = asyncio.run(mcp_direct_rpc_endpoint(req_rpc))
        assert rpc_resp.status_code == 200
        rpc_json = json.loads(rpc_resp.body.decode("utf-8"))
        assert rpc_json["id"] == 42
        assert "result" in rpc_json

        # 1b2. Oversized HTTP body (via Content-Length or chunked stream) returns 413 before json.loads
        from starlette.requests import Request as StarletteRequest

        req_huge_cl = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            headers={
                "Authorization": "Bearer super-secret-curator-key",
                "Content-Length": str(50 * 1024 * 1024),
            },
        )
        resp_huge_cl = asyncio.run(mcp_direct_rpc_endpoint(req_huge_cl))
        assert resp_huge_cl.status_code == 413

        chunks_read = 0

        async def _chunked_bomb_receive():
            nonlocal chunks_read
            chunks_read += 1
            return {"type": "http.request", "body": b"x" * 1024, "more_body": True}

        chunked_req = StarletteRequest(
            {
                "type": "http",
                "method": "POST",
                "path": "/api/mcp/rpc",
                "headers": [(b"authorization", b"Bearer super-secret-curator-key")],
                "query_string": b"",
                "client": ("127.0.0.1", 12345),
            },
            receive=_chunked_bomb_receive,
        )
        with patch("app.routers.mcp._MAX_MCP_BODY_BYTES", 2048):
            resp_chunked = asyncio.run(mcp_direct_rpc_endpoint(chunked_req))
            assert resp_chunked.status_code == 413
            assert chunks_read == 3  # stops immediately after exceeding 2048 bytes!

        # 1c. Direct JSON-RPC endpoint with X-Machine-Token -> 401：机器密钥只给 OCR 流水线用
        from fastapi import HTTPException

        config_mod.MACHINE_TOKEN = "dedicated-machine-key"
        auth_mod.MACHINE_TOKEN = "dedicated-machine-key"
        req_rpc_machine = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            headers={"X-Machine-Token": "dedicated-machine-key"},
            json_body={
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": "get_shelf_stats",
                    "arguments": {},
                },
            },
        )
        try:
            asyncio.run(mcp_direct_rpc_endpoint(req_rpc_machine))
            assert False, "机器密钥打开了 MCP，按馆长视角能读到隐藏本台词"
        except HTTPException as exc:
            assert exc.status_code == 401
        clear_ip_login_failures("127.0.0.1")
        auth_mod.MACHINE_TOKEN = ""
        config_mod.MACHINE_TOKEN = ""

        # 2. Single-Book Sandbox Verification
        # Create direct pass for 'local/mcp_test_comic'
        pass_info = create_direct_pass(source="local", source_id="mcp_test_comic", page_index=3, ttl_seconds=1800)
        temp_token = pass_info["token"]

        # 2a. Direct pass login via /api/auth/login (ADR 0044: HttpOnly cookie only, token == "")
        from fastapi import Response

        from app.models import LoginRequest
        from app.routers.auth import auth_login

        direct_http_resp = Response()
        login_resp = auth_login(
            LoginRequest(secret=temp_token),
            req_rpc_unauth,
            direct_http_resp,
        )
        assert login_resp.ok is True
        assert login_resp.token == ""
        assert login_resp.role == "guest"
        assert login_resp.user_id == "direct:local:mcp_test_comic"
        assert login_resp.username == "临时单本读者"

        # 2b. Requesting allowed comic detail with temp_token -> 200 OK (passed through AuthAndSecurityMiddleware)
        async def _call_mw(
            path: str,
            method: str = "GET",
            headers: dict[str, str] | None = None,
            query_params: dict[str, str] | None = None,
        ) -> tuple[int, bytes, bool]:
            from urllib.parse import urlencode

            called = False

            async def _downstream(_scope, _receive, send):
                nonlocal called
                called = True
                await send({"type": "http.response.start", "status": 200, "headers": []})
                await send({"type": "http.response.body", "body": b'{"status":"ok"}'})

            status = 0
            body = bytearray()

            async def _receive():
                return {"type": "http.request", "body": b"", "more_body": False}

            async def _send(msg):
                nonlocal status
                if msg["type"] == "http.response.start":
                    status = msg["status"]
                elif msg["type"] == "http.response.body":
                    body.extend(msg.get("body", b""))

            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": method,
                "scheme": "http",
                "path": path,
                "raw_path": path.encode("utf-8"),
                "query_string": urlencode(query_params or {}).encode("utf-8"),
                "headers": [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in (headers or {}).items()],
                "client": ("127.0.0.1", 12345),
                "server": ("testserver", 80),
                "state": {},
            }
            await AuthAndSecurityMiddleware(_downstream)(scope, _receive, _send)
            return status, bytes(body), called

        status_ok, _body_ok, next_called = asyncio.run(
            _call_mw("/api/library/local/mcp_test_comic", query_params={"temp_token": temp_token})
        )
        assert status_ok == 200 and next_called is True

        # 2b-2. Requesting metadata outside single-book sandbox (e.g. /api/providers) -> 403 Forbidden
        status_prov, _body_prov, next_called = asyncio.run(
            _call_mw("/api/providers", query_params={"temp_token": temp_token})
        )
        assert next_called is False and status_prov == 403

        # 2c. Requesting shelf index /api/library with temp_token -> 403 Forbidden (Blocked from seeing full library)
        status_blocked, body_blocked, next_called = asyncio.run(
            _call_mw("/api/library", query_params={"temp_token": temp_token})
        )
        assert next_called is False and status_blocked == 403
        blocked_json = json.loads(body_blocked.decode("utf-8"))
        assert "临时直达通行证仅限阅读指定画集" in blocked_json.get("detail", "")

        # 2d. Requesting other comic with temp_token -> 403 Forbidden
        status_other, _body_other, next_called = asyncio.run(
            _call_mw("/api/library/jm/999999", query_params={"temp_token": temp_token})
        )
        assert next_called is False and status_other == 403

        # 2e. Direct pass rate limiting on reading page binary endpoint (/file)
        from app.abuse import _guest_rate_buckets
        from app.db.passes import get_direct_pass

        status_file, _body_file, next_called = asyncio.run(
            _call_mw("/api/library/local/mcp_test_comic/pages/1/file", query_params={"temp_token": temp_token})
        )
        assert next_called is True and status_file == 200

        # Simulate exhausted rate-limiting token bucket for this direct reader (keyed by direct_pass:<id>)
        dp_record = get_direct_pass(temp_token)
        assert dp_record is not None
        rate_key = f"direct_pass:{dp_record['id']}"
        assert rate_key in _guest_rate_buckets
        _guest_rate_buckets[rate_key].tokens = 0.0
        status_limited, _body_limited, next_called = asyncio.run(
            _call_mw("/api/library/local/mcp_test_comic/pages/1/file", query_params={"temp_token": temp_token})
        )
        assert next_called is False and status_limited == 429

        # 3. Machine token least-privilege write permission tests
        config_mod.MACHINE_TOKEN = "dedicated-machine-key"
        auth_mod.MACHINE_TOKEN = "dedicated-machine-key"
        try:
            # 3a. Allowed write: local create
            status_write_ok, _body_w, next_called = asyncio.run(
                _call_mw(
                    "/api/library/local/create",
                    method="POST",
                    headers={"X-Machine-Token": "dedicated-machine-key"},
                )
            )
            assert next_called is True and status_write_ok == 200

            # 3b. Disallowed write: DELETE library comic -> 403 Forbidden
            status_del, _body_d, next_called = asyncio.run(
                _call_mw(
                    "/api/library/local/mcp_test_comic",
                    method="DELETE",
                    headers={"X-Machine-Token": "dedicated-machine-key"},
                )
            )
            assert next_called is False and status_del == 403
        finally:
            auth_mod.MACHINE_TOKEN = ""
            config_mod.MACHINE_TOKEN = ""

    finally:
        auth_mod.AUTH_SECRET = ""
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_dialogue_deep_link_and_story_context():
    """MCP 臂必须被断言：台词直达链接要真能高亮，取料出口要守三条边界纪律。"""
    tmp_dir = setup_test_env()
    old_data_dir = db_mod.get_data_dir()
    try:
        db_mod.set_data_dir(tmp_dir)
        comic_dir = tmp_dir / "library" / "local" / "mcp_test_comic"
        pages = comic_dir / "pages"
        pages.mkdir(parents=True, exist_ok=True)
        (comic_dir / "album.json").write_text(
            json.dumps({"source": "local", "source_id": "mcp_test_comic", "page_count": 20}),
            encoding="utf-8",
        )
        (pages / "00005.ocr.json").write_text(
            json.dumps(
                {
                    "version": 1,
                    "engine": "rapidocr",
                    "bubbles": [
                        {"id": 1, "order": 1, "box": [0.1, 0.1, 0.2, 0.4], "text": "老师我真的很喜欢你"},
                        {"id": 2, "order": 2, "box": [0.3, 0.2, 0.4, 0.6], "text": "我也最喜欢你了老师"},
                        {"id": 3, "order": 3, "box": [0.5, 0.3, 0.6, 0.7], "text": "今天天气不错啊"},
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        assert db_mod.sync_comic_dialogues("local", "mcp_test_comic") == 3

        # 1. 台词直达链接：阅读器只认 bubble_box / bubble_boxes / highlight_bubble，
        #    历史版本在这里拼 ?bubble=<气泡 id>，签发的链接永远画不出高亮框
        res = asyncio.run(execute_tool("search_by_dialogue", {"text": "喜欢你", "limit": 5}))
        assert res["isError"] is False
        payload = json.loads(res["content"][0]["text"])
        assert payload["total_matched"] == 1, f"同页两句命中应聚合成一行: {payload}"
        hit = payload["hits"][0]
        url = hit["reader_url"]
        from urllib.parse import parse_qs, urlsplit

        params = parse_qs(urlsplit(url).query)
        assert {"bubble_box", "bubble_boxes", "highlight_bubble"} <= set(params), (
            f"直达链接参数不全，点进去不会有高亮: {url}"
        )
        assert "bubble" not in params, f"已废弃的气泡 id 参数不得再签发: {url}"
        assert params["highlight_bubble"] == ["1"]
        assert hit["bubble_count"] == 2 and len(hit["other_boxes"]) == 1

        # 2. 取料出口：按页码+阅读顺序出原始台词流，不收关键词、不带展示态、撞预算要回报
        ctx = asyncio.run(
            execute_tool(
                "get_story_context",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "page_start": 5,
                    "page_end": 6,
                    "budget_lines": 2,
                },
            )
        )
        assert ctx["isError"] is False
        cp = json.loads(ctx["content"][0]["text"])
        assert [ln["text"] for ln in cp["lines"]] == ["老师我真的很喜欢你", "我也最喜欢你了老师"]
        assert cp["truncated"] is True
        assert cp["requested_pages"] == [5, 6]
        assert "<mark>" not in ctx["content"][0]["text"], "展示态标签不得进入取料物料"
        assert "snippet" not in cp["lines"][0]
        assert [b["line_id"] for b in cp["boxes"]] == [ln["line_id"] for ln in cp["lines"]]

        # 3. 边界：缺页号、非整数页号都要明确报错，而不是静默返回空物料
        bad = asyncio.run(
            execute_tool(
                "get_story_context",
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "page_start": "abc",
                    "page_end": 6,
                },
            )
        )
        assert bad["isError"] is True
        missing = asyncio.run(execute_tool("get_story_context", {"source": "local"}))
        assert missing["isError"] is True
        # 书不在库里要明说，不能回一份空物料让 agent 误以为"这本没台词"
        ghost = asyncio.run(
            execute_tool(
                "get_story_context",
                {
                    "source": "local",
                    "source_id": "no_such_comic",
                    "page_start": 1,
                    "page_end": 2,
                },
            )
        )
        assert ghost["isError"] is True and "不存在" in ghost["content"][0]["text"]
        assert cp["title"] == "MCP 测试漫画特刊"

        # 4. 查询长度与 REST 的 q 同为 200 字上限
        too_long = asyncio.run(execute_tool("search_by_dialogue", {"text": "喜" * 201}))
        assert too_long["isError"] is True
        too_long = asyncio.run(execute_tool("search_by_meaning", {"meaning": "喜" * 201}))
        assert too_long["isError"] is True
    finally:
        db_mod.set_data_dir(old_data_dir)
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_scoped_credential_and_hidden_book_refusal():
    """机器密钥永远进不了 MCP（有无子凭据都一样）；对访客隐藏的本子不许经 MCP 变成公开链接。"""
    from unittest.mock import patch

    from fastapi import HTTPException

    import app.abuse as abuse_mod

    tmp_dir = setup_test_env()
    auth_mod.AUTH_SECRET = "super-secret-curator-key"
    config_mod.MACHINE_TOKEN = "dedicated-machine-key"
    auth_mod.MACHINE_TOKEN = "dedicated-machine-key"
    clear_ip_login_failures("127.0.0.1")

    def rpc(headers):
        req = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            headers=headers,
            json_body={
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {"name": "get_shelf_stats", "arguments": {}},
            },
        )
        return asyncio.run(mcp_direct_rpc_endpoint(req))

    try:
        for scoped in ("", "agent-scoped-key"):
            mcp_mod.MCP_TOKEN = scoped
            clear_ip_login_failures("127.0.0.1")
            try:
                rpc({"X-Machine-Token": "dedicated-machine-key"})
                assert False, f"MCP_TOKEN={scoped!r} 时机器密钥仍打得开 MCP，能按馆长视角读到隐藏本"
            except HTTPException as exc:
                assert exc.status_code == 401
            assert len(abuse_mod._login_failed_history.get("127.0.0.1", [])) == 1, (
                "机器密钥被拒却没记 IP 失败，挡不住对 MCP 的反复猜测"
            )
        clear_ip_login_failures("127.0.0.1")

        assert rpc({"Authorization": "Bearer agent-scoped-key"}).status_code == 200
        assert rpc({"Authorization": "Bearer super-secret-curator-key"}).status_code == 200

        args = {"source": "local", "source_id": "mcp_test_comic", "page_index": 3}
        minted = mcp_mod._tool_create_direct_pass(args)
        assert minted["isError"] is False
        assert json.loads(minted["content"][0]["text"])["token"], "可见本被误伤，签不出链接"

        orig_load = mcp_mod.store.load_meta

        def hidden(source, source_id):
            meta = orig_load(source, source_id)
            meta.hidden_from_guest = True
            return meta

        with patch.object(mcp_mod.store, "load_meta", side_effect=hidden):
            try:
                mcp_mod._tool_create_direct_pass(args)
                assert False, "对访客隐藏的本子仍然经 MCP 签出了直达阅读链接"
            except ValueError as exc:
                assert "隐藏" in str(exc), exc
        print("  ✓ MCP scoped credential and hidden-book mint refusal passed")
    finally:
        mcp_mod.MCP_TOKEN = ""
        auth_mod.AUTH_SECRET = ""
        auth_mod.MACHINE_TOKEN = ""
        config_mod.MACHINE_TOKEN = ""
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_handshake_url_is_credential_free_and_failures_get_locked():
    """握手 URL 不许回显凭据；活会话凭 session_id 续话；认不出的会话直接 404；反复试错要进 IP 锁。"""
    from fastapi import HTTPException

    import app.abuse as abuse_mod

    tmp_dir = setup_test_env()
    auth_mod.AUTH_SECRET = "super-secret-curator-key"
    agent_ip = "203.0.113.9"
    stranger_ip = "203.0.113.10"

    def from_ip(req, ip):
        req.client = type("Client", (), {"host": ip})()
        return req

    async def flow():
        # 1. 客户端用查询串上来了，服务端也不许把它抄回握手 URL（反代日志会长期留着它）
        sse_req = from_ip(
            make_mock_request(
                path="/api/mcp/sse",
                headers={"Authorization": "Bearer super-secret-curator-key"},
                query_params={"token": "super-secret-curator-key"},
            ),
            agent_ip,
        )
        resp = await mcp_sse_endpoint(sse_req)
        gen = resp.body_iterator
        handshake = await anext(gen)
        assert "session_id=" in handshake, f"握手没给出消息端点: {handshake}"
        assert "token=" not in handshake, f"握手 URL 回显了凭据，会进访问日志: {handshake}"
        session_id = handshake.split("session_id=")[1].strip().split("&")[0]

        payload = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "get_shelf_stats", "arguments": {}},
        }
        # 2. 只带 session_id、不带任何凭据也认（凭据已从 URL 拿掉，这是唯一能续话的路径）
        ok = await mcp_messages_endpoint(
            from_ip(
                make_mock_request(
                    path="/api/mcp/messages", method="POST", json_body=payload, query_params={"session_id": session_id}
                ),
                agent_ip,
            ),
            session_id,
        )
        assert ok.status_code == 202, f"活会话续话被拒: {ok.status_code}"

        # 3. 认不出的 session 直接 404，不验凭据也不计失败：服务重启后客户端拿旧 session_id 续话，
        #    不该几条消息就把自己的 IP 锁住
        try:
            await mcp_messages_endpoint(
                from_ip(make_mock_request(path="/api/mcp/messages", method="POST", json_body=payload), stranger_ip),
                "deadbeefdeadbeefdeadbeefdeadbeef",
            )
            assert False, "认不出的会话应当 404"
        except HTTPException as exc:
            assert exc.status_code == 404, exc.status_code
        assert stranger_ip not in abuse_mod._login_failed_history, "认不出的会话被记成了凭据失败"

        await gen.aclose()

        # Pre-establish an active curator browser session on the same IP before MCP lockout
        established_sess = db_mod.create_curator_session(
            client_ip=agent_ip,
            current_secret="super-secret-curator-key",
        )

        # 4. 反复试错要撞锁：与 /api/auth/login 共享同一套归一化 IP 锁（杜绝 REST+MCP 双倍试错预算）
        for i in range(10):
            if i == 9:
                # 猜到第 9 次时用正确凭据成功一次：成功不许清零计数，否则可以无限猜下去
                await mcp_direct_rpc_endpoint(
                    from_ip(
                        make_mock_request(
                            path="/api/mcp/rpc",
                            method="POST",
                            headers={"Authorization": "Bearer super-secret-curator-key"},
                            json_body=payload,
                        ),
                        agent_ip,
                    )
                )
            try:
                await mcp_direct_rpc_endpoint(
                    from_ip(
                        make_mock_request(
                            path="/api/mcp/rpc",
                            method="POST",
                            headers={"Authorization": f"Bearer guess-me-maybe-{i}"},
                            json_body=payload,
                        ),
                        agent_ip,
                    )
                )
                assert False, f"第 {i + 1} 次错凭据本该被拒"
            except HTTPException as exc:
                expected_status = 429 if i == 9 else 401
                assert exc.status_code == expected_status, (i, exc.status_code)
                if expected_status == 429:
                    assert exc.headers is not None and exc.headers.get("Retry-After") == "300"

        try:
            await mcp_direct_rpc_endpoint(
                from_ip(
                    make_mock_request(
                        path="/api/mcp/rpc",
                        method="POST",
                        headers={"Authorization": "Bearer super-secret-curator-key"},
                        json_body=payload,
                    ),
                    agent_ip,
                )
            )
            assert False, "锁还没生效：10 个不同的错凭据（中间夹一次成功）仍然没人管"
        except HTTPException as exc:
            assert exc.status_code == 429, exc.status_code
            assert exc.headers.get("Retry-After") == "300"

        assert abuse_mod.is_ip_login_locked(agent_ip), "MCP 失败未与全站共享统一 IP 锁"
        # 已建立的浏览器馆长会话（cs_curator_* Cookie）在同 IP 被锁期间仍正常放行，不被连带锁死
        web_req = from_ip(
            make_mock_request(
                path="/api/library",
                cookies={auth_mod.COOKIE_NAME: established_sess},
            ),
            agent_ip,
        )
        assert auth_mod.resolve_request_auth(web_req)[2] == "admin"

    try:
        asyncio.run(flow())
        print("  ✓ MCP credential-free handshake and failure lockout passed")
    finally:
        clear_ip_login_failures(agent_ip)
        auth_mod.AUTH_SECRET = ""
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_handlers_run_off_event_loop():
    """工具与资源都是同步阻塞调用，必须丢进线程池：服务只有一个 worker，占着事件循环就卡住全站与所有 SSE。"""
    import threading
    from unittest.mock import patch

    seen: list[threading.Thread] = []

    def probe(*_args):
        seen.append(threading.current_thread())
        return {"content": [], "isError": False}

    with (
        patch.dict(mcp_mod.TOOL_HANDLERS, {"get_shelf_stats": probe}),
        patch.dict(mcp_mod.RESOURCE_HANDLERS, {"shelf://stats": probe}),
    ):
        asyncio.run(execute_tool("get_shelf_stats", {}))
        asyncio.run(mcp_mod.read_resource("shelf://stats"))
    assert len(seen) == 2 and threading.main_thread() not in seen, "MCP 处理器仍在事件循环线程上同步执行"
    print("  ✓ MCP handlers run off the event loop passed")


def test_mcp_search_by_meaning_forwards_reason():
    """语义工具必须把 available / reason 原样交给 agent：没走检索与"库里没有"在回包上要长得不一样。"""
    from unittest.mock import patch

    calls: list[dict] = []

    def fake(**kwargs):
        calls.append(kwargs)
        return fake.out

    def run(args: dict) -> dict:
        res = asyncio.run(execute_tool("search_by_meaning", args))
        assert res["isError"] is False, res
        return json.loads(res["content"][0]["text"])

    with patch.object(mcp_mod, "search_dialogues_semantic", fake):
        fake.out = {"results": [], "available": False, "reason": "encoder_unavailable"}
        off = run({"meaning": "告白"})
        assert off["available"] is False and off["reason"] == "encoder_unavailable" and off["hint"], off

        fake.out = {"results": [], "available": True, "reason": "query_too_short"}
        short = run({"meaning": "告"})
        assert short["available"] is True and short["reason"] == "query_too_short" and short["hint"], short

        fake.out = {
            "results": [
                {
                    "source": "local",
                    "source_id": "mcp_test_comic",
                    "page_index": 3,
                    "bubble_id": 1,
                    "text": "我喜欢你",
                    "box": [0.1, 0.2, 0.3, 0.4],
                    "similarity": 0.8123,
                }
            ],
            "available": True,
            "reason": "",
        }
        ok = run({"meaning": "告白", "limit": 500})
        assert ok["reason"] == "" and "hint" not in ok and ok["total_matched"] == 1, ok
        assert ok["hits"][0]["reader_url"].startswith("/comic/local/mcp_test_comic/read/3?"), ok["hits"][0]
        assert "跨查询可比" not in ok["scoring"] and "余弦相似度" in ok["scoring"], ok["scoring"]
    assert calls[-1]["limit"] == 50, f"limit 没按 schema 夹到 50: {calls[-1]}"
    print("  ✓ MCP search_by_meaning forwards available/reason passed")


def test_mcp_tool_rate_limiting():
    """MCP 工具执行入口必须受到频控保护，超限时优雅返回错误并标明 isError=True。"""
    from app.abuse import clear_rate_limit

    tmp_dir = setup_test_env()
    try:
        clear_rate_limit("mcp")
        res = asyncio.run(execute_tool("get_shelf_stats", {}))
        assert res.get("isError") is not True, res

        with patch("app.routers.mcp.check_guest_rate_limit", return_value=False):
            res_limited = asyncio.run(execute_tool("get_shelf_stats", {}))
            assert res_limited.get("isError") is True
            assert "频次超限" in res_limited["content"][0]["text"]
    finally:
        clear_rate_limit("mcp")
        shutil.rmtree(tmp_dir, ignore_errors=True)
    print("  ✓ MCP tool rate limiting passed")


def test_mcp_malformed_params_are_protocol_errors_not_crashes():
    """params / arguments / name 类型不对时回协议级或工具级错误，不能抛异常变成 500。"""

    def rpc(method: str, params: Any) -> dict[str, Any]:
        res = asyncio.run(process_jsonrpc_request({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
        assert isinstance(res, dict), res
        return res

    for method, params in [
        ("tools/call", [1]),
        ("tools/call", "x"),
        ("tools/call", {"name": "get_shelf_stats", "arguments": [1]}),
        ("prompts/get", {"name": "recommend_comic", "arguments": "x"}),
        ("resources/read", [1]),
    ]:
        assert rpc(method, params)["error"]["code"] == -32602, (method, params)

    # name / uri 是不可哈希类型：按"未知工具 / 未知资源 / 未知提示词"回话
    assert rpc("tools/call", {"name": ["x"]})["result"]["isError"] is True
    assert rpc("resources/read", {"uri": ["x"]})["error"]["code"] == -32602
    assert rpc("prompts/get", {"name": ["x"]})["error"]["code"] == -32601

    # resources/read 遇到非 ValueError 内部异常时不得泄露底层堆栈/细节
    with patch("app.routers.mcp.read_resource", side_effect=RuntimeError("sqlite internal path /secret/db")):
        err_res = rpc("resources/read", {"uri": "comic://library/stats"})
        assert err_res["error"]["code"] == -32603
        assert err_res["error"]["message"] == "Internal error"

    # arguments 缺省或为 null 仍然合法
    assert "result" in rpc("prompts/get", {"name": "recommend_comic", "arguments": None})
    assert "result" in rpc("tools/list", None)
    print("  ✓ MCP malformed params handled as protocol errors")


def test_mcp_query_shelf_unhashable_args_fallback():
    """MCP query_shelf 传入不可哈希 JSON 参数（list/dict）时必须安全回退，不得抛 TypeError。"""
    tmp_dir = setup_test_env()
    try:
        res = asyncio.run(
            execute_tool(
                "query_shelf",
                {
                    "keyword": "测试",
                    "status": ["reading"],
                    "scope": [],
                    "sort": {},
                },
            )
        )
        assert res["isError"] is False, res
        data = json.loads(res["content"][0]["text"])
        assert data["total"] >= 1
        assert data["items"][0]["source_id"] == "mcp_test_comic"
        print("  ✓ MCP query_shelf unhashable JSON args fallback passed")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_batch_limits_and_query_shelf_keyword_cap():
    """MCP 批量请求受条数上限（<=20）与并发闸门（<=4）保护；resources/read 共享频控；query_shelf 限制 keyword 长度。"""
    from app.abuse import clear_rate_limit

    tmp_dir = setup_test_env()
    try:
        clear_rate_limit("mcp")

        # 1. Batch at exact cap (20) succeeds
        batch_ok = [{"jsonrpc": "2.0", "id": i, "method": "ping"} for i in range(mcp_mod._MAX_MCP_BATCH_SIZE)]
        res_ok = asyncio.run(process_jsonrpc_request(batch_ok))
        assert isinstance(res_ok, list) and len(res_ok) == mcp_mod._MAX_MCP_BATCH_SIZE

        # 2. Batch exceeding cap (>20) is rejected with -32600 without executing items
        batch_over = [{"jsonrpc": "2.0", "id": i, "method": "ping"} for i in range(mcp_mod._MAX_MCP_BATCH_SIZE + 1)]
        with patch("app.routers.mcp._process_single_jsonrpc_request", new_callable=AsyncMock) as spy_single:
            res_over = asyncio.run(process_jsonrpc_request(batch_over))
            assert isinstance(res_over, dict)
            assert res_over["id"] is None
            assert res_over["error"]["code"] == -32600
            assert spy_single.call_count == 0

        # 3. Batch execution concurrency is bounded by _MAX_MCP_BATCH_CONCURRENCY (4)
        active = 0
        max_active = 0

        async def _slow_single(req: Any) -> dict[str, Any]:
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            try:
                await asyncio.sleep(0.01)
                return {"jsonrpc": "2.0", "id": req["id"], "result": {}}
            finally:
                active -= 1

        with patch("app.routers.mcp._process_single_jsonrpc_request", side_effect=_slow_single):
            batch_conc = [{"jsonrpc": "2.0", "id": i, "method": "ping"} for i in range(12)]
            res_conc = asyncio.run(process_jsonrpc_request(batch_conc))
            assert isinstance(res_conc, list) and len(res_conc) == 12
            assert 1 <= max_active <= mcp_mod._MAX_MCP_BATCH_CONCURRENCY

        # 4. resources/read enforces shared MCP rate limit
        with patch("app.routers.mcp.check_guest_rate_limit", return_value=False):
            res_rl = asyncio.run(
                process_jsonrpc_request(
                    {"jsonrpc": "2.0", "id": 77, "method": "resources/read", "params": {"uri": "shelf://stats"}}
                )
            )
            assert isinstance(res_rl, dict)
            assert res_rl["error"]["code"] == -32000

        # 5. query_shelf caps keyword length at _MAX_QUERY_CHARS (200) and rejects non-string keyword
        res_kw_ok = asyncio.run(execute_tool("query_shelf", {"keyword": "a" * mcp_mod._MAX_QUERY_CHARS}))
        assert res_kw_ok["isError"] is False, res_kw_ok

        res_kw_over = asyncio.run(execute_tool("query_shelf", {"keyword": "a" * (mcp_mod._MAX_QUERY_CHARS + 1)}))
        assert res_kw_over["isError"] is True
        assert str(mcp_mod._MAX_QUERY_CHARS) in res_kw_over["content"][0]["text"]

        res_kw_type = asyncio.run(execute_tool("query_shelf", {"keyword": ["bad"]}))
        assert res_kw_type["isError"] is True
        assert "字符串" in res_kw_type["content"][0]["text"]

        print("  ✓ MCP batch cap, concurrency semaphore, resource rate limit, and keyword cap passed")
    finally:
        clear_rate_limit("mcp")
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_http_rpc_notifications_return_empty_204():
    """HTTP JSON-RPC 通知与纯通知批量请求必须返回真正空体 204（禁止 JSONResponse 序列化 b'null' 触发 h11 协议错）。"""
    from fastapi.testclient import TestClient

    import app.main as main_mod

    old_secret = auth_mod.AUTH_SECRET
    auth_mod.AUTH_SECRET = "super-secret-curator-key"
    client = TestClient(main_mod.app)
    headers = {"Authorization": "Bearer super-secret-curator-key"}

    try:
        single_notification = {"jsonrpc": "2.0", "method": "notifications/initialized"}
        batch_notifications = [
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "method": "notifications/cancelled"},
        ]

        for endpoint in ("/api/mcp/rpc", "/mcp"):
            resp_single = client.post(endpoint, json=single_notification, headers=headers)
            assert resp_single.status_code == 204, (endpoint, resp_single.status_code, resp_single.content)
            assert resp_single.content == b"", (endpoint, resp_single.content)

            resp_batch = client.post(endpoint, json=batch_notifications, headers=headers)
            assert resp_batch.status_code == 204, (endpoint, resp_batch.status_code, resp_batch.content)
            assert resp_batch.content == b"", (endpoint, resp_batch.content)

        print("  ✓ MCP HTTP RPC 204 empty-body notifications passed")
    finally:
        auth_mod.AUTH_SECRET = old_secret


def test_mcp_auth_async_safe_json_and_sort_schema():
    """验证 _require_mcp_auth_async 零 SQLite 快路径与隔离锁、畸形 JSON 列安全降级、以及 query_shelf sort schema 对齐。"""
    from fastapi import HTTPException

    import app.abuse as abuse_mod
    from app.db import index as index_mod
    from app.db import passes as passes_mod

    tmp_dir = setup_test_env()
    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg = config_mod.AUTH_SECRET
    orig_mcp = mcp_mod.MCP_TOKEN
    ip = "203.0.113.55"

    try:
        # 1. query_shelf sort enum strictly matches index._SORT_PRIMARY_CLAUSES
        query_shelf_tool = next(t for t in mcp_mod.MCP_TOOLS if t["name"] == "query_shelf")
        sort_enum = query_shelf_tool["inputSchema"]["properties"]["sort"]["enum"]
        assert sort_enum == ["recent", "title", "pages", "cached"]
        assert set(sort_enum) == set(index_mod._SORT_PRIMARY_CLAUSES)

        # 2. _require_mcp_auth_async: MCP_TOKEN and AUTH_SECRET fast-paths trigger zero SQLite reads,
        #    while browser cs_curator_* session tokens MUST be rejected with 401 (ADR 0044)
        auth_mod.AUTH_SECRET = "async-curator-secret"
        config_mod.AUTH_SECRET = "async-curator-secret"
        mcp_mod.MCP_TOKEN = "async-mcp-token"
        clear_ip_login_failures(ip)

        for valid_tok in ("async-mcp-token", "async-curator-secret"):
            req_valid = make_mock_request(
                path="/api/mcp/rpc",
                method="POST",
                headers={"Authorization": f"Bearer {valid_tok}"},
            )
            req_valid.client = type("Client", (), {"host": ip})()
            with patch.object(passes_mod, "get_db", side_effect=AssertionError("MCP auth must not hit SQLite")):
                asyncio.run(mcp_mod._require_mcp_auth_async(req_valid))

        curator_sess = db_mod.create_curator_session(client_ip=ip, current_secret="async-curator-secret")
        req_sess = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            headers={"Authorization": f"Bearer {curator_sess}"},
        )
        req_sess.client = type("Client", (), {"host": ip})()
        try:
            asyncio.run(mcp_mod._require_mcp_auth_async(req_sess))
            assert False, "Browser cs_curator_* session token must be rejected on MCP (ADR 0044)"
        except HTTPException as exc:
            assert exc.status_code == 401

        # Guest device token is rejected with 401 and counted in unified IP lock bucket
        gp = db_mod.create_guest_pass("McpGuest", expires_days=7)
        dev = db_mod.register_guest_device(gp["id"], user_agent="TestUA", ip=ip)
        req_guest = make_mock_request(
            path="/api/mcp/rpc",
            method="POST",
            headers={"X-Device-Token": dev["device_token"]},
        )
        req_guest.client = type("Client", (), {"host": ip})()
        try:
            asyncio.run(mcp_mod._require_mcp_auth_async(req_guest))
            assert False, "Guest device must be rejected by _require_mcp_auth_async"
        except HTTPException as exc:
            assert exc.status_code == 401
        assert len(abuse_mod._login_failed_history.get(ip, [])) == 2

        # Trigger remaining 8 distinct wrong MCP credentials -> the 10th attempt must immediately return 429 + Retry-After
        lock_statuses: list[int] = []
        lock_retry_after = None
        for i in range(8):
            req_wrong = make_mock_request(
                path="/api/mcp/rpc",
                method="POST",
                headers={"Authorization": f"Bearer wrong-mcp-guess-{i}"},
            )
            req_wrong.client = type("Client", (), {"host": ip})()
            try:
                asyncio.run(mcp_mod._require_mcp_auth_async(req_wrong))
                assert False, "Expected HTTPException for wrong MCP token"
            except HTTPException as exc:
                lock_statuses.append(exc.status_code)
                if exc.status_code == 429 and exc.headers:
                    lock_retry_after = exc.headers.get("Retry-After")
        assert lock_statuses == [401] * 7 + [429], f"Expected 10th distinct failure to return 429, got {lock_statuses}"
        assert lock_retry_after == "300"
        clear_ip_login_failures(ip)

        # 3. Malformed JSON in authors_json / tags_json safely falls back to [] across MCP tools & resources
        assert mcp_mod._safe_json_str_list("{corrupt") == []
        assert mcp_mod._safe_json_str_list('{"not": "a list"}') == []
        assert mcp_mod._safe_json_str_list('[123, null, "", "合法标签"]') == ["123", "合法标签"]

        with db_mod.get_db() as conn:
            conn.execute(
                "UPDATE comics_index SET authors_json = '{corrupt', tags_json = '{\"bad\": 1}' "
                "WHERE source = 'local' AND source_id = 'mcp_test_comic'"
            )
            conn.commit()

        q_res = asyncio.run(execute_tool("query_shelf", {"limit": 10}))
        assert q_res["isError"] is False
        q_item = json.loads(q_res["content"][0]["text"])["items"][0]
        assert q_item["authors"] == [] and q_item["tags"] == []

        rec_res = asyncio.run(execute_tool("recommend_unread", {"limit": 5}))
        assert rec_res["isError"] is False
        rec_item = json.loads(rec_res["content"][0]["text"])["recommendations"][0]
        assert rec_item["authors"] == [] and rec_item["tags"] == []

        recent_res = asyncio.run(mcp_mod.read_resource("shelf://recent"))
        recent_items = json.loads(recent_res["contents"][0]["text"])
        assert recent_items[0]["authors"] == [] and recent_items[0]["tags"] == []

        from app.models import ImageSearchItem

        with (
            patch("app.routers.mcp.check_imsearch_status", return_value={"available": True}),
            patch(
                "app.routers.mcp.search_imsearch",
                return_value=[
                    ImageSearchItem(source="local", source_id="mcp_test_comic", page_index=1, is_cover=True, score=0.9)
                ],
            ),
        ):
            img_res = asyncio.run(
                execute_tool("search_by_image", {"image_base64": base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()})
            )
            assert img_res["isError"] is False
            assert json.loads(img_res["content"][0]["text"])["hits"][0]["authors"] == []

        print("  ✓ MCP async auth, safe JSON list fallback, and sort schema passed")
    finally:
        clear_ip_login_failures(ip)
        db_mod.invalidate_auth_session_cache()
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg
        mcp_mod.MCP_TOKEN = orig_mcp
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_mcp_rejects_session_cookie_auth():
    """MCP 端点必须禁用浏览器会话 Cookie 鉴权（仅接受显式请求头凭据），防止同机多端口跨源劫持。"""
    from fastapi import HTTPException

    tmp_dir = setup_test_env()
    orig_auth = auth_mod.AUTH_SECRET
    orig_cfg = config_mod.AUTH_SECRET
    orig_mcp = mcp_mod.MCP_TOKEN
    ip = "203.0.113.71"
    curator_sess = ""

    try:
        auth_mod.AUTH_SECRET = "mcp-cookie-guard-secret"
        config_mod.AUTH_SECRET = "mcp-cookie-guard-secret"
        mcp_mod.MCP_TOKEN = "mcp-cookie-guard-subkey"
        clear_ip_login_failures(ip)

        curator_sess = db_mod.create_curator_session(client_ip=ip, current_secret="mcp-cookie-guard-secret")
        rpc_payload = {"jsonrpc": "2.0", "id": 1, "method": "ping", "params": {}}

        # 1. Valid curator session cookie, master secret cookie, MCP token cookie, query-only token,
        #    AND header-borne browser cs_curator_* session token MUST all be rejected (ADR 0044)
        for label, hdrs_bad, cookies, qparams in (
            ("curator_session_cookie", None, {auth_mod.COOKIE_NAME: curator_sess}, None),
            ("curator_session_bearer", {"Authorization": f"Bearer {curator_sess}"}, None, None),
            ("master_secret_cookie", None, {auth_mod.COOKIE_NAME: "mcp-cookie-guard-secret"}, None),
            ("mcp_token_cookie", None, {auth_mod.COOKIE_NAME: "mcp-cookie-guard-subkey"}, None),
            ("query_only_token", None, None, {"token": "mcp-cookie-guard-subkey"}),
        ):
            clear_ip_login_failures(ip)
            req_rpc = make_mock_request(
                path="/api/mcp/rpc",
                method="POST",
                headers=hdrs_bad,
                cookies=cookies,
                query_params=qparams,
                json_body=rpc_payload,
            )
            req_rpc.client = type("Client", (), {"host": ip})()
            try:
                asyncio.run(mcp_direct_rpc_endpoint(req_rpc))
                assert False, f"MCP RPC must reject {label}"
            except HTTPException as exc:
                assert exc.status_code == 401, (label, exc.status_code)

            clear_ip_login_failures(ip)
            req_sse = make_mock_request(
                path="/api/mcp/sse",
                method="GET",
                headers=hdrs_bad,
                cookies=cookies,
                query_params=qparams,
            )
            req_sse.client = type("Client", (), {"host": ip})()
            try:
                asyncio.run(mcp_sse_endpoint(req_sse))
                assert False, f"MCP SSE must reject {label}"
            except HTTPException as exc:
                assert exc.status_code == 401, (label, exc.status_code)

        # 2. Explicit Authorization: Bearer and X-Auth-Token headers with MCP_TOKEN or AUTH_SECRET succeed
        clear_ip_login_failures(ip)
        for hdrs in (
            {"Authorization": "Bearer mcp-cookie-guard-secret"},
            {"Authorization": "Bearer mcp-cookie-guard-subkey"},
            {"X-Auth-Token": "mcp-cookie-guard-subkey"},
        ):
            req_ok = make_mock_request(path="/api/mcp/rpc", method="POST", headers=hdrs, json_body=rpc_payload)
            req_ok.client = type("Client", (), {"host": ip})()
            resp = asyncio.run(mcp_direct_rpc_endpoint(req_ok))
            assert resp.status_code == 200, (hdrs, resp.status_code)

        print("  ✓ MCP rejects session cookie & cs_curator_* auth (explicit MCP/master headers only) passed")
    finally:
        if curator_sess:
            db_mod.delete_curator_session(curator_sess)
        db_mod.invalidate_auth_session_cache()
        clear_ip_login_failures(ip)
        auth_mod.AUTH_SECRET = orig_auth
        config_mod.AUTH_SECRET = orig_cfg
        mcp_mod.MCP_TOKEN = orig_mcp
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    print("Running MCP Server unit tests...")
    test_mcp_protocol_initialize_and_tools()
    print("  ✓ MCP initialize and tools/list passed")
    test_mcp_tool_execution()
    print("  ✓ MCP tool execution and direct pass creation passed")
    test_mcp_dialogue_deep_link_and_story_context()
    print("  ✓ MCP dialogue deep link and story-context export passed")
    test_mcp_resources_and_prompts()
    print("  ✓ MCP resources and prompts passed")
    test_http_direct_rpc_and_sandbox_middleware()
    print("  ✓ MCP HTTP direct RPC and Single-Book Sandbox passed")
    test_mcp_scoped_credential_and_hidden_book_refusal()
    test_mcp_handshake_url_is_credential_free_and_failures_get_locked()
    test_mcp_handlers_run_off_event_loop()
    test_mcp_malformed_params_are_protocol_errors_not_crashes()
    test_mcp_query_shelf_unhashable_args_fallback()
    test_mcp_batch_limits_and_query_shelf_keyword_cap()
    test_mcp_http_rpc_notifications_return_empty_204()
    test_mcp_search_by_meaning_forwards_reason()
    test_mcp_tool_rate_limiting()
    test_mcp_auth_async_safe_json_and_sort_schema()
    test_mcp_rejects_session_cookie_auth()
    print("All MCP Server tests passed successfully!")
