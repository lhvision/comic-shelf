from __future__ import annotations

import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from app.models import ComicMeta, FetchedComic, RemotePage
from app.providers.base import safe_get_with_redirects
from app.providers.jm import JMProvider, _is_safe_remote_domain, _mask_sensitive, _validate_jm_redirect_host


class TestJMProvider(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp_dir.name)
        self.provider = JMProvider()
        self.provider._domain_cache_file = self.tmp_path / "jm_html_domain.json"
        self.provider._session_cache_file = self.tmp_path / "jm_session.json"
        if hasattr(self.provider._tls, "session"):
            delattr(self.provider._tls, "session")
        # 默认隔离 API 真实网络请求，防止离线单测外联打到官方 CDN/API
        self.api_patcher = patch.object(
            self.provider,
            "_make_api_client",
            side_effect=RuntimeError("API Client mock disabled by default in test suite"),
        )
        self.api_patcher.start()
        # 默认隔离 HTML 日期探测外联，防止离线单测向远端发起网页请求
        self.html_dates_patcher = patch.object(
            self.provider,
            "_try_extract_html_dates",
            return_value=("", ""),
        )
        self.html_dates_patcher.start()

    def tearDown(self) -> None:
        self.html_dates_patcher.stop()
        self.api_patcher.stop()
        self.tmp_dir.cleanup()

    def test_normalize_id(self) -> None:
        self.assertEqual(self.provider.normalize_id("523607"), "523607")
        self.assertEqual(self.provider.normalize_id("JM523607"), "523607")
        self.assertEqual(self.provider.normalize_id("  jm523607  "), "523607")
        self.assertEqual(self.provider.normalize_id("123"), "123")
        self.assertEqual(self.provider.normalize_id("JM123"), "123")
        self.assertEqual(self.provider.normalize_id("JM12345678"), "12345678")
        self.assertEqual(self.provider.normalize_id("JM1234567890"), "1234567890")

        with self.assertRaises(ValueError):
            self.provider.normalize_id("12")  # too short (< 3 digits)
        with self.assertRaises(ValueError):
            self.provider.normalize_id("JM12345678901")  # too long (> 10 digits)
        with self.assertRaises(ValueError):
            self.provider.normalize_id("abc523607")  # invalid prefix

    def test_safe_remote_domain_ssrf_protection(self) -> None:
        # Legitimate public domains
        self.assertTrue(_is_safe_remote_domain("18comic.vip"))
        self.assertTrue(_is_safe_remote_domain("cdn-msp.jmapiproxy1.cc"))
        self.assertTrue(_is_safe_remote_domain("jmcomic.me"))
        self.assertTrue(_is_safe_remote_domain("img.example.com"))

        # SSRF: loopback, link-local, private LAN, cloud metadata, CGNAT (100.64.0.0/10), unspecified
        self.assertFalse(_is_safe_remote_domain("127.0.0.1"))
        self.assertFalse(_is_safe_remote_domain("127.0.0.1:8080"))
        self.assertFalse(_is_safe_remote_domain("0.0.0.0"))
        self.assertFalse(_is_safe_remote_domain("10.0.0.1"))
        self.assertFalse(_is_safe_remote_domain("100.64.0.1"))
        self.assertFalse(_is_safe_remote_domain("100.100.100.200"))
        self.assertFalse(_is_safe_remote_domain("172.16.0.1"))
        self.assertFalse(_is_safe_remote_domain("192.168.1.1:80"))
        self.assertFalse(_is_safe_remote_domain("169.254.169.254"))
        self.assertFalse(_is_safe_remote_domain("::1"))
        self.assertFalse(_is_safe_remote_domain("::"))
        self.assertFalse(_is_safe_remote_domain("[::1]:8080"))
        self.assertFalse(_is_safe_remote_domain("::ffff:100.64.0.1"))
        self.assertFalse(_is_safe_remote_domain("fe80::1"))

        # SSRF: octal / hex / obfuscated IP representations
        self.assertFalse(_is_safe_remote_domain("0177.0.0.1"))

        # SSRF: URI components, userinfo credentials, path traversal tokens (including post-colon)
        self.assertFalse(_is_safe_remote_domain("attacker.com@127.0.0.1"))
        self.assertFalse(_is_safe_remote_domain("trusted.com:80@127.0.0.1"))
        self.assertFalse(_is_safe_remote_domain("trusted.com:80/evil"))
        self.assertFalse(_is_safe_remote_domain("trusted.com:80?query"))
        self.assertFalse(_is_safe_remote_domain("trusted.com:80#hash"))
        self.assertFalse(_is_safe_remote_domain("trusted.com:80%2f"))
        self.assertFalse(_is_safe_remote_domain("foo.com/bar"))
        self.assertFalse(_is_safe_remote_domain("foo.com?bar"))
        self.assertFalse(_is_safe_remote_domain("foo.com#bar"))

        # SSRF: internal / unresolvable top-level domains & blacklisted hostnames
        self.assertFalse(_is_safe_remote_domain("localhost"))
        self.assertFalse(_is_safe_remote_domain("broadcasthost"))
        self.assertFalse(_is_safe_remote_domain("jm-88.cc"))  # parked advertising domain
        self.assertFalse(_is_safe_remote_domain("gateway.lan"))
        self.assertFalse(_is_safe_remote_domain("printer.local"))
        self.assertFalse(_is_safe_remote_domain("service.internal"))
        self.assertFalse(_is_safe_remote_domain("test.invalid"))
        self.assertFalse(_is_safe_remote_domain("nas.home.arpa"))

        # Malformed / empty / single-token
        self.assertFalse(_is_safe_remote_domain(""))
        self.assertFalse(_is_safe_remote_domain("   "))
        self.assertFalse(_is_safe_remote_domain("internalhost"))
        self.assertFalse(_is_safe_remote_domain("a" * 255))

    def test_mask_sensitive(self) -> None:
        with patch("app.providers.jm.JM_PASSWORD", "SuperSecretPass!123"):
            msg = "Error connecting to http://alice:SuperSecretPass!123@127.0.0.1:7890"
            masked = _mask_sensitive(msg)
            self.assertNotIn("SuperSecretPass!123", masked)
            self.assertIn("***", masked)

            # Error without username
            msg2 = "Proxy failed: socks5://:MyProxyPass@1.2.3.4:1080"
            masked2 = _mask_sensitive(msg2)
            self.assertNotIn("MyProxyPass", masked2)

        # Short password (e.g. 2 characters): masks inside credentials, does not replace regular text
        with patch("app.providers.jm.JM_PASSWORD", "ab"):
            cred_msg = "Proxy auth failed: http://user:ab@127.0.0.1:8080"
            self.assertIn(":***@", _mask_sensitive(cred_msg))
            normal_msg = "about this abstract album"
            self.assertEqual(_mask_sensitive(normal_msg), "about this abstract album")

    def test_proxy_helpers(self) -> None:
        # 1. Sanitize proxy URLs
        self.assertEqual(self.provider._sanitize_proxy(""), "")
        self.assertEqual(self.provider._sanitize_proxy("  "), "")
        self.assertEqual(
            self.provider._sanitize_proxy("127.0.0.1:7890"),
            "http://127.0.0.1:7890",
        )
        self.assertEqual(
            self.provider._sanitize_proxy("socks5://127.0.0.1:1080"),
            "socks5://127.0.0.1:1080",
        )

        # 2. Control proxy
        with patch("app.providers.jm.JM_PROXY", "http://127.0.0.1:7890"):
            proxies = self.provider._get_control_proxies()
            self.assertEqual(
                proxies,
                {"http": "http://127.0.0.1:7890", "https": "http://127.0.0.1:7890"},
            )

        with patch("app.providers.jm.JM_PROXY", ""):
            self.assertIsNone(self.provider._get_control_proxies())

        # 3. Image proxy modes (auto, direct)
        with patch("app.providers.jm.JM_PROXY", "http://127.0.0.1:7890"):
            # Auto: follows JM_PROXY
            with patch("app.providers.jm.JM_IMAGE_PROXY_MODE", "auto"):
                self.assertEqual(
                    self.provider._get_image_proxies(),
                    {"http": "http://127.0.0.1:7890", "https": "http://127.0.0.1:7890"},
                )

            # Direct: forces None (direct connect even if JM_PROXY is set)
            with patch("app.providers.jm.JM_IMAGE_PROXY_MODE", "direct"):
                self.assertIsNone(self.provider._get_image_proxies())

        with patch("app.providers.jm.JM_PROXY", ""):
            # Without JM_PROXY, both auto and direct return None
            with patch("app.providers.jm.JM_IMAGE_PROXY_MODE", "auto"):
                self.assertIsNone(self.provider._get_image_proxies())
            with patch("app.providers.jm.JM_IMAGE_PROXY_MODE", "direct"):
                self.assertIsNone(self.provider._get_image_proxies())

    def test_magic_bytes_detection(self) -> None:
        # Valid image headers
        jpeg_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF" + b"\x00" * 20
        png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + b"\x00" * 20
        webp_bytes = b"RIFF\x20\x00\x00\x00WEBPVP8 " + b"\x00" * 20
        gif_bytes = b"GIF89a\x01\x00\x01\x00" + b"\x00" * 20
        avif_bytes = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00" + b"\x00" * 20

        self.assertTrue(self.provider._is_image_bytes(jpeg_bytes))
        self.assertTrue(self.provider._is_image_bytes(png_bytes))
        self.assertTrue(self.provider._is_image_bytes(webp_bytes))
        self.assertTrue(self.provider._is_image_bytes(gif_bytes))
        self.assertTrue(self.provider._is_image_bytes(avif_bytes))

        # Invalid payloads (WAF HTML challenge / error text / garbage)
        html_payload = b"<!DOCTYPE html><html><head><title>Cloudflare Just a moment...</title></head></html>"
        json_payload = b'{"code": 403, "message": "Access Denied"}'
        short_bytes = b"abc"

        self.assertFalse(self.provider._is_image_bytes(html_payload))
        self.assertFalse(self.provider._is_image_bytes(json_payload))
        self.assertFalse(self.provider._is_image_bytes(short_bytes))

    def test_session_cache_lifecycle(self) -> None:
        with patch("app.providers.jm.JM_USERNAME", "alice"):
            # Initial: no session cache
            self.assertIsNone(self.provider._load_session_cache())

            # Save cookies
            cookies = {"AVS": "token_123", "ipm5": "ipm_val"}
            self.provider._save_session_cache(cookies)

            # Check POSIX file permissions (chmod 0o600)
            if hasattr(os, "stat"):
                mode = self.provider._session_cache_file.stat().st_mode & 0o777
                self.assertEqual(mode, 0o600)

            # Load cookies: matches username and within TTL
            loaded = self.provider._load_session_cache()
            self.assertEqual(loaded, cookies)

            # Username mismatch invalidates cache
            with patch("app.providers.jm.JM_USERNAME", "bob"):
                self.assertIsNone(self.provider._load_session_cache())

            # Corrupted / null timestamp in session file must not raise TypeError/ValueError
            self.provider.save_secure_session(
                self.provider._session_cache_file,
                {"cookies": cookies, "username": "alice", "ts": None},
            )
            self.assertIsNone(self.provider._load_session_cache())

            self.provider.save_secure_session(
                self.provider._session_cache_file,
                {"cookies": cookies, "username": "alice", "ts": "not_a_number"},
            )
            self.assertIsNone(self.provider._load_session_cache())

            # Cookies with CRLF control characters are filtered out
            self.provider.save_secure_session(
                self.provider._session_cache_file,
                {
                    "cookies": {"bad\r\nkey": "val", "bad_val": "val\r\ninjected", "clean": "good_token"},
                    "username": "alice",
                    "ts": time.time(),
                },
            )
            self.assertEqual(self.provider._load_session_cache(), {"clean": "good_token"})

            # Hand-crafted session file without "ts" key is tolerated and loaded
            self.provider.save_secure_session(
                self.provider._session_cache_file,
                {"cookies": {"AVS": "manual_token"}, "username": "alice"},
            )
            self.assertEqual(self.provider._load_session_cache(), {"AVS": "manual_token"})

    def test_get_valid_cookies_concurrent_refresh_grace_window(self) -> None:
        with patch("app.providers.jm.JM_USERNAME", "alice"), patch("app.providers.jm.JM_PASSWORD", "secret123"):
            # Simulate thread 1 just completed login and cached cookies 2 seconds ago
            cookies = {"AVS": "fresh_token_xyz"}
            self.provider._save_session_cache(cookies)

            with patch.object(self.provider, "_perform_login") as mock_login:
                # Thread 2 enters with force_refresh=True, but should reuse recently refreshed cookies
                res = self.provider._get_valid_cookies(force_refresh=True)
                self.assertEqual(res, cookies)
                mock_login.assert_not_called()

    def test_get_valid_cookies_login_failure_cooldown(self) -> None:
        with patch("app.providers.jm.JM_USERNAME", "alice"), patch("app.providers.jm.JM_PASSWORD", "secret123"):
            # When login fails, it returns None
            with patch.object(self.provider, "_perform_login", return_value=None) as mock_login:
                res1 = self.provider._get_valid_cookies(force_refresh=True)
                self.assertIsNone(res1)
                self.assertEqual(mock_login.call_count, 1)

                # Subsequent call within 15s cooldown should skip _perform_login to prevent thundering herd
                res2 = self.provider._get_valid_cookies(force_refresh=True)
                self.assertIsNone(res2)
                self.assertEqual(mock_login.call_count, 1)

    def test_reentrant_lock_prevents_nested_deadlock(self) -> None:
        # When _get_valid_cookies calls _perform_login, which calls resolve_html_domain,
        # both acquire self.provider._lock on the same thread. It must be an RLock to avoid deadlock.
        acquired = False
        with self.provider._lock, self.provider._lock:
            acquired = True
        self.assertTrue(acquired)

    def test_fetch_restricted_album_guidance_when_anonymous(self) -> None:
        mock_client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.url = "https://18comic.vip/login"
        mock_resp.text = "<html>此本子需要登入後才能觀看</html>"
        mock_client.get.return_value = mock_resp

        with (
            patch.object(self.provider, "_make_html_client", return_value=mock_client),
            patch("app.providers.jm.JM_USERNAME", ""),
            patch("app.providers.jm.JM_PASSWORD", ""),
        ):
            with self.assertRaises(ValueError) as ctx:
                self.provider.fetch("523607")
            self.assertIn("受权限保护（需登录查看）", str(ctx.exception))
            self.assertIn("JM_USERNAME", str(ctx.exception))

    def test_fetch_restricted_album_modal_screen_guidance(self) -> None:
        """测试网页端弹出「無效A漫連結/消失於無盡宇宙/看不到?登入看看」弹窗时，准确判定为受限需登录而非下架。"""
        mock_client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.url = "https://18comic.vip/error/album_missing"
        mock_resp.text = "<html><div>錯誤: 無效A漫連結</div><div>此漫畫已消失於無盡宇宙中</div><button>看不到?登入看看</button></html>"
        mock_client.get.return_value = mock_resp

        with (
            patch.object(self.provider, "_make_html_client", return_value=mock_client),
            patch("app.providers.jm.JM_USERNAME", ""),
            patch("app.providers.jm.JM_PASSWORD", ""),
        ):
            with self.assertRaises(ValueError) as ctx:
                self.provider.fetch("523607")
            self.assertIn("受权限保护（需登录查看）", str(ctx.exception))
            self.assertIn("JM_USERNAME", str(ctx.exception))

    def test_fetch_restricted_episode_guidance_when_anonymous(self) -> None:
        mock_client = MagicMock()
        mock_album_resp = MagicMock()
        mock_album_resp.url = "https://18comic.vip/album/523607"
        mock_album_resp.text = "<html>Valid Album HTML</html>"

        mock_photo_resp = MagicMock()
        mock_photo_resp.url = "https://18comic.vip/login"
        mock_photo_resp.text = "<html>需登入後才能觀看</html>"

        mock_client.get.side_effect = [mock_album_resp, mock_photo_resp]

        mock_detail = MagicMock()
        mock_detail.name = "单话受限本子"
        mock_detail.authors = ["测试作者"]
        mock_detail.works = []
        mock_detail.actors = []
        mock_detail.tags = []
        mock_detail.description = ""
        mock_detail.episode_list = [("523607", "1", "第 1 話")]
        mock_detail.page_count = 1
        mock_detail.pub_date = ""
        mock_detail.update_date = ""
        mock_detail.views = ""
        mock_detail.likes = ""
        mock_detail.comment_count = 0

        with (
            patch.object(self.provider, "_make_html_client", return_value=mock_client),
            patch("app.providers.jm.JM_USERNAME", ""),
            patch("app.providers.jm.JM_PASSWORD", ""),
            patch("jmcomic.JmcomicText.analyse_jm_album_html", return_value=mock_detail),
        ):
            with self.assertRaises(ValueError) as ctx:
                self.provider.fetch("523607")
            self.assertIn("受权限保护（需登录查看）", str(ctx.exception))
            self.assertIn("JM_USERNAME", str(ctx.exception))

    def test_fetch_restricted_album_self_healing_with_credentials(self) -> None:
        mock_client1 = MagicMock()
        mock_resp_fail = MagicMock()
        mock_resp_fail.url = "https://18comic.vip/login"
        mock_resp_fail.text = "需要登入後才能觀看"
        mock_client1.get.return_value = mock_resp_fail

        mock_client2 = MagicMock()
        mock_resp_succ = MagicMock()
        mock_resp_succ.url = "https://18comic.vip/album/523607"
        mock_resp_succ.text = "<html>Valid Album HTML</html>"
        mock_client2.get.return_value = mock_resp_succ

        mock_detail = MagicMock()
        mock_detail.name = "测试受限本子"
        mock_detail.authors = ["测试作者"]
        mock_detail.works = []
        mock_detail.actors = []
        mock_detail.tags = ["限制级"]
        mock_detail.description = "测试描述"
        mock_detail.episode_list = []
        mock_detail.page_count = 10
        mock_detail.pub_date = "2026-09-18"
        mock_detail.update_date = "2026-09-18"
        mock_detail.views = "1000"
        mock_detail.likes = "500"
        mock_detail.comment_count = 10

        mock_photo = MagicMock()
        mock_photo.page_arr = ["1.jpg"]
        mock_photo.scramble_id = "220980"
        mock_photo.data_original_0 = "https://cdn-msp.jmapiproxy1.cc/media/photos/523607/1.jpg"
        mock_photo.data_original_domain = "cdn-msp.jmapiproxy1.cc"
        mock_photo.get_data_original_query_params.return_value = ""

        mock_img = MagicMock()
        mock_img.download_url = "https://cdn-msp.jmapiproxy1.cc/media/photos/523607/1.jpg"
        mock_img.img_file_suffix = ".jpg"
        mock_photo.create_image_detail.return_value = mock_img

        call_count = 0

        def client_factory(force_refresh_session: bool = False):
            nonlocal call_count
            call_count += 1
            return mock_client2 if force_refresh_session else mock_client1

        with (
            patch.object(self.provider, "_make_html_client", side_effect=client_factory),
            patch("app.providers.jm.JM_USERNAME", "my_jm_user"),
            patch("app.providers.jm.JM_PASSWORD", "my_password"),
            patch("jmcomic.JmcomicText.analyse_jm_album_html", return_value=mock_detail),
            patch("jmcomic.JmcomicText.analyse_jm_photo_html", return_value=mock_photo),
        ):
            comic = self.provider.fetch("523607")
            self.assertEqual(comic.meta.title, "测试受限本子")
            self.assertEqual(comic.meta.display_id, "JM523607")
            self.assertEqual(call_count, 2)  # Refreshed session and retried

    def test_download_page_decodes_via_jm_image_tool(self) -> None:
        """JM 画页必须经 JmImageTool.get_num_by_url + decode_and_save 解密，严禁直接返回/落盘未解密字节。"""
        meta = ComicMeta(
            source="jm",
            source_id="523607",
            display_id="JM523607",
            title="加密测试本",
            cover_count=1,
            pages=[],
        )
        page_url = "https://cdn-msp.jmapiproxy1.cc/media/photos/523607/00001.webp"
        page = RemotePage(
            index=1,
            url=page_url,
            file="00001.webp",
            ext=".webp",
            scramble_id="220980",
            chapter="",
            headers={},
        )
        comic = FetchedComic(meta=meta, remote_pages=[page])

        raw_scrambled = b"RIFF\x20\x00\x00\x00WEBPVP8 " + b"\xaa" * 64
        decoded_payload = b"RIFF\x20\x00\x00\x00WEBPVP8 " + b"\x55" * 64

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.content = raw_scrambled

        mock_session = MagicMock()
        mock_session.get.return_value = mock_resp
        mock_img = MagicMock()

        def fake_decode_and_save(num: int, img: object, save_path: str) -> None:
            self.assertEqual(num, 6)
            self.assertIs(img, mock_img)
            Path(save_path).write_bytes(decoded_payload)

        with (
            patch.object(self.provider, "_session", return_value=mock_session),
            patch("jmcomic.JmImageTool.get_num_by_url", return_value=6) as mock_get_num,
            patch("jmcomic.JmImageTool.open_image", return_value=mock_img) as mock_open,
            patch("jmcomic.JmImageTool.decode_and_save", side_effect=fake_decode_and_save) as mock_decode,
        ):
            result = self.provider.download_page(comic, page)

        mock_get_num.assert_called_once_with("220980", page_url)
        mock_open.assert_called_once_with(raw_scrambled)
        mock_decode.assert_called_once()
        mock_img.close.assert_called_once()
        self.assertEqual(result, decoded_payload)
        self.assertNotEqual(result, raw_scrambled)

    def test_download_page_multi_cdn_failover_on_waf_html(self) -> None:
        meta = ComicMeta(
            source="jm",
            source_id="523607",
            display_id="JM523607",
            title="测试本子",
            cover_count=1,
            pages=[],
        )
        page = RemotePage(
            index=1,
            url="https://cdn-msp.jmapiproxy1.cc/media/photos/523607/00001.webp",
            file="00001.webp",
            ext=".webp",
            scramble_id="",
            chapter="",
            headers={},
        )
        comic = FetchedComic(meta=meta, remote_pages=[page])

        # First request to primary CDN returns WAF HTML 200 challenge
        waf_resp = MagicMock()
        waf_resp.status_code = 200
        waf_resp.content = b"<!DOCTYPE html><html><body>Captcha Required</body></html>"

        # Second request to failover candidate CDN returns valid JPEG bytes
        valid_img_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF" + b"\x00" * 64
        succ_resp = MagicMock()
        succ_resp.status_code = 200
        succ_resp.content = valid_img_bytes

        mock_session = MagicMock()
        mock_session.get.side_effect = [waf_resp, succ_resp]

        with patch.object(self.provider, "_session", return_value=mock_session), patch("time.sleep", return_value=None):
            decoded = self.provider.download_page(comic, page)
            self.assertEqual(decoded, valid_img_bytes)
            self.assertEqual(mock_session.get.call_count, 2)

            # Check URLs: first request was original domain, second was failover domain
            first_call_url = mock_session.get.call_args_list[0][0][0]
            second_call_url = mock_session.get.call_args_list[1][0][0]
            self.assertIn("cdn-msp.jmapiproxy1.cc", first_call_url)
            self.assertNotIn("cdn-msp.jmapiproxy1.cc", second_call_url)

    def test_download_page_blocks_unsafe_cdn_candidates(self) -> None:
        meta = ComicMeta(
            source="jm",
            source_id="523607",
            display_id="JM523607",
            title="测试本子",
            cover_count=1,
            pages=[],
        )
        # Injected SSRF / unsafe CDN URL
        page = RemotePage(
            index=1,
            url="http://127.0.0.1:8080/media/photos/523607/00001.webp",
            file="00001.webp",
            ext=".webp",
            scramble_id="",
            chapter="",
            headers={},
        )
        comic = FetchedComic(meta=meta, remote_pages=[page])

        with patch("jmcomic.JmModuleConfig.DOMAIN_IMAGE_LIST", ["10.0.0.1", "localhost"]):
            with self.assertRaises(RuntimeError) as ctx:
                self.provider.download_page(comic, page)
            self.assertIn("未找到可信安全的图片 CDN 域名", str(ctx.exception))

    def test_fetch_via_api_success(self) -> None:
        self.api_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_detail = MagicMock()
            mock_detail.name = "API解析画卷"
            mock_detail.authors = ["API作者"]
            mock_detail.works = []
            mock_detail.actors = []
            mock_detail.tags = ["全彩"]
            mock_detail.description = "API描述"
            mock_detail.episode_list = [("1208546", "1", "第一话")]
            mock_detail.page_count = 1
            mock_detail.pub_date = "2026-09-18"
            mock_detail.update_date = "2026-09-18"
            mock_detail.views = "100"
            mock_detail.likes = "50"
            mock_detail.comment_count = 5

            mock_photo = MagicMock()
            mock_photo.page_arr = ["1.webp"]
            mock_photo.scramble_id = "220980"
            mock_photo.data_original_0 = None
            mock_photo.data_original_domain = "cdn-msp.jmapinodeudzn.net"

            mock_img = MagicMock()
            mock_img.download_url = "https://cdn-msp.jmapinodeudzn.net/media/photos/1208546/00001.webp"
            mock_img.img_file_suffix = ".webp"
            mock_photo.create_image_detail.return_value = mock_img

            mock_api_client.get_album_detail.return_value = mock_detail
            mock_api_client.get_photo_detail.return_value = mock_photo

            with patch.object(self.provider, "_make_api_client", return_value=mock_api_client):
                comic = self.provider.fetch("1208546")
                self.assertEqual(comic.meta.title, "API解析画卷")
                self.assertEqual(comic.meta.display_id, "JM1208546")
                self.assertEqual(len(comic.remote_pages), 1)
                self.assertEqual(comic.remote_pages[0].scramble_id, "220980")
                mock_api_client.get_album_detail.assert_called_once_with("1208546", allow_redirect=False)
        finally:
            self.api_patcher.start()

    def test_fetch_via_api_restricted_self_healing(self) -> None:
        self.api_patcher.stop()
        try:
            from jmcomic import MissingAlbumPhotoException

            mock_client1 = MagicMock()
            mock_client1.get_album_detail.side_effect = MissingAlbumPhotoException("Album requires login", {})

            mock_client2 = MagicMock()
            mock_detail = MagicMock()
            mock_detail.name = "受限自愈画卷"
            mock_detail.authors = []
            mock_detail.works = []
            mock_detail.actors = []
            mock_detail.tags = []
            mock_detail.description = ""
            mock_detail.episode_list = []
            mock_detail.page_count = 0
            mock_detail.pub_date = ""
            mock_detail.update_date = ""
            mock_detail.views = ""
            mock_detail.likes = ""
            mock_detail.comment_count = 0
            mock_client2.get_album_detail.return_value = mock_detail

            mock_photo = MagicMock()
            mock_photo.page_arr = ["1.webp"]
            mock_photo.scramble_id = "0"
            mock_photo.data_original_0 = None
            mock_photo.data_original_domain = "cdn-msp.jmapiproxy1.cc"
            mock_img = MagicMock()
            mock_img.download_url = "https://cdn-msp.jmapiproxy1.cc/1.webp"
            mock_img.img_file_suffix = ".webp"
            mock_photo.create_image_detail.return_value = mock_img
            mock_client2.get_photo_detail.return_value = mock_photo

            call_count = 0

            def api_factory(force_refresh_session: bool = False):
                nonlocal call_count
                call_count += 1
                return mock_client2 if force_refresh_session else mock_client1

            with (
                patch.object(self.provider, "_make_api_client", side_effect=api_factory),
                patch("app.providers.jm.JM_USERNAME", "alice"),
                patch("app.providers.jm.JM_PASSWORD", "secret123"),
            ):
                comic = self.provider.fetch("1208546")
                self.assertEqual(comic.meta.title, "受限自愈画卷")
                self.assertEqual(call_count, 2)
        finally:
            self.api_patcher.start()

    def test_fetch_via_api_restricted_guidance_when_anonymous(self) -> None:
        self.api_patcher.stop()
        try:
            from jmcomic import MissingAlbumPhotoException

            mock_client = MagicMock()
            mock_client.get_album_detail.side_effect = MissingAlbumPhotoException("Missing album", {})

            mock_html_client = MagicMock()
            mock_resp = MagicMock()
            mock_resp.url = "https://18comic.vip/login"
            mock_resp.text = "<html>需登入後才能觀看</html>"
            mock_html_client.get.return_value = mock_resp

            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_client),
                patch.object(self.provider, "_make_html_client", return_value=mock_html_client),
                patch("app.providers.jm.JM_USERNAME", ""),
                patch("app.providers.jm.JM_PASSWORD", ""),
            ):
                with self.assertRaises(ValueError) as ctx:
                    self.provider.fetch("1208546")
                self.assertIn("受权限保护（需登录查看）", str(ctx.exception))
                self.assertIn("JM_USERNAME", str(ctx.exception))
        finally:
            self.api_patcher.start()

    def test_format_addtime(self) -> None:
        from app.providers.jm import _format_addtime

        # Valid timestamps in UTC+8
        self.assertEqual(_format_addtime("1641115378"), "2022-01-02")
        self.assertEqual(_format_addtime(1641115378), "2022-01-02")
        self.assertEqual(_format_addtime("1650693900"), "2022-04-23")
        self.assertEqual(_format_addtime("1579188433"), "2020-01-16")
        self.assertEqual(_format_addtime("1641115378.0"), "2022-01-02")
        self.assertEqual(_format_addtime(1641115378.0), "2022-01-02")
        self.assertEqual(_format_addtime("1641115378000"), "2022-01-02")
        self.assertEqual(_format_addtime("2022-01-02"), "2022-01-02")

        # Invalid or empty values
        self.assertEqual(_format_addtime(""), "")
        self.assertEqual(_format_addtime(None), "")
        self.assertEqual(_format_addtime("0"), "")
        self.assertEqual(_format_addtime(-1), "")
        self.assertEqual(_format_addtime("invalid"), "")

    def test_fetch_via_api_preserves_addtime_and_total_photos(self) -> None:
        self.api_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.API_CHAPTER = "/chapter"
            mock_api_client.append_params_to_url.side_effect = lambda u, p: f"{u}?id={p.get('id')}"

            # Mock raw response for album with addtime
            album_resp = MagicMock()
            album_resp.encoded_data = "some_b64"
            album_resp.res_data = {
                "id": 301699,
                "name": "测试漫画",
                "images": [],
                "addtime": "1641115378",  # 2022-01-02
                "description": "测试简介",
                "total_views": "100",
                "total_photos": 29,
                "likes": "50",
                "series": [],
                "series_id": "0",
                "comment_total": "5",
                "author": ["甘露アメ"],
                "tags": ["萝莉"],
                "works": [],
                "actors": [],
                "related_list": [],
                "liked": False,
                "is_favorite": False,
            }

            # Mock raw response for chapter with addtime
            chapter_resp = MagicMock()
            chapter_resp.encoded_data = "some_b64"
            chapter_resp.res_data = {
                "id": 301699,
                "name": "第 1 话",
                "series": [],
                "series_id": "0",
                "tags": "萝莉",
                "addtime": "1641115378",
                "images": ["00001.webp"],
                "is_favorite": False,
                "liked": False,
            }

            def req_api_mock(url: str):
                if "/album" in url:
                    return album_resp
                return chapter_resp

            mock_api_client.req_api.side_effect = req_api_mock
            mock_api_client.get_scramble_id.return_value = "220980"

            with patch.object(self.provider, "_make_api_client", return_value=mock_api_client):
                comic = self.provider.fetch("301699")
                self.assertEqual(comic.meta.published_at, "2022-01-02")
                self.assertEqual(comic.meta.updated_at, "2022-01-02")
                self.assertEqual(comic.meta.page_count, 1)  # 1 remote page mocked
                self.assertEqual(comic.meta.authors, ["甘露アメ"])
        finally:
            self.api_patcher.start()

    def test_fetch_via_api_multi_chapter_date_progression(self) -> None:
        self.api_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.API_CHAPTER = "/chapter"
            mock_api_client.append_params_to_url.side_effect = lambda u, p: f"{u}?id={p.get('id')}"

            album_resp = MagicMock()
            album_resp.encoded_data = "some_b64"
            album_resp.res_data = {
                "id": 301699,
                "name": "连载漫画",
                "images": [],
                "addtime": "1641115378",  # 2022-01-02
                "description": "",
                "total_views": "100",
                "total_photos": 2,
                "likes": "50",
                "series": [
                    {"id": "1001", "sort": "1", "name": "第 1 话"},
                    {"id": "1002", "sort": "2", "name": "第 2 话"},
                ],
                "series_id": "0",
                "comment_total": "5",
                "author": ["甘露アメ"],
                "tags": [],
                "works": [],
                "actors": [],
                "related_list": [],
                "liked": False,
                "is_favorite": False,
            }

            chap1_resp = MagicMock()
            chap1_resp.encoded_data = "some_b64"
            chap1_resp.res_data = {
                "id": 1001,
                "name": "第 1 话",
                "series": [{"id": "1001", "sort": "1", "name": "第 1 话"}],
                "series_id": 301699,
                "tags": "",
                "addtime": "1641115378",  # 2022-01-02
                "images": ["00001.webp"],
                "is_favorite": False,
                "liked": False,
            }

            chap2_resp = MagicMock()
            chap2_resp.encoded_data = "some_b64"
            chap2_resp.res_data = {
                "id": 1002,
                "name": "第 2 话",
                "series": [{"id": "1002", "sort": "2", "name": "第 2 话"}],
                "series_id": 301699,
                "tags": "",
                "addtime": "1650693900",  # 2022-04-23
                "images": ["00002.webp"],
                "is_favorite": False,
                "liked": False,
            }

            def req_api_mock(url: str):
                if "/album" in url:
                    return album_resp
                if "id=1001" in url:
                    return chap1_resp
                return chap2_resp

            mock_api_client.req_api.side_effect = req_api_mock
            mock_api_client.get_scramble_id.return_value = "220980"

            with patch.object(self.provider, "_make_api_client", return_value=mock_api_client):
                comic = self.provider.fetch("301699")
                self.assertEqual(comic.meta.published_at, "2022-01-02")
                self.assertEqual(comic.meta.updated_at, "2022-04-23")
                self.assertEqual(comic.meta.page_count, 2)
                self.assertEqual(len(comic.meta.chapters), 2)
        finally:
            self.api_patcher.start()

    def test_fetch_via_api_incremental_preserves_existing_updated_at(self) -> None:
        self.api_patcher.stop()
        try:
            from app.models import ComicMeta, FetchedComic, RemotePage

            existing = FetchedComic(
                meta=ComicMeta(
                    source="jm",
                    source_id="301699",
                    display_id="JM301699",
                    title="测试漫画",
                    published_at="2022-01-02",
                    updated_at="2024-05-10",
                    page_count=1,
                    chapters=[],
                ),
                remote_pages=[
                    RemotePage(
                        index=1,
                        url="http://img/1",
                        file="00001.webp",
                        ext=".webp",
                        scramble_id="0",
                        chapter="",
                    )
                ],
            )

            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.append_params_to_url.side_effect = lambda u, p: f"{u}?id={p.get('id')}"

            album_resp = MagicMock()
            album_resp.encoded_data = "some_b64"
            album_resp.res_data = {
                "id": 301699,
                "name": "测试漫画",
                "images": [],
                "addtime": "1641115378",  # 2022-01-02
                "description": "测试简介",
                "total_views": "100",
                "total_photos": 1,
                "likes": "50",
                "series": [],
                "series_id": "0",
                "comment_total": "5",
                "author": ["甘露アメ"],
                "tags": [],
                "works": [],
                "actors": [],
                "related_list": [],
                "liked": False,
                "is_favorite": False,
            }

            mock_api_client.req_api.return_value = album_resp
            mock_api_client.get_scramble_id.return_value = "220980"

            with patch.object(self.provider, "_make_api_client", return_value=mock_api_client):
                comic = self.provider.fetch("301699", existing=existing)
                # Ensure updated_at does not regress back to 2022-01-02
                self.assertEqual(comic.meta.published_at, "2022-01-02")
                self.assertEqual(comic.meta.updated_at, "2024-05-10")
        finally:
            self.api_patcher.start()

    def test_try_extract_html_dates_success(self) -> None:
        self.html_dates_patcher.stop()
        try:
            mock_client = MagicMock()
            mock_resp = MagicMock()
            mock_resp.text = """
            <div class="tag-block">
                <span>上架日期 : 2025-10-01</span>
                <span>更新日期 : 2025-10-03</span>
            </div>
            """
            mock_client.get.return_value = mock_resp
            with patch.object(self.provider, "_make_html_client", return_value=mock_client):
                pub, upd = self.provider._try_extract_html_dates("1220124")
                self.assertEqual(pub, "2025-10-01")
                self.assertEqual(upd, "2025-10-03")

            # Also test full-width colon support
            mock_resp_fullwidth = MagicMock()
            mock_resp_fullwidth.text = """
            <div class="tag-block">
                <span>上架日期 ： 2025-10-01</span>
                <span>更新日期 ： 2025-10-03</span>
            </div>
            """
            mock_client.get.return_value = mock_resp_fullwidth
            with patch.object(self.provider, "_make_html_client", return_value=mock_client):
                pub_fw, upd_fw = self.provider._try_extract_html_dates("1220124")
                self.assertEqual(pub_fw, "2025-10-01")
                self.assertEqual(upd_fw, "2025-10-03")
        finally:
            self.html_dates_patcher.start()

    def test_try_extract_html_dates_failure_fallback(self) -> None:
        self.html_dates_patcher.stop()
        try:
            mock_client = MagicMock()

            # Case 1: Album missing
            resp_missing = MagicMock()
            resp_missing.text = "<html>album_missing error</html>"
            mock_client.get.return_value = resp_missing
            with patch.object(self.provider, "_make_html_client", return_value=mock_client):
                pub, upd = self.provider._try_extract_html_dates("999999")
                self.assertEqual(pub, "")
                self.assertEqual(upd, "")

            # Case 2: Requires login
            resp_login = MagicMock()
            resp_login.text = "<html>此本子需要登入後才能觀看</html>"
            mock_client.get.return_value = resp_login
            with patch.object(self.provider, "_make_html_client", return_value=mock_client):
                pub, upd = self.provider._try_extract_html_dates("888888")
                self.assertEqual(pub, "")
                self.assertEqual(upd, "")

            # Case 3: Network exception / timeout
            mock_client.get.side_effect = TimeoutError("Connection timed out")
            with patch.object(self.provider, "_make_html_client", return_value=mock_client):
                pub, upd = self.provider._try_extract_html_dates("777777")
                self.assertEqual(pub, "")
                self.assertEqual(upd, "")
        finally:
            self.html_dates_patcher.start()

    def test_fetch_via_api_uses_html_dates_when_available(self) -> None:
        self.api_patcher.stop()
        self.html_dates_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.API_CHAPTER = "/chapter"
            mock_api_client.append_params_to_url.side_effect = lambda u, p: f"{u}?id={p.get('id')}"

            album_resp = MagicMock()
            album_resp.encoded_data = "some_b64"
            # Upstream API addtime returns modified date (2025-10-03)
            album_resp.res_data = {
                "id": 1220124,
                "name": "修改过的漫画",
                "images": [],
                "addtime": "1759453200",  # 2025-10-03
                "description": "",
                "total_views": "100",
                "total_photos": 1,
                "likes": "50",
                "series": [],
                "series_id": "0",
                "comment_total": "5",
                "author": ["作者A"],
                "tags": [],
                "works": [],
                "actors": [],
                "related_list": [],
                "liked": False,
                "is_favorite": False,
            }

            chapter_resp = MagicMock()
            chapter_resp.encoded_data = "some_b64"
            chapter_resp.res_data = {
                "id": 1220124,
                "name": "第 1 话",
                "series": [],
                "series_id": "0",
                "tags": "",
                "addtime": "1759453200",
                "images": ["00001.webp"],
                "is_favorite": False,
                "liked": False,
            }

            def req_api_mock(url: str):
                if "/album" in url:
                    return album_resp
                return chapter_resp

            mock_api_client.req_api.side_effect = req_api_mock
            mock_api_client.get_scramble_id.return_value = "0"

            # HTML probe successfully extracts real published date
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_try_extract_html_dates", return_value=("2025-10-01", "2025-10-03")),
            ):
                comic = self.provider.fetch("1220124")
                self.assertEqual(comic.meta.published_at, "2025-10-01")
                self.assertEqual(comic.meta.updated_at, "2025-10-03")
        finally:
            self.html_dates_patcher.start()
            self.api_patcher.start()

    def test_date_monotonicity_and_ordering_invariants(self) -> None:
        self.api_patcher.stop()
        self.html_dates_patcher.stop()
        try:
            from app.models import ComicMeta, FetchedComic, RemotePage

            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.API_CHAPTER = "/chapter"
            mock_api_client.append_params_to_url.side_effect = lambda u, p: f"{u}?id={p.get('id')}"

            # API reports addtime = 2025-10-05
            album_resp = MagicMock()
            album_resp.encoded_data = "some_b64"
            album_resp.res_data = {
                "id": 1220124,
                "name": "测试漫画",
                "images": [],
                "addtime": "1759626000",  # 2025-10-05
                "description": "",
                "total_views": "100",
                "total_photos": 1,
                "likes": "50",
                "series": [],
                "series_id": "0",
                "comment_total": "0",
                "author": [],
                "tags": [],
                "works": [],
                "actors": [],
                "related_list": [],
                "liked": False,
                "is_favorite": False,
            }
            chapter_resp = MagicMock()
            chapter_resp.encoded_data = "some_b64"
            chapter_resp.res_data = {
                "id": 1220124,
                "name": "第 1 话",
                "series": [],
                "series_id": "0",
                "tags": "",
                "addtime": "1759626000",
                "images": ["00001.webp"],
                "is_favorite": False,
                "liked": False,
            }
            mock_api_client.req_api.side_effect = lambda u: album_resp if "/album" in u else chapter_resp
            mock_api_client.get_scramble_id.return_value = "0"

            # 1. published_at monotonic non-increasing: existing is earlier 2025-09-01
            # Even if probe returns 2025-10-01, published_at never moves forward to later date
            existing_earlier = FetchedComic(
                meta=ComicMeta(
                    source="jm",
                    source_id="1220124",
                    display_id="JM1220124",
                    title="测试漫画",
                    published_at="2025-09-01",
                    updated_at="2025-09-05",
                    page_count=1,
                    chapters=[],
                ),
                remote_pages=[
                    RemotePage(index=1, url="http://img", file="00001.webp", ext=".webp", scramble_id="0", chapter="")
                ],
            )
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_try_extract_html_dates", return_value=("2025-10-01", "2025-10-05")),
            ):
                comic1 = self.provider.fetch("1220124", existing=existing_earlier)
                self.assertEqual(comic1.meta.published_at, "2025-09-01")
                self.assertEqual(comic1.meta.updated_at, "2025-10-05")

            # 2. Lazy healing: existing published_at was corrupted to 2025-10-05
            # Probe discovers true earlier published date 2025-10-01 -> heals to earlier date
            existing_corrupted = FetchedComic(
                meta=ComicMeta(
                    source="jm",
                    source_id="1220124",
                    display_id="JM1220124",
                    title="测试漫画",
                    published_at="2025-10-05",
                    updated_at="2025-10-05",
                    page_count=1,
                    chapters=[],
                ),
                remote_pages=[
                    RemotePage(index=1, url="http://img", file="00001.webp", ext=".webp", scramble_id="0", chapter="")
                ],
            )
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_try_extract_html_dates", return_value=("2025-10-01", "2025-10-05")),
            ):
                comic2 = self.provider.fetch("1220124", existing=existing_corrupted)
                self.assertEqual(comic2.meta.published_at, "2025-10-01")
                self.assertEqual(comic2.meta.updated_at, "2025-10-05")

            # 3. Partial ordering: published_at <= updated_at
            # If pub_date is 2025-10-08 and update_date is 2025-10-05, updated_at must be raised to 2025-10-08
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_try_extract_html_dates", return_value=("2025-10-08", "2025-10-05")),
            ):
                comic3 = self.provider.fetch("1220124")
                self.assertEqual(comic3.meta.published_at, "2025-10-08")
                self.assertGreaterEqual(comic3.meta.updated_at, comic3.meta.published_at)

            # 4. Sentinel '0' immunity: existing record with legacy '0' values must not poison comparisons
            existing_sentinel = FetchedComic(
                meta=ComicMeta(
                    source="jm",
                    source_id="1220124",
                    display_id="JM1220124",
                    title="测试漫画",
                    published_at="0",
                    updated_at="0",
                    page_count=1,
                    chapters=[],
                ),
                remote_pages=[
                    RemotePage(index=1, url="http://img", file="00001.webp", ext=".webp", scramble_id="0", chapter="")
                ],
            )
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_try_extract_html_dates", return_value=("2025-10-01", "2025-10-05")),
            ):
                comic4 = self.provider.fetch("1220124", existing=existing_sentinel)
                self.assertEqual(comic4.meta.published_at, "2025-10-01")
                self.assertEqual(comic4.meta.updated_at, "2025-10-05")
        finally:
            self.html_dates_patcher.start()
            self.api_patcher.start()

    def test_extract_html_dates_pure_function(self) -> None:
        """测试静态方法 _extract_html_dates 的纯函数提取与容错。"""
        # 1. 空输入
        self.assertEqual(self.provider._extract_html_dates(""), ("", ""))
        self.assertEqual(self.provider._extract_html_dates(None), ("", ""))

        # 2. 半角冒号
        html_half = "<div><span>上架日期 : 2024-05-01</span><span>更新日期 : 2025-06-15</span></div>"
        self.assertEqual(self.provider._extract_html_dates(html_half), ("2024-05-01", "2025-06-15"))

        # 3. 全角冒号与多余空白
        html_full = "<div><span>上架日期　： 2023-11-20 </span><span>更新日期： 2024-01-05</span></div>"
        self.assertEqual(self.provider._extract_html_dates(html_full), ("2023-11-20", "2024-01-05"))

        # 4. 仅有上架日期
        html_pub_only = "<div><span>上架日期: 2024-01-01</span></div>"
        self.assertEqual(self.provider._extract_html_dates(html_pub_only), ("2024-01-01", ""))

        # 5. 无匹配日期
        html_none = "<div><p>这是一部没有任何日期的漫画介绍</p></div>"
        self.assertEqual(self.provider._extract_html_dates(html_none), ("", ""))

    def test_try_extract_html_dates_restricted_self_healing_with_credentials(self) -> None:
        """测试受限作品在探测 HTML 日期时若遇到需要登录，能自动触发会话自愈重试。"""
        self.html_dates_patcher.stop()
        try:
            mock_client1 = MagicMock()
            mock_resp_fail = MagicMock()
            mock_resp_fail.url = "https://18comic.vip/login"
            mock_resp_fail.text = "<html>请先登录查看此作品</html>"
            mock_client1.get.return_value = mock_resp_fail

            mock_client2 = MagicMock()
            mock_resp_succ = MagicMock()
            mock_resp_succ.url = "https://18comic.vip/album/1208546"
            mock_resp_succ.text = "<html><span>上架日期 : 2024-03-10</span><span>更新日期 : 2025-02-20</span></html>"
            mock_client2.get.return_value = mock_resp_succ

            self.provider.save_secure_session(
                self.provider._session_cache_file,
                {"cookies": {"AVS": "old_token"}, "username": "test_user", "ts": time.time()},
            )
            with (
                patch.object(self.provider, "_make_html_client", side_effect=[mock_client1, mock_client2]),
                patch("app.providers.jm.JM_USERNAME", "test_user"),
                patch("app.providers.jm.JM_PASSWORD", "test_pass"),
            ):
                pub, upd = self.provider._try_extract_html_dates("1208546")
                self.assertEqual(pub, "2024-03-10")
                self.assertEqual(upd, "2025-02-20")
                # Non-destructive: session cache file should not be deleted before re-login
                self.assertTrue(self.provider._session_cache_file.exists())
        finally:
            self.html_dates_patcher.start()

    def test_fetch_via_api_restricted_calibrates_with_first_episode_date(self) -> None:
        """测试当 HTML 受限导致探测日期为空时，API 模式利用首话 addtime 校准被修改的上架时间。"""
        self.api_patcher.stop()
        self.html_dates_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.API_CHAPTER = "/chapter"
            mock_api_client.append_params_to_url.side_effect = lambda u, p: f"{u}?id={p.get('id')}"

            # 整本已被作者在 2025-10-05 修改过
            album_resp = MagicMock()
            album_resp.encoded_data = "some_b64"
            album_resp.res_data = {
                "id": 1220124,
                "name": "受限多话漫画",
                "images": [],
                "addtime": "1759626000",  # 2025-10-05
                "description": "",
                "total_views": "100",
                "total_photos": 2,
                "likes": "50",
                "series": [
                    {"id": 1001, "name": "第 1 话", "sort": "1"},
                    {"id": 1002, "name": "第 2 话", "sort": "2"},
                ],
                "series_id": "0",
                "comment_total": "5",
                "author": ["测试作者"],
                "tags": [],
                "works": [],
                "actors": [],
                "related_list": [],
                "liked": False,
                "is_favorite": False,
            }

            # 第 1 话发布于更早的 2024-01-01 (时间戳 1704067200)
            chap1_resp = MagicMock()
            chap1_resp.encoded_data = "some_b64"
            chap1_resp.res_data = {
                "id": 1001,
                "name": "第 1 话",
                "series": [],
                "series_id": "0",
                "tags": "",
                "addtime": "1704067200",  # 2024-01-01
                "images": ["00001.webp"],
                "is_favorite": False,
                "liked": False,
            }

            chap2_resp = MagicMock()
            chap2_resp.encoded_data = "some_b64"
            chap2_resp.res_data = {
                "id": 1002,
                "name": "第 2 话",
                "series": [],
                "series_id": "0",
                "tags": "",
                "addtime": "1759626000",  # 2025-10-05
                "images": ["00002.webp"],
                "is_favorite": False,
                "liked": False,
            }

            req_urls: list[str] = []

            def mock_req_api(url, *args, **kwargs):
                req_urls.append(url)
                if "/album" in url:
                    return album_resp
                elif "id=1001" in url:
                    return chap1_resp
                elif "id=1002" in url:
                    return chap2_resp
                return album_resp

            mock_api_client.req_api.side_effect = mock_req_api

            # 模拟网页端完全受限返回空 ("", "")
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_try_extract_html_dates", return_value=("", "")),
            ):
                comic = self.provider.fetch("1220124")
                # published_at 成功利用第 1 话的 addtime 校准为 2024-01-01，而非整本漂移后的 2025-10-05
                self.assertEqual(comic.meta.published_at, "2024-01-01")
                self.assertEqual(comic.meta.updated_at, "2025-10-05")
                # 验证首话在日期校准时获取后，被局部 photo_cache 复用，id=1001 仅发起了 1 次网络请求
                chap1_requests = [u for u in req_urls if "id=1001" in u]
                self.assertEqual(len(chap1_requests), 1)
        finally:
            self.html_dates_patcher.start()
            self.api_patcher.start()

    def test_is_valid_jm_html_response(self) -> None:
        """测试网页端域名探测能够准确过滤 Nginx 欢迎页等死域名，放行真正禁漫站点。"""
        from app.providers.jm import _is_valid_jm_html_response

        # 1. Nginx 默认欢迎页 (HTTP 200 但无禁漫特征)
        resp_nginx = MagicMock()
        resp_nginx.status_code = 200
        resp_nginx.content = b"Welcome to nginx!" * 100  # 1700 bytes
        resp_nginx.text = "Welcome to nginx!"
        self.assertFalse(_is_valid_jm_html_response(resp_nginx))

        # 2. 状态码非 200
        resp_404 = MagicMock()
        resp_404.status_code = 404
        resp_404.content = b"18comic not found" * 500
        resp_404.text = "18comic not found"
        self.assertFalse(_is_valid_jm_html_response(resp_404))

        # 3. 真实禁漫页面 (长度充足且包含 18comic 特征)
        resp_valid = MagicMock()
        resp_valid.status_code = 200
        html_content = "<html><title>18comic 禁漫天堂</title><body>...</body></html>" * 200
        resp_valid.content = html_content.encode("utf-8")
        resp_valid.text = html_content
        self.assertTrue(_is_valid_jm_html_response(resp_valid))

    def test_is_login_required_response_avoids_comment_section_false_positive(self) -> None:
        """测试正常详情页虽然在评论区包含 '聊天前請先登入唷'，但绝不误判为登录墙。"""
        resp_detail = MagicMock()
        resp_detail.url = "https://18comic.vip/album/1233916"
        resp_detail.text = (
            "<div><span>上架日期 : 2025-12-01</span><span>更新日期 : 2026-09-09</span></div>"
            + "<div id='comments'><a href='#login-modal'>聊天前請先登入唷</a></div>"
            + "A" * 20000
        )
        self.assertFalse(self.provider._is_login_required_response(resp_detail))

    def test_perform_login_combines_api_and_web_cookies(self) -> None:
        """测试 _perform_login 能够同时取得移动端 API cookies 与 Web 网页端 cookies。"""
        mock_opt = MagicMock()
        mock_api_c = MagicMock()
        mock_api_c.get_meta_data.return_value = {"AVS": "api_token_123"}
        mock_opt.build_jm_client.return_value = mock_api_c

        with (
            patch("app.providers.jm.JM_USERNAME", "test_user"),
            patch("app.providers.jm.JM_PASSWORD", "test_pass"),
            patch.object(self.provider, "_login_web", return_value={"PHPSESSID": "web_sess_456"}),
            patch.object(self.provider, "_save_session_cache") as mock_save,
        ):
            cookies = self.provider._perform_login(mock_opt)
            self.assertIsNotNone(cookies)
            self.assertEqual(cookies.get("AVS"), "api_token_123")
            self.assertEqual(cookies.get("PHPSESSID"), "web_sess_456")
            mock_save.assert_called_once_with({"AVS": "api_token_123", "PHPSESSID": "web_sess_456"})

    def test_is_valid_jm_html_response_handles_none_attributes(self) -> None:
        """测试 _is_valid_jm_html_response 在 content 或 text 为 None 时的鲁棒性。"""
        from app.providers.jm import _is_valid_jm_html_response

        resp_none = MagicMock()
        resp_none.status_code = 200
        resp_none.content = None
        resp_none.text = None
        self.assertFalse(_is_valid_jm_html_response(resp_none))

    def test_is_login_required_response_handles_none_attributes(self) -> None:
        """测试 _is_login_required_response 在 text 或 url 为 None 时不抛异常。"""
        resp_none = MagicMock()
        resp_none.url = None
        resp_none.text = None
        self.assertFalse(self.provider._is_login_required_response(resp_none))

    def test_login_web_handles_non_json_and_session_cookie(self) -> None:
        """测试 _login_web 应对非 JSON 响应容错，以及检测 session cookie 作为次级成功判定。"""
        mock_session = MagicMock()
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.side_effect = ValueError("Invalid JSON")
        mock_resp.text = "<html>Cloudflare challenge or unknown HTML</html>"
        mock_session.post.return_value = mock_resp
        mock_session.cookies.get_dict.return_value = {"PHPSESSID": "valid_web_session_cookie"}

        with (
            patch("app.providers.jm.curl_requests.Session") as mock_sess_cls,
            patch.object(self.provider, "resolve_html_domain", return_value="18comic.vip"),
        ):
            mock_sess_cls.return_value.__enter__.return_value = mock_session
            cookies = self.provider._login_web("test_user", "test_pass")
            self.assertEqual(cookies.get("PHPSESSID"), "valid_web_session_cookie")
            self.assertIs(mock_session.get.call_args.kwargs.get("allow_redirects"), False)
            self.assertIs(mock_session.post.call_args.kwargs.get("allow_redirects"), False)

    def test_fetch_ranking_with_covers_and_client(self):
        mock_client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.content = [
            ("12345", {"id": "12345", "name": "测试漫画", "author": "测试作者", "category": {"title": "同人"}}),
        ]
        mock_client.week_ranking.return_value = mock_resp

        with (
            patch.object(self.provider, "_make_api_client", return_value=mock_client) as mock_make_client,
            patch.object(self.provider, "_cached_html_domain", return_value="18comic.vip"),
        ):
            items = self.provider.fetch_ranking("week")
            mock_make_client.assert_called_once()
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0].id, "JM12345")
            self.assertEqual(items[0].cover_url, "https://cdn-msp.jmdanjonproxy.vip/media/albums/12345_3x4.jpg")
            self.assertEqual(items[0].url, "https://18comic.vip/album/12345")

    def test_format_cover_url(self):
        self.assertEqual(
            self.provider.format_cover_url("12345"),
            "https://cdn-msp.jmdanjonproxy.vip/media/albums/12345_3x4.jpg",
        )
        self.assertEqual(
            self.provider.format_cover_url("JM12345"),
            "https://cdn-msp.jmdanjonproxy.vip/media/albums/12345_3x4.jpg",
        )
        self.assertEqual(self.provider.format_cover_url("invalid_id"), "")

    def test_fetch_ranking_self_healing_auth_retry(self):
        failing_client = MagicMock()
        failing_client.day_ranking.side_effect = RuntimeError("API Auth Error: session expired")

        ok_client = MagicMock()
        ok_resp = MagicMock()
        ok_resp.content = [
            ("99999", {"id": "99999", "name": "恢复后的漫画", "author": "作者", "category": "单本"}),
        ]
        ok_client.day_ranking.return_value = ok_resp

        clients = [failing_client, ok_client]
        recorded_calls = []

        def mock_make_client(force_refresh_session=False):
            recorded_calls.append(force_refresh_session)
            return clients.pop(0)

        with (
            patch("app.providers.jm.JM_USERNAME", "test_user"),
            patch("app.providers.jm.JM_PASSWORD", "test_pass"),
            patch.object(self.provider, "_make_api_client", side_effect=mock_make_client),
            patch.object(self.provider, "_cached_html_domain", return_value="18comic.vip"),
        ):
            items = self.provider.fetch_ranking("day")
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0].id, "JM99999")
            self.assertEqual(recorded_calls, [False, True])

    def test_fetch_ranking_anonymous_fallback_when_auth_fails(self):
        failing_client = MagicMock()
        failing_client.day_ranking.side_effect = RuntimeError("API Auth Error: 403 Forbidden")

        mock_anon_client = MagicMock()
        anon_resp = MagicMock()
        anon_resp.content = [
            ("88888", {"id": "88888", "name": "匿名排行榜作品", "author": "作者", "category": "同人"}),
        ]
        mock_anon_client.day_ranking.return_value = anon_resp

        def _mock_make_api_client(force_refresh_session=False, anonymous=False):
            return mock_anon_client if anonymous else failing_client

        with (
            patch("app.providers.jm.JM_USERNAME", "test_user"),
            patch("app.providers.jm.JM_PASSWORD", "test_pass"),
            patch.object(self.provider, "_make_api_client", side_effect=_mock_make_api_client),
            patch.object(self.provider, "_cached_html_domain", return_value="18comic.vip"),
        ):
            items = self.provider.fetch_ranking("day")
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0].id, "JM88888")
            self.assertEqual(items[0].title, "匿名排行榜作品")

    def test_zero_env_session_adoption_and_optimistic_reuse(self):
        # 1. Zero-Env: JM_USERNAME unset, but jm_session.json exists from 30 days ago
        cookies = {"AVS": "long_lived_token_456"}
        old_ts = time.time() - 30 * 86400  # 30 days ago
        self.provider.save_secure_session(
            self.provider._session_cache_file,
            {"cookies": cookies, "username": "historic_user", "ts": old_ts},
        )

        with patch("app.providers.jm.JM_USERNAME", ""), patch("app.providers.jm.JM_PASSWORD", ""):
            # Should optimistically adopt existing cookies despite no env credentials and >7 days old
            loaded = self.provider._load_session_cache()
            self.assertEqual(loaded, cookies)
            valid = self.provider._get_valid_cookies()
            self.assertEqual(valid, cookies)

    def test_restricted_album_blocks_html_downgrade(self):
        from jmcomic import MissingAlbumPhotoException

        self.api_patcher.stop()
        self.html_dates_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.append_params_to_url.return_value = "/album?id=1208546"
            mock_resp = MagicMock()
            mock_resp.res_data = None
            mock_api_client.req_api.side_effect = MissingAlbumPhotoException(mock_resp, "1208546")

            self.provider._save_session_cache({"AVS": "test_token"})
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_fetch_via_html") as mock_html,
                patch("app.providers.jm.JM_USERNAME", ""),
                patch("app.providers.jm.JM_PASSWORD", ""),
            ):
                with self.assertRaises(ValueError) as ctx:
                    self.provider.fetch("1208546")
                self.assertIn("受权限保护", str(ctx.exception))
                self.assertIn("docker-compose.yml", str(ctx.exception))
                mock_html.assert_not_called()
        finally:
            self.api_patcher.start()
            self.html_dates_patcher.start()

    def test_download_cover_by_url(self):
        # 1. Empty / invalid URLs / non-media paths / unauthorized hosts / path traversal
        self.assertIsNone(self.provider.download_cover_by_url(""))
        self.assertIsNone(self.provider.download_cover_by_url("ftp://cdn.invalid/test.jpg"))
        self.assertIsNone(self.provider.download_cover_by_url("https://127.0.0.1/test.jpg"))
        self.assertIsNone(self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/not_media/12345.jpg"))
        self.assertIsNone(self.provider.download_cover_by_url("https://evil.com/media/albums/12345_3x4.jpg"))
        self.assertIsNone(
            self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/../../etc/passwd.jpg")
        )
        self.assertIsNone(
            self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/%2e%2e/test.jpg")
        )

        # 2. Success with valid JPEG image bytes and allow_redirects=False verification
        fake_jpeg = b"\xff\xd8\xff\xe0" + b"\x00" * 100
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.content = fake_jpeg

        mock_session = MagicMock()
        mock_session.get.return_value = mock_resp

        with patch.object(self.provider, "_session", return_value=mock_session):
            data = self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/12345_3x4.jpg")
            self.assertEqual(data, fake_jpeg)
            self.assertFalse(mock_session.get.call_args[1].get("allow_redirects"))

        # 3. 404 on _3x4.jpg falls back to .jpg
        resp_404 = MagicMock()
        resp_404.status_code = 404
        resp_200 = MagicMock()
        resp_200.status_code = 200
        resp_200.content = fake_jpeg

        mock_session_fallback = MagicMock()
        mock_session_fallback.get.side_effect = [resp_404, resp_200]
        with patch.object(self.provider, "_session", return_value=mock_session_fallback):
            data = self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/12345_3x4.jpg")
            self.assertEqual(data, fake_jpeg)
            self.assertFalse(mock_session_fallback.get.call_args[1].get("allow_redirects"))

        # 4. Reject WAF HTML disguised as 200
        mock_waf = MagicMock()
        mock_waf.status_code = 200
        mock_waf.content = b"<html>Cloudflare Access Denied</html>"
        mock_session_waf = MagicMock()
        mock_session_waf.get.return_value = mock_waf
        with patch.object(self.provider, "_session", return_value=mock_session_waf):
            data = self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/12345_3x4.jpg")
            self.assertIsNone(data)

        # 5. Reject oversized payload (> 10 MB)
        mock_huge = MagicMock()
        mock_huge.status_code = 200
        mock_huge.content = b"\xff\xd8\xff\xe0" + b"\x00" * (11 * 1024 * 1024)
        mock_session_huge = MagicMock()
        mock_session_huge.get.return_value = mock_huge
        with patch.object(self.provider, "_session", return_value=mock_session_huge):
            data = self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/12345_3x4.jpg")
            self.assertIsNone(data)

        # 6. Accept .avif cover URL with valid AVIF bytes
        fake_avif = b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00mif1avif" + b"\x00" * 32
        mock_avif = MagicMock()
        mock_avif.status_code = 200
        mock_avif.content = fake_avif
        mock_session_avif = MagicMock()
        mock_session_avif.get.return_value = mock_avif
        with patch.object(self.provider, "_session", return_value=mock_session_avif):
            data = self.provider.download_cover_by_url("https://cdn-msp.jmapiproxy1.cc/media/albums/12345_3x4.avif")
            self.assertEqual(data, fake_avif)

        # 7. Accept 2.7.13 new CDN suffixes even when DOMAIN_IMAGE_LIST is empty
        with (
            patch("jmcomic.JmModuleConfig.DOMAIN_IMAGE_LIST", []),
            patch.object(self.provider, "_session", return_value=mock_session),
        ):
            for new_host in ("cdn-msp.jmdanjonproxy.vip", "cdn-msp12.jmdanjonproxy.xyz", "cdn-msp.jmapiproxy3.cc"):
                data = self.provider.download_cover_by_url(f"https://{new_host}/media/albums/12345_3x4.jpg")
                self.assertEqual(data, fake_jpeg)

    def test_fetch_via_api_empty_pages_falls_back_to_html(self) -> None:
        """API 章节返回空图片列表时，应触发降级到 HTML 解析，避免 0 页残缺收录。"""
        self.api_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_detail = MagicMock()
            mock_detail.name = "空页测试漫画"
            mock_detail.episode_list = []
            mock_detail.page_count = 35
            mock_detail.pub_date = "2026-12-04"
            mock_detail.update_date = "2026-12-04"

            empty_photo = MagicMock()
            empty_photo.page_arr = []
            empty_photo.scramble_id = "220980"
            mock_api_client.get_album_detail.return_value = mock_detail
            mock_api_client.get_photo_detail.return_value = empty_photo

            html_comic = FetchedComic(
                meta=ComicMeta(
                    source="jm",
                    source_id="1495152",
                    display_id="JM1495152",
                    title="HTML 降级成功漫画",
                    page_count=1,
                ),
                remote_pages=[
                    RemotePage(
                        index=1,
                        url="https://cdn-msp.jmdanjonproxy.vip/media/photos/1495152/00001.webp",
                        file="00001.webp",
                        ext=".webp",
                        scramble_id="220980",
                    )
                ],
            )

            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_fetch_via_html", return_value=html_comic) as mock_html,
            ):
                result = self.provider.fetch("1495152")
                self.assertEqual(result.meta.title, "HTML 降级成功漫画")
                self.assertEqual(len(result.remote_pages), 1)
                mock_html.assert_called_once_with("1495152", existing=None)
        finally:
            self.api_patcher.start()

    def test_fetch_rejects_empty_pages_on_both_api_and_html(self) -> None:
        """API 与 HTML 双端均未返回任何画页时，必须报错拒绝收录。"""
        self.api_patcher.stop()
        try:
            mock_api_client = MagicMock()
            mock_detail = MagicMock()
            mock_detail.name = "双端空页漫画"
            mock_detail.episode_list = []
            mock_detail.page_count = 35
            mock_detail.pub_date = ""
            mock_detail.update_date = ""

            empty_photo = MagicMock()
            empty_photo.page_arr = []
            empty_photo.scramble_id = "220980"
            mock_api_client.get_album_detail.return_value = mock_detail
            mock_api_client.get_photo_detail.return_value = empty_photo

            mock_html_client = MagicMock()
            mock_album_resp = MagicMock()
            mock_album_resp.url = "https://18comic.vip/album/1495152"
            mock_album_resp.text = "<html>album</html>"
            mock_album_resp.content = b"<html>album</html>"
            mock_photo_resp = MagicMock()
            mock_photo_resp.url = "https://18comic.vip/photo/1495152"
            mock_photo_resp.text = "<html>photo</html>"
            mock_html_client.get.side_effect = [mock_album_resp, mock_photo_resp]

            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_make_html_client", return_value=mock_html_client),
                patch("jmcomic.JmcomicText.analyse_jm_album_html", return_value=mock_detail),
                patch("jmcomic.JmcomicText.analyse_jm_photo_html", return_value=empty_photo),
            ):
                with self.assertRaises(RuntimeError) as ctx:
                    self.provider.fetch("1495152")
                self.assertIn("未返回有效画页列表", str(ctx.exception))
        finally:
            self.api_patcher.start()

    def test_download_page_blocks_redirect_ssrf(self) -> None:
        """画页下载遇 302 跳转内网地址时必须拦截，不得向内网发请求，并切下一个 CDN。"""
        meta = ComicMeta(
            source="jm",
            source_id="523607",
            display_id="JM523607",
            title="重定向防 SSRF 测试",
            cover_count=1,
            pages=[],
        )
        page = RemotePage(
            index=1,
            url="https://cdn-msp.jmdanjonproxy.vip/media/photos/523607/00001.webp",
            file="00001.webp",
            ext=".webp",
            scramble_id="",
            chapter="",
            headers={},
        )
        comic = FetchedComic(meta=meta, remote_pages=[page])

        redirect_resp = MagicMock()
        redirect_resp.status_code = 302
        redirect_resp.headers = {"Location": "http://127.0.0.1:8000/internal-secret"}

        valid_jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF" + b"\x00" * 64
        ok_resp = MagicMock()
        ok_resp.status_code = 200
        ok_resp.content = valid_jpeg

        requested_urls: list[str] = []

        def fake_get(url: str, **kwargs):
            requested_urls.append(url)
            self.assertFalse(kwargs.get("allow_redirects"))
            return redirect_resp if len(requested_urls) == 1 else ok_resp

        mock_session = MagicMock()
        mock_session.get.side_effect = fake_get

        with (
            patch.object(self.provider, "_session", return_value=mock_session),
            patch("jmcomic.JmModuleConfig.DOMAIN_IMAGE_LIST", ["cdn-msp.jmdanjonproxy.xyz"]),
            patch("time.sleep", return_value=None),
        ):
            data = self.provider.download_page(comic, page)
            self.assertEqual(data, valid_jpeg)
            self.assertFalse(any("127.0.0.1" in u for u in requested_urls))
            self.assertEqual(len(requested_urls), 2)

    def test_resolve_html_domain_blocks_redirect_ssrf(self) -> None:
        """发布页与候选域名探测遇 302 指向云元数据内网地址时必须全部拦截，不得发起内网请求。"""
        requested_urls: list[str] = []

        def fake_get(url: str, **kwargs):
            requested_urls.append(url)
            self.assertIs(kwargs.get("allow_redirects"), False)
            resp = MagicMock()
            resp.status_code = 302
            resp.headers = {"Location": "http://169.254.169.254/latest/meta-data/"}
            return resp

        mock_session = MagicMock()
        mock_session.get.side_effect = fake_get
        mock_session.__enter__.return_value = mock_session

        with patch("app.providers.jm.curl_requests.Session", return_value=mock_session):
            with self.assertRaises(RuntimeError):
                self.provider.resolve_html_domain()
        self.assertTrue(any("jmcomictt.site" in u for u in requested_urls))
        self.assertFalse(any("169.254.169.254" in u for u in requested_urls))

    def test_safe_get_with_redirects_boundaries(self) -> None:
        """受控重定向应允许合法跨源跳转并剥离敏感头，同时拦截端口 0、畸形端口、非法协议、userinfo 与超跳数。"""
        # 1. Valid 302 -> 200 cross-origin hop strips Authorization / Cookie / Proxy-Authorization
        redirect_resp = MagicMock(status_code=302, headers={"Location": "  https://cdn-b.example.com/img.webp  "})
        ok_resp = MagicMock(status_code=200, content=b"ok")
        seen_calls: list[tuple[str, dict]] = []

        def fake_valid_get(url: str, **kwargs):
            seen_calls.append((url, dict(kwargs.get("headers") or {})))
            return redirect_resp if len(seen_calls) == 1 else ok_resp

        mock_session = MagicMock()
        mock_session.get.side_effect = fake_valid_get
        resp = safe_get_with_redirects(
            mock_session,
            "https://cdn-a.example.com/img.webp",
            host_validator=_validate_jm_redirect_host,
            headers={
                "Accept": "image/webp",
                "Authorization": "Bearer secret-token",
                "Cookie": "sid=secret",
                "Proxy-Authorization": "Basic abc",
            },
        )
        self.assertIs(resp, ok_resp)
        self.assertEqual(len(seen_calls), 2)
        self.assertIn("Authorization", seen_calls[0][1])
        self.assertNotIn("Authorization", seen_calls[1][1])
        self.assertNotIn("Cookie", seen_calls[1][1])
        self.assertNotIn("Proxy-Authorization", seen_calls[1][1])
        self.assertEqual(seen_calls[1][1].get("Accept"), "image/webp")

        # 2. Exceeding max_hops raises RuntimeError
        loop_session = MagicMock()
        loop_session.get.return_value = MagicMock(
            status_code=302,
            headers={"Location": "https://cdn-b.example.com/loop"},
        )
        with self.assertRaises(RuntimeError) as ctx_hops:
            safe_get_with_redirects(
                loop_session,
                "https://cdn-a.example.com/start",
                host_validator=_validate_jm_redirect_host,
                max_hops=2,
            )
        self.assertIn("重定向次数过多", str(ctx_hops.exception))
        self.assertEqual(loop_session.get.call_count, 3)

        # 3. Port 0, malformed port, illegal scheme, embedded credentials all blocked before sending follow-up
        for bad_target in (
            "http://cdn-b.example.com:0/x.jpg",
            "http://cdn-b.example.com:99999/x.jpg",
            "file:///etc/passwd",
            "https://alice:secret@cdn-b.example.com/x.jpg",
        ):
            bad_session = MagicMock()
            bad_session.get.return_value = MagicMock(status_code=302, headers={"Location": bad_target})
            with self.assertRaises(RuntimeError):
                safe_get_with_redirects(
                    bad_session,
                    "https://cdn-a.example.com/start",
                    host_validator=_validate_jm_redirect_host,
                )
            self.assertEqual(bad_session.get.call_count, 1)

    def test_fetch_via_api_does_not_duplicate_request_on_jmcomic_exception(self) -> None:
        """req_api 抛出 ResponseUnexpectedException 时不得吞掉并二次调用 get_album_detail。"""
        self.api_patcher.stop()
        try:
            from jmcomic import ResponseUnexpectedException

            mock_api_client = MagicMock()
            mock_api_client.API_ALBUM = "/album"
            mock_api_client.append_params_to_url.return_value = "/album?id=1495152"
            mock_api_client.req_api.side_effect = ResponseUnexpectedException("upstream 403", {})

            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_api_client),
                patch.object(self.provider, "_fetch_via_html", side_effect=RuntimeError("html fallback err")),
            ):
                with self.assertRaises(RuntimeError):
                    self.provider.fetch("1495152")
                mock_api_client.get_album_detail.assert_not_called()
        finally:
            self.api_patcher.start()

    def test_download_cover_by_url_rejects_dynamic_untrusted_host(self) -> None:
        """即使上游 /setting 将任意公网域注入 DOMAIN_IMAGE_LIST，封面代理也必须拒绝非官方后缀。"""
        with patch("jmcomic.JmModuleConfig.DOMAIN_IMAGE_LIST", ["evil-cdn.example.com"]):
            self.assertIsNone(
                self.provider.download_cover_by_url("https://evil-cdn.example.com/media/albums/12345_3x4.jpg")
            )

    def test_fetch_and_ranking_mask_proxy_credentials_on_error(self) -> None:
        """HTML 降级与排行榜匿名降级失败时，异常消息中的代理凭据必须脱敏。"""
        secret_err = RuntimeError("curl failed via http://alice:supersecret@proxy.example.com:8080")

        with patch.object(self.provider, "_fetch_via_html", side_effect=secret_err):
            with self.assertRaises(RuntimeError) as ctx_fetch:
                self.provider.fetch("1495152")
            self.assertNotIn("supersecret", str(ctx_fetch.exception))
            self.assertIn("http://alice:***@proxy.example.com:8080", str(ctx_fetch.exception))
            self.assertIsNone(ctx_fetch.exception.__cause__)

        self.api_patcher.stop()
        try:
            mock_client = MagicMock()
            mock_client.week_ranking.side_effect = secret_err
            with (
                patch.object(self.provider, "_make_api_client", return_value=mock_client),
                patch("app.providers.jm.JM_USERNAME", ""),
                patch("app.providers.jm.JM_PASSWORD", ""),
            ):
                with self.assertRaises(RuntimeError) as ctx_rank:
                    self.provider.fetch_ranking("week")
                self.assertNotIn("supersecret", str(ctx_rank.exception))
                self.assertIn("http://alice:***@proxy.example.com:8080", str(ctx_rank.exception))
                self.assertIsNone(ctx_rank.exception.__cause__)
        finally:
            self.api_patcher.start()

    def test_fetch_via_html_reraises_unexpected_parse_error(self) -> None:
        """analyse_jm_album_html 抛出未知异常时必须原样上抛，避免 UnboundLocalError。"""
        mock_html_client = MagicMock()
        mock_album_resp = MagicMock()
        mock_album_resp.url = "https://18comic.vip/album/1495152"
        mock_album_resp.text = "<html>album</html>"
        mock_album_resp.content = b"<html>album</html>"
        mock_html_client.get.return_value = mock_album_resp

        with (
            patch.object(self.provider, "_make_html_client", return_value=mock_html_client),
            patch("jmcomic.JmcomicText.analyse_jm_album_html", side_effect=KeyError("unexpected_field")),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                self.provider.fetch("1495152")
            self.assertIn("unexpected_field", str(ctx.exception))

    def test_multi_chapter_incremental_ignores_unreliable_album_page_count(self) -> None:
        """多章节 JM 增量更新不得因不可靠的 album total_photos/page_count 不符而抛弃旧话全量重拉。"""
        from types import SimpleNamespace

        from app.models import Chapter, PageRecord

        existing = FetchedComic(
            meta=ComicMeta(
                source="jm",
                source_id="286368",
                display_id="JM286368",
                title="长篇连载",
                page_count=4,
                chapters=[
                    Chapter(id="101", index=1, title="第 1 話", page_count=2, start=1),
                    Chapter(id="102", index=2, title="第 2 話", page_count=2, start=3),
                ],
                pages=[
                    PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="101"),
                    PageRecord(index=2, file="00002.webp", ext=".webp", cached=True, chapter="101"),
                    PageRecord(index=3, file="00001.webp", ext=".webp", cached=True, chapter="102"),
                    PageRecord(index=4, file="00002.webp", ext=".webp", cached=True, chapter="102"),
                ],
            ),
            remote_pages=[
                RemotePage(index=1, url="https://cdn/101/1.webp", file="00001.webp", ext=".webp", chapter="101"),
                RemotePage(index=2, url="https://cdn/101/2.webp", file="00002.webp", ext=".webp", chapter="101"),
                RemotePage(index=3, url="https://cdn/102/1.webp", file="00001.webp", ext=".webp", chapter="102"),
                RemotePage(index=4, url="https://cdn/102/2.webp", file="00002.webp", ext=".webp", chapter="102"),
            ],
        )

        # album.page_count (62) 与全部章节总页数 (6) 不符，且新增了第 3 话
        detail = SimpleNamespace(
            name="长篇连载",
            authors=["作者"],
            works=[],
            actors=[],
            tags=["连载"],
            description="",
            pub_date="2021-10-22",
            update_date="2026-11-27",
            views="1000",
            likes="100",
            comment_count=0,
            page_count=62,
            episode_list=[("101", "1", "第 1 話"), ("102", "2", "第 2 話"), ("103", "3", "第 3 話")],
        )
        fetched_pids: list[str] = []

        def fake_fetch_photo(pid: str):
            fetched_pids.append(pid)
            photo = MagicMock()
            photo.name = f"话 {pid}"
            photo.scramble_id = "220000"
            photo.page_arr = ["00001.webp", "00002.webp"]
            photo.data_original_0 = None
            photo.data_original_domain = "cdn-msp.jmdanjonproxy.vip"
            photo.pub_date = "2026-11-27"

            def _create(idx: int):
                img = MagicMock()
                img.download_url = f"https://cdn/{pid}/{idx + 1}.webp"
                img.img_file_suffix = ".webp"
                return img

            photo.create_image_detail.side_effect = _create
            return photo

        result = self.provider._assemble_fetched_comic(
            jm_id="286368",
            detail=detail,
            fetch_photo=fake_fetch_photo,
            existing=existing,
            source_url="https://18comic.vip/album/286368",
        )
        self.assertEqual(fetched_pids, ["103"])
        self.assertEqual(result.meta.page_count, 6)
        self.assertEqual([c.page_count for c in result.meta.chapters], [2, 2, 2])

    def test_multi_chapter_same_ids_with_zero_page_chapter_repairs_broken_only(self) -> None:
        """存量坏书含 0 页空章节时，即便章节 ID 完全一致也不得短路，须靶向只补拉空话。"""
        from types import SimpleNamespace

        from app.models import Chapter, PageRecord

        broken_existing = FetchedComic(
            meta=ComicMeta(
                source="jm",
                source_id="286368",
                display_id="JM286368",
                title="受损长篇",
                page_count=2,
                chapters=[
                    Chapter(id="101", index=1, title="第 1 話", page_count=0, start=1),
                    Chapter(id="102", index=2, title="第 2 話", page_count=2, start=1),
                ],
                pages=[
                    PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="102"),
                    PageRecord(index=2, file="00002.webp", ext=".webp", cached=True, chapter="102"),
                ],
            ),
            remote_pages=[
                RemotePage(index=1, url="https://cdn/102/1.webp", file="00001.webp", ext=".webp", chapter="102"),
                RemotePage(index=2, url="https://cdn/102/2.webp", file="00002.webp", ext=".webp", chapter="102"),
            ],
        )

        # 故意让 detail.page_count == broken_existing.meta.page_count (2)，验证不再误短路
        detail = SimpleNamespace(
            name="受损长篇",
            authors=["作者"],
            works=[],
            actors=[],
            tags=[],
            description="",
            pub_date="2021-10-22",
            update_date="2026-11-27",
            views="1000",
            likes="100",
            comment_count=0,
            page_count=2,
            episode_list=[("101", "1", "第 1 話"), ("102", "2", "第 2 話")],
        )
        fetched_pids: list[str] = []

        def fake_fetch_photo(pid: str):
            fetched_pids.append(pid)
            photo = MagicMock()
            photo.name = f"话 {pid}"
            photo.scramble_id = "220000"
            photo.page_arr = ["00001.webp", "00002.webp", "00003.webp"]
            photo.data_original_0 = None
            photo.data_original_domain = "cdn-msp.jmdanjonproxy.vip"
            photo.pub_date = "2021-10-22"

            def _create(idx: int):
                img = MagicMock()
                img.download_url = f"https://cdn/{pid}/{idx + 1}.webp"
                img.img_file_suffix = ".webp"
                return img

            photo.create_image_detail.side_effect = _create
            return photo

        repaired = self.provider._assemble_fetched_comic(
            jm_id="286368",
            detail=detail,
            fetch_photo=fake_fetch_photo,
            existing=broken_existing,
            source_url="https://18comic.vip/album/286368",
        )
        self.assertEqual(fetched_pids, ["101"])
        self.assertEqual(repaired.meta.page_count, 5)
        self.assertEqual([c.page_count for c in repaired.meta.chapters], [3, 2])
        self.assertEqual([c.start for c in repaired.meta.chapters], [1, 4])

    def test_decode_page_ramdisk_fallback_vs_corrupt_oserror_and_ext_sanitization(self) -> None:
        """Ramdisk falls back on ENOSPC, re-raises Pillow corrupt OSError without double-decode, and sanitizes ext."""
        import errno

        page = RemotePage(
            index=1,
            url="https://cdn-msp.jmapiproxy1.cc/media/photos/523607/00001.webp",
            file="00001.webp",
            ext="/../../evil.webp",
            scramble_id="220980",
        )
        raw_bytes = b"RIFF\x20\x00\x00\x00WEBPVP8 " + b"\xaa" * 32
        decoded_bytes = b"RIFF\x20\x00\x00\x00WEBPVP8 " + b"\x55" * 32

        # (a) ENOSPC on ramdisk falls back to disk temp dir and sanitizes ext to ".webp"
        ram_dir = self.tmp_path / "fake_ram"
        ram_dir.mkdir()
        seen_paths: list[Path] = []
        mock_img = MagicMock()

        def fail_on_ram_then_succeed(_num: int, _src: object, save_path: str) -> None:
            p = Path(save_path)
            seen_paths.append(p)
            if len(seen_paths) == 1:
                raise OSError(errno.ENOSPC, "No space left on device")
            p.write_bytes(decoded_bytes)

        with (
            patch.object(JMProvider, "_resolve_ram_tmp_dir", return_value=str(ram_dir)),
            patch("jmcomic.JmImageTool.get_num_by_url", return_value=6),
            patch("jmcomic.JmImageTool.open_image", return_value=mock_img),
            patch("jmcomic.JmImageTool.decode_and_save", side_effect=fail_on_ram_then_succeed),
        ):
            out = JMProvider._decode_page(page, raw_bytes)
        self.assertEqual(out, decoded_bytes)
        self.assertEqual(len(seen_paths), 2)
        self.assertEqual(seen_paths[0].name, "decoded.webp")
        self.assertEqual(seen_paths[1].name, "decoded.webp")
        self.assertTrue(str(seen_paths[0]).startswith(str(ram_dir)))
        self.assertFalse(str(seen_paths[1]).startswith(str(ram_dir)))

        # (b) Pillow corrupt-image OSError (errno=None) must re-raise immediately without a second decode
        with (
            patch.object(JMProvider, "_resolve_ram_tmp_dir", return_value=str(ram_dir)),
            patch("jmcomic.JmImageTool.get_num_by_url", return_value=6),
            patch("jmcomic.JmImageTool.open_image", return_value=mock_img) as mock_open,
            patch("jmcomic.JmImageTool.decode_and_save", side_effect=OSError("image file is truncated")),
        ):
            with self.assertRaisesRegex(OSError, "image file is truncated"):
                JMProvider._decode_page(page, raw_bytes)
        self.assertEqual(mock_open.call_count, 1)

        # (c) Non-image extension (e.g. .txt) falls back to .webp while valid uppercase .PNG normalizes to .png
        seen_exts: list[str] = []

        def record_ext(_num: int, _src: object, save_path: str) -> None:
            p = Path(save_path)
            seen_exts.append(p.name)
            p.write_bytes(decoded_bytes)

        for ext_in, expected_name in ((".txt", "decoded.webp"), (".PNG", "decoded.png")):
            seen_exts.clear()
            p_ext = page.model_copy(update={"ext": ext_in})
            with (
                patch.object(JMProvider, "_resolve_ram_tmp_dir", return_value=None),
                patch("jmcomic.JmImageTool.get_num_by_url", return_value=6),
                patch("jmcomic.JmImageTool.open_image", return_value=mock_img),
                patch("jmcomic.JmImageTool.decode_and_save", side_effect=record_ext),
            ):
                JMProvider._decode_page(p_ext, raw_bytes)
            self.assertEqual(seen_exts, [expected_name])

    def test_fetch_via_api_double_checked_session_refresh_on_concurrent_episodes(self) -> None:
        """Concurrent MissingAlbumPhotoException across parallel episodes must refresh session only once."""
        import threading
        from types import SimpleNamespace

        from jmcomic import MissingAlbumPhotoException

        self.api_patcher.stop()
        try:
            detail = SimpleNamespace(
                album_id="523607",
                name="并发重登去重测试",
                authors=[],
                works=[],
                actors=[],
                tags=[],
                description="",
                pub_date="2026-01-01",
                update_date="2026-01-01",
                views="10",
                likes="5",
                comment_count=0,
                page_count=4,
                episode_list=[("201", "1", "第 1 话"), ("202", "2", "第 2 话"), ("203", "3", "第 3 话")],
            )
            barrier = threading.Barrier(3, timeout=3.0)

            stale_client = MagicMock()
            del stale_client.API_ALBUM
            del stale_client.API_CHAPTER
            stale_client.get_album_detail.return_value = detail

            def fail_photo_sync(pid: str, fetch_album: bool = False):
                barrier.wait()
                raise MissingAlbumPhotoException(f"expired session for {pid}", {})

            stale_client.get_photo_detail.side_effect = fail_photo_sync

            fresh_client = MagicMock()
            del fresh_client.API_ALBUM
            del fresh_client.API_CHAPTER

            def ok_photo(pid: str, fetch_album: bool = False):
                photo = MagicMock()
                photo.name = f"话 {pid}"
                photo.scramble_id = "220980"
                photo.page_arr = ["00001.webp"]
                photo.data_original_0 = None
                photo.data_original_domain = "cdn-msp.jmdanjonproxy.vip"
                photo.pub_date = "2026-01-01"
                img = MagicMock()
                img.download_url = f"https://cdn-msp.jmdanjonproxy.vip/{pid}/00001.webp"
                img.img_file_suffix = ".webp"
                photo.create_image_detail.return_value = img
                return photo

            fresh_client.get_photo_detail.side_effect = ok_photo

            refresh_calls = 0

            def client_factory(force_refresh_session: bool = False):
                nonlocal refresh_calls
                if force_refresh_session:
                    refresh_calls += 1
                    return fresh_client
                return stale_client

            with (
                patch.object(self.provider, "_make_api_client", side_effect=client_factory),
                patch("app.providers.jm.JM_USERNAME", "alice"),
                patch("app.providers.jm.JM_PASSWORD", "secret123"),
            ):
                comic = self.provider._fetch_via_api("523607")
            self.assertEqual(refresh_calls, 1)
            self.assertEqual(len(comic.remote_pages), 3)
        finally:
            self.api_patcher.start()

    def test_assemble_tracks_episode1_photo_separately_from_first_fetched_photo(self) -> None:
        """Incremental multi-chapter fetch must pass episode1_photo (None when ep1 reused) to resolve_dates while keeping first_photo for image_domain."""
        from types import SimpleNamespace

        from app.models import Chapter, PageRecord

        existing = FetchedComic(
            meta=ComicMeta(
                source="jm",
                source_id="600001",
                display_id="JM600001",
                title="增量日期测试",
                page_count=1,
                chapters=[Chapter(id="101", index=1, title="第 1 話", page_count=1, start=1)],
                pages=[PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="101")],
            ),
            remote_pages=[
                RemotePage(index=1, url="https://cdn/101/1.webp", file="00001.webp", ext=".webp", chapter="101")
            ],
        )
        detail = SimpleNamespace(
            name="增量日期测试",
            authors=[],
            works=[],
            actors=[],
            tags=[],
            description="",
            pub_date="2025-01-01",
            update_date="2026-12-01",
            views="1",
            likes="1",
            comment_count=0,
            page_count=2,
            episode_list=[("101", "1", "第 1 話"), ("102", "2", "第 2 話")],
        )

        def fake_fetch_photo(pid: str):
            photo = MagicMock()
            photo.name = f"话 {pid}"
            photo.scramble_id = "220980"
            photo.page_arr = ["00001.webp"]
            photo.data_original_0 = None
            photo.data_original_domain = "cdn-new.jmdanjonproxy.vip"
            photo.pub_date = "2026-12-01"
            img = MagicMock()
            img.download_url = f"https://cdn-new.jmdanjonproxy.vip/{pid}/1.webp"
            img.img_file_suffix = ".webp"
            photo.create_image_detail.return_value = img
            return photo

        received_for_dates: list[object] = []
        result = self.provider._assemble_fetched_comic(
            jm_id="600001",
            detail=detail,
            fetch_photo=fake_fetch_photo,
            existing=existing,
            source_url="https://18comic.vip/album/600001",
            resolve_dates=received_for_dates.append,
        )
        # Episode 1 was reused, so resolve_dates gets None instead of episode 2's photo
        self.assertEqual(received_for_dates, [None])
        # image_domain still updates from the newly fetched first_photo (episode 2)
        self.assertEqual(result.meta.raw["image_domain"], "cdn-new.jmdanjonproxy.vip")


if __name__ == "__main__":
    unittest.main()
