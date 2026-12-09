"""Guest abuse prevention: Eviction cooling lock & token bucket rate limiting.
Implements ADR 0008.
"""

from __future__ import annotations

import hashlib
import threading
import time
from collections import OrderedDict
from typing import Any


class RequestBodyTooLargeError(Exception):
    """Raised when an incoming HTTP request stream exceeds the route's byte ceiling."""


class RequestBodyTimeoutError(Exception):
    """Raised when reading an incoming HTTP request body exceeds the route's wall-clock deadline."""


# ----------------------------------------------------------------------
# 1. 设备置换频次熔断冷却锁 (Eviction Cooling Lock)
# 5 分钟内连续置换超过 3 次 -> 锁定 10 分钟
# ----------------------------------------------------------------------
_EVICTION_WINDOW_SECONDS = 300.0  # 5 minutes
_EVICTION_MAX_COUNT = 3  # max 3 evictions per 5 minutes
_COOLING_LOCK_SECONDS = 600.0  # 10 minutes lock

_eviction_history: dict[int, list[float]] = {}
_cooling_locks: dict[int, float] = {}  # pass_id -> locked_until timestamp
_cooling_mutex = threading.RLock()


def is_eviction_cooling_locked(pass_id: int) -> bool:
    now = time.time()
    with _cooling_mutex:
        locked_until = _cooling_locks.get(pass_id, 0.0)
        if locked_until > now:
            return True
        elif locked_until > 0.0:
            del _cooling_locks[pass_id]
        return False


def record_eviction_and_check_lock(pass_id: int) -> bool:
    """Record an eviction event. Activates cooling lock if threshold exceeded.
    Returns True if cooling lock is now active."""
    now = time.time()
    with _cooling_mutex:
        locked_until = _cooling_locks.get(pass_id, 0.0)
        if locked_until > now:
            return True

        history = _eviction_history.setdefault(pass_id, [])
        cutoff = now - _EVICTION_WINDOW_SECONDS
        history = [t for t in history if t > cutoff]
        history.append(now)
        _eviction_history[pass_id] = history

        if len(history) > _EVICTION_MAX_COUNT:
            _cooling_locks[pass_id] = now + _COOLING_LOCK_SECONDS
            return True
        return False


def clear_cooling_lock(pass_id: int) -> None:
    with _cooling_mutex:
        _cooling_locks.pop(pass_id, None)
        _eviction_history.pop(pass_id, None)


# ----------------------------------------------------------------------
# 2. 访客令牌桶静态图片请求限流 (Guest Image Rate Limiter)
# 180 页 / 分钟 (3.0 tokens/s) + 100 页瞬时突发容量
# ----------------------------------------------------------------------
_RATE_CAPACITY = 100.0
_RATE_REFILL_PER_SEC = 3.0  # 180 pages / 60 seconds
_GUEST_RATE_MAX_BUCKETS = 8192
_GUEST_RATE_IDLE_SECONDS = 600.0

_USER_MUTATION_CAPACITY = 60.0
_USER_MUTATION_REFILL_PER_SEC = 2.0  # 120 mutations / 60 seconds, burst 60
_USER_MUTATION_MAX_BUCKETS = 4096
_USER_MUTATION_IDLE_SECONDS = 300.0


class _TokenBucket:
    __slots__ = ("capacity", "last_time", "refill", "tokens")

    def __init__(self, capacity: float = _RATE_CAPACITY, refill: float = _RATE_REFILL_PER_SEC) -> None:
        self.capacity = capacity
        self.refill = refill
        self.tokens = capacity
        self.last_time = time.monotonic()

    def consume(self, amount: float = 1.0) -> bool:
        now = time.monotonic()
        elapsed = now - self.last_time
        self.last_time = now
        self.tokens = min(self.capacity, self.tokens + elapsed * self.refill)
        if self.tokens >= amount:
            self.tokens -= amount
            return True
        return False


_guest_rate_buckets: OrderedDict[int | str, _TokenBucket] = OrderedDict()
_guest_rate_limited_until: OrderedDict[int | str, float] = OrderedDict()  # pass_key -> timestamp
_rate_mutex = threading.RLock()

_user_mutation_buckets: OrderedDict[str, _TokenBucket] = OrderedDict()
_user_mutation_mutex = threading.Lock()


def _prune_ordered_buckets(
    buckets: OrderedDict[Any, _TokenBucket],
    now_mono: float,
    idle_seconds: float,
) -> None:
    while buckets and (now_mono - next(iter(buckets.values())).last_time) > idle_seconds:
        buckets.popitem(last=False)


def _prune_rate_limited_until(now_wall: float) -> None:
    while _guest_rate_limited_until and next(iter(_guest_rate_limited_until.values())) <= now_wall:
        _guest_rate_limited_until.popitem(last=False)
    while len(_guest_rate_limited_until) > _GUEST_RATE_MAX_BUCKETS:
        _guest_rate_limited_until.popitem(last=False)


def check_guest_rate_limit(pass_id: int | str) -> bool:
    """Returns True if allowed, False if rate limited."""
    with _rate_mutex:
        now_mono = time.monotonic()
        _prune_ordered_buckets(_guest_rate_buckets, now_mono, _GUEST_RATE_IDLE_SECONDS)
        bucket = _guest_rate_buckets.get(pass_id)
        if bucket is None:
            if len(_guest_rate_buckets) >= _GUEST_RATE_MAX_BUCKETS:
                _guest_rate_buckets.popitem(last=False)
            bucket = _TokenBucket()
            _guest_rate_buckets[pass_id] = bucket
        else:
            _guest_rate_buckets.move_to_end(pass_id)

        allowed = bucket.consume(1.0)
        if not allowed:
            now_wall = time.time()
            _prune_rate_limited_until(now_wall)
            _guest_rate_limited_until.pop(pass_id, None)
            _guest_rate_limited_until[pass_id] = now_wall + 30.0  # flag as limited for 30s
        return allowed


def is_pass_rate_limited(pass_id: int | str) -> bool:
    now = time.time()
    with _rate_mutex:
        _prune_rate_limited_until(now)
        limited_until = _guest_rate_limited_until.get(pass_id, 0.0)
        if limited_until > now:
            return True
        if limited_until > 0.0:
            del _guest_rate_limited_until[pass_id]
        return False


def clear_rate_limit(pass_id: int | str) -> None:
    with _rate_mutex:
        _guest_rate_buckets.pop(pass_id, None)
        _guest_rate_limited_until.pop(pass_id, None)


def check_user_mutation_rate_limit(key: str) -> bool:
    """Rate-limit user state mutations (favorites / reading progress) with bounded LRU+TTL buckets."""
    if not key:
        return True
    with _user_mutation_mutex:
        now_mono = time.monotonic()
        _prune_ordered_buckets(_user_mutation_buckets, now_mono, _USER_MUTATION_IDLE_SECONDS)
        bucket = _user_mutation_buckets.get(key)
        if bucket is None:
            if len(_user_mutation_buckets) >= _USER_MUTATION_MAX_BUCKETS:
                _user_mutation_buckets.popitem(last=False)
            bucket = _TokenBucket(_USER_MUTATION_CAPACITY, _USER_MUTATION_REFILL_PER_SEC)
            _user_mutation_buckets[key] = bucket
        else:
            _user_mutation_buckets.move_to_end(key)
        return bucket.consume(1.0)


def clear_user_mutation_rate_limits() -> None:
    with _user_mutation_mutex:
        _user_mutation_buckets.clear()


# ----------------------------------------------------------------------
# 3. 双重限流键 PIN 码防暴力破解限制器 (Dual-Key PIN Rate Limiter)
# - 单 IP + Pass: 1 分钟内输错 5 次 -> 仅该 IP 锁定 5 分钟 (杜绝恶意群友 DoS 号主)
# - 全局 Pass: 1 小时内全网累计输错 20 次 -> 全局锁定 30 分钟 (防分布式撞库)
# ----------------------------------------------------------------------
_PIN_ATTEMPT_WINDOW_SECONDS = 60.0  # 1 minute per IP
_PIN_MAX_FAILED_ATTEMPTS = 5  # max 5 failed attempts per IP
_PIN_LOCK_SECONDS = 300.0  # 5 minutes lock
_PIN_IP_MAX_TRACKED = 4096

_PIN_GLOBAL_WINDOW_SECONDS = 3600.0  # 1 hour global
_PIN_GLOBAL_MAX_ATTEMPTS = 20  # max 20 attempts global
_PIN_GLOBAL_LOCK_SECONDS = 1800.0  # 30 minutes lock

_pin_ip_failed_history: OrderedDict[str, list[float]] = OrderedDict()  # "ip:pass_id" -> timestamps
_pin_ip_locks: OrderedDict[str, float] = OrderedDict()  # "ip:pass_id" -> locked_until
_pin_global_failed_history: dict[int, list[float]] = {}  # pass_id -> timestamps
_pin_global_locks: dict[int, float] = {}  # pass_id -> locked_until
_pin_mutex = threading.RLock()
_last_pin_prune_time: float = 0.0


def _prune_stale_pin_tracking(now: float) -> None:
    stale_ip_locks = [k for k, until in _pin_ip_locks.items() if until <= now]
    for k in stale_ip_locks:
        _pin_ip_locks.pop(k, None)

    cutoff_ip = now - _PIN_ATTEMPT_WINDOW_SECONDS
    stale_ip_hist = [k for k, h in _pin_ip_failed_history.items() if not h or h[-1] <= cutoff_ip]
    for k in stale_ip_hist:
        _pin_ip_failed_history.pop(k, None)

    stale_global_locks = [k for k, until in _pin_global_locks.items() if until <= now]
    for k in stale_global_locks:
        _pin_global_locks.pop(k, None)

    cutoff_global = now - _PIN_GLOBAL_WINDOW_SECONDS
    stale_global_hist = [k for k, h in _pin_global_failed_history.items() if not h or h[-1] <= cutoff_global]
    for k in stale_global_hist:
        _pin_global_failed_history.pop(k, None)


def is_pin_locked(pass_id: int, ip: str = "") -> tuple[bool, str]:
    now = time.time()
    with _pin_mutex:
        # 1. Check global pass lockout first
        global_locked_until = _pin_global_locks.get(pass_id, 0.0)
        if global_locked_until > now:
            return True, "通行证 PIN 码全网尝试次数过多，已保护性锁定 30 分钟，请稍后再试或联系馆长重置"
        elif global_locked_until > 0.0:
            del _pin_global_locks[pass_id]

        # 2. Check IP-specific lockout
        key = f"{ip}:{pass_id}" if ip else f":{pass_id}"
        ip_locked_until = _pin_ip_locks.get(key, 0.0)
        if ip_locked_until > now:
            return True, "PIN 码连续输错次数过多，该设备已临时锁定 5 分钟，请稍后再试"
        elif ip_locked_until > 0.0:
            del _pin_ip_locks[key]

        return False, ""


def record_pin_failure_and_check_lock(pass_id: int, ip: str = "") -> tuple[bool, str]:
    """Records a wrong PIN attempt. Returns (is_now_locked, message)."""
    global _last_pin_prune_time
    now = time.time()
    with _pin_mutex:
        if len(_pin_ip_failed_history) > 128 or len(_pin_ip_locks) > 128 or (now - _last_pin_prune_time > 30.0):
            _last_pin_prune_time = now
            _prune_stale_pin_tracking(now)

        # Check existing lock first
        locked, reason = is_pin_locked(pass_id, ip)
        if locked:
            return True, reason

        # 1. Record for IP key
        key = f"{ip}:{pass_id}" if ip else f":{pass_id}"
        ip_history = _pin_ip_failed_history.pop(key, [])
        cutoff_ip = now - _PIN_ATTEMPT_WINDOW_SECONDS
        ip_history = [t for t in ip_history if t > cutoff_ip]
        ip_history.append(now)
        while len(_pin_ip_failed_history) >= _PIN_IP_MAX_TRACKED:
            _pin_ip_failed_history.popitem(last=False)
        _pin_ip_failed_history[key] = ip_history

        # 2. Record for global pass key
        global_history = _pin_global_failed_history.setdefault(pass_id, [])
        cutoff_global = now - _PIN_GLOBAL_WINDOW_SECONDS
        global_history = [t for t in global_history if t > cutoff_global]
        global_history.append(now)
        _pin_global_failed_history[pass_id] = global_history

        if len(ip_history) >= _PIN_MAX_FAILED_ATTEMPTS:
            _pin_ip_locks.pop(key, None)
            while len(_pin_ip_locks) >= _PIN_IP_MAX_TRACKED:
                _pin_ip_locks.popitem(last=False)
            _pin_ip_locks[key] = now + _PIN_LOCK_SECONDS
            return True, "PIN 码连续输错达到上限，该设备已临时锁定 5 分钟"

        if len(global_history) >= _PIN_GLOBAL_MAX_ATTEMPTS:
            _pin_global_locks[pass_id] = now + _PIN_GLOBAL_LOCK_SECONDS
            return True, "通行证 PIN 码全网尝试次数超限，已保护性锁定 30 分钟"

        return False, ""


def clear_pin_failures(pass_id: int, ip: str = "") -> None:
    with _pin_mutex:
        _pin_global_locks.pop(pass_id, None)
        _pin_global_failed_history.pop(pass_id, None)
        if ip:
            _pin_ip_locks.pop(f"{ip}:{pass_id}", None)
            _pin_ip_failed_history.pop(f"{ip}:{pass_id}", None)
        else:
            suffix = f":{pass_id}"
            keys_to_del = [k for k in _pin_ip_locks if k.endswith(suffix)]
            for k in keys_to_del:
                _pin_ip_locks.pop(k, None)
            hist_keys_to_del = [k for k in _pin_ip_failed_history if k.endswith(suffix)]
            for k in hist_keys_to_del:
                _pin_ip_failed_history.pop(k, None)


# ----------------------------------------------------------------------
# 4. 全局口令碰撞防爆破限制器 (IP Login Brute-Force Limiter)
# 单 IP 1 分钟内口令错误达到 10 次 -> 锁定该 IP 5 分钟
# ----------------------------------------------------------------------
_LOGIN_ATTEMPT_WINDOW_SECONDS = 60.0  # 1 minute
_LOGIN_MAX_FAILED_ATTEMPTS = 10  # max 10 failed attempts per IP
_LOGIN_LOCK_SECONDS = 300.0  # 5 minutes lock
_LOGIN_MAX_TRACKED_IPS = 8192

_login_failed_history: OrderedDict[str, list[float]] = OrderedDict()  # ip -> timestamps
_login_failed_creds: OrderedDict[str, dict[str, float]] = OrderedDict()  # ip -> {凭据指纹: 计数时刻}
_login_ip_locks: OrderedDict[str, float] = OrderedDict()  # ip -> locked_until
_login_mutex = threading.RLock()
_last_login_prune_time: float = 0.0


def is_ip_login_locked(ip: str) -> bool:
    if not ip:
        return False
    now = time.time()
    with _login_mutex:
        locked_until = _login_ip_locks.get(ip, 0.0)
        if locked_until > now:
            return True
        elif locked_until > 0.0:
            del _login_ip_locks[ip]
            _login_failed_history.pop(ip, None)
            _login_failed_creds.pop(ip, None)
        return False


def _prune_stale_login_tracking(now: float) -> None:
    """清理已过窗口的冷 IP 历史与过期锁，防止长时间运行下字典无界增长。
    调用者需持有 `_login_mutex`。
    """
    # 0. 清理已到期的 IP 锁
    stale_locks = [k for k, locked_until in _login_ip_locks.items() if locked_until <= now]
    for k in stale_locks:
        _login_ip_locks.pop(k, None)

    cutoff = now - _LOGIN_ATTEMPT_WINDOW_SECONDS
    stale_ips = [k for k, h in _login_failed_history.items() if not h or h[-1] <= cutoff]
    for k in stale_ips:
        _login_failed_history.pop(k, None)

    stale_cred_ips = [k for k, c in _login_failed_creds.items() if not c or max(c.values(), default=0.0) <= cutoff]
    for k in stale_cred_ips:
        _login_failed_creds.pop(k, None)


def record_ip_login_failure_and_check_lock(ip: str, credential: str = "") -> bool:
    """Records an invalid secret login attempt. Returns True if IP is now locked.

    同一个错误凭据在计数窗口内只计一次：改口令后旧 Cookie 会随每个请求重放，逐次计数会把馆长
    自己锁在门外；爆破要换不同的值，照常逐个计数。
    """
    global _last_login_prune_time
    if not ip:
        return False
    now = time.time()
    with _login_mutex:
        if (len(_login_failed_history) > 100 or len(_login_failed_creds) > 100 or len(_login_ip_locks) > 100) and (
            now - _last_login_prune_time > 10.0
        ):
            _last_login_prune_time = now
            _prune_stale_login_tracking(now)

        locked_until = _login_ip_locks.get(ip, 0.0)
        if locked_until > now:
            return True
        if locked_until > 0.0:
            _login_ip_locks.pop(ip, None)

        cutoff = now - _LOGIN_ATTEMPT_WINDOW_SECONDS
        if credential:
            fp = hashlib.sha256(credential.encode("utf-8", errors="surrogatepass")).hexdigest()[:16]
            prev_creds = _login_failed_creds.pop(ip, {})
            seen = {k: t for k, t in prev_creds.items() if t > cutoff}
            is_duplicate = fp in seen
            if not is_duplicate:
                seen[fp] = now
            while len(_login_failed_creds) >= _LOGIN_MAX_TRACKED_IPS:
                _login_failed_creds.popitem(last=False)
            _login_failed_creds[ip] = seen
            if is_duplicate:
                return False

        history = _login_failed_history.pop(ip, [])
        history = [t for t in history if t > cutoff]
        history.append(now)
        while len(_login_failed_history) >= _LOGIN_MAX_TRACKED_IPS:
            _login_failed_history.popitem(last=False)
        _login_failed_history[ip] = history

        if len(history) >= _LOGIN_MAX_FAILED_ATTEMPTS:
            _login_ip_locks.pop(ip, None)
            while len(_login_ip_locks) >= _LOGIN_MAX_TRACKED_IPS:
                _login_ip_locks.popitem(last=False)
            _login_ip_locks[ip] = now + _LOGIN_LOCK_SECONDS
            return True
        return False


def clear_ip_login_failures(ip: str) -> None:
    """清理特定 IP 的失败尝试记录与锁定状态。

    注意：生产环境下登录成功一律不清零失败计数（防止利用有效凭据清零后无限猜测），
    本函数仅保留给单测隔离 (For test isolation) 与显式管理运维场景使用。
    """
    if not ip:
        return
    with _login_mutex:
        _login_ip_locks.pop(ip, None)
        _login_failed_history.pop(ip, None)
        _login_failed_creds.pop(ip, None)
