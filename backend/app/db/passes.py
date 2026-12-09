from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import threading
import time
from typing import Any

from .. import config as _config_mod
from ..abuse import (
    clear_cooling_lock,
    clear_pin_failures,
    clear_rate_limit,
    is_eviction_cooling_locked,
    is_pass_rate_limited,
    record_eviction_and_check_lock,
)
from .connection import get_db

# ----------------------------------------------------------------------
# 单进程有界鉴权会话热路径内存缓存（30s TTL，所有吊销/变更点同步立即逐出）
# ----------------------------------------------------------------------
_AUTH_CACHE_TTL_SEC = 30.0
_AUTH_CACHE_MAX = 512
_auth_cache_lock = threading.Lock()
# 每次吊销/写变更同步递增对应代数，防止并发读库旧快照在吊销后重新回填缓存
_curator_cache_gen = 0
_device_cache_gen = 0
_direct_cache_gen = 0
# token -> (cached_mono, secret_hash, expires_at, last_active_at)
_curator_session_cache: dict[str, tuple[float, str, int, int]] = {}
# device_token -> (cached_mono, dev_dict)
_device_token_cache: dict[str, tuple[float, dict[str, Any]]] = {}
# direct_token -> (cached_mono, dp_dict)
_direct_pass_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def _cache_put_bounded(cache: dict[str, Any], key: str, value: Any) -> None:
    if key not in cache and len(cache) >= _AUTH_CACHE_MAX:
        cache.pop(next(iter(cache)), None)
    cache[key] = value


def invalidate_auth_session_cache() -> None:
    """清空全部鉴权热路径内存缓存（切库、测试隔离或全局吊销时调用）。"""
    global _curator_cache_gen, _device_cache_gen, _direct_cache_gen
    with _auth_cache_lock:
        _curator_cache_gen += 1
        _device_cache_gen += 1
        _direct_cache_gen += 1
        _curator_session_cache.clear()
        _device_token_cache.clear()
        _direct_pass_cache.clear()


def invalidate_direct_pass_cache(source: str | None = None, source_id: str | None = None) -> None:
    """按作品或全量逐出单本直达票据内存缓存。"""
    global _direct_cache_gen
    with _auth_cache_lock:
        _direct_cache_gen += 1
        if source is None or source_id is None:
            _direct_pass_cache.clear()
            return
        stale = [
            tok
            for tok, (_ts, dp) in _direct_pass_cache.items()
            if dp.get("source") == source and dp.get("source_id") == source_id
        ]
        for tok in stale:
            _direct_pass_cache.pop(tok, None)


def _invalidate_device_cache() -> None:
    global _device_cache_gen
    with _auth_cache_lock:
        _device_cache_gen += 1
        _device_token_cache.clear()


def _invalidate_curator_cache(token: str | None = None) -> None:
    global _curator_cache_gen
    with _auth_cache_lock:
        _curator_cache_gen += 1
        if token is None:
            _curator_session_cache.clear()
        else:
            _curator_session_cache.pop(token, None)


def has_cached_curator_session(token: str, current_secret: str | None = None) -> bool:
    """无 SQLite 判定馆长会话令牌是否命中新鲜有效缓存（供异步中间件快速放行）。"""
    clean = token.strip() if token else ""
    if not clean.startswith("cs_curator_"):
        return False
    now = int(time.time())
    now_mono = time.monotonic()
    expected_hash = _get_curator_secret_hash(current_secret)
    with _auth_cache_lock:
        entry = _curator_session_cache.get(clean)
        if entry is None:
            return False
        cached_mono, secret_hash, expires_at, last_active_at = entry
        if (now_mono - cached_mono) >= _AUTH_CACHE_TTL_SEC or expires_at <= now or (now - last_active_at) > 3600:
            return False
        if expected_hash and not secrets.compare_digest(secret_hash, expected_hash):
            return False
        return True


def get_cached_device_by_token(device_token: str) -> dict[str, Any] | None:
    """无 SQLite 读取新鲜缓存的访客设备会话（未命中返回 None；返回只读缓存视图避免热路径拷贝）。"""
    clean = device_token.strip() if device_token else ""
    if not clean:
        return None
    now_mono = time.monotonic()
    with _auth_cache_lock:
        entry = _device_token_cache.get(clean)
        if entry is None or (now_mono - entry[0]) >= _AUTH_CACHE_TTL_SEC:
            return None
        return entry[1]


def get_cached_direct_pass(token: str) -> dict[str, Any] | None:
    """无 SQLite 读取新鲜未过期的单本直达票据缓存（未命中返回 None）。"""
    clean = token.strip() if token else ""
    if not clean:
        return None
    now = int(time.time())
    now_mono = time.monotonic()
    with _auth_cache_lock:
        entry = _direct_pass_cache.get(clean)
        if entry is None or (now_mono - entry[0]) >= _AUTH_CACHE_TTL_SEC:
            return None
        if int(entry[1].get("expires_at") or 0) <= now:
            _direct_pass_cache.pop(clean, None)
            return None
        cached_res = dict(entry[1])
        cached_res["expires_in"] = max(1, int(cached_res["expires_at"] - now))
        return cached_res


def hash_pin(pin: str, salt: str = "") -> tuple[str, str]:
    if not salt:
        salt = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", pin.strip().encode("utf-8"), salt.encode("utf-8"), 100_000).hex()
    return h, salt


def verify_pin(pin: str, pin_hash: str, salt: str) -> bool:
    if not pin_hash or not salt or not pin:
        return False
    # Standard PBKDF2 verification (100,000 rounds)
    h_pbkdf2, _ = hash_pin(pin.strip(), salt)
    if secrets.compare_digest(h_pbkdf2, pin_hash):
        return True
    # Legacy single-round SHA-256 fallback for migration compatibility
    h_legacy = hashlib.sha256(f"{salt}:{pin.strip()}".encode()).hexdigest()
    return secrets.compare_digest(h_legacy, pin_hash)


_INVISIBLE_OR_OVERRIDE_CHARS = frozenset(
    "\u200b\u200c\u200d\ufeff\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u00a0"
)


def sanitize_username(name: str, max_length: int = 20) -> str:
    """Sanitizes visitor username against XSS tags, control characters, and formula injection:
    - Strips leading/trailing whitespace and normalizes consecutive spaces
    - Removes ASCII control characters (0x00-0x1F, 0x7F) and zero-width/bidi overrides
    - Strips HTML-sensitive brackets (<, >)
    - Strips spreadsheet formula trigger characters (=, +, -, @) if at the beginning
    - Truncates to max_length
    """
    if not name:
        return ""
    # Remove control characters, zero-width characters, and bidirectional override characters
    cleaned = "".join(ch for ch in name if ord(ch) >= 32 and ord(ch) != 127 and ch not in _INVISIBLE_OR_OVERRIDE_CHARS)
    # Normalize multiple whitespace into a single space
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    # Strip HTML brackets to prevent raw tag storage
    cleaned = cleaned.replace("<", "").replace(">", "")
    # Strip leading formula characters to prevent CSV injection
    cleaned = cleaned.lstrip("=+-@\t\r\n")
    return cleaned[:max_length].strip()


_UA_PLATFORMS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("iphone",), "iPhone"),
    (("ipad",), "iPad"),
    (("android",), "Android"),
    (("macintosh", "mac os"), "macOS"),
    (("windows",), "Windows"),
    (("linux",), "Linux"),
)

_UA_BROWSERS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("micromessenger",), "微信"),
    (("edg",), "Edge"),
    (("chrome", "crios"), "Chrome"),
    (("firefox", "fxios"), "Firefox"),
    (("safari",), "Safari"),
)


def parse_device_name(ua: str) -> str:
    if not ua:
        return "未知设备"
    ua_lower = ua.lower()
    platform = next((name for tokens, name in _UA_PLATFORMS if any(t in ua_lower for t in tokens)), "未知系统")
    browser = next((name for tokens, name in _UA_BROWSERS if any(t in ua_lower for t in tokens)), "浏览器")
    return f"{platform} · {browser}"


def _row_to_pass(
    row: sqlite3.Row | dict[str, Any],
    devices: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    d = dict(row)
    now = int(time.time())
    expires_at = d.get("expires_at")
    is_expired = bool(expires_at is not None and now > expires_at)
    is_active = bool(d.get("is_active", 1))
    max_devices = int(d.get("max_devices", 2) or 2)
    dev_list = devices if devices is not None else []
    device_count = len(dev_list)
    is_claimed = bool(d.get("pin_hash"))

    if not is_active:
        activation_status = "disabled"
    elif is_expired:
        activation_status = "expired"
    elif device_count == 0:
        activation_status = "pending"
    elif device_count >= max_devices:
        activation_status = "full"
    else:
        activation_status = "active"

    return {
        "id": d["id"],
        "username": d["username"],
        "token": d["token"],
        "expires_at": expires_at,
        "is_active": is_active,
        "is_expired": is_expired,
        "is_claimed": is_claimed,
        "has_pin": is_claimed,
        "max_devices": max_devices,
        "device_count": device_count,
        "devices": dev_list,
        "activation_status": activation_status,
        "is_cooling_locked": is_eviction_cooling_locked(d["id"]),
        "is_rate_limited": is_pass_rate_limited(d["id"]),
        "created_at": d["created_at"],
        "updated_at": d["updated_at"],
    }


def create_guest_pass(
    username: str,
    expires_days: int | None = None,
    custom_token: str | None = None,
    expires_at: int | None = None,
    max_devices: int = 2,
    pin: str | None = None,
) -> dict[str, Any]:
    username = sanitize_username(username)
    if not username:
        raise ValueError("访客名称不能为空或包含非法字符")
    token = custom_token.strip() if custom_token and custom_token.strip() else secrets.token_hex(16)
    now = int(time.time())
    if expires_at is None and expires_days is not None:
        expires_at = now + expires_days * 86400
    safe_max_devices = max(1, min(5, max_devices))

    pin_h, pin_s = ("", "")
    if pin and pin.strip():
        p_str = pin.strip()
        if not (len(p_str) >= 4 and len(p_str) <= 6 and p_str.isdigit()):
            raise ValueError("PIN 码必须为 4~6 位纯数字")
        pin_h, pin_s = hash_pin(p_str)

    try:
        with get_db() as conn:
            cur = conn.execute(
                """
                INSERT INTO guest_passes (username, token, pin_hash, pin_salt, expires_at, is_active, max_devices, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (username, token, pin_h, pin_s, expires_at, safe_max_devices, now, now),
            )
            conn.commit()
            pass_id = cur.lastrowid
    except sqlite3.IntegrityError:
        raise ValueError("该通行口令已存在，请更换口令")

    created = get_guest_pass_by_id(pass_id) if pass_id is not None else None
    if created is None:
        raise RuntimeError("通行证写入后未能读回")
    return created


def claim_guest_pass(
    pass_id: int,
    pin: str,
    username: str | None = None,
) -> dict[str, Any]:
    pin_str = str(pin).strip()
    if not (len(pin_str) >= 4 and len(pin_str) <= 6 and pin_str.isdigit()):
        raise ValueError("PIN 码必须为 4~6 位纯数字")

    pass_item = get_guest_pass_by_id(pass_id)
    if pass_item is None:
        raise ValueError("通行证不存在")
    if not pass_item["is_active"]:
        raise ValueError("通行证已被停用")
    if pass_item["is_expired"]:
        raise ValueError("通行证已过期")
    if pass_item["is_claimed"]:
        raise ValueError("该通行证已被认领，请直接输入 PIN 码登入")

    h, salt = hash_pin(pin_str)
    now = int(time.time())
    if username and username.strip():
        sanitized = sanitize_username(username)
        new_username = sanitized or pass_item["username"]
    else:
        new_username = pass_item["username"]

    with get_db() as conn:
        cur = conn.execute(
            """
            UPDATE guest_passes
            SET pin_hash = ?, pin_salt = ?, username = ?, updated_at = ?
            WHERE id = ? AND (pin_hash = '' OR pin_hash IS NULL)
            """,
            (h, salt, new_username, now, pass_id),
        )
        conn.commit()
        if cur.rowcount == 0:
            raise ValueError("该通行证已被认领，请直接输入 PIN 码登入")

    _invalidate_device_cache()
    claimed = get_guest_pass_by_id(pass_id)
    if claimed is None:
        # 认领写入后、读回前被馆长并发删除
        raise ValueError("通行证不存在")
    return claimed


def verify_guest_pass_pin(pass_id: int, pin: str) -> bool:
    with get_db() as conn:
        row = conn.execute("SELECT pin_hash, pin_salt FROM guest_passes WHERE id = ?", (pass_id,)).fetchone()
        if not row or not row["pin_hash"]:
            return False
        return verify_pin(pin, row["pin_hash"], row["pin_salt"])


def list_guest_passes() -> list[dict[str, Any]]:
    with get_db() as conn:
        pass_rows = conn.execute("SELECT * FROM guest_passes ORDER BY created_at DESC").fetchall()
        device_rows = conn.execute("SELECT * FROM guest_devices ORDER BY last_active_at DESC").fetchall()

        dev_map: dict[int, list[dict[str, Any]]] = {}
        for dr in device_rows:
            d = dict(dr)
            dev_map.setdefault(d["pass_id"], []).append(d)

        return [_row_to_pass(r, dev_map.get(r["id"], [])) for r in pass_rows]


def get_guest_pass_by_id(pass_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM guest_passes WHERE id = ?", (pass_id,)).fetchone()
        if not row:
            return None
        dev_rows = conn.execute(
            "SELECT * FROM guest_devices WHERE pass_id = ? ORDER BY last_active_at DESC",
            (pass_id,),
        ).fetchall()
        return _row_to_pass(row, [dict(r) for r in dev_rows])


def get_guest_pass_by_token(token: str) -> dict[str, Any] | None:
    if not token or not token.strip():
        return None
    with get_db() as conn:
        row = conn.execute("SELECT * FROM guest_passes WHERE token = ?", (token.strip(),)).fetchone()
        if not row:
            return None
        pass_id = row["id"]
        dev_rows = conn.execute(
            "SELECT * FROM guest_devices WHERE pass_id = ? ORDER BY last_active_at DESC",
            (pass_id,),
        ).fetchall()
        return _row_to_pass(row, [dict(r) for r in dev_rows])


def update_guest_pass(
    pass_id: int,
    username: str | None = None,
    is_active: bool | None = None,
    extend_days: int | None = None,
    reset_token: bool = False,
    expires_days: int | None = None,
    max_devices: int | None = None,
    reset_pin: bool = False,
    custom_pin: str | None = None,
) -> dict[str, Any] | None:
    existing = get_guest_pass_by_id(pass_id)
    if existing is None:
        return None

    now = int(time.time())
    new_username = existing["username"]
    if username is not None:
        cleaned = sanitize_username(username)
        if not cleaned:
            raise ValueError("访客名称不能为空或包含非法字符")
        new_username = cleaned
    new_is_active = int(is_active) if is_active is not None else (1 if existing["is_active"] else 0)
    new_token = secrets.token_hex(16) if reset_token else existing["token"]
    new_max_devices = max(1, min(5, max_devices)) if max_devices is not None else existing["max_devices"]

    with get_db() as conn:
        row = conn.execute("SELECT pin_hash, pin_salt FROM guest_passes WHERE id = ?", (pass_id,)).fetchone()
        current_pin_hash = row["pin_hash"] if row else ""
        current_pin_salt = row["pin_salt"] if row else ""

    if reset_pin:
        current_pin_hash = ""
        current_pin_salt = ""
    elif custom_pin is not None:
        p_str = custom_pin.strip()
        if p_str:
            if not (len(p_str) >= 4 and len(p_str) <= 6 and p_str.isdigit()):
                raise ValueError("PIN 码必须为 4~6 位纯数字")
            current_pin_hash, current_pin_salt = hash_pin(p_str)

    new_expires_at = existing["expires_at"]
    if expires_days is not None:
        new_expires_at = (now + expires_days * 86400) if expires_days > 0 else None
    elif extend_days is not None and extend_days > 0:
        base_time = now if (new_expires_at is None or new_expires_at < now) else new_expires_at
        new_expires_at = base_time + extend_days * 86400

    evicted_device_ids: list[int] = []
    try:
        with get_db() as conn:
            conn.execute(
                """
                UPDATE guest_passes
                SET username = ?, token = ?, pin_hash = ?, pin_salt = ?, expires_at = ?, is_active = ?, max_devices = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    new_username,
                    new_token,
                    current_pin_hash,
                    current_pin_salt,
                    new_expires_at,
                    new_is_active,
                    new_max_devices,
                    now,
                    pass_id,
                ),
            )
            if reset_token or reset_pin:
                # Token or PIN changed: invalidate all active devices for this pass and clear locks
                conn.execute("DELETE FROM guest_devices WHERE pass_id = ?", (pass_id,))
                clear_cooling_lock(pass_id)
                clear_rate_limit(pass_id)
                clear_pin_failures(pass_id)
            elif max_devices is not None:
                # If quota shrunk below current device count, evict oldest devices
                dev_rows = conn.execute(
                    "SELECT id FROM guest_devices WHERE pass_id = ? ORDER BY last_active_at ASC, id ASC",
                    (pass_id,),
                ).fetchall()
                while len(dev_rows) > new_max_devices:
                    oldest_id = int(dev_rows.pop(0)["id"])
                    conn.execute("DELETE FROM guest_devices WHERE id = ?", (oldest_id,))
                    evicted_device_ids.append(oldest_id)

            conn.commit()
    except sqlite3.IntegrityError:
        raise ValueError("该通行口令已存在，请更换口令")

    _invalidate_device_cache()
    from ..events import (
        revoke_guest_device_streams,
        revoke_guest_pass_streams,
        sync_guest_pass_stream_expiry,
    )

    if not new_is_active or reset_token or reset_pin or (new_expires_at is not None and new_expires_at <= now):
        revoke_guest_pass_streams(pass_id)
    else:
        for did in evicted_device_ids:
            revoke_guest_device_streams(did)
        sync_guest_pass_stream_expiry(pass_id, new_expires_at)
    return get_guest_pass_by_id(pass_id)


def delete_guest_pass(pass_id: int) -> bool:
    clear_cooling_lock(pass_id)
    clear_rate_limit(pass_id)
    clear_pin_failures(pass_id)
    with get_db() as conn:
        conn.execute("DELETE FROM guest_devices WHERE pass_id = ?", (pass_id,))
        conn.execute("DELETE FROM user_favorites WHERE user_id = ?", (f"guest:{pass_id}",))
        conn.execute("DELETE FROM user_reading_progress WHERE user_id = ?", (f"guest:{pass_id}",))
        cur = conn.execute("DELETE FROM guest_passes WHERE id = ?", (pass_id,))
        conn.commit()
        deleted = cur.rowcount > 0
    _invalidate_device_cache()
    if deleted:
        from ..events import revoke_guest_pass_streams

        revoke_guest_pass_streams(pass_id)
    return deleted


# ----------------------------------------------------------------------
# 访客物理设备会话（Guest Devices & LRU Eviction）
# ----------------------------------------------------------------------

_device_register_lock = threading.Lock()


def register_guest_device(
    pass_id: int,
    user_agent: str = "",
    ip: str = "",
) -> dict[str, Any]:
    now = int(time.time())
    with _device_register_lock:
        with get_db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            pass_row = conn.execute("SELECT * FROM guest_passes WHERE id = ?", (pass_id,)).fetchone()
            if not pass_row:
                raise ValueError("通行证不存在")
            pass_dict = dict(pass_row)
            if not pass_dict["is_active"]:
                raise ValueError("通行证已被停用")
            if pass_dict["expires_at"] and now > pass_dict["expires_at"]:
                raise ValueError("通行证已过期")

            max_devices = int(pass_dict.get("max_devices", 2) or 2)

            # LRU eviction: if devices count >= max_devices, delete oldest
            dev_rows = conn.execute(
                "SELECT id FROM guest_devices WHERE pass_id = ? ORDER BY last_active_at ASC, id ASC",
                (pass_id,),
            ).fetchall()

            if len(dev_rows) >= max_devices and is_eviction_cooling_locked(pass_id):
                raise ValueError("该通行证近期设备置换过于频繁，已触发安全保护锁定 10 分钟，暂不允许新设备接入")

            evicted_ids: list[int] = []
            while len(dev_rows) >= max_devices:
                oldest_id = int(dev_rows.pop(0)["id"])
                conn.execute("DELETE FROM guest_devices WHERE id = ?", (oldest_id,))
                record_eviction_and_check_lock(pass_id)
                evicted_ids.append(oldest_id)

            token = secrets.token_hex(24)
            safe_ua = str(user_agent) if isinstance(user_agent, str) else ""
            safe_ip = str(ip) if isinstance(ip, str) else ""
            name = parse_device_name(safe_ua)
            cur = conn.execute(
                """
                INSERT INTO guest_devices (pass_id, device_token, device_name, user_agent, last_ip, created_at, last_active_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (pass_id, token, name, safe_ua, safe_ip, now, now),
            )
            conn.commit()
            dev_id = cur.lastrowid
            row = conn.execute("SELECT * FROM guest_devices WHERE id = ?", (dev_id,)).fetchone()
            _invalidate_device_cache()
            if evicted_ids:
                from ..events import revoke_guest_device_streams

                for eid in evicted_ids:
                    revoke_guest_device_streams(eid)
            return dict(row)


def get_device_by_token(device_token: str) -> dict[str, Any] | None:
    if not device_token or not device_token.strip():
        return None
    clean = device_token.strip()
    now_mono = time.monotonic()
    with _auth_cache_lock:
        entry = _device_token_cache.get(clean)
        if entry is not None and (now_mono - entry[0]) < _AUTH_CACHE_TTL_SEC:
            return dict(entry[1])
        read_gen = _device_cache_gen
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT d.*, p.username, p.token as pass_token, p.is_active as pass_is_active,
                   p.expires_at as pass_expires_at, p.max_devices
            FROM guest_devices d
            JOIN guest_passes p ON d.pass_id = p.id
            WHERE d.device_token = ?
            """,
            (clean,),
        ).fetchone()
        if not row:
            return None
        result = dict(row)
    with _auth_cache_lock:
        if _device_cache_gen == read_gen:
            _cache_put_bounded(_device_token_cache, clean, (time.monotonic(), dict(result)))
    return result


def touch_device_active(device_id: int, ip: str = "") -> None:
    global _device_cache_gen
    now = int(time.time())
    with get_db() as conn:
        if ip:
            conn.execute(
                "UPDATE guest_devices SET last_active_at = ?, last_ip = ? WHERE id = ?",
                (now, ip, device_id),
            )
        else:
            conn.execute(
                "UPDATE guest_devices SET last_active_at = ? WHERE id = ?",
                (now, device_id),
            )
        conn.commit()
    with _auth_cache_lock:
        _device_cache_gen += 1
        for tok, (ts, cached_dev) in list(_device_token_cache.items()):
            if cached_dev.get("id") == device_id:
                updated = dict(cached_dev)
                updated["last_active_at"] = now
                if ip:
                    updated["last_ip"] = ip
                _device_token_cache[tok] = (ts, updated)


def delete_guest_device(device_id: int, pass_id: int | None = None) -> bool:
    with get_db() as conn:
        if pass_id is not None:
            cur = conn.execute("DELETE FROM guest_devices WHERE id = ? AND pass_id = ?", (device_id, pass_id))
        else:
            cur = conn.execute("DELETE FROM guest_devices WHERE id = ?", (device_id,))
        conn.commit()
        deleted = cur.rowcount > 0
    _invalidate_device_cache()
    if deleted:
        from ..events import revoke_guest_device_streams

        revoke_guest_device_streams(device_id)
    return deleted


# ----------------------------------------------------------------------
# 单本沙箱临时通行证（Direct Pass）
# ----------------------------------------------------------------------


def create_direct_pass(
    source: str,
    source_id: str,
    page_index: int = 1,
    ttl_seconds: int = 7200,
    custom_token: str | None = None,
) -> dict[str, Any]:
    """Issues a sandboxed temporary direct pass for a single comic."""
    token = custom_token.strip() if custom_token and custom_token.strip() else secrets.token_hex(16)
    now = int(time.time())
    expires_at = now + max(60, min(86400 * 7, ttl_seconds))
    safe_page = max(1, page_index)

    with get_db() as conn:
        conn.execute("DELETE FROM direct_passes WHERE expires_at <= ?", (now,))
        conn.execute(
            """
            INSERT INTO direct_passes (token, source, source_id, page_index, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (token, source, source_id, safe_page, now, expires_at),
        )
        conn.commit()

    return {
        "token": token,
        "source": source,
        "source_id": source_id,
        "page_index": safe_page,
        "created_at": now,
        "expires_at": expires_at,
        "expires_in": expires_at - now,
    }


def get_direct_pass(token: str) -> dict[str, Any] | None:
    """Retrieves a valid unexpired single-comic direct pass by token."""
    if not token or not token.strip():
        return None
    clean = token.strip()
    now = int(time.time())
    now_mono = time.monotonic()
    with _auth_cache_lock:
        entry = _direct_pass_cache.get(clean)
        if entry is not None and (now_mono - entry[0]) < _AUTH_CACHE_TTL_SEC:
            if int(entry[1]["expires_at"]) > now:
                cached_res = dict(entry[1])
                cached_res["expires_in"] = max(1, int(cached_res["expires_at"] - now))
                return cached_res
            _direct_pass_cache.pop(clean, None)
            return None
        read_gen = _direct_cache_gen
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM direct_passes WHERE token = ? AND expires_at > ?",
            (clean, now),
        ).fetchone()
        if not row:
            return None
        res = dict(row)
        res["expires_in"] = max(1, int(res["expires_at"] - now))
    with _auth_cache_lock:
        if _direct_cache_gen == read_gen:
            _cache_put_bounded(_direct_pass_cache, clean, (time.monotonic(), dict(res)))
    return res


def delete_direct_passes_for_comic(source: str, source_id: str) -> int:
    """Revokes all direct passes for a comic and evicts matching direct-pass cache entries."""
    with get_db() as conn:
        cur = conn.execute(
            "DELETE FROM direct_passes WHERE source = ? AND source_id = ?",
            (source, source_id),
        )
        conn.commit()
        removed = cur.rowcount
    invalidate_direct_pass_cache(source, source_id)
    return removed


def clean_expired_direct_passes() -> int:
    """Purges expired direct passes from the database."""
    now = int(time.time())
    with get_db() as conn:
        cur = conn.execute("DELETE FROM direct_passes WHERE expires_at <= ?", (now,))
        conn.commit()
        removed = cur.rowcount
    if removed > 0:
        invalidate_direct_pass_cache()
    return removed


# ----------------------------------------------------------------------
# 馆长会话凭据（Curator Sessions）
# ----------------------------------------------------------------------

MAX_CURATOR_SESSIONS = 20


CURATOR_SESSION_TTL_SECONDS = 2592000  # 30 days


_curator_secret_hash_cache: tuple[str, str] = ("", "")


def _get_curator_secret_hash(current_secret: str | None = None) -> str:
    """Computes a cached truncated sha256 fingerprint of current AUTH_SECRET to detect password rotations."""
    global _curator_secret_hash_cache
    secret = _config_mod.AUTH_SECRET if current_secret is None else current_secret
    if not secret:
        return ""
    cached_secret, cached_hash = _curator_secret_hash_cache
    if secret == cached_secret:
        return cached_hash
    digest = hashlib.sha256(secret.encode("utf-8")).hexdigest()[:16]
    _curator_secret_hash_cache = (secret, digest)
    return digest


def create_curator_session(
    client_ip: str = "",
    user_agent: str = "",
    current_secret: str | None = None,
) -> str:
    """Issues a high-entropy random session token for the curator, enforcing LRU capacity."""
    token = f"cs_curator_{secrets.token_hex(24)}"
    now = int(time.time())
    expires_at = now + CURATOR_SESSION_TTL_SECONDS
    safe_ip = (client_ip or "").strip()[:45]
    safe_ua = (user_agent or "").strip()[:250]
    secret_hash = _get_curator_secret_hash(current_secret)

    evicted_tokens: list[str] = []
    with get_db() as conn:
        expired_rows = conn.execute("SELECT token FROM curator_sessions WHERE expires_at <= ?", (now,)).fetchall()
        evicted_tokens.extend(str(r["token"]) for r in expired_rows)
        conn.execute("DELETE FROM curator_sessions WHERE expires_at <= ?", (now,))

        # Cap max active curator sessions to MAX_CURATOR_SESSIONS (evict oldest by last_active_at)
        existing = conn.execute(
            "SELECT id, token FROM curator_sessions ORDER BY last_active_at DESC, id DESC"
        ).fetchall()
        if len(existing) >= MAX_CURATOR_SESSIONS:
            overflow_rows = existing[MAX_CURATOR_SESSIONS - 1 :]
            overflow = [r["id"] for r in overflow_rows]
            evicted_tokens.extend(str(r["token"]) for r in overflow_rows)
            conn.executemany("DELETE FROM curator_sessions WHERE id = ?", [(i,) for i in overflow])

        conn.execute(
            """
            INSERT INTO curator_sessions (token, secret_hash, created_at, last_active_at, expires_at, client_ip, user_agent)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (token, secret_hash, now, now, expires_at, safe_ip, safe_ua),
        )
    _invalidate_curator_cache()
    if evicted_tokens:
        from ..events import revoke_curator_session_streams

        for tok in evicted_tokens:
            revoke_curator_session_streams(tok)
    return token


def verify_and_touch_curator_session(
    token: str,
    current_secret: str | None = None,
) -> bool:
    """Validates an unexpired curator session token and performs sliding window renewal."""
    clean = token.strip() if token else ""
    if not clean.startswith("cs_curator_"):
        return False
    now = int(time.time())
    now_mono = time.monotonic()
    expected_hash = _get_curator_secret_hash(current_secret)

    with _auth_cache_lock:
        entry = _curator_session_cache.get(clean)
        if entry is not None and (now_mono - entry[0]) < _AUTH_CACHE_TTL_SEC:
            _cached_mono, cached_hash, cached_expires, cached_last_active = entry
            valid_hash = not expected_hash or secrets.compare_digest(cached_hash, expected_hash)
            if cached_expires > now and valid_hash and (now - cached_last_active) <= 3600:
                return True
            _curator_session_cache.pop(clean, None)
        read_gen = _curator_cache_gen

    with get_db() as conn:
        row = conn.execute(
            "SELECT id, secret_hash, last_active_at, expires_at FROM curator_sessions WHERE token = ? AND expires_at > ?",
            (clean, now),
        ).fetchone()
        if not row:
            return False

        # Invalidate old session immediately if master password was rotated in .env
        if expected_hash and not secrets.compare_digest(str(row["secret_hash"]), expected_hash):
            conn.execute("DELETE FROM curator_sessions WHERE id = ?", (row["id"],))
            _invalidate_curator_cache(clean)
            from ..events import revoke_curator_session_streams

            revoke_curator_session_streams(clean)
            return False

        effective_last_active = int(row["last_active_at"])
        effective_expires = int(row["expires_at"])
        # Sliding expiration: update at most once every hour to avoid unnecessary write churn
        if now - effective_last_active > 3600:
            effective_expires = now + CURATOR_SESSION_TTL_SECONDS
            effective_last_active = now
            conn.execute(
                "UPDATE curator_sessions SET last_active_at = ?, expires_at = ? WHERE id = ?",
                (effective_last_active, effective_expires, row["id"]),
            )
    with _auth_cache_lock:
        if _curator_cache_gen == read_gen:
            _cache_put_bounded(
                _curator_session_cache,
                clean,
                (time.monotonic(), str(row["secret_hash"]), effective_expires, effective_last_active),
            )
    return True


def delete_curator_session(token: str) -> bool:
    """Revokes an active curator session token upon logout."""
    if not token or not token.strip():
        return False
    clean = token.strip()
    with get_db() as conn:
        cur = conn.execute("DELETE FROM curator_sessions WHERE token = ?", (clean,))
        deleted = cur.rowcount > 0
    _invalidate_curator_cache(clean)
    from ..events import revoke_curator_session_streams

    revoke_curator_session_streams(clean)
    return deleted


def delete_all_curator_sessions() -> int:
    """Revokes all active curator sessions across all devices."""
    with get_db() as conn:
        cur = conn.execute("DELETE FROM curator_sessions")
        deleted = cur.rowcount
    _invalidate_curator_cache()
    from ..events import revoke_curator_session_streams

    revoke_curator_session_streams(all_curator=True)
    return deleted


def clean_expired_curator_sessions() -> int:
    """Purges expired curator sessions from the database."""
    now = int(time.time())
    with get_db() as conn:
        expired_rows = conn.execute("SELECT token FROM curator_sessions WHERE expires_at <= ?", (now,)).fetchall()
        cur = conn.execute("DELETE FROM curator_sessions WHERE expires_at <= ?", (now,))
        removed = cur.rowcount
    if removed > 0:
        _invalidate_curator_cache()
        from ..events import revoke_curator_session_streams

        for r in expired_rows:
            revoke_curator_session_streams(str(r["token"]))
    return removed
