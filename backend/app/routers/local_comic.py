"""Local comic creation, server directory import, file uploads, page appending and replacement router."""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from pathlib import Path

import anyio
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile

from ..auth import is_machine, require_curator, require_curator_or_local_machine
from ..config import TMP_DIR
from ..db import sync_comic_dialogues
from ..events import broadcast_event
from ..models import (
    ComicAppendRequest,
    ComicMeta,
    CompactComicDetail,
    CreateFromStagedPdfRequest,
    LocalComicCreateRequest,
    LocalPathImportRequest,
    PdfInspectResponse,
    ReplacePathRequest,
)
from ..storage.pdf import is_pdf_file
from .common import _detail_for_reader, _require_known_source, _require_meta, store

router = APIRouter(tags=["local_comic"])

MAX_UPLOAD_PAGE_SIZE = 50 * 1024 * 1024  # 50MB per single page
MAX_BATCH_UPLOAD_SIZE = 256 * 1024 * 1024  # 256MB cumulative per batch upload/replace request
MAX_PDF_UPLOAD_SIZE = 1024 * 1024 * 1024  # 1GB per PDF upload


async def _read_uploaded_files(files: list[UploadFile]) -> list[tuple[str, bytes]]:
    """Reads uploaded files asynchronously with per-file and 256MB cumulative batch bounds."""
    file_tuples: list[tuple[str, bytes]] = []
    total_bytes = 0
    try:
        for f in files:
            is_pdf = (f.filename or "").lower().endswith(".pdf")
            max_size = MAX_PDF_UPLOAD_SIZE if is_pdf else MAX_UPLOAD_PAGE_SIZE
            read_cap = min(max_size, max(0, MAX_BATCH_UPLOAD_SIZE - total_bytes)) + 1
            content = await f.read(read_cap)
            if not content:
                continue
            if len(content) > max_size:
                limit_str = "1GB" if is_pdf else "50MB"
                raise HTTPException(
                    status_code=413,
                    detail=f"文件过大（超过 {limit_str}）：{f.filename or 'upload'}",
                )
            total_bytes += len(content)
            if total_bytes > MAX_BATCH_UPLOAD_SIZE:
                raise HTTPException(
                    status_code=413,
                    detail="单批次上传文件总体积超过 256MB 上限，请分批上传",
                )
            file_tuples.append((f.filename or ("upload.pdf" if is_pdf else "page.webp"), content))
        return file_tuples
    finally:
        for f in files:
            await f.close()


def _finish_pages_update(source: str, source_id: str, meta: ComicMeta, request: Request) -> CompactComicDetail:
    """Syncs OCR dialogues, broadcasts library change event, and returns wire-compact ComicDetail."""
    sync_comic_dialogues(source, source_id)
    broadcast_event(
        "library_changed",
        {"action": "update_pages", "source": source, "source_id": source_id, "timestamp": time.time()},
        curator_only=bool(meta.hidden_from_guest),
    )
    return _detail_for_reader(store.compact_detail(meta), request)


@router.post(
    "/api/library/local/create",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator_or_local_machine)],
)
def create_local_comic(req: LocalComicCreateRequest) -> CompactComicDetail:
    """Creates a new empty local comic entry in the library."""
    meta = store.create_local_comic(req)
    broadcast_event(
        "library_changed",
        {"action": "import", "source": "local", "source_id": meta.source_id, "timestamp": time.time()},
        curator_only=bool(meta.hidden_from_guest),
    )
    return store.compact_detail(meta)


@router.post(
    "/api/library/local/import-path",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def import_local_path(req: LocalPathImportRequest) -> CompactComicDetail:
    """Imports an existing server-side image folder or archive into the local library."""
    meta = store.import_local_path(req)
    broadcast_event(
        "library_changed",
        {"action": "import", "source": "local", "source_id": meta.source_id, "timestamp": time.time()},
        curator_only=bool(meta.hidden_from_guest),
    )
    return store.compact_detail(meta)


@router.post(
    "/api/library/local/inspect-pdf",
    response_model=PdfInspectResponse,
    dependencies=[Depends(require_curator)],
)
async def inspect_pdf(
    server_path: str = Form(default=""),
    file: UploadFile | None = File(default=None),
) -> PdfInspectResponse:
    """Inspects a PDF from uploaded file or server path, unpacks pages to staging, and detects chapters."""
    if file and file.filename:
        if not is_pdf_file(file.filename):
            raise HTTPException(status_code=400, detail=f"上传的文件不是有效的 PDF 格式：{file.filename}")
        raw_name = Path(file.filename).name
        safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", raw_name) or "upload.pdf"
        tmp_pdf = TMP_DIR / f".upload_{uuid.uuid4().hex[:12]}_{safe_name}"
        total_read = 0
        try:
            async with await anyio.open_file(tmp_pdf, "wb") as f:
                while chunk := await file.read(1024 * 1024):
                    total_read += len(chunk)
                    if total_read > MAX_PDF_UPLOAD_SIZE:
                        raise HTTPException(status_code=413, detail="PDF 文件体积过大（超过 1GB 上限）。")
                    await f.write(chunk)
            return await asyncio.to_thread(store.inspect_pdf_file, tmp_pdf)
        finally:
            tmp_pdf.unlink(missing_ok=True)
    elif server_path and server_path.strip():
        resolved = store._resolve_and_verify_server_path(server_path.strip(), must_be_dir=False)
        if not resolved.is_file() or not is_pdf_file(resolved):
            raise HTTPException(status_code=400, detail=f"指定的路径不是有效的 PDF 文件：{server_path}")
        return await asyncio.to_thread(store.inspect_pdf_file, resolved)
    else:
        raise HTTPException(status_code=400, detail="请上传 PDF 文件或指定合法的服务器 PDF 路径。")


@router.delete(
    "/api/library/local/staged-pdf/{staging_token}",
    dependencies=[Depends(require_curator)],
)
def delete_staged_pdf(staging_token: str) -> dict[str, bool]:
    """Cancels and purges staged PDF temporary assets."""
    success = store.delete_staged_pdf(staging_token)
    return {"ok": success}


@router.post(
    "/api/library/local/create-from-staged-pdf",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def create_from_staged_pdf(req: CreateFromStagedPdfRequest) -> CompactComicDetail:
    """Creates a local comic from staged PDF pages using confirmed chapters."""
    meta = store.create_from_staged_pdf(req)
    broadcast_event(
        "library_changed",
        {"action": "import", "source": "local", "source_id": meta.source_id, "timestamp": time.time()},
        curator_only=bool(meta.hidden_from_guest),
    )
    return store.compact_detail(meta)


@router.post(
    "/api/library/{source}/{source_id}/upload-pages",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator_or_local_machine)],
)
async def upload_comic_pages(
    source: str,
    source_id: str,
    request: Request,
    chapter_id: str = Query(default="", description="目标章节 id"),
    new_chapter_title: str = Query(default="", description="若创建新章节，传入新章节标题"),
    files: list[UploadFile] = File(...),
) -> CompactComicDetail:
    """Uploads and appends image files to an existing chapter or a newly created chapter."""
    require_curator_or_local_machine(request)
    if is_machine(request) and source != "local":
        raise HTTPException(status_code=403, detail="机器凭证仅限修改本地自建作品（local）的画页")
    await asyncio.to_thread(_require_meta, source, source_id, request)
    file_tuples = await _read_uploaded_files(files)
    meta = await asyncio.to_thread(
        store.append_pages,
        source_id=source_id,
        source=source,
        files=file_tuples,
        target_chapter=chapter_id,
        new_chapter_title=new_chapter_title,
    )
    return _finish_pages_update(source, source_id, meta, request)


@router.post(
    "/api/library/{source}/{source_id}/append",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def append_comic(
    source: str,
    source_id: str,
    req: ComicAppendRequest,
    request: Request,
) -> CompactComicDetail:
    """Appends pages from a server-side directory to an existing or new chapter."""
    require_curator(request)
    _require_known_source(source)
    if not (req.server_path or "").strip():
        raise HTTPException(status_code=400, detail="请提供有效非空的服务器路径（server_path 或 path）")
    meta = store.append_pages(
        source_id=source_id,
        source=source,
        server_path=req.server_path.strip(),
        target_chapter=req.target_chapter,
        new_chapter_title=req.new_chapter_title,
    )
    return _finish_pages_update(source, source_id, meta, request)


@router.post(
    "/api/library/{source}/{source_id}/replace-pages",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator_or_local_machine)],
)
async def replace_comic_pages(
    source: str,
    source_id: str,
    request: Request,
    chapter_id: str = Query(default="", description="目标章节 id（多章节漫画可选）"),
    files: list[UploadFile] = File(...),
) -> CompactComicDetail:
    """Replaces comic or chapter pages with newly uploaded image files, purging prior OCR dialogues upon success."""
    require_curator_or_local_machine(request)
    if is_machine(request) and source != "local":
        raise HTTPException(status_code=403, detail="机器凭证仅限修改本地自建作品（local）的画页")
    await asyncio.to_thread(_require_meta, source, source_id, request)
    file_tuples = await _read_uploaded_files(files)
    meta = await asyncio.to_thread(
        store.replace_pages,
        source=source,
        source_id=source_id,
        files=file_tuples,
        target_chapter=chapter_id,
    )
    return _finish_pages_update(source, source_id, meta, request)


@router.post(
    "/api/library/{source}/{source_id}/replace-path",
    response_model=CompactComicDetail,
    response_model_exclude_none=True,
    dependencies=[Depends(require_curator)],
)
def replace_comic_pages_from_path(
    source: str,
    source_id: str,
    req: ReplacePathRequest,
    request: Request,
) -> CompactComicDetail:
    """Replaces comic or chapter pages with images from a server-side directory, purging prior OCR dialogues upon success."""
    require_curator(request)
    _require_known_source(source)
    if not (req.server_path or "").strip():
        raise HTTPException(status_code=400, detail="请提供有效非空的服务器路径（server_path 或 path）")
    meta = store.replace_pages(
        source=source,
        source_id=source_id,
        server_path=req.server_path.strip(),
        target_chapter=req.target_chapter,
    )
    return _finish_pages_update(source, source_id, meta, request)
