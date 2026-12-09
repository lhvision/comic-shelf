"""Regression tests for formatting legacy metadata without read-time writes."""

from __future__ import annotations

import json
import os
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import MagicMock, patch

from app.models import Chapter, ComicMeta, FetchedComic, PageRecord, RemotePage
from app.storage import ComicStore
from app.storage.media import read_image_size
from app.storage.utils import _write_json_atomic
from tests.helpers import create_sample_image


class TestStorageMetadata(unittest.TestCase):
    def setUp(self) -> None:
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        self.store = ComicStore(root=Path(temp_dir.name))
        self.addCleanup(self.store._cover_executor.shutdown)
        self.addCleanup(self.store.shutdown)
        self.path = self.store.album_path("jm", "12345")
        self.path.parent.mkdir(parents=True)
        meta = ComicMeta(
            source="jm",
            source_id="12345",
            display_id="JM12345",
            title="Original",
            views="12,222",
            likes="1200",
        )
        self.path.write_text(meta.model_dump_json(), encoding="utf-8")

    def _work_save(self, name: str = ".save-crash") -> Path:
        work = self.store.root / ".work"
        work.mkdir(exist_ok=True)
        backup = work / name
        backup.mkdir()
        (backup / "comic.rel").write_text("jm\n12345\n", encoding="utf-8")
        return backup

    def test_missing_comic_reads_do_not_create_locks(self) -> None:
        for index in range(25):
            source_id = f"missing-{index}"
            self.assertIsNone(self.store.load_meta("jm", source_id))
            self.assertIsNone(self.store.load_fetched("jm", source_id))
        self.assertFalse((self.store.root / ".ocr-locks").exists())
        self.assertEqual({}, self.store._page_locks)

    def test_legacy_counts_remain_readable_when_storage_is_unwritable(self) -> None:
        original = self.path.read_bytes()
        with patch("app.storage.base._write_json_atomic", side_effect=PermissionError("read-only library")) as write:
            meta = self.store.load_meta("jm", "12345")
            self.assertIsNotNone(meta)
            self.assertEqual(meta.views, "12k")
            self.assertEqual(meta.likes, "1.2k")
            self.assertIs(self.store.load_meta("jm", "12345"), meta)
            write.assert_not_called()
        self.assertEqual(self.path.read_bytes(), original)

    def test_legacy_count_read_does_not_overwrite_a_concurrent_metadata_update(self) -> None:
        original_read = Path.read_text
        reading = threading.Event()
        resume_read = threading.Event()
        edit_done = threading.Event()

        def blocked_read(path: Path, *args, **kwargs) -> str:
            snapshot = original_read(path, *args, **kwargs)
            if path == self.path:
                reading.set()
                if not resume_read.wait(5):
                    raise TimeoutError("metadata read was not resumed")
            return snapshot

        def edit() -> None:
            self.store.update_metadata("jm", "12345", {"title": "Edited", "hidden_from_guest": True})
            edit_done.set()

        with (
            patch.object(self.store, "_invalidate_cache"),
            patch.object(Path, "read_text", blocked_read),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            reader = pool.submit(self.store.load_meta, "jm", "12345")
            try:
                self.assertTrue(reading.wait(5))
                editing = pool.submit(edit)
                self.assertFalse(edit_done.wait(0.05))
            finally:
                resume_read.set()
            self.assertIsNotNone(reader.result(timeout=5))
            editing.result(timeout=5)

        saved = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(saved["title"], "Edited")
        self.assertTrue(saved["hidden_from_guest"])

    def _write_pages(self, orphaned: bool = False) -> ComicMeta:
        meta = ComicMeta.model_validate_json(self.path.read_text())
        meta.page_count = 2
        meta.pages = [
            PageRecord(index=1, file="00001.webp", ext=".webp", chapter="" if orphaned else "c1"),
            PageRecord(index=2, file="00002.webp", ext=".webp", chapter="c2"),
        ]
        meta.chapters = [Chapter(id="c2", index=1, start=2, page_count=1)] if orphaned else []
        if not orphaned:
            meta.raw = {
                "chapters": [
                    {"id": "c1", "index": 1, "start": 1, "page_count": 1},
                    {"id": "c2", "index": 2, "start": 2, "page_count": 1},
                ]
            }
        for page in meta.pages:
            target = self.store.page_path(meta, page.index)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"cached-page")
        self.path.write_text(meta.model_dump_json())
        return meta

    def test_read_only_cache_and_chapter_repair_does_not_write(self) -> None:
        self._write_pages()
        original = self.path.read_bytes()
        with patch("app.storage.base._write_json_atomic", side_effect=PermissionError) as write:
            meta = self.store.load_meta("jm", "12345", verify_cache=True)
            self.assertEqual([chapter.id for chapter in meta.chapters], ["c1", "c2"])
            self.assertTrue(all(page.cached for page in meta.pages))
            write.assert_not_called()
        self.assertEqual(self.path.read_bytes(), original)

    def test_detail_hot_path_skips_disk_scan_and_does_not_write_a_stale_album(self) -> None:
        stale = self._write_pages()
        edited = stale.model_copy(update={"title": "Edited", "hidden_from_guest": True})
        self.path.write_text(edited.model_dump_json())
        with (
            patch("app.storage.media._write_json_atomic", side_effect=PermissionError) as write,
            patch.object(self.store, "reconcile_cached_pages", side_effect=AssertionError("must not scandir on read")),
            patch.object(self.store, "schedule_dimension_backfill"),
        ):
            self.assertEqual(self.store.compact_detail(stale).cached_pages, 0)
            write.assert_not_called()
        saved = ComicMeta.model_validate_json(self.path.read_text())
        self.assertEqual(saved.title, "Edited")
        self.assertTrue(saved.hidden_from_guest)

    def test_orphan_migration_rolls_back_when_album_write_fails(self) -> None:
        original = self._write_pages(orphaned=True)
        with patch("app.storage.base._write_json_atomic", side_effect=PermissionError):
            meta = self.store.load_meta("jm", "12345")
        self.assertEqual(meta.pages[0].chapter, "")
        self.assertEqual(self.store.page_path(meta, 1).read_bytes(), b"cached-page")
        self.assertEqual(ComicMeta.model_validate_json(self.path.read_text()), original)

    def test_partial_file_migration_rolls_back(self) -> None:
        self._write_pages(orphaned=True)
        thumbs = self.store.thumbs_dir("jm", "12345")
        thumbs.mkdir()
        (thumbs / "00001.webp").write_bytes(b"thumbnail")
        rename = Path.rename

        def deny_thumbnail_move(path: Path, destination: Path) -> Path:
            if path.parent == thumbs:
                raise PermissionError("read-only thumbnails")
            return rename(path, destination)

        with patch.object(Path, "rename", deny_thumbnail_move):
            meta = self.store.load_meta("jm", "12345")
        self.assertEqual(meta.pages[0].chapter, "")
        self.assertEqual(self.store.page_path(meta, 1).read_bytes(), b"cached-page")
        self.assertEqual((thumbs / "00001.webp").read_bytes(), b"thumbnail")
        self.assertFalse((self.store.pages_dir("jm", "12345") / "c1").exists())
        self.assertFalse((thumbs / "c1").exists())

    def test_orphan_repair_and_metadata_edit_are_serialized(self) -> None:
        self._write_pages(orphaned=True)
        repair_writing = threading.Event()
        resume_repair = threading.Event()
        edit_started = threading.Event()
        edit_done = threading.Event()

        def paused_write(path: Path, data: dict) -> None:
            if data["title"] == "Original":
                repair_writing.set()
                if not resume_repair.wait(5):
                    raise TimeoutError("repair was not resumed")
            _write_json_atomic(path, data)

        def edit() -> None:
            edit_started.set()
            self.store.update_metadata("jm", "12345", {"title": "Edited", "hidden_from_guest": True})
            edit_done.set()

        with (
            patch("app.storage.base._write_json_atomic", side_effect=paused_write),
            patch("app.db.upsert_comic_index"),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            repair = pool.submit(self.store.load_meta, "jm", "12345")
            try:
                self.assertTrue(repair_writing.wait(5))
                editing = pool.submit(edit)
                self.assertTrue(edit_started.wait(5))
                self.assertFalse(edit_done.wait(0.05))
            finally:
                resume_repair.set()
            repair.result(timeout=5)
            editing.result(timeout=5)
        meta = self.store.load_meta("jm", "12345")
        self.assertEqual(meta.title, "Edited")
        self.assertTrue(meta.hidden_from_guest)
        self.assertEqual(meta.pages[0].chapter, "c1")
        self.assertEqual(self.store.page_path(meta, 1).read_bytes(), b"cached-page")

    def test_background_cache_update_preserves_newer_metadata(self) -> None:
        stale = self._write_pages()
        edited = stale.model_copy(update={"title": "Edited", "hidden_from_guest": True})
        self.path.write_text(edited.model_dump_json())
        with patch("app.db.update_comic_cached_pages"):
            self.store.update_page_cached(stale, 1, True)
        saved = ComicMeta.model_validate_json(self.path.read_text())
        self.assertEqual(saved.title, "Edited")
        self.assertTrue(saved.hidden_from_guest)
        self.assertTrue(saved.pages[0].cached)

    def test_background_cache_update_does_not_recreate_deleted_album(self) -> None:
        stale = self._write_pages()
        self.path.unlink()
        self.store.update_page_cached(stale, 1, True)
        self.assertFalse(self.path.exists())

    def test_cached_page_remains_readable_if_cache_flag_cannot_be_saved(self) -> None:
        meta = self._write_pages()
        fetched = FetchedComic(meta=meta, remote_pages=[])
        with patch("app.storage.media._write_json_atomic", side_effect=PermissionError):
            self.assertEqual(self.store.ensure_page(fetched, 1).read_bytes(), b"cached-page")

    def test_legacy_scramble_id_is_recovered_without_writing(self) -> None:
        meta = self._write_pages()
        meta.raw["album"] = {"scramble_id": "220980"}
        self.path.write_text(meta.model_dump_json())
        remote = self.store.remote_path("jm", "12345")
        page = RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp", chapter="c1")
        remote.write_text(json.dumps({"decode_version": 2, "remote_pages": [page.model_dump()]}))
        original = remote.read_bytes()
        with patch("app.storage.base._write_json_atomic", side_effect=PermissionError) as write:
            fetched = self.store.load_fetched("jm", "12345")
            self.assertEqual(fetched.remote_pages[0].scramble_id, "220980")
            write.assert_not_called()
        self.assertEqual(remote.read_bytes(), original)

    def test_orphan_repair_avoids_existing_chapter_ids(self) -> None:
        meta = self._write_pages(orphaned=True)
        meta.chapters[0].id = "c1"
        meta.pages[1].chapter = "c1"
        self.store.pages_dir("jm", "12345").joinpath("c2").rename(self.store.pages_dir("jm", "12345") / "c1")
        self.path.write_text(meta.model_dump_json())
        healed = self.store.load_meta("jm", "12345")
        self.assertEqual([chapter.id for chapter in healed.chapters], ["c2", "c1"])
        for index in (1, 2):
            self.assertEqual(self.store.page_path(healed, index).read_bytes(), b"cached-page")

    def test_cover_download_allows_metadata_edit_and_preserves_it(self) -> None:
        meta = self._write_pages()
        self.store.page_path(meta, 1).unlink()
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp", chapter="c1"),
            ],
        )
        downloading = threading.Event()
        resume_download = threading.Event()
        image = create_sample_image()

        def download(*_args) -> bytes:
            downloading.set()
            if not resume_download.wait(5):
                raise TimeoutError("download was not resumed")
            return image

        with (
            patch("app.providers.registry.get_provider") as provider,
            patch("app.db.upsert_comic_index"),
            patch("app.db.update_comic_cached_pages"),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            provider.return_value.download_page.side_effect = download
            cover = pool.submit(self.store.ensure_webp_cover, meta, fetched)
            try:
                self.assertTrue(downloading.wait(5))
                editing = pool.submit(
                    self.store.update_metadata,
                    "jm",
                    "12345",
                    {"title": "Edited during download", "hidden_from_guest": True},
                )
                editing.result(timeout=2)
            finally:
                resume_download.set()
            self.assertTrue(cover.result(timeout=5).is_file())
        saved = ComicMeta.model_validate_json(self.path.read_text())
        self.assertEqual(saved.title, "Edited during download")
        self.assertTrue(saved.hidden_from_guest)
        self.assertTrue(saved.pages[0].cached)

    def _write_remote_comic(self) -> FetchedComic:
        """Create a flat archive with one uncached remote page."""
        meta = ComicMeta.model_validate_json(self.path.read_text())
        meta.custom_pages = False
        meta.chapters = []
        meta.raw = {}
        meta.page_count = 1
        meta.pages = [PageRecord(index=1, file="00001.webp", ext=".webp")]
        remote = RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp")
        self.path.write_text(meta.model_dump_json())
        self.store.remote_path("jm", "12345").write_text(
            json.dumps(
                {
                    "decode_version": 2,
                    "remote_pages": [remote.model_dump()],
                }
            )
        )
        self.store._meta_cache.clear()
        self.store._fetched_cache.clear()
        return FetchedComic(meta=meta, remote_pages=[remote])

    def test_refresh_preserves_hidden_setting_changed_during_fetch(self) -> None:
        fetched = self._write_remote_comic()
        with patch("app.db.upsert_comic_index"):
            self.store.update_metadata("jm", "12345", {"hidden_from_guest": True})
            self.store.save_fetched(fetched, refresh=True)
        self.assertTrue(ComicMeta.model_validate_json(self.path.read_text()).hidden_from_guest)

    def test_download_uses_migrated_metadata_path_with_legacy_remote_descriptor(self) -> None:
        fetched = self._write_remote_comic()
        fetched.meta.chapters = [Chapter(id="c1", index=1, start=1, page_count=1)]
        fetched.meta.pages[0].chapter = "c1"
        self.path.write_text(fetched.meta.model_dump_json())
        image = create_sample_image()
        with patch("app.providers.registry.get_provider") as provider, patch("app.db.update_comic_cached_pages"):
            provider.return_value.download_page.return_value = image
            target = self.store.ensure_page(fetched, 1)
        self.assertEqual(target.parent.name, "c1")
        self.assertEqual(target.read_bytes(), image)

    def test_refresh_write_failure_restores_both_json_files_and_moved_pages(self) -> None:
        for failed_name in ("remote.json", "album.json"):
            with self.subTest(failed_name=failed_name):
                fetched = self._write_remote_comic()
                page_path = self.store.page_path(fetched.meta, 1)
                page_path.parent.mkdir(parents=True, exist_ok=True)
                page_path.write_bytes(b"original-page")
                remote_path = self.store.remote_path("jm", "12345")
                original_album = self.path.read_bytes()
                original_remote = remote_path.read_bytes()
                fetched.meta.chapters = [Chapter(id="new", index=1, start=1, page_count=1)]
                fetched.meta.pages[0].chapter = "new"
                fetched.remote_pages[0].chapter = "new"

                def fail_write(path: Path, data: dict, failed_name: str = failed_name) -> None:
                    if path.name == failed_name:
                        raise OSError("disk full")
                    _write_json_atomic(path, data)

                with patch("app.storage.base._write_json_atomic", side_effect=fail_write):
                    with self.assertRaises(OSError):
                        self.store.save_fetched(fetched, refresh=True)
                self.assertEqual(self.path.read_bytes(), original_album)
                self.assertEqual(remote_path.read_bytes(), original_remote)
                self.assertEqual(page_path.read_bytes(), b"original-page")
                self.assertFalse((page_path.parent / "new" / page_path.name).exists())
                self.assertEqual(list((self.store.root / ".work").glob(".save-*")), [])

    def test_failed_initial_save_does_not_leave_half_an_archive(self) -> None:
        fetched = self._write_remote_comic()
        self.path.unlink()
        self.store.remote_path("jm", "12345").unlink()

        def fail_album(path: Path, data: dict) -> None:
            if path.name == "album.json":
                raise OSError("disk full")
            _write_json_atomic(path, data)

        with patch("app.storage.base._write_json_atomic", side_effect=fail_album), self.assertRaises(OSError):
            self.store.save_fetched(fetched)
        self.assertFalse(self.path.exists())
        self.assertFalse(self.store.remote_path("jm", "12345").exists())

    def test_rollback_failure_keeps_original_metadata_backup(self) -> None:
        fetched = self._write_remote_comic()
        original = self.path.read_bytes()
        real_copy2 = __import__("shutil").copy2

        def fail_copy(src, dst, *args, **kwargs):
            if Path(src).parent.name.startswith(".save-"):
                raise PermissionError("restore denied")
            return real_copy2(src, dst, *args, **kwargs)

        with (
            patch("app.storage.base._write_json_atomic", side_effect=OSError("disk full")),
            patch("app.storage.base.shutil.copy2", fail_copy),
            self.assertRaises(PermissionError),
        ):
            self.store.save_fetched(fetched, refresh=True)
        backups = list((self.store.root / ".work").glob(".save-*/album.json"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), original)

    def test_old_download_cannot_overwrite_replacement_or_recreate_deleted_comic(self) -> None:
        for action in ("replace", "delete", "delete_and_reimport", "refresh"):
            with self.subTest(action=action):
                self.path.parent.mkdir(parents=True, exist_ok=True)
                if not self.path.exists():
                    self.path.write_text(
                        ComicMeta(
                            source="jm", source_id="12345", display_id="JM12345", title="Original"
                        ).model_dump_json()
                    )
                fetched = self._write_remote_comic()
                target = self.store.page_path(fetched.meta, 1)
                target.unlink(missing_ok=True)
                started, resume = threading.Event(), threading.Event()
                replacement = create_sample_image(color="green")

                def download(*_args, started=started, resume=resume) -> bytes:
                    started.set()
                    if not resume.wait(5):
                        raise TimeoutError("download was not resumed")
                    return create_sample_image(color="red")

                with (
                    patch("app.providers.registry.get_provider") as provider,
                    patch("app.db.upsert_comic_index"),
                    patch("app.db.purge_comic_db_records"),
                    patch.object(self.store, "ensure_webp_cover"),
                    ThreadPoolExecutor(max_workers=1) as pool,
                ):
                    provider.return_value.download_page.side_effect = download
                    downloading = pool.submit(self.store.ensure_page, fetched, 1)
                    try:
                        self.assertTrue(started.wait(5))
                        if action == "replace":
                            self.store.replace_pages("jm", "12345", files=[("new.webp", replacement)])
                        elif action == "refresh":
                            updated = fetched.model_copy(deep=True)
                            updated.remote_pages[0].url = "https://example.com/updated.webp"
                            self.store.save_fetched(updated, refresh=True)
                        else:
                            self.store.delete("jm", "12345")
                            if action == "delete_and_reimport":
                                self.store.save_fetched(fetched.model_copy(deep=True))
                        remote_path = self.store.remote_path("jm", "12345")
                        remote_before = remote_path.read_bytes() if remote_path.exists() else None
                    finally:
                        resume.set()
                    with self.assertRaises(FileNotFoundError):
                        downloading.result(timeout=5)
                if action == "replace":
                    self.assertEqual(target.read_bytes(), replacement)
                else:
                    self.assertFalse(target.exists())
                if action == "delete":
                    self.assertFalse(self.path.parent.exists())
                else:
                    self.assertEqual(remote_path.read_bytes(), remote_before)

    def _persist_rebuilt_chapters(self) -> ComicMeta:
        self._write_pages()
        loaded = self.store.load_meta("jm", "12345")
        assert loaded is not None
        self.path.write_text(loaded.model_dump_json(), encoding="utf-8")
        self.store._meta_cache.clear()
        self.store._fetched_cache.clear()
        return loaded

    def test_failed_chapter_rename_is_not_persisted_by_cache_flag_write(self) -> None:
        original = self._persist_rebuilt_chapters()
        with patch("app.storage.chapters._write_json_atomic", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.update_chapter_title("jm", "12345", "c1", "Hijacked")
        self.assertEqual(self.store.load_meta("jm", "12345").chapters[0].title, original.chapters[0].title)
        with patch("app.db.update_comic_cached_pages"):
            self.store.update_page_cached(self.store.load_meta("jm", "12345"), 1, True)
        saved = ComicMeta.model_validate_json(self.path.read_text())
        self.assertEqual(saved.chapters[0].title, original.chapters[0].title)
        self.assertTrue(saved.pages[0].cached)

    def test_failed_chapter_delete_keeps_files_and_metadata(self) -> None:
        self._persist_rebuilt_chapters()
        target = self.store.page_path(self.store.load_meta("jm", "12345"), 2)
        with patch("app.storage.chapters._write_json_atomic", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.delete_chapter("jm", "12345", "c2")
        self.assertTrue(target.exists())
        saved = self.store.load_meta("jm", "12345")
        self.assertEqual([chapter.id for chapter in saved.chapters], ["c1", "c2"])
        self.assertEqual(self.store.page_path(saved, 2).read_bytes(), b"cached-page")

    def test_atomic_json_write_creates_temp_exclusively(self) -> None:
        path = self.path.parent / "exclusive.json"
        flags_seen: list[int] = []
        real_open = os.open

        def spy(name: str | bytes | os.PathLike[str], flags: int, *args, **kwargs) -> int:
            flags_seen.append(flags)
            return real_open(name, flags, *args, **kwargs)

        with patch("app.storage.utils.os.open", spy):
            _write_json_atomic(path, {"ok": True})
        self.assertTrue(flags_seen)
        self.assertTrue(flags_seen[0] & os.O_EXCL)
        self.assertTrue(flags_seen[0] & os.O_CREAT)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"ok": True})

    def test_delete_renames_then_forgets_leftovers(self) -> None:
        target = self.path.parent
        work = self.store.root / ".work"
        work.mkdir(exist_ok=True)
        trash = work / ".deleted-dead"
        with patch("app.db.upsert_comic_index"), patch("app.db.purge_comic_db_records"):
            target.rename(trash)
            self.store.recover_interrupted_saves()
        self.assertFalse(trash.exists())
        self.assertFalse(target.exists())

    def test_recover_removes_unfinished_first_save(self) -> None:
        self.path.unlink()
        remote = self.store.remote_path("jm", "12345")
        remote.unlink(missing_ok=True)
        backup = self._work_save()
        (backup / ".in-progress").write_bytes(b"")
        pages = self.store.pages_dir("jm", "12345")
        pages.mkdir(parents=True, exist_ok=True)
        (pages / "00001.webp").write_bytes(b"new")
        (backup / "replaced.rel").write_text("pages\n0\n")
        with patch("app.db.upsert_comic_index"), patch("app.db.purge_comic_db_records"):
            self.store.recover_interrupted_saves()
        self.assertFalse(self.path.parent.exists())

    def test_recover_deletes_backup_from_a_finished_save(self) -> None:
        leftover = self._work_save(".save-deadbeef")
        (leftover / "album.json").write_text("{}", encoding="utf-8")
        with patch("app.db.upsert_comic_index"), patch("app.db.purge_comic_db_records"):
            self.store.recover_interrupted_saves()
        self.assertFalse(leftover.exists())

    def test_recover_restores_interrupted_save_and_flattens_pages(self) -> None:
        self._write_remote_comic()
        original_album = self.path.read_bytes()
        original_remote = self.store.remote_path("jm", "12345").read_bytes()
        page = self.store.pages_dir("jm", "12345") / "00001.webp"
        page.parent.mkdir(parents=True, exist_ok=True)
        page.write_bytes(b"original-page")
        chapter_dir = page.parent / "new"
        chapter_dir.mkdir()
        page.replace(chapter_dir / page.name)
        backup = self._work_save()
        (backup / "album.json").write_bytes(original_album)
        (backup / "remote.json").write_bytes(original_remote)
        (backup / ".in-progress").write_bytes(b"")
        self.path.write_text(
            ComicMeta(
                source="jm",
                source_id="12345",
                display_id="JM12345",
                title="New",
                chapters=[Chapter(id="new", index=1, start=1, page_count=1)],
            ).model_dump_json(),
            encoding="utf-8",
        )
        with patch("app.db.upsert_comic_index"):
            self.store.recover_interrupted_saves()
        self.assertEqual(self.path.read_bytes(), original_album)
        self.assertEqual(self.store.remote_path("jm", "12345").read_bytes(), original_remote)
        self.assertEqual(page.read_bytes(), b"original-page")
        self.assertFalse(chapter_dir.exists())
        self.assertFalse(backup.exists())

    def test_recover_restores_interrupted_chapter_delete(self) -> None:
        original = self._persist_rebuilt_chapters()
        target = self.store.page_path(original, 2)
        backup = self._work_save()
        (backup / "album.json").write_bytes(self.path.read_bytes())
        (backup / ".in-progress").write_bytes(b"")
        deleted = original.model_copy(deep=True)
        deleted.pages = [page for page in deleted.pages if page.chapter != "c2"]
        deleted.chapters = [chapter for chapter in deleted.chapters if chapter.id != "c2"]
        self.path.write_text(deleted.model_dump_json(), encoding="utf-8")
        self.store._meta_cache.clear()
        with patch("app.db.upsert_comic_index"):
            self.store.recover_interrupted_saves()
        saved = self.store.load_meta("jm", "12345")
        self.assertEqual([chapter.id for chapter in saved.chapters], ["c1", "c2"])
        self.assertTrue(target.exists())
        self.assertFalse(backup.exists())

    def test_recover_retries_after_partial_restore(self) -> None:
        self._write_remote_comic()
        original_album = self.path.read_bytes()
        original_remote = self.store.remote_path("jm", "12345").read_bytes()
        backup = self._work_save()
        (backup / "album.json").write_bytes(original_album)
        (backup / "remote.json").write_bytes(original_remote)
        (backup / ".in-progress").write_bytes(b"")
        self.path.write_text(
            ComicMeta(source="jm", source_id="12345", display_id="JM12345", title="New").model_dump_json(),
            encoding="utf-8",
        )
        self.store.remote_path("jm", "12345").write_text('{"decode_version": 2, "remote_pages": []}', encoding="utf-8")
        self.path.write_bytes(original_album)
        with patch("app.db.upsert_comic_index"):
            self.store.recover_interrupted_saves()
        self.assertEqual(self.path.read_bytes(), original_album)
        self.assertEqual(self.store.remote_path("jm", "12345").read_bytes(), original_remote)
        self.assertFalse(backup.exists())

    def test_recover_removes_tmp_work_without_scanning_pages(self) -> None:
        self._write_remote_comic()
        pages = self.store.pages_dir("jm", "12345")
        pages.mkdir(parents=True, exist_ok=True)
        kept = pages / "00001.webp"
        kept.write_bytes(b"keep")
        extra = pages / "00002.webp"
        extra.write_bytes(b"orphan")
        work = self.store.root / ".work"
        work.mkdir(exist_ok=True)
        staging = work / ".tmp_create_pages_1"
        staging.mkdir()
        (staging / "x.webp").write_bytes(b"staged")
        json_tmp = self.path.parent / ".album.json.tmp.1_1"
        json_tmp.write_bytes(b"{")
        with patch("app.db.upsert_comic_index"):
            self.store.recover_interrupted_saves()
        self.assertEqual(kept.read_bytes(), b"keep")
        self.assertTrue(extra.exists())
        self.assertFalse(staging.exists())
        self.assertTrue(json_tmp.exists())

    def test_recover_failure_keeps_backup_and_raises(self) -> None:
        leftover = self._work_save()
        (leftover / "album.json").write_bytes(self.path.read_bytes())
        (leftover / ".in-progress").write_bytes(b"")
        original = self.path.read_bytes()
        with patch("app.storage.base.shutil.copy2", side_effect=OSError("disk full")):
            with self.assertRaises(RuntimeError):
                self.store.recover_interrupted_saves()
        self.assertTrue((leftover / ".in-progress").exists())
        self.assertEqual(self.path.read_bytes(), original)

    def test_scramble_id_heal_does_not_cancel_download(self) -> None:
        fetched = self._write_remote_comic()
        fetched.meta.raw = {"album": {"scramble_id": "220980"}}
        self.path.write_text(fetched.meta.model_dump_json(), encoding="utf-8")
        target = self.store.page_path(fetched.meta, 1)
        target.unlink(missing_ok=True)
        image = create_sample_image()
        with (
            patch("app.providers.registry.get_provider") as provider,
            patch("app.db.update_comic_cached_pages"),
            patch("app.db.upsert_comic_index"),
        ):
            provider.return_value.download_page.return_value = image
            self.assertEqual(self.store.ensure_page(fetched, 1).read_bytes(), image)

    def test_concurrent_ensure_page_downloads_once(self) -> None:
        fetched = self._write_remote_comic()
        target = self.store.page_path(fetched.meta, 1)
        target.unlink(missing_ok=True)
        started, resume = threading.Event(), threading.Event()
        calls: list[int] = []

        def download(*_args) -> bytes:
            calls.append(1)
            started.set()
            if not resume.wait(5):
                raise TimeoutError("download was not resumed")
            return create_sample_image()

        with (
            patch("app.providers.registry.get_provider") as provider,
            patch("app.db.update_comic_cached_pages"),
            patch("app.db.upsert_comic_index"),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            provider.return_value.download_page.side_effect = download
            first = pool.submit(self.store.ensure_page, fetched, 1)
            self.assertTrue(started.wait(5))
            second = pool.submit(self.store.ensure_page, fetched, 1)
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline and not second.running():
                time.sleep(0.01)
            resume.set()
            first.result(timeout=5)
            second.result(timeout=5)
        self.assertEqual(sum(calls), 1)
        self.assertTrue(target.exists())

    def test_legacy_album_without_page_dimensions_deserializes(self) -> None:
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        raw["page_count"] = 1
        raw["pages"] = [{"index": 1, "file": "00001.webp", "ext": ".webp", "cached": True, "chapter": ""}]
        self.path.write_text(json.dumps(raw), encoding="utf-8")
        self.store._meta_cache.clear()
        meta = self.store.load_meta("jm", "12345")
        self.assertIsNotNone(meta)
        assert meta is not None
        self.assertEqual(len(meta.pages), 1)
        self.assertIsNone(meta.pages[0].w)
        self.assertIsNone(meta.pages[0].h)

    def test_ensure_page_captures_dimensions_and_keeps_remote_json_untouched(self) -> None:
        fetched = self._write_remote_comic()
        remote_before = self.store.remote_path("jm", "12345").read_bytes()
        img_bytes = create_sample_image(size=(320, 480))

        with (
            patch("app.providers.registry.get_provider") as provider,
            patch("app.db.update_comic_cached_pages"),
            patch("app.db.upsert_comic_index"),
        ):
            provider.return_value.download_page.return_value = img_bytes
            self.store.ensure_page(fetched, 1)

        self.assertEqual(fetched.meta.pages[0].w, 320)
        self.assertEqual(fetched.meta.pages[0].h, 480)
        saved_json = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(saved_json["pages"][0]["w"], 320)
        self.assertEqual(saved_json["pages"][0]["h"], 480)
        self.assertEqual(self.store.remote_path("jm", "12345").read_bytes(), remote_before)

    def test_ensure_page_captures_exif_transposed_dimensions_and_tolerates_corrupt_header(self) -> None:
        import io

        from PIL import Image

        fetched = self._write_remote_comic()
        im = Image.new("RGB", (300, 200), color="blue")
        exif = im.getexif()
        exif[274] = 6  # Rotate 90 CW -> displayed as 200x300
        buf = io.BytesIO()
        im.save(buf, format="JPEG", exif=exif)

        with (
            patch("app.providers.registry.get_provider") as provider,
            patch("app.db.update_comic_cached_pages"),
            patch("app.db.upsert_comic_index"),
        ):
            provider.return_value.download_page.return_value = buf.getvalue()
            self.store.ensure_page(fetched, 1)

        self.assertEqual((fetched.meta.pages[0].w, fetched.meta.pages[0].h), (200, 300))

        # Corrupt / non-image bytes must not break ensure_page; dimensions stay None.
        fetched2 = self._write_remote_comic()
        self.store.page_path(fetched2.meta, 1).unlink(missing_ok=True)
        with (
            patch("app.providers.registry.get_provider") as provider,
            patch("app.db.update_comic_cached_pages"),
            patch("app.db.upsert_comic_index"),
        ):
            provider.return_value.download_page.return_value = b"not-an-image-header"
            path = self.store.ensure_page(fetched2, 1)
        self.assertTrue(path.exists())
        self.assertTrue(fetched2.meta.pages[0].cached)
        self.assertIsNone(fetched2.meta.pages[0].w)
        self.assertIsNone(fetched2.meta.pages[0].h)

    def test_reconcile_cached_pages_fills_missing_dimensions(self) -> None:
        fetched = self._write_remote_comic()
        target = self.store.page_path(fetched.meta, 1)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(create_sample_image(size=(240, 360)))
        self.assertFalse(fetched.meta.pages[0].cached)

        cached = self.store.reconcile_cached_pages(fetched.meta)
        self.assertEqual(cached, 1)
        self.assertTrue(fetched.meta.pages[0].cached)
        self.assertEqual((fetched.meta.pages[0].w, fetched.meta.pages[0].h), (240, 360))

    def test_save_fetched_refresh_preserves_dimensions_including_flat_to_chapter_migration(self) -> None:
        fetched = self._write_remote_comic()
        target = self.store.page_path(fetched.meta, 1)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(create_sample_image(size=(400, 600)))
        with patch("app.db.update_comic_cached_pages"), patch("app.db.upsert_comic_index"):
            self.store.update_page_cached(fetched.meta, 1, True)

        # Refresh migrating single flat comic to multi-chapter (c1 keeps page 1, c2 adds uncached page 2)
        refreshed_meta = ComicMeta(
            source="jm",
            source_id="12345",
            display_id="JM12345",
            title="Refreshed",
            page_count=2,
            chapters=[
                Chapter(id="c1", index=1, title="第 1 话", page_count=1, start=1),
                Chapter(id="c2", index=2, title="第 2 话", page_count=1, start=2),
            ],
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=False, chapter="c1"),
                PageRecord(index=2, file="00001.webp", ext=".webp", cached=False, chapter="c2"),
            ],
        )
        refreshed = FetchedComic(
            meta=refreshed_meta,
            remote_pages=[
                RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp", chapter="c1"),
                RemotePage(index=2, url="https://example.com/2.webp", file="00001.webp", ext=".webp", chapter="c2"),
            ],
        )
        with patch("app.db.upsert_comic_index"):
            saved = self.store.save_fetched(refreshed, refresh=True)

        self.assertTrue(saved.pages[0].cached)
        self.assertEqual((saved.pages[0].w, saved.pages[0].h), (400, 600))
        self.assertFalse(saved.pages[1].cached)
        self.assertIsNone(saved.pages[1].w)
        self.assertIsNone(saved.pages[1].h)

        # Subsequent multi-chapter refresh preserves c1 dimensions again
        refreshed2 = FetchedComic(
            meta=refreshed_meta.model_copy(
                update={
                    "pages": [
                        PageRecord(index=1, file="00001.webp", ext=".webp", cached=False, chapter="c1"),
                        PageRecord(index=2, file="00001.webp", ext=".webp", cached=False, chapter="c2"),
                    ]
                }
            ),
            remote_pages=refreshed.remote_pages,
        )
        with patch("app.db.upsert_comic_index"):
            saved2 = self.store.save_fetched(refreshed2, refresh=True)
        self.assertEqual((saved2.pages[0].w, saved2.pages[0].h), (400, 600))
        self.assertIsNone(saved2.pages[1].w)

    def test_read_image_size_enforces_dimension_and_pixel_bounds(self) -> None:
        import struct
        import zlib

        from app.storage.media import read_image_size

        def crafted_png_header(width: int, height: int) -> bytes:
            ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)

            def chunk(tag: bytes, payload: bytes) -> bytes:
                return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload))

            return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IEND", b"")

        # 1 x 100,000,000 crafted PNG header (below Pillow 2x bomb error, above bounds)
        bomb_1x100m = self.path.parent / "bomb_1x100m.png"
        bomb_1x100m.write_bytes(crafted_png_header(1, 100_000_000))
        self.assertEqual(read_image_size(bomb_1x100m), (None, None))

        # 1 x 65,536 exceeds max single-axis dimension (65535)
        too_tall = self.path.parent / "too_tall.png"
        too_tall.write_bytes(crafted_png_header(1, 65_536))
        self.assertEqual(read_image_size(too_tall), (None, None))

        # 10,000 x 10,000 exceeds default MAX_IMAGE_PIXELS (89,478,485) even though each axis <= 65535
        too_many_px = self.path.parent / "too_many_px.png"
        too_many_px.write_bytes(crafted_png_header(10_000, 10_000))
        self.assertEqual(read_image_size(too_many_px), (None, None))

        # Normal image within bounds succeeds
        normal = self.path.parent / "normal.jpg"
        normal.write_bytes(create_sample_image(size=(180, 260)))
        self.assertEqual(read_image_size(normal), (180, 260))

    def test_detail_lazily_backfills_cached_library_dimensions_in_single_write(self) -> None:
        meta = ComicMeta(
            source="jm",
            source_id="12345",
            display_id="JM12345",
            title="Legacy Cached Comic",
            page_count=3,
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter=""),
                PageRecord(index=2, file="00002.webp", ext=".webp", cached=True, chapter=""),
                PageRecord(index=3, file="00003.webp", ext=".webp", cached=True, chapter=""),
            ],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp", chapter="")
                for i in range(1, 4)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        p1 = self.store.page_path(meta, 1)
        p2 = self.store.page_path(meta, 2)
        p3 = self.store.page_path(meta, 3)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(create_sample_image(size=(240, 360)))
        p2.write_bytes(create_sample_image(size=(300, 420)))
        p3.write_bytes(b"corrupt-unreadable-page")

        remote_before = self.store.remote_path("jm", "12345").read_bytes()

        # detail() returns immediately without blocking on synchronous read_image_size or album.json writes,
        # and schedules background dimension backfill that persists (w, h) in 1 atomic write while keeping edits.
        stale = self.store.load_meta("jm", "12345")
        assert stale is not None
        disk_edited = json.loads(self.path.read_text(encoding="utf-8"))
        disk_edited["title"] = "Concurrent Edit Title"
        disk_edited["hidden_from_guest"] = True
        self.path.write_text(json.dumps(disk_edited), encoding="utf-8")

        with (
            patch("app.storage.media._write_json_atomic", wraps=_write_json_atomic) as write_spy,
            patch("app.storage.media.read_image_size", wraps=read_image_size) as size_spy,
        ):
            # Hold backfill queue until after verifying compact_detail() did zero synchronous image opens/writes
            gate = threading.Event()
            self.store._dim_backfill_executor.submit(gate.wait, 5.0)
            detail1 = self.store.compact_detail(stale)
            self.assertEqual(detail1.cached_pages, 3)
            write_spy.assert_not_called()
            size_spy.assert_not_called()
            gate.set()
            self.store._dim_backfill_executor.submit(lambda: None).result(timeout=5.0)
            self.assertEqual(write_spy.call_count, 1)

        # Persisted album.json keeps concurrent edits and gains backfilled dimensions; remote.json untouched.
        saved = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(saved["title"], "Concurrent Edit Title")
        self.assertTrue(saved["hidden_from_guest"])
        self.assertEqual((saved["pages"][0]["w"], saved["pages"][0]["h"]), (240, 360))
        self.assertEqual((saved["pages"][1]["w"], saved["pages"][1]["h"]), (300, 420))
        self.assertIsNone(saved["pages"][2]["w"])
        self.assertEqual(self.store.remote_path("jm", "12345").read_bytes(), remote_before)

        # Second compact_detail() within cooldown skips redundant disk reads & writes when page 3 is still corrupt.
        reloaded = self.store.load_meta("jm", "12345")
        assert reloaded is not None
        with (
            patch("app.storage.media._write_json_atomic", wraps=_write_json_atomic) as write_spy2,
            patch("app.storage.media.read_image_size", wraps=read_image_size) as size_spy2,
        ):
            self.store.compact_detail(reloaded)
            self.store._dim_backfill_executor.submit(lambda: None).result(timeout=5.0)
            write_spy2.assert_not_called()
            size_spy2.assert_not_called()

        # Once cooldown expires and page 3 becomes valid, background backfill fills it in 1 write.
        p3.write_bytes(create_sample_image(size=(400, 500)))
        self.store._dim_backfill_last_run.clear()
        with patch("app.storage.media._write_json_atomic", wraps=_write_json_atomic) as write_spy3:
            self.store.compact_detail(reloaded)
            self.store._dim_backfill_executor.submit(lambda: None).result(timeout=5.0)
            self.assertEqual(write_spy3.call_count, 1)

        fully_filled = self.store.load_meta("jm", "12345")
        assert fully_filled is not None
        with (
            patch("app.storage.media._write_json_atomic", wraps=_write_json_atomic) as write_spy4,
            patch("app.storage.media.read_image_size") as size_spy4,
            patch.object(self.store, "schedule_dimension_backfill") as schedule_spy,
        ):
            self.store.compact_detail(fully_filled)
            write_spy4.assert_not_called()
            size_spy4.assert_not_called()
            schedule_spy.assert_not_called()

    def test_detail_does_not_mutate_cached_meta_or_scan_disk_and_explicit_reconcile_syncs_db(self):
        meta = ComicMeta(
            source="jm",
            source_id="99887",
            display_id="JM99887",
            title="Immutable Cache Meta",
            page_count=1,
            pages=[PageRecord(index=1, file="00001.webp", ext=".webp", cached=False)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp")],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        p1 = self.store.page_path(meta, 1)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(create_sample_image(size=(320, 480)))

        cached_ref = self.store.load_meta("jm", "99887")
        assert cached_ref is not None
        self.assertFalse(cached_ref.pages[0].cached)
        self.assertIsNone(cached_ref.pages[0].w)

        # Hot-path compact_detail() trusts in-memory album.json without scanning disk or mutating cache
        with patch.object(self.store, "reconcile_cached_pages", side_effect=AssertionError("must not scandir on read")):
            compact_res = self.store.compact_detail(cached_ref)
        self.assertEqual(compact_res.cached_pages, 0)
        self.assertFalse(cached_ref.pages[0].cached)
        self.assertIsNone(cached_ref.pages[0].w)

        # Explicit reconciliation (e.g. cache_all / backfill trigger) self-heals disk files, syncs DB & persists (w, h)
        with patch("app.db.update_comic_cached_pages") as sync_cached_spy:
            reconciled = self.store.reconcile_cached_pages(
                cached_ref.model_copy(deep=True),
                backfill_dims=True,
                persist_cached=True,
            )
            expected_mtime = self.store.album_path("jm", "99887").stat().st_mtime
            sync_cached_spy.assert_called_once_with("jm", "99887", 1, mtime=expected_mtime)

        self.assertEqual(reconciled, 1)
        # Caller's / previous _meta_cache snapshot was NOT mutated in-place
        self.assertFalse(cached_ref.pages[0].cached)
        self.assertIsNone(cached_ref.pages[0].w)
        reloaded = self.store.load_meta("jm", "99887")
        assert reloaded is not None
        self.assertTrue(reloaded.pages[0].cached)
        self.assertEqual((reloaded.pages[0].w, reloaded.pages[0].h), (320, 480))

    def test_compact_detail_lossless_encoding_cache_hit_and_isolation(self) -> None:
        from app.models import Chapter

        meta = ComicMeta(
            source="copymanga",
            source_id="compact-demo",
            display_id="COPY:compact-demo",
            title="Compact Wire Demo",
            page_count=5,
            chapters=[
                Chapter(id="ch-a", index=1, title="第 1 话", page_count=3, start=1, group="default"),
                Chapter(id="ch-b", index=2, title="第 2 话", page_count=2, start=4),
            ],
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="ch-a", w=800, h=1200),
                PageRecord(index=2, file="00002.webp", ext=".webp", cached=True, chapter="ch-a", w=800, h=1200),
                PageRecord(index=3, file="00003.jpg", ext=".jpg", cached=True, chapter="ch-a", w=800, h=1945),
                PageRecord(index=4, file="00001.webp", ext=".webp", cached=False, chapter="ch-b"),
                PageRecord(index=5, file="00002.webp", ext=".webp", cached=True, chapter="ch-b"),
            ],
            raw={
                "available_groups": {"default": "默认"},
                "selected_groups": ["default"],
                "groups_revision": "2026-12-08T00:00:00+00:00",
                "image_domain": "secret-internal.example",
                "chapters": [{"dup": True}],
            },
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(
                    index=p.index,
                    url=f"https://example.com/{p.index}{p.ext}",
                    file=p.file,
                    ext=p.ext,
                    chapter=p.chapter,
                )
                for p in meta.pages
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        cached_meta = self.store.load_meta("copymanga", "compact-demo")
        assert cached_meta is not None

        with (
            patch.object(self.store, "schedule_dimension_backfill") as backfill_spy,
            patch(
                "app.storage.base.encode_compact_meta",
                wraps=__import__("app.models", fromlist=["encode_compact_meta"]).encode_compact_meta,
            ) as encode_spy,
        ):
            first = self.store.compact_detail(cached_meta)
            second = self.store.compact_detail(cached_meta)
            # Second call hits _compact_detail_cache without re-encoding all pages
            self.assertEqual(encode_spy.call_count, 1)
            # Page 5 is cached without dims -> async backfill still scheduled
            self.assertEqual(backfill_spy.call_count, 2)

        self.assertEqual(first.cached_pages, 4)
        self.assertFalse(first.cache_complete)
        self.assertEqual(
            first.meta.raw,
            {
                "available_groups": {"default": "默认"},
                "selected_groups": ["default"],
                "groups_revision": "2026-12-08T00:00:00+00:00",
            },
        )
        self.assertEqual(
            first.meta.chapters_compact,
            [
                ["ch-a", 1, "第 1 话", 3, 1, "default"],
                ["ch-b", 2, "第 2 话", 2, 4],
            ],
        )
        pc = first.meta.pages_compact
        self.assertEqual(pc.n, 5)
        self.assertEqual(pc.ext, [(".webp", 2), (".jpg", 1), (".webp", 2)])
        self.assertEqual(pc.cached, [(0, 2), (4, 4)])
        self.assertEqual(pc.dims, [[800, 1200, 2], [800, 1945], 2])
        self.assertIsNone(pc.indices)
        self.assertIsNone(pc.chapter_rle)

        # Caller mutations on returned CompactComicDetail/CompactComicMeta (including nested raw) do not leak into cache
        first.meta.favorite = True
        first.meta.tags.append("mutated-by-caller")
        first.meta.raw["poison"] = "bad"
        first.meta.raw["selected_groups"].append("mutated-group")
        first.meta.raw["available_groups"]["injected"] = "x"
        self.assertFalse(second.meta.favorite)
        third = self.store.compact_detail(cached_meta)
        self.assertFalse(third.meta.favorite)
        self.assertNotIn("mutated-by-caller", third.meta.tags)
        self.assertNotIn("poison", third.meta.raw)
        self.assertEqual(third.meta.raw["selected_groups"], ["default"])
        self.assertEqual(third.meta.raw["available_groups"], {"default": "默认"})
        self.assertEqual(cached_meta.raw["selected_groups"], ["default"])

    def test_compact_meta_schema_parity_edge_cases_and_cache_eviction(self) -> None:
        from app.models import CompactComicMeta, encode_compact_meta

        # 1. Scalar field parity between ComicMeta and CompactComicMeta
        self.assertEqual(
            set(CompactComicMeta.model_fields) - {"chapters_compact", "pages_compact"},
            set(ComicMeta.model_fields) - {"chapters", "pages"},
        )

        # Every scalar field populated with non-default values must round-trip through encode_compact_meta
        full_scalar = ComicMeta(
            source="jm",
            source_id="parity-1",
            display_id="JM-PARITY-1",
            title="Schema Parity",
            authors=["A"],
            works=["W"],
            actors=["C"],
            tags=["T"],
            description="Desc",
            uploader="Up",
            page_count=2,
            published_at="2025-01-01T00:00:00+00:00",
            updated_at="2026-01-02T00:00:00+00:00",
            views="1.2W",
            likes="3.4K",
            comment_count=7,
            favorite=True,
            hidden_from_guest=True,
            cover_count=2,
            cover_indices=[1, 2],
            custom_pages=True,
            source_url="https://example.com/1",
            imported_at="2025-02-01T00:00:00+00:00",
            last_checked_at="2026-01-03T00:00:00+00:00",
            raw={"selected_groups": ["default"], "secret": "drop"},
            auto_update_interval_days=7,
            last_auto_checked_at="2026-01-04T00:00:00+00:00",
            pages=[
                PageRecord(index=10, file="a.jpg", ext=".jpg", cached=True, chapter="orphan", w=800, h=None),
                PageRecord(index=20, file="b.png", ext=".png", cached=False, chapter=""),
            ],
            chapters=[],
        )
        encoded, cached_count, needs_backfill = encode_compact_meta(full_scalar)
        for field_name in set(CompactComicMeta.model_fields) - {"chapters_compact", "pages_compact", "raw"}:
            self.assertEqual(getattr(encoded, field_name), getattr(full_scalar, field_name), field_name)
        self.assertEqual(encoded.raw, {"selected_groups": ["default"]})
        self.assertEqual(cached_count, 1)
        self.assertTrue(needs_backfill)
        self.assertEqual(encoded.pages_compact.indices, [10, 20])
        self.assertEqual(encoded.pages_compact.chapter_rle, [("orphan", 1), ("", 1)])
        self.assertEqual(encoded.pages_compact.dims, [[800, None], 1])

        # Empty comic encodes cleanly
        empty_meta = ComicMeta(source="local", source_id="empty-1", display_id="L-1", title="Empty")
        empty_encoded, empty_cached, empty_backfill = encode_compact_meta(empty_meta)
        self.assertEqual(empty_encoded.pages_compact.n, 0)
        self.assertEqual(empty_encoded.pages_compact.dims, [])
        self.assertEqual(empty_cached, 0)
        self.assertFalse(empty_backfill)

        # 2. retire_auto_update and record_auto_checked (stat-miss fallback) must evict _compact_detail_cache
        retire_meta = ComicMeta(
            source="jm",
            source_id="retire-compact",
            display_id="JM-RETIRE",
            title="Retire Cache Eviction",
            page_count=1,
            pages=[PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, w=100, h=200)],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(
                FetchedComic(
                    meta=retire_meta,
                    remote_pages=[
                        RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp")
                    ],
                ),
                refresh=False,
            )
        hot = self.store.load_meta("jm", "retire-compact")
        assert hot is not None
        self.store.compact_detail(hot)
        self.assertIn(("jm", "retire-compact"), self.store._compact_detail_cache)

        with patch("app.db.retire_comic_auto_update_index"):
            self.assertTrue(self.store.retire_auto_update("jm", "retire-compact"))
        self.assertNotIn(("jm", "retire-compact"), self.store._meta_cache)
        self.assertNotIn(("jm", "retire-compact"), self.store._compact_detail_cache)

        reloaded = self.store.load_meta("jm", "retire-compact")
        assert reloaded is not None
        self.store.compact_detail(reloaded)
        self.assertIn(("jm", "retire-compact"), self.store._compact_detail_cache)
        with (
            patch.object(self.store, "_stat_stamp_and_mtime", return_value=None),
            patch("app.db.record_comic_auto_checked"),
        ):
            self.store.record_auto_checked("jm", "retire-compact", "2026-12-08T00:00:00+00:00")
        self.assertNotIn(("jm", "retire-compact"), self.store._meta_cache)
        self.assertNotIn(("jm", "retire-compact"), self.store._compact_detail_cache)

    def test_cache_all_does_not_mutate_shared_meta_and_schedules_backfill_and_delete_clears_cooldown(self):
        from starlette.requests import Request

        from app.routers import media as media_router

        meta = ComicMeta(
            source="jm",
            source_id="99888",
            display_id="JM99888",
            title="Cache All Immutability",
            page_count=1,
            pages=[PageRecord(index=1, file="00001.webp", ext=".webp", cached=False)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp")],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        p1 = self.store.page_path(meta, 1)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(create_sample_image(size=(260, 390)))

        cached_ref = self.store.load_meta("jm", "99888")
        assert cached_ref is not None
        self.assertFalse(cached_ref.pages[0].cached)

        req = Request({"type": "http", "method": "POST", "path": "/api/library/jm/99888/cache", "headers": []})
        with (
            patch.object(media_router, "store", self.store),
            patch.object(media_router, "_require_meta", return_value=cached_ref),
            patch("app.db.update_comic_cached_pages") as sync_cached_spy,
        ):
            progress = media_router.cache_all("jm", "99888", req)
            self.store._dim_backfill_executor.submit(lambda: None).result(timeout=5.0)
            expected_mtime = self.store.album_path("jm", "99888").stat().st_mtime
            self.assertGreaterEqual(sync_cached_spy.call_count, 1)
            self.assertEqual(sync_cached_spy.call_args.args, ("jm", "99888", 1))
            self.assertEqual(sync_cached_spy.call_args.kwargs, {"mtime": expected_mtime})

        self.assertTrue(progress.complete)
        self.assertEqual(progress.cached, 1)
        # Shared _meta_cache instance must remain untouched
        self.assertFalse(cached_ref.pages[0].cached)
        reloaded = self.store.load_meta("jm", "99888")
        assert reloaded is not None
        self.assertTrue(reloaded.pages[0].cached)
        self.assertEqual((reloaded.pages[0].w, reloaded.pages[0].h), (260, 390))
        self.assertIn(("jm", "99888"), self.store._dim_backfill_last_run)

        # delete() must clean up cooldown entry and shutdown() must drain cleanly
        with patch("app.db.purge_comic_db_records", return_value=True):
            self.assertTrue(self.store.delete("jm", "99888"))
        self.assertNotIn(("jm", "99888"), self.store._dim_backfill_last_run)

    def test_import_comic_healing_zero_page_record_preserves_local_settings(self):
        from app.models import ImportRequest
        from app.routers import library as library_router

        broken_meta = ComicMeta(
            source="jm",
            source_id="77665",
            display_id="JM77665",
            title="历史零页坏档",
            page_count=0,
            pages=[],
            chapters=[],
            favorite=True,
            hidden_from_guest=False,
            auto_update_interval_days=7,
            imported_at="2024-05-01T00:00:00+00:00",
        )
        album_path = self.store.album_path("jm", "77665")
        album_path.parent.mkdir(parents=True, exist_ok=True)
        album_path.write_text(json.dumps(broken_meta.model_dump()), encoding="utf-8")

        repaired = FetchedComic(
            meta=ComicMeta(
                source="jm",
                source_id="77665",
                display_id="JM77665",
                title="修复后画册",
                page_count=2,
                pages=[
                    PageRecord(index=1, file="00001.webp", ext=".webp", cached=False),
                    PageRecord(index=2, file="00002.webp", ext=".webp", cached=False),
                ],
            ),
            remote_pages=[
                RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp"),
                RemotePage(index=2, url="https://example.com/2.webp", file="00002.webp", ext=".webp"),
            ],
        )
        mock_provider = MagicMock()
        mock_provider.normalize_id.return_value = "77665"
        mock_provider.fetch.return_value = repaired

        with (
            patch.object(library_router, "store", self.store),
            patch.object(library_router, "get_provider", return_value=mock_provider),
            patch.object(library_router, "get_guest_hide_new_comics", return_value=True),
            patch.object(library_router, "find_comic_mirrors", return_value=[]),
            patch.object(library_router, "broadcast_event"),
            patch.object(library_router, "start_job"),
            patch("app.db.upsert_comic_index"),
        ):
            res = library_router.import_comic(ImportRequest(source="jm", id="77665", refresh=False))

        mock_provider.fetch.assert_called_once_with("77665", existing=None)
        self.assertFalse(res.from_cache)
        self.assertEqual(res.meta.page_count, 2)
        self.assertTrue(res.meta.favorite)
        self.assertFalse(res.meta.hidden_from_guest)
        self.assertEqual(res.meta.auto_update_interval_days, 7)
        self.assertEqual(res.meta.imported_at, "2024-05-01T00:00:00+00:00")

    def test_save_fetched_allows_custom_pages_rebind_and_retire_handles_corrupt_json(self):
        # 馆长手动重新装订/补页（meta.custom_pages=True, refresh=False）即使尚含历史空话也不应被远端校验拦截
        rebound_meta = ComicMeta(
            source="jm",
            source_id="77666",
            display_id="JM77666",
            title="手动重订补页本",
            page_count=2,
            custom_pages=True,
            chapters=[
                Chapter(id="c1", index=1, title="第 1 话", page_count=2, start=1),
                Chapter(id="c2", index=2, title="第 2 话", page_count=0, start=3),
            ],
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="c1"),
                PageRecord(index=2, file="00002.webp", ext=".webp", cached=True, chapter="c1"),
            ],
        )
        with patch("app.db.upsert_comic_index"):
            saved = self.store.save_fetched(FetchedComic(meta=rebound_meta, remote_pages=[]), refresh=False)
        self.assertTrue(saved.custom_pages)
        self.assertEqual(saved.page_count, 2)

        # retire_auto_update 遇到损坏 JSON 时应安全返回 False 而非抛异常
        corrupt_path = self.store.album_path("jm", "77667")
        corrupt_path.parent.mkdir(parents=True, exist_ok=True)
        corrupt_path.write_text("{corrupt-json", encoding="utf-8")
        self.assertFalse(self.store.retire_auto_update("jm", "77667"))

    def test_load_meta_and_load_fetched_warm_fast_path_avoid_locks_and_remote_reread(self):
        meta = ComicMeta(
            source="jm",
            source_id="88001",
            display_id="JM88001",
            title="Warm Cache Fast Path",
            page_count=2,
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=False),
                PageRecord(index=2, file="00002.webp", ext=".webp", cached=False),
            ],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp"),
                RemotePage(index=2, url="https://example.com/2.webp", file="00002.webp", ext=".webp"),
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        # 预热 _meta_cache 与 _fetched_cache
        loaded_fetched = self.store.load_fetched("jm", "88001")
        assert loaded_fetched is not None

        # 命中缓存时 load_meta 与 load_fetched 严禁再抢 _lock_for / fcntl.flock
        with patch.object(self.store, "_lock_for", side_effect=AssertionError("should not acquire lock on warm hit")):
            m = self.store.load_meta("jm", "88001")
            f = self.store.load_fetched("jm", "88001")
            assert m is not None and f is not None
            self.assertEqual(m.title, "Warm Cache Fast Path")
            self.assertEqual(len(f.remote_pages), 2)

        # update_page_cached 修改 album.json 后，load_fetched 不应重读 remote.json（remote_stamp 未变）
        p1 = self.store.page_path(meta, 1)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(create_sample_image(size=(300, 400)))
        with patch("app.db.update_comic_cached_pages"):
            self.store.update_page_cached(loaded_fetched.meta, 1, True)

        with patch.object(self.store, "_lock_for", side_effect=AssertionError("remote.json unchanged: must hit cache")):
            refetched = self.store.load_fetched("jm", "88001")
            assert refetched is not None
            self.assertTrue(refetched.meta.pages[0].cached)
            self.assertEqual((refetched.meta.pages[0].w, refetched.meta.pages[0].h), (300, 400))
            self.assertEqual(len(refetched.remote_pages), 2)

    def test_prefetch_batches_album_writes_skips_page_thumbs_and_reads_dims_in_memory(self):
        meta = ComicMeta(
            source="jm",
            source_id="88002",
            display_id="JM88002",
            title="Batch Flush Prefetch",
            page_count=5,
            cover_count=1,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 6)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp")
                for i in range(1, 6)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        sample_bytes = create_sample_image(size=(360, 540))
        mock_provider = MagicMock()
        mock_provider.download_page.return_value = sample_bytes
        del mock_provider.download_cover

        with (
            patch("app.providers.registry.get_provider", return_value=mock_provider),
            patch("app.storage.media._write_json_atomic", wraps=_write_json_atomic) as album_write_spy,
            patch("app.storage.media.read_image_size", wraps=read_image_size) as size_spy,
            patch.object(self.store, "ensure_page_thumb") as thumb_spy,
            patch.object(self.store, "ensure_webp_cover"),
            patch("app.db.update_comic_cached_pages") as db_sync_spy,
        ):
            done, warnings = self.store.prefetch(fetched, cover_count=1, prefetch_all=True)

        self.assertEqual(done, 5)
        self.assertEqual(warnings, [])
        # 5 页未达 20 页阈值，仅在结束 finally 合并落盘 1 次 album.json 与 1 次 SQLite 更新
        self.assertEqual(album_write_spy.call_count, 1)
        expected_mtime = self.store.album_path("jm", "88002").stat().st_mtime
        db_sync_spy.assert_called_once_with("jm", "88002", 5, mtime=expected_mtime)
        # 后台存档绝不逐页预压页面索引 thumbs/
        thumb_spy.assert_not_called()
        # 5 次尺寸探测全部直接消费内存 bytes，零磁盘重读
        self.assertEqual(size_spy.call_count, 5)
        for call in size_spy.call_args_list:
            self.assertIsInstance(call.args[0], bytes)

        reloaded = self.store.load_meta("jm", "88002")
        assert reloaded is not None
        self.assertEqual(self.store.cached_page_count(reloaded), 5)
        self.assertTrue(all((p.w, p.h) == (360, 540) for p in reloaded.pages))

    def test_concurrency_gate_prioritizes_foreground_and_jobs_serialize_fifo(self):
        from app import jobs as jobs_mod
        from app.gate import ConcurrencyGate

        gate = ConcurrencyGate(2)
        bg1_entered = threading.Event()
        release_bg1 = threading.Event()
        bg2_entered = threading.Event()
        fg_entered = threading.Event()

        def hold_bg1():
            with gate.background(), gate:
                bg1_entered.set()
                release_bg1.wait(timeout=3.0)

        def try_bg2():
            # limit=2 时后台上限为 limit-1=1，bg1 占满后台配额后 bg2 必须等待，给前台留直通槽
            with gate.background(), gate:
                bg2_entered.set()

        def run_fg():
            with gate:
                fg_entered.set()

        t_bg1 = threading.Thread(target=hold_bg1)
        t_bg1.start()
        self.assertTrue(bg1_entered.wait(timeout=2.0))

        t_bg2 = threading.Thread(target=try_bg2)
        t_bg2.start()
        self.assertFalse(bg2_entered.wait(timeout=0.1))

        # 前台请求应立刻穿过保留槽，不被 bg1/bg2 阻塞
        t_fg = threading.Thread(target=run_fg)
        t_fg.start()
        self.assertTrue(fg_entered.wait(timeout=1.0))
        t_fg.join(timeout=1.0)

        release_bg1.set()
        t_bg1.join(timeout=2.0)
        self.assertTrue(bg2_entered.wait(timeout=2.0))
        t_bg2.join(timeout=2.0)

        # 验证 start_job 串行 FIFO 排队：同时最多 1 个后台存档任务在跑
        order: list[str] = []
        active_now = 0
        max_concurrent = 0
        guard = threading.Lock()
        all_done = threading.Event()

        def make_runner(label: str, is_last: bool = False):
            def _run(_job):
                nonlocal active_now, max_concurrent
                with guard:
                    active_now += 1
                    max_concurrent = max(max_concurrent, active_now)
                    order.append(f"start:{label}")
                time.sleep(0.05)
                with guard:
                    order.append(f"end:{label}")
                    active_now -= 1
                if is_last:
                    all_done.set()

            return _run

        jobs_mod.start_job("jm", "serial-1", make_runner("1"))
        jobs_mod.start_job("jm", "serial-2", make_runner("2", is_last=True))
        self.assertTrue(all_done.wait(timeout=3.0))
        self.assertEqual(max_concurrent, 1)
        self.assertEqual(order, ["start:1", "end:1", "start:2", "end:2"])

    def test_ensure_page_fast_path_zero_byte_self_heal_no_fsync_and_shared_meta_isolation(self):
        from app import file_io

        meta = ComicMeta(
            source="jm",
            source_id="88003",
            display_id="JM88003",
            title="Zero Disk Waste",
            page_count=2,
            cover_count=1,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 3)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp")
                for i in range(1, 3)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        # 模拟断电遗留的 0 字节残文件：ensure_page 必须自愈重下，且远端原图写盘传 fsync=False
        p1 = self.store.page_path(meta, 1)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(b"")

        shared_fetched = self.store.load_fetched("jm", "88003")
        assert shared_fetched is not None
        shared_meta_before = shared_fetched.meta
        self.assertFalse(shared_meta_before.pages[0].cached)

        sample_bytes = create_sample_image(size=(240, 360))
        mock_provider = MagicMock()
        mock_provider.download_page.return_value = sample_bytes
        fsync_flags: list[bool] = []
        orig_write_bytes = file_io.write_bytes_atomic

        def spy_write_bytes(path, payload, *, root=None, overwrite=True, fsync=True):
            fsync_flags.append(fsync)
            return orig_write_bytes(path, payload, root=root, overwrite=overwrite, fsync=fsync)

        with (
            patch("app.providers.registry.get_provider", return_value=mock_provider),
            patch("app.storage.media._write_bytes_atomic", side_effect=spy_write_bytes),
            patch("app.db.update_comic_cached_pages"),
        ):
            target = self.store.ensure_page(shared_fetched, 1)

        self.assertEqual(target.read_bytes(), sample_bytes)
        self.assertEqual(fsync_flags, [False])
        # 原共享快照对象未被原地篡改（并发读安全），新缓存已切为最新副本
        self.assertFalse(shared_meta_before.pages[0].cached)
        latest = self.store.load_meta("jm", "88003")
        assert latest is not None
        self.assertTrue(latest.pages[0].cached)

        # 已缓存页再次调用 ensure_page 必须命中无锁快路径，0 次 _lock_for 加锁
        with patch.object(self.store, "_lock_for", side_effect=AssertionError("cached ensure_page must not lock")):
            hit = self.store.ensure_page(shared_fetched, 1)
        self.assertEqual(hit, target)

    def test_prefetch_skips_existing_cover_and_chapter_skips_cached_pages_and_shutdown_drains(self):
        from app import jobs as jobs_mod

        meta = ComicMeta(
            source="picacg",
            source_id="88004",
            display_id="PICA88004",
            title="Skip Existing Cover & Pages",
            page_count=2,
            cover_count=1,
            chapters=[Chapter(id="c1", index=1, title="第 1 话", page_count=2, start=1)],
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="c1"),
                PageRecord(index=2, file="00002.webp", ext=".webp", cached=False, chapter="c1"),
            ],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=1, url="https://example.com/1.webp", file="00001.webp", ext=".webp", chapter="c1"),
                RemotePage(index=2, url="https://example.com/2.webp", file="00002.webp", ext=".webp", chapter="c1"),
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        # 预置第 1 页和两档官方封面 WebP
        sample_bytes = create_sample_image(size=(200, 300))
        p1 = self.store.page_path(meta, 1)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(sample_bytes)
        for width in (None, 360):
            cov = self.store.cover_path(meta, 1, width, ext="webp")
            cov.parent.mkdir(parents=True, exist_ok=True)
            cov.write_bytes(sample_bytes)

        mock_provider = MagicMock()
        mock_provider.download_page.return_value = sample_bytes
        mock_provider.download_cover.return_value = sample_bytes

        with (
            patch("app.providers.registry.get_provider", return_value=mock_provider),
            patch("app.db.update_comic_cached_pages"),
        ):
            done, warnings = self.store.prefetch(fetched.model_copy(deep=True), cover_count=1, prefetch_all=True)
        self.assertEqual(done, 1)
        self.assertEqual(warnings, [])
        # 封面已存在，严禁重复请求 download_cover
        mock_provider.download_cover.assert_not_called()

        # 单话存档跳过已缓存的第 1 页，仅调用 ensure_page 处理未缓存的第 2 页
        fetched_ch = fetched.model_copy(deep=True)
        fetched_ch.meta.pages[1].cached = False
        self.store.page_path(fetched_ch.meta, 2).unlink(missing_ok=True)
        ensured_indexes: list[int] = []

        def record_ensure(_f, idx):
            ensured_indexes.append(idx)
            p = self.store.page_path(fetched_ch.meta, idx)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(sample_bytes)
            return p

        with (
            patch.object(self.store, "ensure_page", side_effect=record_ensure),
            patch.object(self.store, "ensure_webp_chapter_cover"),
        ):
            ch_done, ch_warnings = self.store.prefetch_chapter(fetched_ch, fetched_ch.meta.chapters[0])
        self.assertEqual(ch_done, 2)
        self.assertEqual(ch_warnings, [])
        self.assertEqual(ensured_indexes, [2])

        # 验证 shutdown_jobs 取消排队与在途任务并等待收尾
        started = threading.Event()
        second_ran = threading.Event()

        def active_runner(job):
            started.set()
            deadline = time.monotonic() + 2.0
            while not job.get("cancelled") and time.monotonic() < deadline:
                time.sleep(0.01)

        jobs_mod.start_job("jm", "shutdown-1", active_runner)
        jobs_mod.start_job("jm", "shutdown-2", lambda _j: second_ran.set())
        self.assertTrue(started.wait(timeout=2.0))
        jobs_mod.shutdown_jobs(timeout=2.0)
        self.assertFalse(second_ran.is_set())
        self.assertTrue(jobs_mod.is_job_cancelled("jm", "shutdown-1"))
        self.assertTrue(jobs_mod.is_job_cancelled("jm", "shutdown-2"))

    def test_concurrent_ensure_page_isolates_superseded_shared_meta_records(self):
        """验证历史 _meta_cache 快照与活跃快照结构共享 PageRecord 时，并发 ensure_page 绝不原地污染。"""
        meta = ComicMeta(
            source="jm",
            source_id="88005",
            display_id="JM88005",
            title="Shared Snapshot Isolation",
            page_count=2,
            cover_count=1,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 3)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp")
                for i in range(1, 3)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        # 两个并发读请求同时拿到同一份 M0
        shared_a = self.store.load_fetched("jm", "88005")
        shared_b = self.store.load_fetched("jm", "88005")
        assert shared_a is not None and shared_b is not None
        self.assertIs(shared_a.meta, shared_b.meta)

        sample_bytes = create_sample_image(size=(320, 480))
        mock_provider = MagicMock()
        mock_provider.download_page.return_value = sample_bytes

        with (
            patch("app.providers.registry.get_provider", return_value=mock_provider),
            patch("app.db.update_comic_cached_pages"),
        ):
            # 请求 B 先完成第 2 页：_meta_cache 推进为 M1，但 M1.pages[0] 仍与 M0.pages[0] 共享同一对象
            self.store.ensure_page(shared_b, 2)
            m1_snapshot = self.store.load_meta("jm", "88005")
            assert m1_snapshot is not None
            self.assertFalse(m1_snapshot.pages[0].cached)
            self.assertIs(m1_snapshot.pages[0], shared_a.meta.pages[0])

            # 请求 A 持已退位的 M0 完成第 1 页：严禁原地改写 M0.pages[0] 从而连带污染 M1.pages[0]
            self.store.ensure_page(shared_a, 1)

        self.assertFalse(shared_a.meta.pages[0].cached)
        self.assertFalse(m1_snapshot.pages[0].cached)
        m2_latest = self.store.load_meta("jm", "88005")
        assert m2_latest is not None
        self.assertTrue(m2_latest.pages[0].cached)
        self.assertTrue(m2_latest.pages[1].cached)

    def test_partial_preexisting_pages_persist_and_zero_byte_pages_self_heal_on_archive(self):
        """验证已有未记账磁盘页在部分存档后必落盘，且断电遗留的 0 字节残页可被显式存档核验修复。"""
        meta = ComicMeta(
            source="jm",
            source_id="88006",
            display_id="JM88006",
            title="Reconcile Persist & Self Heal",
            page_count=3,
            cover_count=1,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 4)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp")
                for i in range(1, 4)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        sample_bytes = create_sample_image(size=(280, 420))
        # 第 1 页已在磁盘但 album.json 标为 cached=False
        p1 = self.store.page_path(meta, 1)
        p1.parent.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(sample_bytes)

        mock_provider = MagicMock()
        mock_provider.download_page.return_value = sample_bytes
        del mock_provider.download_cover

        meta_copy = meta.model_copy(deep=True)
        with (
            patch("app.providers.registry.get_provider", return_value=mock_provider),
            patch.object(self.store, "ensure_webp_cover"),
            patch("app.db.update_comic_cached_pages") as db_sync_spy,
        ):
            reconciled = self.store.reconcile_cached_pages(
                meta_copy, backfill_dims=False, verify_existing=True, persist_cached=True
            )
            self.assertEqual(reconciled, 1)
            fetched_copy = FetchedComic.model_construct(meta=meta_copy, remote_pages=fetched.remote_pages)
            done, warnings = self.store.prefetch(fetched_copy, cover_count=1, prefetch_all=True, reconcile=False)

        self.assertEqual(done, 2)
        self.assertEqual(warnings, [])
        self.assertEqual(mock_provider.download_page.call_count, 2)
        self.assertGreaterEqual(db_sync_spy.call_count, 1)

        # 磁盘 album.json 与内存缓存必须全量一致达到 3/3，而非停留在 2/3
        reloaded = self.store.load_meta("jm", "88006")
        assert reloaded is not None
        self.assertEqual(self.store.cached_page_count(reloaded), 3)

        # 模拟断电导致第 2 页变为 0 字节残文件但 album.json 仍为 cached=True
        p2 = self.store.page_path(reloaded, 2)
        p2.write_bytes(b"")
        mock_provider.download_page.reset_mock()
        repair_copy = reloaded.model_copy(deep=True)
        with (
            patch("app.providers.registry.get_provider", return_value=mock_provider),
            patch.object(self.store, "ensure_webp_cover"),
            patch("app.db.update_comic_cached_pages"),
        ):
            after_verify = self.store.reconcile_cached_pages(
                repair_copy, backfill_dims=False, verify_existing=True, persist_cached=True
            )
            self.assertEqual(after_verify, 2)
            self.assertFalse(repair_copy.pages[1].cached)
            repair_fetched = FetchedComic.model_construct(meta=repair_copy, remote_pages=fetched.remote_pages)
            repaired_done, _ = self.store.prefetch(repair_fetched, cover_count=1, prefetch_all=True, reconcile=False)

        self.assertEqual(repaired_done, 1)
        self.assertEqual(p2.read_bytes(), sample_bytes)

    def test_batch_flush_retries_transient_error_and_load_fetched_guards_stale_rebind(self):
        """验证批刷盘遇瞬态 OSError 保留缓冲待重试，且 load_fetched 绝不把旧 meta 重绑至新 remote_pages。"""
        meta = ComicMeta(
            source="jm",
            source_id="88007",
            display_id="JM88007",
            title="Batch Retry & Rebind Guard",
            page_count=2,
            cover_count=1,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 3)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp")
                for i in range(1, 3)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        # 1. 首次批刷盘遭遇瞬态 OSError，不应丢弃缓冲；第二次刷盘 / finally 必补写成功
        fail_once = {"failed": False}

        def flaky_write(path, data, **kwargs):
            if not fail_once["failed"]:
                fail_once["failed"] = True
                raise OSError("transient disk error")
            return _write_json_atomic(path, data, **kwargs)

        with (
            patch("app.storage.media._write_json_atomic", side_effect=flaky_write),
            patch("app.db.update_comic_cached_pages"),
        ):
            with self.store._batch_persist_context("jm", "88007"):
                self.store.update_page_cached(meta.model_copy(deep=True), 1, True, dims=(200, 300))
                # 手动触发一次失败刷盘
                self.store._flush_batch_persist("jm", "88007")
                state = self.store._get_batch_state("jm", "88007")
                assert state is not None
                self.assertEqual(len(state["cached"]), 1)
            # 退出 context 时 finally 自动重试刷盘成功

        reloaded = self.store.load_meta("jm", "88007")
        assert reloaded is not None
        self.assertTrue(reloaded.pages[0].cached)
        self.assertEqual((reloaded.pages[0].w, reloaded.pages[0].h), (200, 300))

        # 2. load_fetched 绝不将旧 meta 重绑至新 remote_pages 并覆盖 _fetched_cache
        stale_meta = reloaded.model_copy(deep=True)
        fresh_fetched = self.store.load_fetched("jm", "88007")
        assert fresh_fetched is not None
        fresh_meta = fresh_fetched.meta
        with patch.object(self.store, "load_meta", side_effect=[stale_meta, fresh_meta]):
            result = self.store.load_fetched("jm", "88007")
        assert result is not None
        self.assertIs(result.meta, fresh_meta)

    def test_cancel_and_restart_job_still_aborts_previous_inflight_prefetch(self):
        """验证 cancel_job 后立刻 start_job 覆盖 _jobs[key] 时，在途旧任务仍按自身句柄即时中止。"""
        from app import jobs as jobs_mod

        meta = ComicMeta(
            source="jm",
            source_id="88008",
            display_id="JM88008",
            title="Per-Job Cancel Handle",
            page_count=3,
            cover_count=1,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 4)],
        )
        fetched = FetchedComic(
            meta=meta,
            remote_pages=[
                RemotePage(index=i, url=f"https://example.com/{i}.webp", file=f"{i:05d}.webp", ext=".webp")
                for i in range(1, 4)
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        page1_entered = threading.Event()
        release_page1 = threading.Event()
        job2_finished = threading.Event()
        job1_pages: list[int] = []
        sample_bytes = create_sample_image(size=(200, 300))

        def slow_ensure_page(_f, idx):
            job1_pages.append(idx)
            if idx == 1:
                page1_entered.set()
                release_page1.wait(timeout=3.0)
            p = self.store.page_path(meta, idx)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(sample_bytes)
            return p

        def job1_runner(job):
            self.store.prefetch(
                fetched.model_copy(deep=True),
                cover_count=1,
                prefetch_all=True,
                reconcile=False,
                is_cancelled=lambda: bool(job.get("cancelled")),
            )

        with (
            patch.object(self.store, "ensure_page", side_effect=slow_ensure_page),
            patch.object(self.store, "ensure_webp_cover"),
        ):
            jobs_mod.start_job("jm", "88008", job1_runner)
            self.assertTrue(page1_entered.wait(timeout=2.0))
            jobs_mod.cancel_job("jm", "88008")
            # 立刻重建同名任务覆盖 _jobs["jm/88008"]
            jobs_mod.start_job("jm", "88008", lambda _j: job2_finished.set())
            release_page1.set()
            self.assertTrue(job2_finished.wait(timeout=3.0))

        # 旧任务必须在第 1 页后立即中止，不得继续跑第 2/3 页
        self.assertEqual(job1_pages, [1])
        jobs_mod.shutdown_jobs(timeout=2.0)

    def test_lru_bounds_for_meta_fetched_and_cover_caches(self) -> None:
        """验证 _meta_cache / _fetched_cache / _cover_meta_cache 严格遵守 LRU 上限并保留热条目。"""
        self.store._meta_cache_max = 3
        self.store._fetched_cache_max = 2
        self.store._cover_meta_cache_max = 4
        self.store._meta_cache.clear()
        self.store._fetched_cache.clear()
        self.store._cover_meta_cache.clear()

        with patch("app.db.upsert_comic_index"):
            for i in range(1, 6):
                sid = f"lru-{i}"
                meta = ComicMeta(
                    source="jm",
                    source_id=sid,
                    display_id=f"JM{i}",
                    title=f"LRU {i}",
                    page_count=2,
                    pages=[
                        PageRecord(index=1, file="00001.webp", ext=".webp", cached=False),
                        PageRecord(index=2, file="00002.webp", ext=".webp", cached=False),
                    ],
                )
                fetched = FetchedComic(
                    meta=meta,
                    remote_pages=[
                        RemotePage(index=1, url=f"https://example.com/{i}/1.webp", file="00001.webp", ext=".webp"),
                        RemotePage(index=2, url=f"https://example.com/{i}/2.webp", file="00002.webp", ext=".webp"),
                    ],
                )
                self.store.save_fetched(fetched, refresh=False)

        self.store._meta_cache.clear()
        self.store._fetched_cache.clear()
        self.store._cover_meta_cache.clear()

        # 依次加载 lru-1, lru-2, lru-3，然后重新访问 lru-1 将其提升为最近使用，再加载 lru-4 应淘汰 lru-2
        for sid in ("lru-1", "lru-2", "lru-3"):
            self.assertIsNotNone(self.store.load_meta("jm", sid))
        self.assertIsNotNone(self.store.load_meta("jm", "lru-1"))
        self.assertIsNotNone(self.store.load_meta("jm", "lru-4"))
        self.assertEqual(list(self.store._meta_cache.keys()), [("jm", "lru-3"), ("jm", "lru-1"), ("jm", "lru-4")])

        # _fetched_cache 上限为 2
        for sid in ("lru-1", "lru-2", "lru-3"):
            self.assertIsNotNone(self.store.load_fetched("jm", sid))
        self.assertEqual(len(self.store._fetched_cache), 2)
        self.assertEqual(list(self.store._fetched_cache.keys()), [("jm", "lru-2"), ("jm", "lru-3")])

        # _cover_meta_cache 上限为 4
        for i in range(1, 6):
            self.assertIsNotNone(self.store.load_meta("jm", f"lru-{i}"))
        self.assertEqual(len(self.store._cover_meta_cache), 4)
        self.assertNotIn(("jm", "lru-1"), self.store._cover_meta_cache)
        self.assertIn(("jm", "lru-5"), self.store._cover_meta_cache)

    def test_page_locks_weakref_shared_while_held_and_reclaimed_when_idle(self) -> None:
        """验证 _page_locks 弱引用池：持锁期间多方共享同一把 RLock，空闲后自动回收不累积。"""
        import gc

        lock_a = self.store._lock_for_page("jm", "weak-1", 42)
        lock_b = self.store._lock_for_page("jm", "weak-1", 42)
        self.assertIs(lock_a, lock_b)
        self.assertIn(("jm", "weak-1", 42), self.store._page_locks)

        del lock_a, lock_b
        gc.collect()
        self.assertNotIn(("jm", "weak-1", 42), self.store._page_locks)

        with self.store._lock_for("jm", "weak-1"):
            self.assertIn(("jm", "weak-1"), self.store._page_locks)
        gc.collect()
        self.assertNotIn(("jm", "weak-1"), self.store._page_locks)

    def test_cover_file_lightweight_path_avoids_load_meta_and_enforces_guest_privacy(self) -> None:
        """验证封面快路径走轻量缓存/SQLite 索引，零 load_meta 调用且严守访客隐藏与删除失效语义。"""
        from fastapi import HTTPException
        from starlette.requests import Request

        import app.auth as auth_mod
        from app.routers import common as common_router
        from app.routers import media as media_router

        meta = ComicMeta(
            source="jm",
            source_id="cover-fast-1",
            display_id="JMcover1",
            title="Lightweight Cover",
            page_count=10,
            cover_count=2,
            cover_indices=[1, 5],
            hidden_from_guest=False,
            pages=[PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 11)],
        )
        fetched = FetchedComic(meta=meta, remote_pages=[])
        self.store.save_fetched(fetched, refresh=False)

        cover_path = self.store.cover_file_path("jm", "cover-fast-1", 1, 360, ext="webp")
        cover_path.parent.mkdir(parents=True, exist_ok=True)
        cover_path.write_bytes(create_sample_image(size=(360, 500)))

        # 清空所有内存缓存，模拟重启后首次书架滚动
        self.store._meta_cache.clear()
        self.store._cover_meta_cache.clear()
        self.store._fetched_cache.clear()

        req_guest = Request(
            {
                "type": "http",
                "method": "GET",
                "path": "/api/library/jm/cover-fast-1/covers/1/file.webp",
                "query_string": b"",
                "headers": [(b"accept", b"image/webp")],
            }
        )
        with (
            patch.object(media_router, "store", self.store),
            patch.object(common_router, "store", self.store),
            patch.object(
                self.store, "load_meta", side_effect=AssertionError("cover hot path must not parse album.json")
            ),
        ):
            resp = media_router.cover_file("jm", "cover-fast-1", 1, req_guest, ext="webp", w=360)
            self.assertEqual(resp.media_type, "image/webp")
            self.assertEqual(Path(resp.path), cover_path)
            self.assertEqual(len(self.store._meta_cache), 0)
            self.assertIn(("jm", "cover-fast-1"), self.store._cover_meta_cache)

            # 临时单本直达通行证请求非隐藏作品封面时必须携带 X-Paper-Room-Direct: 1（禁止 Workbox 持久化）
            req_direct = Request(
                {
                    "type": "http",
                    "method": "GET",
                    "path": "/api/library/jm/cover-fast-1/covers/1/file.webp",
                    "query_string": b"",
                    "headers": [(b"accept", b"image/webp")],
                }
            )
            req_direct.state.user_context = ("direct:jm:cover-fast-1", "临时单本读者", "guest")
            resp_direct = media_router.cover_file("jm", "cover-fast-1", 1, req_direct, ext="webp", w=360)
            self.assertTrue(resp_direct.headers.get("Cache-Control", "").startswith("private, "))
            self.assertEqual(resp_direct.headers.get("X-Paper-Room-Direct"), "1")
            self.assertIsNone(resp_direct.headers.get("X-Paper-Room-Hidden"))

            # 越界封面仍须返回 404（max_covers = len([1, 5]) = 2）
            with self.assertRaises(HTTPException) as oob_ctx:
                media_router.cover_file("jm", "cover-fast-1", 3, req_guest, ext="webp", w=360)
            self.assertEqual(oob_ctx.exception.status_code, 404)

        # 切换为对访客隐藏后，访客必须 404，馆长正常拿到 private 缓存头
        self.store.update_metadata("jm", "cover-fast-1", {"hidden_from_guest": True})
        self.store._meta_cache.clear()
        self.store._cover_meta_cache.clear()

        old_secret = auth_mod.AUTH_SECRET
        try:
            auth_mod.AUTH_SECRET = "cover-test-secret"
            req_guest_authed = Request(
                {
                    "type": "http",
                    "method": "GET",
                    "path": "/api/library/jm/cover-fast-1/covers/1/file.webp",
                    "query_string": b"",
                    "headers": [(b"accept", b"image/webp")],
                }
            )
            req_curator = Request(
                {
                    "type": "http",
                    "method": "GET",
                    "path": "/api/library/jm/cover-fast-1/covers/1/file.webp",
                    "query_string": b"",
                    "headers": [(b"accept", b"image/webp"), (b"authorization", b"Bearer cover-test-secret")],
                }
            )
            with (
                patch.object(media_router, "store", self.store),
                patch.object(common_router, "store", self.store),
                patch.object(
                    self.store, "load_meta", side_effect=AssertionError("must stay on lightweight cover path")
                ),
            ):
                with self.assertRaises(HTTPException) as hidden_ctx:
                    media_router.cover_file("jm", "cover-fast-1", 1, req_guest_authed, ext="webp", w=360)
                self.assertEqual(hidden_ctx.exception.status_code, 404)

                resp_priv = media_router.cover_file("jm", "cover-fast-1", 1, req_curator, ext="webp", w=360)
                self.assertEqual(resp_priv.headers.get("Cache-Control"), "private, no-store")
                self.assertEqual(resp_priv.headers.get("X-Paper-Room-Hidden"), "1")
                self.assertIsNone(resp_priv.headers.get("X-Paper-Room-Direct"))

                # 外部删掉 album.json 后，即使 _cover_meta_cache 热缓存存在也必须立刻失效返回 404
                self.store.album_path("jm", "cover-fast-1").unlink()
                with self.assertRaises(HTTPException) as deleted_ctx:
                    media_router.cover_file("jm", "cover-fast-1", 1, req_curator, ext="webp", w=360)
                self.assertEqual(deleted_ctx.exception.status_code, 404)
                self.assertNotIn(("jm", "cover-fast-1"), self.store._cover_meta_cache)
        finally:
            auth_mod.AUTH_SECRET = old_secret
            from app.db import purge_comic_db_records

            purge_comic_db_records("jm", "cover-fast-1")

    def test_find_page_and_copy_meta_updates_handle_contiguous_and_non_contiguous_pages(self) -> None:
        """验证 _find_page 与 _copy_meta_with_page_updates 同时兼容连续 1-based 与非连续页序号。"""
        from app.storage.utils import _find_page

        contiguous = [PageRecord(index=i, file=f"{i:05d}.webp", ext=".webp", cached=False) for i in range(1, 5)]
        self.assertIs(_find_page(contiguous, 3), contiguous[2])
        self.assertIsNone(_find_page(contiguous, 9))

        sparse = [
            PageRecord(index=2, file="00002.webp", ext=".webp", cached=False),
            PageRecord(index=5, file="00005.webp", ext=".webp", cached=False),
        ]
        self.assertIs(_find_page(sparse, 5), sparse[1])
        self.assertIsNone(_find_page(sparse, 1))

        base_meta = ComicMeta(
            source="jm",
            source_id="sparse-1",
            display_id="JMsparse",
            title="Sparse",
            page_count=2,
            pages=sparse,
        )
        updated = self.store._copy_meta_with_page_updates(
            base_meta,
            {(5, "00005.webp", ""): (True, 600, 900)},
        )
        self.assertIsNot(updated, base_meta)
        self.assertFalse(base_meta.pages[1].cached)
        self.assertTrue(updated.pages[1].cached)
        self.assertEqual((updated.pages[1].w, updated.pages[1].h), (600, 900))
        # 未变动页保持结构共享
        self.assertIs(updated.pages[0], base_meta.pages[0])

    def test_record_auto_checked_syncs_mtime_without_deep_copying_pages(self) -> None:
        """验证 record_auto_checked 浅拷贝推进快照并将新 mtime 同步给 record_comic_auto_checked。"""
        meta = ComicMeta(
            source="jm",
            source_id="auto-mtime-1",
            display_id="JMauto1",
            title="Auto Mtime Sync",
            page_count=2,
            pages=[
                PageRecord(index=1, file="00001.webp", ext=".webp", cached=True),
                PageRecord(index=2, file="00002.webp", ext=".webp", cached=True),
            ],
        )
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(FetchedComic(meta=meta, remote_pages=[]), refresh=False)
        before = self.store.load_meta("jm", "auto-mtime-1")
        assert before is not None

        with patch("app.db.record_comic_auto_checked") as rec_spy:
            self.store.record_auto_checked("jm", "auto-mtime-1", "2026-12-06T12:00:00+00:00")
            expected_mtime = self.store.album_path("jm", "auto-mtime-1").stat().st_mtime
            rec_spy.assert_called_once_with("jm", "auto-mtime-1", "2026-12-06T12:00:00+00:00", mtime=expected_mtime)

        after = self.store.load_meta("jm", "auto-mtime-1")
        assert after is not None
        self.assertEqual(after.last_auto_checked_at, "2026-12-06T12:00:00+00:00")
        self.assertIs(after.pages[0], before.pages[0])

    def test_read_image_size_respects_png_post_idat_exif_orientation(self) -> None:
        """Verify Pillow-backed read_image_size honors PNG eXIf chunks placed after IDAT (W3C PNG spec)."""
        import io
        import struct
        import zlib

        from PIL import Image

        buf = io.BytesIO()
        Image.new("RGB", (100, 200), (255, 0, 0)).save(buf, format="PNG")
        raw_png = buf.getvalue()

        exif = Image.Exif()
        exif[274] = 6  # Rotate 90 CW -> display dimensions become (200, 100)
        exif_payload = exif.tobytes()
        if exif_payload.startswith(b"Exif\x00\x00"):
            exif_payload = exif_payload[6:]
        exif_chunk = (
            struct.pack(">I", len(exif_payload))
            + b"eXIf"
            + exif_payload
            + struct.pack(">I", zlib.crc32(b"eXIf" + exif_payload) & 0xFFFFFFFF)
        )
        # Splice eXIf directly before trailing 12-byte IEND chunk (guaranteed after IDAT)
        png_with_post_idat_exif = raw_png[:-12] + exif_chunk + raw_png[-12:]
        self.assertEqual(read_image_size(png_with_post_idat_exif), (200, 100))

    def test_detail_returns_isolated_copy_of_cached_meta(self) -> None:
        """Verify store.compact_detail() isolates callers from _meta_cache so caller mutations cannot poison cache."""
        cached_meta = self.store.load_meta("jm", "12345")
        assert cached_meta is not None
        detail = self.store.compact_detail(cached_meta)
        self.assertIsNot(detail.meta, cached_meta)
        detail.meta.favorite = True
        detail.meta.tags.append("mutated-by-caller")
        reloaded = self.store.load_meta("jm", "12345")
        assert reloaded is not None
        self.assertFalse(reloaded.favorite)
        self.assertNotIn("mutated-by-caller", reloaded.tags)

    def test_resolve_project_root_and_path_allowlist_rejects_filesystem_root(self) -> None:
        """Verify server-path allowlist requires explicit COMIC_SHELF_ALLOWED_DIRS and always rejects '/'."""
        from app.config import DATA_DIR, LIBRARY_DIR, TMP_DIR
        from app.storage import utils as storage_utils

        with patch.dict(os.environ, {"COMIC_SHELF_ALLOWED_DIRS": ""}):
            storage_utils._cached_allowed_bases.cache_clear()
            self.assertFalse(storage_utils._is_path_allowed(Path("/etc/passwd")))
            self.assertFalse(storage_utils._is_path_allowed(Path.cwd()))
            self.assertFalse(storage_utils._is_path_allowed(DATA_DIR))
            self.assertFalse(storage_utils._is_path_allowed(LIBRARY_DIR))
            self.assertFalse(storage_utils._is_path_allowed(TMP_DIR))

        # Even if COMIC_SHELF_ALLOWED_DIRS points to "/", filesystem root must never be admitted.
        with patch.dict(os.environ, {"COMIC_SHELF_ALLOWED_DIRS": "/"}):
            storage_utils._cached_allowed_bases.cache_clear()
            self.assertFalse(storage_utils._is_path_allowed(Path("/etc/passwd")))

        with patch.dict(os.environ, {"COMIC_SHELF_ALLOWED_DIRS": str(self.store.root)}):
            storage_utils._cached_allowed_bases.cache_clear()
            self.assertTrue(storage_utils._is_path_allowed(self.path))
            self.assertFalse(storage_utils._is_path_allowed(Path("/etc/passwd")))
        storage_utils._cached_allowed_bases.cache_clear()

    def test_scan_nonempty_filenames_skips_dotfiles_and_vanishing_entries(self) -> None:
        """Concurrent .tmp removal or per-entry FileNotFoundError must not wipe sibling valid filenames."""

        class _FakeEntry:
            def __init__(self, name: str, *, is_file: bool = True, size: int = 10, raise_stat: bool = False) -> None:
                self.name = name
                self._is_file = is_file
                self._size = size
                self._raise_stat = raise_stat

            def is_file(self) -> bool:
                return self._is_file

            def stat(self):
                if self._raise_stat:
                    raise FileNotFoundError(self.name)
                return type("St", (), {"st_size": self._size})()

        class _FakeScandir:
            def __init__(self, entries: list[_FakeEntry]) -> None:
                self._entries = entries

            def __iter__(self):
                return iter(self._entries)

            def __enter__(self):
                return self

            def __exit__(self, *_args) -> None:
                return None

        fake_entries = [
            _FakeEntry(".00001.webp.tmp.1", raise_stat=True),
            _FakeEntry("00001.webp", size=128),
            _FakeEntry("00002.webp", raise_stat=True),
            _FakeEntry("00003.webp", size=0),
            _FakeEntry("00004.webp", size=256),
            _FakeEntry("subdir", is_file=False, size=4096),
        ]
        with patch("app.storage.media.os.scandir", return_value=_FakeScandir(fake_entries)):
            result = self.store._scan_nonempty_filenames(Path("/fake/dir"))
        self.assertEqual(result, {"00001.webp", "00004.webp"})

    def test_load_fetched_null_decode_version_migrates_and_corrupt_remote_preserved(self) -> None:
        """Verify decode_version=null migrates v1 JM pages, while corrupt/missing remote.json is never overwritten."""
        # (a) decode_version: null properly triggers v1 -> v2 JM migration and preserves remote_pages
        meta = self._write_pages()
        page_file = self.store.page_path(meta, 1)
        page_file.write_bytes(b"scrambled-v1-bytes")
        remote_path = self.store.remote_path("jm", "12345")
        rp = RemotePage(
            index=1,
            url="https://cdn.example.com/media/photos/12345/00001.webp",
            file="00001.webp",
            ext=".webp",
            chapter="c1",
            scramble_id="220980",
        )
        remote_path.write_text(
            json.dumps({"decode_version": None, "remote_pages": [rp.model_dump()]}),
            encoding="utf-8",
        )
        self.store._meta_cache.clear()
        self.store._fetched_cache.clear()

        mock_img = MagicMock()
        decoded_calls: list[int] = []

        def fake_decode_and_save(num: int, _src: object, save_path: str) -> None:
            decoded_calls.append(num)
            Path(save_path).write_bytes(b"decoded-v2-bytes")

        with (
            patch("jmcomic.JmImageTool.get_num_by_url", return_value=6),
            patch("jmcomic.JmImageTool.open_image", return_value=mock_img),
            patch("jmcomic.JmImageTool.decode_and_save", side_effect=fake_decode_and_save),
            patch("app.db.upsert_comic_index"),
        ):
            loaded = self.store.load_fetched("jm", "12345")
        assert loaded is not None
        self.assertEqual(decoded_calls, [6])
        self.assertEqual(page_file.read_bytes(), b"decoded-v2-bytes")
        migrated_json = json.loads(remote_path.read_text(encoding="utf-8"))
        self.assertEqual(migrated_json["decode_version"], 2)
        self.assertEqual(len(migrated_json["remote_pages"]), 1)

        # (b) Corrupt remote.json must NOT be overwritten and covers_dir must NOT be deleted
        corrupt_bytes = b'{"decode_version": 1, "remote_pages": [BROKEN'
        remote_path.write_bytes(corrupt_bytes)
        covers_dir = self.store.covers_dir("jm", "12345")
        covers_dir.mkdir(parents=True, exist_ok=True)
        cover_file = covers_dir / "001.webp"
        cover_file.write_bytes(b"keep-cover")
        self.store._fetched_cache.clear()

        loaded_corrupt = self.store.load_fetched("jm", "12345")
        assert loaded_corrupt is not None
        self.assertEqual(loaded_corrupt.remote_pages, [])
        self.assertEqual(remote_path.read_bytes(), corrupt_bytes)
        self.assertTrue(cover_file.exists())

        # (c) Missing remote.json must NOT trigger v2 migration or delete covers_dir
        remote_path.unlink()
        self.store._fetched_cache.clear()
        loaded_missing = self.store.load_fetched("jm", "12345")
        assert loaded_missing is not None
        self.assertFalse(remote_path.exists())
        self.assertTrue(cover_file.exists())

    def test_batch_persist_exit_flush_failure_invalidates_optimistic_meta_cache(self) -> None:
        """If exit batch flush fails persistently, _meta_cache must be invalidated so reads reload disk truth."""
        fetched = self._write_remote_comic()
        warm = self.store.load_meta("jm", "12345")
        assert warm is not None
        self.assertFalse(warm.pages[0].cached)

        with patch("app.storage.media._write_json_atomic", side_effect=OSError("disk full")):
            with self.store._batch_persist_context("jm", "12345"):
                self.store.update_page_cached(fetched.meta.model_copy(deep=True), 1, True, dims=(200, 300))
                # Optimistic in-memory update is visible while batch context is active
                mid = self.store.load_meta("jm", "12345")
                assert mid is not None
                self.assertTrue(mid.pages[0].cached)

        # After failed exit flush, stale optimistic entry must be evicted from caches
        self.assertNotIn(("jm", "12345"), self.store._meta_cache)
        self.assertNotIn(("jm", "12345"), self.store._cover_meta_cache)
        reloaded = self.store.load_meta("jm", "12345")
        assert reloaded is not None
        self.assertFalse(reloaded.pages[0].cached)

    def test_delete_chapter_reindexes_thumbs_before_committing_cache_and_isolates_meta(self) -> None:
        """delete_chapter must reindex thumbnails before publishing _meta_cache, and never alias cached meta."""
        self._persist_rebuilt_chapters()
        events: list[str] = []
        orig_reindex = self.store._reindex_chapter_thumbs
        orig_commit = self.store._commit_written_meta

        def spy_reindex(*args, **kwargs):
            events.append("reindex")
            return orig_reindex(*args, **kwargs)

        def spy_commit(*args, **kwargs):
            events.append("commit")
            return orig_commit(*args, **kwargs)

        before_rename = self.store.load_meta("jm", "12345")
        assert before_rename is not None
        with patch("app.db.upsert_comic_index"):
            renamed = self.store.update_chapter_title("jm", "12345", "c1", "新标题")
        renamed.tags.append("caller-tag")
        renamed.pages[0].cached = True
        self.assertNotIn("caller-tag", before_rename.tags)
        self.assertFalse(before_rename.pages[0].cached)
        cached_after_rename = self.store.load_meta("jm", "12345")
        assert cached_after_rename is not None
        self.assertNotIn("caller-tag", cached_after_rename.tags)

        with (
            patch.object(self.store, "_reindex_chapter_thumbs", side_effect=spy_reindex),
            patch.object(self.store, "_commit_written_meta", side_effect=spy_commit),
            patch("app.db.upsert_comic_index"),
        ):
            after_del = self.store.delete_chapter("jm", "12345", "c1")
        self.assertEqual(events, ["reindex", "commit"])
        after_del.tags.append("deleted-caller-tag")
        cached_after_del = self.store.load_meta("jm", "12345")
        assert cached_after_del is not None
        self.assertNotIn("deleted-caller-tag", cached_after_del.tags)

    def test_save_fetched_refresh_custom_pages_does_not_mutate_cached_meta(self) -> None:
        """save_fetched(refresh=True) on custom_pages comic must copy existing.pages instead of mutating cache."""
        fetched = self._write_remote_comic()
        fetched.meta.custom_pages = True
        fetched.meta.pages[0].cached = True
        with patch("app.db.upsert_comic_index"):
            self.store.save_fetched(fetched, refresh=False)

        cached_before = self.store.load_meta("jm", "12345")
        assert cached_before is not None
        self.assertTrue(cached_before.pages[0].cached)
        # Ensure page file does not exist on disk so refresh sets page.cached = False on the new copy
        self.store.page_path(cached_before, 1).unlink(missing_ok=True)

        incoming = fetched.model_copy(deep=True)
        with patch("app.storage.base._write_json_atomic", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.save_fetched(incoming, refresh=True)
        # Prior shared _meta_cache snapshot must never have been mutated in place
        self.assertTrue(cached_before.pages[0].cached)

    def test_run_windowed_pool_cancels_queued_futures_on_abort_and_exception(self) -> None:
        """Multi-worker _run_windowed_pool cancels queued work promptly on abort and on worker exceptions."""
        from app.storage.prefetch import _run_windowed_pool

        # (a) Cancellation: 2 workers running items 1 & 2; abort triggers while items 3 & 4 are queued
        started_ev = threading.Event()
        release_ev = threading.Event()
        aborted_flag = threading.Event()
        seen: list[int] = []
        seen_lock = threading.Lock()

        def abort_worker(idx: int) -> None:
            with seen_lock:
                seen.append(idx)
                if len(seen) >= 2:
                    aborted_flag.set()
                    started_ev.set()
            release_ev.wait(timeout=2.0)

        def trigger_release() -> None:
            started_ev.wait(timeout=2.0)
            time.sleep(0.05)
            release_ev.set()

        t = threading.Thread(target=trigger_release)
        t.start()
        try:
            was_aborted = _run_windowed_pool(list(range(1, 15)), abort_worker, aborted_flag.is_set, max_workers=2)
        finally:
            release_ev.set()
            t.join(timeout=2.0)

        self.assertTrue(was_aborted)
        self.assertLess(len(seen), 14)

        # (b) Exception: worker failure cancels remaining queued futures and propagates the error
        boom_started = threading.Event()
        boom_release = threading.Event()
        ran_after_boom: list[int] = []

        def failing_worker(idx: int) -> None:
            ran_after_boom.append(idx)
            if idx == 1:
                boom_started.set()
                raise RuntimeError("page-1-boom")
            boom_release.wait(timeout=1.0)

        def release_soon() -> None:
            boom_started.wait(timeout=2.0)
            time.sleep(0.05)
            boom_release.set()

        t2 = threading.Thread(target=release_soon)
        t2.start()
        try:
            with self.assertRaisesRegex(RuntimeError, "page-1-boom"):
                _run_windowed_pool(list(range(1, 15)), failing_worker, lambda: False, max_workers=2)
        finally:
            boom_release.set()
            t2.join(timeout=2.0)

        self.assertLess(len(ran_after_boom), 14)

    def test_list_dir_entries_skips_symlink_loops_and_copymanga_and_registry_guards(self) -> None:
        """Verify local directory scanning survives ELOOP symlinks, CopyManga rejects port 0/userinfo, and registry shutdown isolates errors."""
        from app.providers import registry as prov_registry
        from app.providers.copymanga import _validate_download_url
        from app.storage.local import _list_dir_images, _list_dir_pdfs, _list_dir_subdirs

        scan_root = self.store.root / "scan_loop_test"
        scan_root.mkdir(parents=True, exist_ok=True)
        valid_img = scan_root / "01.jpg"
        valid_img.write_bytes(create_sample_image(size=(10, 10)))
        valid_pdf = scan_root / "book.pdf"
        valid_pdf.write_bytes(b"%PDF-1.4")
        valid_sub = scan_root / "ch1"
        valid_sub.mkdir()

        # Self-referencing symlink loops trigger ELOOP on stat()/resolve()
        (scan_root / "loop.jpg").symlink_to(scan_root / "loop.jpg")
        (scan_root / "loop.pdf").symlink_to(scan_root / "loop.pdf")
        (scan_root / "loop_dir").symlink_to(scan_root / "loop_dir")

        with patch.dict(os.environ, {"COMIC_SHELF_ALLOWED_DIRS": str(scan_root)}):
            self.assertEqual(_list_dir_images(scan_root), [valid_img])
            self.assertEqual(_list_dir_pdfs(scan_root), [valid_pdf])
            self.assertEqual(_list_dir_subdirs(scan_root), [valid_sub])

        # CopyManga _validate_download_url rejects port 0 and embedded credentials
        _validate_download_url("https://hi77-overseas.mangafunb.fun/comic/1.jpg")
        for bad_url in (
            "https://hi77-overseas.mangafunb.fun:0/comic/1.jpg",
            "https://user:pass@hi77-overseas.mangafunb.fun/comic/1.jpg",
            "https://@hi77-overseas.mangafunb.fun/comic/1.jpg",
        ):
            with self.assertRaises(ValueError):
                _validate_download_url(bad_url)

        # registry.shutdown_providers continues shutting down remaining providers when one raises
        p1, p2 = MagicMock(), MagicMock()
        p1.shutdown.side_effect = RuntimeError("p1 shutdown boom")
        with patch.dict(prov_registry.PROVIDERS, {"a": p1, "b": p2}, clear=True):
            prov_registry.shutdown_providers()
        p1.shutdown.assert_called_once()
        p2.shutdown.assert_called_once()

    def test_update_comic_groups_commits_cache_after_thumb_cleanup_and_finally_safety(self) -> None:
        """update_comic_groups must reindex/unlink under lock before committing cache; delete_chapter commits even if cleanup raises."""
        from app.models import Chapter, UpdateGroupsRequest
        from app.routers import chapters as chapters_router

        self._persist_rebuilt_chapters()
        existing_bundle = self.store.load_fetched("jm", "12345")
        assert existing_bundle is not None

        # Simulate removing chapter c1 so c2 shifts from start=3 to start=1
        c2_pages = [
            PageRecord(index=1, file="00001.webp", ext=".webp", cached=True, chapter="c2"),
            PageRecord(index=2, file="00002.webp", ext=".webp", cached=True, chapter="c2"),
        ]
        c2_remote = [
            RemotePage(index=1, url="https://example.com/2-1.webp", file="00001.webp", ext=".webp", chapter="c2"),
            RemotePage(index=2, url="https://example.com/2-2.webp", file="00002.webp", ext=".webp", chapter="c2"),
        ]
        new_meta = existing_bundle.meta.model_copy(
            update={
                "chapters": [Chapter(id="c2", index=1, title="第 2 话", page_count=2, start=1)],
                "pages": c2_pages,
                "page_count": 2,
            },
            deep=True,
        )
        new_fetched = FetchedComic(meta=new_meta, remote_pages=c2_remote)

        fake_provider = MagicMock()
        fake_provider.supports_groups = True
        fake_provider.fetch.return_value = new_fetched

        order: list[str] = []
        orig_reindex = self.store._reindex_chapter_thumbs
        orig_unlink = self.store._unlink_chapter_cover_variants
        orig_commit = self.store._commit_written_meta

        def spy_reindex(*args, **kwargs):
            order.append("reindex")
            return orig_reindex(*args, **kwargs)

        def spy_unlink(*args, **kwargs):
            order.append("unlink")
            return orig_unlink(*args, **kwargs)

        def spy_commit(*args, **kwargs):
            order.append("commit")
            return orig_commit(*args, **kwargs)

        req = MagicMock()
        req.state = type("S", (), {"user_context": ("curator", "馆长", "admin")})()

        with (
            patch.object(chapters_router, "store", self.store),
            patch.object(chapters_router, "get_provider", return_value=fake_provider),
            patch.object(chapters_router, "cancel_job"),
            patch.object(chapters_router, "sync_comic_dialogues"),
            patch.object(chapters_router, "broadcast_event"),
            patch.object(self.store, "_reindex_chapter_thumbs", side_effect=spy_reindex),
            patch.object(self.store, "_unlink_chapter_cover_variants", side_effect=spy_unlink),
            patch.object(self.store, "_commit_written_meta", side_effect=spy_commit),
            patch("app.db.upsert_comic_index"),
            patch("app.routers.common.is_user_favorite", return_value=False),
        ):
            chapters_router.update_comic_groups("jm", "12345", UpdateGroupsRequest(selected_groups=["default"]), req)

        self.assertEqual(order, ["reindex", "unlink", "commit"])

        # delete_chapter must still commit metadata/index in finally even if _reindex_chapter_thumbs raises
        self._persist_rebuilt_chapters()
        commit_called = False

        def spy_commit_after_err(*args, **kwargs):
            nonlocal commit_called
            commit_called = True
            return orig_commit(*args, **kwargs)

        with (
            patch.object(self.store, "_reindex_chapter_thumbs", side_effect=OSError("reindex boom")),
            patch.object(self.store, "_commit_written_meta", side_effect=spy_commit_after_err),
            patch("app.db.upsert_comic_index"),
        ):
            with self.assertRaisesRegex(OSError, "reindex boom"):
                self.store.delete_chapter("jm", "12345", "c1")
        self.assertTrue(commit_called)

    def test_replace_single_chapter_unlinks_stale_covers_before_regeneration(self) -> None:
        """Single-chapter replace_pages must unlink old chapter & comic covers so regeneration refreshes image bytes."""
        self._persist_rebuilt_chapters()
        meta = self.store.load_meta("jm", "12345")
        assert meta is not None
        chap1 = meta.chapters[0]

        # Pre-seed stale chapter & primary covers with solid red bytes
        red_bytes = create_sample_image(size=(64, 64), color=(220, 20, 20))
        chap_cover = self.store.chapter_cover_path(meta, chap1, ext="webp")
        chap_cover.parent.mkdir(parents=True, exist_ok=True)
        chap_cover.write_bytes(red_bytes)
        primary_cover = self.store.cover_path(meta, 1, ext="webp")
        primary_cover.parent.mkdir(parents=True, exist_ok=True)
        primary_cover.write_bytes(red_bytes)

        # Replace chapter c1 with a green image
        green_bytes = create_sample_image(size=(64, 64), color=(20, 200, 40))
        with patch("app.db.upsert_comic_index"):
            self.store.replace_pages(
                source="jm",
                source_id="12345",
                files=[("001.png", green_bytes)],
                target_chapter="c1",
            )

        self.assertNotEqual(chap_cover.read_bytes(), red_bytes)
        self.assertNotEqual(primary_cover.read_bytes(), red_bytes)


if __name__ == "__main__":
    unittest.main()
