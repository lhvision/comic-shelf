from __future__ import annotations

import errno
import functools
import html as html_lib
import ipaddress
import json
import logging
import os
import posixpath
import re
import tempfile
import threading
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urlparse

from curl_cffi import requests as curl_requests

from ..config import (
    COVER_COUNT,
    DATA_DIR,
    JM_IMAGE_PROXY_MODE,
    JM_PASSWORD,
    JM_PROXY,
    JM_USERNAME,
)
from ..diagnostics import log_import_diag
from ..formatting import format_count
from ..gate import download_gate
from ..models import Chapter, ComicMeta, DiscoveryItem, FetchedComic, PageRecord, RemotePage
from ..storage.utils import _PILLOW_SEMAPHORE, IMAGE_EXTS
from .base import (
    MAX_REMOTE_COVER_BYTES,
    MAX_REMOTE_PAGE_BYTES,
    ComicProvider,
    _close_response,
    is_valid_image,
    read_bounded_response,
    safe_get_with_redirects,
    sanitize_proxy_url,
)

if TYPE_CHECKING:
    from curl_cffi.requests import ProxySpec

logger = logging.getLogger("paper_room.provider.jm")

try:
    from jmcomic import JmModuleConfig

    JmModuleConfig.disable_jm_log()
except ImportError:
    pass

_JM_PUBLISH_URL = "https://jmcomictt.site"
_FALLBACK_HTML_DOMAINS = [
    "18comic.vip",
    "18comic.ink",
]
_JM_AUTHORIZED_COVER_SUFFIXES = (
    "jmdanjonproxy.vip",
    "jmdanjonproxy.xyz",
    "jmapiproxy3.cc",
    "jmapiproxy1.cc",
    "jmapiproxy2.cc",
    "jmapinodeudzn.net",
    "18comic.vip",
    "18comic.org",
    "18comic.ink",
)
_DOMAIN_TTL_SECONDS = 6 * 60 * 60
_RAMDISK_FALLBACK_ERRNOS = frozenset(
    {
        errno.ENOSPC,
        errno.EROFS,
        errno.EACCES,
        errno.EPERM,
        errno.ENOMEM,
        errno.ENOENT,
    }
)
_JM_PUB_DATE_RE = re.compile(r"上架日期\s*[:：]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})")
_JM_UPD_DATE_RE = re.compile(r"更新日期\s*[:：]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})")
_JM_LOGIN_KEYWORDS = (
    "需要登入",
    "需要登录",
    "登入後才能",
    "登录后才能",
    "請先登入",
    "请先登录",
    "登入看看",
    "或是登入",
    "消失於無盡宇宙",
    "無效A漫連結",
)


def _mask_sensitive(text: object) -> str:
    """Mask passwords and credentials in logs and exception messages."""
    if text is None:
        return ""
    s = sanitize_proxy_url(str(text))
    if JM_PASSWORD and len(JM_PASSWORD) >= 4 and JM_PASSWORD in s:
        s = s.replace(JM_PASSWORD, "***")
    elif JM_PASSWORD and len(JM_PASSWORD) < 4 and JM_PASSWORD in s:
        s = s.replace(f":{JM_PASSWORD}@", ":***@").replace(f"={JM_PASSWORD}", "=***")
    return s


_TZ_TAIPEI = timezone(timedelta(hours=8))


def _format_addtime(val: object) -> str:
    """Format Unix timestamp from JM API into YYYY-MM-DD (Asia/Taipei UTC+8)."""
    if not val:
        return ""
    try:
        s = str(val).strip()
        if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
            return s
        ts = int(float(s))
        if ts <= 0:
            return ""
        if ts > 100_000_000_000:
            ts //= 1000
        return datetime.fromtimestamp(ts, tz=_TZ_TAIPEI).strftime("%Y-%m-%d")
    except Exception:
        return ""


def _is_valid_port_str(port_str: str) -> bool:
    return port_str.isascii() and port_str.isdigit() and 1 <= int(port_str) <= 65535


def _is_safe_public_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    check_ip: ipaddress.IPv4Address | ipaddress.IPv6Address = (
        ip.ipv4_mapped if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None else ip
    )
    return bool(
        check_ip.is_global
        and not (
            check_ip.is_private
            or check_ip.is_loopback
            or check_ip.is_link_local
            or check_ip.is_reserved
            or check_ip.is_multicast
        )
    )


@functools.lru_cache(maxsize=1024)
def _is_safe_remote_domain(domain: str) -> bool:
    """Validate that a domain is a safe public hostname.

    Protects against SSRF and DNS/captive portal hijacking redirecting to LAN,
    loopback, link-local, or cloud metadata endpoints (PITFALLS.md #59).
    """
    if not domain or len(domain) > 253:
        return False
    d = domain.strip().lower()

    # Block URI components, credentials, query, hash, and path traversal tokens anywhere in domain
    if any(c in d for c in "/?#@%"):
        return False

    # Handle bracketed IPv6 literals (e.g. "[2606:4700:4700::1111]" or "[2606:4700:4700::1111]:443")
    if d.startswith("["):
        close_idx = d.find("]")
        if close_idx <= 1:
            return False
        host_part = d[1:close_idx]
        rest = d[close_idx + 1 :]
        if rest:
            if not rest.startswith(":") or not _is_valid_port_str(rest[1:]):
                return False
        try:
            ipv6 = ipaddress.IPv6Address(host_part)
        except ValueError:
            return False
        return _is_safe_public_ip(ipv6)

    if "[" in d or "]" in d:
        return False

    # Only split ":port" when there is a single colon; leave multi-colon bare IPv6 literals intact
    if d.count(":") == 1:
        host_part, port_str = d.split(":", 1)
        if not _is_valid_port_str(port_str):
            return False
    else:
        host_part = d

    if host_part in {"jm-88.cc", "localhost", "broadcasthost"}:
        return False

    # Check for direct IPv4 or bare IPv6 addresses
    try:
        ip = ipaddress.ip_address(host_part)
        return _is_safe_public_ip(ip)
    except ValueError:
        pass

    # If the last segment is purely numeric, it's an invalid or obfuscated IP (e.g. 0177.0.0.1)
    parts = host_part.split(".")
    if len(parts) > 1 and parts[-1].isdigit():
        return False

    # Block private and internal TLDs
    if host_part.endswith(
        (
            ".local",
            ".internal",
            ".lan",
            ".arpa",
            ".invalid",
            ".test",
            ".home.arpa",
        )
    ):
        return False

    if "." not in host_part:
        return False

    # RFC 1123 / RFC 1035 standard hostname validation
    if not re.match(
        r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$",
        host_part,
    ):
        return False

    return True


def _is_authorized_jm_cover_host(host: str) -> bool:
    """判断主机名是否属于受信任的禁漫官方静态图床/站点后缀白名单。"""
    h = host.strip().lower()
    return any(h == suffix or h.endswith("." + suffix) for suffix in _JM_AUTHORIZED_COVER_SUFFIXES)


def _validate_jm_redirect_host(host: str) -> None:
    """校验 JM 重定向目标主机为安全公网域名，不合法时抛出 RuntimeError。"""
    if not _is_safe_remote_domain(host):
        raise RuntimeError(f"重定向目标域名受限或非法: {host}")


def _is_valid_jm_html_response(resp: Any) -> bool:
    """校验 HTTP 响应是否为真正的禁漫网页端站点（过滤假域名或 Nginx 默认欢迎页）。"""
    if getattr(resp, "status_code", None) != 200:
        return False
    content = getattr(resp, "content", b"") or b""
    if len(content) < 5000:
        return False
    text = getattr(resp, "text", "") or ""
    return "18comic" in text or "禁漫" in text or "jmcomic" in text


class JMProvider(ComicProvider):
    """禁漫天堂 provider.

    Metadata comes from the HTML album page (it contains the uploader,
    dates, formatted views/likes and the real photo image URL list).
    """

    key = "jm"
    label = "禁漫天堂 (JMComic)"
    short_label = "禁漫"
    id_pattern = r"^(?:JM)?(\d{3,10})$"
    example = "JM523607"

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._domain_cache_file = DATA_DIR / "jm_html_domain.json"
        self._session_cache_file = DATA_DIR / "jm_session.json"
        self._last_login_attempt_ts: float = 0.0
        self._fetch_pool: ThreadPoolExecutor | None = None

    def _get_fetch_pool(self) -> ThreadPoolExecutor:
        pool = self._fetch_pool
        if pool is not None:
            return pool
        with self._lock:
            if self._fetch_pool is None:
                self._fetch_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="jm-fetch")
            return self._fetch_pool

    def shutdown(self) -> None:
        with self._lock:
            pool = self._fetch_pool
            self._fetch_pool = None
        if pool is not None:
            pool.shutdown(wait=True, cancel_futures=True)

    # ------------------------------------------------------------------
    # proxy & network routing helpers
    # ------------------------------------------------------------------
    @staticmethod
    def _sanitize_proxy(proxy: str) -> str:
        p = proxy.strip()
        if not p:
            return ""
        if not p.startswith(("http://", "https://", "socks5://", "socks5h://")):
            p = f"http://{p}"
        return p

    def _get_control_proxies(self) -> dict[str, str] | None:
        p = self._sanitize_proxy(JM_PROXY)
        return {"http": p, "https": p} if p else None

    def _get_image_proxies(self) -> ProxySpec | None:
        if JM_IMAGE_PROXY_MODE.lower() == "direct":
            return None
        # default "auto": follow JM_PROXY
        p = self._sanitize_proxy(JM_PROXY)
        return {"http": p, "https": p} if p else None

    # ------------------------------------------------------------------
    # session & authentication lifecycle
    # ------------------------------------------------------------------
    def _load_session_cache(self) -> dict[str, str] | None:
        data = self.load_secure_session(self._session_cache_file)
        if not data or not isinstance(data, dict):
            return None
        # 若环境显式配置了 JM_USERNAME 且与缓存记录的用户名冲突，视为切号需重新登录
        if JM_USERNAME and data.get("username") and data.get("username") != JM_USERNAME:
            return None
        # 若文件中显式包含了 ts 字段，则进行有效性检验；若用户手建文件省略了 ts 字段则予以容错放行
        if "ts" in data:
            try:
                ts = float(data.get("ts") or 0)
                if ts <= 0:
                    return None
            except TypeError, ValueError:
                return None
        cookies = data.get("cookies")
        if isinstance(cookies, dict) and cookies:
            clean_cookies: dict[str, str] = {}
            for k, v in cookies.items():
                sk, sv = str(k).strip(), str(v).strip()
                if sk and "\r" not in sk and "\n" not in sk and "\r" not in sv and "\n" not in sv:
                    clean_cookies[sk] = sv
            if clean_cookies:
                return clean_cookies
        return None

    def _save_session_cache(self, cookies: dict[str, str]) -> None:
        self._last_login_attempt_ts = time.time()
        self.save_secure_session(
            self._session_cache_file,
            {
                "cookies": cookies,
                "username": JM_USERNAME,
                "ts": self._last_login_attempt_ts,
            },
        )

    def _get_valid_cookies(self, option=None, force_refresh: bool = False) -> dict[str, str] | None:
        if not force_refresh:
            cached = self._load_session_cache()
            if cached is not None:
                return cached

        with self._lock:
            cached = self._load_session_cache()
            now = time.time()
            if cached is not None:
                if not force_refresh or (now - self._last_login_attempt_ts < 15):
                    return cached
            elif now - self._last_login_attempt_ts < 15:
                # 即使无有效缓存，若近 15 秒内刚发生过失败的登录尝试，直接跳过避免连续请求堆叠击穿
                return None

            # 只有配置了账号密码才能执行主动登录换取新会话；无密码时非破坏性保留已有会话
            if not JM_USERNAME or not JM_PASSWORD:
                return cached
            self._last_login_attempt_ts = now
            new_cookies = self._perform_login(option)
            return new_cookies if new_cookies else cached

    def _login_web(self, username: str, password: str) -> dict[str, str]:
        """向当前有效 18comic 网页端发起真实 Web 表单登录，获取正牌网页端 Session Cookies。"""
        try:
            domain = self.resolve_html_domain()
            login_url = f"https://{domain}/login"
            headers = {
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/124.0 Safari/537.36"
                ),
                "X-Requested-With": "XMLHttpRequest",
                "Referer": f"https://{domain}/",
                "Origin": f"https://{domain}",
            }
            data = {
                "username": username,
                "password": password,
                "submit_login": "1",
                "login_remember": "on",
            }
            with curl_requests.Session(impersonate="chrome") as session:
                proxies = self._get_control_proxies()
                if proxies:
                    session.proxies = proxies
                try:
                    session.get(f"https://{domain}/", headers=headers, timeout=8, allow_redirects=False)
                except Exception:
                    pass

                resp = session.post(login_url, data=data, headers=headers, timeout=10, allow_redirects=False)
                res_json: Any = {}
                if getattr(resp, "status_code", 0) == 200:
                    try:
                        res_json = resp.json()
                    except Exception:
                        res_json = {}
                session_cookies = {str(k): str(v) for k, v in session.cookies.get_dict().items()}
                is_status_ok = isinstance(res_json, dict) and res_json.get("status") == 1
                has_web_session = bool(
                    session_cookies
                    and any("sess" in k.lower() or "user" in k.lower() or "auth" in k.lower() for k in session_cookies)
                )
                if is_status_ok or has_web_session:
                    logger.info("禁漫网页端 Web 登录成功，已取得真实网页 Session")
                    return session_cookies
                else:
                    err_msg = (
                        res_json.get("errors")
                        if isinstance(res_json, dict)
                        else (getattr(resp, "text", "") or "")[:100]
                    )
                    logger.warning("禁漫网页端 Web 登录未通过: %s", _mask_sensitive(err_msg))
                    return {}
        except Exception as e_web:
            logger.warning("禁漫网页端 Web 登录过程异常: %s", _mask_sensitive(e_web))
            return {}

    def _perform_login(self, option=None) -> dict[str, str] | None:
        if not JM_USERNAME or not JM_PASSWORD:
            return None
        try:
            from jmcomic import JmOption

            opt = option or JmOption.default()
            control_proxies = self._get_control_proxies()
            opt.client.postman.meta_data["proxies"] = control_proxies

            cookies: dict[str, str] = {}
            # 1. 移动端 API 客户端登录（保障 AVS 令牌，用于客户端接口与原图解码）
            try:
                api_client = opt.build_jm_client(impl="api")
                api_client.login(JM_USERNAME, JM_PASSWORD)
                meta_cookies = api_client.get_meta_data("cookies")
                if isinstance(meta_cookies, dict):
                    cookies.update({str(k): str(v) for k, v in meta_cookies.items()})
            except Exception as e_api:
                logger.warning("禁漫 API 客户端登录失败: %s", _mask_sensitive(e_api))

            # 2. 真实网页端 Web 登录（获取正牌 Web Session Cookies，穿透网页受限详情页）
            try:
                web_cookies = self._login_web(JM_USERNAME, JM_PASSWORD)
                if web_cookies:
                    cookies.update(web_cookies)
            except Exception as e_web:
                logger.warning("禁漫 Web 网页登录尝试失败: %s", _mask_sensitive(e_web))

            if cookies:
                self._save_session_cache(cookies)
                logger.info("禁漫账号登录成功，会话凭据已持久化缓存")
                return cookies
        except Exception as exc:
            logger.warning("禁漫登录流程异常: %s", _mask_sensitive(exc))
            return None
        return None

    # ------------------------------------------------------------------
    # id / domain helpers
    # ------------------------------------------------------------------
    def normalize_id(self, raw: str) -> str:
        m = re.fullmatch(self.id_pattern, raw.strip(), re.IGNORECASE)
        if m is None:
            raise ValueError("禁漫车号格式不正确（需 3~10 位数字），示例：JM523607 或 523607")
        return m.group(1)

    def _cached_html_domain(self) -> str | None:
        try:
            data = json.loads(self._domain_cache_file.read_text(encoding="utf-8"))
            if time.time() - float(data.get("ts", 0)) < _DOMAIN_TTL_SECONDS:
                return str(data["domain"])
        except Exception:
            return None
        return None

    def _write_html_domain(self, domain: str) -> None:
        try:
            self._domain_cache_file.write_text(
                json.dumps({"domain": domain, "ts": time.time()}, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass

    def resolve_html_domain(self) -> str:
        cached = self._cached_html_domain()
        if cached is not None:
            log_import_diag("JM-DOMAIN", f"hit_cached={cached}")
            return cached

        t_res_start = time.perf_counter()
        with self._lock:
            cached = self._cached_html_domain()
            if cached is not None:
                log_import_diag("JM-DOMAIN", f"hit_cached_locked={cached}")
                return cached

            log_import_diag("JM-DOMAIN-RESOLVE", "probing redirect URL and candidate domains")
            domain = ""
            with curl_requests.Session(impersonate="chrome") as session:
                proxies = self._get_control_proxies()
                if proxies:
                    session.proxies = proxies

                def _probe_domain(candidate: str) -> str:
                    try:
                        probe = safe_get_with_redirects(
                            session,
                            f"https://{candidate}/",
                            host_validator=_validate_jm_redirect_host,
                            timeout=4,
                        )
                        if not _is_valid_jm_html_response(probe):
                            return ""
                        cand_domain = urlparse(str(probe.url)).hostname or candidate
                        return cand_domain if cand_domain and _is_safe_remote_domain(cand_domain) else ""
                    except Exception:
                        return ""

                # 1. 优先尝试从禁漫官方静态发布页动态解析最新的国际通用域名
                publish_candidates: list[str] = []
                try:
                    pub_resp = safe_get_with_redirects(
                        session,
                        _JM_PUBLISH_URL,
                        host_validator=_validate_jm_redirect_host,
                        timeout=5,
                        headers={
                            "User-Agent": (
                                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                                "AppleWebKit/537.36 (KHTML, like Gecko) "
                                "Chrome/124.0 Safari/537.36"
                            )
                        },
                    )
                    if getattr(pub_resp, "status_code", 0) == 200:
                        pub_text = getattr(pub_resp, "text", "") or ""
                        m_intl = re.search(r"class=[\"\']international[\"\'][^>]*>([\s\S]*?)</div>", pub_text)
                        if m_intl:
                            publish_candidates = re.findall(r"([a-z0-9-]+\.[a-z0-9.-]+)", m_intl.group(1))
                except Exception:
                    pass

                for raw_cand in publish_candidates:
                    cand = raw_cand.strip()
                    if cand and _is_safe_remote_domain(cand):
                        domain = _probe_domain(cand)
                        if domain:
                            break

                # 2. 若发布页未解析出可用域名，使用官方活跃域名列表兜底探测
                if not domain:
                    for candidate in _FALLBACK_HTML_DOMAINS:
                        domain = _probe_domain(candidate)
                        if domain:
                            break

            if not domain:
                res_ms = int((time.perf_counter() - t_res_start) * 1000)
                log_import_diag("JM-DOMAIN-FAIL", f"duration_ms={res_ms}")
                raise RuntimeError("无法找到可用的禁漫网页域名，请检查网络连接或配置 JM_PROXY")

            self._write_html_domain(domain)
            res_ms = int((time.perf_counter() - t_res_start) * 1000)
            log_import_diag("JM-DOMAIN-RESOLVED", f"domain={domain} duration_ms={res_ms}")
            return domain

    # ------------------------------------------------------------------
    # fetching
    # ------------------------------------------------------------------
    def _make_api_client(self, force_refresh_session: bool = False, anonymous: bool = False):
        from jmcomic import JmOption

        option = JmOption.default()
        control_proxies = self._get_control_proxies()
        option.client.postman.meta_data["proxies"] = control_proxies

        if not anonymous:
            cookies = self._get_valid_cookies(option, force_refresh=force_refresh_session)
            if cookies:
                option.update_cookies(cookies)

        return option.new_jm_client(impl="api")

    def _make_html_client(self, force_refresh_session: bool = False):
        from jmcomic import JmOption

        option = JmOption.default()
        control_proxies = self._get_control_proxies()
        option.client.postman.meta_data["proxies"] = control_proxies

        cookies = self._get_valid_cookies(option, force_refresh=force_refresh_session)
        if cookies:
            option.update_cookies(cookies)

        return option.new_jm_client(impl="html", domain_list=[self.resolve_html_domain()])

    @staticmethod
    def _parse_uploader(text: str) -> str | None:
        patterns = [
            re.compile(r"<(?:h2|span)[^>]*>\s*(?:上传者|上傳者)：?\s*</(?:h2|span)>\s*([^<\s][^<]*)", re.IGNORECASE),
            re.compile(r"(?:上传者|上傳者)[：:]\s*([^<\s][^<]*)", re.IGNORECASE),
        ]
        for pattern in patterns:
            m = pattern.search(text)
            if m is not None:
                value = html_lib.unescape(m.group(1)).strip()
                if value:
                    return value
        return None

    @staticmethod
    def _extract_html_dates(html_text: str) -> tuple[str, str]:
        """从 18comic 网页 HTML 文本中解析 (上架日期, 更新日期)。"""
        if not html_text:
            return "", ""
        pub_m = _JM_PUB_DATE_RE.search(html_text)
        upd_m = _JM_UPD_DATE_RE.search(html_text)
        pub_date = pub_m.group(1).strip() if pub_m else ""
        upd_date = upd_m.group(1).strip() if upd_m else ""
        return pub_date, upd_date

    @staticmethod
    def _is_login_required_response(resp: Any) -> bool:
        """判定 HTTP 响应是否被 18comic 登录墙拦截或重定向。"""
        url_str = str(getattr(resp, "url", "") or "")
        text = getattr(resp, "text", "") or ""
        if "/login" in url_str:
            return True
        # 若页面已完整渲染且包含上架/更新日期，评论区即便包含「聊天前請先登入唷」也绝非登录墙拦截
        if len(text) > 10000 and ("上架日期" in text or "更新日期" in text):
            return False
        return any(kw in text for kw in _JM_LOGIN_KEYWORDS)

    def _try_extract_html_dates(self, jm_id: str) -> tuple[str, str]:
        """尽力式从 18comic 网页端提取精确的 (上架日期, 更新日期)。

        优先从当前页面解析双日期；若受登录墙或假 404 弹窗阻挡，且配置了账号密码，
        自动触发真实 Web 会话自愈重试；若车号受限或超时，安全降级返回 ('', '')。
        """
        try:
            client = self._make_html_client()
            resp = client.get(f"/album/{jm_id}", timeout=5)
            text = getattr(resp, "text", "")
            pub, upd = self._extract_html_dates(text)
            if pub or upd:
                return pub, upd

            # 未提取到日期时，检查是否受限拦截且可自愈重登
            if self._is_login_required_response(resp):
                if JM_USERNAME and JM_PASSWORD:
                    logger.info("检测到车号 JM%s 网页端受限或需登录，尝试刷新 HTML 会话重试探测日期...", jm_id)
                    client = self._make_html_client(force_refresh_session=True)
                    resp = client.get(f"/album/{jm_id}", timeout=5)
                    return self._extract_html_dates(getattr(resp, "text", ""))
                return "", ""

            return "", ""
        except Exception:
            return "", ""

    def _fetch_via_api(
        self,
        jm_id: str,
        *,
        existing: FetchedComic | None = None,
    ) -> FetchedComic:
        from jmcomic import (
            ExceptionTool,
            JmAlbumDetail,
            JmApiAdaptTool,
            JmcomicException,
            JmPhotoDetail,
            MissingAlbumPhotoException,
        )

        t_api_start = time.perf_counter()
        api_client = self._make_api_client()
        log_import_diag(
            "JM-API-CLIENT-READY", f"jm_id={jm_id} client_init_ms={int((time.perf_counter() - t_api_start) * 1000)}"
        )

        def _get_album_detail(client, target_id: str) -> tuple[Any, str, int]:
            # 优先尝试从 API 原始数据中提取 addtime 与 total_photos（jmcomic 的 JmApiAdaptTool 会将 pub_date 覆写为 '0'）
            try:
                if hasattr(client, "API_ALBUM") and callable(getattr(client, "req_api", None)):
                    url = client.append_params_to_url(client.API_ALBUM, {"id": target_id})
                    resp = client.req_api(url)
                    raw_data = getattr(resp, "res_data", None)
                    if isinstance(raw_data, dict):
                        if not getattr(resp, "encoded_data", None) or raw_data.get("name") is None:
                            ExceptionTool.raise_missing(resp, target_id)
                        detail_obj = JmApiAdaptTool.parse_entity(raw_data, JmAlbumDetail)
                        date_str = _format_addtime(raw_data.get("addtime"))
                        total_photos = int(raw_data.get("total_photos") or 0)
                        return detail_obj, date_str, total_photos
            except JmcomicException:
                raise
            except Exception:
                pass

            detail_obj = client.get_album_detail(target_id, allow_redirect=False)
            return (
                detail_obj,
                str(getattr(detail_obj, "pub_date", "") or ""),
                int(getattr(detail_obj, "page_count", 0) or 0),
            )

        t_album_req = time.perf_counter()
        try:
            detail, album_pub_date, album_page_count = _get_album_detail(api_client, jm_id)
        except MissingAlbumPhotoException as e_missing:
            if JM_USERNAME and JM_PASSWORD:
                logger.info("检测到受限车号 JM%s 在 API 端返回缺失，尝试自愈刷新凭据重试...", jm_id)
                api_client = self._make_api_client(force_refresh_session=True)
                try:
                    detail, album_pub_date, album_page_count = _get_album_detail(api_client, jm_id)
                except Exception:
                    raise ValueError(
                        f"禁漫车号 JM{jm_id} 受权限保护（需登录查看），当前账号无权访问或登录会话已失效"
                    ) from e_missing
            else:
                cached = self._load_session_cache()
                if cached:
                    raise ValueError(
                        f"禁漫车号 JM{jm_id} 受权限保护（需登录查看），挂载的 jm_session.json 凭据已失效，请在 .env（或数据卷 backend/data/.env / docker-compose.yml）中配置 JM_USERNAME 与 JM_PASSWORD 以便自动重新登录"
                    ) from e_missing
                raise

        album_ms = int((time.perf_counter() - t_album_req) * 1000)
        episodes_cnt = len(detail.episode_list or [])
        log_import_diag(
            "JM-API-ALBUM-DETAIL",
            f"jm_id={jm_id} duration_ms={album_ms} episodes={episodes_cnt} page_count={getattr(detail, 'page_count', 0)}",
        )

        photo_cache: dict[str, tuple[Any, str]] = {}
        photo_cache_lock = threading.Lock()
        client_lock = threading.Lock()

        def _get_photo_detail(client, photo_id: str) -> tuple[Any, str]:
            with photo_cache_lock:
                cached_entry = photo_cache.get(photo_id)
                if cached_entry is not None:
                    return cached_entry
            try:
                if hasattr(client, "API_CHAPTER") and callable(getattr(client, "req_api", None)):
                    url = client.append_params_to_url(client.API_CHAPTER, {"id": photo_id})
                    resp = client.req_api(url)
                    p_data = getattr(resp, "res_data", None)
                    if isinstance(p_data, dict):
                        if not getattr(resp, "encoded_data", None) or p_data.get("name") is None:
                            ExceptionTool.raise_missing(resp, photo_id)
                        photo_obj = JmApiAdaptTool.parse_entity(p_data, JmPhotoDetail)
                        photo_obj.from_album = detail
                        photo_obj.scramble_id = str(
                            client.get_scramble_id(photo_id, getattr(detail, "album_id", None)) or "0"
                        )
                        ep_date = _format_addtime(p_data.get("addtime"))
                        res = (photo_obj, ep_date)
                        if getattr(photo_obj, "page_arr", None):
                            with photo_cache_lock:
                                photo_cache[photo_id] = res
                        return res
            except JmcomicException:
                raise
            except Exception:
                pass

            photo_obj = client.get_photo_detail(photo_id, fetch_album=False)
            photo_obj.from_album = detail
            res = (photo_obj, str(getattr(photo_obj, "pub_date", "") or ""))
            if getattr(photo_obj, "page_arr", None):
                with photo_cache_lock:
                    photo_cache[photo_id] = res
            return res

        # 并发启动网页端双日期探测，与多章节 API 拉取重叠执行以隐藏最多 5 秒的网络探测耗时
        api_album_date = album_pub_date
        html_dates_fut: Future[tuple[str, str]] = self._get_fetch_pool().submit(self._try_extract_html_dates, jm_id)

        def _resolve_dates_after_episodes(episode1_photo: Any) -> None:
            nonlocal album_pub_date
            try:
                html_pub, html_upd = html_dates_fut.result()
            except Exception:
                html_pub, html_upd = "", ""

            if html_pub:
                album_pub_date = html_pub
            else:
                # 网页受限时，优先复用已拉取的首话 addtime 校准首发时间，仅当首话未拉取时才发起单次请求
                first_ep_date = ""
                if episode1_photo is not None:
                    first_ep_date = str(getattr(episode1_photo, "pub_date", "") or "").strip()
                if not first_ep_date:
                    try:
                        first_pid = str(detail.episode_list[0][0]) if episodes_cnt > 0 else jm_id
                        _, first_ep_date = _get_photo_detail(api_client, first_pid)
                    except Exception:
                        first_ep_date = ""
                if first_ep_date and (not album_pub_date or first_ep_date < album_pub_date):
                    album_pub_date = first_ep_date

            if album_pub_date:
                detail.pub_date = album_pub_date
                if not (existing and existing.meta.updated_at):
                    detail.update_date = max(album_pub_date, api_album_date)
            if html_upd:
                detail.update_date = html_upd
            if album_page_count:
                detail.page_count = album_page_count

        def fetch_photo_api(pid: str):
            nonlocal api_client
            t_ep = time.perf_counter()

            cur_client = api_client
            try:
                photo, ep_date = _get_photo_detail(cur_client, pid)
                if ep_date:
                    photo.pub_date = ep_date
                ep_ms = int((time.perf_counter() - t_ep) * 1000)
                log_import_diag("JM-API-PHOTO", f"pid={pid} duration_ms={ep_ms} pages={len(photo.page_arr)}")
                return photo
            except MissingAlbumPhotoException as e_ep_missing:
                if JM_USERNAME and JM_PASSWORD:
                    logger.info("检测到单话 %s 在 API 端受限或缺失，尝试自愈刷新重登...", pid)
                    with photo_cache_lock:
                        photo_cache.pop(pid, None)
                    with client_lock:
                        if api_client is cur_client:
                            api_client = self._make_api_client(force_refresh_session=True)
                        refreshed_client = api_client
                    try:
                        photo, ep_date = _get_photo_detail(refreshed_client, pid)
                        if ep_date:
                            photo.pub_date = ep_date
                        ep_ms = int((time.perf_counter() - t_ep) * 1000)
                        log_import_diag(
                            "JM-API-PHOTO-RETRY", f"pid={pid} duration_ms={ep_ms} pages={len(photo.page_arr)}"
                        )
                        return photo
                    except Exception:
                        raise ValueError(
                            f"禁漫话数 {pid} 受权限保护（需登录查看），当前账号无权访问或登录会话已失效"
                        ) from e_ep_missing
                else:
                    cached = self._load_session_cache()
                    if cached:
                        raise ValueError(
                            f"禁漫话数 {pid} 受权限保护（需登录查看），挂载的 jm_session.json 凭据已失效，请在 .env（或数据卷 backend/data/.env / docker-compose.yml）中配置 JM_USERNAME 与 JM_PASSWORD 以便自动重新登录"
                        ) from e_ep_missing
                    raise

        html_domain = self._cached_html_domain() or "18comic.vip"
        source_url = f"https://{html_domain}/album/{jm_id}"

        try:
            return self._assemble_fetched_comic(
                jm_id=jm_id,
                detail=detail,
                fetch_photo=fetch_photo_api,
                existing=existing,
                uploader=None,
                source_url=source_url,
                resolve_dates=_resolve_dates_after_episodes,
                parallel_episodes=True,
            )
        finally:
            if not html_dates_fut.done():
                html_dates_fut.cancel()

    def _fetch_via_html(
        self,
        jm_id: str,
        *,
        existing: FetchedComic | None = None,
    ) -> FetchedComic:
        from jmcomic import JmcomicText

        t_html_start = time.perf_counter()
        client = self._make_html_client()
        log_import_diag(
            "JM-HTML-CLIENT-READY", f"jm_id={jm_id} client_init_ms={int((time.perf_counter() - t_html_start) * 1000)}"
        )
        t_req = time.perf_counter()
        album_resp = client.get(f"/album/{jm_id}")
        album_req_ms = int((time.perf_counter() - t_req) * 1000)
        log_import_diag(
            "JM-HTML-ALBUM-RESP",
            f"jm_id={jm_id} duration_ms={album_req_ms} status={getattr(album_resp, 'status_code', None)} len={len(getattr(album_resp, 'content', b''))}",
        )

        if self._is_login_required_response(album_resp):
            if JM_USERNAME and JM_PASSWORD:
                logger.info("检测到受限车号 JM%s，尝试 HTML 会话自愈刷新重登并重试...", jm_id)
                client = self._make_html_client(force_refresh_session=True)
                album_resp = client.get(f"/album/{jm_id}")
                if self._is_login_required_response(album_resp):
                    raise ValueError(f"禁漫车号 JM{jm_id} 受权限保护（需登录查看），当前账号无权访问或登录会话已失效")
            else:
                cached = self._load_session_cache()
                if cached:
                    raise ValueError(
                        f"禁漫车号 JM{jm_id} 受权限保护（需登录查看），挂载的 jm_session.json 凭据已失效，请在 .env（或数据卷 backend/data/.env / docker-compose.yml）中配置 JM_USERNAME 与 JM_PASSWORD 以便自动重新登录"
                    )
                raise ValueError(
                    f"禁漫车号 JM{jm_id} 受权限保护（需登录查看），请在 .env（或数据卷 backend/data/.env / docker-compose.yml）中配置 JM_USERNAME 与 JM_PASSWORD 后重试"
                )

        if (
            "album_missing" in getattr(album_resp, "url", "")
            or "album_missing" in album_resp.text
            or "/error/" in getattr(album_resp, "url", "")
        ):
            raise ValueError(f"禁漫车号 JM{jm_id} 不存在或已被下架")

        try:
            detail = JmcomicText.analyse_jm_album_html(album_resp.text)
        except Exception as exc:
            if "album_id" in str(exc) or "pattern_html_album_" in str(exc):
                raise ValueError(f"禁漫车号 JM{jm_id} 页面解析失败（可能不存在或已被删除）") from exc
            raise
        uploader = self._parse_uploader(album_resp.text)
        if not getattr(detail, "pub_date", "") or not getattr(detail, "update_date", ""):
            h_pub, h_upd = self._extract_html_dates(album_resp.text)
            if h_pub and not getattr(detail, "pub_date", ""):
                detail.pub_date = h_pub
            if h_upd and not getattr(detail, "update_date", ""):
                detail.update_date = h_upd

        def fetch_photo_html(pid: str):
            nonlocal client
            t_ep = time.perf_counter()
            photo_resp = client.get(f"/photo/{pid}")
            if self._is_login_required_response(photo_resp):
                if JM_USERNAME and JM_PASSWORD:
                    logger.info("检测到单话 %s 受限，尝试 HTML 会话重登并重试...", pid)
                    client = self._make_html_client(force_refresh_session=True)
                    photo_resp = client.get(f"/photo/{pid}")
                else:
                    cached = self._load_session_cache()
                    if cached:
                        raise ValueError(
                            f"禁漫话数 {pid} 受权限保护（需登录查看），挂载的 jm_session.json 凭据已失效，请在 .env（或数据卷 backend/data/.env / docker-compose.yml）中配置 JM_USERNAME 与 JM_PASSWORD 以便自动重新登录"
                        )
                    raise ValueError(
                        f"禁漫话数 {pid} 受权限保护（需登录查看），请在 .env（或数据卷 backend/data/.env / docker-compose.yml）中配置 JM_USERNAME 与 JM_PASSWORD 后重试"
                    )
                if self._is_login_required_response(photo_resp):
                    raise ValueError(f"禁漫话数 {pid} 需登录后才能查看，当前账号无权访问或登录会话已失效")
            photo = JmcomicText.analyse_jm_photo_html(photo_resp.text)
            photo.from_album = detail
            ep_ms = int((time.perf_counter() - t_ep) * 1000)
            log_import_diag("JM-HTML-PHOTO", f"pid={pid} duration_ms={ep_ms} pages={len(photo.page_arr)}")
            return photo

        return self._assemble_fetched_comic(
            jm_id=jm_id,
            detail=detail,
            fetch_photo=fetch_photo_html,
            existing=existing,
            uploader=uploader,
            source_url=str(album_resp.url),
        )

    def _assemble_fetched_comic(
        self,
        jm_id: str,
        detail,
        fetch_photo,
        existing: FetchedComic | None = None,
        uploader: str | None = None,
        source_url: str = "",
        *,
        resolve_dates: Callable[[Any], None] | None = None,
        parallel_episodes: bool = False,
    ) -> FetchedComic:
        episodes = [(str(ep[0]), (ep[2] if len(ep) > 2 else "").strip()) for ep in (detail.episode_list or [])]
        if not episodes:
            episodes = [(jm_id, "")]

        multi = len(episodes) > 1

        existing_chapter_map = {c.id: c for c in (existing.meta.chapters if existing else [])}
        existing_pages_by_chap: dict[str, list[RemotePage]] = {}
        if existing:
            for p in existing.remote_pages:
                if p.chapter:
                    existing_pages_by_chap.setdefault(p.chapter, []).append(p)
                elif not existing.meta.chapters and len(episodes) > 1:
                    first_pid = episodes[0][0]
                    existing_pages_by_chap.setdefault(first_pid, []).append(p)

        api_has_page_count = int(detail.page_count or 0) > 0
        has_existing_pages = bool(existing and existing.remote_pages)
        all_existing_chaps_have_pages = bool(
            existing
            and all(
                c.page_count > 0 and len(existing_pages_by_chap.get(c.id, ())) == c.page_count
                for c in existing.meta.chapters
            )
        )
        # 多章节 JM 不再拿不可靠的 album total_photos 比对总页数（避免误触发全本重拉），
        # 只要既有章节无 0 页残缺且每话均有摄取页清单，即可零网络开销复用。
        all_ids_match = (
            existing is not None
            and has_existing_pages
            and multi
            and all_existing_chaps_have_pages
            and [c.id for c in existing.meta.chapters] == [ep[0] for ep in episodes]
        )
        single_match = (
            existing is not None
            and has_existing_pages
            and not multi
            and not existing.meta.chapters
            and (existing.meta.page_count == int(detail.page_count or 0) if api_has_page_count else True)
        )

        remote_pages: list[RemotePage] = []
        chapters: list[Chapter] = []
        first_photo = None
        episode1_photo = None
        latest_ep_date = ""

        now = datetime.now(UTC).isoformat()

        if all_ids_match or single_match:
            assert existing is not None
            remote_pages = [p.model_copy(deep=True) for p in existing.remote_pages]
            for i, page in enumerate(remote_pages, start=1):
                page.index = i
            chapters = [c.model_copy() for c in existing.meta.chapters]
            page_count = len(remote_pages)
            image_domain = str((existing.meta.raw or {}).get("image_domain", "") or "")
        else:
            referer_url = source_url or f"https://18comic.vip/album/{jm_id}"
            default_ua = (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0 Safari/537.36"
            )

            def _fetch_episode(pid: str, ptitle: str, ordinal: int) -> tuple[Any, list[RemotePage], str, str]:
                photo = fetch_photo(pid)
                page_arr = getattr(photo, "page_arr", None) or []
                if not page_arr:
                    raise RuntimeError(f"禁漫话数 {pid} 未返回有效画页列表（可能上游节点数据不完整）")
                if getattr(photo, "data_original_0", None):
                    photo.data_original_query_params = photo.get_data_original_query_params(photo.data_original_0)
                ep_pub = str(getattr(photo, "pub_date", "") or "").strip()

                ep_pages: list[RemotePage] = []
                for index in range(len(page_arr)):
                    image = photo.create_image_detail(index)
                    filename = f"{index + 1:05d}{image.img_file_suffix}"
                    ep_pages.append(
                        RemotePage(
                            index=0,
                            url=image.download_url,
                            file=filename,
                            ext=image.img_file_suffix,
                            scramble_id=str(photo.scramble_id or ""),
                            chapter=pid if multi else "",
                            headers={"Referer": referer_url, "User-Agent": default_ua},
                        )
                    )
                chap_title = ptitle or str(getattr(photo, "name", None) or f"第 {ordinal} 話")
                return photo, ep_pages, chap_title, ep_pub

            def _append_episode(ep_pages: list[RemotePage], pid: str, chap_title: str, ordinal: int) -> None:
                start = len(remote_pages) + 1
                for p in ep_pages:
                    p.index = len(remote_pages) + 1
                    remote_pages.append(p)
                if multi:
                    chapters.append(
                        Chapter(
                            id=pid,
                            index=ordinal,
                            title=chap_title,
                            page_count=len(ep_pages),
                            start=start,
                        )
                    )

            to_fetch: list[tuple[int, str, str]] = []
            reusable: dict[int, tuple[list[RemotePage], str]] = {}
            for ordinal, (pid, ptitle) in enumerate(episodes, start=1):
                cached_pages = existing_pages_by_chap.get(pid)
                cached_chap = existing_chapter_map.get(pid)
                can_reuse_chap = bool(
                    cached_pages
                    and (
                        (
                            cached_chap is not None
                            and cached_chap.page_count > 0
                            and len(cached_pages) == cached_chap.page_count
                        )
                        or (existing and not existing.meta.chapters and ordinal == 1)
                    )
                )
                if can_reuse_chap and cached_pages is not None:
                    copied = [p.model_copy(deep=True) for p in cached_pages]
                    for p in copied:
                        p.chapter = pid if multi else ""
                    chap_title = ptitle or (cached_chap.title if cached_chap else f"第 {ordinal} 話")
                    reusable[ordinal] = (copied, chap_title)
                else:
                    to_fetch.append((ordinal, pid, ptitle))

            fetched_map: dict[int, tuple[Any, list[RemotePage], str, str]] = {}
            if parallel_episodes and len(to_fetch) > 1:
                pool = self._get_fetch_pool()
                future_to_ord: dict[Future[tuple[Any, list[RemotePage], str, str]], int] = {}
                try:
                    for ordinal, pid, ptitle in to_fetch:
                        future_to_ord[pool.submit(_fetch_episode, pid, ptitle, ordinal)] = ordinal
                    for fut in as_completed(future_to_ord):
                        fetched_map[future_to_ord[fut]] = fut.result()
                finally:
                    for fut in future_to_ord:
                        if not fut.done():
                            fut.cancel()
            else:
                for ordinal, pid, ptitle in to_fetch:
                    fetched_map[ordinal] = _fetch_episode(pid, ptitle, ordinal)

            for ordinal, (pid, _ptitle) in enumerate(episodes, start=1):
                if ordinal in reusable:
                    copied, chap_title = reusable[ordinal]
                    _append_episode(copied, pid, chap_title, ordinal)
                else:
                    photo, ep_pages, chap_title, ep_pub = fetched_map[ordinal]
                    if first_photo is None:
                        first_photo = photo
                    if ordinal == 1:
                        episode1_photo = photo
                    if ep_pub and ep_pub != "0" and ep_pub > latest_ep_date:
                        latest_ep_date = ep_pub
                    _append_episode(ep_pages, pid, chap_title, ordinal)

            page_count = len(remote_pages)
            image_domain = (
                getattr(first_photo, "data_original_domain", "")
                if first_photo
                else str((existing.meta.raw or {}).get("image_domain", "") or "")
                if existing
                else ""
            )

        if resolve_dates is not None:
            resolve_dates(episode1_photo)

        # 防御性不变量守卫：确保任何分支都不可能落盘 0 页残缺作品或空章节
        if not remote_pages:
            raise RuntimeError(f"禁漫车号 JM{jm_id} 未解析到任何有效画页，拒绝收录残缺作品")
        if any(c.page_count <= 0 for c in chapters):
            raise RuntimeError(f"禁漫车号 JM{jm_id} 存在 0 页空章节，拒绝收录残缺作品")

        # 清洗 API 模式下被硬编码为 '0' 或 None 的字段，优先继承已有元数据
        raw_pub_date = str(getattr(detail, "pub_date", "") or "").strip()
        pub_date = (
            raw_pub_date
            if raw_pub_date and raw_pub_date != "0"
            else (existing.meta.published_at if existing and existing.meta.published_at != "0" else "")
        )
        # 上架日期单调不后移：若已有记录且更早，保留更早的首发时间（过滤历史 "0" 哨兵值）
        if existing and existing.meta.published_at and existing.meta.published_at != "0" and pub_date:
            pub_date = min(pub_date, existing.meta.published_at)

        raw_update_date = str(getattr(detail, "update_date", "") or "").strip()
        update_date = (
            raw_update_date
            if raw_update_date and raw_update_date != "0"
            else (existing.meta.updated_at if existing and existing.meta.updated_at != "0" else "")
        )
        if latest_ep_date and (not update_date or latest_ep_date > update_date):
            update_date = latest_ep_date
        # 更新日期单调不前移：绝不回退已有更新时间（过滤历史 "0" 哨兵值）
        if (
            existing
            and existing.meta.updated_at
            and existing.meta.updated_at != "0"
            and existing.meta.updated_at > update_date
        ):
            update_date = existing.meta.updated_at

        # 时序偏序约束：published_at <= updated_at
        if pub_date and (not update_date or pub_date > update_date):
            update_date = pub_date

        effective_uploader = uploader or (existing.meta.uploader if existing else None)

        meta = ComicMeta(
            source=self.key,
            source_id=jm_id,
            display_id=f"JM{jm_id}",
            title=str(getattr(detail, "name", "") or getattr(detail, "title", "") or ""),
            authors=list(getattr(detail, "authors", []) or []),
            works=list(getattr(detail, "works", []) or []),
            actors=list(getattr(detail, "actors", []) or []),
            tags=list(getattr(detail, "tags", []) or []),
            description=str(getattr(detail, "description", "") or ""),
            uploader=effective_uploader,
            page_count=page_count,
            published_at=pub_date,
            updated_at=update_date,
            views=format_count(getattr(detail, "views", "") or ""),
            likes=format_count(getattr(detail, "likes", "") or ""),
            comment_count=int(getattr(detail, "comment_count", 0) or 0),
            cover_count=min(COVER_COUNT, page_count) if page_count else COVER_COUNT,
            source_url=source_url or f"https://18comic.vip/album/{jm_id}",
            pages=[
                PageRecord.model_construct(
                    index=page.index,
                    file=page.file,
                    ext=page.ext,
                    cached=False,
                    chapter=page.chapter,
                    w=None,
                    h=None,
                )
                for page in remote_pages
            ],
            chapters=chapters,
            imported_at=now,
            last_checked_at=now,
            raw={
                "album": {k: v for k, v in detail.__dict__.items() if not k.startswith("_")},
                "uploader": uploader,
                "image_domain": image_domain,
                "chapters": [c.model_dump() for c in chapters],
            },
        )

        return FetchedComic(meta=meta, remote_pages=remote_pages)

    def fetch(
        self,
        raw_id: str,
        *,
        existing: FetchedComic | None = None,
        groups_to_fetch: list[str] | None = None,
    ) -> FetchedComic:
        jm_id = self.normalize_id(raw_id)
        t_jm_fetch = time.perf_counter()
        log_import_diag("JM-FETCH-START", f"jm_id={jm_id} raw_id={raw_id}")

        # 1. 优先使用 API 客户端（针对受限画卷天然适配 AVS 凭据，无网页 CAPTCHA 与 album_missing 假拦截）
        try:
            fetched = self._fetch_via_api(jm_id, existing=existing)
            total_ms = int((time.perf_counter() - t_jm_fetch) * 1000)
            log_import_diag(
                "JM-FETCH-SUCCESS", f"jm_id={jm_id} client=api total_ms={total_ms} pages={len(fetched.remote_pages)}"
            )
            return fetched
        except (ValueError, RuntimeError) as exc:
            # 若是明确的权限/账号配置错误，直接上浮明确提示，不再做无意义的 HTML 重试
            if "受权限保护" in str(exc) or "需登录查看" in str(exc):
                total_ms = int((time.perf_counter() - t_jm_fetch) * 1000)
                log_import_diag("JM-FETCH-AUTH-FAIL", f"jm_id={jm_id} total_ms={total_ms} error={exc}")
                raise
            total_ms = int((time.perf_counter() - t_jm_fetch) * 1000)
            log_import_diag("JM-API-FAIL-DOWNGRADE", f"jm_id={jm_id} api_ms={total_ms} error={_mask_sensitive(exc)}")
            logger.warning(
                "禁漫 API 客户端解析车号 JM%s 失败: %s，尝试降级到 HTML 网页解析...", jm_id, _mask_sensitive(exc)
            )
        except Exception as exc:
            total_ms = int((time.perf_counter() - t_jm_fetch) * 1000)
            log_import_diag("JM-API-EXC-DOWNGRADE", f"jm_id={jm_id} api_ms={total_ms} error={_mask_sensitive(exc)}")
            logger.warning(
                "禁漫 API 客户端解析车号 JM%s 异常: %s，尝试降级到 HTML 网页解析...", jm_id, _mask_sensitive(exc)
            )

        # 2. 降级到既有的 HTML 网页客户端解析
        t_html_entry = time.perf_counter()
        try:
            fetched = self._fetch_via_html(jm_id, existing=existing)
        except ValueError:
            raise
        except Exception as exc:
            raise RuntimeError(_mask_sensitive(exc)) from None
        total_ms = int((time.perf_counter() - t_jm_fetch) * 1000)
        html_ms = int((time.perf_counter() - t_html_entry) * 1000)
        log_import_diag(
            "JM-FETCH-SUCCESS",
            f"jm_id={jm_id} client=html total_ms={total_ms} html_ms={html_ms} pages={len(fetched.remote_pages)}",
        )
        return fetched

    _is_image_bytes = staticmethod(is_valid_image)

    # One session per thread + connection pooling. Creating a brand new session
    # per page was the biggest cost: each one did a fresh TLS handshake, and any
    # flaky image made the whole (pre)fetch appear to hang for tens of seconds.
    _tls = threading.local()

    def _session(self):
        session = getattr(self._tls, "session", None)
        proxies = self._get_image_proxies()
        if session is None:
            session = curl_requests.Session(impersonate="chrome")
            if proxies:
                session.proxies = proxies
            self._tls.session = session
        else:
            session.proxies = proxies or {}
        return session

    @staticmethod
    def _cache_bust(url: str, attempt: int) -> str:
        """Add a fresh query param so a sticky CDN error can be dodged."""
        marker = f"_r={int(time.time())}{attempt}"
        if "?" in url:
            return f"{url}&{marker}"
        return f"{url}?{marker}"

    def download_page(self, comic: FetchedComic, page: RemotePage) -> bytes:
        # download_gate 仅包裹 _do_download 内的单次远端 HTTP 取图，
        # 不把重试退避休眠与 Pillow 解密算图计入网络并发占闸时间。
        return self._do_download(comic, page)

    def _do_download(self, comic: FetchedComic, page: RemotePage) -> bytes:
        from jmcomic import JmModuleConfig

        session = self._session()
        headers = dict(page.headers)
        headers.setdefault("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")

        parsed_url = urlparse(page.url)
        orig_domain = parsed_url.hostname or ""

        # 构建包含官方多 CDN 集群的容灾候选池 (Multi-CDN Failover)，严格过滤内网与不安全主机
        cdn_candidates: list[str] = [orig_domain] if orig_domain and _is_safe_remote_domain(orig_domain) else []
        for cand in JmModuleConfig.DOMAIN_IMAGE_LIST:
            if cand and _is_safe_remote_domain(cand) and cand not in cdn_candidates:
                cdn_candidates.append(cand)
        if not cdn_candidates:
            raise RuntimeError(f"未找到可信安全的图片 CDN 域名（原始域名受限或已被阻断: {orig_domain}）")

        last_err: RuntimeError | None = None
        max_attempts = max(4, min(len(cdn_candidates), 6))

        for attempt in range(max_attempts):
            curr_domain = cdn_candidates[attempt % len(cdn_candidates)]
            target_url = parsed_url._replace(netloc=curr_domain, scheme="https").geturl()
            url = target_url if attempt == 0 else self._cache_bust(target_url, attempt)

            try:
                with download_gate:
                    resp = safe_get_with_redirects(
                        session,
                        url,
                        host_validator=_validate_jm_redirect_host,
                        headers=headers,
                        timeout=35,
                        max_bytes=MAX_REMOTE_PAGE_BYTES,
                    )
            except Exception as exc:
                safe_exc = _mask_sensitive(exc)
                last_err = RuntimeError(
                    f"下载图片失败 {comic.meta.display_id} 第{page.index}页 ({curr_domain}): {safe_exc}"
                )
                time.sleep(0.3 * (attempt + 1))
                continue

            if resp.status_code == 200:
                if not self._is_image_bytes(resp.content):
                    last_err = RuntimeError(
                        f"下载图片异常 {comic.meta.display_id} 第{page.index}页 ({curr_domain}): "
                        f"收到非图像内容 (长度 {len(resp.content)}B，可能为上游 CDN/WAF 拦截页)"
                    )
                    time.sleep(0.3 * (attempt + 1))
                    continue
                return self._decode_page(page, resp.content)

            last_err = RuntimeError(
                f"下载图片失败 {comic.meta.display_id} 第{page.index}页 ({curr_domain}): HTTP {resp.status_code}"
            )
            time.sleep(0.3 * (attempt + 1))

        raise last_err or RuntimeError(f"下载图片失败 {comic.meta.display_id} 第{page.index}页: 未知错误")

    @staticmethod
    def _resolve_ram_tmp_dir() -> str | None:
        """Linux 存在可写且余量 ≥16MB 的 /dev/shm 内存盘时优先返回它，避免 JM 解密额外读写物理磁盘。"""
        shm = "/dev/shm"
        if not (os.path.isdir(shm) and os.access(shm, os.W_OK | os.X_OK)):
            return None
        try:
            st = os.statvfs(shm)
            if st.f_bavail * st.f_frsize >= 16 * 1024 * 1024:
                return shm
        except OSError:
            return None
        return None

    @classmethod
    def _decode_page(cls, page: RemotePage, raw: bytes) -> bytes:
        """Apply jmcomic's official JM image de-scramble algorithm.

        The page is downloaded raw and then decoded with ``JmImageTool``, the
        exact routine used by ``JmDownloader`` / ``download_image``.
        """
        from jmcomic import JmImageTool

        if not page.scramble_id:
            return raw

        url = page.url.split("?", 1)[0]
        try:
            num = JmImageTool.get_num_by_url(page.scramble_id, url)
        except Exception as exc:
            logger.warning("解析图片分割数异常 (%s, %s): %s，回退为原图", page.scramble_id, url, exc)
            return raw
        if num == 0:
            return raw

        raw_ext = (page.ext or "").strip().lower()
        safe_ext = raw_ext if raw_ext in IMAGE_EXTS else ".webp"

        def _decode_in_dir(base_dir: str | None) -> bytes:
            with tempfile.TemporaryDirectory(prefix="pr_jm_", dir=base_dir) as tmp_dir:
                tmp_path = Path(tmp_dir) / f"decoded{safe_ext}"
                with _PILLOW_SEMAPHORE:
                    source = JmImageTool.open_image(raw)
                    try:
                        JmImageTool.decode_and_save(num, source, str(tmp_path))
                    finally:
                        source.close()
                return tmp_path.read_bytes()

        ram_dir = cls._resolve_ram_tmp_dir()
        if ram_dir is not None:
            try:
                return _decode_in_dir(ram_dir)
            except OSError as exc:
                if exc.errno not in _RAMDISK_FALLBACK_ERRNOS:
                    raise
        return _decode_in_dir(None)

    def format_cover_url(self, source_id: str) -> str:
        """Synthesize canonical remote cover URL for JM album."""
        try:
            aid = self.normalize_id(source_id)
            return f"https://cdn-msp.jmdanjonproxy.vip/media/albums/{aid}_3x4.jpg"
        except ValueError, TypeError:
            return ""

    def download_cover_by_url(self, cover_url: str) -> bytes | None:
        """Downloads discovery cover image bytes with candidate CDN fallbacks and magic byte sniffing."""
        if not cover_url or not cover_url.strip():
            return None
        parsed = urlparse(cover_url.strip())
        if parsed.scheme not in ("http", "https"):
            return None

        # Defense-in-depth: Block path traversal and enforce normalized path structure
        raw_path = parsed.path or ""
        if ".." in raw_path or "%2e" in raw_path.lower():
            return None
        norm_path = posixpath.normpath(raw_path)
        if not norm_path.startswith(("/media/albums/", "/media/photos/")):
            return None
        if not norm_path.lower().endswith((".jpg", ".jpeg", ".webp", ".png", ".avif")):
            return None

        original_host = (parsed.hostname or "").lower()
        if not _is_safe_remote_domain(original_host):
            return None

        from jmcomic import JmModuleConfig

        # 仅信任静态官方 JM 图床/站点后缀，避免上游 /setting 动态注入的任意公网域名绕过封面代理白名单
        if not _is_authorized_jm_cover_host(original_host):
            return None

        cdn_candidates: list[str] = [original_host]
        for cand in JmModuleConfig.DOMAIN_IMAGE_LIST:
            if (
                cand
                and _is_safe_remote_domain(cand)
                and _is_authorized_jm_cover_host(cand)
                and cand not in cdn_candidates
            ):
                cdn_candidates.append(cand)

        headers = {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0 Safari/537.36"
            ),
            "Referer": f"https://{self._cached_html_domain() or '18comic.vip'}/",
            "Accept": "image/webp,image/apng,image/*,*/*;q=0.8",
        }
        session = self._session()
        max_attempts = min(len(cdn_candidates), 3)

        for attempt in range(max_attempts):
            curr_domain = cdn_candidates[attempt % len(cdn_candidates)]
            target_url = parsed._replace(
                netloc=curr_domain, scheme="https", path=norm_path, query="", fragment=""
            ).geturl()
            try:
                resp = session.get(target_url, headers=headers, timeout=8, allow_redirects=False, stream=True)
                if resp.status_code == 200:
                    body = read_bounded_response(resp, max_bytes=MAX_REMOTE_COVER_BYTES)
                    if 16 <= len(body) <= MAX_REMOTE_COVER_BYTES and self._is_image_bytes(body):
                        return body
                else:
                    _close_response(resp)
                if resp.status_code == 404 and "_3x4.jpg" in target_url:
                    alt_url = target_url.replace("_3x4.jpg", ".jpg")
                    alt_resp = session.get(alt_url, headers=headers, timeout=5, allow_redirects=False, stream=True)
                    if alt_resp.status_code == 200:
                        alt_body = read_bounded_response(alt_resp, max_bytes=MAX_REMOTE_COVER_BYTES)
                        if 16 <= len(alt_body) <= MAX_REMOTE_COVER_BYTES and self._is_image_bytes(alt_body):
                            return alt_body
                    else:
                        _close_response(alt_resp)
            except Exception:
                continue
        return None

    def fetch_ranking(self, timeframe: str = "week", page: int = 1, limit: int = 20) -> list[DiscoveryItem]:
        from jmcomic import JmModuleConfig

        JmModuleConfig.FLAG_ENABLE_JM_LOG = False
        client = self._make_api_client()

        def _query_ranking(c: Any) -> Any:
            if timeframe == "day":
                return c.day_ranking(page=page)
            if timeframe == "month":
                return c.month_ranking(page=page)
            return c.week_ranking(page=page)

        resp = None
        try:
            resp = _query_ranking(client)
        except Exception as exc:
            retry_success = False
            if JM_USERNAME and JM_PASSWORD:
                logger.info("禁漫拉取排行榜异常，尝试自愈刷新凭据重试: %s", _mask_sensitive(exc))
                try:
                    client = self._make_api_client(force_refresh_session=True)
                    resp = _query_ranking(client)
                    retry_success = True
                except Exception as exc_retry:
                    logger.warning("禁漫自愈刷新拉取榜单重试失败: %s，准备降级为匿名榜单", _mask_sensitive(exc_retry))
            if not retry_success:
                logger.info("尝试降级为匿名客户端拉取禁漫排行榜...")
                try:
                    anon_client = self._make_api_client(anonymous=True)
                    resp = _query_ranking(anon_client)
                except ValueError:
                    raise
                except Exception as exc_anon:
                    raise RuntimeError(_mask_sensitive(exc_anon)) from None

        ranking_domain = self._cached_html_domain() or "18comic.vip"

        items: list[DiscoveryItem] = []
        if hasattr(resp, "content") and resp.content:
            raw_list = resp.content[:limit] if limit > 0 else resp.content
            for item in raw_list:
                if isinstance(item, tuple) and len(item) == 2 and isinstance(item[1], dict):
                    data = item[1]
                    aid = str(data.get("id") or item[0])
                    name = str(data.get("name") or "")
                    author = str(data.get("author") or "")
                    cat_info = data.get("category")
                    category = ""
                    if isinstance(cat_info, dict):
                        category = str(cat_info.get("title") or "")
                    elif isinstance(cat_info, str):
                        category = cat_info

                    items.append(
                        DiscoveryItem(
                            id=f"JM{aid}",
                            source_id=aid,
                            source="jm",
                            title=name,
                            author=author,
                            category=category,
                            cover_url=self.format_cover_url(aid),
                            url=f"https://{ranking_domain}/album/{aid}",
                        )
                    )
        return items
