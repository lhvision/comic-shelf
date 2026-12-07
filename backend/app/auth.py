import re
import secrets
import time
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


def get_client_ip(request: Request) -> str:
    """Extracts client IP address, honoring proxy headers only when explicitly trusted.

    - ``CF-Connecting-IP`` is honored ONLY when ``TRUST_CLOUDFLARE`` is True (explicit opt-in).
    - ``X-Forwarded-For`` is honored when ``TRUST_FORWARDED_HEADERS`` is True, taking the rightmost
      non-empty entry (standard single-proxy Nginx/Caddy/Traefik append order).
    """
    if TRUST_CLOUDFLARE:
        cf_ip = request.headers.get("cf-connecting-ip")
        if cf_ip and isinstance(cf_ip, str):
            stripped_cf = cf_ip.strip()
            if stripped_cf:
                return stripped_cf[:45]
    if TRUST_FORWARDED_HEADERS:
        xff = request.headers.get("x-forwarded-for")
        if xff and isinstance(xff, str):
            xff_parts = [part.strip() for part in xff.split(",") if part.strip()]
            if xff_parts:
                return xff_parts[-1][:45]
    client = getattr(request, "client", None)
    if client and hasattr(client, "host") and isinstance(client.host, str):
        return client.host[:45]
    return ""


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


def _resolve_user_context(
    request: Request,
    *,
    cache_only: bool = False,
    _token: str | None = None,
    _x_machine: str | None = None,
) -> tuple[str, str, str]:
    """单一鉴权判定树；cache_only=True 时严格零 SQLite I/O，未命中抛出 _AuthCacheMiss。"""
    if hasattr(request.state, "user_context"):
        return request.state.user_context

    if not is_auth_required():
        ctx = ("curator", "馆长", "admin")
        request.state.user_context = ctx
        return ctx

    token = extract_token(request) if _token is None else _token
    # 带了凭据却对不上任何身份时记一笔，交给 enforce_credential_attempts 计 IP 失败：
    # 任何 /api 请求都会拿 token 比馆长口令与机器密钥，不计数就等于开放在线爆破
    request.state.bad_credential = False

    # 1. Curator or Machine token check (skip extracting device_token on curator/machine fast path)
    if token:
        if token.startswith("cs_curator_"):
            if cache_only:
                if has_cached_curator_session(token):
                    ctx = ("curator", "馆长", "admin")
                    request.state.user_context = ctx
                    return ctx
                raise _AuthCacheMiss()
            if verify_and_touch_curator_session(token):
                ctx = ("curator", "馆长", "admin")
                request.state.user_context = ctx
                return ctx
        if AUTH_SECRET and safe_compare_digest(token, AUTH_SECRET):
            ctx = ("curator", "馆长", "admin")
            request.state.user_context = ctx
            return ctx

    x_machine = (request.headers.get("x-machine-token") or "").strip() if _x_machine is None else _x_machine
    machine_by_token = bool(MACHINE_TOKEN and token and safe_compare_digest(token, MACHINE_TOKEN))
    machine_by_header = bool(MACHINE_TOKEN and x_machine and safe_compare_digest(x_machine, MACHINE_TOKEN))
    if x_machine and not machine_by_header:
        request.state.bad_credential = True
    if machine_by_token or machine_by_header:
        # 靠请求头认成机器时，同带的 token 就是一次没猜中的馆长口令
        if token and not machine_by_token:
            request.state.bad_credential = True
        ctx = ("machine", "Paper Studio", "machine")
        request.state.user_context = ctx
        return ctx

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
            ctx = ("anonymous", "设备已失效或已被踢下线", "unauthorized")
            request.state.user_context = ctx
            return ctx

        if token and not safe_compare_digest(token, dev.get("pass_token") or ""):
            request.state.bad_credential = True
        now = int(time.time())
        if not dev["pass_is_active"]:
            ctx = ("anonymous", "已停用", "unauthorized")
        elif dev["pass_expires_at"] and now > dev["pass_expires_at"]:
            ctx = ("anonymous", "已过期", "expired")
        else:
            client_ip = get_client_ip(request)
            # Throttle database write: touch device active only if > 60s elapsed or IP changed
            last_active = int(dev.get("last_active_at", 0) or 0)
            if (now - last_active > _DEVICE_TOUCH_THROTTLE_SEC) or (client_ip and dev.get("last_ip") != client_ip):
                if cache_only:
                    raise _AuthCacheMiss()
                touch_device_active(dev["id"], client_ip)
            ctx = (f"guest:{dev['pass_id']}", dev["username"], "guest")
            request.state.device_id = dev["id"]
        request.state.user_context = ctx
        return ctx

    # 3. Direct pass token check (Single-Book Sandbox)
    if token:
        dp = get_cached_direct_pass(token) if cache_only else get_direct_pass(token)
        if dp is not None:
            ctx = (f"direct:{dp['source']}:{dp['source_id']}", "临时单本读者", "guest")
            request.state.user_context = ctx
            return ctx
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
            request.state.user_context = ctx
            return ctx

    if token:
        request.state.bad_credential = True
    ctx = ("anonymous", "未授权", "unauthorized")
    request.state.user_context = ctx
    return ctx


def get_user_context(request: Request) -> tuple[str, str, str]:
    """Returns (user_id, username, role) where role is 'admin' | 'guest' | 'unauthorized' | 'expired'."""
    return _resolve_user_context(request, cache_only=False)


def get_current_user_id(request: Request) -> str:
    return get_user_context(request)[0]


async def is_curator_token_async(token: str) -> bool:
    """Verify an explicit curator token (session token or master secret) without reading cookies or device tokens."""
    if not is_auth_required():
        return True
    if not token:
        return False
    if token.startswith("cs_curator_"):
        if has_cached_curator_session(token):
            return True
        return await anyio.to_thread.run_sync(verify_and_touch_curator_session, token)
    return bool(AUTH_SECRET and safe_compare_digest(token, AUTH_SECRET))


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


def _enforce_credential_attempts(request: Request, *, cache_only: bool = False) -> tuple[str, str, str] | None:
    if not is_auth_required():
        return None
    # Cookie 也要计数：请求头可以伪造，放过它等于开了爆破旁路
    token = extract_token(request)
    raw_xm = request.headers.get("x-machine-token")
    x_machine = raw_xm.strip() if raw_xm else ""
    if not (token or x_machine):
        return None
    ip = get_client_ip(request)
    locked = is_ip_login_locked(ip)
    ctx: tuple[str, str, str] | None = None
    if not locked:
        ctx = _resolve_user_context(request, cache_only=cache_only, _token=token, _x_machine=x_machine)
        locked = getattr(request.state, "bad_credential", False) and record_ip_login_failure_and_check_lock(
            ip, f"{token}\0{x_machine}"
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


def enforce_credential_attempts(request: Request) -> None:
    """对带凭据的请求执行与 `/api/auth/login` 同一套 IP 锁（同一个计数键）。

    已锁定的 IP 带任何凭据都回 429，连正确口令也不例外（否则锁期内照样能继续试）。
    凭据对不上任何身份（馆长口令、机器密钥、直达票据、访客证都不是）记一次失败；
    同一个错误凭据在窗口内只计一次，改口令后旧 Cookie 反复重放不会锁 IP。
    只带设备令牌的访客请求不在此列：设备令牌是随机长串，不是爆破目标。
    """
    _enforce_credential_attempts(request, cache_only=False)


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


def is_request_secure(request: Request | None) -> bool:
    """Check if the incoming HTTP request is over HTTPS (including Cloudflare/reverse proxy)."""
    if not request:
        return False
    if getattr(request, "url", None) and request.url.scheme == "https":
        return True
    if TRUST_FORWARDED_HEADERS:
        x_proto = request.headers.get("x-forwarded-proto", "").strip().lower()
        if x_proto and x_proto.split(",")[0].strip() == "https":
            return True
        x_scheme = request.headers.get("x-forwarded-scheme", "").strip().lower()
        if x_scheme and x_scheme.split(",")[0].strip() == "https":
            return True
        cf_visitor = request.headers.get("cf-visitor", "")
        if '"scheme":"https"' in cf_visitor.lower():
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
    """Return rightmost non-empty X-Forwarded-Host entry when TRUST_FORWARDED_HEADERS is True, else ''."""
    if not TRUST_FORWARDED_HEADERS:
        return ""
    raw_xfh = request.headers.get("x-forwarded-host")
    if not isinstance(raw_xfh, str) or not raw_xfh.strip():
        return ""
    xf_parts = [part.strip() for part in raw_xfh.split(",") if part.strip()]
    return xf_parts[-1] if xf_parts else ""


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
    """Verify that image requests are not cross-site hotlinks or storage abuse."""
    if not ENABLE_HOTLINK_PROTECTION:
        return

    headers = request.headers
    # 1. Sec-Fetch-Site check (Supported by modern browsers: Chrome, Safari, Firefox, Edge)
    sec_fetch_site = headers.get("sec-fetch-site")
    if sec_fetch_site and sec_fetch_site.strip().lower() == "cross-site":
        raise HTTPException(
            status_code=403,
            detail="防盗链保护：禁止跨站直接引用图片资源 (Cross-site hotlinking blocked)",
        )

    # 2. Referer check
    referer = headers.get("referer")
    if not referer:
        return
    referer = referer.strip()
    if not referer:
        return

    try:
        ref_parsed = urlparse(referer)
        ref_host = (ref_parsed.hostname or "").lower()
        ref_netloc = ref_parsed.netloc.lower()

        if ref_netloc in _DEV_ALLOWED_HOSTS or ref_host in _DEV_ALLOWED_HOSTS:
            return

        host = (headers.get("host") or "").strip().lower()
        xf_host = _extract_trusted_forwarded_host(request)

        allowed_hosts: set[str] = set(_DEV_ALLOWED_HOSTS)
        allowed_hostnames: set[str] = {h.split(":", 1)[0] for h in _DEV_ALLOWED_HOSTS}
        for raw_h in (host, xf_host):
            if not raw_h:
                continue
            parsed_host = _parse_single_host_header(raw_h)
            if parsed_host is not None:
                netloc, hostname = parsed_host
                allowed_hosts.add(netloc)
                allowed_hostnames.add(hostname)

        is_allowed = (ref_host in allowed_hostnames) or (ref_netloc in allowed_hosts)

        if not is_allowed:
            raise HTTPException(
                status_code=403,
                detail=f"防盗链保护：来源域名未经允许 ({ref_netloc})",
            )
    except HTTPException:
        raise
    except Exception:
        pass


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
