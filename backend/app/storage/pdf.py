"""PDF comic extraction, lossless image stream unpacking, and dual-track chapter detection."""

from __future__ import annotations

import io
import logging
import re
from pathlib import Path
from typing import Any

import pymupdf
from PIL import Image

logger = logging.getLogger(__name__)

# Extensions supported for raw image extraction
EXT_MAP = {
    "jpeg": ".jpg",
    "jpg": ".jpg",
    "png": ".png",
    "webp": ".webp",
    "jpx": ".jpx",
    "jp2": ".jp2",
    "gif": ".gif",
}


MAX_PDF_PAGES = 5000
MAX_PDF_PAGE_IMAGE_BYTES = 50 * 1024 * 1024
MAX_PDF_IMAGE_DIMENSION = 65535
_DEFAULT_MAX_PDF_PIXELS = 89_478_485


class _PdfImageBombError(ValueError):
    """Raised when an embedded PDF image exceeds safe byte or pixel limits."""


def _max_pdf_image_pixels() -> int:
    return int(Image.MAX_IMAGE_PIXELS or _DEFAULT_MAX_PDF_PIXELS)


def _check_pdf_image_dimensions(width: int, height: int) -> None:
    max_pixels = _max_pdf_image_pixels()
    if (
        width <= 0
        or height <= 0
        or width > MAX_PDF_IMAGE_DIMENSION
        or height > MAX_PDF_IMAGE_DIMENSION
        or width * height > max_pixels
    ):
        raise _PdfImageBombError(f"PDF 内嵌图像尺寸超出安全上限 ({width}x{height})")


def _validate_extracted_pdf_image(img_bytes: bytes, width: int = 0, height: int = 0) -> None:
    if len(img_bytes) > MAX_PDF_PAGE_IMAGE_BYTES:
        raise _PdfImageBombError(f"PDF 单页内嵌图像体积超出安全上限 ({len(img_bytes)}B)")
    if width or height:
        _check_pdf_image_dimensions(width, height)
    try:
        with Image.open(io.BytesIO(img_bytes)) as im:
            _check_pdf_image_dimensions(int(im.size[0]), int(im.size[1]))
    except Image.DecompressionBombError as exc:
        raise _PdfImageBombError(f"PDF 内嵌图像触发解压炸弹防护: {exc}") from exc


def is_pdf_file(path_or_name: str | Path) -> bool:
    """Returns True if the path or filename ends with .pdf (case-insensitive)."""
    return str(path_or_name).lower().endswith(".pdf")


def unpack_pdf(pdf_path: Path, output_dir: Path) -> tuple[list[tuple[int, Path, str]], dict[str, Any]]:
    """Unpacks a PDF into raw image files inside output_dir with minimal CPU overhead.

    Uses PyMuPDF's direct stream extraction when a single primary raster image exists,
    falling back to 200 DPI rasterization for vector or composite pages.
    Returns a list of (page_index_1_based, file_path, extension) and PDF metadata.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        doc = pymupdf.open(pdf_path)
    except Exception as exc:
        raise ValueError(f"无法读取或解析 PDF 文件：{exc}") from exc

    with doc:
        if doc.needs_pass:
            raise ValueError(f"PDF 文件已加密（需要密码解密）：{pdf_path.name}")
        total_pages = len(doc)
        if total_pages == 0:
            raise ValueError(f"PDF 文件未包含任何有效页面：{pdf_path.name}")
        if total_pages > MAX_PDF_PAGES:
            raise ValueError(f"PDF 总页数（{total_pages}P）超出安全上限（{MAX_PDF_PAGES}P），请先分割后导入。")

        extracted: list[tuple[int, Path, str]] = []

        # pymupdf.Document 只实现了 __getitem__/__len__（旧式序列迭代协议），没有 __iter__；
        # 显式 iter() 与 enumerate 内部行为一致，同时让类型检查器推导出 Page。
        for idx, page in enumerate(iter(doc), start=1):
            imgs = page.get_images()
            done = False

            if len(imgs) == 1:
                try:
                    img_info = imgs[0]
                    xref = img_info[0]
                    if len(img_info) >= 4 and (img_info[2] or img_info[3]):
                        _check_pdf_image_dimensions(int(img_info[2] or 0), int(img_info[3] or 0))
                    base_img = doc.extract_image(xref)
                    raw_bytes = base_img["image"]
                    _validate_extracted_pdf_image(
                        raw_bytes,
                        int(base_img.get("width") or 0),
                        int(base_img.get("height") or 0),
                    )
                    raw_ext = base_img.get("ext", "jpg").lower()
                    ext = EXT_MAP.get(raw_ext, f".{raw_ext}")
                    dest_file = output_dir / f"{idx:05d}{ext}"
                    dest_file.write_bytes(raw_bytes)
                    extracted.append((idx, dest_file, ext))
                    done = True
                except _PdfImageBombError:
                    raise
                except Exception as exc:
                    logger.warning(
                        "Failed raw extraction for page %d in %s: %s, falling back to render", idx, pdf_path, exc
                    )

            if not done:
                # Fallback: rasterize page to high-quality pixmap (200 DPI, strictly capped at <=3500px per side)
                rect = page.rect
                max_dim_pt = max(rect.width, rect.height)
                scale = 200.0 / 72.0
                if max_dim_pt > 0 and (max_dim_pt * scale) > 3500.0:
                    scale = 3500.0 / max_dim_pt
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale))
                ext = ".png"
                dest_file = output_dir / f"{idx:05d}{ext}"
                pix.save(str(dest_file))
                extracted.append((idx, dest_file, ext))

        doc_meta = doc.metadata or {}
        meta = {
            "title": (doc_meta.get("title") or "").strip() or pdf_path.stem,
            "author": (doc_meta.get("author") or "").strip(),
            "total_pages": total_pages,
            "format": doc_meta.get("format", "PDF"),
        }
    return extracted, meta


def is_blank_or_solid_page(img_bytes: bytes) -> bool:
    """Detects if an extracted page image is a solid blank (near-black or near-white) separator page (>99% uniform)."""
    if not img_bytes or len(img_bytes) > MAX_PDF_PAGE_IMAGE_BYTES:
        return False
    try:
        with Image.open(io.BytesIO(img_bytes)) as im:
            _check_pdf_image_dimensions(int(im.size[0]), int(im.size[1]))
            if im.format == "JPEG":
                im.draft("RGB", (64, 64))
            thumb = im.convert("RGB").resize((32, 32), Image.Resampling.BILINEAR, reducing_gap=3.0)
            # getextrema() 的返回类型按波段数二选一；RGB 恒为每波段一个 (min, max)，isinstance 仅用于收窄联合类型
            extrema = [band for band in thumb.getextrema() if isinstance(band, tuple)]
            is_near_uniform = all((high - low) <= 15 for low, high in extrema)
            is_dark = all(high <= 35 for _, high in extrema)
            is_white = all(low >= 240 for low, _ in extrema)
            return is_near_uniform and (is_dark or is_white)
    except Exception:
        return False


def is_separator_page(doc: pymupdf.Document | None, pno_1_based: int) -> bool:
    """Checks if the 1-based page in doc is an extracted single-image blank/black separator page."""
    if doc is None or pno_1_based < 1 or pno_1_based > len(doc):
        return False
    try:
        page = doc[pno_1_based - 1]
        imgs = page.get_images()
        if len(imgs) == 1:
            img_info = imgs[0]
            if len(img_info) >= 4 and (img_info[2] or img_info[3]):
                _check_pdf_image_dimensions(int(img_info[2] or 0), int(img_info[3] or 0))
            base_img = doc.extract_image(img_info[0])
            return is_blank_or_solid_page(base_img.get("image", b""))
    except Exception:
        pass
    return False


def _extract_chapters_from_toc(
    toc: list[list[Any]], total_pages: int, doc: pymupdf.Document | None = None
) -> list[dict[str, Any]] | None:
    """Parses PDF electronic bookmarks (TOC) into structured chapters."""
    if not toc:
        return None

    valid_entries: list[tuple[str, int]] = []
    for item in toc:
        if len(item) >= 3 and isinstance(item[2], int) and item[2] >= 1:
            title = str(item[1]).strip()
            pno = item[2]
            if title and pno <= total_pages:
                valid_entries.append((title, pno))

    if not valid_entries:
        return None

    valid_entries.sort(key=lambda x: x[1])
    unique_entries: list[tuple[str, int]] = []
    for title, pno in valid_entries:
        if not unique_entries or unique_entries[-1][1] != pno:
            unique_entries.append((title, pno))

    chapters: list[dict[str, Any]] = []
    first_pno = unique_entries[0][1]
    chap_idx = 1

    if first_pno > 1:
        first_count = first_pno - 1
        while first_count > 1 and is_separator_page(doc, first_count):
            logger.info("Trimmed trailing blank separator page at PDF p.%d in prelude/contents", first_count)
            first_count -= 1
        chapters.append(
            {
                "id": "c0",
                "index": chap_idx,
                "title": "卷首 / 目录",
                "start": 1,
                "page_count": first_count,
            }
        )
        chap_idx += 1

    for i, (title, pno) in enumerate(unique_entries):
        next_pno = unique_entries[i + 1][1] if i + 1 < len(unique_entries) else total_pages + 1
        raw_count = next_pno - pno
        while raw_count > 1 and is_separator_page(doc, pno + raw_count - 1):
            logger.info(
                "Trimmed trailing blank separator page at PDF p.%d in chapter %d", pno + raw_count - 1, chap_idx
            )
            raw_count -= 1
        page_count = max(1, raw_count)
        chapters.append(
            {
                "id": f"c{chap_idx}",
                "index": chap_idx,
                "title": title,
                "start": pno,
                "page_count": page_count,
            }
        )
        chap_idx += 1

    return chapters if len(chapters) >= 1 else None


def _ocr_lines(ocr: Any, payload: bytes) -> list[str]:
    """取一版识别结果的文本行。rapidocr 3.x 返回 RapidOCROutput（txts/boxes/scores 并列）。"""
    out = ocr(payload)
    return [str(t).strip() for t in (getattr(out, "txts", None) or []) if str(t).strip()]


def _extract_chapters_from_ocr(
    doc: pymupdf.Document, total_pages: int, doc_title: str = ""
) -> list[dict[str, Any]] | None:
    """Heuristically detects chapter boundaries using local RapidOCR on contents pages & chapter title cards."""
    try:
        # rapidocr 3.x（PP-OCRv6 small 是其包内默认）：目录页与扉页多为繁体/日文汉字，
        # 旧 rapidocr-onnxruntime 的字符表会把它们认成形似汉字的乱码，分话因此漏判。
        # 按设计的可选依赖（ADR 0024）：未安装时由 except 兜底跳过 OCR 探测轨
        from rapidocr import RapidOCR  # ty: ignore[import-not-found]

        ocr = RapidOCR()
    except Exception as exc:
        # 必须用 warning：uvicorn 默认不给 root logger 设级别，info 会被整条丢掉，
        # 于是"镜像里没带推理依赖"就变成"PDF 进来没有话目录"而没人知道为什么（错题本 #137/#145）。
        logger.warning(
            "跳过 PDF 扉页自动分话（rapidocr/onnxruntime 不可用：%s）。"
            "台词检索不受影响，只是这本书会平铺成单章；要保留分话请在镜像里装上这两个包，见 DEPLOYMENT.md §5.1。",
            exc,
        )
        return None

    chap_pattern = re.compile(
        r"^(?:第\s*([0-9一二三四五六七八九十]+)\s*(?:话|話|回|卷|期)?|(?:c|ch|ep)\s*([0-9]+)|([0-9]+)\s*(?:话|話|回|卷|期))[.:\s]*(.*)$",
        re.IGNORECASE,
    )
    extra_pattern = re.compile(r"^(?:加筆|附錄|番外|後記|后记|新畫|新画)")

    splits: dict[int, str] = {}
    contents_page_found = False
    ocr_cache: dict[int, list[str]] = {}

    def _get_page_ocr_lines(pno: int) -> list[str]:
        cached_lines = ocr_cache.get(pno)
        if cached_lines is not None:
            return cached_lines
        page = doc[pno]
        imgs = page.get_images()
        if not imgs:
            ocr_cache[pno] = []
            return []
        try:
            base_img = doc.extract_image(imgs[0][0])
            lines = _ocr_lines(ocr, base_img["image"])
        except Exception:
            lines = []
        ocr_cache[pno] = lines
        return lines

    # 1. Fast probe early pages (1..15) for a Table of Contents (Contents / 目录)
    toc_limit = min(15, total_pages)
    for pno in range(toc_limit):
        lines = _get_page_ocr_lines(pno)
        if not lines:
            continue

        matched_lines = [l for l in lines if chap_pattern.match(l) or extra_pattern.match(l)]
        if len(matched_lines) >= 3:
            contents_page_found = True
            contents_pno = pno + 1
            logger.info("Detected Contents page at PDF page %d with %d items", contents_pno, len(matched_lines))

            # Parse lines from the contents page to extract titles and printed page hints
            for idx_l, line in enumerate(lines):
                if chap_pattern.match(line) or extra_pattern.match(line):
                    title = line
                    # Look ahead for a page number token in the next 1-2 lines or at line end
                    page_num = None
                    m_num = re.search(r"(\d+)\s*$", line)
                    if m_num:
                        page_num = int(m_num.group(1))
                    elif idx_l + 1 < len(lines):
                        next_line = lines[idx_l + 1]
                        if next_line.isdigit() and int(next_line) <= total_pages:
                            page_num = int(next_line)

                    # For chapter 1 (first item), if no explicit page or page <= contents page, it starts right after contents page
                    if not splits and (page_num is None or page_num <= contents_pno):
                        splits[contents_pno + 1] = title
                    elif page_num and 1 <= page_num <= total_pages:
                        # Printed page numbers in manga volumes typically correlate with PDF page +1 or 0
                        # Try exact candidate or candidate + 1
                        target_pno = page_num if page_num > contents_pno else page_num + contents_pno
                        if target_pno <= total_pages:
                            splits[target_pno] = title
            break

    # 2. If table of contents gave us >= 2 chapters, we are done! No need to blind-scan all pages.
    # Otherwise, scan candidate pages (up to 40 pages maximum) reusing cached step-1 OCR lines.
    if len(splits) < 2:
        max_ocr_pages = min(40, total_pages)
        if total_pages <= max_ocr_pages:
            scan_indices = list(range(total_pages))
        else:
            early = list(range(min(15, total_pages)))
            step = max(1, (total_pages - 15) // max(1, max_ocr_pages - len(early)))
            remaining = list(range(15, total_pages, step))[: max_ocr_pages - len(early)]
            scan_indices = sorted(set(early + remaining))

        for pno in scan_indices:
            page_idx = pno + 1
            if contents_page_found and page_idx <= toc_limit and page_idx not in splits:
                continue

            lines = _get_page_ocr_lines(pno)
            if not lines:
                continue

            for t in lines:
                if len(t) <= 20 and not any(p in t for p in ("，", "。", "！", "？", "…", "的", "不是", "她是")):
                    m = chap_pattern.match(t)
                    if (
                        m
                        and not t.startswith("第一次")
                        and not t.startswith("第二天")
                        and not t.startswith("第1名")
                        or extra_pattern.match(t)
                        and len(t) <= 12
                    ):
                        splits[page_idx] = t
                        break

    if len(splits) < 2:
        return None

    # Merge splits that are too close (within 3 pages of each other) to avoid duplicate titles
    sorted_pnos = sorted(splits.keys())
    filtered_splits: dict[int, str] = {}
    last_pno = -999
    for pno in sorted_pnos:
        if pno - last_pno >= 4:
            filtered_splits[pno] = splits[pno]
            last_pno = pno
        else:
            # If current has a better title, update previous
            if len(splits[pno]) > len(filtered_splits.get(last_pno, "")):
                title = splits[pno]
                del filtered_splits[last_pno]
                filtered_splits[pno] = title
                last_pno = pno

    if len(filtered_splits) < 2:
        return None

    final_pnos = sorted(filtered_splits.keys())
    chapters: list[dict[str, Any]] = []
    chap_idx = 1

    first_pno = final_pnos[0]
    if first_pno > 1:
        first_count = first_pno - 1
        while first_count > 1 and is_separator_page(doc, first_count):
            logger.info("Trimmed trailing blank separator page at PDF p.%d in prelude/contents", first_count)
            first_count -= 1
        chapters.append(
            {
                "id": "c0",
                "index": chap_idx,
                "title": "卷首 / 目录",
                "start": 1,
                "page_count": first_count,
            }
        )
        chap_idx += 1

    for i, pno in enumerate(final_pnos):
        next_pno = final_pnos[i + 1] if i + 1 < len(final_pnos) else total_pages + 1
        raw_count = next_pno - pno
        while raw_count > 1 and is_separator_page(doc, pno + raw_count - 1):
            logger.info(
                "Trimmed trailing blank separator page at PDF p.%d in chapter %d", pno + raw_count - 1, chap_idx
            )
            raw_count -= 1
        page_count = max(1, raw_count)
        title = filtered_splits[pno]
        if not title or len(title) < 2:
            title = f"第 {chap_idx} 话"
        chapters.append(
            {
                "id": f"c{chap_idx}",
                "index": chap_idx,
                "title": title,
                "start": pno,
                "page_count": page_count,
            }
        )
        chap_idx += 1

    return chapters


def detect_pdf_chapters(pdf_path: Path, total_pages: int, doc_title: str = "") -> tuple[list[dict[str, Any]], str]:
    """Dual-track chapter detector: tries PDF outlines first, then OCR heuristic, falling back to single chapter.

    Returns (chapters, detection_track) where detection_track is 'toc', 'ocr', or 'fallback'.
    """
    try:
        doc = pymupdf.open(pdf_path)
    except Exception as exc:
        logger.warning("Failed to open PDF %s for chapter detection: %s", pdf_path, exc)
        return [
            {
                "id": "c1",
                "index": 1,
                "title": doc_title or pdf_path.stem or "全一卷",
                "start": 1,
                "page_count": total_pages,
            }
        ], "fallback"

    with doc:
        if doc.needs_pass:
            logger.warning("PDF %s is password encrypted, falling back to single chapter", pdf_path)
            return [
                {
                    "id": "c1",
                    "index": 1,
                    "title": doc_title or pdf_path.stem or "全一卷",
                    "start": 1,
                    "page_count": total_pages,
                }
            ], "fallback"

        # Track 1: Electronic bookmarks
        toc = doc.get_toc()
        chapters = _extract_chapters_from_toc(toc, total_pages, doc)
        if chapters and len(chapters) >= 2:
            return chapters, "toc"

        # Track 2: OCR heuristic
        ocr_chapters = _extract_chapters_from_ocr(doc, total_pages, doc_title)
        if ocr_chapters and len(ocr_chapters) >= 2:
            return ocr_chapters, "ocr"

    # Fallback: Single chapter encompassing all pages
    fallback_chapters = [
        {
            "id": "c1",
            "index": 1,
            "title": doc_title or pdf_path.stem or "全一卷",
            "start": 1,
            "page_count": total_pages,
        }
    ]
    return fallback_chapters, "fallback"
