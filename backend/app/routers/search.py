"""Visual image similarity search and dialogue search router."""

from __future__ import annotations

import asyncio
import threading
import time
from collections import OrderedDict
from collections.abc import Generator
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile

from ..abuse import RequestBodyTimeoutError, RequestBodyTooLargeError, _TokenBucket
from ..auth import (
    can_read,
    get_client_ip,
    get_current_user_id,
    is_curator,
    is_machine,
    normalize_rate_limit_ip,
    require_curator,
)
from ..db import (
    STORY_CONTEXT_MAX_LINES,
    dialogue_vector_status,
    get_story_context,
    rebuild_dialogue_vectors,
    search_dialogues,
    search_dialogues_semantic,
)
from ..imsearch import (
    MAX_SEARCH_IMAGE_SIZE,
    check_imsearch_status,
    is_valid_search_image,
    search_imsearch,
    try_acquire_image_search_slot,
)
from ..models import (
    DialogueSearchResponse,
    DialogueVectorsResponse,
    DialogueVectorStatusResponse,
    ImageSearchItem,
    ImageSearchStatusResponse,
    SemanticDialogueResponse,
    StoryContextResponse,
)
from ..ocr.search_limits import dialogue_search_slot
from .common import _require_meta, store

router = APIRouter(tags=["search"])

_IMAGE_RATE_LOCK = threading.Lock()
_IMAGE_RATE_BUCKETS: OrderedDict[str, _TokenBucket] = OrderedDict()
_IMAGE_RATE_MAX_BUCKETS = 4096
_IMAGE_RATE_IDLE_SECONDS = 300.0
_IMAGE_RATE_CAPACITY = 6.0
_IMAGE_RATE_REFILL_PER_SEC = 0.5  # 30 次/分钟稳态，突发 6 次


def reset_image_search_limits() -> None:
    """Clear in-memory image search per-IP rate buckets (for test isolation)."""
    with _IMAGE_RATE_LOCK:
        _IMAGE_RATE_BUCKETS.clear()


@contextmanager
def _image_search_slot(request: Request) -> Generator[None]:
    """非阻塞并发闸门（≤2）与按 IP 令牌桶限频，防止 AVIF 解码与搜图并发击穿内存/CPU。"""
    with try_acquire_image_search_slot() as acquired:
        if not acquired:
            raise HTTPException(
                status_code=429,
                detail="以图搜图服务繁忙，请稍后重试",
                headers={"Retry-After": "2"},
            )
        client_ip = normalize_rate_limit_ip(get_client_ip(request))
        with _IMAGE_RATE_LOCK:
            now = time.monotonic()
            while (
                _IMAGE_RATE_BUCKETS
                and now - next(iter(_IMAGE_RATE_BUCKETS.values())).last_time > _IMAGE_RATE_IDLE_SECONDS
            ):
                _IMAGE_RATE_BUCKETS.popitem(last=False)
            bucket = _IMAGE_RATE_BUCKETS.get(client_ip)
            if bucket is None:
                if len(_IMAGE_RATE_BUCKETS) >= _IMAGE_RATE_MAX_BUCKETS:
                    _IMAGE_RATE_BUCKETS.popitem(last=False)
                bucket = _IMAGE_RATE_BUCKETS[client_ip] = _TokenBucket(
                    _IMAGE_RATE_CAPACITY,
                    _IMAGE_RATE_REFILL_PER_SEC,
                )
            _IMAGE_RATE_BUCKETS.move_to_end(client_ip)
            if not bucket.consume():
                raise HTTPException(
                    status_code=429,
                    detail="以图搜图频率过高，请稍后重试",
                    headers={"Retry-After": "2"},
                )
        yield


@router.get("/api/search/image/status", response_model=ImageSearchStatusResponse)
def image_search_status() -> ImageSearchStatusResponse:
    """Check availability of the imsearch sidecar container."""
    status = check_imsearch_status()
    return ImageSearchStatusResponse(**status)


async def _extract_and_read_search_image(request: Request, direct_file: UploadFile | None = None) -> bytes:
    """Read bounded image bytes from an explicit UploadFile (unit tests) or bounded multipart form."""
    if direct_file is not None:
        return await direct_file.read(MAX_SEARCH_IMAGE_SIZE + 1)

    try:
        form = await request.form(max_files=1, max_fields=2)
    except HTTPException, RequestBodyTooLargeError, RequestBodyTimeoutError:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail="无效的表单上传请求或字段数量超限") from exc
    try:
        uploaded = form.get("file")
        if uploaded is None or isinstance(uploaded, str) or not hasattr(uploaded, "read"):
            raise HTTPException(status_code=400, detail="请通过 file 字段上传图片文件")
        return await uploaded.read(MAX_SEARCH_IMAGE_SIZE + 1)
    finally:
        await form.close()


async def image_search(request: Request, file: UploadFile | None = None) -> list[ImageSearchItem]:
    """Perform visual search by uploading a screenshot or cropped image."""
    try:
        if not check_imsearch_status()["available"]:
            raise HTTPException(status_code=503, detail="以图搜图服务未启动或暂时不可用")

        with _image_search_slot(request):
            content = await _extract_and_read_search_image(request, file)
            if len(content) > MAX_SEARCH_IMAGE_SIZE:
                raise HTTPException(status_code=413, detail="上传图片体积超过 15MB 限制")
            if not content:
                raise HTTPException(status_code=400, detail="上传图片不能为空")
            if not is_valid_search_image(content):
                raise HTTPException(
                    status_code=400, detail="不支持的图片格式，请上传 JPG、PNG、WebP、AVIF、GIF 或 BMP 图片"
                )

            try:
                results = await asyncio.to_thread(search_imsearch, content)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        filtered: list[ImageSearchItem] = []
        is_cur = is_curator(request)
        for r in results:
            cover_meta = store.load_cover_meta(r.source, r.source_id)
            if cover_meta is not None and (is_cur or not cover_meta[0]):
                filtered.append(r)
        return filtered
    finally:
        if file is not None:
            await file.close()


@router.post("/api/search/image", response_model=list[ImageSearchItem])
async def image_search_endpoint(request: Request) -> list[ImageSearchItem]:
    """HTTP multipart visual search endpoint gating form parsing behind availability and concurrency/IP slots."""
    return await image_search(request)


@router.get("/api/search/dialogue", response_model=DialogueSearchResponse)
def search_dialogue_endpoint(
    request: Request,
    q: str = Query(default="", max_length=200, description="搜索对白台词关键词"),
    source: str | None = Query(default=None, description="来源过滤 (jm, picacg, local)"),
    limit: int = Query(default=20, ge=1, le=100, description="返回结果上限"),
) -> DialogueSearchResponse:
    """基于 SQLite FTS5 对白全文检索漫画，支持简繁双向互通归一化与气泡坐标投影。

    排序带本人视角（收藏/读过的排前面），所以这里必须把 user_id 传下去；访客与馆长的差别只影响
    顺序，命中页集合与 `bubble_count` 不受身份影响（`hidden_from_guest` 的可见性过滤除外）。
    正因为这份响应等于一次阅读偏好投影，它不可被共享缓存复用——缓存头由
    `AuthAndSecurityMiddleware` 统一给所有已过鉴权的 `/api` 响应补 `no-store`。
    """
    if not can_read(request):
        raise HTTPException(status_code=401, detail="未授权访问，需要提供有效的通行口令")
    is_guest_user = not is_curator(request)
    limit_val = limit if isinstance(limit, int) else 20
    source_val = source.strip() if isinstance(source, str) and source.strip() else None
    q_val = q if isinstance(q, str) else ""
    with dialogue_search_slot(request):
        results = search_dialogues(
            query=q_val,
            source=source_val,
            limit=limit_val,
            is_guest=is_guest_user,
            user_id=get_current_user_id(request),
        )
    return DialogueSearchResponse(results=results, total=len(results))


@router.get("/api/search/dialogue-semantic", response_model=SemanticDialogueResponse)
def search_dialogue_semantic_endpoint(
    request: Request,
    q: str = Query(default="", max_length=200, description="想要的那句「意思」，不必与原文同字面"),
    source: str | None = Query(default=None, description="来源过滤 (jm, picacg, local)"),
    limit: int = Query(default=20, ge=1, le=100, description="返回结果上限"),
) -> SemanticDialogueResponse:
    """按意思找台词：字面完全不通（「告白」↔「我喜欢你」）时的第二条腿。

    这是**独立出口**，不并进 `/api/search/dialogue`：那条的排序里掺了本人视角（收藏、读过），
    且 `rank_score` 是池内归一，两者混进一次返回会让前端与 agent 分不清"这句像"还是"这本你熟"。
    需要字面命中就用那个，需要换句话也说得出就用这个。

    空结果必须能分辨原因，所以响应带 `available`/`reason`：
    `encoder_unavailable` = 这台机器没放语义模型（关键词检索不受影响）、
    `vectors_missing` / `dim_mismatch` = 向量库落后或换过模型，需要调一次重建接口、
    `query_too_short` = 问题不足 2 个字（语义腿是好的）。
    """
    if not can_read(request):
        raise HTTPException(status_code=401, detail="未授权访问，需要提供有效的通行口令")
    with dialogue_search_slot(request, semantic=True):
        out = search_dialogues_semantic(
            query=q if isinstance(q, str) else "",
            source=source.strip() if isinstance(source, str) and source.strip() else None,
            limit=limit if isinstance(limit, int) else 20,
            is_guest=not is_curator(request),
            user_id=get_current_user_id(request),
        )
    return SemanticDialogueResponse(total=len(out["results"]), **out)


@router.post(
    "/api/search/dialogue-vectors/rebuild",
    response_model=DialogueVectorsResponse,
    dependencies=[Depends(require_curator)],
)
def rebuild_dialogue_vectors_endpoint(request: Request) -> DialogueVectorsResponse:
    """全库重编台词向量（整库在 CPU 上要跑几十秒）。只对馆长开放：机器密钥的这个 POST 在全站中间件就被 403 挡下。

    日常不需要手动调：本机台词索引同步每处理一本就顺手重编那一本。要跑它的只有两种情况——
    第一次装模型，以及换了模型（维度对不上，`reason` 会报 `dim_mismatch`）。
    """
    require_curator(request)
    status = rebuild_dialogue_vectors()
    return DialogueVectorsResponse(**status)


@router.get(
    "/api/search/dialogue-vectors/status",
    response_model=DialogueVectorStatusResponse,
    dependencies=[Depends(require_curator)],
)
def dialogue_vectors_status_endpoint(request: Request) -> DialogueVectorStatusResponse:
    """馆长查看全库待建及失败状态；机器和访客不能推断隐藏书库数量。"""
    require_curator(request)
    with dialogue_search_slot(request, semantic=True):
        return DialogueVectorStatusResponse(**dialogue_vector_status())


@router.get("/api/search/dialogue-context", response_model=StoryContextResponse)
def dialogue_context_endpoint(
    request: Request,
    source: str = Query(..., max_length=40, description="来源 (jm, picacg, local)"),
    source_id: str = Query(..., max_length=80, description="本子在本机的稳定 ID"),
    page_start: int = Query(1, ge=1, description="起始页（全书拍平后的全局页号，1 起）"),
    page_end: int = Query(..., ge=1, description="结束页（含）。跨度由 db 层夹到 200 页"),
    budget_lines: int = Query(120, ge=1, le=STORY_CONTEXT_MAX_LINES, description="台词行预算，撞顶回报 truncated"),
) -> StoryContextResponse:
    """按页码区间导出原始台词流：不做关键词过滤、不带高亮态，按 (页号, 阅读顺序) 剧情原序返回。

    与 `/api/search/dialogue` 是同一份索引的两个出口，那个给人看（要 bm25 排序、要 `<mark>`、
    要压成 20 页），这个给取料用（要连续切片与原始 text）。因此只对馆长和 Machine Token 开放：
    一次能批量拉走整本对白，不该出现在访客态。机器密钥与访客一样看不到隐藏本（与它在其他接口上的
    口径一致）；只有馆长能取隐藏本。书不存在或对调用者不可见一律 404。
    """
    if not (is_curator(request) or is_machine(request)):
        require_curator(request)
    meta = _require_meta(source, source_id, request)

    ctx = get_story_context(source, source_id, page_start, page_end, budget_lines=budget_lines)
    return StoryContextResponse(source=source, source_id=source_id, title=meta.title, **ctx)
