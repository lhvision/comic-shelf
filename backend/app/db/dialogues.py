from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import sqlite3
import string
import threading
import time
from pathlib import Path
from typing import Any

import pydantic_core

from ..file_io import file_stamp, read_json
from ..ocr.assets import comic_asset_lock, normalize_box, read_sidecar, verify_source_image
from ..ocr.classification import (
    CLASSIFICATION_VERSION,
    DIALOGUE_KIND,
    advertisement_page_reason,
    classify_dialogue_kind,
)
from ..ocr.files import image_extensions, normalize_library_name, scan_files
from ..zh_conv import to_simplified
from .connection import (
    _escape_like,
    get_active_dialogue_conn_seq,
    get_data_dir,
    get_db,
    get_dialogue_db,
    get_dialogue_db_path,
    get_dialogue_write_gen,
)

logger = logging.getLogger(__name__)

_METRIC_COUNT_RE = re.compile(r"(\d+(?:\.\d+)?)([km]?)", re.IGNORECASE)


_diag_sync_local = threading.local()


def _dialogue_index_in_sync(conn: sqlite3.Connection) -> bool:
    """按线程连接隔离、带写代数与 data_version 校验的 O(1) 一致性判定，避免跨线程 total_changes 抖动与全表计数。"""
    db_path_str = str(get_dialogue_db_path())
    data_version = int(conn.execute("PRAGMA data_version").fetchone()[0])
    key = (get_active_dialogue_conn_seq(conn), db_path_str, get_dialogue_write_gen(), data_version, conn.total_changes)
    cached: tuple[tuple[Any, ...], bool] | None = getattr(_diag_sync_local, "entry", None)
    if cached is not None and cached[0] == key:
        return cached[1]
    fts_stats = conn.execute("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM comic_dialogues_fts_docsize").fetchone()
    idx_stats = conn.execute("SELECT COUNT(*), COALESCE(MAX(fts_rowid), 0) FROM comic_dialogue_index").fetchone()
    synced = int(fts_stats[0]) == int(idx_stats[0]) and int(fts_stats[1]) == int(idx_stats[1])
    _diag_sync_local.entry = (key, synced)
    return synced


def rebuild_dialogue_row_index(conn: sqlite3.Connection) -> None:
    """基于 comic_dialogues_fts 全量重建伴生 B-Tree 索引表 comic_dialogue_index（仅迁移/失步时调用）。"""
    conn.execute("DELETE FROM comic_dialogue_index")
    conn.execute(
        """
        INSERT INTO comic_dialogue_index (
            fts_rowid, source, source_id, page_index, bubble_id, reading_order, kind, text_len
        )
        SELECT
            rowid,
            COALESCE(source, ''),
            COALESCE(source_id, ''),
            COALESCE(CAST(page_index AS INTEGER), 0),
            COALESCE(bubble_id, ''),
            COALESCE(CAST(reading_order AS INTEGER), 0),
            CASE WHEN text_norm IS NULL THEN '' ELSE COALESCE(kind, '') END,
            COALESCE(length(text), 0)
        FROM comic_dialogues_fts
        """
    )


def _delete_book_fts_rows(conn: sqlite3.Connection, source: str, source_id: str) -> None:
    """优先借伴生行索引按 rowid 精准删除 FTS5 行（O(log N)），失步时安全退回原条件删除。"""
    if _dialogue_index_in_sync(conn):
        conn.execute(
            "DELETE FROM comic_dialogues_fts WHERE rowid IN "
            "(SELECT fts_rowid FROM comic_dialogue_index WHERE source = ? AND source_id = ?)",
            (source, source_id),
        )
    else:
        conn.execute(
            "DELETE FROM comic_dialogues_fts WHERE source = ? AND source_id = ?",
            (source, source_id),
        )
    conn.execute(
        "DELETE FROM comic_dialogue_index WHERE source = ? AND source_id = ?",
        (source, source_id),
    )


# ----------------------------------------------------------------------
# 台词全文索引（comic_dialogues_fts）同步与检索
# ----------------------------------------------------------------------

# 阅读器一次最多画几个气泡（代表气泡 + 同页其余命中气泡）；超出的只计入 bubble_count，免得撑长 URL、糊满画面
MAX_PAGE_BOXES = 6

# 只折 ASCII 大小写，与 LIKE 和 SQLite lower() 同一口径。不用 str.lower()：它会把个别字符
# 变长（'İ' → 'i̇'），折完的下标就对不回原文了
_ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def _coerce_order_index(raw: Any, fallback: int) -> int:
    """把侧车里可能畸形（浮点、字符串、1e999、dict）的序号收敛成正整数。"""
    try:
        n = int(raw)
    except TypeError, ValueError, OverflowError:
        return fallback
    return n if n >= 0 else fallback


def _make_snippet(raw: str, norm: str, needle: str, max_chars: int = 60) -> str:
    """摘要与高亮：在归一列里定位，按 1:1 偏移切回原文再加 `<mark>`。

    Args:
        raw: 入库时保留的**原文**（页面上那套字形），也是最终展示的内容。
        norm: 该行的归一文本（`to_simplified(raw)`），只用来定位。
        needle: 归一后的查询串，与 norm 同一套字形。
        max_chars: 定位失败时前缀摘要的长度。

    Returns:
        带 `<mark>` 的纯文本片段，前后按需补 `...`；由前台安全声明式解析，不拼 HTML。

    `to_simplified` 是逐字符 1:1 映射，norm 上的下标可原样切回 raw（ADR 0017 2026-09-23 修订）。
    定位不分 ASCII 大小写，与 trigram、LIKE 同一口径。
    """
    if not raw:
        return ""
    start = norm.translate(_ASCII_LOWER).find(needle.translate(_ASCII_LOWER)) if needle else -1
    if start < 0:
        return raw[:max_chars] + ("..." if len(raw) > max_chars else "")
    end = start + len(needle)
    head = max(0, start - 15)
    tail = min(len(raw), end + 35)
    marked = f"{raw[head:start]}<mark>{raw[start:end]}</mark>{raw[end:tail]}"
    prefix = "..." if head > 0 else ""
    suffix = "..." if tail < len(raw) else ""
    return f"{prefix}{marked}{suffix}"


def _dialogue_key(source: str, source_id: str) -> tuple[str, str]:
    """台词库的统一主键清洗：与存储层 `comic_dir()` 定位目录用的是同一套字符集。

    写行、增量元数据查表、删除三处必须走同一个函数，否则任一处用了未清洗的入参，
    同一本书就会在索引里挂到两个键上，删除时只清得掉一个。
    """

    return normalize_library_name(source), normalize_library_name(source_id)


def _ocr_source_state(data_dir: Path, comic_dir: Path) -> tuple[list[Path], str, dict[Path, Path]]:
    """文件清单与 album 共同决定增量；删除、替换、保留旧 mtime 的复制也能感知。"""
    pages_dir = comic_dir / "pages"
    for directory in (data_dir / "library", comic_dir.parent, comic_dir, pages_dir):
        if directory.is_symlink():
            raise ValueError(f"台词同步目录不能是符号链接: {directory}")
    all_files = scan_files(pages_dir, (".ocr.json", *image_extensions()))
    files = [file for file in all_files if file.name.lower().endswith(".ocr.json")]
    entries = [(file.relative_to(comic_dir).as_posix(), file_stamp(file, root=data_dir)) for file in all_files]
    images: dict[Path, Path] = {}
    for image in all_files:
        if image.name.lower().endswith(".ocr.json"):
            continue
        sidecar = image.with_name(f"{image.stem}.ocr.json")
        if sidecar in images:
            raise ValueError(f"同名画页导致 OCR 原图有歧义: {image}")
        images[sidecar] = image
    album = comic_dir / "album.json"
    try:
        album_stamp = file_stamp(album, root=data_dir)
    except FileNotFoundError:
        album_stamp = None
    signature = hashlib.sha256(
        json.dumps([1, CLASSIFICATION_VERSION, entries, album_stamp], separators=(",", ":")).encode()
    ).hexdigest()
    return files, signature, images


def comic_dialogues_need_sync(source: str, source_id: str, *, sync_vectors: bool = True) -> bool:
    """给分批 CLI 判断待更新的本；已完成的本不占册数预算，未启用模型不反复排队。"""
    from .. import embedding

    source, source_id = _dialogue_key(source, source_id)
    data = get_data_dir().resolve()
    signature = _ocr_source_state(data, data / "library" / source / source_id)[1]
    with get_dialogue_db() as conn:
        row = conn.execute(
            "SELECT * FROM comic_ocr_sync_meta WHERE source = ? AND source_id = ?", (source, source_id)
        ).fetchone()
    if row is None or row["source_signature"] != signature:
        return True
    return (
        sync_vectors
        and embedding.dim() is not None
        and (
            row["vector_source_signature"] != signature or row["vector_model_signature"] != embedding.model_signature()
        )
    )


def sync_comic_dialogues(
    source: str, source_id: str, force: bool = False, *, sync_vectors: bool = True, strict_vectors: bool = False
) -> int:
    """逐页整理到临时 SQLite 表，再事务替换单本索引；坏资产不发布部分结果。

    关键词和向量分别记录完成状态。关键词增量命中也可补建失败向量，模型缺失保持
    关键词可用；实际编码或写库失败上抛，让 CLI 回报失败并允许普通重跑恢复。
    """
    source, source_id = _dialogue_key(source, source_id)
    data_resolved = get_data_dir().resolve()
    comic_dir = data_resolved / "library" / source / source_id
    ocr_files, source_signature, images = _ocr_source_state(data_resolved, comic_dir)
    with get_dialogue_db() as conn:
        conn.execute("BEGIN")
        row = conn.execute(
            "SELECT source_signature, dialogue_count FROM comic_ocr_sync_meta WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).fetchone()
        expected_version = conn.execute("SELECT version FROM comic_dialogue_vectors_version WHERE id = 1").fetchone()[0]
    if not force and row and row["source_signature"] == source_signature:
        if sync_vectors:
            _sync_dialogue_vectors(source, source_id, source_signature, strict=strict_vectors)
        return int(row["dialogue_count"])

    page_map: dict[str, int] = {}
    album = comic_dir / "album.json"
    if album.exists():
        meta = read_json(album, root=data_resolved)
        if not isinstance(meta, dict) or not isinstance(meta.get("pages", []), list):
            raise ValueError(f"页码映射损坏，未更新索引: {album}")
        pages = meta.get("pages", [])
        stem_indices: dict[str, list[int]] = {}
        for page in pages:
            if not isinstance(page, dict) or page.get("index") is None:
                raise ValueError(f"画页映射损坏，未更新索引: {album}")
            index = int(page["index"])
            stem = Path(page.get("file", "")).stem
            chapter = page.get("chapter", "")
            page_map[f"{chapter}/{stem}" if chapter else stem] = index
            stem_indices.setdefault(stem, []).append(index)
        # 历史扁平目录可按唯一文件名定位；跨话同名页不允许猜测。
        for stem, indices in stem_indices.items():
            if len(indices) == 1:
                page_map[stem] = indices[0]

    # temp_store=FILE：按页暂存，避免保留整本 Python 对象；使用独立短连接让临时表随连接释放。
    with get_dialogue_db(fresh=True) as conn:
        conn.execute("PRAGMA temp_store = FILE")
        conn.execute("PRAGMA temp.cache_size = -2048")
        conn.execute(
            "CREATE TEMP TABLE staged_dialogues (source, source_id, page_index, bubble_id, text, lang, "
            "box_json, reading_order, kind, text_norm)"
        )
        count = unverified_pages = 0
        for file in ocr_files:
            payload = read_sidecar(file, root=data_resolved)
            unverified_pages += not verify_source_image(payload, images.get(file), root=data_resolved)
            bubbles = payload["bubbles"]
            stem = file.name[:-9]
            relative = file.relative_to(comic_dir / "pages").with_name(stem).as_posix()
            page_index = payload.get("page_index", payload.get("page"))
            if page_index is None:
                page_index = page_map.get(relative)
            if page_index is None:
                if page_map:
                    raise ValueError(f"伴生资产不在当前页码映射中，未更新索引: {file}")
                match = re.search(r"\d+", stem)
                page_index = int(match.group(0)) if match else 1
            page_index = int(page_index)
            if page_index < 1:
                raise ValueError(f"伴生资产页码必须大于 0: {file}")
            page_texts = [b["text"] for b in bubbles]
            advertisement = advertisement_page_reason(page_texts, bubbles)
            if advertisement:
                logger.info("台词分类 %s/%s 第 %d 页: %s", source, source_id, page_index, advertisement)
            records = []
            for fallback, bubble in enumerate(bubbles, start=1):
                text = bubble["text"].strip()
                kind = classify_dialogue_kind(text, is_advertisement=bool(advertisement))
                if kind is None:
                    continue
                bubble_id = bubble.get("id", fallback)
                if isinstance(bubble_id, bool) or not isinstance(bubble_id, (int, str)):
                    bubble_id = fallback
                records.append(
                    (
                        source,
                        source_id,
                        page_index,
                        bubble_id,
                        text,
                        str(bubble.get("lang") or payload.get("lang") or "zh"),
                        json.dumps(normalize_box(bubble.get("box")) or []),
                        _coerce_order_index(bubble.get("order"), fallback),
                        kind,
                        to_simplified(text),
                    )
                )
            conn.executemany("INSERT INTO staged_dialogues VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", records)
            count += len(records)
        conn.commit()
        with comic_asset_lock(data_resolved / "library", source, source_id):
            conn.execute("BEGIN IMMEDIATE")
            if (
                conn.execute("SELECT version FROM comic_dialogue_vectors_version WHERE id = 1").fetchone()[0]
                != expected_version
            ):
                raise RuntimeError(f"同步期间索引已有新提交，请重试: {source}/{source_id}")
            if _ocr_source_state(data_resolved, comic_dir)[1] != source_signature:
                raise RuntimeError(f"同步期间伴生资产、原图或页码映射发生变化，请重试: {source}/{source_id}")
            _delete_book_fts_rows(conn, source, source_id)
            prev_max_rowid = int(
                conn.execute("SELECT COALESCE(MAX(id), 0) FROM comic_dialogues_fts_docsize").fetchone()[0]
            )
            conn.execute(
                "INSERT INTO comic_dialogues_fts (source, source_id, page_index, bubble_id, text, lang, box_json, "
                "reading_order, kind, text_norm) SELECT * FROM staged_dialogues"
            )
            conn.execute(
                """
                INSERT INTO comic_dialogue_index (
                    fts_rowid, source, source_id, page_index, bubble_id, reading_order, kind, text_len
                )
                SELECT
                    rowid,
                    source,
                    source_id,
                    CAST(page_index AS INTEGER),
                    COALESCE(bubble_id, ''),
                    CAST(reading_order AS INTEGER),
                    kind,
                    length(text)
                FROM comic_dialogues_fts
                WHERE rowid > ?
                """,
                (prev_max_rowid,),
            )
            conn.execute("DELETE FROM comic_dialogue_vectors WHERE source = ? AND source_id = ?", (source, source_id))
            _bump_vector_version(conn)
            conn.execute(
                "INSERT OR REPLACE INTO comic_ocr_sync_meta "
                "(source, source_id, dialogue_count, updated_at, source_signature, unverified_pages) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (source, source_id, count, int(time.time()), source_signature, unverified_pages),
            )
            conn.commit()
    if sync_vectors:
        _sync_dialogue_vectors(source, source_id, source_signature, strict=strict_vectors)
    return count


def _sync_dialogue_vectors(source: str, source_id: str, source_signature: str, *, strict: bool = False) -> None:
    """模型可用时，只补当前源签名尚未完成或模型已变更的向量。"""
    from .. import embedding

    model_signature = embedding.model_signature()
    with get_dialogue_db() as conn:
        row = conn.execute(
            "SELECT vector_source_signature, vector_model_signature FROM comic_ocr_sync_meta "
            "WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).fetchone()
    if row and row["vector_source_signature"] == source_signature and row["vector_model_signature"] == model_signature:
        return
    if embedding.dim() is None:
        return
    try:
        embed_comic_dialogues(source, source_id)
    except Exception as exc:
        try:
            with get_dialogue_db() as conn:
                conn.execute(
                    "UPDATE comic_ocr_sync_meta SET vector_error = ? WHERE source = ? AND source_id = ? "
                    "AND source_signature = ? AND vector_model_signature = ? "
                    "AND (vector_source_signature != source_signature OR vector_model_signature != ?)",
                    (
                        type(exc).__name__,
                        source,
                        source_id,
                        source_signature,
                        row["vector_model_signature"] if row else "",
                        model_signature,
                    ),
                )
        except sqlite3.Error:
            logger.warning("向量失败状态未能写入 %s/%s", source, source_id, exc_info=True)
        if strict:
            raise
        logger.warning("关键词已同步，台词向量待重试 %s/%s", source, source_id, exc_info=True)


def delete_comic_dialogues(source: str, source_id: str) -> None:
    """删除指定漫画的所有台词全文索引与增量元数据。"""
    # 入参清洗与写入端对齐：调用方可能拿 URL 参数或 album.json 字段来删，不洗就删不掉
    source, source_id = _dialogue_key(source, source_id)
    with get_dialogue_db() as conn:
        _delete_book_fts_rows(conn, source, source_id)
        conn.execute(
            "DELETE FROM comic_ocr_sync_meta WHERE source = ? AND source_id = ?",
            (source, source_id),
        )
        conn.execute(
            "DELETE FROM comic_dialogue_vectors WHERE source = ? AND source_id = ?",
            (source, source_id),
        )
        _bump_vector_version(conn)


def _dialogue_comics_meta_map(keys: list[tuple[str, str]], user_id: str) -> dict[tuple[str, str], sqlite3.Row]:
    """跨库轻量关联：一次拿回这些书的元数据、访客隐藏标记与本人的收藏/阅读进度。

    关键词检索与语义检索共用同一份关联，两边返回的书名/封面/作者才不会长得不一样。
    收藏与进度走 LEFT JOIN 一次取全，与 `query_comics` 同一套写法。
    """
    comics_map: dict[tuple[str, str], sqlite3.Row] = {}
    if not keys:
        return comics_map
    placeholders = ", ".join("(?, ?)" for _ in keys)
    flat_params: list[str] = [p for k in keys for p in k]
    sql_ci = f"""
        SELECT
            ci.source,
            ci.source_id,
            ci.display_id,
            ci.title,
            ci.cover_indices_json,
            ci.authors_json,
            ci.hidden_from_guest,
            ci.page_count,
            ci.views,
            ci.likes,
            (uf.user_id IS NOT NULL) AS is_favorite,
            COALESCE(urp.last_page, 0) AS last_page,
            urp.updated_at AS progress_at
        FROM comics_index ci
        LEFT JOIN user_favorites uf
            ON uf.source = ci.source AND uf.source_id = ci.source_id AND uf.user_id = ?
        LEFT JOIN user_reading_progress urp
            ON urp.source = ci.source AND urp.source_id = ci.source_id AND urp.user_id = ?
        WHERE (ci.source, ci.source_id) IN (VALUES {placeholders})
    """
    with get_db() as shelf_conn:
        for row in shelf_conn.execute(sql_ci, [user_id, user_id, *flat_params]).fetchall():
            comics_map[(row["source"], row["source_id"])] = row
    return comics_map


def embed_comic_dialogues(source: str, source_id: str) -> int:
    """每批编码 64 条并暂存到磁盘；完成后验证源签名并事务发布，失败可单独重试。"""
    from .. import embedding

    dim = embedding.dim()
    source, source_id = _dialogue_key(source, source_id)
    if dim is None:
        return 0
    model_signature = embedding.model_signature()
    with get_dialogue_db(fresh=True) as conn:
        conn.execute("BEGIN")
        meta = conn.execute(
            "SELECT source_signature FROM comic_ocr_sync_meta WHERE source = ? AND source_id = ?", (source, source_id)
        ).fetchone()
        source_signature = meta["source_signature"] if meta else ""
        vector_version = conn.execute("SELECT version FROM comic_dialogue_vectors_version WHERE id = 1").fetchone()[0]
        conn.execute("PRAGMA temp_store = FILE")
        conn.execute("PRAGMA temp.cache_size = -2048")
        conn.execute(
            "CREATE TEMP TABLE staged_vectors (source, source_id, page_index, bubble_id, dim, vec, updated_at)"
        )
        if _dialogue_index_in_sync(conn):
            cursor = conn.execute(
                "SELECT f.page_index, f.bubble_id, f.text "
                "FROM comic_dialogue_index idx "
                "JOIN comic_dialogues_fts f ON f.rowid = idx.fts_rowid "
                "WHERE idx.source = :source AND idx.source_id = :source_id AND idx.kind = :kind "
                " AND length(f.text) >= :min_chars ORDER BY idx.fts_rowid",
                {
                    "source": source,
                    "source_id": source_id,
                    "kind": DIALOGUE_KIND,
                    "min_chars": embedding.MIN_EMBED_CHARS,
                },
            )
        else:
            cursor = conn.execute(
                "SELECT page_index, bubble_id, text FROM comic_dialogues_fts"
                " WHERE source = :source AND source_id = :source_id AND kind = :kind"
                "  AND length(text) >= :min_chars ORDER BY rowid",
                {
                    "source": source,
                    "source_id": source_id,
                    "kind": DIALOGUE_KIND,
                    "min_chars": embedding.MIN_EMBED_CHARS,
                },
            )
        count = 0
        while rows := cursor.fetchmany(64):
            vectors = embedding.encode_documents([row["text"] for row in rows], expected_signature=model_signature)
            if vectors is None or vectors.shape != (len(rows), dim):
                raise RuntimeError(f"台词向量编码未完成，请重试: {source}/{source_id}")
            conn.executemany(
                "INSERT INTO staged_vectors VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    (
                        source,
                        source_id,
                        int(row["page_index"]),
                        str(row["bubble_id"]),
                        dim,
                        vectors[i].tobytes(),
                        int(time.time()),
                    )
                    for i, row in enumerate(rows)
                ),
            )
            count += len(rows)
        cursor.close()
        # 释放编码期间的读快照，再用短写事务校验并发布，旧任务不能覆盖新提交。
        conn.commit()
        conn.execute("BEGIN IMMEDIATE")
        current_meta = conn.execute(
            "SELECT source_signature FROM comic_ocr_sync_meta WHERE source = ? AND source_id = ?",
            (source, source_id),
        ).fetchone()
        if (current_meta["source_signature"] if current_meta else "") != source_signature:
            raise RuntimeError(f"编码期间台词索引发生变化，请重试: {source}/{source_id}")
        if embedding.model_signature() != model_signature:
            raise RuntimeError("编码期间语义模型发生变化，请重试")
        if (
            conn.execute("SELECT version FROM comic_dialogue_vectors_version WHERE id = 1").fetchone()[0]
            != vector_version
        ):
            raise RuntimeError(f"编码期间向量索引发生变化，请重试: {source}/{source_id}")
        conn.execute("DELETE FROM comic_dialogue_vectors WHERE source = ? AND source_id = ?", (source, source_id))
        conn.execute("INSERT INTO comic_dialogue_vectors SELECT * FROM staged_vectors")
        conn.execute(
            "UPDATE comic_ocr_sync_meta SET vector_source_signature = ?, vector_model_signature = ?, vector_error = '' "
            "WHERE source = ? AND source_id = ? AND source_signature = ?",
            (source_signature, model_signature, source, source_id, source_signature),
        )
        _bump_vector_version(conn)
    return count


def rebuild_dialogue_vectors() -> dict[str, Any]:
    """全库重建台词向量：编码器就绪时把每条对白重新过一遍模型。"""
    from .. import embedding

    dim = embedding.dim()
    if dim is None:
        return {"ok": False, "reason": "encoder_unavailable", "encoded": 0, "comics": 0}
    with get_dialogue_db() as conn:
        if _dialogue_index_in_sync(conn):
            books = conn.execute(
                "SELECT DISTINCT source, source_id FROM comic_dialogue_index WHERE kind = :kind",
                {"kind": DIALOGUE_KIND},
            ).fetchall()
        else:
            books = conn.execute(
                "SELECT DISTINCT source, source_id FROM comic_dialogues_fts WHERE kind = :kind",
                {"kind": DIALOGUE_KIND},
            ).fetchall()
    encoded = failed = 0
    for b in books:
        try:
            encoded += embed_comic_dialogues(b["source"], b["source_id"])
        except Exception as exc:
            failed += 1
            logger.warning("台词向量重建失败 %s/%s: %s", b["source"], b["source_id"], exc)
    logger.info("台词向量重建完成：%d 本 / %d 条", len(books), encoded)
    return {
        "ok": failed == 0,
        "reason": "partial_failure" if failed else "",
        "encoded": encoded,
        "comics": len(books),
        "dim": dim,
    }


_vector_status_local = threading.local()


def _vector_status(conn: sqlite3.Connection) -> tuple[dict[str, Any], tuple[Any, ...]]:
    """复用调用方的读快照检查向量状态；按线程连接隔离缓存并做写代数与 data_version 双重校验，零 BLOB 重复全扫。"""
    from .. import embedding

    dim = embedding.dim()
    model_signature = embedding.model_signature()
    db_path_str = str(get_dialogue_db_path())
    version = int(conn.execute("SELECT version FROM comic_dialogue_vectors_version WHERE id = 1").fetchone()[0])
    data_version = int(conn.execute("PRAGMA data_version").fetchone()[0])
    write_gen = get_dialogue_write_gen()
    cache_key = (
        get_active_dialogue_conn_seq(conn),
        db_path_str,
        version,
        write_gen,
        data_version,
        conn.total_changes,
        model_signature,
        dim,
    )

    cached: tuple[tuple[Any, ...], dict[str, Any], tuple[Any, ...]] | None = getattr(
        _vector_status_local, "entry", None
    )
    if cached is not None and cached[0] == cache_key:
        return dict(cached[1]), cached[2]

    # 走 idx_cdv_dim 覆盖索引：min(dim)/max(dim) 为 O(log N)，不触碰巨型 BLOB 数据页
    row = conn.execute(
        "SELECT count(*) AS n, min(dim) AS min_dim, max(dim) AS max_dim FROM comic_dialogue_vectors"
    ).fetchone()
    stored = int(row["n"] or 0)
    min_dim = int(row["min_dim"] or 0) if stored else 0
    max_dim = int(row["max_dim"] or 0) if stored else 0
    stored_dim = max_dim
    mismatched_model = (
        stored
        and conn.execute(
            "SELECT 1 FROM (SELECT DISTINCT source, source_id FROM comic_dialogue_vectors) v "
            "LEFT JOIN comic_ocr_sync_meta m USING (source, source_id) "
            "WHERE coalesce(m.vector_source_signature, '') = '' "
            "OR coalesce(m.vector_model_signature, '') = '' OR m.vector_model_signature != ? LIMIT 1",
            (model_signature,),
        ).fetchone()
    )
    if dim is None:
        reason = "encoder_unavailable"
    elif stored == 0:
        reason = "vectors_missing"
    elif min_dim != max_dim or stored_dim != dim:
        reason = "dim_mismatch"
    elif mismatched_model:
        reason = "model_mismatch"
    else:
        reason = ""
    status = {"available": reason == "", "reason": reason, "vectors": stored, "dim": stored_dim or (dim or 0)}
    stamp = (db_path_str, version, stored_dim, model_signature)
    _vector_status_local.entry = (cache_key, status, stamp)
    return dict(status), stamp


def dialogue_vector_status() -> dict[str, Any]:
    """馆长/本机使用的编码进度；不向访客搜索响应暴露全库或隐藏本数量。"""
    from .. import embedding

    with get_dialogue_db() as conn:
        conn.execute("BEGIN")
        status, stamp = _vector_status(conn)
        if _dialogue_index_in_sync(conn):
            eligible_cte = (
                "WITH eligible AS (SELECT DISTINCT source, source_id FROM comic_dialogue_index "
                "WHERE kind = ? AND text_len >= ?) "
            )
        else:
            eligible_cte = (
                "WITH eligible AS (SELECT DISTINCT source, source_id FROM comic_dialogues_fts "
                "WHERE kind = ? AND length(text) >= ?) "
            )
        progress = conn.execute(
            eligible_cte + "SELECT count(*) AS eligible_comics, "
            "coalesce(sum(m.vector_source_signature != m.source_signature OR m.vector_model_signature != ? "
            "OR m.source_signature IS NULL), 0) AS pending_comics, "
            "coalesce(sum(m.vector_error != ''), 0) AS failed_comics, "
            "coalesce(sum(m.vector_model_signature != '' AND m.vector_model_signature != ?), 0) AS model_mismatch_comics "
            "FROM eligible e LEFT JOIN comic_ocr_sync_meta m USING (source, source_id)",
            (DIALOGUE_KIND, embedding.MIN_EMBED_CHARS, stamp[3], stamp[3]),
        ).fetchone()
        unverified = conn.execute("SELECT coalesce(sum(unverified_pages), 0) FROM comic_ocr_sync_meta").fetchone()[0]
    status.update(dict(progress))
    status.update(complete=progress["pending_comics"] == 0, unverified_pages=unverified)
    return status


_VECTOR_CACHE: tuple[Any, ...] | None = None
_VECTOR_CACHE_LOCK = threading.Lock()
_VECTOR_CACHE_MAX_BYTES = 32 * 1024 * 1024
_VECTOR_SCAN_BATCH = 1024


def _bump_vector_version(conn: sqlite3.Connection) -> None:
    """向量和失效版本在同一事务提交。"""
    conn.execute("UPDATE comic_dialogue_vectors_version SET version = version + 1 WHERE id = 1")


def _vector_chunks(conn: sqlite3.Connection, stamp: tuple[Any, ...], dim: int, count: int):
    """小库缓存受预算约束，大库每次只读取一个块；单块拼接构建矩阵消除逐行 numpy 开销。"""
    import numpy as np

    global _VECTOR_CACHE
    estimated = count * (dim * 4 + 256)
    if estimated <= _VECTOR_CACHE_MAX_BYTES:
        with _VECTOR_CACHE_LOCK:
            cache = _VECTOR_CACHE
            if cache is None or cache[0] != stamp:
                keys: list[tuple[int, tuple[str, str, int, str]]] = []
                blobs: list[bytes] = []
                cursor = conn.execute(
                    "SELECT rowid, source, source_id, page_index, bubble_id, vec FROM comic_dialogue_vectors "
                    "WHERE dim = ? ORDER BY rowid",
                    (dim,),
                )
                while rows := cursor.fetchmany(_VECTOR_SCAN_BATCH):
                    for row in rows:
                        keys.append(
                            (
                                row[0],
                                (row[1], row[2], int(row[3]), str(row[4])),
                            )
                        )
                        blobs.append(row[5])
                if blobs:
                    matrix = np.frombuffer(b"".join(blobs), dtype=np.float32).reshape(len(blobs), dim).copy()
                else:
                    matrix = np.empty((0, dim), dtype=np.float32)
                cache = stamp, keys, matrix
                _VECTOR_CACHE = cache
        # 缓存命中直接一次返回整块矩阵，让 BLAS 单次矩阵乘完成全部点积
        yield cache[1], cache[2]
        return
    with _VECTOR_CACHE_LOCK:
        _VECTOR_CACHE = None
    cursor = conn.execute(
        "SELECT rowid, source, source_id, page_index, bubble_id, vec FROM comic_dialogue_vectors "
        "WHERE dim = ? ORDER BY rowid",
        (dim,),
    )
    while rows := cursor.fetchmany(_VECTOR_SCAN_BATCH):
        keys = [(row[0], (row[1], row[2], int(row[3]), str(row[4]))) for row in rows]
        matrix = np.frombuffer(b"".join(row[5] for row in rows), dtype=np.float32).reshape(len(rows), dim)
        yield keys, matrix


def search_dialogues_semantic(
    query: str,
    source: str | None = None,
    limit: int = 20,
    is_guest: bool = False,
    user_id: str = "",
) -> dict[str, Any]:
    """分块精确余弦召回，先过滤权限，再有界保留最佳画页；同分按入库顺序。

    状态、向量扫描及文字回表共享一个 SQLite 读快照，防止并发同步混用旧分数和新文字。
    仅缓存小库矩阵，权限每请求重新读取；大库以内存块及候选页预算换取额外磁盘读取。
    """
    import numpy as np

    from .. import embedding

    with get_dialogue_db() as conn:
        conn.execute("BEGIN")
        status, stamp = _vector_status(conn)
        if not status["available"]:
            return {"results": [], "available": False, "reason": status["reason"]}
        clean_query = (query or "").strip()
        if len(clean_query) < 2:
            return {"results": [], "available": True, "reason": "query_too_short"}
        qv = embedding.encode_query(clean_query, expected_signature=stamp[3])
        if qv is None:
            reason = "encoder_unavailable" if embedding.dim() is None else "model_mismatch"
            return {"results": [], "available": False, "reason": reason}
        if qv.shape != (status["dim"],):
            return {"results": [], "available": False, "reason": "dim_mismatch"}
        limit = max(1, min(int(limit), 100))
        fetch_limit = min(max(limit * 5, 50), 200)
        allowed = None
        if is_guest:
            with get_db() as shelf:
                allowed = {
                    (row[0], row[1])
                    for row in shelf.execute("SELECT source, source_id FROM comics_index WHERE hidden_from_guest = 0")
                }
        candidates: dict[tuple[str, str, int], tuple[float, int, tuple[str, str, int, str]]] = {}
        min_threshold = -math.inf
        for keys, matrix in _vector_chunks(conn, stamp, int(qv.shape[0]), status["vectors"]):
            if len(keys) == 0:
                continue
            scores = matrix @ qv
            if min_threshold > -math.inf:
                indices = np.flatnonzero(scores >= min_threshold)
                if len(indices) == 0:
                    continue
                iter_pairs = ((keys[int(i)], float(scores[int(i)])) for i in indices)
            elif len(keys) > fetch_limit * 8 and not source and allowed is None:
                # 整块矩阵无权限/源过滤时按降序分块早停：避免全量 Python 循环
                order = np.argsort(-scores, kind="stable")
                iter_pairs = ((keys[int(i)], float(scores[int(i)])) for i in order)
                for (rowid, key), score in iter_pairs:
                    if len(candidates) >= fetch_limit and score < min_threshold:
                        break
                    page_key = key[:3]
                    item = score, rowid, key
                    previous = candidates.get(page_key)
                    if previous is None or (item[0], -item[1]) > (previous[0], -previous[1]):
                        candidates[page_key] = item
                        if len(candidates) == fetch_limit:
                            min_threshold = min(v[0] for v in candidates.values())
                if len(candidates) > fetch_limit:
                    ranked_c = sorted(candidates.values(), key=lambda it: (-it[0], it[1]))[:fetch_limit]
                    candidates = {it[2][:3]: it for it in ranked_c}
                    min_threshold = ranked_c[-1][0]
                continue
            else:
                iter_pairs = ((k, float(s)) for k, s in zip(keys, scores.tolist(), strict=True))

            for (rowid, key), score in iter_pairs:
                if source and key[0] != source:
                    continue
                if allowed is not None and key[:2] not in allowed:
                    continue
                item = score, rowid, key
                page_key = key[:3]
                previous = candidates.get(page_key)
                if previous is None or (item[0], -item[1]) > (previous[0], -previous[1]):
                    candidates[page_key] = item

            if len(candidates) > fetch_limit:
                ranked_c = sorted(candidates.values(), key=lambda it: (-it[0], it[1]))[:fetch_limit]
                candidates = {it[2][:3]: it for it in ranked_c}
                min_threshold = ranked_c[-1][0]
            elif len(candidates) == fetch_limit:
                min_threshold = min(v[0] for v in candidates.values())

        hits = sorted(candidates.values(), key=lambda item: (-item[0], item[1]))
        pages = list({item[2][:3] for item in hits})
        texts = {}
        if pages:
            placeholders = ", ".join("(?, ?, ?)" for _ in pages)
            flat = [part for key in pages for part in key]
            if _dialogue_index_in_sync(conn):
                sql_back = (
                    "SELECT f.source, f.source_id, f.page_index, f.bubble_id, f.text, f.lang, f.box_json "
                    "FROM comic_dialogue_index idx "
                    "JOIN comic_dialogues_fts f ON f.rowid = idx.fts_rowid "
                    f"WHERE (idx.source, idx.source_id, idx.page_index) IN (VALUES {placeholders}) "
                    "AND idx.kind = ?"
                )
            else:
                clause = " OR ".join(["(f.source = ? AND f.source_id = ? AND f.page_index = ?)"] * len(pages))
                sql_back = (
                    "SELECT f.source, f.source_id, f.page_index, f.bubble_id, f.text, f.lang, f.box_json "
                    f"FROM comic_dialogues_fts f WHERE ({clause}) AND f.kind = ?"
                )
            for row in conn.execute(sql_back, [*flat, DIALOGUE_KIND]):
                texts[(row["source"], row["source_id"], int(row["page_index"]), str(row["bubble_id"]))] = row
        comics_map = _dialogue_comics_meta_map(sorted({item[2][:2] for item in hits}), user_id)
        book_fields_cache: dict[tuple[str, str], dict[str, Any]] = {}
        results = []
        for similarity, _, key in hits:
            row = texts.get(key)
            if row is None:
                continue
            book_key = key[:2]
            ci = comics_map.get(book_key)
            if is_guest and (ci is None or ci["hidden_from_guest"]):
                continue
            bf = book_fields_cache.get(book_key)
            if bf is None:
                bf = _dialogue_book_fields(key[0], key[1], ci)
                book_fields_cache[book_key] = bf
            raw_box = row["box_json"]
            results.append(
                {
                    "source": key[0],
                    "source_id": key[1],
                    **bf,
                    "page_index": key[2],
                    "bubble_id": row["bubble_id"],
                    "text": row["text"] or "",
                    "box": [] if (not raw_box or raw_box == "[]") else pydantic_core.from_json(raw_box),
                    "lang": row["lang"] or "zh",
                    "similarity": round(similarity, 4),
                }
            )
            if len(results) >= limit:
                break
        return {"results": results, "available": True, "reason": ""}


def _safe_json_list(raw: Any) -> list[Any]:
    """元数据里的 JSON 数组字段：脏值一律退化成空表，不为了它把整次检索打断。"""
    if not raw or raw == "[]":
        return []
    try:
        value = pydantic_core.from_json(raw) if isinstance(raw, (str, bytes)) else json.loads(raw)
    except Exception:
        return []
    return value if isinstance(value, list) else []


def _dialogue_book_fields(src: str, sid: str, ci: sqlite3.Row | None) -> dict[str, Any]:
    """台词检索结果里按书派生的字段，关键词与语义两个出口共用；元数据缺失时退回书号本身。"""
    cover_indices = _safe_json_list(ci["cover_indices_json"]) if ci else []
    return {
        "display_id": ci["display_id"] if ci and ci["display_id"] else sid,
        "title": ci["title"] if ci and ci["title"] else sid,
        "cover": f"/api/library/{src}/{sid}/covers/{cover_indices[0] if cover_indices else 0}/file",
        "authors": _safe_json_list(ci["authors_json"]) if ci else [],
    }


def cleanup_orphan_comic_dialogues(data_dir: Path | None = None) -> int:
    """清理已从磁盘物理删除但仍残留在 FTS5、向量与元数据中的孤儿对白索引。"""
    if data_dir is None:
        data_dir = get_data_dir()
    data_resolved = data_dir.resolve()
    with get_dialogue_db() as conn:
        rows = conn.execute("SELECT DISTINCT source, source_id FROM comic_dialogues_fts").fetchall()

    to_delete: list[tuple[str, str]] = []
    for r in rows:
        src, sid = r["source"], r["source_id"]
        candidates = [
            data_resolved / "library" / src / sid,
            data_resolved / src / sid,
        ]
        if not any(c.is_dir() for c in candidates):
            to_delete.append((src, sid))

    if not to_delete:
        return 0

    with get_dialogue_db() as conn:
        for src, sid in to_delete:
            _delete_book_fts_rows(conn, src, sid)
            conn.execute("DELETE FROM comic_ocr_sync_meta WHERE source = ? AND source_id = ?", (src, sid))
            conn.execute("DELETE FROM comic_dialogue_vectors WHERE source = ? AND source_id = ?", (src, sid))
            logger.info("Cleaned orphan dialogue index for deleted comic %s/%s", src, sid)
        _bump_vector_version(conn)
    return len(to_delete)


def _parse_metric_count(value: Any) -> int | None:
    """把 provider 侧的 "209K" / "9.9M" / "102" / "" 解析成整数；解析不出来回报 None。

    `comics_index.views` / `likes` 是上游站点的展示字符串，不是数字列。认不出就当"没有这个信号"，
    绝不当成 0：本地导入的本子没有站点热度，算成 0 阅读量等于替它们编一个。
    """
    text = str(value or "").strip().replace(",", "")
    if not text:
        return None
    m = _METRIC_COUNT_RE.fullmatch(text)
    if not m:
        return None
    multiplier = {"": 1, "k": 1_000, "m": 1_000_000}[m.group(2).lower()]
    return int(float(m.group(1)) * multiplier)


def search_dialogues(
    query: str,
    source: str | None = None,
    limit: int = 20,
    is_guest: bool = False,
    user_id: str = "",
) -> list[dict[str, Any]]:
    """Search the dialogue FTS index, ordered by relevance fused with library signals and
    aggregated to page level.

    Short queries (< 2 chars) are blocked immediately to prevent unindexed table scans.
    Only `dialogue` rows surface here: 书名页/版权页/后记等副文本照样入库（kind='paratext'，
    供取料与语义召回使用），但它们不是台词，不该出现在台词检索结果里。

    Args:
        query: Full-text search string (folded once by `to_simplified`, matching the indexed `text_norm`).
        source: Optional source filter.
        limit: Maximum number of matched pages to return (1..100, default 20).
        is_guest: When True, filters out dialogue results from hidden_from_guest comics.
        user_id: Viewer identity used **for ordering only** — its favorites/reading progress
            feed the business signals below. Empty string or a user with no history simply
            yields zero lift, which is the "无信号退回纯相关度" case.

    Returns:
        One entry per matched page (at most `limit`), each carrying the page's best-scoring
        bubble as the representative snippet/box, `other_boxes` with up to `MAX_PAGE_BOXES - 1`
        further matched bubbles on that page for the reader to outline at once, plus
        `bubble_count` — how many bubbles on that page matched within the fetched candidate
        pool (not a corpus-wide total) — and `rank_score`, the representative bubble's relevance
        min-max normalized **within the caller-visible rows of this candidate pool** (0..1, higher
        is more relevant; only comparable inside one query, never across queries).
        3+ 字符的查询走 text_norm 上的 trigram 倒排并按 bm25 排序；2 字查询产不出任何
        trigram token，只能走 LIKE 扫描（按 词频 ÷ 文本长度 近似排序，即 bm25 中真正
        区分候选的那两项）。两条都在归一列上比，所以繁简输入命中同一批语料。

        截断留谁由 `rank_score` 加业务信号决定（推导见 `_rank_dialogue_pages` 与 ADR 0017 决策 9）。
        `bubble_count` 与身份无关；`rank_score` 的标尺只取调用者看得见的行，访客与馆长可能拿到
        不同的分数与顺序（错题本 #139 的保密例外）。
    """
    clean_query = query.strip()
    # 短词全表扫描防爆守卫：少于 2 个字符直接阻断，杜绝无索引全表扫描
    if len(clean_query) < 2:
        return []

    # 只认一个归一 needle：写入侧已折成简体，查询走同一张 1:1 表自然汇合（ADR 0017 2026-09-23 修订）
    needle = to_simplified(clean_query)
    limit = max(1, min(int(limit), 100))

    diag_rows: list[sqlite3.Row] = []
    # 候选池不按身份分档：bubble_count 是池内计数，池大小不同，同一页在两种身份下的命中数就不同
    fetch_limit = min(max(limit * 5, 50), 200)

    with get_dialogue_db() as conn:
        source_filter = " AND f.source = :source" if source is not None else ""
        if len(needle) >= 3:
            # 只有走 MATCH 的这一支有 bm25 分数可用；trigram 索引键是三字窗口，
            # 故 2 字 needle 进不了倒排、只能走下面的 LIKE。3 字以上 MATCH 为空就是真没有：
            # trigram 覆盖全部三字子串，LIKE 再扫一遍全表也只会同样 0 行。
            # bm25 越相关越负，这里取负换成"越大越相关"，与 LIKE 那条同向，才能叠业务信号。
            # 命中的是归一列，摘要由 _make_snippet 在原文上定位，不用 SQL snippet()。
            match_params: dict[str, Any] = {
                "needle": '"' + needle.replace('"', '""') + '"',
                "kind": DIALOGUE_KIND,
                "fetch_limit": fetch_limit,
            }
            if source is not None:
                match_params["source"] = source
            if _dialogue_index_in_sync(conn):
                # 延迟物化：借助伴生 B-Tree 索引过滤 kind/source 并仅排序 rowid+rank+page+bubble，
                # 避免把数千命中行的 text/text_norm/box_json 全部装进 Temp B-Tree 排序器
                idx_src_filter = " AND idx.source = :source" if source is not None else ""
                sql_match = f"""
                    WITH top_hits AS (
                        SELECT f.rowid AS rid, -f.rank AS rank_score, idx.page_index, idx.bubble_id
                        FROM comic_dialogues_fts f
                        JOIN comic_dialogue_index idx ON idx.fts_rowid = f.rowid
                        WHERE f.text_norm MATCH :needle
                          AND idx.kind = :kind
                          {idx_src_filter}
                        ORDER BY f.rank ASC, idx.page_index, idx.bubble_id
                        LIMIT :fetch_limit
                    )
                    SELECT
                        f.source,
                        f.source_id,
                        f.page_index,
                        f.bubble_id,
                        f.text,
                        f.text_norm,
                        f.lang,
                        f.box_json,
                        t.rank_score
                    FROM top_hits t
                    JOIN comic_dialogues_fts f ON f.rowid = t.rid
                    ORDER BY t.rank_score DESC, t.page_index, t.bubble_id
                """
            else:
                sql_match = f"""
                    SELECT
                        f.source,
                        f.source_id,
                        f.page_index,
                        f.bubble_id,
                        f.text,
                        f.text_norm,
                        f.lang,
                        f.box_json,
                        -f.rank AS rank_score
                    FROM comic_dialogues_fts f
                    WHERE f.text_norm MATCH :needle
                      AND f.kind = :kind
                      {source_filter}
                    ORDER BY f.rank ASC, f.page_index, f.bubble_id
                    LIMIT :fetch_limit
                """
            try:
                diag_rows = conn.execute(sql_match, match_params).fetchall()
            except sqlite3.OperationalError:
                # 含 NUL 这类 FTS5 解析不了的查询：当作无命中，不让检索端点 500
                diag_rows = []
        else:
            # :like 是带通配的匹配式，:term 是数出现次数的原串，不能共用一个绑定。
            # LIKE 不分 ASCII 大小写而 replace() 分，所以两边都折成小写再数（lower() 只折 ASCII，长度不变）。
            params: dict[str, Any] = {
                "like": f"%{_escape_like(needle)}%",
                "term": needle.translate(_ASCII_LOWER),
                "kind": DIALOGUE_KIND,
                "fetch_limit": fetch_limit,
            }
            if source is not None:
                params["source"] = source
            # 2 字查询没有 bm25 可用，手工补上其中真正区分候选的两项：词频 ÷ 文本长度
            # （IDF 对同一次查询是常数，省略）。ORDER BY 复用 rank_score 别名避免重复执行 replace(lower(...))。
            like_rank = (
                "(CAST(length(f.text_norm) - length(replace(lower(f.text_norm), :term, '')) AS REAL)"
                " / max(length(f.text_norm), 1))"
            )
            sql_like = f"""
                SELECT
                    f.source,
                    f.source_id,
                    f.page_index,
                    f.bubble_id,
                    f.text,
                    f.text_norm,
                    f.lang,
                    f.box_json,
                    {like_rank} AS rank_score
                FROM comic_dialogues_fts f
                WHERE (f.text_norm LIKE :like ESCAPE '\\')
                  AND f.kind = :kind
                  {source_filter}
                ORDER BY rank_score DESC, f.page_index, f.bubble_id
                LIMIT :fetch_limit
            """
            diag_rows = conn.execute(sql_like, params).fetchall()

    if not diag_rows:
        return []

    unique_keys = list({(r["source"], r["source_id"]) for r in diag_rows})
    comics_map = _dialogue_comics_meta_map(unique_keys, user_id)

    # 聚合到页：diag_rows 已按相关度降序，某页首次出现的那条即该页最高分代表句，
    # 之后再出现的同页气泡只累加命中数，不另起一行（检索单元是气泡，展示单元是页）。
    # bubble_count 因此是候选池（fetch_limit 行）内的计数，不是全库该页命中总数。
    # 这里不按 limit 收口：聚完的全部页才是排名的候选集，先截断再融合等于让 bm25 独裁。
    page_hits: dict[tuple[str, str, int], dict[str, Any]] = {}
    book_fields_cache: dict[tuple[str, str], dict[str, Any]] = {}
    visible_scores: list[float] = []
    for r in diag_rows:
        src, sid = r["source"], r["source_id"]
        book_key = (src, sid)
        ci = comics_map.get(book_key)
        if is_guest and ci and ci["hidden_from_guest"]:
            continue
        if is_guest and not ci:
            continue
        visible_scores.append(float(r["rank_score"]))

        page_idx = int(r["page_index"])
        # 唯一的写入口 sync_comic_dialogues 已把 box 归一成 4 个有限数值或空表，读侧不再重复校验
        raw_box = r["box_json"]
        box: list[float] = [] if (not raw_box or raw_box == "[]") else pydantic_core.from_json(raw_box)

        key = (src, sid, page_idx)
        hit = page_hits.get(key)
        if hit is not None:
            hit["bubble_count"] += 1
            # 同页其余命中气泡按相关度顺序补足，供阅读器一次画全；上限外的高频页只多算计数
            extra: list[list[float]] = hit["other_boxes"]
            if box and len(extra) < MAX_PAGE_BOXES - 1:
                extra.append(box)
            continue
        bf = book_fields_cache.get(book_key)
        if bf is None:
            bf = _dialogue_book_fields(src, sid, ci)
            book_fields_cache[book_key] = bf
        raw_text = r["text"] or ""
        page_hits[key] = {
            "source": src,
            "source_id": sid,
            **bf,
            "page_index": page_idx,
            "bubble_id": r["bubble_id"],
            "bubble_count": 1,
            "text": raw_text,
            "snippet": _make_snippet(raw_text, r["text_norm"] or "", needle),
            "box": box,
            "other_boxes": [],
            "lang": r["lang"] or "zh",
            "rank_score": float(r["rank_score"]),
        }

    pages = list(page_hits.values())
    if not pages:
        return []
    # 归一标尺只取调用者看得见的那些候选行的极值：若把隐藏本的行也算进去，访客看到的最高分
    # 一旦低于 1.0，就等于告诉他"某本对你隐藏的书里有更贴切的这句话"（错题本 #139 的保密例外）。
    # 代价是同一句查询，访客与馆长拿到的 rank_score 可能不同；它本就只在本次候选内部可比。
    pool_lo = min(visible_scores)
    pool_hi = max(visible_scores)
    return _rank_dialogue_pages(pages, comics_map, pool_lo, pool_hi)[:limit]


# 业务信号权重：四项合计封顶 0.5，也就是相关度差 0.5 以上翻不了盘（见 _rank_dialogue_pages）
DIALOGUE_SIGNAL_WEIGHTS = {"heat": 0.15, "favorite": 0.15, "finished": 0.10, "recent": 0.10}
# "最近阅读"的衰减窗口：30 天前读过的就不再算新
DIALOGUE_RECENT_WINDOW_DAYS = 30.0


def _comic_signals(ci: sqlite3.Row | None, now: float) -> tuple[float | None, float, float, float]:
    """从 comics_index 的一行读出四项业务信号的原始值：热度原始分、完读率、收藏、最近阅读衰减。

    返回的热度是 `log10(1+views) + log10(1+likes)` 的未归一原始值，`None` 表示这本没有热度可谈
    （本地导入的本子 views/likes 都是空串）；后三项天然是 0..1，不需要再归一。
    """
    if ci is None:
        return None, 0.0, 0.0, 0.0
    views = _parse_metric_count(ci["views"])
    likes = _parse_metric_count(ci["likes"])
    heat = None if (views is None and likes is None) else math.log10(1 + (views or 0)) + math.log10(1 + (likes or 0))
    page_count = int(ci["page_count"] or 0)
    last_page = int(ci["last_page"] or 0)
    finished = min(1.0, last_page / page_count) if page_count > 0 and last_page > 0 else 0.0
    favorite = 1.0 if ci["is_favorite"] else 0.0
    progress_at = ci["progress_at"]
    recent = 0.0
    if progress_at:
        days = max(0.0, (now - float(progress_at)) / 86400.0)
        recent = max(0.0, 1.0 - days / DIALOGUE_RECENT_WINDOW_DAYS)
    return heat, finished, favorite, recent


def _rank_dialogue_pages(
    pages: list[dict[str, Any]],
    comics_map: dict[tuple[str, str], sqlite3.Row],
    pool_lo: float,
    pool_hi: float,
    now: float | None = None,
) -> list[dict[str, Any]]:
    """先把相关度按候选池极值 min-max 归一，再叠业务信号，按最终分降序回报（同分保持原次序）。

    为什么必须叠：2 字查询的"词频 ÷ 文本长度"很粗，前几十名常整片打平，不叠信号的话截断留谁
    只由偶然次序决定（ADR 0017 决策 9）。

    `pool_lo` / `pool_hi` 是调用者**看得见的候选行**的极值（调用方已按身份过滤，理由见调用处），
    页级代表分恒落在该区间内，所以 `rank_score` 稳定在 0..1。

    四项信号（权重见 `DIALOGUE_SIGNAL_WEIGHTS`）：热度取 `views`/`likes` 对数后在**本次池内出现过的
    那些书**之间 min-max（跨池、跨查询的绝对值没有可比性）；完读率与收藏来自本人的阅读进度与收藏；
    最近阅读按 30 天线性衰减。全部是非负抬升且合计 ≤ 0.5，所以业务信号只在相关度接近时决定成败，
    不会把一本明显不相关的本子顶上来；没有任何信号时抬升恒为 0，顺序就退回纯相关度。
    """
    if not pages:
        return pages
    if now is None:
        now = time.time()

    span = pool_hi - pool_lo
    for p in pages:
        # 两条检索路径的原始分量纲完全不同（MATCH 支是取负后的 bm25，LIKE 支是词频÷文本长度），
        # 只有先在同一池内归一，才加得动后面那些 0..1 的信号
        p["rank_score"] = 1.0 if span <= 0 else (p["rank_score"] - pool_lo) / span

    weights = DIALOGUE_SIGNAL_WEIGHTS
    book_signals: dict[tuple[str, str], tuple[float | None, float, float, float]] = {}
    for p in pages:
        key = (p["source"], p["source_id"])
        book_signals.setdefault(key, _comic_signals(comics_map.get(key), now))
    heat_values = [s[0] for s in book_signals.values() if s[0] is not None]
    heat_lo = min(heat_values) if heat_values else 0.0
    heat_span = (max(heat_values) - heat_lo) if heat_values else 0.0

    ranked: list[tuple[float, int, dict[str, Any]]] = []
    for i, p in enumerate(pages):
        heat, finished, favorite, recent = book_signals[(p["source"], p["source_id"])]
        heat_norm = 0.0 if heat is None or heat_span <= 0 else (heat - heat_lo) / heat_span
        lift = (
            weights["heat"] * heat_norm
            + weights["favorite"] * favorite
            + weights["finished"] * finished
            + weights["recent"] * recent
        )
        ranked.append((p["rank_score"] + lift, i, p))
    # 显式带原次序做第二键：sort 稳定，但这里要的是"同分 = 归一前谁先到谁在前"
    ranked.sort(key=lambda t: (-t[0], t[1]))
    return [t[2] for t in ranked]


STORY_CONTEXT_MAX_LINES = 400
STORY_CONTEXT_MAX_PAGES = 200


def get_story_context(
    source: str,
    source_id: str,
    page_start: int,
    page_end: int,
    budget_lines: int = 120,
) -> dict[str, Any]:
    """按页码区间取原始台词物料，供下游生成管线使用（与台词检索同为一份索引的另一个出口）。

    按 `(page_index, reading_order)` 的剧情原序给连续切片：不收关键词、不吐展示态字段，撞预算必须回报
    `truncated`；`reading_order` 有空洞、不输出 `speaker`。边界纪律与已知限制见 ADR 0017 决策 8。

    Args:
        source: 图源平台标识（如 'jm' | 'local' | 'picacg'）。
        source_id: 作品唯一 ID；与 source 组成复合键，单靠它不唯一定位一本书。
        page_start: 起始全局页号（1 起，含）。
        page_end: 结束全局页号（含）。
        budget_lines: 预算行数，即本次最多返回多少条台词。

    Returns:
        {'lines': [{'line_id', 'page_index', 'reading_order', 'text'}],
         'boxes': [{'line_id', 'box'}],
         'truncated': bool, 'budget_lines': int, 'requested_pages': [p0, p1]}
        `truncated` 为真表示区间内还有没返回的内容：要么预算用尽，要么页跨度被夹到 200 页。
        `requested_pages` 是实际覆盖的页区间，跨度被夹时比请求的短，下游据它接着往后取。
    """
    source, source_id = _dialogue_key(source, source_id)
    p0 = max(1, int(page_start))
    p1 = max(p0, int(page_end))
    # 区间上限先夹页号，再夹预算：一次取料最多跨 200 页 / 400 行，杜绝"整本书一把梭"
    pages_clamped = p1 > p0 + STORY_CONTEXT_MAX_PAGES - 1
    p1 = min(p1, p0 + STORY_CONTEXT_MAX_PAGES - 1)
    budget = max(1, min(int(budget_lines), STORY_CONTEXT_MAX_LINES))

    with get_dialogue_db() as conn:
        ctx_params = {
            "source": source,
            "source_id": source_id,
            "p0": p0,
            "p1": p1,
            "kind": DIALOGUE_KIND,
            "cap": budget + 1,
        }
        if _dialogue_index_in_sync(conn):
            rows = conn.execute(
                """
                SELECT f.page_index, f.bubble_id, f.reading_order, f.text, f.box_json
                FROM comic_dialogue_index idx
                JOIN comic_dialogues_fts f ON f.rowid = idx.fts_rowid
                WHERE idx.source = :source AND idx.source_id = :source_id
                  AND idx.kind = :kind
                  AND idx.page_index BETWEEN :p0 AND :p1
                ORDER BY idx.page_index, idx.reading_order, idx.bubble_id
                LIMIT :cap
                """,
                ctx_params,
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT page_index, bubble_id, reading_order, text, box_json
                FROM comic_dialogues_fts
                WHERE source = :source AND source_id = :source_id
                  AND page_index BETWEEN :p0 AND :p1
                  AND kind = :kind
                ORDER BY page_index, reading_order, bubble_id
                LIMIT :cap
                """,
                ctx_params,
            ).fetchall()

    truncated = len(rows) > budget or pages_clamped
    lines: list[dict[str, Any]] = []
    boxes: list[dict[str, Any]] = []
    for r in rows[:budget]:
        page_index = int(r["page_index"])
        line_id = f"{page_index}:{r['bubble_id']}"
        lines.append(
            {
                "line_id": line_id,
                "page_index": page_index,
                "reading_order": int(r["reading_order"]),
                "text": r["text"],
            }
        )
        raw_box = r["box_json"]
        box = [] if (not raw_box or raw_box == "[]") else pydantic_core.from_json(raw_box)
        if box:
            boxes.append({"line_id": line_id, "box": box})

    return {
        "lines": lines,
        "boxes": boxes,
        "truncated": truncated,
        "budget_lines": budget,
        "requested_pages": [p0, p1],
    }
