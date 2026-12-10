"""Regression tests for Round 3 proxy trust boundary, startup guard, session priority, abuse bounds, and ASGI limits."""

from __future__ import annotations

import asyncio
import contextlib
import io
import os
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError
from starlette.requests import Request as StarletteRequest

import app.abuse as abuse_mod
import app.auth as auth_mod
import app.config as config_mod
import app.db as db_mod
import app.main as main_mod
import app.ocr.search_limits as search_limits_mod
import server as server_mod
from app.models import (
    ClaimGuestPassRequest,
    CreateGuestPassRequest,
    LoginRequest,
    ReadingProgressRequest,
)

BACKEND_DIR = Path(__file__).resolve().parent.parent
SERVER_PATH = BACKEND_DIR / "server.py"


def _build_asgi_request(
    path: str = "/api/library",
    *,
    method: str = "GET",
    scheme: str = "http",
    client_host: str = "127.0.0.1",
    raw_headers: list[tuple[bytes, bytes]] | None = None,
    cookies: dict[str, str] | None = None,
    path_params: dict[str, str] | None = None,
) -> StarletteRequest:
    hdrs = list(raw_headers or [])
    if cookies:
        cookie_val = "; ".join(f"{k}={v}" for k, v in cookies.items())
        hdrs.append((b"cookie", cookie_val.encode("latin-1")))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": scheme,
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": b"",
        "headers": hdrs,
        "client": (client_host, 54321),
        "server": ("127.0.0.1", 8000),
        "state": {},
        "path_params": dict(path_params or {}),
    }
    return StarletteRequest(scope)


async def _drive_middleware(
    path: str,
    *,
    method: str = "GET",
    client_host: str = "127.0.0.1",
    headers: list[tuple[bytes, bytes]] | None = None,
    cookies: dict[str, str] | None = None,
    chunks: list[bytes] | None = None,
    chunk_delay: float = 0.0,
    consume_body_in_downstream: bool = True,
) -> dict[str, object]:
    hdrs = list(headers or [])
    if cookies:
        cookie_str = "; ".join(f"{k}={v}" for k, v in cookies.items())
        hdrs.append((b"cookie", cookie_str.encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": b"",
        "headers": hdrs,
        "client": (client_host, 54321),
        "server": ("127.0.0.1", 8000),
        "state": {},
    }

    body_chunks = list(chunks) if chunks is not None else [b""]
    idx = 0
    chunks_delivered = 0

    async def receive():
        nonlocal idx, chunks_delivered
        if chunk_delay > 0:
            await asyncio.sleep(chunk_delay)
        if idx < len(body_chunks):
            chunk = body_chunks[idx]
            idx += 1
            chunks_delivered += 1
            return {
                "type": "http.request",
                "body": chunk,
                "more_body": idx < len(body_chunks),
            }
        return {"type": "http.request", "body": b"", "more_body": False}

    downstream_called = False

    async def downstream_app(inner_scope, inner_receive, inner_send):
        nonlocal downstream_called
        downstream_called = True
        if consume_body_in_downstream:
            req = StarletteRequest(inner_scope, receive=inner_receive)
            await req.body()
        await inner_send({"type": "http.response.start", "status": 200, "headers": []})
        await inner_send({"type": "http.response.body", "body": b'{"ok":true}'})

    sent_status = 0
    sent_headers: dict[str, str] = {}
    sent_body = bytearray()

    async def send(message):
        nonlocal sent_status
        if message["type"] == "http.response.start":
            sent_status = int(message["status"])
            for k, v in message.get("headers") or ():
                sent_headers[k.decode("latin-1").lower()] = v.decode("latin-1")
        elif message["type"] == "http.response.body":
            sent_body.extend(message.get("body", b""))

    mw = main_mod.AuthAndSecurityMiddleware(downstream_app)
    await mw(scope, receive, send)
    return {
        "status": sent_status,
        "headers": sent_headers,
        "body": bytes(sent_body),
        "downstream_called": downstream_called,
        "chunks_delivered": chunks_delivered,
    }


async def _drive_full_app(
    path: str,
    *,
    method: str = "POST",
    query_string: bytes = b"",
    client_host: str = "127.0.0.1",
    headers: list[tuple[bytes, bytes]] | None = None,
    chunks: list[bytes] | None = None,
    chunk_delay: float = 0.0,
) -> dict[str, object]:
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": query_string,
        "headers": list(headers or []),
        "client": (client_host, 54321),
        "server": ("127.0.0.1", 8000),
        "state": {},
    }
    body_chunks = list(chunks) if chunks is not None else [b""]
    idx = 0

    async def receive():
        nonlocal idx
        if chunk_delay > 0:
            await asyncio.sleep(chunk_delay)
        if idx < len(body_chunks):
            chunk = body_chunks[idx]
            idx += 1
            return {
                "type": "http.request",
                "body": chunk,
                "more_body": idx < len(body_chunks),
            }
        return {"type": "http.request", "body": b"", "more_body": False}

    sent_status = 0
    sent_headers: dict[str, str] = {}
    sent_body = bytearray()

    async def send(message):
        nonlocal sent_status
        if message["type"] == "http.response.start":
            sent_status = int(message["status"])
            for k, v in message.get("headers") or ():
                sent_headers[k.decode("latin-1").lower()] = v.decode("latin-1")
        elif message["type"] == "http.response.body":
            sent_body.extend(message.get("body", b""))

    await main_mod.app(scope, receive, send)
    return {
        "status": sent_status,
        "headers": sent_headers,
        "body": bytes(sent_body),
    }


class TestAuthProxyAndLimits(unittest.TestCase):
    def setUp(self) -> None:
        db_mod.init_db()
        self._orig_secret = auth_mod.AUTH_SECRET
        self._orig_cfg_secret = config_mod.AUTH_SECRET
        self._orig_machine = auth_mod.MACHINE_TOKEN
        self._orig_cfg_machine = config_mod.MACHINE_TOKEN
        self._orig_trust_fwd = auth_mod.TRUST_FORWARDED_HEADERS
        self._orig_trust_cf = auth_mod.TRUST_CLOUDFLARE
        self._orig_trusted_nets = auth_mod.TRUSTED_PROXY_NETWORKS
        self._orig_dev = auth_mod.DEV_MODE
        self._orig_cfg_dev = config_mod.DEV_MODE
        self._orig_cors = auth_mod.CORS_ORIGINS
        self._orig_cors_lan = auth_mod.CORS_ALLOW_LAN
        self._orig_hotlink = auth_mod.ENABLE_HOTLINK_PROTECTION

    def tearDown(self) -> None:
        auth_mod.AUTH_SECRET = self._orig_secret
        config_mod.AUTH_SECRET = self._orig_cfg_secret
        auth_mod.MACHINE_TOKEN = self._orig_machine
        config_mod.MACHINE_TOKEN = self._orig_cfg_machine
        auth_mod.TRUST_FORWARDED_HEADERS = self._orig_trust_fwd
        auth_mod.TRUST_CLOUDFLARE = self._orig_trust_cf
        auth_mod.TRUSTED_PROXY_NETWORKS = self._orig_trusted_nets
        auth_mod.DEV_MODE = self._orig_dev
        config_mod.DEV_MODE = self._orig_cfg_dev
        auth_mod.CORS_ORIGINS = self._orig_cors
        auth_mod.CORS_ALLOW_LAN = self._orig_cors_lan
        auth_mod.ENABLE_HOTLINK_PROTECTION = self._orig_hotlink
        db_mod.invalidate_auth_session_cache()

    def test_config_trusted_proxies_wildcard_cors_and_explicit_dev_mode(self) -> None:
        nets = config_mod.parse_trusted_proxy_networks("127.0.0.1, ::1, 172.16.0.0/12, ::ffff:10.0.0.1, bad-cidr")
        self.assertEqual(len(nets), 4)
        self.assertEqual(str(nets[-1]), "10.0.0.1/32")
        self.assertEqual(config_mod.MIN_FREE_MB, int(os.getenv("COMIC_SHELF_MIN_FREE_MB", "512")))
        self.assertFalse(config_mod.ALLOW_NO_AUTH)

        # Wildcard '*' in CORS_ORIGINS must be stripped so allow_credentials=True never reflects arbitrary origins
        origins, regex = config_mod.get_cors_settings(
            dev_mode=False,
            cors_origins=("*", "https://reader.example.com/"),
            allow_lan=False,
        )
        self.assertEqual(origins, ["https://reader.example.com"])
        self.assertIsNone(regex)

    def test_server_proxy_headers_false_and_non_loopback_zero_secret_guard(self) -> None:
        self.assertTrue(server_mod.is_loopback_bind_host("127.0.0.1"))
        self.assertTrue(server_mod.is_loopback_bind_host("127.0.0.55"))
        self.assertTrue(server_mod.is_loopback_bind_host("::1"))
        self.assertTrue(server_mod.is_loopback_bind_host("[::1]"))
        self.assertTrue(server_mod.is_loopback_bind_host("::ffff:127.0.0.1"))
        self.assertTrue(server_mod.is_loopback_bind_host("localhost"))
        self.assertFalse(server_mod.is_loopback_bind_host("0.0.0.0"))
        self.assertFalse(server_mod.is_loopback_bind_host("::"))
        self.assertFalse(server_mod.is_loopback_bind_host("192.168.1.50"))

        # Non-loopback without secret or ALLOW_NO_AUTH -> fail-closed SystemExit(1)
        stderr_buf = io.StringIO()
        with (
            patch.dict(
                os.environ,
                {"COMIC_SHELF_SECRET": "", "COMIC_SHELF_ALLOW_NO_AUTH": "false"},
                clear=False,
            ),
            patch.object(sys, "argv", [str(SERVER_PATH), "--host", "0.0.0.0"]),
            patch("uvicorn.run") as mock_run,
            contextlib.redirect_stderr(stderr_buf),
            self.assertRaises(SystemExit) as ctx,
        ):
            runpy.run_path(str(SERVER_PATH), run_name="__main__")
        self.assertEqual(ctx.exception.code, 1)
        self.assertIn("COMIC_SHELF_SECRET", stderr_buf.getvalue())
        self.assertIn("COMIC_SHELF_ALLOW_NO_AUTH=true", stderr_buf.getvalue())
        mock_run.assert_not_called()

        # Non-loopback with explicit COMIC_SHELF_ALLOW_NO_AUTH=true -> starts with proxy_headers=False
        with (
            patch.dict(
                os.environ,
                {"COMIC_SHELF_SECRET": "", "COMIC_SHELF_ALLOW_NO_AUTH": "true"},
                clear=False,
            ),
            patch.object(sys, "argv", [str(SERVER_PATH), "--host", "0.0.0.0"]),
            patch("uvicorn.run") as mock_run,
        ):
            runpy.run_path(str(SERVER_PATH), run_name="__main__")
            mock_run.assert_called_once()
            self.assertIs(mock_run.call_args.kwargs["proxy_headers"], False)

    def test_multi_hop_peeling_duplicate_headers_x_real_ip_and_cloudflare_verification(self) -> None:
        auth_mod.TRUST_FORWARDED_HEADERS = True
        auth_mod.TRUST_CLOUDFLARE = False

        # 1. Direct untrusted LAN/WAN peer cannot spoof XFF or X-Real-IP
        req_direct = _build_asgi_request(
            client_host="192.168.1.88",
            raw_headers=[
                (b"x-forwarded-for", b"1.2.3.4"),
                (b"x-real-ip", b"5.6.7.8"),
            ],
        )
        self.assertEqual(auth_mod.get_client_ip(req_direct), "192.168.1.88")

        # 2. 2-hop non-CF chain (FRP 127.0.0.1 -> Docker Nginx ::ffff:172.18.0.3 -> :8000) with multiple XFF header lines
        req_multihop = _build_asgi_request(
            client_host="::ffff:172.18.0.3",
            raw_headers=[
                (b"x-forwarded-for", b"1.1.1.1, 203.0.113.44:51234"),
                (b"x-forwarded-for", b"127.0.0.1"),
            ],
        )
        self.assertEqual(auth_mod.get_client_ip(req_multihop), "203.0.113.44")

        # 3. X-Real-IP fallback when trusted proxy sets only X-Real-IP, plus IPv6 canonicalization
        req_xri = _build_asgi_request(
            client_host="127.0.0.1",
            raw_headers=[(b"x-real-ip", b"[2001:0db8:0000:0000:0000:0000:0000:0001]:443")],
        )
        self.assertEqual(auth_mod.get_client_ip(req_xri), "2001:db8::1")

        # 4. Split-Horizon LAN guest (192.168.1.55 -> NPM 172.18.0.2) MUST NOT spoof CF-Connecting-IP even when TRUST_CLOUDFLARE=True!
        auth_mod.TRUST_CLOUDFLARE = True
        req_split_horizon_spoof = _build_asgi_request(
            client_host="172.18.0.2",
            raw_headers=[
                (b"cf-connecting-ip", b"8.8.8.8"),
                (b"x-forwarded-for", b"8.8.8.8, 192.168.1.55"),
            ],
        )
        self.assertEqual(auth_mod.get_client_ip(req_split_horizon_spoof), "192.168.1.55")

        # Direct WAN origin bypass (203.0.113.99 -> unsealed local Nginx 127.0.0.1) MUST NOT spoof CF-Connecting-IP!
        req_wan_bypass = _build_asgi_request(
            client_host="127.0.0.1",
            raw_headers=[
                (b"cf-connecting-ip", b"1.2.3.4"),
                (b"x-forwarded-for", b"1.2.3.4, 203.0.113.99"),
            ],
        )
        self.assertEqual(auth_mod.get_client_ip(req_wan_bypass), "203.0.113.99")

        # Genuine Cloudflare edge hop (172.68.10.25 -> NPM 172.18.0.2) honors CF-Connecting-IP
        req_valid_cf = _build_asgi_request(
            client_host="172.18.0.2",
            raw_headers=[
                (b"cf-connecting-ip", b"198.51.100.77"),
                (b"x-forwarded-for", b"198.51.100.77, 172.68.10.25"),
            ],
        )
        self.assertEqual(auth_mod.get_client_ip(req_valid_cf), "198.51.100.77")

        # 5. normalize_rate_limit_ip buckets public IPv6 to /64 while keeping IPv4 and loopback exact
        self.assertEqual(auth_mod.normalize_rate_limit_ip("203.0.113.7"), "203.0.113.7")
        self.assertEqual(auth_mod.normalize_rate_limit_ip("::1"), "::1")
        self.assertEqual(
            auth_mod.normalize_rate_limit_ip("2408:8207:1234:5678::1"),
            "2408:8207:1234:5678::/64",
        )
        self.assertEqual(
            auth_mod.normalize_rate_limit_ip("2408:8207:1234:5678:aaaa:bbbb:cccc:dddd"),
            "2408:8207:1234:5678::/64",
        )
        search_limits_mod._BUCKETS.clear()
        for host_suffix in ("1", "2"):
            req_v6 = _build_asgi_request(
                client_host="127.0.0.1",
                raw_headers=[(b"x-forwarded-for", f"2408:8207:1234:5678::{host_suffix}".encode())],
            )
            with search_limits_mod.dialogue_search_slot(req_v6):
                pass
        self.assertEqual(list(search_limits_mod._BUCKETS.keys()), [("2408:8207:1234:5678::/64", False)])
        search_limits_mod._BUCKETS.clear()

    def test_is_request_secure_downgrade_resistance_and_peeling(self) -> None:
        auth_mod.TRUST_FORWARDED_HEADERS = True
        auth_mod.TRUST_CLOUDFLARE = False

        # Client sending X-Forwarded-Proto: http to 1-hop HTTPS Nginx (which appends ", https") MUST NOT downgrade Secure flag
        req_no_downgrade = _build_asgi_request(
            client_host="127.0.0.1",
            raw_headers=[
                (b"x-forwarded-for", b"1.1.1.1, 203.0.113.10"),
                (b"x-forwarded-proto", b"http, https"),
            ],
        )
        self.assertTrue(auth_mod.is_request_secure(req_no_downgrade))

        # Client sending X-Forwarded-Proto: https to 1-hop plain-HTTP Nginx (which appends ", http") MUST stay False
        req_no_upgrade = _build_asgi_request(
            client_host="127.0.0.1",
            raw_headers=[
                (b"x-forwarded-for", b"203.0.113.10"),
                (b"x-forwarded-proto", b"https, http"),
            ],
        )
        self.assertFalse(auth_mod.is_request_secure(req_no_upgrade))

        # 2-hop chain: outer HTTPS Traefik (172.18.0.2) -> inner HTTP Nginx (172.18.0.3) -> :8000
        req_2hop_tls = _build_asgi_request(
            client_host="172.18.0.3",
            raw_headers=[
                (b"x-forwarded-for", b"203.0.113.10, 172.18.0.2"),
                (b"x-forwarded-proto", b"https, http"),
            ],
        )
        self.assertTrue(auth_mod.is_request_secure(req_2hop_tls))

        # Local cloudflared Tunnel hop (peeled_ip == cf_ip) honors CF-Visitor https when X-Forwarded-Proto is absent,
        # while mismatched spoofed CF-Connecting-IP over unsealed proxy remains False
        auth_mod.TRUST_CLOUDFLARE = True
        req_cf_tunnel = _build_asgi_request(
            client_host="127.0.0.1",
            raw_headers=[
                (b"cf-connecting-ip", b"198.51.100.77"),
                (b"x-forwarded-for", b"198.51.100.77"),
                (b"cf-visitor", b'{"scheme":"https"}'),
            ],
        )
        self.assertTrue(auth_mod.is_request_secure(req_cf_tunnel))

        req_cf_spoof = _build_asgi_request(
            client_host="127.0.0.1",
            raw_headers=[
                (b"cf-connecting-ip", b"1.2.3.4"),
                (b"x-forwarded-for", b"1.2.3.4, 203.0.113.99"),
                (b"cf-visitor", b'{"scheme":"https"}'),
            ],
        )
        self.assertFalse(auth_mod.is_request_secure(req_cf_spoof))

    def test_established_sessions_survive_shared_proxy_ip_lockout_and_expose_identity(self) -> None:
        shared_ip = "198.51.100.200"
        auth_mod.AUTH_SECRET = "round3-master-secret"
        config_mod.AUTH_SECRET = "round3-master-secret"
        auth_mod.MACHINE_TOKEN = "round3-machine-secret"
        config_mod.MACHINE_TOKEN = "round3-machine-secret"
        abuse_mod.clear_ip_login_failures(shared_ip)

        curator_sess = db_mod.create_curator_session(client_ip=shared_ip, current_secret="round3-master-secret")
        gp = db_mod.create_guest_pass("ProxyGuest", expires_days=7)
        dev = db_mod.register_guest_device(gp["id"], user_agent="ProxyBrowser", ip=shared_ip)
        dp = db_mod.create_direct_pass("jm", "10001", ttl_seconds=600)

        try:
            # Lock the shared proxy IP with 10 bad guesses
            for i in range(10):
                abuse_mod.record_ip_login_failure_and_check_lock(shared_ip, f"bad-cred-{i}")
            self.assertTrue(abuse_mod.is_ip_login_locked(shared_ip))

            # 1. Established curator session (HttpOnly cookie) succeeds despite IP lock & populates RequestAuthIdentity
            req_cur = _build_asgi_request(
                client_host="127.0.0.1",
                raw_headers=[(b"x-forwarded-for", shared_ip.encode())],
                cookies={auth_mod.COOKIE_NAME: curator_sess},
            )
            ctx_cur = asyncio.run(auth_mod.resolve_request_auth_async(req_cur))
            self.assertEqual(ctx_cur[2], "admin")
            id_cur = auth_mod.get_request_auth_identity(req_cur)
            self.assertEqual(id_cur.kind, "curator")
            self.assertEqual(id_cur.session_token, curator_sess)
            self.assertIsNotNone(id_cur.expires_at)

            # 2. Established guest device session (with matching pass cookie) succeeds despite IP lock
            req_guest = _build_asgi_request(
                client_host="127.0.0.1",
                raw_headers=[(b"x-forwarded-for", shared_ip.encode())],
                cookies={
                    auth_mod.COOKIE_NAME: gp["token"],
                    auth_mod.DEVICE_COOKIE_NAME: dev["device_token"],
                },
            )
            ctx_guest = asyncio.run(auth_mod.resolve_request_auth_async(req_guest))
            self.assertEqual(ctx_guest[2], "guest")
            id_guest = auth_mod.get_request_auth_identity(req_guest)
            self.assertEqual(id_guest.kind, "guest")
            self.assertEqual(id_guest.pass_id, gp["id"])
            self.assertEqual(id_guest.device_id, dev["id"])

            # 3. Raw master secret or fake cs_curator_ token from locked IP STILL gets 429!
            for blocked_tok in ("round3-master-secret", "cs_curator_forged_invalid_token"):
                req_blocked = _build_asgi_request(
                    client_host="127.0.0.1",
                    raw_headers=[
                        (b"x-forwarded-for", shared_ip.encode()),
                        (b"authorization", f"Bearer {blocked_tok}".encode()),
                    ],
                )
                with self.assertRaises(HTTPException) as exc:
                    asyncio.run(auth_mod.resolve_request_auth_async(req_blocked))
                self.assertEqual(exc.exception.status_code, 429)

            # 4. Unlocked direct pass populates direct_pass_id (integer PK) for IP-independent rate limiting
            abuse_mod.clear_ip_login_failures(shared_ip)
            req_dp = _build_asgi_request(
                client_host="127.0.0.1",
                cookies={auth_mod.COOKIE_NAME: dp["token"]},
            )
            asyncio.run(auth_mod.resolve_request_auth_async(req_dp))
            id_dp = auth_mod.get_request_auth_identity(req_dp)
            self.assertEqual(id_dp.kind, "direct")
            self.assertIsInstance(id_dp.direct_pass_id, int)
            self.assertIsNotNone(id_dp.expires_at)

            # 5. require_curator_or_local_machine enforces source == "local" for machine token
            req_mach_local = _build_asgi_request(
                raw_headers=[(b"x-machine-token", b"round3-machine-secret")],
                path_params={"source": "local"},
            )
            auth_mod.require_curator_or_local_machine(req_mach_local)

            req_mach_jm = _build_asgi_request(
                raw_headers=[(b"x-machine-token", b"round3-machine-secret")],
                path_params={"source": "jm"},
            )
            with self.assertRaises(HTTPException) as exc_jm:
                auth_mod.require_curator_or_local_machine(req_mach_jm)
            self.assertEqual(exc_jm.exception.status_code, 403)
        finally:
            abuse_mod.clear_ip_login_failures(shared_ip)
            db_mod.delete_guest_pass(gp["id"])
            db_mod.delete_all_curator_sessions()

    def test_preview_csrf_allowance_and_cross_port_hotlink_hardening(self) -> None:
        auth_mod.AUTH_SECRET = "csrf-preview-secret"
        config_mod.AUTH_SECRET = "csrf-preview-secret"
        auth_mod.DEV_MODE = False
        config_mod.DEV_MODE = False
        auth_mod.CORS_ALLOW_LAN = False
        auth_mod.CORS_ORIGINS = ()
        auth_mod.ENABLE_HOTLINK_PROTECTION = True
        sess = db_mod.create_curator_session(client_ip="127.0.0.1", current_secret="csrf-preview-secret")
        try:
            # vp preview (:4173 -> 127.0.0.1:8000) passes cookie CSRF when peer & Host are loopback and Sec-Fetch-Site is same-origin
            req_preview = _build_asgi_request(
                "/api/library/import",
                method="POST",
                client_host="127.0.0.1",
                raw_headers=[
                    (b"host", b"127.0.0.1:8000"),
                    (b"origin", b"http://localhost:4173"),
                    (b"sec-fetch-site", b"same-origin"),
                ],
                cookies={auth_mod.COOKIE_NAME: sess},
            )
            auth_mod.check_cookie_csrf(req_preview)

            # Browser cross-port direct fetch (Sec-Fetch-Site: same-site) from :4173 to :8000 is STILL blocked!
            req_cross_port_csrf = _build_asgi_request(
                "/api/library/import",
                method="POST",
                client_host="127.0.0.1",
                raw_headers=[
                    (b"host", b"127.0.0.1:8000"),
                    (b"origin", b"http://localhost:4173"),
                    (b"sec-fetch-site", b"same-site"),
                ],
                cookies={auth_mod.COOKIE_NAME: sess},
            )
            with self.assertRaises(HTTPException) as csrf_exc:
                auth_mod.check_cookie_csrf(req_cross_port_csrf)
            self.assertEqual(csrf_exc.exception.status_code, 403)

            # Same-NAS cross-port image hotlink (http://192.168.1.50:9000 -> :8000) is blocked in production
            req_nas_cross_port = _build_asgi_request(
                "/api/library/jm/1/pages/1/file",
                client_host="192.168.1.60",
                raw_headers=[
                    (b"host", b"192.168.1.50:8000"),
                    (b"referer", b"http://192.168.1.50:9000/dashboard"),
                ],
            )
            with self.assertRaises(HTTPException) as hl_exc:
                auth_mod.check_hotlink_protection(req_nas_cross_port)
            self.assertEqual(hl_exc.exception.status_code, 403)
        finally:
            db_mod.delete_all_curator_sessions()

    def test_models_bounds_and_abuse_lru_caps(self) -> None:
        with self.assertRaises(ValidationError):
            CreateGuestPassRequest(username="Alice", custom_token="short7")
        valid_pass = CreateGuestPassRequest(username="Alice", custom_token="valid_token_8")
        self.assertEqual(valid_pass.custom_token, "valid_token_8")

        with self.assertRaises(ValidationError):
            LoginRequest(secret="x" * 513)
        with self.assertRaises(ValidationError):
            ClaimGuestPassRequest(token="y" * 513, pin="1234")
        with self.assertRaises(ValidationError):
            ReadingProgressRequest(page=1_000_001)

        # User mutation limiter allows burst of 60 and blocks 61st
        abuse_mod.clear_user_mutation_rate_limits()
        for _ in range(60):
            self.assertTrue(abuse_mod.check_user_mutation_rate_limit("guest:99"))
        self.assertFalse(abuse_mod.check_user_mutation_rate_limit("guest:99"))
        abuse_mod.clear_user_mutation_rate_limits()

        # _guest_rate_buckets enforces _GUEST_RATE_MAX_BUCKETS ceiling
        with patch.object(abuse_mod, "_GUEST_RATE_MAX_BUCKETS", 16):
            abuse_mod._guest_rate_buckets.clear()
            for i in range(40):
                abuse_mod.check_guest_rate_limit(f"test_cap_{i}")
            self.assertLessEqual(len(abuse_mod._guest_rate_buckets), 16)
            abuse_mod._guest_rate_buckets.clear()

    def test_middleware_body_limits_anchored_routes_direct_readonly_docs_guard_and_headers(self) -> None:
        auth_mod.AUTH_SECRET = "mw-secret-2026"
        config_mod.AUTH_SECRET = "mw-secret-2026"
        auth_mod.MACHINE_TOKEN = "mw-machine-2026"
        config_mod.MACHINE_TOKEN = "mw-machine-2026"
        config_mod.DEV_MODE = False
        auth_mod.DEV_MODE = False

        gp = db_mod.create_guest_pass("MwGuest", expires_days=7)
        dev = db_mod.register_guest_device(gp["id"], user_agent="MwDev")
        dp = db_mod.create_direct_pass("jm", "777", ttl_seconds=600)

        try:
            # 1. Public /api/auth/login rejects > 1 MiB upfront Content-Length AND chunked body overflow (413)
            res_cl_413 = asyncio.run(
                _drive_middleware(
                    "/api/auth/login",
                    method="POST",
                    headers=[(b"content-length", str(2 * 1024 * 1024).encode())],
                )
            )
            self.assertEqual(res_cl_413["status"], 413)
            self.assertFalse(res_cl_413["downstream_called"])

            res_chunk_413 = asyncio.run(
                _drive_middleware(
                    "/api/auth/login",
                    method="POST",
                    chunks=[b"a" * (512 * 1024), b"b" * (512 * 1024), b"c" * 1024],
                )
            )
            self.assertEqual(res_chunk_413["status"], 413)
            self.assertEqual(res_chunk_413["chunks_delivered"], 3)

            # 2. Body read wall-clock timeout returns 408
            with patch.object(main_mod, "_DEFAULT_BODY_TIMEOUT_SECONDS", 0.03):
                res_408 = asyncio.run(
                    _drive_middleware(
                        "/api/auth/login",
                        method="POST",
                        chunks=[b'{"secret":"slow"}'],
                        chunk_delay=0.08,
                    )
                )
            self.assertEqual(res_408["status"], 408)

            # 3. Suffix bypass closed: guest PATCH .../chapters/favorite -> 403; machine PATCH .../chapters/upload-pages -> 403
            res_chap_fav = asyncio.run(
                _drive_middleware(
                    "/api/library/local/book1/chapters/favorite",
                    method="PATCH",
                    headers=[(b"x-device-token", dev["device_token"].encode())],
                )
            )
            self.assertEqual(res_chap_fav["status"], 403)
            self.assertFalse(res_chap_fav["downstream_called"])

            res_mach_patch = asyncio.run(
                _drive_middleware(
                    "/api/library/local/book1/chapters/upload-pages",
                    method="PATCH",
                    headers=[(b"x-machine-token", b"mw-machine-2026")],
                )
            )
            self.assertEqual(res_mach_patch["status"], 403)
            self.assertFalse(res_mach_patch["downstream_called"])

            # 4. Direct ticket is strictly read-only (403 on PATCH favorite & PUT progress) and rate-limited by direct_pass_id (not IP)
            for mut_method, mut_path in (
                ("PATCH", "/api/library/jm/777/favorite"),
                ("PUT", "/api/library/jm/777/progress"),
            ):
                res_dp_mut = asyncio.run(
                    _drive_middleware(
                        mut_path,
                        method=mut_method,
                        headers=[(b"authorization", f"Bearer {dp['token']}".encode())],
                    )
                )
                self.assertEqual(res_dp_mut["status"], 403)
                self.assertIn("只读", res_dp_mut["body"].decode("utf-8"))

            seen_rate_keys: list[object] = []

            def _record_key(k: object) -> bool:
                seen_rate_keys.append(k)
                return True

            with patch("app.main.check_guest_rate_limit", side_effect=_record_key):
                for spoof_ip in ("198.51.100.1", "198.51.100.2"):
                    res_dp_page = asyncio.run(
                        _drive_middleware(
                            "/api/library/jm/777/pages/1/file",
                            method="GET",
                            client_host="127.0.0.1",
                            headers=[
                                (b"x-forwarded-for", spoof_ip.encode()),
                                (b"authorization", f"Bearer {dp['token']}".encode()),
                            ],
                            consume_body_in_downstream=False,
                        )
                    )
                    self.assertEqual(res_dp_page["status"], 200)
            self.assertEqual(len(seen_rate_keys), 2)
            self.assertEqual(seen_rate_keys[0], seen_rate_keys[1])
            self.assertTrue(str(seen_rate_keys[0]).startswith("direct_pass:"))

            # 5. /docs & /openapi.json guarded behind curator when auth is enabled, and global headers + CSP attached
            res_docs_anon = asyncio.run(_drive_middleware("/openapi.json", consume_body_in_downstream=False))
            self.assertEqual(res_docs_anon["status"], 401)
            res_docs_guest = asyncio.run(
                _drive_middleware(
                    "/docs",
                    headers=[(b"x-device-token", dev["device_token"].encode())],
                    consume_body_in_downstream=False,
                )
            )
            self.assertEqual(res_docs_guest["status"], 403)
            res_docs_cur = asyncio.run(
                _drive_middleware(
                    "/docs",
                    headers=[(b"authorization", b"Bearer mw-secret-2026")],
                    consume_body_in_downstream=False,
                )
            )
            self.assertEqual(res_docs_cur["status"], 200)
            hdrs = res_docs_cur["headers"]
            self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")
            self.assertEqual(hdrs.get("referrer-policy"), "no-referrer")
            self.assertEqual(hdrs.get("x-frame-options"), "DENY")
            self.assertEqual(hdrs.get("cache-control"), "no-store")
            csp = hdrs.get("content-security-policy", "")
            self.assertIn("'wasm-unsafe-eval'", csp)
            self.assertIn("img-src 'self' blob: data:", csp)
            self.assertIn("worker-src 'self' blob:", csp)
            self.assertIn("frame-ancestors 'none'", csp)

            # 6. Full ASGI app propagation: chunked oversized /api/search/image -> 413 (not swallowed as 400)
            #    and slow-body /api/mcp/rpc -> 408 (not swallowed as 400 Parse error)
            boundary = "----PaperRoomLimitTestBoundary"
            mp_head = (
                f"--{boundary}\r\n"
                'Content-Disposition: form-data; name="file"; filename="test.jpg"\r\n'
                "Content-Type: image/jpeg\r\n\r\n"
            ).encode()
            mp_tail = f"\r\n--{boundary}--\r\n".encode()
            with (
                patch.object(main_mod, "_IMAGE_SEARCH_BODY_LIMIT_BYTES", 1024),
                patch("app.routers.search.check_imsearch_status", return_value={"available": True}),
            ):
                res_img_413 = asyncio.run(
                    _drive_full_app(
                        "/api/search/image",
                        method="POST",
                        headers=[
                            (b"authorization", b"Bearer mw-secret-2026"),
                            (b"content-type", f"multipart/form-data; boundary={boundary}".encode()),
                        ],
                        chunks=[mp_head, b"x" * 700, b"y" * 700, mp_tail],
                    )
                )
            self.assertEqual(res_img_413["status"], 413)

            with patch.object(main_mod, "_MCP_BODY_TIMEOUT_SECONDS", 0.03):
                res_mcp_408 = asyncio.run(
                    _drive_full_app(
                        "/api/mcp/rpc",
                        method="POST",
                        headers=[
                            (b"authorization", b"Bearer mw-secret-2026"),
                            (b"content-type", b"application/json"),
                        ],
                        chunks=[b'{"jsonrpc":"2.0","id":1,"method":"ping"}'],
                        chunk_delay=0.08,
                    )
                )
            self.assertEqual(res_mcp_408["status"], 408)
        finally:
            db_mod.delete_guest_pass(gp["id"])
            db_mod.clean_expired_direct_passes()


if __name__ == "__main__":
    unittest.main()
