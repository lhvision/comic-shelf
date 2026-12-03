from __future__ import annotations

import io
import json
import logging
import re
import struct
import time
import urllib.error
import urllib.request
import uuid
from typing import Any

from PIL import Image, ImageOps

from .config import IMSEARCH_URL
from .models import ImageSearchItem
from .providers.base import is_avif_bytes

logger = logging.getLogger("paper_room.imsearch")

# Bypass local system/environment HTTP proxies (e.g. Clash, v2ray) for direct Sidecar communication
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

_status_cache: dict[str, tuple[float, bool]] = {}  # base_url -> (timestamp, available)
_STATUS_CACHE_TTL = 3.0  # seconds
_STATUS_CACHE_MAX_ENTRIES = 16

MAX_SEARCH_IMAGE_SIZE = 15 * 1024 * 1024  # 15MB
_MAX_AVIF_DIMENSION = 65535
_DEFAULT_MAX_IMAGE_PIXELS = 89_478_485


def _transcode_avif_for_imsearch(image_bytes: bytes) -> bytes:
    """Transcode AVIF bytes to RGB JPEG in memory so OpenCV-backed imsearch can decode them."""
    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            w, h = int(img.size[0]), int(img.size[1])
            max_pixels = Image.MAX_IMAGE_PIXELS or _DEFAULT_MAX_IMAGE_PIXELS
            if not (1 <= w <= _MAX_AVIF_DIMENSION and 1 <= h <= _MAX_AVIF_DIMENSION and w * h <= max_pixels):
                raise ValueError("AVIF 图片尺寸异常或超过像素上限")
            if getattr(img, "is_animated", False):
                img.seek(0)
            img = ImageOps.exif_transpose(img)
            if img.mode != "RGB":
                img = img.convert("RGB")
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=92)
            return buf.getvalue()
    except ValueError:
        raise
    except (Image.DecompressionBombError, OSError, SyntaxError, RuntimeError, TypeError, struct.error) as exc:
        raise ValueError(f"无法解码 AVIF 图片：{exc}") from exc


def is_valid_search_image(data: bytes) -> bool:
    """Validate whether uploaded bytes match known image magic headers."""
    return (
        data.startswith(
            (
                b"\xff\xd8\xff",  # JPEG
                b"\x89PNG\r\n\x1a\n",  # PNG
                b"GIF87a",  # GIF
                b"GIF89a",
                b"BM",  # BMP
            )
        )
        or (data.startswith(b"RIFF") and data[8:12] == b"WEBP")  # WebP
        or is_avif_bytes(data)  # AVIF
    )


# Match library/<source>/<source_id>/covers/<num>.<ext>
# or library/<source>/<source_id>/covers/chapters/<chapter_id>.<ext>
# or library/<source>/<source_id>/(pages|thumbs)/.../<num>.<ext>
_COVER_PATTERN = re.compile(
    r"library[/\\](?P<source>[^/\\]+)[/\\](?P<source_id>[^/\\]+)[/\\]covers[/\\](?:chapters[/\\])?(?P<num>\d+)\.[a-zA-Z0-9]+$"
)
_PAGE_PATTERN = re.compile(
    r"library[/\\](?P<source>[^/\\]+)[/\\](?P<source_id>[^/\\]+)[/\\](?:pages|thumbs)[/\\](?:[^/\\]+[/\\])*(?P<num>\d+)\.[a-zA-Z0-9]+$"
)


def parse_imsearch_path(raw_path: str) -> tuple[str, str, int, bool] | None:
    """Extract (source, source_id, page_index, is_cover) from an image file path."""
    match = _COVER_PATTERN.search(raw_path)
    if match:
        return match.group("source"), match.group("source_id"), 1, True
    match = _PAGE_PATTERN.search(raw_path)
    if match:
        return match.group("source"), match.group("source_id"), int(match.group("num")), False
    return None


def _set_status_cache(base_url: str, entry: tuple[float, bool]) -> None:
    if len(_status_cache) >= _STATUS_CACHE_MAX_ENTRIES:
        _status_cache.clear()
    _status_cache[base_url] = entry


def check_imsearch_status(base_url: str = IMSEARCH_URL, use_cache: bool = True) -> dict[str, Any]:
    """Check whether the external imsearch sidecar is reachable (cached with 3s TTL)."""
    now = time.monotonic()
    if use_cache:
        cached = _status_cache.get(base_url)
        if cached is not None and (now - cached[0]) < _STATUS_CACHE_TTL:
            return {"available": cached[1]}

    try:
        req = urllib.request.Request(f"{base_url}/metrics", method="GET")
        with _opener.open(req, timeout=1.5) as resp:
            is_avail = resp.status == 200
            _set_status_cache(base_url, (now, is_avail))
            return {"available": is_avail}
    except Exception as e:
        logger.debug("Imsearch sidecar not available: %s", e)
        _set_status_cache(base_url, (now, False))
        return {"available": False}


def search_imsearch(image_bytes: bytes, base_url: str = IMSEARCH_URL) -> list[ImageSearchItem]:
    """Send image query to imsearch server and parse results."""
    if is_avif_bytes(image_bytes):
        image_bytes = _transcode_avif_for_imsearch(image_bytes)
    try:
        boundary = f"----PaperRoomBoundary{uuid.uuid4().hex}"
        header = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="query.jpg"\r\n'
            f"Content-Type: image/jpeg\r\n\r\n"
        ).encode()
        footer = f"\r\n--{boundary}--\r\n".encode()
        body = header + image_bytes + footer

        req = urllib.request.Request(
            f"{base_url}/search",
            data=body,
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "Content-Length": str(len(body)),
            },
            method="POST",
        )

        with _opener.open(req, timeout=10.0) as resp:
            if resp.status != 200:
                logger.warning("imsearch returned status %s", resp.status)
                return []
            raw_text = resp.read().decode("utf-8")

        data = json.loads(raw_text)
        raw_results = data.get("result", [])

        # Deduplicate matches per (source, source_id, page_index), retaining the highest score
        seen: dict[tuple[str, str, int, bool], float] = {}
        for item in raw_results:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                raw_score, path_str = float(item[0]), str(item[1])
                # Normalize 0..100 percentage score to 0..1 range
                score = raw_score / 100.0 if raw_score > 1.0 else raw_score
                # Discard low-confidence noise (<35%)
                if score < 0.35:
                    continue
                parsed = parse_imsearch_path(path_str)
                if parsed:
                    key = parsed
                    if key not in seen or score > seen[key]:
                        seen[key] = score

        results: list[ImageSearchItem] = [
            ImageSearchItem(
                source=src,
                source_id=sid,
                page_index=p_idx,
                is_cover=is_cov,
                score=round(sc, 4),
            )
            for (src, sid, p_idx, is_cov), sc in seen.items()
        ]
        # Sort descending by match score
        results.sort(key=lambda r: r.score, reverse=True)

        # Lowe's ratio & margin filter: discard candidates far weaker than the best match
        if results:
            top_score = results[0].score
            min_threshold = max(0.40, top_score * 0.80)
            results = [r for r in results if r.score >= min_threshold]

        return results
    except Exception as e:
        logger.warning("Failed to search image with imsearch: %s", e)
        return []
