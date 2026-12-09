from __future__ import annotations

import os
import subprocess
import tempfile
import threading
import unittest
from collections import namedtuple
from pathlib import Path
from unittest.mock import MagicMock, patch

import pymupdf
from fastapi import HTTPException
from PIL import Image

from app import config as app_config
from app.models import ComicMeta, FetchedComic, PageRecord, RemotePage
from app.providers.base import (
    MAX_REMOTE_PAGE_BYTES,
    read_bounded_response,
    safe_get_with_redirects,
    sanitize_proxy_url,
)
from app.providers.copymanga import CopyMangaProvider
from app.providers.jm import JMProvider, _is_safe_remote_domain, _validate_jm_redirect_host
from app.providers.local import LocalProvider
from app.providers.picacg import PicacgProvider
from app.storage import ComicStore
from app.storage import utils as storage_utils
from app.storage.pdf import unpack_pdf
from app.storage.utils import _safe_name, reset_disk_space_cache
from tests.helpers import create_sample_image

_DiskUsage = namedtuple("_DiskUsage", ["total", "used", "free"])


class TestStorageAndProviderSecurity(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "library"
        self.root.mkdir(parents=True, exist_ok=True)
        self.store = ComicStore(self.root)
        reset_disk_space_cache()
        storage_utils._cached_allowed_bases.cache_clear()

    def tearDown(self) -> None:
        self.store.shutdown()
        reset_disk_space_cache()
        storage_utils._cached_allowed_bases.cache_clear()
        self._tmp.cleanup()

    def _seed_comic(
        self,
        source: str = "jm",
        source_id: str = "523607",
        *,
        with_page_bytes: bool = False,
    ) -> FetchedComic:
        meta = ComicMeta(
            source=source,
            source_id=source_id,
            display_id=f"{source.upper()}_{source_id}",
            title="Security Audit Test",
            page_count=1,
            cover_count=1,
            pages=[PageRecord(index=1, file="00001.jpg", ext="jpg", cached=with_page_bytes)],
        )
        remote_url = "" if source == "local" else "https://cdn-msp.jmdanjonproxy.vip/media/photos/523607/00001.jpg"
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[RemotePage(index=1, url=remote_url, file="00001.jpg", ext="jpg")],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched)
        if with_page_bytes:
            page_file = self.store.page_path(meta, 1)
            page_file.parent.mkdir(parents=True, exist_ok=True)
            page_file.write_bytes(create_sample_image(size=(80, 100), fmt="JPEG"))
        return fetched

    def test_canonical_source_id_rejects_punctuation_and_case_aliases_without_cache_thrash(self) -> None:
        self._seed_comic("jm", "523607")
        # Prime cache with canonical entry
        canonical = self.store.load_meta("jm", "523607")
        self.assertIsNotNone(canonical)
        self.assertEqual(list(self.store._meta_cache.keys()), [("jm", "523607")])

        # Non-canonical punctuation / whitespace aliases map to same _safe_name("523607")
        # but must return None fast without reading disk, creating locks, or polluting caches.
        for alias in ("523607_", "_523607", "523607.", "523607___", "523607!", " 523607 ", ""):
            self.assertIsNone(self.store.load_meta("jm", alias))
            self.assertIsNone(self.store.load_cover_meta("jm", alias))
            self.assertIsNone(self.store.load_fetched("jm", alias))
            with patch("app.db.purge_comic_db_records") as mock_purge:
                self.assertFalse(self.store.delete("jm", alias))
                mock_purge.assert_not_called()
            self.assertFalse(self.store.retire_auto_update("jm", alias))

        self.assertEqual(list(self.store._meta_cache.keys()), [("jm", "523607")])
        self.assertEqual(list(self.store._cover_meta_cache.keys()), [("jm", "523607")])
        # Real album directory must remain untouched after alias delete attempts
        self.assertTrue(self.store.album_path("jm", "523607").is_file())

        # Simulate macOS/Windows/SMB case-insensitive filesystem alias via directory symlink:
        # "5EBE89BF63918511C2C362A7" passes _safe_name unchanged, and album.json resolves on disk,
        # yet meta.source_id is lowercase "5ebe89bf63918511c2c362a7".
        lower_id = "5ebe89bf63918511c2c362a7"
        upper_id = lower_id.upper()
        self._seed_comic("picacg", lower_id)
        upper_dir = self.store.comic_dir("picacg", upper_id)
        if not upper_dir.exists():
            upper_dir.symlink_to(self.store.comic_dir("picacg", lower_id), target_is_directory=True)
        with patch("app.db.get_comic_cover_index_row", return_value=None):
            self.assertIsNone(self.store.load_meta("picacg", upper_id))
            self.assertIsNone(self.store.load_cover_meta("picacg", upper_id))
            self.assertIsNone(self.store.load_fetched("picacg", upper_id))
        self.assertNotIn(("picacg", upper_id), self.store._meta_cache)
        self.assertNotIn(("picacg", upper_id), self.store._cover_meta_cache)

    def test_all_providers_produce_canonical_safe_source_ids(self) -> None:
        jm = JMProvider()
        pica = PicacgProvider()
        copy_prov = CopyMangaProvider()
        local_prov = LocalProvider()

        samples = [
            (jm, "JM523607", "523607"),
            (pica, "PICA:5EBE89BF63918511C2C362A7", "5ebe89bf63918511c2c362a7"),
            (copy_prov, "copy:_shadow_garden_", "shadow_garden"),
            (copy_prov, "https://www.mangacopy.com/comic/.valid-slug.v2_/", "valid-slug.v2"),
            (local_prov, "LOC___my.custom_book...", "my_custom_book"),
        ]
        for prov, raw, expected in samples:
            sid = prov.normalize_id(raw)
            self.assertEqual(sid, expected)
            self.assertEqual(sid, _safe_name(sid))

        for bad_copy in ("...", "___", "a..b", "bad slug"):
            with self.assertRaises(ValueError):
                copy_prov.normalize_id(bad_copy)

    def test_disk_free_space_circuit_breaker_and_cached_reads(self) -> None:
        uncached = self._seed_comic("jm", "100001", with_page_bytes=False)
        cached_book = self._seed_comic("jm", "100002", with_page_bytes=True)

        low_disk = _DiskUsage(total=10 * 1024**3, used=10 * 1024**3 - 64 * 1024**2, free=64 * 1024**2)
        plenty_disk = _DiskUsage(total=10 * 1024**3, used=2 * 1024**3, free=8 * 1024**3)

        with (
            patch.object(app_config, "MIN_FREE_MB", 512, create=True),
            patch("app.storage.utils.shutil.disk_usage", return_value=low_disk) as mock_usage,
            patch("app.providers.registry.get_provider") as mock_get_prov,
        ):
            reset_disk_space_cache()
            # 1. Uncached lazy download is blocked with HTTP 507 before calling provider.download_page
            with self.assertRaises(HTTPException) as ctx:
                self.store.ensure_page(uncached, 1)
            self.assertEqual(ctx.exception.status_code, 507)
            mock_get_prov.assert_not_called()

            # 2. Second check within 5s reuses TTL cache without extra disk_usage syscall
            with self.assertRaises(HTTPException) as ctx2:
                self.store.ensure_webp_cover(cached_book.meta, cached_book, 1)
            self.assertEqual(ctx2.exception.status_code, 507)
            self.assertEqual(mock_usage.call_count, 1)

            # 3. Uncached page thumbnail write is also blocked with 507
            with self.assertRaises(HTTPException) as ctx3:
                self.store.ensure_page_thumb(cached_book.meta, cached_book, 1, ext="webp")
            self.assertEqual(ctx3.exception.status_code, 507)

            # 4. Already-cached page on disk continues serving without 507
            served = self.store.ensure_page(cached_book, 1)
            self.assertTrue(served.is_file())

        # 5. Once space recovers (or MIN_FREE_MB <= 0), derivative generation succeeds and cleans up sibling format
        with (
            patch.object(app_config, "MIN_FREE_MB", 512, create=True),
            patch("app.storage.utils.shutil.disk_usage", return_value=plenty_disk),
        ):
            reset_disk_space_cache()
            webp_thumb = self.store.ensure_page_thumb(cached_book.meta, cached_book, 1, ext="webp")
            self.assertTrue(webp_thumb.is_file())
            jpg_thumb = self.store.ensure_page_thumb(cached_book.meta, cached_book, 1, ext="jpg")
            self.assertTrue(jpg_thumb.is_file())
            self.assertFalse(webp_thumb.exists(), "Generating .jpg thumb must remove stale .webp sibling")
            webp_again = self.store.ensure_page_thumb(cached_book.meta, cached_book, 1, ext="webp")
            self.assertTrue(webp_again.is_file())
            self.assertFalse(jpg_thumb.exists(), "Generating .webp thumb must remove stale .jpg sibling")

    def test_single_pillow_semaphore_no_nested_deadlock(self) -> None:
        gate = threading.BoundedSemaphore(1)
        cached_book = self._seed_comic("jm", "100003", with_page_bytes=True)
        jpg_thumb = self.store.page_thumb_path(cached_book.meta, 1, ext="jpg")
        jpg_thumb.parent.mkdir(parents=True, exist_ok=True)
        jpg_thumb.write_bytes(create_sample_image(size=(60, 80), fmt="JPEG"))

        # Single non-reentrant BoundedSemaphore(1) gates leaf Pillow work without nested double-acquire deadlock
        with patch("app.storage.media._PILLOW_SEMAPHORE", gate):
            migrated = self.store.ensure_page_thumb(cached_book.meta, cached_book, 1, ext="webp")
            self.assertTrue(migrated.is_file())
            self.assertFalse(jpg_thumb.exists())
            cov_360 = self.store.ensure_cover(cached_book.meta, cached_book, 1, width=360)
            self.assertTrue(cov_360.is_file())

    def test_server_path_explicit_allowlist_and_no_existence_oracle(self) -> None:
        existing_forbidden = self.store.comic_dir("jm", "523607")
        existing_forbidden.mkdir(parents=True, exist_ok=True)
        missing_forbidden = self.root / "nonexistent_secret_dir_999"

        with patch.dict(os.environ, {"COMIC_SHELF_ALLOWED_DIRS": ""}):
            storage_utils._cached_allowed_bases.cache_clear()
            with self.assertRaises(HTTPException) as existing_ctx:
                self.store._resolve_and_verify_server_path(str(existing_forbidden))
            with self.assertRaises(HTTPException) as missing_ctx:
                self.store._resolve_and_verify_server_path(str(missing_forbidden))

            self.assertEqual(existing_ctx.exception.status_code, 400)
            self.assertEqual(missing_ctx.exception.status_code, 400)
            # Both existing and non-existent unallowed paths return identical error without leaking host path
            self.assertEqual(existing_ctx.exception.detail, missing_ctx.exception.detail)
            self.assertIn("COMIC_SHELF_ALLOWED_DIRS", str(existing_ctx.exception.detail))
            self.assertNotIn(str(self.root), str(existing_ctx.exception.detail))

            # Empty / whitespace-only path preserves 400 "指定路径不存在"
            with self.assertRaises(HTTPException) as blank_ctx:
                self.store._resolve_and_verify_server_path("   ")
            self.assertEqual(blank_ctx.exception.status_code, 400)
            self.assertIn("指定路径不存在", str(blank_ctx.exception.detail))

    def test_pdf_unpack_blocks_oversized_embedded_images_and_caps_giant_mediabox(self) -> None:
        out_dir = Path(self._tmp.name) / "pdf_out"

        # 1. Embedded image exceeding Image.MAX_IMAGE_PIXELS raises ValueError (no pixmap fallback)
        pdf_bomb = Path(self._tmp.name) / "bomb.pdf"
        doc = pymupdf.open()
        page = doc.new_page(width=200, height=200)
        page.insert_image(pymupdf.Rect(0, 0, 200, 200), stream=create_sample_image(size=(200, 200), fmt="JPEG"))
        doc.save(str(pdf_bomb))
        doc.close()

        with patch.object(Image, "MAX_IMAGE_PIXELS", 10_000):
            with self.assertRaises(ValueError) as ctx:
                unpack_pdf(pdf_bomb, out_dir / "bomb")
            self.assertIn("超出安全上限", str(ctx.exception))

        # 2. Vector page with giant 72000x72000 pt MediaBox renders capped <= 3500 px instead of 72000 px OOM
        giant_pdf = Path(self._tmp.name) / "giant_mediabox.pdf"
        gdoc = pymupdf.open()
        gpage = gdoc.new_page(width=14400, height=7200)
        gpage.draw_rect(pymupdf.Rect(10, 10, 1000, 1000), color=(0, 0, 0), fill=(0.5, 0.5, 0.5))
        gdoc.save(str(giant_pdf))
        gdoc.close()

        extracted, _ = unpack_pdf(giant_pdf, out_dir / "giant")
        self.assertEqual(len(extracted), 1)
        with Image.open(extracted[0][1]) as rendered:
            self.assertLessEqual(max(rendered.size), 3500)

    def test_provider_streaming_byte_ceiling_and_redirect_auth_safety(self) -> None:
        # 1. Content-Length pre-check aborts immediately and closes stream without reading chunks
        oversized_cl_resp = MagicMock(status_code=200, headers={"Content-Length": str(MAX_REMOTE_PAGE_BYTES + 1)})
        oversized_cl_resp.content = None
        with self.assertRaises(RuntimeError):
            read_bounded_response(oversized_cl_resp, max_bytes=MAX_REMOTE_PAGE_BYTES)
        oversized_cl_resp.close.assert_called_once()
        oversized_cl_resp.iter_content.assert_not_called()

        # 2. Chunked stream aborts mid-transfer as soon as cumulative bytes exceed ceiling
        consumed_chunks = 0

        def infinite_stream():
            nonlocal consumed_chunks
            for _ in range(10):
                consumed_chunks += 1
                yield b"\xff\xd8\xff" + b"x" * 600

        stream_resp = MagicMock(status_code=200, headers={})
        stream_resp.content = None
        stream_resp.iter_content.side_effect = infinite_stream
        mock_sess = MagicMock()
        mock_sess.get.return_value = stream_resp

        with self.assertRaises(RuntimeError):
            safe_get_with_redirects(
                mock_sess,
                "https://cdn-a.example.com/huge.jpg",
                host_validator=_validate_jm_redirect_host,
                max_bytes=1000,
            )
        self.assertEqual(consumed_chunks, 2, "Must abort on chunk 2 without draining chunks 3..10")
        stream_resp.close.assert_called()
        self.assertIs(mock_sess.get.call_args.kwargs.get("stream"), True)
        self.assertIs(mock_sess.get.call_args.kwargs.get("allow_redirects"), False)

        # 3. CopyManga & PicAcg control-plane calls disable automatic redirects (no cross-origin token leak)
        copy_prov = CopyMangaProvider()
        copy_sess = MagicMock()
        copy_sess.get.return_value = MagicMock(status_code=302, text="", headers={"Location": "https://evil.example/"})
        copy_sess.post.return_value = MagicMock(status_code=302, text="", headers={"Location": "https://evil.example/"})
        with (
            patch.object(copy_prov, "_session", return_value=copy_sess),
            patch("app.providers.copymanga.COPY_TOKEN", "secret_copy_token"),
        ):
            with self.assertRaises(RuntimeError):
                copy_prov._login("u", "p")
            self.assertIs(copy_sess.post.call_args.kwargs.get("allow_redirects"), False)
            with self.assertRaises(RuntimeError):
                copy_prov.fetch("xiangyaochengweiyingzhishilizhe")
            self.assertIs(copy_sess.get.call_args.kwargs.get("allow_redirects"), False)

        pica_prov = PicacgProvider()
        pica_sess = MagicMock()
        pica_sess.post.return_value = MagicMock(status_code=302, text="", headers={"Location": "https://evil.example/"})
        pica_sess.get.return_value = MagicMock(status_code=302, text="", headers={"Location": "https://evil.example/"})
        with (
            patch.object(pica_prov, "_session", return_value=pica_sess),
            patch.object(pica_prov, "ensure_token", return_value="secret_pica_jwt"),
        ):
            with self.assertRaises(RuntimeError):
                pica_prov.login("a@b.com", "pwd")
            self.assertIs(pica_sess.post.call_args.kwargs.get("allow_redirects"), False)
            with self.assertRaises(RuntimeError):
                pica_prov._request("GET", "comics/5ebe89bf63918511c2c362a7", retry_auth=False)
            self.assertIs(pica_sess.get.call_args.kwargs.get("allow_redirects"), False)

    def test_proxy_credential_and_host_path_redaction_in_exceptions(self) -> None:
        self.assertEqual(sanitize_proxy_url(None), "")
        self.assertEqual(sanitize_proxy_url(403), "403")
        self.assertIsInstance(sanitize_proxy_url(MagicMock()), str)

        # 1. CopyManga proxy credentials redacted across fetch / download_page errors
        copy_prov = CopyMangaProvider()
        copy_sess = MagicMock()
        copy_sess.get.side_effect = ConnectionError(
            "Proxy tunnel failed: http://proxyuser:SuperSecretProxy99@10.0.0.1:7890"
        )
        page = RemotePage(index=1, url="https://sx.mangafunb.fun/01.jpg", file="00001.jpg", ext="jpg", chapter="c1")
        with (
            patch.object(copy_prov, "_session", return_value=copy_sess),
            patch("time.sleep", return_value=None),
        ):
            with self.assertRaises(RuntimeError) as fetch_err:
                copy_prov.fetch("xiangyaochengweiyingzhishilizhe")
            self.assertNotIn("SuperSecretProxy99", str(fetch_err.exception))
            self.assertIn("http://proxyuser:***@10.0.0.1:7890", str(fetch_err.exception))

            with self.assertRaises(RuntimeError) as dl_err:
                copy_prov.download_page(MagicMock(), page)
            self.assertNotIn("SuperSecretProxy99", str(dl_err.exception))
            self.assertIn("http://proxyuser:***@10.0.0.1:7890", str(dl_err.exception))

        # 2. Missing local page FileNotFoundError never leaks host LIBRARY_DIR / self.root
        local_bundle = self._seed_comic("local", "missing_local_book", with_page_bytes=False)
        with self.assertRaises(FileNotFoundError) as store_fnf:
            self.store.ensure_page(local_bundle, 1)
        self.assertNotIn(str(self.root), str(store_fnf.exception))
        self.assertIn("00001.jpg", str(store_fnf.exception))

        local_prov = LocalProvider()
        with patch("app.config.LIBRARY_DIR", self.root):
            with self.assertRaises(FileNotFoundError) as prov_fnf:
                local_prov.download_page(local_bundle, local_bundle.remote_pages[0])
            self.assertNotIn(str(self.root), str(prov_fnf.exception))
            self.assertIn("00001.jpg", str(prov_fnf.exception))

    def test_imsearch_scripts_default_to_loopback_and_valid_bash_syntax(self) -> None:
        repo_root = Path(__file__).resolve().parents[2]
        for rel in ("scripts/reindex.sh", "scripts/imsearch.sh"):
            script_path = repo_root / rel
            text = script_path.read_text(encoding="utf-8")
            self.assertNotIn('--addr "0.0.0.0:', text, f"{rel} must not hardcode 0.0.0.0 bind")
            self.assertIn("IMSEARCH_ADDR", text)
            self.assertIn("127.0.0.1", text)
            proc = subprocess.run(["bash", "-n", str(script_path)], capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, f"bash -n failed on {rel}: {proc.stderr}")

    def test_jm_safe_remote_domain_ipv6_mapped_brackets_and_ports(self) -> None:
        _is_safe_remote_domain.cache_clear()
        allowed_hosts = (
            "::ffff:8.8.8.8",
            "[::ffff:8.8.8.8]",
            "2606:4700:4700::1111",
            "[2606:4700:4700::1111]",
            "[2606:4700:4700::1111]:443",
            "cdn.example.com:443",
        )
        for host in allowed_hosts:
            self.assertTrue(_is_safe_remote_domain(host), f"Expected public host to be allowed: {host}")
            _validate_jm_redirect_host(host)

        blocked_hosts = (
            "::ffff:127.0.0.1",
            "[::ffff:127.0.0.1]",
            "::ffff:169.254.169.254",
            "[::ffff:169.254.169.254]",
            "[2606:4700:4700::1111].local",
            "[2606:4700:4700::1111].127.0.0.1.nip.io",
            "[2606:4700:4700::1111]:99999",
            "[8.8.8.8]",
            "[8.8.8.8].local",
            "cdn.example.com:99999",
            "cdn.example.com:0",
            "cdn.example.com:abc",
        )
        for host in blocked_hosts:
            self.assertFalse(_is_safe_remote_domain(host), f"Expected unsafe/malformed host to be blocked: {host}")
            with self.assertRaises(RuntimeError):
                _validate_jm_redirect_host(host)


if __name__ == "__main__":
    unittest.main()
