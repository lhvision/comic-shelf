from __future__ import annotations

import json
import logging
import os
import queue
import time
from abc import ABC, abstractmethod
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urljoin, urlparse

from ..diagnostics import sanitize_proxy_url
from ..models import DiscoveryItem, FetchedComic, RemotePage

logger = logging.getLogger("paper_room.provider.base")

MAX_REMOTE_PAGE_BYTES = 50 * 1024 * 1024
MAX_REMOTE_COVER_BYTES = 10 * 1024 * 1024
_AVIF_BRANDS = (b"avif", b"avis")
_MAX_FTYP_BOX_SCAN = 4096
_REDIRECT_STATUS_CODES = frozenset({301, 302, 303, 307, 308})
_CROSS_ORIGIN_SENSITIVE_HEADERS = frozenset({"authorization", "cookie", "proxy-authorization"})


def _close_response(resp: Any) -> None:
    close_fn = getattr(resp, "close", None)
    if callable(close_fn):
        try:
            close_fn()
        except Exception:
            pass


def read_bounded_response(resp: Any, max_bytes: int = MAX_REMOTE_PAGE_BYTES) -> bytes:
    """Read a streaming or buffered HTTP response with strict Content-Length and cumulative byte ceilings."""
    resp_headers = getattr(resp, "headers", None)
    if resp_headers is not None and hasattr(resp_headers, "get"):
        raw_cl = resp_headers.get("Content-Length") or resp_headers.get("content-length")
        if raw_cl is not None:
            try:
                cl_val = int(str(raw_cl).strip())
            except TypeError, ValueError:
                cl_val = -1
            if cl_val > max_bytes:
                _close_response(resp)
                raise RuntimeError(f"远端响应体积超出安全上限 ({cl_val} > {max_bytes}B)")

    raw_content = getattr(resp, "content", None)
    is_live_stream = isinstance(getattr(resp, "queue", None), queue.Queue)
    if not is_live_stream and isinstance(raw_content, bytes | bytearray):
        if len(raw_content) > 0 or not callable(getattr(resp, "iter_content", None)):
            if len(raw_content) > max_bytes:
                _close_response(resp)
                raise RuntimeError(f"远端响应体积超出安全上限 ({len(raw_content)} > {max_bytes}B)")
            return bytes(raw_content)

    iter_fn = getattr(resp, "iter_content", None)
    if not callable(iter_fn):
        return bytes(raw_content) if isinstance(raw_content, bytes | bytearray) else b""

    chunks: list[bytes] = []
    total = 0
    try:
        for chunk in iter_fn():
            if not chunk:
                continue
            buf = bytes(chunk)
            total += len(buf)
            if total > max_bytes:
                _close_response(resp)
                raise RuntimeError(f"远端响应流式传输超出安全上限 (>{max_bytes}B)")
            chunks.append(buf)
    finally:
        _close_response(resp)

    body = b"".join(chunks)
    try:
        resp.content = body
    except AttributeError, TypeError:
        pass
    return body


def safe_get_with_redirects(
    session: Any,
    url: str,
    *,
    host_validator: Callable[[str], None],
    headers: dict[str, str] | None = None,
    proxies: Any = None,
    timeout: int = 10,
    max_hops: int = 3,
    max_bytes: int = MAX_REMOTE_PAGE_BYTES,
) -> Any:
    """逐跳校验协议、端口、凭据与主机安全性的受控流式 GET，防 302 重定向绕过 SSRF 与超大响应打爆内存。

    跨源跳转时自动剥离 ``Authorization`` / ``Cookie`` / ``Proxy-Authorization`` 敏感请求头。
    ``host_validator`` 接收小写主机名，不合法时抛出 ``ValueError`` 或 ``RuntimeError``。
    """
    curr_url = url
    curr_headers = dict(headers) if headers is not None else None
    prev_origin: tuple[str, str, int] | None = None

    for _ in range(max_hops + 1):
        parsed = urlparse(curr_url)
        scheme = parsed.scheme.lower()
        if scheme not in ("http", "https"):
            raise RuntimeError(f"禁止跳转至非法协议: {parsed.scheme}")
        if parsed.username is not None or parsed.password is not None:
            raise RuntimeError("禁止跳转至含嵌入式凭据的目标地址")
        try:
            port = parsed.port
        except ValueError as exc:
            raise RuntimeError(f"重定向目标端口非法: {exc}") from None
        if port is not None and port not in (80, 443):
            raise RuntimeError(f"禁止访问非常规端口目标: {port}")
        host = (parsed.hostname or "").lower()
        host_validator(host)

        origin = (scheme, host, port if port is not None else (443 if scheme == "https" else 80))
        if prev_origin is not None and origin != prev_origin and curr_headers:
            curr_headers = {k: v for k, v in curr_headers.items() if k.lower() not in _CROSS_ORIGIN_SENSITIVE_HEADERS}
        prev_origin = origin

        kwargs: dict[str, Any] = {"timeout": timeout, "allow_redirects": False, "stream": True}
        if curr_headers is not None:
            kwargs["headers"] = curr_headers
        if proxies is not None:
            kwargs["proxies"] = proxies
        resp = session.get(curr_url, **kwargs)
        if getattr(resp, "status_code", None) not in _REDIRECT_STATUS_CODES:
            read_bounded_response(resp, max_bytes=max_bytes)
            return resp
        resp_headers = getattr(resp, "headers", None)
        raw_location = (
            (resp_headers.get("Location") or resp_headers.get("location")) if resp_headers is not None else None
        )
        location = str(raw_location).strip() if raw_location is not None else ""
        if not location:
            read_bounded_response(resp, max_bytes=max_bytes)
            return resp
        _close_response(resp)
        curr_url = urljoin(curr_url, location)
    raise RuntimeError("远端请求重定向次数过多")


def is_avif_bytes(data: bytes) -> bool:
    """按 ISO BMFF ftyp 盒判断是否为 AVIF（主品牌或兼容品牌含 avif / avis，排除纯 HEIC）。"""
    if len(data) < 16 or data[4:8] != b"ftyp":
        return False
    box_size = int.from_bytes(data[:4], "big")
    if box_size < 16 or box_size > len(data) or box_size % 4 != 0:
        return False
    if data[8:12] in _AVIF_BRANDS:
        return True
    box_end = min(box_size, _MAX_FTYP_BOX_SCAN)
    return any(data[i : i + 4] in _AVIF_BRANDS for i in range(16, box_end - 3, 4))


def is_valid_image(data: bytes) -> bool:
    """按魔数判断是否为 JPEG / PNG / WebP / GIF / AVIF，三家图源共用。

    上游 WAF / CDN 的质询页常以 HTTP 200 返回，不校验就会被当成画页写进本地缓存（PITFALLS #60）。
    """
    if len(data) < 16:
        return False
    if data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"GIF87a", b"GIF89a")):
        return True
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return True
    return is_avif_bytes(data)


class ComicProvider(ABC):
    """The extension point for other comic sites.

    To add a site (e.g. nhentai, e-hentai, hitomi), subclass this and register
    the instance in ``registry.py``. The HTTP API and the local cache are
    completely provider-neutral.
    """

    key: str = ""
    label: str = ""
    short_label: str = ""
    id_pattern: str = ""
    example: str = ""
    supports_groups: bool = False

    # ------------------------------------------------------------------
    # Secure Session / Credential Persistence (0o600 POSIX File Permissions)
    # ------------------------------------------------------------------
    @staticmethod
    def save_secure_session(path: Path, data: dict) -> None:
        """Atomically persist sensitive session/credentials with private POSIX permissions (0o600).

        Ensures zero-TOCTOU permission window (0o600 at creation), atomic replacement,
        and safe cleanup on failure.
        """
        temp_file: Path | None = None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
            temp_file = path.parent / f".{path.name}.tmp.{os.getpid()}_{time.time_ns()}"
            fd = os.open(temp_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            try:
                with open(fd, "wb") as f:
                    f.write(payload)
                os.replace(temp_file, path)
                temp_file = None
            except Exception:
                if temp_file is not None and temp_file.exists():
                    temp_file.unlink(missing_ok=True)
                raise
        except Exception as exc:
            logger.warning("Failed to save secure session file %s: %s", path.name, exc)
        finally:
            if temp_file is not None and temp_file.exists():
                try:
                    temp_file.unlink(missing_ok=True)
                except OSError:
                    pass

    @staticmethod
    def load_secure_session(path: Path) -> dict | None:
        """Safely load a session json file."""
        try:
            if not path.is_file():
                return None
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except Exception as exc:
            logger.warning("Failed to load secure session file %s: %s", path.name, exc)
            return None

    @abstractmethod
    def normalize_id(self, raw: str) -> str:
        """Turn user input into the canonical provider id."""

    @abstractmethod
    def fetch(
        self,
        raw_id: str,
        *,
        existing: FetchedComic | None = None,
        groups_to_fetch: list[str] | None = None,
    ) -> FetchedComic:
        """Fetch metadata + page URLs. Must not download page bytes here.

        ``existing`` is the local bundle on a ``refresh=true``; providers may use
        it to skip re-fetching unchanged chapters (T12 incremental refresh).
        """

    @abstractmethod
    def download_page(self, comic: FetchedComic, page: RemotePage) -> bytes:
        """Download one page. The storage layer decides when this is called."""

    def fetch_ranking(self, timeframe: str = "week", page: int = 1, limit: int = 20) -> list[DiscoveryItem]:
        """Optional hook for discovery feeds / rankings."""
        return []

    def format_cover_url(self, source_id: str) -> str:
        """Optional hook to synthesize a canonical remote cover URL for discovery."""
        return ""

    def shutdown(self) -> None:
        """Release any background resources (e.g. thread pools) held by the provider."""

    if TYPE_CHECKING:
        # 可选能力：仅向类型检查器声明签名，运行时基类上并不存在这两个方法，
        # 所以未实现的 Provider 上 hasattr() 仍为 False；调用方必须先用 hasattr() 探测再调用。
        def download_cover(self, comic: FetchedComic) -> bytes | None: ...
        def download_cover_by_url(self, cover_url: str) -> bytes | None: ...

    def describe(self) -> dict:
        return {
            "key": self.key,
            "label": self.label,
            "short_label": self.short_label or self.label,
            "id_pattern": self.id_pattern,
            "example": self.example,
        }


__all__ = [
    "MAX_REMOTE_COVER_BYTES",
    "MAX_REMOTE_PAGE_BYTES",
    "ComicProvider",
    "_close_response",
    "is_avif_bytes",
    "is_valid_image",
    "read_bounded_response",
    "safe_get_with_redirects",
    "sanitize_proxy_url",
]
