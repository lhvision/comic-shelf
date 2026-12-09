from __future__ import annotations

import ipaddress
import logging
import os
import re
from collections.abc import Sequence
from pathlib import Path

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = PROJECT_ROOT / "backend"


def _load_dotenv() -> None:
    """Load .env files in cascade order without overwriting existing environment variables.
    Cascade candidates:
    1. PROJECT_ROOT / ".env" (host development or Compose root - Tier 2)
    2. COMIC_SHELF_DATA / ".env" (persistent storage volume fallback - Tier 3)
    3. BACKEND_DIR / ".env" (legacy backend-specific override)
    """

    def _read_env(env_file: Path) -> None:
        if not env_file.is_file():
            return
        try:
            for line in env_file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip().strip("'\"")
                if k and k not in os.environ:
                    os.environ[k] = v
        except Exception:
            pass

    _read_env(PROJECT_ROOT / ".env")
    data_dir = Path(os.getenv("COMIC_SHELF_DATA", BACKEND_DIR / "data")).resolve()
    _read_env(data_dir / ".env")
    _read_env(BACKEND_DIR / ".env")


_load_dotenv()

DATA_DIR = Path(os.getenv("COMIC_SHELF_DATA", BACKEND_DIR / "data")).resolve()

LIBRARY_DIR = DATA_DIR / "library"
TMP_DIR = DATA_DIR / "tmp"

LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
TMP_DIR.mkdir(parents=True, exist_ok=True)

COVER_WIDTH = int(os.getenv("COMIC_SHELF_COVER_WIDTH", "720"))
COVER_THUMB_WIDTH = int(os.getenv("COMIC_SHELF_COVER_THUMB_WIDTH", "360"))
COVER_QUALITY = int(os.getenv("COMIC_SHELF_COVER_QUALITY", "80"))
COVER_WEBP_QUALITY = int(os.getenv("COMIC_SHELF_COVER_WEBP_QUALITY", "80"))
COVER_COUNT = int(os.getenv("COMIC_SHELF_COVER_COUNT", "4"))

PAGE_THUMB_WIDTH = int(os.getenv("COMIC_SHELF_PAGE_THUMB_WIDTH", "360"))
PAGE_THUMB_QUALITY = int(os.getenv("COMIC_SHELF_PAGE_THUMB_QUALITY", "78"))

# Be polite: cap eager prefetch when the user asks for "all" pages.
MAX_PREFETCH = int(os.getenv("COMIC_SHELF_MAX_PREFETCH", "600"))

# Keep page downloads to a small, steady concurrency. The JM CDN throttles or
# queues bursts of parallel image requests (the detail page wants thumbnails
# for many pages at once); firing them all simultaneously makes every request
# hit a timeout. 3 in-flight downloads is polite to the CDN and still fast.
MAX_CONCURRENT_DOWNLOADS = int(os.getenv("COMIC_SHELF_MAX_CONCURRENT_DOWNLOADS", "3"))

IMSEARCH_URL = os.getenv("COMIC_SHELF_IMSEARCH_URL", "http://localhost:8765").rstrip("/")

ENABLE_DOCS = os.getenv("COMIC_SHELF_ENABLE_DOCS", "false").lower() in ("1", "true", "yes")

# Multi-chapter comic auto-update background polling loop (ADR 0029)
ENABLE_AUTO_UPDATE = os.getenv("COMIC_SHELF_ENABLE_AUTO_UPDATE", "true").lower() in ("1", "true", "yes")
AUTO_UPDATE_INTERVAL_SECONDS = int(os.getenv("COMIC_SHELF_AUTO_UPDATE_INTERVAL_SECONDS", "172800"))  # 172800s = 2 days

# Curator key for full access (blank = open access on loopback, non-blank = protected)
AUTH_SECRET = os.getenv("COMIC_SHELF_SECRET", "").strip()

# Explicit escape hatch to allow passwordless curator access when binding non-loopback addresses (e.g. trusted LAN NAS)
ALLOW_NO_AUTH = os.getenv("COMIC_SHELF_ALLOW_NO_AUTH", "false").lower() in ("1", "true", "yes")

# Minimum free disk space floor on DATA_DIR (MiB) before pausing lazy downloads / derivatives (<= 0 disables check)
MIN_FREE_MB = int(os.getenv("COMIC_SHELF_MIN_FREE_MB", "512"))

# Machine API token for external pipeline / Paper Studio synchronization
MACHINE_TOKEN = os.getenv("COMIC_SHELF_MACHINE_TOKEN", "").strip()

# MCP 子凭据：交给外部智能体（Claude/Cursor/Bot）的那把钥匙，可随时更换而不牵连其他通道。
# 留空 = MCP 只认馆长口令；机器密钥任何时候都进不了 MCP。
MCP_TOKEN = os.getenv("COMIC_SHELF_MCP_TOKEN", "").strip()

# 公网访问基准地址（供 MCP 等外部智能体签发单本沙箱直达免密阅读链接时拼接绝对 URL，如 https://comic.example.com）
PUBLIC_URL = os.getenv("COMIC_SHELF_PUBLIC_URL", "").strip().rstrip("/")

# Trust reverse-proxy headers only when True AND direct peer IP belongs to TRUSTED_PROXY_NETWORKS
TRUST_FORWARDED_HEADERS = os.getenv("COMIC_SHELF_TRUST_FORWARDED_HEADERS", "true").lower() in ("1", "true", "yes")

DEFAULT_TRUSTED_PROXIES = "127.0.0.1,::1,172.16.0.0/12"
TRUSTED_PROXIES_RAW = os.getenv("COMIC_SHELF_TRUSTED_PROXIES", DEFAULT_TRUSTED_PROXIES).strip()


def parse_trusted_proxy_networks(
    raw: str,
) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    """Parse comma-separated IP/CIDR entries into canonical IPv4/IPv6 network objects."""
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for part in raw.split(","):
        token = part.strip()
        if not token:
            continue
        if token.startswith("[") and token.endswith("]"):
            token = token[1:-1].strip()
        try:
            net = ipaddress.ip_network(token, strict=False)
        except ValueError:
            logger.warning("安全配置告警：忽略非法的 COMIC_SHELF_TRUSTED_PROXIES 条目 %r", part.strip())
            continue
        if isinstance(net, ipaddress.IPv6Network) and net.prefixlen == 128 and net.network_address.ipv4_mapped:
            net = ipaddress.ip_network(net.network_address.ipv4_mapped, strict=False)
        networks.append(net)
    return tuple(dict.fromkeys(networks))


TRUSTED_PROXY_NETWORKS: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = parse_trusted_proxy_networks(
    TRUSTED_PROXIES_RAW
)

# Explicitly trust Cloudflare edge header (CF-Connecting-IP); honored ONLY when verified via Cloudflare edge / tunnel
TRUST_CLOUDFLARE = os.getenv("COMIC_SHELF_TRUST_CLOUDFLARE", "false").lower() in ("1", "true", "yes")


def _sanitize_cors_origins(origins: Sequence[str]) -> list[str]:
    """Normalize explicit CORS origins and strip '*' so allow_credentials=True never reflects arbitrary origins."""
    cleaned: list[str] = []
    saw_wildcard = False
    for raw in origins:
        if not raw:
            continue
        item = raw.strip().rstrip("/")
        if not item:
            continue
        if item == "*":
            saw_wildcard = True
            continue
        cleaned.append(item)
    if saw_wildcard:
        logger.warning("安全配置告警：COMIC_SHELF_CORS_ORIGINS 包含通配符 '*'，凭据模式下禁止通配反射，已自动忽略 '*'")
    return list(dict.fromkeys(cleaned))


# Explicit cross-origin allowlist (comma-separated origins, e.g. "https://reader.example.com")
CORS_ORIGINS: tuple[str, ...] = tuple(_sanitize_cors_origins(os.getenv("COMIC_SHELF_CORS_ORIGINS", "").split(",")))

# Opt-in to broad LAN/localhost regex CORS in production (default false when serving built dist/)
CORS_ALLOW_LAN = os.getenv("COMIC_SHELF_CORS_ALLOW_LAN", "false").lower() in ("1", "true", "yes")

DEV_LAN_ORIGIN_REGEX = (
    r"^https?://(localhost|127\.0\.0\.1|0\.0\.0\.0"
    r"|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$"
)
DEV_DEFAULT_CORS_ORIGINS: tuple[str, ...] = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://localhost:5173",
    "https://127.0.0.1:5173",
)


def resolve_dist_dir() -> Path:
    """Resolve the built SPA static directory (env override -> monorepo -> container -> cwd)."""
    env_dir = os.getenv("COMIC_SHELF_STATIC_DIR")
    if env_dir:
        return Path(env_dir)
    # 1. Monorepo root dist (local dev: backend/app/config.py -> ../../dist)
    # 2. Container app dist (Dockerfile: /app/app/config.py -> ../dist -> /app/dist)
    # 3. Current working directory ./dist
    candidates = [
        PROJECT_ROOT / "dist",
        Path(__file__).resolve().parents[1] / "dist",
        Path.cwd() / "dist",
    ]
    for cand in candidates:
        if cand.exists() and (cand / "index.html").exists():
            return cand
    return candidates[0]


RELOAD = os.getenv("COMIC_SHELF_RELOAD", "").lower() in ("1", "true", "yes")
DEV_MODE = RELOAD or (os.getenv("COMIC_SHELF_DEV", "").lower() in ("1", "true", "yes"))


def get_cors_settings(
    *,
    dev_mode: bool | None = None,
    cors_origins: Sequence[str] | None = None,
    allow_lan: bool | None = None,
) -> tuple[list[str], str | None]:
    """Compute (allow_origins, allow_origin_regex); disables broad LAN regex in production unless opted in."""
    effective_dev = DEV_MODE if dev_mode is None else dev_mode
    effective_allow_lan = CORS_ALLOW_LAN if allow_lan is None else allow_lan
    raw_origins = CORS_ORIGINS if cors_origins is None else cors_origins
    explicit_origins = _sanitize_cors_origins(raw_origins)

    if effective_dev or effective_allow_lan:
        merged = list(dict.fromkeys([*DEV_DEFAULT_CORS_ORIGINS, *explicit_origins]))
        return merged, DEV_LAN_ORIGIN_REGEX
    return explicit_origins, None


_VALID_COOKIE_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]+$")


def _sanitize_cookie_name(val: str, default: str) -> str:
    s = val.strip()
    if not s or not _VALID_COOKIE_NAME_RE.match(s):
        return default
    return s


# Cookie names for authentication and device identification (customizable to obfuscate open-source defaults)
COOKIE_NAME = _sanitize_cookie_name(
    os.getenv("COMIC_SHELF_COOKIE_NAME", "comic_shelf_token"),
    "comic_shelf_token",
)
DEVICE_COOKIE_NAME = _sanitize_cookie_name(
    os.getenv("COMIC_SHELF_DEVICE_COOKIE_NAME", "comic_shelf_device"),
    "comic_shelf_device",
)
if COOKIE_NAME == DEVICE_COOKIE_NAME:
    DEVICE_COOKIE_NAME = f"{COOKIE_NAME}_dev"

# Anti-hotlinking / storage bucket abuse protection
ENABLE_HOTLINK_PROTECTION = os.getenv("COMIC_SHELF_ENABLE_HOTLINK_PROTECTION", "true").lower() in ("1", "true", "yes")

# Unified global proxy for all providers (e.g. http://127.0.0.1:7890)
GLOBAL_PROXY = os.getenv("COMIC_SHELF_PROXY", "").strip()


_SOURCE_PROXY_ENV_VARS: dict[str, str] = {
    "copymanga": "COPY_PROXY",
    "copy": "COPY_PROXY",
    "jm": "JM_PROXY",
    "picacg": "PICA_PROXY",
}


def get_proxy_for_source(source: str) -> str:
    """Resolve proxy for a given source following the cascade hierarchy:
    1. Provider-specific proxy: COPY_PROXY, JM_PROXY, PICA_PROXY
    2. Global unified proxy: COMIC_SHELF_PROXY
    3. System environment proxy: ALL_PROXY, HTTPS_PROXY, HTTP_PROXY
    4. Direct connection ("")
    """
    env_var = _SOURCE_PROXY_ENV_VARS.get(source.lower().strip())
    if env_var:
        val = os.getenv(env_var, "").strip()
        if val:
            return val

    global_proxy = os.getenv("COMIC_SHELF_PROXY", GLOBAL_PROXY).strip()
    if global_proxy:
        return global_proxy

    sys_proxy = (
        os.getenv("all_proxy", os.getenv("ALL_PROXY", ""))
        or os.getenv("https_proxy", os.getenv("HTTPS_PROXY", ""))
        or os.getenv("http_proxy", os.getenv("HTTP_PROXY", ""))
    ).strip()
    return sys_proxy


# PicAcg (哔咔漫画) provider settings
PICA_EMAIL = os.getenv("PICA_EMAIL", "").strip()
PICA_PASSWORD = os.getenv("PICA_PASSWORD", "").strip()
PICA_PROXY = get_proxy_for_source("picacg")
PICA_API_URL = os.getenv("PICA_API_URL", "https://picaapi.picacomic.com").rstrip("/")
PICA_CHANNEL = os.getenv("PICA_CHANNEL", "2").strip()

# JMComic (禁漫天堂) provider settings
JM_USERNAME = os.getenv("JM_USERNAME", "").strip()
JM_PASSWORD = os.getenv("JM_PASSWORD", "").strip()
JM_PROXY = get_proxy_for_source("jm")
JM_IMAGE_PROXY_MODE = os.getenv("JM_IMAGE_PROXY_MODE", "auto").strip().lower()

# CopyManga (拷贝漫画) provider settings
COPY_BASE_URL = os.getenv("COPY_BASE_URL", "https://www.mangacopy.com").rstrip("/")
COPY_TOKEN = os.getenv("COPY_TOKEN", "").strip()
COPY_USERNAME = os.getenv("COPY_USERNAME", "").strip()
COPY_PASSWORD = os.getenv("COPY_PASSWORD", "").strip()


def validate_security_config(
    *,
    auth_secret: str | None = None,
    mcp_token: str | None = None,
    machine_token: str | None = None,
) -> None:
    """Validate privilege-separated security tokens at startup (DEPLOYMENT.md §9.5)."""
    secret = (AUTH_SECRET if auth_secret is None else auth_secret).strip()
    mcp = (MCP_TOKEN if mcp_token is None else mcp_token).strip()
    machine = (MACHINE_TOKEN if machine_token is None else machine_token).strip()

    seen: dict[str, str] = {}
    for name, value in (
        ("COMIC_SHELF_SECRET", secret),
        ("COMIC_SHELF_MCP_TOKEN", mcp),
        ("COMIC_SHELF_MACHINE_TOKEN", machine),
    ):
        if not value:
            continue
        prev = seen.get(value)
        if prev is not None:
            raise RuntimeError(f"安全配置冲突：{prev} 与 {name} 不得使用相同的值，否则权限隔离与独立撤销机制失效")
        seen[value] = name

    if not secret:
        orphan_tokens = [
            name
            for name, val in (
                ("COMIC_SHELF_MCP_TOKEN", mcp),
                ("COMIC_SHELF_MACHINE_TOKEN", machine),
            )
            if val
        ]
        if orphan_tokens:
            logger.warning(
                "安全配置告警：已设置 %s 但 COMIC_SHELF_SECRET 留空，当前处于内网免密模式，上述子凭据不会生效",
                " / ".join(orphan_tokens),
            )
