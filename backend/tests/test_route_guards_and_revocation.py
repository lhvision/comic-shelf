"""Regression tests for Route-Level Guards, Pure HttpOnly Cookie Sessions, Live SSE Revocation, and MCP/Router Hardening."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import shutil
import tempfile
import time
import unittest
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException, Request, Response
from fastapi.testclient import TestClient
from PIL import Image

import app.abuse as abuse_mod
import app.auth as auth_mod
import app.config as config_mod
import app.db as db_mod
import app.events as events_mod
import app.routers.auth as auth_router_mod
import app.routers.chapters as chapters_router_mod
import app.routers.common as common_router_mod
import app.routers.library as library_router_mod
import app.routers.local_comic as local_comic_router_mod
import app.routers.mcp as mcp_router_mod
import app.routers.media as media_router_mod
import app.routers.search as search_router_mod
import app.routers.system as system_router_mod
from app.main import app
from app.models import (
    Chapter,
    ComicMeta,
    DirectPassCreateRequest,
    FavoriteRequest,
    FetchedComic,
    LoginRequest,
    PageRecord,
    ReadingProgressRequest,
)
from app.storage import ComicStore


def _make_webp_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), (120, 90, 60)).save(buf, format="WEBP")
    return buf.getvalue()


def _make_asgi_request(
    path: str = "/api/events/stream",
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    cookies: dict[str, str] | None = None,
    client_ip: str = "198.51.100.10",
) -> Request:
    raw_headers: list[tuple[bytes, bytes]] = []
    for k, v in (headers or {}).items():
        raw_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))
    if cookies:
        cookie_str = "; ".join(f"{k}={v}" for k, v in cookies.items())
        raw_headers.append((b"cookie", cookie_str.encode("latin-1")))
    scope = {
        "type": "http",
        "http_version": "1.1",
        "method": method,
        "scheme": "https",
        "path": path,
        "raw_path": path.encode("latin-1"),
        "query_string": b"",
        "headers": raw_headers,
        "client": (client_ip, 54321),
    }
    return Request(scope)


class RouteGuardsAndRevocationTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = Path(tempfile.mkdtemp(prefix="paper_room_r3_routes_"))
        self._orig_data_dir = db_mod.get_data_dir()
        self._orig_auth_secret = auth_mod.AUTH_SECRET
        self._orig_cfg_secret = config_mod.AUTH_SECRET
        self._orig_router_auth_secret = auth_router_mod.AUTH_SECRET
        self._orig_machine_tok = auth_mod.MACHINE_TOKEN
        self._orig_cfg_machine = config_mod.MACHINE_TOKEN
        self._orig_mcp_tok = mcp_router_mod.MCP_TOKEN
        self._orig_cfg_mcp = config_mod.MCP_TOKEN
        self._orig_store = common_router_mod.store

        db_mod.set_data_dir(self._tmp / "data")
        db_mod.init_db()
        db_mod.invalidate_auth_session_cache()
        events_mod.shutdown_events()

        self.store = ComicStore(root=self._tmp / "data" / "library")
        for mod in (
            common_router_mod,
            auth_router_mod,
            chapters_router_mod,
            library_router_mod,
            local_comic_router_mod,
            mcp_router_mod,
            media_router_mod,
            search_router_mod,
            system_router_mod,
        ):
            if hasattr(mod, "store"):
                mod.store = self.store

        self.secret = "curator-r3-master-secret"
        self.machine_token = "machine-r3-pipeline-token"
        self.mcp_token = "mcp-r3-agent-subtoken"
        auth_mod.AUTH_SECRET = self.secret
        config_mod.AUTH_SECRET = self.secret
        auth_router_mod.AUTH_SECRET = self.secret
        auth_mod.MACHINE_TOKEN = self.machine_token
        config_mod.MACHINE_TOKEN = self.machine_token
        mcp_router_mod.MCP_TOKEN = self.mcp_token
        config_mod.MCP_TOKEN = self.mcp_token

        # Seed 1 visible book with chapter_id == "favorite" and 1 hidden book
        img_bytes = _make_webp_bytes()
        for sid, hidden in (("pub_fav_chap", False), ("hidden_secret_book", True)):
            chap_dir = self.store.pages_dir("local", sid) / "favorite"
            chap_dir.mkdir(parents=True, exist_ok=True)
            (chap_dir / "00001.webp").write_bytes(img_bytes)
            meta = ComicMeta(
                source="local",
                source_id=sid,
                display_id=f"LOC_{sid}",
                title=f"Title {sid}",
                page_count=1,
                hidden_from_guest=hidden,
                chapters=[Chapter(id="favorite", index=1, title="Original Chapter", page_count=1, start=1)],
                pages=[PageRecord(index=1, file="00001.webp", ext="webp", cached=True, chapter="favorite")],
            )
            self.store.save_fetched(FetchedComic(meta=meta, remote_pages=[]))

        gp = db_mod.create_guest_pass("AliceGuest", expires_days=7, pin="1234", max_devices=3)
        self.guest_pass = gp
        self.guest_dev1 = db_mod.register_guest_device(gp["id"], user_agent="AlicePhone", ip="198.51.100.21")
        self.guest_dev2 = db_mod.register_guest_device(gp["id"], user_agent="AliceTablet", ip="198.51.100.22")
        self.direct_pass = db_mod.create_direct_pass("local", "pub_fav_chap", page_index=1, ttl_seconds=3600)

    def tearDown(self) -> None:
        events_mod.shutdown_events()
        mcp_router_mod._mcp_sessions.clear()
        for mod in (
            common_router_mod,
            auth_router_mod,
            chapters_router_mod,
            library_router_mod,
            local_comic_router_mod,
            mcp_router_mod,
            media_router_mod,
            search_router_mod,
            system_router_mod,
        ):
            if hasattr(mod, "store"):
                mod.store = self._orig_store
        auth_mod.AUTH_SECRET = self._orig_auth_secret
        config_mod.AUTH_SECRET = self._orig_cfg_secret
        auth_router_mod.AUTH_SECRET = self._orig_router_auth_secret
        auth_mod.MACHINE_TOKEN = self._orig_machine_tok
        config_mod.MACHINE_TOKEN = self._orig_cfg_machine
        mcp_router_mod.MCP_TOKEN = self._orig_mcp_tok
        config_mod.MCP_TOKEN = self._orig_cfg_mcp
        db_mod.close_all_db_connections()
        db_mod.set_data_dir(self._orig_data_dir)
        db_mod.invalidate_auth_session_cache()
        shutil.rmtree(self._tmp, ignore_errors=True)

    def test_route_guards_close_chapter_favorite_bypass_and_settings_leak(self) -> None:
        """PATCH .../chapters/favorite, machine PATCH .../chapters/upload-pages, and /api/settings/* enforce route guards."""
        client = TestClient(app)
        guest_headers = {"X-Device-Token": self.guest_dev1["device_token"]}
        direct_headers = {"Authorization": f"Bearer {self.direct_pass['token']}"}
        machine_headers = {"X-Machine-Token": self.machine_token}
        curator_headers = {"Authorization": f"Bearer {self.secret}"}

        # 1. Guest, Direct-Pass, and Machine cannot overwrite chapter_id == "favorite" OR probe hidden books
        for hdrs in (guest_headers, direct_headers, machine_headers):
            r_pub = client.patch(
                "/api/library/local/pub_fav_chap/chapters/favorite",
                json={"title": "Hijacked"},
                headers=hdrs,
            )
            self.assertEqual(r_pub.status_code, 403, (hdrs, r_pub.text))

            r_hid = client.patch(
                "/api/library/local/hidden_secret_book/chapters/favorite",
                json={"title": "ProbeHidden"},
                headers=hdrs,
            )
            self.assertEqual(r_hid.status_code, 403, (hdrs, r_hid.text))
            self.assertNotIn("未找到章节", r_hid.text)

        # Verify chapter title on disk is untouched
        meta_check = self.store.load_meta("local", "pub_fav_chap")
        assert meta_check is not None
        self.assertEqual(meta_check.chapters[0].title, "Original Chapter")

        # 2. Machine token cannot PATCH /api/library/local/{id}/chapters/upload-pages
        r_mach_patch = client.patch(
            "/api/library/local/pub_fav_chap/chapters/upload-pages",
            json={"title": "MachineBypass"},
            headers=machine_headers,
        )
        self.assertEqual(r_mach_patch.status_code, 403, r_mach_patch.text)

        # 3. Machine token CAN still POST /api/library/local/create and upload-pages on local, but NOT non-local
        r_mach_create = client.post(
            "/api/library/local/create",
            json={"id": "mach_created_1", "title": "Studio Work"},
            headers=machine_headers,
        )
        self.assertEqual(r_mach_create.status_code, 200, r_mach_create.text)

        r_mach_jm_upload = client.post(
            "/api/library/jm/123456/upload-pages",
            files=[("files", ("01.webp", _make_webp_bytes(), "image/webp"))],
            headers=machine_headers,
        )
        self.assertEqual(r_mach_jm_upload.status_code, 403, r_mach_jm_upload.text)

        # 4. GET & PUT /api/settings/* reject guest and machine with 403, allow curator
        for path in ("/api/settings/guest-privacy", "/api/settings/download-concurrency"):
            self.assertEqual(client.get(path, headers=guest_headers).status_code, 403)
            self.assertEqual(client.get(path, headers=machine_headers).status_code, 403)
            self.assertEqual(client.get(path, headers=curator_headers).status_code, 200)

    def test_batch_upload_enforces_256mb_cumulative_ceiling(self) -> None:
        """_read_uploaded_files aborts with 413 as soon as cumulative bytes exceed 256 MiB."""
        chunk = b"x" * (40 * 1024 * 1024)  # 40 MiB per file (under 50 MiB single-page cap; 7 files = 280 MiB > 256 MiB)
        uploads: list[Any] = []
        for idx in range(7):
            f = MagicMock()
            f.filename = f"{idx:02d}.webp"
            f.read = AsyncMock(side_effect=lambda cap, data=chunk: data[:cap])
            f.close = AsyncMock()
            uploads.append(f)

        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(local_comic_router_mod._read_uploaded_files(uploads))
        self.assertEqual(ctx.exception.status_code, 413)
        self.assertIn("256MB", str(ctx.exception.detail))
        for f in uploads:
            self.assertEqual(f.close.call_count, 1)

    def test_pure_cookie_login_and_hidden_direct_pass_refusal(self) -> None:
        """ADR 0044: curator & direct-pass logins emit HttpOnly cookies with token==''; hidden books refuse direct-pass."""
        req = _make_asgi_request("/api/auth/login", method="POST", client_ip="198.51.100.33")

        # 1. Curator login -> Set-Cookie cs_curator_*, response body token == ""
        resp_cur = Response()
        res_cur = auth_router_mod.auth_login(LoginRequest(secret=self.secret), req, resp_cur)
        self.assertTrue(res_cur.ok)
        self.assertEqual(res_cur.role, "admin")
        self.assertEqual(res_cur.token, "")
        set_cookies = [v.decode("latin-1") for k, v in resp_cur.raw_headers if k.lower() == b"set-cookie"]
        self.assertTrue(any("cs_curator_" in c and "HttpOnly" in c for c in set_cookies), set_cookies)

        # Extract session cookie and verify /api/auth/status does NOT re-issue Set-Cookie via Bearer self-healing
        sess_tok = next(
            c.split(f"{config_mod.COOKIE_NAME}=", 1)[1].split(";", 1)[0]
            for c in set_cookies
            if f"{config_mod.COOKIE_NAME}=" in c
        )
        req_status = _make_asgi_request("/api/auth/status", headers={"Authorization": f"Bearer {sess_tok}"})
        resp_status = Response()
        st = auth_router_mod.auth_status(req_status, resp_status)
        self.assertTrue(st.authenticated)
        status_cookies = [v.decode("latin-1") for k, v in resp_status.raw_headers if k.lower() == b"set-cookie"]
        self.assertEqual(status_cookies, [])

        # 2. Direct-pass login -> Set-Cookie temp_token, response body token == ""
        resp_dp = Response()
        res_dp = auth_router_mod.auth_login(LoginRequest(secret=self.direct_pass["token"]), req, resp_dp)
        self.assertTrue(res_dp.ok)
        self.assertEqual(res_dp.token, "")
        self.assertEqual(res_dp.user_id, "direct:local:pub_fav_chap")

        # 3. Guest pass login -> still returns pass_token for roaming link
        resp_gp = Response()
        res_gp = auth_router_mod.auth_login(
            LoginRequest(secret=self.guest_pass["token"], pin="1234"),
            req,
            resp_gp,
        )
        self.assertTrue(res_gp.ok)
        self.assertEqual(res_gp.token, self.guest_pass["token"])

        # 4. POST /api/auth/direct-pass rejects hidden_from_guest=True with 403
        curator_req = _make_asgi_request(
            "/api/auth/direct-pass", method="POST", headers={"Authorization": f"Bearer {self.secret}"}
        )
        with self.assertRaises(HTTPException) as ctx:
            auth_router_mod.create_direct_pass_api(
                DirectPassCreateRequest(source="local", source_id="hidden_secret_book", page_index=1),
                curator_req,
            )
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIn("全局隐藏", str(ctx.exception.detail))

        # 5. Pre-minted direct_passes are revoked when comic toggles hidden_from_guest=True,
        #    and /api/auth/status clears stale direct-pass HttpOnly cookies without leaking hidden IDs
        pre_dp = db_mod.create_direct_pass("local", "pub_fav_chap", page_index=1, ttl_seconds=3600)
        pre_tok = pre_dp["token"]
        self.assertIsNotNone(db_mod.get_direct_pass(pre_tok))
        self.assertIsNotNone(db_mod.get_cached_direct_pass(pre_tok))

        st_before = auth_router_mod.auth_status(
            _make_asgi_request("/api/auth/status", cookies={config_mod.COOKIE_NAME: pre_tok}),
            Response(),
        )
        self.assertTrue(st_before.authenticated)
        self.assertEqual(st_before.user_id, "direct:local:pub_fav_chap")

        self.store.update_metadata("local", "pub_fav_chap", {"hidden_from_guest": True})
        try:
            self.assertIsNone(db_mod.get_cached_direct_pass(pre_tok))
            self.assertIsNone(db_mod.get_direct_pass(pre_tok))

            resp_after_hide = Response()
            st_after_hide = auth_router_mod.auth_status(
                _make_asgi_request("/api/auth/status", cookies={config_mod.COOKIE_NAME: pre_tok}),
                resp_after_hide,
            )
            self.assertFalse(st_after_hide.authenticated)
            self.assertEqual(st_after_hide.role, "unauthorized")
            self.assertEqual(st_after_hide.user_id, "")
            cleared_hdrs = [v.decode("latin-1") for k, v in resp_after_hide.raw_headers if k.lower() == b"set-cookie"]
            self.assertTrue(
                any(f"{config_mod.COOKIE_NAME}=" in c and "Max-Age=0" in c for c in cleared_hdrs),
                cleared_hdrs,
            )

            # Defense-in-depth: even if a direct_passes row exists in SQLite while the comic is hidden or missing on disk,
            # auth_status drops the cookie, suppresses user_id, and revokes the stale row
            orphan_hidden_dp = db_mod.create_direct_pass("local", "pub_fav_chap", page_index=1, ttl_seconds=3600)
            resp_disk_hidden = Response()
            st_disk_hidden = auth_router_mod.auth_status(
                _make_asgi_request("/api/auth/status", cookies={config_mod.COOKIE_NAME: orphan_hidden_dp["token"]}),
                resp_disk_hidden,
            )
            self.assertFalse(st_disk_hidden.authenticated)
            self.assertEqual(st_disk_hidden.role, "unauthorized")
            self.assertEqual(st_disk_hidden.user_id, "")
            disk_cleared = [v.decode("latin-1") for k, v in resp_disk_hidden.raw_headers if k.lower() == b"set-cookie"]
            self.assertTrue(
                any(f"{config_mod.COOKIE_NAME}=" in c and "Max-Age=0" in c for c in disk_cleared),
                disk_cleared,
            )
            self.assertIsNone(db_mod.get_direct_pass(orphan_hidden_dp["token"]))

            orphan_missing_dp = db_mod.create_direct_pass("local", "nonexistent_book", page_index=1, ttl_seconds=3600)
            with self.assertRaises(HTTPException) as missing_login_ctx:
                auth_router_mod.auth_login(LoginRequest(secret=orphan_missing_dp["token"]), req, Response())
            self.assertEqual(missing_login_ctx.exception.status_code, 404)
            st_missing = auth_router_mod.auth_status(
                _make_asgi_request("/api/auth/status", cookies={config_mod.COOKIE_NAME: orphan_missing_dp["token"]}),
                Response(),
            )
            self.assertFalse(st_missing.authenticated)
            self.assertEqual(st_missing.user_id, "")
            self.assertIsNone(db_mod.get_direct_pass(orphan_missing_dp["token"]))
        finally:
            self.store.update_metadata("local", "pub_fav_chap", {"hidden_from_guest": False})

    def test_live_sse_revocation_on_logout_eviction_and_guest_kick(self) -> None:
        """Revoking curator sessions, evicting >20 sessions, kicking a guest device, or disabling a pass terminates SSE streams."""

        async def _scenario() -> None:
            s1 = db_mod.create_curator_session(client_ip="198.51.100.41", current_secret=self.secret)
            s2 = db_mod.create_curator_session(client_ip="198.51.100.42", current_secret=self.secret)

            r_cur1 = await events_mod.sse_event_stream(
                _make_asgi_request(cookies={config_mod.COOKIE_NAME: s1}, client_ip="198.51.100.41")
            )
            r_cur2 = await events_mod.sse_event_stream(
                _make_asgi_request(cookies={config_mod.COOKIE_NAME: s2}, client_ip="198.51.100.42")
            )
            r_dev1 = await events_mod.sse_event_stream(
                _make_asgi_request(
                    headers={"X-Device-Token": self.guest_dev1["device_token"]}, client_ip="198.51.100.21"
                )
            )
            r_dev2 = await events_mod.sse_event_stream(
                _make_asgi_request(
                    headers={"X-Device-Token": self.guest_dev2["device_token"]}, client_ip="198.51.100.22"
                )
            )

            g_cur1 = cast(AsyncGenerator[str], r_cur1.body_iterator)
            g_cur2 = cast(AsyncGenerator[str], r_cur2.body_iterator)
            g_dev1 = cast(AsyncGenerator[str], r_dev1.body_iterator)
            g_dev2 = cast(AsyncGenerator[str], r_dev2.body_iterator)

            # Consume 2 initial handshake events (ping + system_version) on each stream
            for gen in (g_cur1, g_cur2, g_dev1, g_dev2):
                self.assertIn("event: ping", await anext(gen))
                self.assertIn("event: system_version", await anext(gen))
            self.assertEqual(events_mod.get_active_listener_count(), 4)

            # 1. Single curator logout terminates g_cur1 immediately, keeps g_cur2 alive
            db_mod.delete_curator_session(s1)
            with self.assertRaises(StopAsyncIteration):
                await asyncio.wait_for(anext(g_cur1), timeout=1.0)
            self.assertEqual(events_mod.get_active_listener_count(), 3)

            events_mod.broadcast_event(
                "library_changed", {"action": "import", "source": "local", "source_id": "x"}, curator_only=True
            )
            msg_cur2 = await asyncio.wait_for(anext(g_cur2), timeout=1.0)
            self.assertIn("library_changed", msg_cur2)

            # 2. Kicking guest device 1 terminates g_dev1, keeps g_dev2 alive
            db_mod.delete_guest_device(self.guest_dev1["id"], pass_id=self.guest_pass["id"])
            with self.assertRaises(StopAsyncIteration):
                await asyncio.wait_for(anext(g_dev1), timeout=1.0)
            self.assertEqual(events_mod.get_active_listener_count(), 2)

            # 3. Disabling guest pass terminates g_dev2 immediately
            db_mod.update_guest_pass(self.guest_pass["id"], is_active=False)
            with self.assertRaises(StopAsyncIteration):
                await asyncio.wait_for(anext(g_dev2), timeout=1.0)
            self.assertEqual(events_mod.get_active_listener_count(), 1)

            # 4. Logout all curator sessions terminates g_cur2 immediately
            db_mod.delete_all_curator_sessions()
            with self.assertRaises(StopAsyncIteration):
                await asyncio.wait_for(anext(g_cur2), timeout=1.0)
            self.assertEqual(events_mod.get_active_listener_count(), 0)

            # 5. 20-session LRU eviction disconnects the oldest curator session's SSE stream
            oldest = db_mod.create_curator_session(client_ip="198.51.100.50", current_secret=self.secret)
            with db_mod.get_db() as conn:
                conn.execute("UPDATE curator_sessions SET last_active_at = 1 WHERE token = ?", (oldest,))
                conn.commit()
            r_old = await events_mod.sse_event_stream(
                _make_asgi_request(cookies={config_mod.COOKIE_NAME: oldest}, client_ip="198.51.100.50")
            )
            g_old = cast(AsyncGenerator[str], r_old.body_iterator)
            await anext(g_old)
            await anext(g_old)
            for idx in range(db_mod.passes.MAX_CURATOR_SESSIONS):
                db_mod.create_curator_session(client_ip=f"198.51.100.{60 + idx}", current_secret=self.secret)
            with self.assertRaises(StopAsyncIteration):
                await asyncio.wait_for(anext(g_old), timeout=1.0)

        asyncio.run(_scenario())

    def test_mcp_isolation_payload_caps_prompt_clip_and_search_slots(self) -> None:
        """MCP enforces 32-item queue, 256 KiB non-image cap, prompt length/rate caps, and search semaphores."""
        self.assertEqual(mcp_router_mod._MAX_MCP_QUEUE_SIZE, 32)

        # 1. prompts/get clips clue to 200 chars and enforces check_guest_rate_limit("mcp")
        abuse_mod.clear_rate_limit("mcp")
        huge_clue = "线" * 1500
        res_prompt = asyncio.run(
            mcp_router_mod.process_jsonrpc_request(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "prompts/get",
                    "params": {"name": "find_comic_by_scene", "arguments": {"clue": huge_clue}},
                }
            )
        )
        text_out = res_prompt["result"]["messages"][0]["content"]["text"]
        self.assertNotIn("线" * 201, text_out)
        self.assertIn("线" * 200, text_out)

        with patch.object(mcp_router_mod, "check_guest_rate_limit", return_value=False):
            res_limited = asyncio.run(
                mcp_router_mod.process_jsonrpc_request(
                    {
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "prompts/get",
                        "params": {"name": "recommend_comic", "arguments": {"preference": "纯爱"}},
                    }
                )
            )
        self.assertEqual(res_limited["error"]["code"], -32000)

        # 2. >256 KiB non-image JSON-RPC payload rejected with 413 on /api/mcp/messages,
        #    while >256 KiB search_by_image payload is accepted
        async def _test_body_caps() -> None:
            sse_req = _make_asgi_request(
                "/api/mcp/sse",
                headers={"Authorization": f"Bearer {self.mcp_token}"},
                client_ip="198.51.100.88",
            )
            sse_resp = await mcp_router_mod.mcp_sse_endpoint(sse_req)
            gen = cast(AsyncGenerator[str], sse_resp.body_iterator)
            first = await anext(gen)
            session_id = first.split("session_id=", 1)[1].strip()

            big_non_image = json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "prompts/get",
                    "params": {"name": "find_comic_by_scene", "arguments": {"clue": "A" * (300 * 1024)}},
                }
            ).encode("utf-8")

            async def _receive_big():
                return {"type": "http.request", "body": big_non_image, "more_body": False}

            msg_req = Request(
                {
                    "type": "http",
                    "method": "POST",
                    "path": "/api/mcp/messages",
                    "headers": [(b"content-type", b"application/json")],
                    "query_string": f"session_id={session_id}".encode(),
                    "client": ("198.51.100.88", 12345),
                },
                receive=_receive_big,
            )
            with self.assertRaises(HTTPException) as ctx413:
                await mcp_router_mod.mcp_messages_endpoint(msg_req, session_id=session_id)
            self.assertEqual(ctx413.exception.status_code, 413)

            big_img_b64 = base64.b64encode(b"\xff\xd8\xff\xe0" + b"0" * (220 * 1024)).decode("ascii")
            big_img_body = json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {"name": "search_by_image", "arguments": {"image_base64": big_img_b64}},
                }
            ).encode("utf-8")
            self.assertGreater(len(big_img_body), 256 * 1024)

            async def _receive_img():
                return {"type": "http.request", "body": big_img_body, "more_body": False}

            img_req = Request(
                {
                    "type": "http",
                    "method": "POST",
                    "path": "/api/mcp/messages",
                    "headers": [(b"content-type", b"application/json")],
                    "query_string": f"session_id={session_id}".encode(),
                    "client": ("198.51.100.88", 12345),
                },
                receive=_receive_img,
            )
            with patch.object(mcp_router_mod, "check_imsearch_status", return_value={"available": False}):
                ok_resp = await mcp_router_mod.mcp_messages_endpoint(img_req, session_id=session_id)
            self.assertEqual(ok_resp.status_code, 202)
            await gen.aclose()

        asyncio.run(_test_body_caps())

        # 3. _SEMANTIC_SLOTS busy -> _tool_search_by_meaning returns isError=True cleanly
        acquired = mcp_router_mod._SEMANTIC_SLOTS.acquire(blocking=False)
        self.assertTrue(acquired)
        try:
            busy_res = asyncio.run(mcp_router_mod.execute_tool("search_by_meaning", {"meaning": "告白"}))
            self.assertTrue(busy_res["isError"])
            self.assertIn("繁忙", busy_res["content"][0]["text"])
        finally:
            mcp_router_mod._SEMANTIC_SLOTS.release()

    def test_direct_readonly_mutation_throttle_chapter_cover_miss_and_exc_redaction(self) -> None:
        """direct: tickets reject favorite/progress; chapter_cover throttles guest cache misses; non-curators get redacted errors."""
        direct_req = _make_asgi_request(
            "/api/library/local/pub_fav_chap/progress",
            headers={"Authorization": f"Bearer {self.direct_pass['token']}"},
        )
        auth_mod.resolve_request_auth(direct_req)

        # 1. direct: rejected with 403 on set_favorite, get_reading_progress_api, save_reading_progress_api
        with self.assertRaises(HTTPException) as c1:
            library_router_mod.set_favorite("local", "pub_fav_chap", FavoriteRequest(favorite=True), direct_req)
        self.assertEqual(c1.exception.status_code, 403)

        with self.assertRaises(HTTPException) as c2:
            library_router_mod.get_reading_progress_api("local", "pub_fav_chap", direct_req)
        self.assertEqual(c2.exception.status_code, 403)

        with self.assertRaises(HTTPException) as c3:
            library_router_mod.save_reading_progress_api(
                "local", "pub_fav_chap", ReadingProgressRequest(page=1), direct_req
            )
        self.assertEqual(c3.exception.status_code, 403)

        # 2. Guest mutation rate limit returns 429 when exhausted
        guest_req = _make_asgi_request(
            "/api/library/local/pub_fav_chap/favorite",
            headers={"X-Device-Token": self.guest_dev2["device_token"]},
        )
        auth_mod.resolve_request_auth(guest_req)
        with patch.object(library_router_mod, "check_user_mutation_rate_limit", return_value=False):
            with self.assertRaises(HTTPException) as c429:
                library_router_mod.set_favorite("local", "pub_fav_chap", FavoriteRequest(favorite=True), guest_req)
            self.assertEqual(c429.exception.status_code, 429)

        # 3. Chapter cover cache-hit is unthrottled for guests, cache-miss charges check_guest_rate_limit
        meta = self.store.load_meta("local", "pub_fav_chap")
        assert meta is not None
        chap = meta.chapters[0]
        cached_cov_path = self.store.chapter_cover_path(meta, chap, None, ext="webp")
        cached_cov_path.parent.mkdir(parents=True, exist_ok=True)
        cached_cov_path.write_bytes(_make_webp_bytes())

        with patch.object(common_router_mod, "check_guest_rate_limit", return_value=False):
            # Local cache hit -> 200 OK even when guest bucket is exhausted
            hit_resp = chapters_router_mod.chapter_cover("local", "pub_fav_chap", "favorite", guest_req, ext="webp")
            self.assertEqual(hit_resp.status_code, 200)

            # Remove cached cover -> cache miss charges guest bucket -> 429
            cached_cov_path.unlink()
            with self.assertRaises(HTTPException) as cov429:
                chapters_router_mod.chapter_cover("local", "pub_fav_chap", "favorite", guest_req, ext="webp")
            self.assertEqual(cov429.exception.status_code, 429)

        # 4. Non-curator error redaction on media & cache jobs (no filesystem paths or proxy credentials)
        leaked_exc = FileNotFoundError("/srv/secret_host_dir/library/local/pub_fav_chap/pages/00099.webp")
        with patch.object(self.store, "ensure_page", side_effect=leaked_exc):
            # Force page 1 cache miss
            (self.store.pages_dir("local", "pub_fav_chap") / "favorite" / "00001.webp").unlink()
            with self.assertRaises(HTTPException) as media_err:
                media_router_mod.page_file("local", "pub_fav_chap", 1, guest_req)
            self.assertEqual(media_err.exception.status_code, 404)
            self.assertNotIn("/srv/secret_host_dir", str(media_err.exception.detail))

        fake_job = {
            "source": "local",
            "source_id": "pub_fav_chap",
            "running": True,
            "done": False,
            "total": 10,
            "prefetched": 3,
            "error": "Proxy error http://user:s3cretPass@10.0.0.2:7890 at /srv/secret_host_dir",
            "warnings": ["/srv/secret_host_dir/pages/00002.webp failed"],
            "started_at": time.time(),
        }
        with patch.object(system_router_mod, "list_running", return_value=[fake_job]):
            guest_jobs = system_router_mod.running_cache_jobs(guest_req)
            self.assertEqual(len(guest_jobs), 1)
            self.assertNotIn("/srv/secret_host_dir", guest_jobs[0].error)
            self.assertNotIn("s3cretPass", guest_jobs[0].error)
            self.assertNotIn("/srv/secret_host_dir", " ".join(guest_jobs[0].warnings))

        # 5. POST /api/search/image checks sidecar & concurrency slot BEFORE parsing multipart form
        form_called = False

        async def _bomb_form(*_args, **_kwargs):
            nonlocal form_called
            form_called = True
            raise AssertionError("request.form() must not be called when sidecar is down or slot is full")

        search_req = _make_asgi_request(
            "/api/search/image", method="POST", headers={"X-Device-Token": self.guest_dev2["device_token"]}
        )
        with (
            patch.object(search_req, "form", side_effect=_bomb_form),
            patch.object(search_router_mod, "check_imsearch_status", return_value={"available": False}),
        ):
            with self.assertRaises(HTTPException) as s503:
                asyncio.run(search_router_mod.image_search_endpoint(search_req))
            self.assertEqual(s503.exception.status_code, 503)
        self.assertFalse(form_called)


if __name__ == "__main__":
    unittest.main()
