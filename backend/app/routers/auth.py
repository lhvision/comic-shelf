"""Authentication, guest pass claiming, session cookies, and curator pass administration router."""

from __future__ import annotations

import time
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..abuse import (
    clear_pin_failures,
    is_ip_login_locked,
    is_pin_locked,
    record_ip_login_failure_and_check_lock,
    record_pin_failure_and_check_lock,
)
from ..auth import (
    check_cookie_csrf,
    clear_auth_cookie,
    clear_device_cookie,
    extract_device_token,
    extract_token,
    get_client_ip,
    is_auth_required,
    is_request_secure,
    normalize_rate_limit_ip,
    require_curator,
    resolve_request_auth,
    safe_compare_digest,
    set_auth_cookie,
    set_device_cookie,
)
from ..config import AUTH_SECRET, COOKIE_NAME, DEVICE_COOKIE_NAME
from ..db import (
    claim_guest_pass,
    create_curator_session,
    create_direct_pass,
    create_guest_pass,
    delete_all_curator_sessions,
    delete_curator_session,
    delete_direct_passes_for_comic,
    delete_guest_device,
    delete_guest_pass,
    get_device_by_token,
    get_direct_pass,
    get_guest_pass_by_token,
    list_guest_passes,
    register_guest_device,
    touch_device_active,
    update_guest_pass,
    verify_and_touch_curator_session,
    verify_guest_pass_pin,
)
from ..models import (
    AuthStatusResponse,
    ClaimGuestPassRequest,
    CreateGuestPassRequest,
    DirectPassCreateRequest,
    DirectPassResponse,
    GuestPassItem,
    LoginRequest,
    LoginResponse,
    UpdateGuestPassRequest,
)
from .common import store

router = APIRouter(tags=["auth"])


def _calc_pass_cookie_ttl(pass_item: dict[str, Any]) -> int:
    """Calculates bounded cookie TTL aligned with pass expiration (defaulting to 30 days)."""
    expires_at = pass_item.get("expires_at")
    if not expires_at:
        return 2592000
    now = int(time.time())
    return min(2592000, max(60, int(expires_at - now)))


@router.get("/api/auth/status", response_model=AuthStatusResponse)
def auth_status(request: Request, response: Response) -> AuthStatusResponse:
    """Returns the current authentication and permission status of the calling client."""
    response.headers["Cache-Control"] = "no-store"
    auth_req = is_auth_required()
    user_id, username, role = resolve_request_auth(request)
    if user_id.startswith("direct:"):
        parts = user_id.split(":", 2)
        has_parts = len(parts) == 3 and bool(parts[1]) and bool(parts[2])
        cover_meta = store.load_cover_meta(parts[1], parts[2]) if has_parts else None
        if cover_meta is None or cover_meta[0]:
            if has_parts:
                delete_direct_passes_for_comic(parts[1], parts[2])
            user_id, username, role = "default", "", "unauthorized"
    curator = role == "admin"
    guest = role == "guest"
    authed = curator or guest
    token = extract_token(request)
    is_sec = is_request_secure(request)
    if authed and hasattr(request.state, "new_device_token"):
        set_device_cookie(response, request.state.new_device_token, secure=is_sec)

    # Clear stale invalid cookies on unlocked status checks so browsers drop expired/revoked tokens cleanly
    if not authed:
        if request.cookies.get(COOKIE_NAME):
            clear_auth_cookie(response, secure=is_sec)
        if request.cookies.get(DEVICE_COOKIE_NAME):
            clear_device_cookie(response, secure=is_sec)

    requires_claim = False
    requires_pin = False
    p_item = None
    if not authed and token:
        p_item = get_guest_pass_by_token(token)
        if p_item and p_item["is_active"] and not p_item["is_expired"]:
            if not p_item["is_claimed"]:
                requires_claim = True
            else:
                requires_pin = True

    return AuthStatusResponse(
        auth_required=auth_req,
        authenticated=authed,
        can_write=curator,
        role=role if authed else "unauthorized",
        username=username if authed else (p_item["username"] if p_item and (requires_claim or requires_pin) else ""),
        user_id=user_id if authed else (f"guest:{p_item['id']}" if p_item and (requires_claim or requires_pin) else ""),
        is_claimed=not requires_claim,
        requires_pin=requires_pin,
        requires_claim=requires_claim,
    )


@router.post("/api/auth/login", response_model=LoginResponse)
def auth_login(req: LoginRequest, request: Request, response: Response) -> LoginResponse:
    """Authenticates curator secret or guest pass token with PIN and device binding."""
    response.headers["Cache-Control"] = "no-store"
    if not is_auth_required():
        return LoginResponse(ok=True, token="", role="admin", username="馆长", user_id="curator")

    ip = get_client_ip(request)
    rate_ip = normalize_rate_limit_ip(ip)
    if is_ip_login_locked(rate_ip):
        raise HTTPException(status_code=429, detail="口令尝试过于频繁，该网络地址已临时锁定 5 分钟，请稍后再试")
    # 登录成功一律不清零失败计数，只等 60 秒窗口自然过期：否则手握直达票据或访客证的人每试 9 次
    # 就用自己那张票登录一次把计数清掉，对馆长口令可以无限试下去

    is_sec = is_request_secure(request)
    secret = req.secret.strip()
    try:
        for field in (secret, req.pin, req.username):
            if field:
                field.encode("utf-8")
    except UnicodeEncodeError:
        locked = record_ip_login_failure_and_check_lock(rate_ip, secret)
        if locked:
            raise HTTPException(
                status_code=429, detail="口令尝试过于频繁，该网络地址已临时锁定 5 分钟，请稍后再试"
            ) from None
        raise HTTPException(status_code=401, detail="口令无效，请核对后重试") from None
    if secret.startswith("cs_curator_") and verify_and_touch_curator_session(secret):
        set_auth_cookie(response, secret, secure=is_sec)
        clear_device_cookie(response, secure=is_sec)
        return LoginResponse(ok=True, token="", role="admin", username="馆长", user_id="curator")

    if AUTH_SECRET and safe_compare_digest(secret, AUTH_SECRET):
        ua = request.headers.get("user-agent", "")[:250]
        session_token = create_curator_session(client_ip=ip, user_agent=ua)
        set_auth_cookie(response, session_token, secure=is_sec)
        clear_device_cookie(response, secure=is_sec)  # Clean up any lingering guest device session
        return LoginResponse(ok=True, token="", role="admin", username="馆长", user_id="curator")

    dp = get_direct_pass(secret)
    if dp is not None:
        cover_meta = store.load_cover_meta(dp["source"], dp["source_id"])
        if cover_meta is None:
            raise HTTPException(status_code=404, detail="直达画集不存在或已被移除")
        if cover_meta[0]:
            raise HTTPException(status_code=403, detail="全局隐藏作品禁止通过单本直达链接访问")
        set_auth_cookie(response, dp["token"], secure=is_sec, max_age=dp.get("expires_in", 7200))
        clear_device_cookie(response, secure=is_sec)
        return LoginResponse(
            ok=True,
            token="",
            role="guest",
            username="临时单本读者",
            user_id=f"direct:{dp['source']}:{dp['source_id']}",
            is_claimed=True,
        )

    pass_item = get_guest_pass_by_token(secret)
    if pass_item is not None:
        if not pass_item["is_active"]:
            record_ip_login_failure_and_check_lock(rate_ip, secret)
            raise HTTPException(status_code=401, detail="该访客通行证已被停用")
        if pass_item["is_expired"]:
            record_ip_login_failure_and_check_lock(rate_ip, secret)
            raise HTTPException(status_code=401, detail="通行证已过期，请联系馆长续期")

        ua = request.headers.get("user-agent", "")

        # Case A: Unclaimed pass -> requires setting PIN
        if not pass_item["is_claimed"]:
            if not req.pin or not req.pin.strip():
                clear_auth_cookie(response, secure=is_sec)
                clear_device_cookie(response, secure=is_sec)
                return LoginResponse(
                    ok=False,
                    token=pass_item["token"],
                    role="guest",
                    username=pass_item["username"],
                    user_id=f"guest:{pass_item['id']}",
                    is_claimed=False,
                    requires_claim=True,
                )
            try:
                claimed = claim_guest_pass(pass_item["id"], req.pin, req.username)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))

            try:
                dev = register_guest_device(claimed["id"], user_agent=ua, ip=ip)
            except ValueError as exc:
                msg = str(exc)
                if "频繁" in msg or "安全保护锁定" in msg:
                    raise HTTPException(status_code=429, detail=msg)
                raise HTTPException(status_code=400, detail=msg)

            set_auth_cookie(response, claimed["token"], secure=is_sec, max_age=_calc_pass_cookie_ttl(claimed))
            set_device_cookie(response, dev["device_token"], secure=is_sec)
            return LoginResponse(
                ok=True,
                token=claimed["token"],
                role="guest",
                username=claimed["username"],
                user_id=f"guest:{claimed['id']}",
                device_token=dev["device_token"],
                is_claimed=True,
            )

        # Case B: Claimed pass -> check device token or require PIN
        dev = None
        existing_dev_token = extract_device_token(request)
        if existing_dev_token:
            existing_dev = get_device_by_token(existing_dev_token)
            if existing_dev and existing_dev.get("pass_id") == pass_item["id"]:
                dev = existing_dev
                touch_device_active(dev["id"], ip)

        if dev is not None:
            set_auth_cookie(response, pass_item["token"], secure=is_sec, max_age=_calc_pass_cookie_ttl(pass_item))
            set_device_cookie(response, dev["device_token"], secure=is_sec)
            return LoginResponse(
                ok=True,
                token=pass_item["token"],
                role="guest",
                username=pass_item["username"],
                user_id=f"guest:{pass_item['id']}",
                device_token=dev["device_token"],
                is_claimed=True,
            )

        if not req.pin or not req.pin.strip():
            clear_auth_cookie(response, secure=is_sec)
            clear_device_cookie(response, secure=is_sec)
            return LoginResponse(
                ok=False,
                token=pass_item["token"],
                role="guest",
                username=pass_item["username"],
                user_id=f"guest:{pass_item['id']}",
                is_claimed=True,
                requires_pin=True,
            )

        locked, lock_reason = is_pin_locked(pass_item["id"], rate_ip)
        if locked:
            raise HTTPException(status_code=429, detail=lock_reason)

        if not verify_guest_pass_pin(pass_item["id"], req.pin.strip()):
            is_now_locked, failure_reason = record_pin_failure_and_check_lock(pass_item["id"], rate_ip)
            if is_now_locked:
                raise HTTPException(status_code=429, detail=failure_reason)
            raise HTTPException(status_code=401, detail="PIN 码错误，请重新输入")

        clear_pin_failures(pass_item["id"], rate_ip)

        try:
            dev = register_guest_device(pass_item["id"], user_agent=ua, ip=ip)
        except ValueError as exc:
            msg = str(exc)
            if "频繁" in msg or "安全保护锁定" in msg:
                raise HTTPException(status_code=429, detail=msg)
            raise HTTPException(status_code=400, detail=msg)

        set_auth_cookie(response, pass_item["token"], secure=is_sec, max_age=_calc_pass_cookie_ttl(pass_item))
        set_device_cookie(response, dev["device_token"], secure=is_sec)
        return LoginResponse(
            ok=True,
            token=pass_item["token"],
            role="guest",
            username=pass_item["username"],
            user_id=f"guest:{pass_item['id']}",
            device_token=dev["device_token"],
            is_claimed=True,
        )

    if record_ip_login_failure_and_check_lock(rate_ip, secret):
        raise HTTPException(status_code=429, detail="口令尝试过于频繁，该网络地址已临时锁定 5 分钟，请稍后再试")
    raise HTTPException(status_code=401, detail="通行口令错误，请重试")


@router.post("/api/auth/claim", response_model=LoginResponse)
def auth_claim(req: ClaimGuestPassRequest, request: Request, response: Response) -> LoginResponse:
    """Claims an initial unactivated guest pass by establishing user PIN and alias."""
    return auth_login(LoginRequest(secret=req.token, pin=req.pin, username=req.username), request, response)


@router.post("/api/auth/logout")
def auth_logout(request: Request, response: Response, all: bool = False) -> dict[str, bool]:
    """Clears client session cookies and revokes active device session token."""
    response.headers["Cache-Control"] = "no-store"
    check_cookie_csrf(request, force_write=True)
    all_devices = all or request.query_params.get("all") in ("1", "true") or request.headers.get("x-logout-all") == "1"
    if all_devices:
        _uid, _name, role = resolve_request_auth(request)
        if (
            role != "admin"
            and is_auth_required()
            and is_ip_login_locked(normalize_rate_limit_ip(get_client_ip(request)))
        ):
            raise HTTPException(
                status_code=429,
                detail="口令尝试过于频繁，该网络地址已临时锁定 5 分钟，请稍后再试",
                headers={"Retry-After": "300"},
            )
        require_curator(request)
        delete_all_curator_sessions()
    else:
        token = extract_token(request)
        if token and token.startswith("cs_curator_"):
            delete_curator_session(token)
    dev_token = extract_device_token(request)
    if dev_token:
        dev = get_device_by_token(dev_token)
        if dev:
            delete_guest_device(dev["id"])
    is_sec = is_request_secure(request)
    clear_auth_cookie(response, secure=is_sec)
    clear_device_cookie(response, secure=is_sec)
    response.headers["Clear-Site-Data"] = '"cache"'
    return {"ok": True}


# ----------------------------------------------------------------------
# 馆长访客通行证管理（Curator Passes Management）
# ----------------------------------------------------------------------


@router.get("/api/curator/passes", response_model=list[GuestPassItem], dependencies=[Depends(require_curator)])
def curator_list_passes(request: Request) -> list[GuestPassItem]:
    """Lists all active and expired guest passes for curator management."""
    require_curator(request)
    return [GuestPassItem(**p) for p in list_guest_passes()]


@router.post("/api/curator/passes", response_model=GuestPassItem, dependencies=[Depends(require_curator)])
def curator_create_pass(req: CreateGuestPassRequest, request: Request) -> GuestPassItem:
    """Creates a new guest pass with customizable token and device quota."""
    require_curator(request)
    try:
        p = create_guest_pass(
            username=req.username,
            expires_days=req.expires_days,
            custom_token=req.custom_token,
            pin=req.pin,
            max_devices=req.max_devices,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return GuestPassItem(**p)


@router.patch("/api/curator/passes/{pass_id}", response_model=GuestPassItem, dependencies=[Depends(require_curator)])
def curator_update_pass(pass_id: int, req: UpdateGuestPassRequest, request: Request) -> GuestPassItem:
    """Updates metadata, status, PIN or expiration of an existing guest pass."""
    require_curator(request)
    try:
        p = update_guest_pass(
            pass_id=pass_id,
            username=req.username,
            is_active=req.is_active,
            extend_days=req.extend_days,
            reset_token=req.reset_token,
            reset_pin=req.reset_pin,
            custom_pin=req.custom_pin,
            expires_days=req.expires_days,
            max_devices=req.max_devices,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if p is None:
        raise HTTPException(status_code=404, detail="未找到该访客通行证")
    if req.reset_pin or req.custom_pin:
        clear_pin_failures(pass_id)
    return GuestPassItem(**p)


@router.delete("/api/curator/passes/{pass_id}", dependencies=[Depends(require_curator)])
def curator_delete_pass(pass_id: int, request: Request) -> dict[str, bool]:
    """Permanently revokes and deletes a guest pass and all its associated device tokens."""
    require_curator(request)
    ok = delete_guest_pass(pass_id)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该访客通行证")
    return {"ok": True}


@router.delete("/api/curator/passes/{pass_id}/devices/{device_id}", dependencies=[Depends(require_curator)])
def curator_delete_pass_device(pass_id: int, device_id: int, request: Request) -> dict[str, bool]:
    """Forcefully disconnects and evicts a specific device under a guest pass."""
    require_curator(request)
    ok = delete_guest_device(device_id, pass_id=pass_id)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该设备或已被移除")
    return {"ok": True}


@router.post("/api/auth/direct-pass", response_model=DirectPassResponse, dependencies=[Depends(require_curator)])
def create_direct_pass_api(req: DirectPassCreateRequest, request: Request) -> DirectPassResponse:
    """Issues a sandboxed temporary direct pass for a single comic (Single-Book Sandbox)."""
    require_curator(request)
    meta = store.load_meta(req.source, req.source_id)
    if meta is None:
        raise HTTPException(status_code=404, detail=f"指定作品不存在: {req.source}/{req.source_id}")
    if meta.hidden_from_guest:
        raise HTTPException(status_code=403, detail="全局隐藏作品禁止签发单本直达链接")
    safe_page = min(max(1, req.page_index), max(1, meta.page_count))
    result = create_direct_pass(
        source=meta.source,
        source_id=meta.source_id,
        page_index=safe_page,
        ttl_seconds=req.ttl_seconds,
    )
    safe_src = quote(meta.source, safe="")
    safe_sid = quote(meta.source_id, safe="")
    direct_url = f"/comic/{safe_src}/{safe_sid}/read/{safe_page}?temp_token={result['token']}"
    return DirectPassResponse(
        token=result["token"],
        source=result["source"],
        source_id=result["source_id"],
        page_index=result["page_index"],
        expires_at=result["expires_at"],
        expires_in=result["expires_in"],
        direct_url=direct_url,
    )
