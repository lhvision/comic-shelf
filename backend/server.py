import argparse
import ipaddress
import logging
import os
import re
import sys
from pathlib import Path

import uvicorn

import app.config

server_logger = logging.getLogger("paper_room.server")

# 分享直达链接的票据（?token= / ?temp_token=）、只能在 URL 里填凭据的 MCP 客户端与 MCP 会话号都可能出现在请求行里
_SECRET_QUERY = re.compile(r"([?&](?:token|temp_token|session_id)=)[^&]*")


class QuietAccessLogFilter(logging.Filter):
    """Filter out noisy 200 OK access logs for high-frequency health probes and status checks."""

    QUIET_PATHS = frozenset({"/api/health", "/api/search/image/status"})

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, (tuple, list)) and len(record.args) >= 5:
            raw_path = str(record.args[2])
            q_idx = raw_path.find("?")
            path = raw_path if q_idx < 0 else raw_path[:q_idx]
            try:
                # record.args: (client_addr, method, full_path, http_version, status_code)
                # args 元素的静态类型是 object；非数值形状按设计由下方 except 兜住
                status_code = int(record.args[4])  # ty: ignore[invalid-argument-type]
                if path in self.QUIET_PATHS and status_code in (200, 304):
                    return False
            except IndexError, ValueError, TypeError:
                pass
            if q_idx >= 0:
                # 访问日志默认记完整请求行并长期留存：凭据类参数的值打码，其余参数原样保留便于排障
                masked = _SECRET_QUERY.sub(r"\1***", raw_path)
                if masked != raw_path:
                    args = list(record.args)
                    args[2] = masked
                    record.args = tuple(args)
        return True


def is_loopback_bind_host(host: str) -> bool:
    """Return True if bind host strictly resolves to a local loopback interface."""
    cleaned = (host or "").strip()
    if cleaned.startswith("[") and cleaned.endswith("]"):
        cleaned = cleaned[1:-1].strip()
    if not cleaned:
        return False
    if cleaned.lower() == "localhost":
        return True
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    return addr.is_loopback


def enforce_non_loopback_auth_guard(host: str, *, auth_secret: str, allow_no_auth: bool) -> None:
    """Refuse unauthenticated curator exposure on non-loopback interfaces unless explicitly opted in."""
    if is_loopback_bind_host(host) or bool(auth_secret.strip()):
        return
    if not allow_no_auth:
        msg = (
            f"安全启动拦截：当前监听非环回地址 ({host}) 但未配置馆长访问口令 COMIC_SHELF_SECRET。\n"
            "公网或共享网络裸奔将直接暴露完整馆长写入与管理权限！\n"
            "请在 .env 中设置 COMIC_SHELF_SECRET=<高强度口令>；"
            "若确认处于受信任的纯内网环境且需要免密模式，请显式设置 COMIC_SHELF_ALLOW_NO_AUTH=true。"
        )
        print(msg, file=sys.stderr)
        raise SystemExit(1)
    server_logger.warning(
        "安全告警：当前在非环回地址 (%s) 以免密馆长模式运行 (COMIC_SHELF_ALLOW_NO_AUTH=true)，请确保端口绝不暴露于公网！",
        host,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Paper Room (纸间) Server")
    parser.add_argument("--host", default=os.getenv("COMIC_SHELF_HOST", "127.0.0.1"), help="Host to bind")
    parser.add_argument("--port", type=int, default=int(os.getenv("COMIC_SHELF_PORT", "8000")), help="Port to bind")
    parser.add_argument(
        "--reload",
        action="store_true",
        default=os.getenv("COMIC_SHELF_RELOAD", "").lower() in {"1", "true", "yes"},
        help="Auto-reload on code change",
    )
    args = parser.parse_args()
    if args.reload:
        # Expose dev reload flag to Uvicorn reloader child processes so dev CORS/CSRF stays active even if dist/ exists
        os.environ["COMIC_SHELF_RELOAD"] = "1"

    effective_secret = os.getenv("COMIC_SHELF_SECRET", app.config.AUTH_SECRET).strip()
    raw_allow_no_auth = os.getenv("COMIC_SHELF_ALLOW_NO_AUTH")
    effective_allow_no_auth = (
        app.config.ALLOW_NO_AUTH
        if raw_allow_no_auth is None
        else raw_allow_no_auth.strip().lower() in {"1", "true", "yes"}
    )
    enforce_non_loopback_auth_guard(
        args.host,
        auth_secret=effective_secret,
        allow_no_auth=effective_allow_no_auth,
    )

    access_log_env = os.getenv("COMIC_SHELF_ACCESS_LOG", "true").lower()
    enable_access_log = access_log_env not in {"0", "false", "no", "off"}

    log_config = uvicorn.config.LOGGING_CONFIG.copy()
    if enable_access_log:
        log_config["filters"] = {
            "quiet_probe": {
                "()": QuietAccessLogFilter,
            }
        }
        if "access" in log_config.get("handlers", {}):
            handlers_access = log_config["handlers"]["access"]
            handlers_access["filters"] = handlers_access.get("filters", []) + ["quiet_probe"]

    app_dir = Path(__file__).resolve().parent / "app"
    reload_dirs = [str(app_dir)] if args.reload else None
    reload_includes = ["*.py"] if args.reload else None
    reload_excludes = ["*.db*", "*.sqlite*", "*data/*", "*__pycache__*", "*.log*"] if args.reload else None

    uvicorn.run(
        "app.main:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
        reload_dirs=reload_dirs,
        reload_includes=reload_includes,
        reload_excludes=reload_excludes,
        # Comic locks, caches and background jobs are process-local.
        workers=1,
        # Keep raw socket peer IP/scheme intact so app.auth enforces TRUSTED_PROXY_NETWORKS as single source of truth.
        proxy_headers=False,
        timeout_keep_alive=30,
        timeout_graceful_shutdown=3,
        backlog=2048,
        log_level=os.getenv("COMIC_SHELF_LOG_LEVEL", "info"),
        log_config=log_config,
        access_log=enable_access_log,
    )
