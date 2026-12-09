import ipaddress
import re
import secrets
import time
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlparse, urlsplit

import anyio
from fastapi import HTTPException, Request, Response

from .abuse import is_ip_login_locked, record_ip_login_failure_and_check_lock
from .config import (
    AUTH_SECRET,
    COOKIE_NAME,
    CORS_ALLOW_LAN,
    CORS_ORIGINS,
    DEV_LAN_ORIGIN_REGEX,
    DEV_MODE,
    DEVICE_COOKIE_NAME,
    ENABLE_HOTLINK_PROTECTION,
    MACHINE_TOKEN,
    TRUST_CLOUDFLARE,
    TRUST_FORWARDED_HEADERS,
    TRUSTED_PROXY_NETWORKS,
)
from .db import (
    get_cached_device_by_token,
    get_cached_direct_pass,
    get_device_by_token,
    get_direct_pass,
    get_guest_pass_by_token,
    has_cached_curator_session,
    touch_device_active,
    verify_and_touch_curator_session,
)
from .db import (
    passes as _passes_db_mod,
)

_DEVICE_TOUCH_THROTTLE_SEC = 60
_STATE_CHANGING_METHODS: frozenset[str] = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_DEV_LAN_ORIGIN_RE = re.compile(DEV_LAN_ORIGIN_REGEX, re.IGNORECASE)
_DEV_ALLOWED_HOSTS: frozenset[str] = frozenset(
    {
        "localhost",
        "localhost:5173",
        "localhost:4173",
        "localhost:8000",
        "127.0.0.1",
        "127.0.0.1:5173",
        "127.0.0.1:4173",
        "127.0.0.1:8000",
        "0.0.0.0",
        "0.0.0.0:5173",
        "0.0.0.0:4173",
        "0.0.0.0:8000",
    }
)


_LOOPBACK_PREVIEW_ORIGINS: frozenset[str] = frozenset(
    {
        "localhost:4173",
        "127.0.0.1:4173",
        "[::1]:4173",
    }
)
_LOOPBACK_HOSTNAMES: frozenset[str] = frozenset({"localhost", "127.0.0.1", "::1"})
_DOC_IPV6_NETWORK = ipaddress.IPv6Network("2001:db8::/32")

# Official Cloudflare IPv4 & IPv6 edge CIDR blocks (https://www.cloudflare.com/ips/)
CLOUDFLARE_NETWORKS: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = tuple(
    ipaddress.ip_network(cidr)
    for cidr in (
        "173.245.48.0/20",
        "103.21.244.0/22",
        "103.22.200.0/22",
        "103.31.4.0/22",
        "141.101.64.0/18",
        "108.162.192.0/18",
        "190.93.240.0/20",
        "188.114.96.0/20",
        "197.234.240.0/22",
        "198.41.128.0/17",
        "162.158.0.0/15",
        "104.16.0.0/13",
        "104.24.0.0/14",
        "172.64.0.0/13",
        "131.0.72.0/22",
        "2400:cb00::/32",
        "2606:4700::/32",
        "2803:f800::/32",
        "2405:b500::/32",
        "2405:8100::/32",
        "2a06:98c0::/29",
        "2c0f:f248::/32",
    )
)


@dataclass(slots=True, frozen=True)
class RequestAuthIdentity:
    """Resolved per-request principal metadata for live SSE tagging and non-IP ticket rate limiting."""

    kind: Literal["curator", "guest", "direct", "machine", "anon"] = "anon"
    session_token: str | None = None
    pass_id: int | None = None
    device_id: int | None = None
    direct_pass_id: int | str | None = None
    expires_at: float | int | None = None


_ANON_IDENTITY = RequestAuthIdentity(kind="anon")
_OPEN_CURATOR_IDENTITY = RequestAuthIdentity(kind="curator")
_MACHINE_IDENTITY = RequestAuthIdentity(kind="machine")


class _AuthCacheMiss(Exception):
    """内部哨兵：纯内存鉴权快路径未命中或需写库，交由线程池慢路径处理。"""


def safe_compare_digest(a: str, b: str) -> bool:
    """Constant-time string comparison safe for arbitrary UTF-8 (including non-ASCII/surrogates)."""
    return secrets.compare_digest(
        a.encode("utf-8", errors="surrogatepass"),
        b.encode("utf-8", errors="surrogatepass"),
    )


def is_auth_required() -> bool:
    """True if curator secret is configured."""
    return bool(AUTH_SECRET)


def _parse_ip_token(raw: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """Parse a raw IP (or IP:port / [IPv6]:port) string, unwrapping IPv4-mapped IPv6 literals."""
    s = raw.strip()
    if not s:
        return None
    if s.startswith("["):
        end = s.find("]")
        if end < 0:
            return None
        rest = s[end + 1 :].strip()
        if rest and not (rest.startswith(":") and rest[1:].isdigit()):
            return None
        s = s[1:end].strip()
    elif "." in s and s.count(":") == 1:
        host_part, port_part = s.rsplit(":", 1)
        if port_part.isdigit():
            s = host_part.strip()
    try:
        addr = ipaddress.ip_address(s)
    except ValueError:
        return None
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    return addr


def _ip_in_networks(
    addr: ipaddress.IPv4Address | ipaddress.IPv6Address,
    networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...],
) -> bool:
    return any(addr.version == net.version and addr in net for net in networks)


def _get_header_values(request: Request, header_name: str) -> list[str]:
    """Return all non-empty header lines in wire order (compatible with both Starlette Headers and MagicMock)."""
    headers = getattr(request, "headers", None)
    if headers is None:
        return []
    getlist = getattr(headers, "getlist", None)
    if callable(getlist):
        vals = getlist(header_name)
        if isinstance(vals, list | tuple):
            return [v for v in vals if isinstance(v, str) and v.strip()]
    val = headers.get(header_name)
    return [val] if isinstance(val, str) and val.strip() else []


def _get_raw_peer_host(request: Request) -> str:
    client = getattr(request, "client", None)
    if client and hasattr(client, "host") and isinstance(client.host, str):
        return client.host.strip()
    return ""


def _is_peer_trusted_proxy(
    raw_peer: str,
    peer_ip: ipaddress.IPv4Address | ipaddress.IPv6Address | None,
) -> bool:
    if not TRUST_FORWARDED_HEADERS:
        return False
    # Synthetic in-process test scopes (MagicMock without client.host or Starlette TestClient "testclient")
    if raw_peer in ("", "testclient"):
        return True
    if peer_ip is None:
        return False
    if _ip_in_networks(peer_ip, TRUSTED_PROXY_NETWORKS):
        return True
    return bool(TRUST_CLOUDFLARE and _ip_in_networks(peer_ip, CLOUDFLARE_NETWORKS))


def _peel_forwarded_chain(
    request: Request,
    raw_peer: str,
) -> tuple[
    ipaddress.IPv4Address | ipaddress.IPv6Address | None,
    int,
    ipaddress.IPv4Address | ipaddress.IPv6Address | None,
    str,
]:
    """Peel X-Forwarded-For right-to-left across TRUSTED_PROXY_NETWORKS.

    Returns ``(first_untrusted_ip, trusted_hops_peeled, first_valid_xff_ip, synthetic_fallback_str)``.
    """
    raw_xff_lines = _get_header_values(request, "x-forwarded-for")
    trusted_peeled = 0
    first_valid_xff: ipaddress.IPv4Address | ipaddress.IPv6Address | None = None
    synthetic_raw_fallback = ""

    if raw_xff_lines:
        xff_parts = [part.strip() for line in raw_xff_lines for part in line.split(",") if part.strip()]
        for part in xff_parts:
            parsed = _parse_ip_token(part)
            if parsed is not None:
                first_valid_xff = parsed
                break
        for part in reversed(xff_parts):
            hop_ip = _parse_ip_token(part)
            if hop_ip is None:
                if not raw_peer and not synthetic_raw_fallback:
                    synthetic_raw_fallback = part[:45]
                continue
            if _ip_in_networks(hop_ip, TRUSTED_PROXY_NETWORKS):
                trusted_peeled += 1
                continue
            return hop_ip, trusted_peeled, first_valid_xff, synthetic_raw_fallback

    # X-Real-IP fallback when trusted proxy omits X-Forwarded-For (or all XFF hops were internal trusted proxies)
    for raw_xri in reversed(_get_header_values(request, "x-real-ip")):
        xri_ip = _parse_ip_token(raw_xri)
        if xri_ip is not None:
            if not _ip_in_networks(xri_ip, TRUSTED_PROXY_NETWORKS):
                return xri_ip, trusted_peeled, first_valid_xff, synthetic_raw_fallback
            if first_valid_xff is None:
                first_valid_xff = xri_ip

    return None, trusted_peeled, first_valid_xff, synthetic_raw_fallback


def _is_verified_cloudflare_hop(
    peer_ip: ipaddress.IPv4Address | ipaddress.IPv6Address | None,
    peeled_ip: ipaddress.IPv4Address | ipaddress.IPv6Address | None,
    cf_ip: ipaddress.IPv4Address | ipaddress.IPv6Address | None = None,
) -> bool:
    """True only when TRUST_CLOUDFLARE is enabled and entry hop came via Cloudflare edge CIDRs or local tunnel."""
    if not TRUST_CLOUDFLARE:
        return False
    if peeled_ip is None:
        return True
    if _ip_in_networks(peeled_ip, CLOUDFLARE_NETWORKS):
        return True
    if peer_ip is not None and _ip_in_networks(peer_ip, CLOUDFLARE_NETWORKS):
        return True
    return bool(cf_ip is not None and peeled_ip == cf_ip)


def get_client_ip(request: Request) -> str:
    """Extract canonical client IP, peeling trusted proxy hops right-to-left only when peer is trusted.

    - Direct peers outside ``TRUSTED_PROXY_NETWORKS`` (and outside Cloudflare CIDRs) cannot spoof any header.
    - ``X-Forwarded-For`` is joined across all header lines and peeled right-to-left past ``TRUSTED_PROXY_NETWORKS``,
      with ``X-Real-IP`` fallback for single-header reverse proxies.
    - ``CF-Connecting-IP`` is honored ONLY when ``TRUST_CLOUDFLARE`` is True AND the entry hop is verified as
      a Cloudflare edge CIDR or local ``cloudflared`` tunnel (blocking Split-Horizon LAN & direct-origin spoofing).
    """
    raw_peer = _get_raw_peer_host(request)
    peer_ip = _parse_ip_token(raw_peer) if raw_peer else None

    if not _is_peer_trusted_proxy(raw_peer, peer_ip):
        return peer_ip.compressed if peer_ip is not None else raw_peer[:45]

    peeled_ip, _peeled_count, first_trusted_xff, synthetic_fallback = _peel_forwarded_chain(request, raw_peer)

    if TRUST_CLOUDFLARE:
        cf_lines = _get_header_values(request, "cf-connecting-ip")
        if cf_lines:
            cf_candidate = cf_lines[-1].strip()
            cf_ip = _parse_ip_token(cf_candidate)
            if cf_ip is not None and _is_verified_cloudflare_hop(peer_ip, peeled_ip, cf_ip):
                return cf_ip.compressed

    if peeled_ip is not None:
        return peeled_ip.compressed
    if first_trusted_xff is not None:
        return first_trusted_xff.compressed
    if synthetic_fallback:
        return synthetic_fallback
    if peer_ip is not None:
        return peer_ip.compressed
    return raw_peer[:45] if raw_peer != "testclient" else "127.0.0.1"


def normalize_rate_limit_ip(ip: str) -> str:
    """Normalize IP for rate-limit / SSE / brute-force buckets (canonical IPv4, or /64 prefix for public IPv6)."""
    if not ip or not isinstance(ip, str):
        return ""
    parsed = _parse_ip_token(ip)
    if parsed is None:
        return ip.strip()[:45]
    if isinstance(parsed, ipaddress.IPv4Address):
        return parsed.compressed
    if parsed.is_global or parsed in _DOC_IPV6_NETWORK:
        return str(ipaddress.IPv6Network((parsed, 64), strict=False))
    return parsed.compressed


def extract_header_token(request: Request) -> str:
    """Extract explicit auth token from Authorization (Bearer) or X-Auth-Token headers only (no cookies/query)."""
    headers = request.headers
    auth_header = headers.get("authorization")
    if auth_header and isinstance(auth_header, str):
        stripped = auth_header.strip()
        if len(stripped) > 7 and stripped[:7].lower() == "bearer ":
            tok = stripped[7:].strip()
            if tok:
                return tok

    x_token = headers.get("x-auth-token")
    if x_token and isinstance(x_token, str):
        stripped_x = x_token.strip()
        if stripped_x:
            return stripped_x

    return ""


def extract_token(request: Request) -> str:
    # 1-2. Explicit Authorization Bearer or X-Auth-Token header
    header_tok = extract_header_token(request)
    if header_tok:
        return header_tok

    # 3. Http Cookie (used by browser img tags and SPA)
    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token:
        stripped_c = cookie_token.strip()
        if stripped_c:
            return stripped_c

    # 4. Query param (?token=xxx or ?temp_token=xxx) — skip parsing when query string is empty
    scope = getattr(request, "scope", None)
    if not isinstance(scope, dict) or scope.get("query_string"):
        qp = request.query_params
        raw_q = (qp.get("token") or "").strip() or (qp.get("temp_token") or "").strip()
        if raw_q:
            return raw_q

    return ""


def extract_device_token(request: Request) -> str:
    # 1. Header X-Device-Token
    x_dev = request.headers.get("x-device-token")
    if x_dev:
        stripped_x = x_dev.strip()
        if stripped_x:
            return stripped_x

    # 2. Cookie
    cookie_dev = request.cookies.get(DEVICE_COOKIE_NAME)
    if cookie_dev:
        stripped_c = cookie_dev.strip()
        if stripped_c:
            return stripped_c

    return ""


def _peek_curator_session_expires_at(token: str) -> int | None:
    clean = token.strip()
    cache = getattr(_passes_db_mod, "_curator_session_cache", None)
    if isinstance(cache, dict):
        entry = cache.get(clean)
        if isinstance(entry, tuple) and len(entry) >= 3 and isinstance(entry[2], int | float):
            return int(entry[2])
    return None


def _set_resolved_auth(
    request: Request,
    ctx: tuple[str, str, str],
    identity: RequestAuthIdentity,
) -> tuple[str, str, str]:
    request.state.user_context = ctx
    request.state.auth_identity = identity
    return ctx


def _resolve_user_context(
    request: Request,
    *,
    cache_only: bool = False,
    _token: str | None = None,
    _x_machine: str | None = None,
) -> tuple[str, str, str]:
    """单一鉴权判定树；cache_only=True 时严格零 SQLite I/O，未命中抛出 _AuthCacheMiss。"""
    cached_ctx = getattr(request.state, "user_context", None)
    if isinstance(cached_ctx, tuple) and len(cached_ctx) == 3 and all(isinstance(part, str) for part in cached_ctx):
        if not isinstance(getattr(request.state, "auth_identity", None), RequestAuthIdentity):
            uid, _uname, role = cached_ctx
            kind: Literal["curator", "guest", "direct", "machine", "anon"] = (
                "curator"
                if role == "admin"
                else "machine"
                if role == "machine"
                else ("direct" if uid.startswith("direct:") else "guest")
                if role == "guest"
                else "anon"
            )
            request.state.auth_identity = RequestAuthIdentity(kind=kind)
        return cached_ctx

    if not is_auth_required():
        return _set_resolved_auth(request, ("curator", "馆长", "admin"), _OPEN_CURATOR_IDENTITY)

    token = extract_token(request) if _token is None else _token
    # 带了凭据却对不上任何身份时记一笔，交给 _enforce_credential_attempts 计 IP 失败：
    # 任何 /api 请求都会拿 token 比馆长口令与机器密钥，不计数就等于开放在线爆破
    request.state.bad_credential = False

    # 1. Curator or Machine token check (skip extracting device_token on curator/machine fast path)
    if token:
        if token.startswith("cs_curator_"):
            if cache_only:
                if has_cached_curator_session(token):
                    return _set_resolved_auth(
                        request,
                        ("curator", "馆长", "admin"),
                        RequestAuthIdentity(
                            kind="curator",
                            session_token=token,
                            expires_at=_peek_curator_session_expires_at(token),
                        ),
                    )
                raise _AuthCacheMiss()
            if verify_and_touch_curator_session(token):
                return _set_resolved_auth(
                    request,
                    ("curator", "馆长", "admin"),
                    RequestAuthIdentity(
                        kind="curator",
                        session_token=token,
                        expires_at=_peek_curator_session_expires_at(token),
                    ),
                )
        if AUTH_SECRET and safe_compare_digest(token, AUTH_SECRET):
            return _set_resolved_auth(request, ("curator", "馆长", "admin"), _OPEN_CURATOR_IDENTITY)

    x_machine = (request.headers.get("x-machine-token") or "").strip() if _x_machine is None else _x_machine
    machine_by_token = bool(MACHINE_TOKEN and token and safe_compare_digest(token, MACHINE_TOKEN))
    machine_by_header = bool(MACHINE_TOKEN and x_machine and safe_compare_digest(x_machine, MACHINE_TOKEN))
    if x_machine and not machine_by_header:
        request.state.bad_credential = True
    if machine_by_token or machine_by_header:
        # 靠请求头认成机器时，同带的 token 就是一次没猜中的馆长口令
        if token and not machine_by_token:
            request.state.bad_credential = True
        return _set_resolved_auth(request, ("machine", "Paper Studio", "machine"), _MACHINE_IDENTITY)

    # 2. Device token check (fast path for established device sessions)
    device_token = extract_device_token(request)
    if device_token:
        dev = get_cached_device_by_token(device_token) if cache_only else get_device_by_token(device_token)
        if dev is None:
            if cache_only:
                raise _AuthCacheMiss()
            # Device token was provided but evicted or deleted
            if token and get_direct_pass(token) is None and get_guest_pass_by_token(token) is None:
                request.state.bad_credential = True
            return _set_resolved_auth(request, ("anonymous", "设备已失效或已被踢下线", "unauthorized"), _ANON_IDENTITY)

        if token and not safe_compare_digest(token, dev.get("pass_token") or ""):
            request.state.bad_credential = True
        now = int(time.time())
        if not dev["pass_is_active"]:
            return _set_resolved_auth(request, ("anonymous", "已停用", "unauthorized"), _ANON_IDENTITY)
        if dev["pass_expires_at"] and now > dev["pass_expires_at"]:
            return _set_resolved_auth(request, ("anonymous", "已过期", "expired"), _ANON_IDENTITY)

        client_ip = get_client_ip(request)
        # Throttle database write: touch device active only if > 60s elapsed or IP changed
        last_active = int(dev.get("last_active_at", 0) or 0)
        if (now - last_active > _DEVICE_TOUCH_THROTTLE_SEC) or (client_ip and dev.get("last_ip") != client_ip):
            if cache_only:
                raise _AuthCacheMiss()
            touch_device_active(dev["id"], client_ip)
        request.state.device_id = dev["id"]
        return _set_resolved_auth(
            request,
            (f"guest:{dev['pass_id']}", dev["username"], "guest"),
            RequestAuthIdentity(
                kind="guest",
                pass_id=int(dev["pass_id"]),
                device_id=int(dev["id"]),
                expires_at=dev.get("pass_expires_at"),
            ),
        )

    # 3. Direct pass token check (Single-Book Sandbox)
    if token:
        dp = get_cached_direct_pass(token) if cache_only else get_direct_pass(token)
        if dp is not None:
            return _set_resolved_auth(
                request,
                (f"direct:{dp['source']}:{dp['source_id']}", "临时单本读者", "guest"),
                RequestAuthIdentity(
                    kind="direct",
                    direct_pass_id=dp.get("id") if dp.get("id") is not None else dp.get("token"),
                    expires_at=dp.get("expires_at"),
                ),
            )
        if cache_only:
            raise _AuthCacheMiss()

    # 4. Pass token check
    # Under ADR 0008, all guest access to protected endpoints MUST be authenticated via an active
    # device session (device_token). A bare pass token cannot grant 'guest' role without PIN verification.
    if token:
        pass_item = get_guest_pass_by_token(token)
        if pass_item is not None:
            if not pass_item["is_active"]:
                ctx = ("anonymous", "已停用", "unauthorized")
            elif pass_item["is_expired"]:
                ctx = ("anonymous", "已过期", "expired")
            elif pass_item.get("is_claimed") or pass_item.get("pin_hash"):
                ctx = ("anonymous", "需要 PIN 码验证", "unauthorized")
            else:
                ctx = ("anonymous", "待认领通行证", "unauthorized")
            return _set_resolved_auth(request, ctx, _ANON_IDENTITY)

    if token:
        request.state.bad_credential = True
    return _set_resolved_auth(request, ("anonymous", "未授权", "unauthorized"), _ANON_IDENTITY)


def get_request_auth_identity(request: Request) -> RequestAuthIdentity:
    """Return structured authentication identity for the current request (resolving auth if not yet populated)."""
    existing = getattr(request.state, "auth_identity", None)
    if not isinstance(existing, RequestAuthIdentity):
        _resolve_user_context(request, cache_only=False)
        existing = getattr(request.state, "auth_identity", None)
    return existing if isinstance(existing, RequestAuthIdentity) else _ANON_IDENTITY


def get_user_context(request: Request) -> tuple[str, str, str]:
    """Returns (user_id, username, role) where role is 'admin' | 'guest' | 'unauthorized' | 'expired'."""
    return _resolve_user_context(request, cache_only=False)


def get_current_user_id(request: Request) -> str:
    return get_user_context(request)[0]


def is_curator(request: Request) -> bool:
    """True if caller has full curator write/management permissions."""
    return get_user_context(request)[2] == "admin"


def is_guest(request: Request) -> bool:
    """True if caller provided a valid active, unexpired guest pass."""
    return get_user_context(request)[2] == "guest"


def is_machine(request: Request) -> bool:
    """True if caller provided a valid dedicated Machine Token."""
    return get_user_context(request)[2] == "machine"


def is_authenticated(request: Request) -> bool:
    """True if caller provided either a valid curator secret, machine token, or active guest pass."""
    return get_user_context(request)[2] in ("admin", "guest", "machine")


def can_read(request: Request) -> bool:
    """True if caller is allowed to browse and read comics."""
    return is_authenticated(request)


def _try_resolve_established_session(
    request: Request,
    *,
    cache_only: bool,
    token: str,
    x_machine: str,
) -> tuple[str, str, str] | None:
    """Validate already-established random curator/device sessions BEFORE per-IP brute-force lockout checks.

    Prevents 10 bad login guesses behind a shared reverse proxy / NAT from locking out already-logged-in users,
    while never exempting raw password/token guesses or mismatched credential probing.
    """
    if x_machine:
        return None

    if token and token.startswith("cs_curator_"):
        if cache_only:
            if has_cached_curator_session(token):
                request.state.bad_credential = False
                return _set_resolved_auth(
                    request,
                    ("curator", "馆长", "admin"),
                    RequestAuthIdentity(
                        kind="curator",
                        session_token=token,
                        expires_at=_peek_curator_session_expires_at(token),
                    ),
                )
            raise _AuthCacheMiss()
        if verify_and_touch_curator_session(token):
            request.state.bad_credential = False
            return _set_resolved_auth(
                request,
                ("curator", "馆长", "admin"),
                RequestAuthIdentity(
                    kind="curator",
                    session_token=token,
                    expires_at=_peek_curator_session_expires_at(token),
                ),
            )
        return None

    device_token = extract_device_token(request)
    if not device_token:
        return None

    dev = get_cached_device_by_token(device_token) if cache_only else get_device_by_token(device_token)
    if dev is None:
        if cache_only:
            raise _AuthCacheMiss()
        return None

    if token and not safe_compare_digest(token, dev.get("pass_token") or ""):
        return None

    now = int(time.time())
    if not dev.get("pass_is_active") or (dev.get("pass_expires_at") and now > dev["pass_expires_at"]):
        return None

    client_ip = get_client_ip(request)
    last_active = int(dev.get("last_active_at", 0) or 0)
    if (now - last_active > _DEVICE_TOUCH_THROTTLE_SEC) or (client_ip and dev.get("last_ip") != client_ip):
        if cache_only:
            raise _AuthCacheMiss()
        touch_device_active(dev["id"], client_ip)

    request.state.bad_credential = False
    request.state.device_id = dev["id"]
    return _set_resolved_auth(
        request,
        (f"guest:{dev['pass_id']}", dev["username"], "guest"),
        RequestAuthIdentity(
            kind="guest",
            pass_id=int(dev["pass_id"]),
            device_id=int(dev["id"]),
            expires_at=dev.get("pass_expires_at"),
        ),
    )


def _enforce_credential_attempts(request: Request, *, cache_only: bool = False) -> tuple[str, str, str] | None:
    if not is_auth_required():
        return None
    # Cookie 也要计数：请求头可以伪造，放过它等于开了爆破旁路
    token = extract_token(request)
    raw_xm = request.headers.get("x-machine-token")
    x_machine = raw_xm.strip() if isinstance(raw_xm, str) and raw_xm else ""

    established = _try_resolve_established_session(
        request,
        cache_only=cache_only,
        token=token,
        x_machine=x_machine,
    )
    if established is not None:
        return established

    if not (token or x_machine):
        return None
    rate_ip = normalize_rate_limit_ip(get_client_ip(request))
    locked = is_ip_login_locked(rate_ip)
    ctx: tuple[str, str, str] | None = None
    if not locked:
        ctx = _resolve_user_context(request, cache_only=cache_only, _token=token, _x_machine=x_machine)
        locked = (getattr(request.state, "bad_credential", False) is True) and record_ip_login_failure_and_check_lock(
            rate_ip, f"{token}\0{x_machine}"
        )
    if locked:
        raise HTTPException(
            status_code=429,
            detail="口令尝试过于频繁，该网络地址已临时锁定 5 分钟，请稍后再试",
            headers={"Retry-After": "300"},
        )
    return ctx


def resolve_request_auth(request: Request) -> tuple[str, str, str]:
    """统一执行凭据防爆破校验并填充 request.state.user_context（供同步/线程池慢路径复用）。"""
    ctx = _enforce_credential_attempts(request, cache_only=False)
    if ctx is not None:
        return ctx
    return _resolve_user_context(request, cache_only=False)


async def resolve_request_auth_async(request: Request) -> tuple[str, str, str]:
    """事件循环直通零 SQLite 快路径；仅在缓存未命中或需写库时卸载至线程池。"""
    try:
        ctx = _enforce_credential_attempts(request, cache_only=True)
        if ctx is not None:
            return ctx
        return _resolve_user_context(request, cache_only=True)
    except _AuthCacheMiss:
        return await anyio.to_thread.run_sync(resolve_request_auth, request)


def require_curator(request: Request) -> None:
    """Ensure caller has curator write permissions."""
    _uid, _name, role = get_user_context(request)
    if role == "admin":
        return

    if role == "machine":
        raise HTTPException(
            status_code=403,
            detail="机器凭证仅限执行流水线资产同步，禁止执行全站管理操作",
        )

    if role == "guest":
        raise HTTPException(
            status_code=403,
            detail="访客模式下禁止执行修改操作，请先解锁馆长权限",
        )

    if role == "expired":
        raise HTTPException(
            status_code=401,
            detail="通行证已过期，请联系馆长续期",
            headers={"WWW-Authenticate": "Bearer"},
        )

    raise HTTPException(
        status_code=401,
        detail="未授权访问，需要提供有效的通行口令",
        headers={"WWW-Authenticate": "Bearer"},
    )


def require_curator_or_local_machine(request: Request) -> None:
    """Allow full curator, or dedicated machine token strictly scoped to ``source == 'local'`` routes."""
    _uid, _name, role = get_user_context(request)
    if role == "admin":
        return
    if role == "machine":
        path_params = getattr(request, "path_params", None)
        target_source = path_params.get("source", "local") if isinstance(path_params, dict) else "local"
        if target_source == "local":
            return
        raise HTTPException(
            status_code=403,
            detail="机器凭证仅限修改本地自建作品（local）的画页",
        )
    require_curator(request)


def is_request_secure(request: Request | None) -> bool:
    """Check if the incoming HTTP request is over HTTPS (honoring proxy headers only from trusted peers)."""
    if not request:
        return False
    if getattr(request, "url", None) and request.url.scheme == "https":
        return True
    raw_peer = _get_raw_peer_host(request)
    peer_ip = _parse_ip_token(raw_peer) if raw_peer else None
    if not _is_peer_trusted_proxy(raw_peer, peer_ip):
        return False

    peeled_ip, peeled_hops, _first_xff, _fallback = _peel_forwarded_chain(request, raw_peer)

    for proto_header in ("x-forwarded-proto", "x-forwarded-scheme"):
        proto_lines = _get_header_values(request, proto_header)
        if not proto_lines:
            continue
        proto_parts = [p.strip().lower() for line in proto_lines for p in line.split(",") if p.strip()]
        if proto_parts:
            idx = max(0, len(proto_parts) - 1 - peeled_hops)
            return proto_parts[idx] == "https"

    cf_lines = _get_header_values(request, "cf-connecting-ip") if TRUST_CLOUDFLARE else []
    cf_ip = _parse_ip_token(cf_lines[-1].strip()) if cf_lines else None
    if _is_verified_cloudflare_hop(peer_ip, peeled_ip, cf_ip):
        for cf_vis in reversed(_get_header_values(request, "cf-visitor")):
            if '"scheme":"https"' in cf_vis.lower().replace(" ", ""):
                return True
    return False


def _parse_single_host_header(raw_host: str) -> tuple[str, str] | None:
    """Parse one Host / X-Forwarded-Host authority into lowercase (netloc, hostname), handling IPv6 brackets."""
    authority = raw_host.strip().lower()
    if not authority or any(ch in authority for ch in ("/", "?", "#", "@", " ", "\t")):
        return None
    try:
        parsed = urlsplit(f"//{authority}")
        _ = parsed.port  # validate numeric port if present
    except ValueError:
        return None
    if parsed.username is not None or parsed.password is not None or not parsed.hostname:
        return None
    return parsed.netloc.lower(), parsed.hostname.lower()


def _extract_trusted_forwarded_host(request: Request) -> str:
    """Return outer trusted proxy X-Forwarded-Host entry when peer is in TRUSTED_PROXY_NETWORKS, else ''."""
    raw_peer = _get_raw_peer_host(request)
    peer_ip = _parse_ip_token(raw_peer) if raw_peer else None
    if not _is_peer_trusted_proxy(raw_peer, peer_ip):
        return ""
    xfh_lines = _get_header_values(request, "x-forwarded-host")
    if not xfh_lines:
        return ""
    xf_parts = [part.strip() for line in xfh_lines for part in line.split(",") if part.strip()]
    if not xf_parts:
        return ""
    _peeled_ip, peeled_hops, _first_xff, _fallback = _peel_forwarded_chain(request, raw_peer)
    idx = max(0, len(xf_parts) - 1 - peeled_hops)
    return xf_parts[idx]


def _is_loopback_preview_proxy_request(request: Request, host_str: str, origin_netloc: str) -> bool:
    """Allow local `vp preview` (:4173 -> 127.0.0.1:8000) when peer & Host are loopback and origin is :4173."""
    if origin_netloc not in _LOOPBACK_PREVIEW_ORIGINS:
        return False
    parsed_host = _parse_single_host_header(host_str)
    if parsed_host is None or parsed_host[1] not in _LOOPBACK_HOSTNAMES:
        return False
    raw_peer = _get_raw_peer_host(request)
    if raw_peer in ("", "testclient"):
        return True
    peer_ip = _parse_ip_token(raw_peer)
    return bool(peer_ip is not None and peer_ip.is_loopback)


def _normalize_authority_for_scheme(raw_host: str, scheme: str) -> str | None:
    """Normalize a single Host / X-Forwarded-Host authority, stripping default :80/:443 for the given scheme."""
    parsed = _parse_single_host_header(raw_host)
    if parsed is None:
        return None
    netloc, _hostname = parsed
    default_suffix = ":80" if scheme == "http" else (":443" if scheme == "https" else "")
    if default_suffix and netloc.endswith(default_suffix):
        return netloc[: -len(default_suffix)]
    return netloc


def _parse_origin_header(raw_origin: str) -> tuple[str, str, str] | None:
    """Parse an Origin header into (normalized_origin, scheme, normalized_netloc)."""
    origin = raw_origin.strip()
    if not origin or any(ch in origin for ch in (" ", "\t", "\r", "\n")):
        return None
    try:
        parsed = urlsplit(origin)
        _ = parsed.port
    except ValueError:
        return None
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        return None
    norm_netloc = _normalize_authority_for_scheme(parsed.netloc, scheme)
    if norm_netloc is None:
        return None
    return f"{scheme}://{norm_netloc}", scheme, norm_netloc


def _has_explicit_auth_header(request: Request) -> bool:
    """True if caller supplied an explicit non-cookie auth header (immune to simple cross-site CSRF)."""
    if extract_header_token(request):
        return True
    headers = request.headers
    raw_xm = headers.get("x-machine-token")
    raw_xd = headers.get("x-device-token")
    return bool((isinstance(raw_xm, str) and raw_xm.strip()) or (isinstance(raw_xd, str) and raw_xd.strip()))


def check_cookie_csrf(request: Request, *, force_write: bool = False) -> None:
    """Enforce Sec-Fetch-Site and Origin CSRF protection for cookie-authenticated state-changing requests.

    Only applies when auth is enabled, the request is state-changing (POST/PUT/PATCH/DELETE), carries
    an auth/device cookie, and does NOT supply an explicit auth header. Non-browser clients omitting
    both Sec-Fetch-Site and Origin remain unaffected.
    """
    if not is_auth_required():
        return
    if not force_write:
        raw_method = getattr(request, "method", None)
        if not isinstance(raw_method, str) or raw_method.upper() not in _STATE_CHANGING_METHODS:
            return
    if _has_explicit_auth_header(request):
        return

    raw_auth_cookie = request.cookies.get(COOKIE_NAME)
    raw_dev_cookie = request.cookies.get(DEVICE_COOKIE_NAME)
    has_auth_cookie = bool(
        (isinstance(raw_auth_cookie, str) and raw_auth_cookie.strip())
        or (isinstance(raw_dev_cookie, str) and raw_dev_cookie.strip())
    )
    if not has_auth_cookie:
        return

    headers = request.headers
    raw_sfs = headers.get("sec-fetch-site")
    sec_fetch_site = raw_sfs.strip().lower() if isinstance(raw_sfs, str) else ""

    raw_origin = headers.get("origin")
    origin_str = raw_origin.strip() if isinstance(raw_origin, str) else ""
    if origin_str:
        parsed_origin = _parse_origin_header(origin_str)
        if parsed_origin is None:
            raise HTTPException(
                status_code=403,
                detail="来源 Origin 非法，已被 CSRF 防护拦截 (Invalid Origin blocked)",
            )
        norm_origin, origin_scheme, origin_netloc = parsed_origin

        allowed_cors = {o.strip().rstrip("/").lower() for o in CORS_ORIGINS if o and o.strip()}
        if norm_origin in allowed_cors or origin_str.rstrip("/").lower() in allowed_cors:
            return
        if (DEV_MODE or CORS_ALLOW_LAN) and _DEV_LAN_ORIGIN_RE.match(norm_origin):
            return

        if sec_fetch_site and sec_fetch_site not in ("same-origin", "none"):
            raise HTTPException(
                status_code=403,
                detail="跨站写请求已被 CSRF 防护拦截 (Cross-site cookie mutation blocked)",
            )

        allowed_authorities: set[str] = set()
        raw_host = headers.get("host")
        host_str = raw_host if isinstance(raw_host, str) else ""
        for candidate in (host_str, _extract_trusted_forwarded_host(request)):
            if not candidate:
                continue
            norm_auth = _normalize_authority_for_scheme(candidate, origin_scheme)
            if norm_auth is not None:
                allowed_authorities.add(norm_auth)

        if origin_netloc not in allowed_authorities:
            if _is_loopback_preview_proxy_request(request, host_str, origin_netloc):
                return
            raise HTTPException(
                status_code=403,
                detail="来源 Origin 与当前站点不匹配，已被 CSRF 防护拦截 (Origin mismatch blocked)",
            )
        return

    if sec_fetch_site and sec_fetch_site not in ("same-origin", "none"):
        raise HTTPException(
            status_code=403,
            detail="跨站写请求已被 CSRF 防护拦截 (Cross-site cookie mutation blocked)",
        )


def check_hotlink_protection(request: Request) -> None:
    """Verify that image requests are not cross-site or cross-port hotlinks."""
    if not ENABLE_HOTLINK_PROTECTION:
        return

    headers = request.headers
    raw_sfs = headers.get("sec-fetch-site")
    sec_fetch_site = raw_sfs.strip().lower() if isinstance(raw_sfs, str) else ""
    if sec_fetch_site == "cross-site":
        raise HTTPException(
            status_code=403,
            detail="防盗链保护：禁止跨站直接引用图片资源 (Cross-site hotlinking blocked)",
        )
    if sec_fetch_site and sec_fetch_site not in ("same-origin", "none") and not (DEV_MODE or CORS_ALLOW_LAN):
        allowed_cors = {o.strip().rstrip("/").lower() for o in CORS_ORIGINS if o and o.strip()}
        raw_ref = headers.get("referer")
        ref_origin = ""
        if isinstance(raw_ref, str) and raw_ref.strip():
            try:
                rp = urlsplit(raw_ref.strip())
                norm_ref = _normalize_authority_for_scheme(rp.netloc, rp.scheme.lower())
                if norm_ref:
                    ref_origin = f"{rp.scheme.lower()}://{norm_ref}"
            except ValueError:
                ref_origin = ""
        if not (ref_origin and ref_origin in allowed_cors):
            raise HTTPException(
                status_code=403,
                detail="防盗链保护：禁止跨端口或跨子域引用图片资源 (Cross-origin hotlinking blocked)",
            )

    # 2. Referer authority check (strict host:port matching in production; _DEV_ALLOWED_HOSTS gated on DEV_MODE)
    raw_referer = headers.get("referer")
    if not isinstance(raw_referer, str) or not raw_referer.strip():
        return
    referer = raw_referer.strip()

    try:
        ref_parsed = urlparse(referer)
        _ = ref_parsed.port
    except ValueError:
        raise HTTPException(
            status_code=403,
            detail="防盗链保护：来源 Referer 格式非法",
        ) from None

    ref_scheme = ref_parsed.scheme.lower()
    if ref_scheme not in ("http", "https") or ref_parsed.username is not None or ref_parsed.password is not None:
        raise HTTPException(
            status_code=403,
            detail="防盗链保护：来源 Referer 协议或凭据非法",
        )

    ref_norm_netloc = _normalize_authority_for_scheme(ref_parsed.netloc, ref_scheme)
    if ref_norm_netloc is None:
        raise HTTPException(
            status_code=403,
            detail="防盗链保护：来源 Referer 主机非法",
        )

    ref_host = (ref_parsed.hostname or "").lower()
    ref_netloc = ref_parsed.netloc.lower()
    if DEV_MODE and (ref_netloc in _DEV_ALLOWED_HOSTS or ref_host in _DEV_ALLOWED_HOSTS):
        return
    if CORS_ALLOW_LAN and _DEV_LAN_ORIGIN_RE.match(f"{ref_scheme}://{ref_norm_netloc}"):
        return

    allowed_cors = {o.strip().rstrip("/").lower() for o in CORS_ORIGINS if o and o.strip()}
    if f"{ref_scheme}://{ref_norm_netloc}" in allowed_cors:
        return

    raw_host = headers.get("host")
    host_str = raw_host.strip() if isinstance(raw_host, str) else ""
    xf_host = _extract_trusted_forwarded_host(request)

    allowed_authorities: set[str] = set()
    for raw_h in (host_str, xf_host):
        if not raw_h:
            continue
        norm_h = _normalize_authority_for_scheme(raw_h, ref_scheme)
        if norm_h is not None:
            allowed_authorities.add(norm_h)

    if ref_norm_netloc in allowed_authorities:
        return
    if _is_loopback_preview_proxy_request(request, host_str, ref_norm_netloc):
        return

    raise HTTPException(
        status_code=403,
        detail=f"防盗链保护：来源域名未经允许 ({ref_netloc})",
    )


def set_auth_cookie(
    response: Response,
    token: str,
    secure: bool = False,
    max_age: int = 2592000,
) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max_age,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )


def set_device_cookie(response: Response, device_token: str, secure: bool = False) -> None:
    response.set_cookie(
        key=DEVICE_COOKIE_NAME,
        value=device_token,
        max_age=2592000,  # 30 days
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )


def clear_auth_cookie(response: Response, secure: bool = False) -> None:
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        secure=secure,
        httponly=True,
        samesite="lax",
    )


def clear_device_cookie(response: Response, secure: bool = False) -> None:
    response.delete_cookie(
        key=DEVICE_COOKIE_NAME,
        path="/",
        secure=secure,
        httponly=True,
        samesite="lax",
    )
