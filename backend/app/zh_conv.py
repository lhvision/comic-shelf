"""Simplified and Traditional Chinese bidirectional conversion utilities for dialogue FTS.

This module provides zero-external-dependency, high-performance bidirectional Chinese
conversion for Dialogue Full-Text Search (SQLite FTS5 Trigram).

Mapping data is decoupled into a compressed binary asset (`app/assets/zh_tables.dat`),
loaded lazily into memory upon first call, ensuring instant module import (<1ms) and
preventing IDE syntax highlighting/LSP lag from giant raw string literals.
"""

from __future__ import annotations

import threading
import zlib
from functools import lru_cache
from pathlib import Path

_ASSET_PATH = Path(__file__).resolve().parent / "assets" / "zh_tables.dat"

_INIT_LOCK = threading.Lock()
_S2T_TABLE: dict[int, int] | None = None
_T2S_TABLE: dict[int, int] | None = None
_CACHE_MAX_LEN = 256


def _load_tables() -> tuple[dict[int, int], dict[int, int]]:
    """Lazily load and parse compressed Simplified <-> Traditional translation tables."""
    global _S2T_TABLE, _T2S_TABLE
    if _S2T_TABLE is not None and _T2S_TABLE is not None:
        return _S2T_TABLE, _T2S_TABLE

    with _INIT_LOCK:
        if _S2T_TABLE is not None and _T2S_TABLE is not None:
            return _S2T_TABLE, _T2S_TABLE

        if not _ASSET_PATH.exists():
            raise FileNotFoundError(f"Chinese conversion tables asset not found at {_ASSET_PATH}.")

        raw_data = _ASSET_PATH.read_bytes()
        decompressed = zlib.decompress(raw_data).decode("utf-8")
        st_blob, ts_blob = decompressed.split("\n", 1)

        _S2T_TABLE = str.maketrans(st_blob[0::2], st_blob[1::2])
        _T2S_TABLE = str.maketrans(ts_blob[0::2], ts_blob[1::2])
        return _S2T_TABLE, _T2S_TABLE


@lru_cache(maxsize=4096)
def _to_traditional_cached(text: str) -> str:
    s2t = _S2T_TABLE
    if s2t is None:
        s2t, _ = _load_tables()
    return text.translate(s2t)


@lru_cache(maxsize=4096)
def _to_simplified_cached(text: str) -> str:
    t2s = _T2S_TABLE
    if t2s is None:
        _, t2s = _load_tables()
    return text.translate(t2s)


@lru_cache(maxsize=2048)
def _expand_variants_cached(clean_q: str) -> tuple[str, ...]:
    variants: list[str] = [clean_q]
    s_ver = _to_simplified_cached(clean_q)
    t_ver = _to_traditional_cached(clean_q)
    if s_ver and s_ver not in variants:
        variants.append(s_ver)
    if t_ver and t_ver not in variants:
        variants.append(t_ver)
    return tuple(variants)


def to_traditional(text: str) -> str:
    """Convert simplified Chinese characters to traditional."""
    if not text:
        return ""
    if len(text) <= _CACHE_MAX_LEN:
        return _to_traditional_cached(text)
    s2t = _S2T_TABLE
    if s2t is None:
        s2t, _ = _load_tables()
    return text.translate(s2t)


def to_simplified(text: str) -> str:
    """Convert traditional Chinese characters to simplified."""
    if not text:
        return ""
    if len(text) <= _CACHE_MAX_LEN:
        return _to_simplified_cached(text)
    t2s = _T2S_TABLE
    if t2s is None:
        _, t2s = _load_tables()
    return text.translate(t2s)


def expand_search_variants(query: str) -> list[str]:
    """Expand query into simplified and traditional variants for 100% recall."""
    clean_q = query.strip()
    if not clean_q:
        return []
    if len(clean_q) <= _CACHE_MAX_LEN:
        return list(_expand_variants_cached(clean_q))
    variants: list[str] = [clean_q]
    s_ver = to_simplified(clean_q)
    t_ver = to_traditional(clean_q)
    if s_ver and s_ver not in variants:
        variants.append(s_ver)
    if t_ver and t_ver not in variants:
        variants.append(t_ver)
    return variants
