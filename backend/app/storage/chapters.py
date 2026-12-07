"""Chapter mixin managing multi-chapter directory migrations, title editing, and deletion."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from ..models import ComicMeta, PageRecord, RemotePage
from .utils import CURRENT_DECODE_VERSION, _next_monotonic_timestamp, _write_json_atomic

logger = logging.getLogger(__name__)


class ComicStoreChapterMixin:
    """Provides chapter organization, directory migration, and title editing operations."""

    def _migrate_flat_to_chapter(self: Any, meta: ComicMeta, first_chapter_id: str) -> list[tuple[Path, Path]]:
        """Move legacy flat pages and thumbnails into a chapter directory.

        Returns (original, destination) pairs so the caller can undo the moves
        if metadata persistence fails. A failed move rolls back this migration.
        """
        safe_chap = self._safe(first_chapter_id)
        moved: list[tuple[Path, Path]] = []
        created_dirs: list[Path] = []
        try:
            for directory in (
                self.pages_dir(meta.source, meta.source_id),
                self.thumbs_dir(meta.source, meta.source_id),
            ):
                if not directory.exists():
                    continue
                target_dir = directory / safe_chap
                existed = target_dir.exists()
                target_dir.mkdir(parents=True, exist_ok=True)
                if not existed:
                    created_dirs.append(target_dir)
                for item in list(directory.iterdir()):
                    if item.is_file():
                        destination = target_dir / item.name
                        if not destination.exists():
                            item.rename(destination)
                            moved.append((item, destination))
        except OSError:
            for original, destination in reversed(moved):
                destination.replace(original)
            for created in reversed(created_dirs):
                try:
                    created.rmdir()
                except OSError:
                    pass
            raise
        return moved

    def update_chapter_title(self: Any, source: str, source_id: str, chapter_id: str, new_title: str) -> ComicMeta:
        with self._lock_for(source, source_id):
            meta = self.load_meta(source, source_id)
            if meta is None:
                raise HTTPException(status_code=404, detail="本子还没有导入本地书库")

            chapter = next((c for c in meta.chapters if c.id == chapter_id), None)
            if chapter is None:
                raise HTTPException(status_code=404, detail=f"未找到章节：{chapter_id}")

            meta = meta.model_copy(deep=True)
            chapter = next(c for c in meta.chapters if c.id == chapter_id)
            chapter.title = new_title.strip() or f"第 {chapter.index} 话"
            if source != "local":
                meta.custom_pages = True
            meta.updated_at = _next_monotonic_timestamp(meta.updated_at)
            _write_json_atomic(self.album_path(source, source_id), meta.model_dump())
            self._commit_written_meta(meta, keep_fetched=True)
            return meta

    def delete_chapter(self: Any, source: str, source_id: str, chapter_id: str) -> ComicMeta:
        with self._lock_for(source, source_id):
            fetched = self.load_fetched(source, source_id)
            if fetched is None:
                raise HTTPException(status_code=404, detail="本子还没有导入本地书库")

            chapter = next((c for c in fetched.meta.chapters if c.id == chapter_id), None)
            if chapter is None:
                raise HTTPException(status_code=404, detail=f"未找到章节：{chapter_id}")

            safe_cid = self._safe(chapter_id)
            chap_dir = self.pages_dir(source, source_id) / safe_cid
            thumb_dir = self.thumbs_dir(source, source_id) / safe_cid
            old_pages = [p.model_copy() for p in fetched.meta.pages]

            remaining_chapters = [c.model_copy() for c in fetched.meta.chapters if c.id != chapter_id]
            pages_by_chap: dict[str, list[PageRecord]] = {}
            remaining_pages: list[PageRecord] = []
            for p in fetched.meta.pages:
                if p.chapter == chapter_id:
                    continue
                p_copy = p.model_copy()
                remaining_pages.append(p_copy)
                pages_by_chap.setdefault(p_copy.chapter, []).append(p_copy)

            reindexed_pages: list[PageRecord] = []
            global_idx = 1

            for c_idx, ch in enumerate(remaining_chapters, start=1):
                ch.index = c_idx
                ch.start = global_idx
                ch_pages = pages_by_chap.get(ch.id, [])
                ch.page_count = len(ch_pages)
                for p in ch_pages:
                    p.index = global_idx
                    reindexed_pages.append(p)
                    global_idx += 1

            if not remaining_chapters:
                for p in remaining_pages:
                    p.index = global_idx
                    p.chapter = ""
                    reindexed_pages.append(p)
                    global_idx += 1

            pos_by_key: dict[tuple[str, str], int] = {(p.chapter, p.file): p.index for p in reindexed_pages}
            reindexed_remote: list[RemotePage] = []
            for rp in fetched.remote_pages:
                if rp.chapter == chapter_id:
                    continue
                target_chap = "" if not remaining_chapters else rp.chapter
                new_idx = pos_by_key.get((target_chap, rp.file))
                if new_idx is not None:
                    rp_copy = rp.model_copy(update={"index": new_idx, "chapter": target_chap})
                    reindexed_remote.append(rp_copy)

            meta = fetched.meta.model_copy(
                update={
                    "chapters": remaining_chapters,
                    "pages": reindexed_pages,
                    "page_count": len(reindexed_pages),
                    "custom_pages": True,
                    "updated_at": _next_monotonic_timestamp(fetched.meta.updated_at),
                },
                deep=True,
            )

            album_path = self.album_path(source, source_id)
            remote_path = self.remote_path(source, source_id)
            backup_dir = self._begin_metadata_backup(album_path, remote_path)
            try:
                _write_json_atomic(album_path, meta.model_dump())
                _write_json_atomic(
                    remote_path,
                    {
                        "decode_version": CURRENT_DECODE_VERSION,
                        "remote_pages": [p.model_dump() for p in reindexed_remote],
                    },
                )
                self._finish_metadata_backup(backup_dir)
            except Exception:
                self._rollback_metadata_backup(backup_dir, (remote_path, album_path), source, source_id)
                raise
            try:
                if chap_dir.exists():
                    shutil.rmtree(chap_dir, ignore_errors=True)
                if thumb_dir.exists():
                    shutil.rmtree(thumb_dir, ignore_errors=True)
                self._reindex_chapter_thumbs(
                    source,
                    source_id,
                    old_pages,
                    reindexed_pages,
                    skipped_chapters={chapter_id},
                )
                self._unlink_chapter_cover_variants(meta, chapter)
            finally:
                self._commit_written_meta(meta, remote_pages=reindexed_remote)
            return meta
