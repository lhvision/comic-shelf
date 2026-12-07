import io
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from PIL import Image

from app.models import ComicMeta, FetchedComic, PageRecord
from app.storage import ComicStore


class TestReplacePages(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="test_replace_pages_"))
        self.store = ComicStore(root=self.tmp_dir)

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _create_sample_img(self, color="red", size=(100, 100)) -> bytes:
        im = Image.new("RGB", size, color=color)
        buf = io.BytesIO()
        im.save(buf, format="WEBP")
        return buf.getvalue()

    def _setup_sample_comic(self, source="test", source_id="123") -> FetchedComic:
        comic_dir = self.store.pages_dir(source, source_id).parent
        comic_dir.mkdir(parents=True, exist_ok=True)
        pages_dir = self.store.pages_dir(source, source_id)
        pages_dir.mkdir(parents=True, exist_ok=True)

        pages = []
        for i in range(1, 5):
            fn = f"{i:05d}.webp"
            (pages_dir / fn).write_bytes(self._create_sample_img(color="blue"))
            pages.append(PageRecord(index=i, file=fn, ext=".webp", cached=True))

        meta = ComicMeta(
            source=source,
            source_id=source_id,
            display_id=f"{source}:{source_id}",
            title="Sample Comic",
            page_count=4,
            pages=pages,
            cover_count=4,
        )
        fetched = FetchedComic(meta=meta, remote_pages=[])
        self.store.save_fetched(fetched)
        return fetched

    def test_second_replace_persists_new_pages(self):
        self._setup_sample_comic("test", "123")
        img_a = self._create_sample_img("green")
        img_b = self._create_sample_img("yellow")
        self.store.replace_pages("test", "123", files=[("a.jpg", img_a)])
        new_meta = self.store.replace_pages("test", "123", files=[("b.jpg", img_b), ("c.jpg", img_b)])
        self.assertEqual(new_meta.page_count, 2)
        saved = self.store.load_meta("test", "123")
        self.assertEqual(saved.page_count, 2)
        pages_dir = self.store.pages_dir("test", "123")
        self.assertTrue((pages_dir / "00001.jpg").exists())
        self.assertTrue((pages_dir / "00002.jpg").exists())
        self.assertFalse((pages_dir / "00003.webp").exists())

    def test_replace_write_failure_restores_original_pages(self):
        self._setup_sample_comic("test", "123")
        original = (self.store.pages_dir("test", "123") / "00001.webp").read_bytes()
        img = self._create_sample_img("green")
        with patch("app.storage.base._write_json_atomic", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.replace_pages("test", "123", files=[("01.jpg", img)])
        pages_dir = self.store.pages_dir("test", "123")
        self.assertEqual((pages_dir / "00001.webp").read_bytes(), original)
        self.assertFalse((pages_dir / "00001.jpg").exists())
        meta = self.store.load_meta("test", "123")
        self.assertEqual(meta.page_count, 4)
        self.assertEqual(list((self.store.root / ".work").glob(".save-*")), [])

    def test_recover_restores_pages_after_crashed_replace(self):
        self._setup_sample_comic("test", "123")
        pages = self.store.pages_dir("test", "123")
        original = (pages / "00001.webp").read_bytes()
        original_album = self.store.album_path("test", "123").read_bytes()
        work = self.store.root / ".work"
        work.mkdir(exist_ok=True)
        backup = work / ".save-crash"
        backup.mkdir()
        (backup / "comic.rel").write_text("test\n123\n", encoding="utf-8")
        (backup / "album.json").write_bytes(original_album)
        remote = self.store.remote_path("test", "123")
        if remote.exists():
            (backup / "remote.json").write_bytes(remote.read_bytes())
        (backup / ".in-progress").write_bytes(b"")
        pages.rename(backup / "replaced")
        (backup / "replaced.rel").write_text("pages\n")
        pages.mkdir()
        (pages / "00001.jpg").write_bytes(self._create_sample_img("green"))
        self.store.album_path("test", "123").write_text(
            ComicMeta(source="test", source_id="123", display_id="x", title="New", page_count=1).model_dump_json()
        )
        with patch("app.db.upsert_comic_index"):
            self.store.recover_interrupted_saves()
        self.assertEqual((self.store.pages_dir("test", "123") / "00001.webp").read_bytes(), original)
        self.assertFalse((self.store.pages_dir("test", "123") / "00001.jpg").exists())
        self.assertEqual(self.store.album_path("test", "123").read_bytes(), original_album)
        self.assertFalse(backup.exists())

    def test_full_replacement_success(self):
        self._setup_sample_comic("test", "123")
        img1 = self._create_sample_img("green", size=(200, 300))
        img2 = self._create_sample_img("yellow", size=(200, 300))

        files = [("02.jpg", img2), ("01.jpg", img1)]
        new_meta = self.store.replace_pages("test", "123", files=files)

        self.assertTrue(new_meta.custom_pages)
        self.assertEqual(new_meta.page_count, 2)
        self.assertEqual(len(new_meta.pages), 2)

        # Check pages directory
        pages_dir = self.store.pages_dir("test", "123")
        self.assertTrue((pages_dir / "00001.jpg").exists())
        self.assertTrue((pages_dir / "00002.jpg").exists())
        self.assertFalse((pages_dir / "00003.webp").exists())

    def test_replacement_transactional_rollback_on_corrupt_file(self):
        self._setup_sample_comic("test", "456")
        valid_img = self._create_sample_img("green")
        corrupt_img = b"Not an image at all"

        files = [("01.jpg", valid_img), ("02.jpg", corrupt_img)]
        with self.assertRaises(HTTPException) as ctx:
            self.store.replace_pages("test", "456", files=files)

        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("损坏", ctx.exception.detail)

        # Check that original 4 pages are completely untouched!
        fetched = self.store.load_fetched("test", "456")
        self.assertIsNotNone(fetched)
        self.assertEqual(fetched.meta.page_count, 4)
        self.assertFalse(fetched.meta.custom_pages)
        pages_dir = self.store.pages_dir("test", "456")
        self.assertTrue((pages_dir / "00004.webp").exists())

    def test_multi_chapter_replacement(self):
        # Setup multi-chapter comic: 2 chapters, 2 pages each
        from app.models import Chapter

        fetched = self._setup_sample_comic("test", "multi")
        ch1 = Chapter(id="c1", index=1, title="第 1 话", page_count=2, start=1)
        ch2 = Chapter(id="c2", index=2, title="第 2 话", page_count=2, start=3)
        fetched.meta.chapters = [ch1, ch2]
        for p in fetched.meta.pages[:2]:
            p.chapter = "c1"
        for idx, p in enumerate(fetched.meta.pages[2:], start=1):
            p.chapter = "c2"
            p.file = f"{idx:05d}.webp"

        # Organize physical directory for chapters
        pages_dir = self.store.pages_dir("test", "multi")
        c1_dir = pages_dir / "c1"
        c2_dir = pages_dir / "c2"
        c1_dir.mkdir(parents=True, exist_ok=True)
        c2_dir.mkdir(parents=True, exist_ok=True)
        (pages_dir / "00001.webp").rename(c1_dir / "00001.webp")
        (pages_dir / "00002.webp").rename(c1_dir / "00002.webp")
        (pages_dir / "00003.webp").rename(c2_dir / "00001.webp")
        (pages_dir / "00004.webp").rename(c2_dir / "00002.webp")
        self.store.save_fetched(fetched)

        # Replace only chapter 1 with 3 new images
        img1 = self._create_sample_img("purple")
        img2 = self._create_sample_img("purple")
        img3 = self._create_sample_img("purple")
        new_meta = self.store.replace_pages(
            "test", "multi", files=[("p1.jpg", img1), ("p2.jpg", img2), ("p3.jpg", img3)], target_chapter="c1"
        )

        self.assertTrue(new_meta.custom_pages)
        self.assertEqual(new_meta.page_count, 5)  # 3 in c1 + 2 in c2 = 5
        self.assertEqual(len(new_meta.chapters), 2)
        self.assertEqual(new_meta.chapters[0].page_count, 3)
        self.assertEqual(new_meta.chapters[0].start, 1)
        self.assertEqual(new_meta.chapters[1].page_count, 2)
        self.assertEqual(new_meta.chapters[1].start, 4)  # shifted from 3 to 4!

    def test_replacement_from_server_path(self):
        self._setup_sample_comic("test", "server_path_test")
        import os

        scan_dir = self.tmp_dir / "external_scan"
        scan_dir.mkdir(parents=True, exist_ok=True)
        img1 = self._create_sample_img("orange")
        img2 = self._create_sample_img("cyan")
        (scan_dir / "page_01.png").write_bytes(img1)
        (scan_dir / "page_02.png").write_bytes(img2)

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            new_meta = self.store.replace_pages("test", "server_path_test", server_path=str(scan_dir))
            self.assertTrue(new_meta.custom_pages)
            self.assertEqual(new_meta.page_count, 2)
            pages_dir = self.store.pages_dir("test", "server_path_test")
            self.assertTrue((pages_dir / "00001.png").exists())
            self.assertTrue((pages_dir / "00002.png").exists())
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_symlink_escape_protection(self):
        self._setup_sample_comic("test", "symlink_test")
        import os

        scan_dir = self.tmp_dir / "safe_scan"
        scan_dir.mkdir(parents=True, exist_ok=True)

        # Create a file outside allowed dirs
        import tempfile

        with tempfile.TemporaryDirectory() as forbidden_dir:
            forbidden_img = Path(forbidden_dir) / "secret.png"
            forbidden_img.write_bytes(self._create_sample_img("pink"))

            # Create symlink inside scan_dir pointing to forbidden_img
            symlink_file = scan_dir / "symlink_escape.png"
            try:
                symlink_file.symlink_to(forbidden_img)
            except OSError:
                return  # Skip if OS / permissions don't allow symlink creation

            os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(scan_dir)
            try:
                # The symlink should NOT be included, and since scan_dir has no other images, it should raise 400
                with self.assertRaises(Exception) as ctx:
                    self.store.replace_pages("test", "symlink_test", server_path=str(scan_dir))
                self.assertIn("未提供有效的图片或 PDF 画卷文件", str(ctx.exception))
            finally:
                os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_composite_filename_auto_grouping(self):
        # Setup sample comic with 2 legacy chapters
        from app.models import Chapter

        fetched = self._setup_sample_comic("picacg", "5f80b1234567890abcdef123")
        fetched.meta.chapters = [
            Chapter(id="c1", index=1, title="第1话：青梅竹马", page_count=2, start=1),
            Chapter(id="c2", index=2, title="第2话：雨后", page_count=2, start=3),
        ]
        self.store.save_fetched(fetched)

        # Downloaded images in a single folder with composite filenames: 1-1.avif, 1-2.avif, 2-1.avif, 3-1.avif
        img = self._create_sample_img("green")
        files = [
            ("2-1.avif", img),
            ("1-2.avif", img),
            ("3-1.avif", img),
            ("1-1.avif", img),
        ]

        new_meta = self.store.replace_pages("picacg", "5f80b1234567890abcdef123", files=files)
        self.assertTrue(new_meta.custom_pages)
        self.assertEqual(new_meta.page_count, 4)
        self.assertEqual(len(new_meta.chapters), 3)

        # Chapter 1: inherited title, 2 pages
        self.assertEqual(new_meta.chapters[0].title, "第1话：青梅竹马")
        self.assertEqual(new_meta.chapters[0].page_count, 2)
        self.assertEqual(new_meta.chapters[0].start, 1)

        # Chapter 2: inherited title, 1 page
        self.assertEqual(new_meta.chapters[1].title, "第2话：雨后")
        self.assertEqual(new_meta.chapters[1].page_count, 1)
        self.assertEqual(new_meta.chapters[1].start, 3)

        # Chapter 3: new chapter, 1 page
        self.assertEqual(new_meta.chapters[2].title, "第 3 话")
        self.assertEqual(new_meta.chapters[2].page_count, 1)
        self.assertEqual(new_meta.chapters[2].start, 4)

    def test_composite_grouping_zero_data_loss_preserves_unmatched_files(self):
        self._setup_sample_comic("local", "zero_loss_test")
        img = self._create_sample_img("blue")
        # 10 files total: 8 composite, 2 non-composite (00_cover.avif and extra.avif)
        files = [
            ("00_cover.avif", img),
            ("1-1.avif", img),
            ("1-2.avif", img),
            ("1-3.avif", img),
            ("1-4.avif", img),
            ("2-1.avif", img),
            ("2-2.avif", img),
            ("2-3.avif", img),
            ("2-4.avif", img),
            ("extra.avif", img),
        ]

        new_meta = self.store.replace_pages("local", "zero_loss_test", files=files)
        self.assertEqual(new_meta.page_count, 10)
        self.assertEqual(len(new_meta.chapters), 2)
        # Chapter 1 has 00_cover + 4 pages = 5 pages
        self.assertEqual(new_meta.chapters[0].page_count, 5)
        self.assertEqual(new_meta.chapters[0].start, 1)
        # Chapter 2 has 4 pages + extra = 5 pages
        self.assertEqual(new_meta.chapters[1].page_count, 5)
        self.assertEqual(new_meta.chapters[1].start, 6)

    def test_composite_single_chapter_remains_flat(self):
        self._setup_sample_comic("local", "single_ch_flat")
        img = self._create_sample_img("yellow")
        files = [
            ("1-1.avif", img),
            ("1-2.avif", img),
        ]

        new_meta = self.store.replace_pages("local", "single_ch_flat", files=files)
        # Only 1 chapter detected, must remain flat single volume
        self.assertEqual(len(new_meta.chapters), 0)
        self.assertEqual(new_meta.page_count, 2)

    def test_scoped_thumbnail_invalidation_preserves_other_chapters(self):
        from app.models import Chapter

        fetched = self._setup_sample_comic("local", "multi_scoped")
        fetched.meta.chapters = [
            Chapter(id="c1", index=1, title="第 1 话", page_count=2, start=1),
            Chapter(id="c2", index=2, title="第 2 话", page_count=2, start=3),
        ]
        self.store.save_fetched(fetched)

        # Populate thumbnails for chapter 1 and chapter 2
        thumbs_c1 = self.store.thumbs_dir("local", "multi_scoped") / "c1"
        thumbs_c2 = self.store.thumbs_dir("local", "multi_scoped") / "c2"
        thumbs_c1.mkdir(parents=True, exist_ok=True)
        thumbs_c2.mkdir(parents=True, exist_ok=True)
        (thumbs_c1 / "00001.webp").write_bytes(b"c1_thumb")
        (thumbs_c2 / "00001.webp").write_bytes(b"c2_thumb")

        # Replace only chapter 1
        img = self._create_sample_img("cyan")
        self.store.replace_pages("local", "multi_scoped", files=[("01.jpg", img)], target_chapter="c1")

        # Chapter 2 thumbnail MUST still be preserved!
        self.assertTrue((thumbs_c2 / "00001.webp").exists())
        self.assertEqual((thumbs_c2 / "00001.webp").read_bytes(), b"c2_thumb")

    def test_second_append_persists_new_pages(self):
        self._setup_sample_comic("picacg", "append-twice")
        img = self._create_sample_img("pink")
        self.store.append_pages(
            source_id="append-twice",
            source="picacg",
            files=[("new_01.webp", img)],
            new_chapter_title="第 2 话",
        )
        new_meta = self.store.append_pages(
            source_id="append-twice",
            source="picacg",
            files=[("new_02.webp", img)],
            new_chapter_title="第 3 话",
        )
        saved = self.store.load_meta("picacg", "append-twice")
        self.assertEqual(new_meta.page_count, 6)
        self.assertEqual(saved.page_count, 6)
        self.assertEqual(len(saved.chapters), 3)

    def test_append_pages_to_remote_comic_sets_custom_pages(self):
        fetched = self._setup_sample_comic("picacg", "5f80b1234567890abcdef999")
        self.assertFalse(fetched.meta.custom_pages)

        img = self._create_sample_img("pink")
        new_meta = self.store.append_pages(
            source_id="5f80b1234567890abcdef999",
            source="picacg",
            files=[("new_01.webp", img)],
            new_chapter_title="第 2 话：手动补录",
        )

        self.assertTrue(new_meta.custom_pages)
        self.assertEqual(len(new_meta.chapters), 2)
        self.assertEqual(new_meta.chapters[1].title, "第 2 话：手动补录")
        self.assertEqual(new_meta.page_count, 5)

    def test_append_pages_multi_chapter_composite_grouping(self):
        self._setup_sample_comic("local", "append_composite")
        img = self._create_sample_img("purple")
        files = [
            ("2-1.avif", img),
            ("2-2.avif", img),
            ("3-1.avif", img),
        ]
        new_meta = self.store.append_pages(
            source_id="append_composite",
            source="local",
            files=files,
            new_chapter_title="第 2 话",
        )
        # Should create chapter 1 (existing promoted), chapter 2 (2 pages), and chapter 3 (1 page)
        self.assertEqual(len(new_meta.chapters), 3)
        self.assertEqual(new_meta.chapters[0].page_count, 4)
        self.assertEqual(new_meta.chapters[1].page_count, 2)
        self.assertEqual(new_meta.chapters[2].page_count, 1)
        self.assertEqual(new_meta.page_count, 7)

    def test_delete_and_title_update_sets_custom_pages(self):
        from app.models import Chapter

        fetched = self._setup_sample_comic("picacg", "5f80b1234567890abcdef777")
        fetched.meta.chapters = [
            Chapter(id="c1", index=1, title="第 1 话", page_count=2, start=1),
            Chapter(id="c2", index=2, title="第 2 话", page_count=2, start=3),
        ]
        self.store.save_fetched(fetched)
        self.assertFalse(fetched.meta.custom_pages)

        # Title update on remote comic sets custom_pages
        updated = self.store.update_chapter_title("picacg", "5f80b1234567890abcdef777", "c1", "全新改名")
        self.assertTrue(updated.custom_pages)

        # Delete chapter on remote comic preserves custom_pages
        after_del = self.store.delete_chapter("picacg", "5f80b1234567890abcdef777", "c2")
        self.assertTrue(after_del.custom_pages)
        self.assertEqual(len(after_del.chapters), 1)

    def test_save_fetched_defense_in_depth_preserves_custom_pages(self):
        fetched = self._setup_sample_comic("picacg", "5f80b1234567890abcdef888")
        fetched.meta.custom_pages = True
        self.store.save_fetched(fetched)

        # Simulated remote refresh with fresh meta (where custom_pages is False)
        from app.models import PageRecord

        fresh_meta = ComicMeta(
            source="picacg",
            source_id="5f80b1234567890abcdef888",
            display_id="picacg:5f80b1234567890abcdef888",
            title="Fresh Remote Comic",
            page_count=10,
            pages=[PageRecord(index=1, file="00001.webp", ext=".webp", cached=False)],
            cover_count=4,
            custom_pages=False,
        )
        simulated_remote = FetchedComic(meta=fresh_meta, remote_pages=[])

        saved = self.store.save_fetched(simulated_remote, refresh=True)
        self.assertTrue(saved.custom_pages)
        self.assertEqual(saved.page_count, 4)  # Preserved original 4 pages

    def test_picacg_replaced_pages_page_path_and_ensure_page(self):
        from app.models import Chapter

        source = "picacg"
        source_id = "5f80b1234567890abcdef999"
        fetched = self._setup_sample_comic(source, source_id)
        fetched.meta.chapters = [
            Chapter(id="c1", index=1, title="第 1 话", page_count=2, start=1),
            Chapter(id="c2", index=2, title="第 2 话", page_count=2, start=3),
        ]
        self.store.save_fetched(fetched)

        # Replace with composite chapters (2 chapters, 2 pages each)
        img1 = self._create_sample_img("pink", size=(150, 200))
        img2 = self._create_sample_img("cyan", size=(150, 200))
        img3 = self._create_sample_img("orange", size=(150, 200))
        img4 = self._create_sample_img("black", size=(150, 200))
        files = [
            ("ch1_01.jpg", img1),
            ("ch1_02.jpg", img2),
            ("ch2_01.jpg", img3),
            ("ch2_02.jpg", img4),
        ]
        new_meta = self.store.replace_pages(source, source_id, files=files)
        self.assertTrue(new_meta.custom_pages)
        self.assertEqual(len(new_meta.chapters), 2)
        self.assertEqual(new_meta.page_count, 4)

        fetched = self.store.load_fetched(source, source_id)
        self.assertIsNotNone(fetched)

        # Verify page_path for Chapter 1 (page 1) and Chapter 2 (page 3)
        p1_path = self.store.page_path(new_meta, 1)
        p3_path = self.store.page_path(new_meta, 3)
        self.assertTrue(p1_path.exists())
        self.assertTrue(p3_path.exists())
        self.assertEqual(p1_path.name, "00001.jpg")
        self.assertEqual(p3_path.name, "00001.jpg")
        self.assertEqual(p3_path.parent.name, "c2")

        # Verify ensure_page does not call remote provider or raise ValueError
        ensured_p3 = self.store.ensure_page(fetched, 3)
        self.assertEqual(ensured_p3, p3_path)

        # Verify thumbnail generation works cleanly for chapter 2
        thumb_p3 = self.store.ensure_page_thumb(new_meta, fetched, 3)
        self.assertTrue(thumb_p3.exists())

    def test_picacg_replaced_with_flat_pages(self):
        source = "picacg"
        source_id = "5f80b1234567890abcdefflat"
        self._setup_sample_comic(source, source_id)

        # Replace full comic with flat 3 pages
        img1 = self._create_sample_img("red", size=(120, 160))
        img2 = self._create_sample_img("green", size=(120, 160))
        img3 = self._create_sample_img("blue", size=(120, 160))
        files = [("p1.png", img1), ("p2.png", img2), ("p3.png", img3)]

        new_meta = self.store.replace_pages(source, source_id, files=files)
        self.assertTrue(new_meta.custom_pages)
        self.assertEqual(new_meta.page_count, 3)
        self.assertEqual(len(new_meta.chapters), 0)

        fetched = self.store.load_fetched(source, source_id)
        self.assertIsNotNone(fetched)

        for i in range(1, 4):
            path = self.store.page_path(new_meta, i)
            self.assertTrue(path.exists())
            self.assertEqual(path.name, f"{i:05d}.png")
            ensured = self.store.ensure_page(fetched, i)
            self.assertEqual(ensured, path)
            thumb = self.store.ensure_page_thumb(new_meta, fetched, i)
            self.assertTrue(thumb.exists())

    def _create_synthetic_pdf(self, path: Path, num_pages: int = 4) -> None:
        import pymupdf

        doc = pymupdf.open()
        for i in range(1, num_pages + 1):
            img = Image.new("RGB", (120, 160), color=(i * 30 % 255, i * 50 % 255, i * 70 % 255))
            buf = io.BytesIO()
            img.save(buf, format="JPEG")
            img_bytes = buf.getvalue()
            page = doc.new_page(width=120, height=160)
            page.insert_image(page.rect, stream=img_bytes)
        doc.save(str(path))
        doc.close()

    def test_replace_from_directory_containing_single_pdf(self):
        import os

        self._setup_sample_comic("test", "dir_single_pdf")
        pdf_dir = self.tmp_dir / "pdf_folder_single"
        pdf_dir.mkdir(parents=True, exist_ok=True)
        pdf_file = pdf_dir / "manga.pdf"
        self._create_synthetic_pdf(pdf_file, num_pages=3)

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            new_meta = self.store.replace_pages("test", "dir_single_pdf", server_path=str(pdf_dir))
            self.assertTrue(new_meta.custom_pages)
            self.assertEqual(new_meta.page_count, 3)
            pages_dir = self.store.pages_dir("test", "dir_single_pdf")
            self.assertTrue(
                (pages_dir / "00001.jpeg").exists()
                or (pages_dir / "00001.jpg").exists()
                or (pages_dir / "00001.png").exists()
            )
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_from_directory_containing_multiple_pdfs(self):
        import os

        self._setup_sample_comic("test", "dir_multi_pdfs")
        pdf_dir = self.tmp_dir / "pdf_folder_multi"
        pdf_dir.mkdir(parents=True, exist_ok=True)
        self._create_synthetic_pdf(pdf_dir / "vol1.pdf", num_pages=2)
        self._create_synthetic_pdf(pdf_dir / "vol2.pdf", num_pages=3)

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            new_meta = self.store.replace_pages("test", "dir_multi_pdfs", server_path=str(pdf_dir))
            self.assertTrue(new_meta.custom_pages)
            self.assertEqual(new_meta.page_count, 5)
            self.assertEqual(len(new_meta.chapters), 2)
            self.assertEqual(new_meta.chapters[0].page_count, 2)
            self.assertEqual(new_meta.chapters[0].start, 1)
            self.assertEqual(new_meta.chapters[1].page_count, 3)
            self.assertEqual(new_meta.chapters[1].start, 3)
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_from_directory_containing_subdirs(self):
        import os

        self._setup_sample_comic("test", "dir_subdirs")
        subdirs_dir = self.tmp_dir / "comic_subdirs"
        ch1 = subdirs_dir / "ch1"
        ch2 = subdirs_dir / "ch2"
        ch1.mkdir(parents=True, exist_ok=True)
        ch2.mkdir(parents=True, exist_ok=True)
        (ch1 / "01.png").write_bytes(self._create_sample_img("red"))
        (ch1 / "02.png").write_bytes(self._create_sample_img("green"))
        (ch2 / "01.png").write_bytes(self._create_sample_img("blue"))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            new_meta = self.store.replace_pages("test", "dir_subdirs", server_path=str(subdirs_dir))
            self.assertTrue(new_meta.custom_pages)
            self.assertEqual(new_meta.page_count, 3)
            self.assertEqual(len(new_meta.chapters), 2)
            self.assertEqual(new_meta.chapters[0].page_count, 2)
            self.assertEqual(new_meta.chapters[1].page_count, 1)
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_target_chapter_rejects_multi_pdf_directory(self):
        import os

        from app.models import Chapter

        fetched = self._setup_sample_comic("test", "multi_guard")
        fetched.meta.chapters = [
            Chapter(id="c1", index=1, title="第1话", page_count=2, start=1),
            Chapter(id="c2", index=2, title="第2话", page_count=2, start=3),
        ]
        self.store.save_fetched(fetched)

        pdf_dir = self.tmp_dir / "guard_multi_pdf"
        pdf_dir.mkdir(parents=True, exist_ok=True)
        self._create_synthetic_pdf(pdf_dir / "vol1.pdf", num_pages=2)
        self._create_synthetic_pdf(pdf_dir / "vol2.pdf", num_pages=2)

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            with self.assertRaises(HTTPException) as ctx:
                self.store.replace_pages("test", "multi_guard", server_path=str(pdf_dir), target_chapter="c1")
            self.assertEqual(ctx.exception.status_code, 400)
            self.assertIn("单话重订仅支持单个 PDF 文件或单话图片目录", str(ctx.exception.detail))
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_request_pydantic_alias_and_validation(self):
        from app.models import ComicAppendRequest, ReplacePathRequest

        r1 = ReplacePathRequest.model_validate({"path": "/path/abc"})
        self.assertEqual(r1.server_path, "/path/abc")
        r2 = ReplacePathRequest.model_validate({"server_path": "/path/xyz"})
        self.assertEqual(r2.server_path, "/path/xyz")

        a1 = ComicAppendRequest.model_validate({"path": "/path/append"})
        self.assertEqual(a1.server_path, "/path/append")

    def test_replace_from_directory_containing_chinese_subdirs(self):
        import os

        self._setup_sample_comic("test", "dir_chinese_subdirs")
        subdirs_dir = self.tmp_dir / "comic_chinese_subdirs"
        ch1 = subdirs_dir / "第一话"
        ch2 = subdirs_dir / "第二话"
        ch1.mkdir(parents=True, exist_ok=True)
        ch2.mkdir(parents=True, exist_ok=True)
        (ch1 / "01.png").write_bytes(self._create_sample_img("red"))
        (ch1 / "02.png").write_bytes(self._create_sample_img("green"))
        (ch2 / "01.png").write_bytes(self._create_sample_img("blue"))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            new_meta = self.store.replace_pages("test", "dir_chinese_subdirs", server_path=str(subdirs_dir))
            self.assertTrue(new_meta.custom_pages)
            self.assertEqual(new_meta.page_count, 3)
            self.assertEqual(len(new_meta.chapters), 2)
            # Must NOT collide to "collection"
            self.assertNotEqual(new_meta.chapters[0].id, "collection")
            self.assertNotEqual(new_meta.chapters[1].id, "collection")
            self.assertNotEqual(new_meta.chapters[0].id, new_meta.chapters[1].id)
            self.assertEqual(new_meta.chapters[0].title, "第一话")
            self.assertEqual(new_meta.chapters[1].title, "第二话")
            self.assertEqual(new_meta.chapters[0].page_count, 2)
            self.assertEqual(new_meta.chapters[1].page_count, 1)

            pages_dir = self.store.pages_dir("test", "dir_chinese_subdirs")
            ch1_dir = pages_dir / self.store._safe(new_meta.chapters[0].id)
            ch2_dir = pages_dir / self.store._safe(new_meta.chapters[1].id)
            self.assertTrue((ch1_dir / "00001.png").exists())
            self.assertTrue((ch1_dir / "00002.png").exists())
            self.assertTrue((ch2_dir / "00001.png").exists())
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_from_directory_with_macosx_and_flat_images(self):
        import os

        self._setup_sample_comic("test", "dir_macosx_flat")
        parent_dir = self.tmp_dir / "comic_macosx_flat"
        parent_dir.mkdir(parents=True, exist_ok=True)
        # Empty/system subdir like __MACOSX
        macosx_dir = parent_dir / "__MACOSX"
        macosx_dir.mkdir(parents=True, exist_ok=True)
        (macosx_dir / ".DS_Store").write_bytes(b"dummy")

        (parent_dir / "01.png").write_bytes(self._create_sample_img("red"))
        (parent_dir / "02.png").write_bytes(self._create_sample_img("green"))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            new_meta = self.store.replace_pages("test", "dir_macosx_flat", server_path=str(parent_dir))
            self.assertTrue(new_meta.custom_pages)
            self.assertEqual(new_meta.page_count, 2)
            self.assertEqual(len(new_meta.chapters), 0)
            pages_dir = self.store.pages_dir("test", "dir_macosx_flat")
            self.assertTrue((pages_dir / "00001.png").exists())
            self.assertTrue((pages_dir / "00002.png").exists())
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_target_chapter_on_flat_comic_raises_404(self):
        import os

        self._setup_sample_comic("test", "flat_target_404")
        img_dir = self.tmp_dir / "flat_img_folder"
        img_dir.mkdir(parents=True, exist_ok=True)
        (img_dir / "01.png").write_bytes(self._create_sample_img("red"))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            with self.assertRaises(HTTPException) as ctx:
                self.store.replace_pages("test", "flat_target_404", server_path=str(img_dir), target_chapter="c1")
            self.assertEqual(ctx.exception.status_code, 404)
            self.assertIn("单卷平铺模式", str(ctx.exception.detail))
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_replace_directory_with_both_pdf_and_subdirs_raises_400(self):
        import os

        self._setup_sample_comic("test", "ambiguous_folder")
        ambig_dir = self.tmp_dir / "ambig_dir"
        ambig_dir.mkdir(parents=True, exist_ok=True)
        self._create_synthetic_pdf(ambig_dir / "vol1.pdf", num_pages=2)
        sub_ch = ambig_dir / "vol2"
        sub_ch.mkdir(parents=True, exist_ok=True)
        (sub_ch / "01.png").write_bytes(self._create_sample_img("blue"))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            with self.assertRaises(HTTPException) as ctx:
                self.store.replace_pages("test", "ambiguous_folder", server_path=str(ambig_dir))
            self.assertEqual(ctx.exception.status_code, 400)
            self.assertIn("同时包含 PDF 文件与章节子目录", str(ctx.exception.detail))
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_local_import_append_and_replace_track_page_dimensions(self):
        import os

        from app.models import LocalPathImportRequest

        src_dir = self.tmp_dir / "dim_comic"
        (src_dir / "ch1").mkdir(parents=True, exist_ok=True)
        (src_dir / "ch2").mkdir(parents=True, exist_ok=True)
        (src_dir / "ch1" / "01.webp").write_bytes(self._create_sample_img("red", size=(120, 180)))
        (src_dir / "ch2" / "01.webp").write_bytes(self._create_sample_img("blue", size=(150, 210)))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            meta = self.store.import_local_path(LocalPathImportRequest(path=str(src_dir), id="dim_book", title="Dim"))
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

        self.assertEqual([(p.w, p.h) for p in meta.pages], [(120, 180), (150, 210)])

        # Append a new page to ch1 -> captures new dimensions without disturbing existing pages
        appended = self.store.append_pages(
            "dim_book",
            source="local",
            files=[("02.webp", self._create_sample_img("green", size=(240, 360)))],
            target_chapter=meta.chapters[0].id,
        )
        self.assertEqual([(p.w, p.h) for p in appended.pages], [(120, 180), (240, 360), (150, 210)])

        # Replace only ch1 -> stale ch1 dimensions are replaced while ch2 dimensions remain intact
        replaced_ch1 = self.store.replace_pages(
            "local",
            "dim_book",
            files=[("01.webp", self._create_sample_img("yellow", size=(500, 700)))],
            target_chapter=meta.chapters[0].id,
        )
        self.assertEqual([(p.w, p.h) for p in replaced_ch1.pages], [(500, 700), (150, 210)])

        # Full replacement -> all stale dimensions are replaced with new sizes
        replaced_all = self.store.replace_pages(
            "local",
            "dim_book",
            files=[("01.webp", self._create_sample_img("purple", size=(333, 444)))],
        )
        self.assertEqual([(p.w, p.h) for p in replaced_all.pages], [(333, 444)])

    def test_chapter_mutations_monotonic_version_and_thumb_reindex(self):
        import os

        from app.models import LocalPathImportRequest

        src_dir = self.tmp_dir / "reindex_src"
        (src_dir / "ch1").mkdir(parents=True, exist_ok=True)
        (src_dir / "ch2").mkdir(parents=True, exist_ok=True)
        (src_dir / "ch1" / "01.webp").write_bytes(self._create_sample_img("red"))
        (src_dir / "ch2" / "01.webp").write_bytes(self._create_sample_img("blue"))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            meta0 = self.store.import_local_path(
                LocalPathImportRequest(path=str(src_dir), id="reindex_book", title="Reindex")
            )
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

        ch1_id = meta0.chapters[0].id
        ch2_id = meta0.chapters[1].id
        thumbs_ch2 = self.store.thumbs_dir("local", "reindex_book") / self.store._safe(ch2_id)
        thumbs_ch2.mkdir(parents=True, exist_ok=True)
        # Initially ch2 starts at global index 2
        (thumbs_ch2 / "00002.webp").write_bytes(b"ch2_page_thumb")

        chap_covers = self.store.chapter_covers_dir("local", "reindex_book")
        chap_covers.mkdir(parents=True, exist_ok=True)
        for name in (f"{self.store._safe(ch1_id)}.webp", f"{self.store._safe(ch1_id)}_360.webp"):
            (chap_covers / name).write_bytes(b"ch1_cover")

        # 1) Append 1 page to ch1 on local comic -> sets custom_pages=True, advances updated_at, shifts ch2 thumb 2 -> 3
        meta1 = self.store.append_pages(
            "reindex_book",
            source="local",
            files=[("02.webp", self._create_sample_img("green"))],
            target_chapter=ch1_id,
        )
        self.assertTrue(meta1.custom_pages)
        self.assertFalse((thumbs_ch2 / "00002.webp").exists())
        self.assertEqual((thumbs_ch2 / "00003.webp").read_bytes(), b"ch2_page_thumb")

        # 2) Immediate sub-second replace_pages on ch1 (back to 1 page) -> strictly monotonic updated_at, shifts ch2 thumb 3 -> 2
        meta2 = self.store.replace_pages(
            "local",
            "reindex_book",
            files=[("01.webp", self._create_sample_img("yellow"))],
            target_chapter=ch1_id,
        )
        self.assertGreater(meta2.updated_at, meta1.updated_at)
        self.assertFalse((thumbs_ch2 / "00003.webp").exists())
        self.assertEqual((thumbs_ch2 / "00002.webp").read_bytes(), b"ch2_page_thumb")

        # 3) Immediate sub-second delete_chapter(ch1) -> strictly monotonic updated_at, shifts ch2 thumb 2 -> 1, cleans ch1 cover variants
        meta3 = self.store.delete_chapter("local", "reindex_book", ch1_id)
        self.assertGreater(meta3.updated_at, meta2.updated_at)
        self.assertFalse((thumbs_ch2 / "00002.webp").exists())
        self.assertEqual((thumbs_ch2 / "00001.webp").read_bytes(), b"ch2_page_thumb")
        self.assertFalse((chap_covers / f"{self.store._safe(ch1_id)}.webp").exists())
        self.assertFalse((chap_covers / f"{self.store._safe(ch1_id)}_360.webp").exists())

    def test_read_uploaded_files_caps_read_size_and_closes_handles(self):
        import asyncio
        from unittest.mock import AsyncMock, MagicMock

        from app.routers.local_comic import MAX_UPLOAD_PAGE_SIZE, _read_uploaded_files

        oversized = MagicMock()
        oversized.filename = "huge.webp"
        oversized.read = AsyncMock(return_value=b"x" * (MAX_UPLOAD_PAGE_SIZE + 1))
        oversized.close = AsyncMock()

        trailing = MagicMock()
        trailing.filename = "second.webp"
        trailing.read = AsyncMock(return_value=b"ok")
        trailing.close = AsyncMock()

        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(_read_uploaded_files([oversized, trailing]))
        self.assertEqual(ctx.exception.status_code, 413)
        oversized.read.assert_awaited_once_with(MAX_UPLOAD_PAGE_SIZE + 1)
        oversized.close.assert_awaited_once()
        trailing.close.assert_awaited_once()

    def test_append_pages_server_path_semantics_and_pdf_dir_cleanup(self):
        import os

        from app.config import TMP_DIR

        self._setup_sample_comic("local", "append_srv_cases")

        # 1. Empty server_path and no files -> 400 未提供有效文件
        with self.assertRaises(HTTPException) as ctx:
            self.store.append_pages("append_srv_cases", source="local")
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("未提供有效的图片或 PDF 画卷文件", str(ctx.exception.detail))

        # 2. Whitespace-only server_path -> hits _resolve_and_verify_server_path -> 400 指定路径不存在
        with self.assertRaises(HTTPException) as ctx:
            self.store.append_pages("append_srv_cases", source="local", server_path="   ")
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("指定路径不存在", str(ctx.exception.detail))

        os.environ["COMIC_SHELF_ALLOWED_DIRS"] = str(self.tmp_dir)
        try:
            # 3. Single non-PDF file -> 400 指定路径不是有效的图片/PDF文件或目录
            single_img = self.tmp_dir / "solo.webp"
            single_img.write_bytes(self._create_sample_img("red"))
            with self.assertRaises(HTTPException) as ctx:
                self.store.append_pages("append_srv_cases", source="local", server_path=str(single_img))
            self.assertEqual(ctx.exception.status_code, 400)
            self.assertIn("指定路径不是有效的图片/PDF文件或目录", str(ctx.exception.detail))

            # 4. Directory of images -> appends cleanly in natural order
            img_dir = self.tmp_dir / "append_imgs"
            img_dir.mkdir(parents=True, exist_ok=True)
            (img_dir / "2.webp").write_bytes(self._create_sample_img("green", size=(80, 100)))
            (img_dir / "1.webp").write_bytes(self._create_sample_img("blue", size=(60, 100)))
            meta = self.store.append_pages("append_srv_cases", source="local", server_path=str(img_dir))
            self.assertEqual(meta.page_count, 6)
            self.assertEqual((meta.pages[4].w, meta.pages[5].w), (60, 80))

            # 5. Directory of PDFs -> unpacks in natural order and cleans up .append_pdf_* temp dirs
            pdf_dir = self.tmp_dir / "append_pdfs"
            pdf_dir.mkdir(parents=True, exist_ok=True)
            self._create_synthetic_pdf(pdf_dir / "vol1.pdf", num_pages=2)
            self._create_synthetic_pdf(pdf_dir / "vol2.pdf", num_pages=1)
            before_tmp = {p.name for p in TMP_DIR.glob(".append_pdf_*")}
            meta = self.store.append_pages(
                "append_srv_cases", source="local", server_path=str(pdf_dir), new_chapter_title="追加合集"
            )
            after_tmp = {p.name for p in TMP_DIR.glob(".append_pdf_*")}
            self.assertEqual(meta.page_count, 9)
            self.assertEqual(len(meta.chapters), 2)
            self.assertEqual(after_tmp, before_tmp)
        finally:
            os.environ.pop("COMIC_SHELF_ALLOWED_DIRS", None)

    def test_append_pages_rejects_invalid_target_chapter(self):
        from app.models import Chapter

        # 1. Flat comic + non-empty target_chapter -> 404 without corrupting indices
        self._setup_sample_comic("local", "flat_append_guard")
        img = self._create_sample_img("green")
        with self.assertRaises(HTTPException) as ctx:
            self.store.append_pages("flat_append_guard", source="local", files=[("p.webp", img)], target_chapter="c1")
        self.assertEqual(ctx.exception.status_code, 404)
        self.assertEqual(self.store.load_meta("local", "flat_append_guard").page_count, 4)
        self.assertFalse((self.store.pages_dir("local", "flat_append_guard") / "c1").exists())

        # 2. Multi-chapter comic + nonexistent target_chapter -> 404 without dropping pages
        fetched = self._setup_sample_comic("local", "multi_append_guard")
        fetched.meta.chapters = [Chapter(id="c1", index=1, title="第 1 话", page_count=4, start=1)]
        for p in fetched.meta.pages:
            p.chapter = "c1"
        self.store.save_fetched(fetched)
        with self.assertRaises(HTTPException) as ctx:
            self.store.append_pages(
                "multi_append_guard", source="local", files=[("p.webp", img)], target_chapter="c999"
            )
        self.assertEqual(ctx.exception.status_code, 404)
        self.assertFalse((self.store.pages_dir("local", "multi_append_guard") / "c999").exists())

    def test_replace_pages_composite_chapters_never_collide_ids(self):
        from app.models import Chapter

        fetched = self._setup_sample_comic("local", "composite_collision")
        fetched.meta.chapters = [
            Chapter(id="c1", index=1, title="第一话", page_count=2, start=1),
            Chapter(id="c2", index=2, title="第二话", page_count=2, start=3),
        ]
        for i, p in enumerate(fetched.meta.pages):
            p.chapter = "c1" if i < 2 else "c2"
        self.store.save_fetched(fetched)

        img_a = self._create_sample_img("green")
        img_b = self._create_sample_img("yellow")
        files = [("2-1.webp", img_a), ("2-2.webp", img_a), ("3-1.webp", img_b), ("3-2.webp", img_b)]
        meta = self.store.replace_pages("local", "composite_collision", files=files)
        chap_ids = [c.id for c in meta.chapters]
        self.assertEqual(len(chap_ids), 2)
        self.assertEqual(len(set(chap_ids)), 2)
        self.assertEqual(meta.page_count, 4)

    def test_append_pages_io_error_does_not_poison_meta_cache(self):
        self._setup_sample_comic("local", "cache_isolation")
        img = self._create_sample_img("green")
        with patch.object(self.store, "_write_page_item", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.append_pages(
                    "cache_isolation",
                    source="local",
                    files=[("01.webp", img)],
                    new_chapter_title="新章节",
                )
        cached = self.store.load_meta("local", "cache_isolation")
        self.assertIsNotNone(cached)
        self.assertEqual(cached.page_count, 4)
        self.assertEqual(len(cached.pages), 4)
        self.assertEqual(cached.chapters, [])

    def test_corrupt_pdf_returns_400_in_append_and_replace(self):
        self._setup_sample_comic("local", "bad_pdf_400")
        bad_pdf = b"not a real pdf payload"
        for fn in (self.store.append_pages, lambda sid, **kw: self.store.replace_pages("local", sid, **kw)):
            with self.assertRaises(HTTPException) as ctx:
                fn("bad_pdf_400", files=[("broken.pdf", bad_pdf)])
            self.assertEqual(ctx.exception.status_code, 400)

    def test_machine_token_hidden_isolation_and_local_only_on_upload_and_replace(self):
        """machine 令牌在 /upload-pages 与 /replace-pages 上不得触碰 hidden_from_guest 作品或非 local 源。"""
        import asyncio
        from unittest.mock import MagicMock

        from fastapi import UploadFile

        import app.auth as auth_mod
        from app.routers import common as common_mod
        from app.routers import local_comic as local_comic_mod

        def _make_req(role: str, user_id: str) -> MagicMock:
            req = MagicMock()
            req.state = type("State", (), {"user_context": (user_id, role, role)})()
            req.headers.get = lambda k, default="": ""
            req.cookies.get = lambda k, default="": ""
            req.query_params.get = lambda k, default="": ""
            return req

        def _make_upload(name: str, data: bytes) -> UploadFile:
            return UploadFile(filename=name, file=io.BytesIO(data))

        hidden_local = self._setup_sample_comic("local", "hidden_local_1")
        hidden_local.meta.hidden_from_guest = True
        self.store.save_fetched(hidden_local)

        visible_local = self._setup_sample_comic("local", "visible_local_1")
        visible_local.meta.hidden_from_guest = False
        self.store.save_fetched(visible_local)

        jm_comic = self._setup_sample_comic("jm", "523607")
        jm_comic.meta.hidden_from_guest = False
        self.store.save_fetched(jm_comic)

        img = self._create_sample_img("green")
        orig_auth = auth_mod.AUTH_SECRET
        auth_mod.AUTH_SECRET = "replace-curator-secret"
        try:
            with (
                patch.object(local_comic_mod, "store", self.store),
                patch.object(common_mod, "store", self.store),
                patch.object(local_comic_mod, "sync_comic_dialogues"),
                patch.object(local_comic_mod, "broadcast_event"),
            ):
                # 1. machine token targeting hidden local comic -> 404 (pages untouched)
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(
                        local_comic_mod.upload_comic_pages(
                            "local",
                            "hidden_local_1",
                            _make_req("machine", "machine"),
                            chapter_id="",
                            new_chapter_title="",
                            files=[_make_upload("01.webp", img)],
                        )
                    )
                self.assertEqual(ctx.exception.status_code, 404)

                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(
                        local_comic_mod.replace_comic_pages(
                            "local",
                            "hidden_local_1",
                            _make_req("machine", "machine"),
                            chapter_id="",
                            files=[_make_upload("01.webp", img)],
                        )
                    )
                self.assertEqual(ctx.exception.status_code, 404)
                hidden_after = self.store.load_meta("local", "hidden_local_1")
                self.assertIsNotNone(hidden_after)
                self.assertEqual(hidden_after.page_count, 4)

                # 2. machine token targeting non-local source (jm) -> 403
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(
                        local_comic_mod.upload_comic_pages(
                            "jm",
                            "523607",
                            _make_req("machine", "machine"),
                            chapter_id="",
                            new_chapter_title="",
                            files=[_make_upload("01.webp", img)],
                        )
                    )
                self.assertEqual(ctx.exception.status_code, 403)

                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(
                        local_comic_mod.replace_comic_pages(
                            "jm",
                            "523607",
                            _make_req("machine", "machine"),
                            chapter_id="",
                            files=[_make_upload("01.webp", img)],
                        )
                    )
                self.assertEqual(ctx.exception.status_code, 403)
                jm_after = self.store.load_meta("jm", "523607")
                self.assertIsNotNone(jm_after)
                self.assertEqual(jm_after.page_count, 4)

                # 3. machine token targeting visible local comic -> succeeds
                detail_up = asyncio.run(
                    local_comic_mod.upload_comic_pages(
                        "local",
                        "visible_local_1",
                        _make_req("machine", "machine"),
                        chapter_id="",
                        new_chapter_title="",
                        files=[_make_upload("05.webp", img)],
                    )
                )
                self.assertEqual(detail_up.meta.page_count, 5)

                detail_rep = asyncio.run(
                    local_comic_mod.replace_comic_pages(
                        "local",
                        "visible_local_1",
                        _make_req("machine", "machine"),
                        chapter_id="",
                        files=[_make_upload("01.webp", img)],
                    )
                )
                self.assertEqual(detail_rep.meta.page_count, 1)

                # 4. curator (admin) can still upload/replace hidden local & non-local comics
                detail_cur_hidden = asyncio.run(
                    local_comic_mod.replace_comic_pages(
                        "local",
                        "hidden_local_1",
                        _make_req("admin", "curator"),
                        chapter_id="",
                        files=[_make_upload("01.webp", img)],
                    )
                )
                self.assertEqual(detail_cur_hidden.meta.page_count, 1)

                detail_cur_jm = asyncio.run(
                    local_comic_mod.replace_comic_pages(
                        "jm",
                        "523607",
                        _make_req("admin", "curator"),
                        chapter_id="",
                        files=[_make_upload("01.webp", img)],
                    )
                )
                self.assertEqual(detail_cur_jm.meta.page_count, 1)
        finally:
            auth_mod.AUTH_SECRET = orig_auth


if __name__ == "__main__":
    unittest.main()
