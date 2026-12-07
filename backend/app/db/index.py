from __future__ import annotations

import json
import logging
import sqlite3
import threading
import time
from datetime import UTC, datetime
from typing import Any

from ..config import LIBRARY_DIR
from ..formatting import is_comic_completed, normalize_title
from ..storage.utils import _write_json_atomic
from ..zh_conv import expand_search_variants, to_simplified
from .connection import _escape_like, get_db
from .dialogues import delete_comic_dialogues

logger = logging.getLogger(__name__)

# ----------------------------------------------------------------------
# 书架全貌聚合统计（Facets）进程级内存缓存
# ----------------------------------------------------------------------
_facets_cache: dict[tuple[bool, str | None], tuple[float, dict[str, Any]]] = {}
_facets_cache_lock = threading.Lock()
_facets_compute_lock = threading.Lock()
_last_facets_invalidated_at: float = 0.0


def _parse_json_str_list(raw: str | None) -> list[str]:
    if not raw or raw == "[]":
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x) for x in parsed if x is not None and str(x)]
    except Exception:
        pass
    return []


def _json_list_to_search_text(raw: str | None) -> str:
    items = _parse_json_str_list(raw)
    if not items:
        return ""
    return to_simplified("\n".join(items))


def _sync_comic_search_and_tags(
    conn: sqlite3.Connection,
    rowid: int,
    source: str,
    source_id: str,
    item: dict[str, Any],
    *,
    old_tags: set[str] | None = None,
    is_update: bool = False,
) -> None:
    """事务内增量同步 comic_tags 归一化表与 comics_search_fts 全文索引。"""
    new_tags = set(_parse_json_str_list(item.get("tags_json")))
    if old_tags is None:
        conn.execute("DELETE FROM comic_tags WHERE source = ? AND source_id = ?", (source, source_id))
        if new_tags:
            conn.executemany(
                "INSERT OR IGNORE INTO comic_tags (tag, source, source_id) VALUES (?, ?, ?)",
                ((t, source, source_id) for t in new_tags),
            )
    elif new_tags != old_tags:
        removed = old_tags - new_tags
        added = new_tags - old_tags
        if removed:
            conn.executemany(
                "DELETE FROM comic_tags WHERE tag = ? AND source = ? AND source_id = ?",
                ((t, source, source_id) for t in removed),
            )
        if added:
            conn.executemany(
                "INSERT OR IGNORE INTO comic_tags (tag, source, source_id) VALUES (?, ?, ?)",
                ((t, source, source_id) for t in added),
            )

    title_s = to_simplified(str(item.get("title") or ""))
    display_s = to_simplified(str(item.get("display_id") or ""))
    sid_s = to_simplified(source_id)
    authors_s = _json_list_to_search_text(item.get("authors_json"))
    works_s = _json_list_to_search_text(item.get("works_json"))
    actors_s = _json_list_to_search_text(item.get("actors_json"))
    tags_s = to_simplified("\n".join(new_tags)) if new_tags else ""
    chaps_s = _json_list_to_search_text(item.get("chapter_titles_json"))

    if is_update:
        conn.execute("DELETE FROM comics_search_fts WHERE rowid = ?", (rowid,))
    conn.execute(
        """
        INSERT INTO comics_search_fts (
            rowid, title, display_id, source_id_idx, authors, works, actors, tags, chapter_titles
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (rowid, title_s, display_s, sid_s, authors_s, works_s, actors_s, tags_s, chaps_s),
    )


def rebuild_comics_search_and_tags(conn: sqlite3.Connection) -> None:
    """全量基于 comics_index 重建 comic_tags 与 comics_search_fts（冷升级迁移时调用一次）。"""
    conn.execute("DELETE FROM comic_tags")
    conn.execute("DELETE FROM comics_search_fts")
    rows = conn.execute(
        """
        SELECT rowid, source, source_id, display_id, title,
               authors_json, works_json, actors_json, tags_json, chapter_titles_json
        FROM comics_index
        """
    ).fetchall()
    if not rows:
        return
    tag_rows: list[tuple[str, str, str]] = []
    fts_rows: list[tuple[int, str, str, str, str, str, str, str, str]] = []
    for r in rows:
        rid = int(r["rowid"])
        source = str(r["source"])
        source_id = str(r["source_id"])
        tags = set(_parse_json_str_list(r["tags_json"]))
        for t in tags:
            tag_rows.append((t, source, source_id))
        title_s = to_simplified(str(r["title"] or ""))
        display_s = to_simplified(str(r["display_id"] or ""))
        sid_s = to_simplified(source_id)
        authors_s = _json_list_to_search_text(r["authors_json"])
        works_s = _json_list_to_search_text(r["works_json"])
        actors_s = _json_list_to_search_text(r["actors_json"])
        tags_s = to_simplified("\n".join(tags)) if tags else ""
        chaps_s = _json_list_to_search_text(r["chapter_titles_json"])
        fts_rows.append((rid, title_s, display_s, sid_s, authors_s, works_s, actors_s, tags_s, chaps_s))
    if tag_rows:
        conn.executemany("INSERT OR IGNORE INTO comic_tags (tag, source, source_id) VALUES (?, ?, ?)", tag_rows)
    conn.executemany(
        """
        INSERT INTO comics_search_fts (
            rowid, title, display_id, source_id_idx, authors, works, actors, tags, chapter_titles
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        fts_rows,
    )


def invalidate_facets_cache(force: bool = False) -> None:
    """使书架全貌聚合统计（Facets）缓存失效。

    Args:
        force: 若为 True，立即清空字典（用于单测隔离或显式重置）。
    """
    global _last_facets_invalidated_at
    with _facets_cache_lock:
        _last_facets_invalidated_at = time.monotonic()
        if force:
            _facets_cache.clear()


def rebuild_facets_snapshot(conn: sqlite3.Connection) -> None:
    """全量基于 comics_index 重建增量分面快照表 (library_stats_snapshot 与 library_tag_counts)。"""
    now_ts = time.time()
    conn.execute("DELETE FROM library_stats_snapshot")
    conn.execute("DELETE FROM library_tag_counts")

    # 确保归一化标签表与全文表与 comics_index 一致（应对外部批量 SQL 灌库或冷升级）
    comics_cnt = int(conn.execute("SELECT COUNT(*) FROM comics_index").fetchone()[0])
    fts_cnt = int(conn.execute("SELECT COUNT(*) FROM comics_search_fts_docsize").fetchone()[0])
    if fts_cnt != comics_cnt:
        rebuild_comics_search_and_tags(conn)

    # 1. 馆长全库与分源统计（单次 GROUP BY 扫描替代 4 次独立全表扫描）
    rows = conn.execute(
        """
        SELECT source,
               COUNT(*) AS cnt_all,
               COALESCE(SUM(page_count), 0) AS pages_all,
               COALESCE(SUM(cached_pages), 0) AS cached_all,
               SUM(CASE WHEN hidden_from_guest = 0 THEN 1 ELSE 0 END) AS cnt_guest,
               COALESCE(SUM(CASE WHEN hidden_from_guest = 0 THEN page_count ELSE 0 END), 0) AS pages_guest,
               COALESCE(SUM(CASE WHEN hidden_from_guest = 0 THEN cached_pages ELSE 0 END), 0) AS cached_guest
        FROM comics_index
        GROUP BY source
        """
    ).fetchall()

    admin_books = admin_pages = admin_cached = 0
    guest_books = guest_pages = guest_cached = 0
    snap_rows: list[tuple[str, int, int, int, float]] = []
    for r in rows:
        src = str(r["source"])
        ab, ap, ac = int(r["cnt_all"] or 0), int(r["pages_all"] or 0), int(r["cached_all"] or 0)
        gb, gp, gc = int(r["cnt_guest"] or 0), int(r["pages_guest"] or 0), int(r["cached_guest"] or 0)
        admin_books += ab
        admin_pages += ap
        admin_cached += ac
        guest_books += gb
        guest_pages += gp
        guest_cached += gc
        snap_rows.append((f"admin:{src}", ab, ap, ac, now_ts))
        if gb > 0:
            snap_rows.append((f"guest:{src}", gb, gp, gc, now_ts))
    snap_rows.append(("admin:all", admin_books, admin_pages, admin_cached, now_ts))
    snap_rows.append(("guest:all", guest_books, guest_pages, guest_cached, now_ts))
    conn.executemany(
        "INSERT INTO library_stats_snapshot (scope, total_books, total_pages, cached_pages, updated_at) "
        "VALUES (?, ?, ?, ?, ?)",
        snap_rows,
    )

    # 2. 标签统计：单次扫描 comic_tags 聚合，消除 4 轮重复扫表与 json_each 全量解析
    tag_agg = conn.execute(
        """
        SELECT ct.source, ct.tag,
               COUNT(*) AS cnt_all,
               SUM(CASE WHEN ci.hidden_from_guest = 0 THEN 1 ELSE 0 END) AS cnt_guest
        FROM comic_tags ct
        JOIN comics_index ci ON ci.source = ct.source AND ci.source_id = ct.source_id
        GROUP BY ct.source, ct.tag
        """
    ).fetchall()
    admin_all_tags: dict[str, int] = {}
    guest_all_tags: dict[str, int] = {}
    tag_insert: list[tuple[str, str, int]] = []
    for r in tag_agg:
        src, tag = str(r[0]), str(r[1])
        ca, cg = int(r[2] or 0), int(r[3] or 0)
        tag_insert.append((f"admin:{src}", tag, ca))
        admin_all_tags[tag] = admin_all_tags.get(tag, 0) + ca
        if cg > 0:
            tag_insert.append((f"guest:{src}", tag, cg))
            guest_all_tags[tag] = guest_all_tags.get(tag, 0) + cg
    for tag, cnt in admin_all_tags.items():
        tag_insert.append(("admin:all", tag, cnt))
    for tag, cnt in guest_all_tags.items():
        tag_insert.append(("guest:all", tag, cnt))
    if tag_insert:
        conn.executemany("INSERT INTO library_tag_counts (scope, tag, cnt) VALUES (?, ?, ?)", tag_insert)


def _apply_facets_delta(
    conn: sqlite3.Connection,
    source: str,
    old_item: dict[str, Any] | None,
    new_item: dict[str, Any] | None,
) -> None:
    """增量应用单本漫画的变更到 library_stats_snapshot 与 library_tag_counts 快照表，达成 O(1) 增量维护。"""
    if old_item is None and new_item is None:
        return

    admin_scopes = ["admin:all"]
    guest_scopes = ["guest:all"]
    if source:
        admin_scopes.append(f"admin:{source}")
        guest_scopes.append(f"guest:{source}")
    now_ts = time.time()

    def _update_stats(scopes: list[str], d_books: int, d_pages: int, d_cached: int):
        if d_books == 0 and d_pages == 0 and d_cached == 0:
            return
        for sc in scopes:
            row = conn.execute(
                "SELECT total_books, total_pages, cached_pages FROM library_stats_snapshot WHERE scope = ?",
                (sc,),
            ).fetchone()
            if row:
                tb = max(0, int(row["total_books"] or 0) + d_books)
                tp = max(0, int(row["total_pages"] or 0) + d_pages)
                cp = max(0, int(row["cached_pages"] or 0) + d_cached)
                conn.execute(
                    "UPDATE library_stats_snapshot SET total_books = ?, total_pages = ?, cached_pages = ?, updated_at = ? WHERE scope = ?",
                    (tb, tp, cp, now_ts, sc),
                )
            else:
                tb = max(0, d_books)
                tp = max(0, d_pages)
                cp = max(0, d_cached)
                conn.execute(
                    "INSERT INTO library_stats_snapshot (scope, total_books, total_pages, cached_pages, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (sc, tb, tp, cp, now_ts),
                )

    def _update_tags(scopes: list[str], tag_deltas: dict[str, int]):
        if not tag_deltas or not any(tag_deltas.values()):
            return
        for sc in scopes:
            for tag, delta in tag_deltas.items():
                if not tag or delta == 0:
                    continue
                if delta > 0:
                    conn.execute(
                        """
                        INSERT INTO library_tag_counts (scope, tag, cnt)
                        VALUES (?, ?, ?)
                        ON CONFLICT(scope, tag) DO UPDATE SET
                            cnt = cnt + excluded.cnt
                        """,
                        (sc, tag, delta),
                    )
                else:
                    conn.execute(
                        "UPDATE library_tag_counts SET cnt = cnt + ? WHERE scope = ? AND tag = ?",
                        (delta, sc, tag),
                    )
                    conn.execute(
                        "DELETE FROM library_tag_counts WHERE scope = ? AND tag = ? AND cnt <= 0",
                        (sc, tag),
                    )

    # 1. 新增入库（做加法）
    if old_item is None and new_item is not None:
        pages = int(new_item.get("page_count") or 0)
        cached = int(new_item.get("cached_pages") or 0)
        hidden = int(new_item.get("hidden_from_guest") or 0)
        try:
            tags = set(json.loads(new_item.get("tags_json") or "[]"))
        except Exception:
            tags = set()
        tag_deltas = {t: 1 for t in tags if t}

        _update_stats(admin_scopes, 1, pages, cached)
        _update_tags(admin_scopes, tag_deltas)

        if hidden == 0:
            _update_stats(guest_scopes, 1, pages, cached)
            _update_tags(guest_scopes, tag_deltas)
        return

    # 2. 移除藏书（做减法）
    if old_item is not None and new_item is None:
        pages = int(old_item.get("page_count") or 0)
        cached = int(old_item.get("cached_pages") or 0)
        hidden = int(old_item.get("hidden_from_guest") or 0)
        try:
            tags = set(json.loads(old_item.get("tags_json") or "[]"))
        except Exception:
            tags = set()
        tag_deltas = {t: -1 for t in tags if t}

        _update_stats(admin_scopes, -1, -pages, -cached)
        _update_tags(admin_scopes, tag_deltas)

        if hidden == 0:
            _update_stats(guest_scopes, -1, -pages, -cached)
            _update_tags(guest_scopes, tag_deltas)
        return

    # 3. 编辑或重新装订（差量计算）
    if old_item is not None and new_item is not None:
        old_pages = int(old_item.get("page_count") or 0)
        new_pages = int(new_item.get("page_count") or 0)
        old_cached = int(old_item.get("cached_pages") or 0)
        new_cached = int(new_item.get("cached_pages") or 0)
        old_hidden = int(old_item.get("hidden_from_guest") or 0)
        new_hidden = int(new_item.get("hidden_from_guest") or 0)

        try:
            old_tags = set(json.loads(old_item.get("tags_json") or "[]"))
        except Exception:
            old_tags = set()
        try:
            new_tags = set(json.loads(new_item.get("tags_json") or "[]"))
        except Exception:
            new_tags = set()

        d_pages = new_pages - old_pages
        d_cached = new_cached - old_cached
        admin_tag_deltas: dict[str, int] = {}
        for t in new_tags - old_tags:
            if t:
                admin_tag_deltas[t] = 1
        for t in old_tags - new_tags:
            if t:
                admin_tag_deltas[t] = -1

        _update_stats(admin_scopes, 0, d_pages, d_cached)
        _update_tags(admin_scopes, admin_tag_deltas)

        if old_hidden == 0 and new_hidden == 0:
            _update_stats(guest_scopes, 0, d_pages, d_cached)
            _update_tags(guest_scopes, admin_tag_deltas)
        elif old_hidden == 0 and new_hidden == 1:
            _update_stats(guest_scopes, -1, -old_pages, -old_cached)
            _update_tags(guest_scopes, {t: -1 for t in old_tags if t})
        elif old_hidden == 1 and new_hidden == 0:
            _update_stats(guest_scopes, 1, new_pages, new_cached)
            _update_tags(guest_scopes, {t: 1 for t in new_tags if t})


def upsert_comic_index(item: dict[str, Any]) -> None:
    """插入或更新漫画影子索引记录，并增量同步分面快照。"""
    defaults = {
        "source": "",
        "source_id": "",
        "display_id": "",
        "title": "",
        "authors_json": "[]",
        "works_json": "[]",
        "actors_json": "[]",
        "tags_json": "[]",
        "chapter_titles_json": "[]",
        "page_count": 0,
        "cached_pages": 0,
        "cover_count": 4,
        "cover_indices_json": "[]",
        "views": "",
        "likes": "",
        "uploaded_at": "",
        "published_at": "",
        "updated_at": "",
        "imported_at": "",
        "hidden_from_guest": 0,
        "mtime": 0.0,
        "auto_update_interval_days": 15,
        "last_auto_checked_at": "",
        "normalized_title": "",
    }
    merged_item = {**defaults, **item}
    source = str(merged_item.get("source") or "")
    source_id = str(merged_item.get("source_id") or "")
    if not merged_item.get("normalized_title"):
        merged_item["normalized_title"] = normalize_title(str(merged_item.get("title") or ""))

    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        old_row = conn.execute(
            "SELECT rowid, page_count, cached_pages, hidden_from_guest, tags_json "
            "FROM comics_index WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).fetchone()
        old_item = dict(old_row) if old_row else None

        rid_row = conn.execute(
            """
            INSERT INTO comics_index (
                source, source_id, display_id, title,
                authors_json, works_json, actors_json, tags_json, chapter_titles_json,
                page_count, cached_pages, cover_count, cover_indices_json,
                views, likes, uploaded_at, published_at, updated_at, imported_at,
                hidden_from_guest, mtime, auto_update_interval_days, last_auto_checked_at,
                normalized_title
            ) VALUES (
                :source, :source_id, :display_id, :title,
                :authors_json, :works_json, :actors_json, :tags_json, :chapter_titles_json,
                :page_count, :cached_pages, :cover_count, :cover_indices_json,
                :views, :likes, :uploaded_at, :published_at, :updated_at, :imported_at,
                :hidden_from_guest, :mtime, :auto_update_interval_days, :last_auto_checked_at,
                :normalized_title
            ) ON CONFLICT(source, source_id) DO UPDATE SET
                display_id = excluded.display_id,
                title = excluded.title,
                authors_json = excluded.authors_json,
                works_json = excluded.works_json,
                actors_json = excluded.actors_json,
                tags_json = excluded.tags_json,
                chapter_titles_json = excluded.chapter_titles_json,
                page_count = excluded.page_count,
                cached_pages = excluded.cached_pages,
                cover_count = excluded.cover_count,
                cover_indices_json = excluded.cover_indices_json,
                views = excluded.views,
                likes = excluded.likes,
                uploaded_at = excluded.uploaded_at,
                published_at = excluded.published_at,
                updated_at = excluded.updated_at,
                imported_at = excluded.imported_at,
                hidden_from_guest = excluded.hidden_from_guest,
                mtime = excluded.mtime,
                auto_update_interval_days = excluded.auto_update_interval_days,
                last_auto_checked_at = excluded.last_auto_checked_at,
                normalized_title = excluded.normalized_title
            RETURNING rowid
            """,
            merged_item,
        ).fetchone()
        rowid = int(rid_row[0]) if rid_row else (int(old_row["rowid"]) if old_row is not None else 0)
        old_tags = set(_parse_json_str_list(old_row["tags_json"])) if old_row is not None else None
        if rowid > 0:
            _sync_comic_search_and_tags(
                conn,
                rowid,
                source,
                source_id,
                merged_item,
                old_tags=old_tags,
                is_update=old_row is not None,
            )
        _apply_facets_delta(conn, source, old_item, merged_item)
        conn.commit()
    invalidate_facets_cache()


def purge_comic_db_records(source: str, source_id: str) -> bool:
    """彻底级联清理指定漫画在 SQLite 数据库中的所有关联记录并增量维护快照：
    1. 影子索引 (comics_index) 及增量分面快照 (library_stats_snapshot, library_tag_counts)
    2. 用户喜欢标记 (user_favorites)
    3. 用户阅读进度 (user_reading_progress)
    4. 单本沙箱专属通行证 (direct_passes)
    5. 台词全文检索与 OCR 同步元数据 (comic_dialogues_fts, comic_ocr_sync_meta)
    """
    purged = False
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        old_row = conn.execute(
            "SELECT rowid, page_count, cached_pages, hidden_from_guest, tags_json "
            "FROM comics_index WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).fetchone()
        old_item = dict(old_row) if old_row else None

        if old_row is not None:
            rid = int(old_row["rowid"])
            conn.execute("DELETE FROM comics_search_fts WHERE rowid = ?", (rid,))
            conn.execute("DELETE FROM comic_tags WHERE source = ? AND source_id = ?", (source, source_id))

        c1 = conn.execute(
            "DELETE FROM comics_index WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).rowcount
        c2 = conn.execute(
            "DELETE FROM user_favorites WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).rowcount
        c3 = conn.execute(
            "DELETE FROM user_reading_progress WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).rowcount
        c4 = conn.execute(
            "DELETE FROM direct_passes WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).rowcount

        if old_item is not None:
            _apply_facets_delta(conn, source, old_item, None)

        conn.commit()
        if (c1 + c2 + c3 + c4) > 0:
            purged = True

    try:
        delete_comic_dialogues(source, source_id)
    except Exception as exc:
        # 语料删不掉不该让删书失败，但必须留警告：孤儿台词行仍会被检索命中，却拼不出书名
        logger.warning("清理台词索引失败 %s/%s: %s", source, source_id, exc)

    if c4 > 0:
        from .passes import invalidate_direct_pass_cache

        invalidate_direct_pass_cache(source, source_id)

    if purged:
        invalidate_facets_cache()

    return purged


def delete_comic_index(source: str, source_id: str) -> None:
    """删除指定漫画的影子索引及级联元数据。"""
    purge_comic_db_records(source, source_id)


def get_all_indexed_mtimes() -> dict[tuple[str, str], float]:
    """获取索引库中所有已记录条目的 (source, source_id) -> mtime 映射。
    若条目缺少 imported_at 或为非标准格式（含空格），则视为脏数据（返回 -1.0），促使 sync_library_index 触发自愈归一化。
    """
    with get_db() as conn:
        rows = conn.execute("SELECT source, source_id, mtime, imported_at FROM comics_index").fetchall()
        return {
            (r["source"], r["source_id"]): float(r["mtime"])
            if (r["imported_at"] and " " not in r["imported_at"])
            else -1.0
            for r in rows
        }


def get_comic_index_count() -> int:
    """获取当前已建立影子索引的漫画总数。"""
    with get_db() as conn:
        row = conn.execute("SELECT COUNT(*) as cnt FROM comics_index").fetchone()
        return int(row["cnt"]) if row else 0


def get_comic_cover_index_row(source: str, source_id: str) -> dict[str, Any] | None:
    """按主键轻量查询封面校验所需的影子索引列，避免加载完整 album.json。"""
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT hidden_from_guest, page_count, cover_count, cover_indices_json, mtime
            FROM comics_index
            WHERE source = ? AND source_id = ?
            """,
            (source, source_id),
        ).fetchone()
        return dict(row) if row else None


def update_comic_cached_pages(
    source: str,
    source_id: str,
    cached_pages: int,
    *,
    allow_decrease: bool = False,
    mtime: float | None = None,
) -> None:
    """当后台单页缓存推进时，快速更新影子索引与分面快照中的 cached_pages 计数值及 album.json mtime。

    默认 ``allow_decrease=False``（单调递增保护），防止锁外并发前台/批刷盘 SQLite 写乱序倒退计数或 mtime；
    仅在断电自愈或显式清除缓存标记时传 ``allow_decrease=True``。
    """
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT cached_pages, hidden_from_guest, mtime FROM comics_index WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).fetchone()
        if not row:
            return
        old_cached = int(row["cached_pages"] or 0)
        old_mtime = float(row["mtime"] or 0.0)
        new_cached = cached_pages if (allow_decrease or cached_pages > old_cached) else old_cached
        d_cached = new_cached - old_cached
        should_update_mtime = mtime is not None and (mtime > old_mtime if not allow_decrease else mtime != old_mtime)
        if d_cached == 0 and not should_update_mtime:
            return

        if should_update_mtime:
            conn.execute(
                "UPDATE comics_index SET cached_pages = ?, mtime = ? WHERE source = ? AND source_id = ?",
                (new_cached, mtime, source, source_id),
            )
        else:
            conn.execute(
                "UPDATE comics_index SET cached_pages = ? WHERE source = ? AND source_id = ?",
                (new_cached, source, source_id),
            )

        if d_cached != 0:
            hidden = int(row["hidden_from_guest"] or 0)
            admin_scopes = ["admin:all"]
            guest_scopes = ["guest:all"]
            if source:
                admin_scopes.append(f"admin:{source}")
                guest_scopes.append(f"guest:{source}")
            now_ts = time.time()
            for sc in admin_scopes:
                conn.execute(
                    "UPDATE library_stats_snapshot SET cached_pages = MAX(0, cached_pages + ?), updated_at = ? WHERE scope = ?",
                    (d_cached, now_ts, sc),
                )
            if hidden == 0:
                for sc in guest_scopes:
                    conn.execute(
                        "UPDATE library_stats_snapshot SET cached_pages = MAX(0, cached_pages + ?), updated_at = ? WHERE scope = ?",
                        (d_cached, now_ts, sc),
                    )
        conn.commit()
    if d_cached != 0:
        invalidate_facets_cache()


def _parse_candidate_date(candidate_date: Any) -> float:
    """Helper to robustly parse various date formats into UTC timestamp."""
    if not candidate_date:
        return 0.0
    s = str(candidate_date).strip()
    if not s or s == "0":
        return 0.0
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(s).timestamp()
    except Exception:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=UTC).timestamp()
        except Exception:
            pass
    try:
        return float(s)
    except Exception:
        return 0.0


def retire_comic_auto_update_index(source: str, source_id: str, mtime: float | None = None) -> bool:
    """仅当影子索引仍为默认 15 天周期时原子归档为 0，并可选同步最新 album.json mtime。"""
    with get_db() as conn:
        if mtime is not None:
            cur = conn.execute(
                "UPDATE comics_index SET auto_update_interval_days = 0, mtime = ? "
                "WHERE source = ? AND source_id = ? AND auto_update_interval_days = 15",
                (mtime, source, source_id),
            )
        else:
            cur = conn.execute(
                "UPDATE comics_index SET auto_update_interval_days = 0 "
                "WHERE source = ? AND source_id = ? AND auto_update_interval_days = 15",
                (source, source_id),
            )
        conn.commit()
        return cur.rowcount > 0


def _retire_comic_index_and_album(source: str, source_id: str, store: Any | None = None) -> None:
    """在 SQLite 事务之外完成 album.json 归档与索引条件更新，避免锁序反转与状态撕裂。"""
    try:
        if store is not None and hasattr(store, "retire_auto_update"):
            if store.retire_auto_update(source, source_id):
                return
            # 若 album.json 存在但已被馆长改写为非 15 天周期，严禁覆写 SQLite 索引
            if hasattr(store, "album_path") and store.album_path(source, source_id).exists():
                return
            retire_comic_auto_update_index(source, source_id)
            return

        album_path = LIBRARY_DIR / source / source_id / "album.json"
        mtime: float | None = None
        if album_path.exists():
            data = json.loads(album_path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or data.get("auto_update_interval_days", 15) != 15:
                return
            data["auto_update_interval_days"] = 0
            _write_json_atomic(album_path, data)
            try:
                mtime = album_path.stat().st_mtime
            except OSError:
                mtime = None
        retire_comic_auto_update_index(source, source_id, mtime=mtime)
    except Exception as exc:
        logger.warning(
            "Failed to sync auto-update retirement for %s/%s: %s",
            source,
            source_id,
            exc,
        )


def get_comics_due_for_auto_update(max_count: int = 10, store: Any | None = None) -> list[dict[str, Any]]:
    """获取所有已到期需要进行自动追更巡检的非本地多章节漫画。

    过滤条件与策略：
    1. 来源非 local（仅限远端图源）；
    2. auto_update_interval_days > 0（未关闭自动追更）；
    3. chapter_titles_json 话数 > 1（必须为多章节作品）；
    4. 馆长意志绝对优先：
       - 若馆长显式自定义了周期（如 7 天高频追更或 30 天慢更），系统绝对尊重馆长意愿，不自动关停也不退避；
       - 以下 5/6/7 仅对系统默认周期（auto_update_interval_days == 15）生效；
    5. 完结识别自动关停（ADR 0029）：
       - 若作品标题、标签或最终章节标题匹配完结特征（最终话/完结/后篇/下篇/End/Fin等），自动设为 0 永久关停；
    6. 120 天硬关停（Dormancy Expiration Cutoff）：
       - 若作品距最后更新/发布时间（兜底入库时间）已超 120 天无新话，自动设为 0 永久关停；
    7. 60 天休眠退避（Dormancy Backoff）：
       - 若作品距最后更新超 60 天，巡检周期由 15 天平滑退避拉长至 60 天；
    8. 当前时间距离上次检查时间 >= 实际巡检周期 * 86400；
    9. 调度公平性（FIFO）：按上次检查时间升序（从未检查者优先）与入馆时间升序排队。
    """
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT source, source_id, display_id, title, tags_json, updated_at, published_at, imported_at,
                   auto_update_interval_days, last_auto_checked_at, chapter_titles_json
            FROM comics_index
            WHERE source != 'local'
              AND auto_update_interval_days > 0
            ORDER BY last_auto_checked_at ASC, imported_at ASC
            """
        ).fetchall()

    now_ts = time.time()
    candidates: list[dict[str, Any]] = []
    to_retire: list[tuple[str, str]] = []
    for r in rows:
        try:
            chaps = json.loads(r["chapter_titles_json"] or "[]")
            if len(chaps) <= 1:
                continue
        except Exception:
            continue

        interval_days = int(r["auto_update_interval_days"])

        # 仅对系统默认周期（auto_update_interval_days == 15）生效；馆长意志绝对优先
        if interval_days == 15:
            # 1. 完结特征自动识别并关停
            try:
                tags = json.loads(r["tags_json"] or "[]")
            except Exception:
                tags = []
            if is_comic_completed(r["title"], tags, chaps):
                to_retire.append((r["source"], r["source_id"]))
                continue

            # 2. 停更时效计算：最后更新/发布/入库时间
            ref_ts = 0.0
            for candidate_date in (r["updated_at"], r["published_at"], r["imported_at"]):
                ref_ts = _parse_candidate_date(candidate_date)
                if ref_ts > 0.0:
                    break

            if ref_ts > 0.0:
                diff_seconds = now_ts - ref_ts
                # 120 天硬关停（Dormancy Expiration Cutoff）：停更满 120 天永久关停归档
                if diff_seconds >= (120 * 86400):
                    to_retire.append((r["source"], r["source_id"]))
                    continue
                # 60 天休眠退避（Dormancy Backoff）：停更满 60 天平滑退避拉长至 60 天巡检
                elif diff_seconds >= (60 * 86400):
                    interval_days = 60

        last_checked = str(r["last_auto_checked_at"] or "")
        last_ts = _parse_candidate_date(last_checked)

        if (now_ts - last_ts) >= (interval_days * 86400):
            candidates.append(dict(r))
            if len(candidates) >= max_count:
                break

    for source, source_id in to_retire:
        _retire_comic_index_and_album(source, source_id, store=store)

    return candidates


def record_comic_auto_checked(source: str, source_id: str, checked_at: str, mtime: float | None = None) -> None:
    """更新指定漫画在影子索引中的上次自动巡检时间戳，并可选同步最新 album.json mtime。"""
    with get_db() as conn:
        if mtime is not None:
            conn.execute(
                "UPDATE comics_index SET last_auto_checked_at = ?, mtime = ? WHERE source = ? AND source_id = ?",
                (checked_at, mtime, source, source_id),
            )
        else:
            conn.execute(
                "UPDATE comics_index SET last_auto_checked_at = ? WHERE source = ? AND source_id = ?",
                (checked_at, source, source_id),
            )
        conn.commit()


def list_suspect_corrupted_comics() -> list[dict[str, Any]]:
    """从影子索引快速筛出疑似残缺的远端作品（总页数为 0 或多章节总页数小于话数，必然含空话）。"""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT source, source_id, display_id, page_count,
                   CASE
                     WHEN json_valid(chapter_titles_json) THEN json_array_length(chapter_titles_json)
                     ELSE 0
                   END AS chapter_count
            FROM comics_index
            WHERE source != 'local'
              AND (
                page_count <= 0
                OR (
                  json_valid(chapter_titles_json)
                  AND json_array_length(chapter_titles_json) > 1
                  AND page_count < json_array_length(chapter_titles_json)
                )
              )
            ORDER BY source ASC, source_id ASC
            """
        ).fetchall()
        return [dict(r) for r in rows]


def find_comic_mirrors(
    source: str,
    source_id: str,
    title: str | None = None,
    normalized_title: str | None = None,
    limit: int = 5,
    is_curator: bool = False,
) -> list[dict[str, Any]]:
    """基于规范化标题查找馆内的异源/多版本同名作品（ADR 0031）。"""
    if not normalized_title:
        if not title:
            return []
        normalized_title = normalize_title(title)
    if not normalized_title:
        return []

    with get_db() as conn:
        sql = """
            SELECT source, source_id, display_id, title, page_count
            FROM comics_index
            WHERE normalized_title = ? AND (source != ? OR source_id != ?)
        """
        params: list[Any] = [normalized_title, source, source_id]
        if not is_curator:
            sql += " AND hidden_from_guest = 0"
        sql += " LIMIT ?"
        params.append(limit)
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


def batch_find_comic_mirrors(
    items: list[tuple[str, str, str]],
    is_curator: bool = False,
) -> dict[tuple[str, str], dict[str, Any] | None]:
    """批量查找候选作品在馆内的镜像匹配（首个匹配项），单次数据库连接完成以消除 N+1 查询。"""
    if not items:
        return {}
    res: dict[tuple[str, str], dict[str, Any] | None] = {}
    norm_map: dict[tuple[str, str], str] = {}
    norm_to_keys: dict[str, list[tuple[str, str]]] = {}
    for s, sid, t in items:
        norm = normalize_title(t)
        if norm:
            norm_map[(s, sid)] = norm
            norm_to_keys.setdefault(norm, []).append((s, sid))
        res[(s, sid)] = None

    if not norm_to_keys:
        return res

    with get_db() as conn:
        placeholders = ",".join("?" for _ in norm_to_keys)
        sql = f"""
            SELECT source, source_id, display_id, title, page_count, normalized_title
            FROM comics_index
            WHERE normalized_title IN ({placeholders})
        """
        params: list[Any] = list(norm_to_keys.keys())
        if not is_curator:
            sql += " AND hidden_from_guest = 0"
        rows = conn.execute(sql, params).fetchall()

        matches_by_norm: dict[str, list[dict[str, Any]]] = {}
        for r in rows:
            matches_by_norm.setdefault(r["normalized_title"], []).append(dict(r))

        for (s, sid), norm in norm_map.items():
            candidates = matches_by_norm.get(norm, [])
            for c in candidates:
                if c["source"] != s or c["source_id"] != sid:
                    res[(s, sid)] = c
                    break
    return res


def batch_existing_comic_keys(keys: list[tuple[str, str]]) -> set[tuple[str, str]]:
    """单次主键批量查询指定 (source, source_id) 集合哪些已入库，消除榜单/搜图循环 N+1。"""
    if not keys:
        return set()
    unique_keys = list(dict.fromkeys(keys))
    found: set[tuple[str, str]] = set()
    with get_db() as conn:
        # 分块防极端入参超出变量数
        for start in range(0, len(unique_keys), 250):
            chunk = unique_keys[start : start + 250]
            placeholders = ", ".join("(?, ?)" for _ in chunk)
            flat = [part for k in chunk for part in k]
            rows = conn.execute(
                f"SELECT source, source_id FROM comics_index WHERE (source, source_id) IN (VALUES {placeholders})",
                flat,
            ).fetchall()
            for r in rows:
                found.add((str(r["source"]), str(r["source_id"])))
    return found


def batch_get_comic_briefs(keys: list[tuple[str, str]]) -> dict[tuple[str, str], dict[str, Any]]:
    """批量获取标题、作者与隐藏标记（供 MCP 以图搜图等避免逐本解析 album.json）。"""
    if not keys:
        return {}
    unique_keys = list(dict.fromkeys(keys))
    out: dict[tuple[str, str], dict[str, Any]] = {}
    with get_db() as conn:
        for start in range(0, len(unique_keys), 250):
            chunk = unique_keys[start : start + 250]
            placeholders = ", ".join("(?, ?)" for _ in chunk)
            flat = [part for k in chunk for part in k]
            rows = conn.execute(
                "SELECT source, source_id, title, authors_json, hidden_from_guest "
                f"FROM comics_index WHERE (source, source_id) IN (VALUES {placeholders})",
                flat,
            ).fetchall()
            for r in rows:
                out[(str(r["source"]), str(r["source_id"]))] = dict(r)
    return out


_STATUS_FILTER_CLAUSES: dict[str, str] = {
    "reading": "COALESCE(urp.last_page, 0) > 0 AND COALESCE(urp.last_page, 0) < ci.page_count AND ci.page_count > 0",
    "completed": "COALESCE(urp.last_page, 0) >= ci.page_count AND ci.page_count > 0",
    "unread": "COALESCE(urp.last_page, 0) = 0",
}

_SEARCH_SCOPE_COLUMNS: dict[str, tuple[str, ...]] = {
    "id": ("ci.display_id", "ci.source_id"),
    "author": ("ci.authors_json",),
    "tag": ("ci.tags_json",),
    "title_id": ("ci.title", "ci.display_id"),
}

_FTS_SCOPE_FILTERS: dict[str, str] = {
    "id": "{display_id source_id_idx}",
    "author": "authors",
    "tag": "tags",
    "title_id": "{title display_id}",
    "all": "{title display_id authors works actors tags chapter_titles}",
}

_DEFAULT_SEARCH_COLUMNS: tuple[str, ...] = (
    "ci.title",
    "ci.display_id",
    "ci.authors_json",
    "ci.works_json",
    "ci.actors_json",
    "ci.tags_json",
    "ci.chapter_titles_json",
)

_COMIC_INDEX_SELECT_COLS = """
            ci.source,
            ci.source_id,
            ci.display_id,
            ci.title,
            ci.authors_json,
            ci.works_json,
            ci.actors_json,
            ci.tags_json,
            ci.chapter_titles_json,
            ci.page_count,
            ci.cached_pages,
            ci.cover_count,
            ci.cover_indices_json,
            ci.views,
            ci.likes,
            ci.uploaded_at,
            ci.published_at,
            ci.updated_at,
            ci.imported_at,
            ci.hidden_from_guest,
            ci.auto_update_interval_days,
            COALESCE(uf.user_id IS NOT NULL, 0) as is_favorite,
            COALESCE(urp.last_page, 0) as last_page,
            COALESCE(urp.total_pages, 0) as read_total_pages,
            COALESCE(urp.updated_at, 0) as read_updated_at
"""

_RECENT_TIER_ORDER_PARAM = """CASE
                WHEN COALESCE(urp.total_pages, 0) > 0 AND ci.page_count > COALESCE(urp.total_pages, 0) THEN 0
                WHEN COALESCE(urp.last_page, 0) > 0 AND COALESCE(urp.last_page, 0) < ci.page_count AND ci.page_count > 0
                     AND :tier1_source != '' AND ci.source = :tier1_source AND ci.source_id = :tier1_sid THEN 1
                WHEN COALESCE(urp.last_page, 0) >= ci.page_count AND ci.page_count > 0 THEN 3
                ELSE 2
            END ASC"""

_SORT_PRIMARY_CLAUSES: dict[str, str] = {
    "recent": _RECENT_TIER_ORDER_PARAM,
    "title": "ci.title COLLATE NOCASE ASC",
    "pages": "ci.page_count DESC",
    "cached": "(CAST(ci.cached_pages AS REAL) / MAX(ci.page_count, 1)) DESC",
}


def _find_tier1_key(
    conn: sqlite3.Connection,
    *,
    user_id: str,
    is_curator: bool,
    source: str | None,
) -> tuple[str, str]:
    """通过 idx_user_progress_recent 一次查出唯一手边在读作品主键，取代 ORDER BY 内嵌子查询。"""
    conds = [
        "u.user_id = :user_id",
        "COALESCE(u.last_page, 0) > 0",
        "COALESCE(u.last_page, 0) < c.page_count",
    ]
    params: dict[str, Any] = {"user_id": user_id}
    if source:
        conds.append("u.source = :source")
        params["source"] = source
    if not is_curator:
        conds.append("c.hidden_from_guest = 0")
    row = conn.execute(
        f"""
        SELECT u.source, u.source_id
        FROM user_reading_progress u
        CROSS JOIN comics_index c
            ON c.source = u.source AND c.source_id = u.source_id
        WHERE {" AND ".join(conds)}
        ORDER BY COALESCE(u.updated_at, 0) DESC, c.imported_at DESC, u.source ASC, u.source_id ASC
        LIMIT 1
        """,
        params,
    ).fetchone()
    if not row:
        return "", ""
    return str(row["source"]), str(row["source_id"])


def query_library_index(
    user_id: str,
    is_curator: bool,
    page: int = 1,
    page_size: int = 24,
    status: str = "all",
    favorite: bool = False,
    source: str | None = None,
    q: str | None = None,
    scope: str = "all",
    tag: str | None = None,
    tags: list[str] | str | None = None,
    sort: str = "recent",
    ids: str | None = None,
    offset: int | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """Queries comics_index with pagination, multi-criteria filtering, and user reading progress joins.

    Args:
        user_id: Authenticated user identifier (used to resolve favorites and progress).
        is_curator: When False, automatically hides comics flagged with hidden_from_guest.
        page: 1-indexed page number (used when offset is not provided).
        page_size: Number of items per page.
        status: Reading status filter ('all', 'reading', 'completed', 'unread').
        favorite: When True, filters strictly to comics favorited by user_id.
        source: Optional provider filter (e.g., 'jm', 'local', 'picacg').
        q: Optional search query matched against title, authors, works, actors, and tags.
        scope: Search scope ('all', 'title_id', 'id', 'author', 'tag').
        tag: Optional exact tag filter evaluated via indexed comic_tags.
        tags: Optional comma-separated or list of tags for multi-tag compound AND filtering.
        sort: Sort mode ('recent', 'title', 'pages', 'cached').
        ids: Optional comma-separated list of "source:source_id" keys to filter to.
        offset: Explicit SQL offset override, bypassing page * page_size calculation.

    Returns:
        A tuple of (matching_comic_dictionaries, total_matched_count).
    """
    actual_offset = max(0, offset) if offset is not None else max(0, (page - 1) * page_size)
    raw_q = q.strip() if q else ""

    # Multi-Tag Compound Filter: Collect all tags for AND-intersection filtering
    all_tags: list[str] = []
    if tag and tag.strip():
        all_tags.append(tag.strip())
    if tags:
        if isinstance(tags, str):
            for t in tags.split(","):
                t_clean = t.strip()
                if t_clean and t_clean not in all_tags:
                    all_tags.append(t_clean)
        elif isinstance(tags, (list, tuple)):
            for t in tags:
                if isinstance(t, str):
                    t_clean = t.strip()
                    if t_clean and t_clean not in all_tags:
                        all_tags.append(t_clean)

    # 限制多标签交集最大数量（最多 5 个），防范极端查询导致 SQLite 变量耗尽与 CPU 算力耗尽
    all_tags = all_tags[:5]

    raw_ids_present = bool(ids and ids.strip())
    id_pairs: list[tuple[str, str]] = []
    if raw_ids_present and ids is not None:
        id_list = [item.strip() for item in ids.split(",") if item.strip()][:120]
        if id_list:
            for val in id_list:
                if ":" in val:
                    s_part, sid_part = val.split(":", 1)
                    id_pairs.append((s_part, sid_part))
            if not id_pairs:
                return [], 0

    status_clause = _STATUS_FILTER_CLAUSES.get(status) if isinstance(status, str) else None

    with get_db() as conn:
        # 多标签按最稀缺标签优先排序，减少驱动表扫描行数
        ordered_tags = list(all_tags)
        if len(ordered_tags) > 1:
            t_scope = f"{'admin' if is_curator else 'guest'}:{source if source else 'all'}"
            t_placeholders = ", ".join("?" for _ in ordered_tags)
            cnt_rows = conn.execute(
                f"SELECT tag, cnt FROM library_tag_counts WHERE scope = ? AND tag IN ({t_placeholders})",
                [t_scope, *ordered_tags],
            ).fetchall()
            cnt_map = {str(r[0]): int(r[1]) for r in cnt_rows}
            ordered_tags.sort(key=lambda t: cnt_map.get(t, 0))

        conditions: list[str] = []
        params: dict[str, Any] = {
            "user_id": user_id,
            "source": source or None,
            "is_curator": 1 if is_curator else 0,
        }

        if not is_curator:
            conditions.append("ci.hidden_from_guest = 0")

        if source:
            conditions.append("ci.source = :source")
            params["source"] = source

        if status_clause:
            conditions.append(status_clause)

        tag_drive_join = ""
        if ordered_tags:
            params["tag_0"] = ordered_tags[0]
            tag_drive_join = (
                "INNER JOIN comic_tags ct0 "
                "ON ct0.tag = :tag_0 AND ct0.source = ci.source AND ct0.source_id = ci.source_id"
            )
            for i, t in enumerate(ordered_tags[1:], start=1):
                param_name = f"tag_{i}"
                conditions.append(
                    f"EXISTS (SELECT 1 FROM comic_tags ct "
                    f"WHERE ct.tag = :{param_name} AND ct.source = ci.source AND ct.source_id = ci.source_id)"
                )
                params[param_name] = t

        def _build_like_fallback() -> str:
            scope_columns = (
                _SEARCH_SCOPE_COLUMNS.get(scope, _DEFAULT_SEARCH_COLUMNS)
                if isinstance(scope, str)
                else _DEFAULT_SEARCH_COLUMNS
            )
            groups = []
            for i, v in enumerate(v for v in expand_search_variants(raw_q) if v):
                p_key = f"needle_{i}"
                params[p_key] = f"%{_escape_like(v)}%"
                clause = " OR ".join(f"{col} LIKE :{p_key} ESCAPE '\\'" for col in scope_columns)
                groups.append(f"({clause})")
            return ("(" + " OR ".join(groups) + ")") if groups else ""

        use_fts_search = False
        if raw_q:
            # 始终准备 needle_0 供相关度排序与降级路径复用
            params["needle_0"] = f"%{_escape_like(raw_q)}%"
            needle_simp = to_simplified(raw_q)
            fts_col = (
                _FTS_SCOPE_FILTERS.get(scope, _FTS_SCOPE_FILTERS["all"])
                if isinstance(scope, str)
                else _FTS_SCOPE_FILTERS["all"]
            )
            if len(needle_simp) >= 3:
                escaped_fts = needle_simp.replace('"', '""')
                params["fts_query"] = f'{fts_col} : "{escaped_fts}"'
                use_fts_search = True
            else:
                fb = _build_like_fallback()
                if fb:
                    conditions.append(fb)

        if id_pairs:
            val_placeholders = []
            for i, (s_part, sid_part) in enumerate(id_pairs):
                ps, pi = f"id_s_{i}", f"id_i_{i}"
                val_placeholders.append(f"(:{ps}, :{pi})")
                params[ps] = s_part
                params[pi] = sid_part
            conditions.append(f"(ci.source, ci.source_id) IN (VALUES {', '.join(val_placeholders)})")

        # 构建最小化 JOIN 集：COUNT 仅连接过滤条件真正依赖的表，favorite/reading/completed 改用 INNER JOIN 驱动
        base_filter_joins: list[str] = [tag_drive_join] if tag_drive_join else []

        count_joins: list[str] = list(base_filter_joins)
        if favorite:
            count_joins.append(
                "INNER JOIN user_favorites uf "
                "ON uf.source = ci.source AND uf.source_id = ci.source_id AND uf.user_id = :user_id"
            )
        if status in ("reading", "completed"):
            count_joins.append(
                "INNER JOIN user_reading_progress urp "
                "ON urp.source = ci.source AND urp.source_id = ci.source_id AND urp.user_id = :user_id"
            )
        elif status == "unread":
            count_joins.append(
                "LEFT JOIN user_reading_progress urp "
                "ON urp.source = ci.source AND urp.source_id = ci.source_id AND urp.user_id = :user_id"
            )

        sort_joins: list[str] = list(base_filter_joins)
        if favorite:
            sort_joins.append(
                "INNER JOIN user_favorites uf "
                "ON uf.source = ci.source AND uf.source_id = ci.source_id AND uf.user_id = :user_id"
            )
        if status in ("reading", "completed"):
            sort_joins.append(
                "INNER JOIN user_reading_progress urp "
                "ON urp.source = ci.source AND urp.source_id = ci.source_id AND urp.user_id = :user_id"
            )
        elif status == "unread" or sort == "recent":
            sort_joins.append(
                "LEFT JOIN user_reading_progress urp "
                "ON urp.source = ci.source AND urp.source_id = ci.source_id AND urp.user_id = :user_id"
            )

        def _exec_filtered(cond_list: list[str], *, fts_join: bool = False) -> tuple[list[dict[str, Any]], int]:
            # 对 FTS5 与短词搜索等重过滤，单次查询用 COUNT(*) OVER() 合并计数与延迟物化分页，
            # 彻底避免重复执行 FTS5 MATCH / LIKE 扫描与把宽 JSON 列塞进 Temp B-Tree 排序器
            extra_join = (
                "INNER JOIN (SELECT rowid AS fts_rid FROM comics_search_fts WHERE comics_search_fts MATCH :fts_query) fts "
                "ON fts.fts_rid = ci.rowid"
                if fts_join
                else ""
            )
            where_sql = ("WHERE " + " AND ".join(cond_list)) if cond_list else ""

            order_parts: list[str] = []
            if raw_q and scope == "all":
                params["exact_q"] = raw_q
                order_parts.append(
                    """CASE
                    WHEN ci.title = :exact_q COLLATE NOCASE OR ci.display_id = :exact_q COLLATE NOCASE OR ci.source_id = :exact_q COLLATE NOCASE THEN 0
                    WHEN ci.title LIKE :needle_0 ESCAPE '\\' THEN 1
                    WHEN ci.authors_json LIKE :needle_0 ESCAPE '\\' THEN 2
                    ELSE 3
                END ASC"""
                )
            if isinstance(sort, str) and (primary_order := _SORT_PRIMARY_CLAUSES.get(sort)):
                if sort == "recent":
                    if status in ("unread", "completed"):
                        params["tier1_source"] = ""
                        params["tier1_sid"] = ""
                    else:
                        t1_src, t1_sid = _find_tier1_key(
                            conn,
                            user_id=user_id,
                            is_curator=is_curator,
                            source=source or None,
                        )
                        params["tier1_source"] = t1_src
                        params["tier1_sid"] = t1_sid
                order_parts.append(primary_order)
            order_parts.append("ci.imported_at DESC, ci.source ASC, ci.source_id ASC")
            order_sql = "ORDER BY " + ", ".join(order_parts)

            params["limit"] = page_size
            params["offset"] = actual_offset

            # 仅对关键词搜索用 COUNT(*) OVER() 避免重复执行 FTS5/LIKE；其余高选择率索引过滤分离 COUNT 与 LIMIT，
            # 避开 SQLite 窗口函数物化协程开销，延迟回表仍只取 <= page_size 行宽列
            s_joins_sql = " ".join(j for j in (extra_join, *sort_joins) if j)
            if raw_q:
                page_rows = conn.execute(
                    f"""
                    SELECT ci.rowid AS rid, COUNT(*) OVER() AS total_cnt
                    FROM comics_index ci
                    {s_joins_sql}
                    {where_sql}
                    {order_sql}
                    LIMIT :limit OFFSET :offset
                    """,
                    params,
                ).fetchall()
                if not page_rows:
                    if actual_offset == 0:
                        return [], 0
                    c_joins_sql = " ".join(j for j in (extra_join, *count_joins) if j)
                    total_row = conn.execute(
                        f"SELECT COUNT(*) as cnt FROM comics_index ci {c_joins_sql} {where_sql}",
                        params,
                    ).fetchone()
                    return [], int(total_row["cnt"]) if total_row else 0
                total = int(page_rows[0]["total_cnt"])
                ordered_rids = [int(r["rid"]) for r in page_rows]
            else:
                c_joins_sql = " ".join(j for j in (extra_join, *count_joins) if j)
                total_row = conn.execute(
                    f"SELECT COUNT(*) as cnt FROM comics_index ci {c_joins_sql} {where_sql}",
                    params,
                ).fetchone()
                total = int(total_row["cnt"]) if total_row else 0
                if total == 0 or actual_offset >= total:
                    return [], total
                page_rows = conn.execute(
                    f"""
                    SELECT ci.rowid AS rid
                    FROM comics_index ci
                    {s_joins_sql}
                    {where_sql}
                    {order_sql}
                    LIMIT :limit OFFSET :offset
                    """,
                    params,
                ).fetchall()
                ordered_rids = [int(r["rid"]) for r in page_rows]
                if not ordered_rids:
                    return [], total
            rid_placeholders = ", ".join("?" for _ in ordered_rids)
            vis_clause = "" if is_curator else " AND ci.hidden_from_guest = 0"
            full_rows = conn.execute(
                f"""
                SELECT ci.rowid AS _rid, {_COMIC_INDEX_SELECT_COLS}
                FROM comics_index ci
                LEFT JOIN user_favorites uf
                    ON uf.source = ci.source AND uf.source_id = ci.source_id AND uf.user_id = ?
                LEFT JOIN user_reading_progress urp
                    ON urp.source = ci.source AND urp.source_id = ci.source_id AND urp.user_id = ?
                WHERE ci.rowid IN ({rid_placeholders}){vis_clause}
                """,
                [user_id, user_id, *ordered_rids],
            ).fetchall()
            by_rid: dict[int, dict[str, Any]] = {}
            for r in full_rows:
                d = dict(r)
                rid_val = int(d.pop("_rid"))
                by_rid[rid_val] = d
            return [by_rid[rid] for rid in ordered_rids if rid in by_rid], total

        if use_fts_search:
            try:
                return _exec_filtered(conditions, fts_join=True)
            except sqlite3.OperationalError:
                fb = _build_like_fallback()
                fallback_conds = list(conditions)
                if fb:
                    fallback_conds.append(fb)
                return _exec_filtered(fallback_conds, fts_join=False)
        return _exec_filtered(conditions, fts_join=False)


def _compute_library_facets(is_curator: bool, source: str | None = None) -> dict[str, Any]:
    """从增量快照表 (library_stats_snapshot 与 library_tag_counts) 高性能读取分面统计，耗时稳定在 0.1ms。"""
    scope = f"{'admin' if is_curator else 'guest'}:{source if source else 'all'}"
    with get_db() as conn:
        has_snapshot = conn.execute("SELECT 1 FROM library_stats_snapshot LIMIT 1").fetchone()
        if not has_snapshot:
            rebuild_facets_snapshot(conn)
            conn.commit()

        stats_row = conn.execute(
            "SELECT total_books, total_pages, cached_pages FROM library_stats_snapshot WHERE scope = ?",
            (scope,),
        ).fetchone()

        tag_rows = conn.execute(
            "SELECT tag, cnt FROM library_tag_counts WHERE scope = ? ORDER BY cnt DESC, tag ASC LIMIT 30",
            (scope,),
        ).fetchall()

        return {
            "stats": {
                "total_books": int(stats_row["total_books"] or 0) if stats_row else 0,
                "total_pages": int(stats_row["total_pages"] or 0) if stats_row else 0,
                "cached_pages": int(stats_row["cached_pages"] or 0) if stats_row else 0,
            },
            "top_tags": [(str(r["tag"]), int(r["cnt"])) for r in tag_rows],
        }


def _copy_facets(data: dict[str, Any]) -> dict[str, Any]:
    return {
        "stats": dict(data["stats"]),
        "top_tags": list(data["top_tags"]),
    }


def get_library_facets(
    is_curator: bool,
    source: str | None = None,
    bypass_cache: bool = False,
) -> dict[str, Any]:
    """Aggregates library statistics (total books, pages, cached pages) and top 30 most frequent tags.

    具备增量持久化快照表与进程级内存双重加速：
    1. 读操作：未发生写变动时 0ms 纯内存命中；写变动后首次读直接点查增量快照表（0.1ms 级），彻底根除全量 json_each 扫库；
    2. 写操作：单本漫画增量加减差量维护快照，耗时 <1ms，即时一致性；
    3. 异常自愈：当 bypass_cache=True 时自动全量重算重建快照落表。

    Args:
        is_curator: When False, excludes comics marked as hidden_from_guest from counts.
        source: Optional source filter to scope facets to a single provider.
        bypass_cache: When True, bypasses in-memory cache and rebuilds facets snapshot directly.

    Returns:
        Dict containing total_books, total_pages, cached_pages, and tags list with counts.
    """
    key = (is_curator, source)

    if not bypass_cache:
        with _facets_cache_lock:
            entry = _facets_cache.get(key)
            if entry is not None and entry[0] >= _last_facets_invalidated_at:
                return _copy_facets(entry[1])

    with _facets_compute_lock:
        if bypass_cache:
            with get_db() as conn:
                rebuild_facets_snapshot(conn)
                conn.commit()
        else:
            with _facets_cache_lock:
                entry = _facets_cache.get(key)
                if entry is not None and entry[0] >= _last_facets_invalidated_at:
                    return _copy_facets(entry[1])

        compute_started_at = time.monotonic()
        result = _compute_library_facets(is_curator=is_curator, source=source)

        with _facets_cache_lock:
            if key not in _facets_cache and len(_facets_cache) >= 32:
                _facets_cache.pop(next(iter(_facets_cache)))
            _facets_cache[key] = (compute_started_at, result)

        return _copy_facets(result)
