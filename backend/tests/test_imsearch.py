import asyncio
import io
import json
from unittest.mock import AsyncMock, MagicMock, patch

from PIL import Image

from app.imsearch import check_imsearch_status, is_valid_search_image, parse_imsearch_path, search_imsearch


def test_parse_imsearch_path():
    # Cover image path
    res = parse_imsearch_path("/app/data/library/jm/1242163/covers/001.jpg")
    assert res == ("jm", "1242163", 1, True)

    res_webp = parse_imsearch_path("/app/data/library/jm/1242163/covers/001.webp")
    assert res_webp == ("jm", "1242163", 1, True)

    # Page image path
    res = parse_imsearch_path("/app/data/library/jm/1242163/pages/00005.webp")
    assert res == ("jm", "1242163", 5, False)

    # Thumbnail image path
    res = parse_imsearch_path("/app/data/library/jm/1242163/thumbs/00005.jpg")
    assert res == ("jm", "1242163", 5, False)

    # Multi-chapter page image path
    res = parse_imsearch_path("/app/data/library/jm/1242163/pages/chapter_1/00012.webp")
    assert res == ("jm", "1242163", 12, False)

    # Invalid path
    res = parse_imsearch_path("/some/other/path/image.jpg")
    assert res is None


def test_check_imsearch_status():
    with patch("app.imsearch._opener.open") as mock_open:
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_open.return_value.__enter__.return_value = mock_resp

        status = check_imsearch_status("http://localhost:8765", use_cache=False)
        assert status["available"] is True

        # Verify caching returns previous result without hitting opener again
        cached = check_imsearch_status("http://localhost:8765", use_cache=True)
        assert cached["available"] is True
        assert mock_open.call_count == 1

        mock_open.side_effect = Exception("Connection refused")
        status = check_imsearch_status("http://localhost:8765", use_cache=False)
        assert status["available"] is False


def test_search_imsearch():
    with patch("app.imsearch._opener.open") as mock_open:
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = json.dumps(
            {
                "time": 25,
                "result": [
                    [94.0, "backend/data/library/jm/1242163/pages/00005.webp"],
                    [82.0, "backend/data/library/jm/1242163/covers/001.jpg"],
                ],
            }
        ).encode("utf-8")
        mock_open.return_value.__enter__.return_value = mock_resp

        results = search_imsearch(b"fake-image-bytes", base_url="http://localhost:8765")
        assert len(results) == 2
        assert results[0].source == "jm"
        assert results[0].source_id == "1242163"
        assert results[0].page_index == 5
        assert results[0].is_cover is False
        assert results[0].score == 0.94


def test_fastapi_endpoints():
    from fastapi import HTTPException

    from app.routers.search import image_search, image_search_status, store

    mock_req = MagicMock()
    mock_req.headers.get = lambda k, default="": ""
    mock_req.cookies.get = lambda k, default="": ""
    mock_req.query_params.get = lambda k, default="": ""

    with patch("app.routers.search.check_imsearch_status") as mock_status:
        mock_status.return_value = {"available": True}
        res = image_search_status()
        assert res.available is True

        # Test 503 fast-fail when sidecar is unavailable
        mock_status.return_value = {"available": False}
        mock_offline = MagicMock()
        mock_offline.close = AsyncMock()
        try:
            asyncio.run(image_search(mock_req, mock_offline))
            assert False, "Should raise HTTPException 503 when sidecar is unavailable"
        except HTTPException as exc:
            assert exc.status_code == 503

        # Re-enable mock status for remaining checks
        mock_status.return_value = {"available": True}

        # Test empty file rejection
        mock_empty = MagicMock()
        mock_empty.filename = "empty.jpg"
        mock_empty.read = AsyncMock(return_value=b"")
        mock_empty.close = AsyncMock()
        try:
            asyncio.run(image_search(mock_req, mock_empty))
            assert False, "Should raise HTTPException for empty upload"
        except HTTPException as exc:
            assert exc.status_code == 400
        assert mock_empty.close.call_count == 1

        # Test invalid format rejection
        mock_invalid = MagicMock()
        mock_invalid.filename = "bad.exe"
        mock_invalid.read = AsyncMock(return_value=b"MZ\x90\x00not-an-image")
        mock_invalid.close = AsyncMock()
        try:
            asyncio.run(image_search(mock_req, mock_invalid))
            assert False, "Should raise HTTPException for invalid image format"
        except HTTPException as exc:
            assert exc.status_code == 400
        assert mock_invalid.close.call_count == 1

        # Test oversized file rejection
        mock_oversized = MagicMock()
        mock_oversized.filename = "huge.jpg"
        mock_oversized.read = AsyncMock(return_value=b"x" * (15 * 1024 * 1024 + 10))
        mock_oversized.close = AsyncMock()
        try:
            asyncio.run(image_search(mock_req, mock_oversized))
            assert False, "Should raise HTTPException for oversized upload"
        except HTTPException as exc:
            assert exc.status_code == 413
        assert mock_oversized.close.call_count == 1

        # 端点按书库里的 meta 过滤命中：自己造一本公开的本子，再混入一条书库里没有的命中
        from app.models import ComicMeta, FetchedComic, ImageSearchItem

        store.save_fetched(
            FetchedComic(
                meta=ComicMeta(source="jm", source_id="1242163", display_id="JM1242163", title="识图测试本"),
                remote_pages=[],
            )
        )

        with patch("app.routers.search.search_imsearch") as mock_search:
            mock_search.return_value = [
                ImageSearchItem(source="jm", source_id="1242163", page_index=5, is_cover=False, score=0.94),
                ImageSearchItem(source="jm", source_id="999999", page_index=1, is_cover=False, score=0.90),
            ]
            mock_upload = MagicMock()
            mock_upload.filename = "test.jpg"
            mock_upload.read = AsyncMock(return_value=b"\xff\xd8\xff\xe0" + b"fake-bytes")
            mock_upload.close = AsyncMock()

            res = asyncio.run(image_search(mock_req, mock_upload))
            assert len(res) == 1
            assert res[0].page_index == 5
            assert res[0].score == 0.94
            assert mock_upload.close.call_count == 1

            # AVIF query upload must also pass magic-byte validation
            mock_avif = MagicMock()
            mock_avif.filename = "query.avif"
            mock_avif.read = AsyncMock(return_value=b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00mif1avif")
            mock_avif.close = AsyncMock()
            res_avif = asyncio.run(image_search(mock_req, mock_avif))
            assert len(res_avif) == 1
            assert mock_avif.close.call_count == 1

        # Corrupt AVIF upload must raise HTTP 400 instead of silently returning []
        mock_bad_avif = MagicMock()
        mock_bad_avif.filename = "corrupt.avif"
        mock_bad_avif.read = AsyncMock(return_value=b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00mif1avifcorrupt-body")
        mock_bad_avif.close = AsyncMock()
        try:
            asyncio.run(image_search(mock_req, mock_bad_avif))
            assert False, "Should raise HTTPException 400 for corrupt AVIF upload"
        except HTTPException as exc:
            assert exc.status_code == 400
            assert "AVIF" in str(exc.detail)
        assert mock_bad_avif.close.call_count == 1


def _make_real_avif_bytes(size: tuple[int, int] = (48, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", size, color=(20, 120, 220, 255)).save(buf, format="AVIF")
    return buf.getvalue()


def test_search_imsearch_avif_transcoding_and_error_handling():
    avif_bytes = _make_real_avif_bytes()
    assert is_valid_search_image(avif_bytes)

    # (a) Valid Pillow-generated AVIF is transcoded to JPEG bytes before POSTing to imsearch
    with patch("app.imsearch._opener.open") as mock_open:
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = json.dumps(
            {"time": 12, "result": [[91.0, "backend/data/library/jm/1242163/pages/00001.webp"]]}
        ).encode("utf-8")
        mock_open.return_value.__enter__.return_value = mock_resp

        results = search_imsearch(avif_bytes, base_url="http://localhost:8765")
        assert len(results) == 1
        assert results[0].source_id == "1242163"

        req_sent = mock_open.call_args.args[0]
        body: bytes = req_sent.data
        part_header, _, rest = body.partition(b"\r\n\r\n")
        assert b"image/jpeg" in part_header
        sent_image = rest.rsplit(b"\r\n----PaperRoomBoundary", 1)[0]
        assert sent_image.startswith(b"\xff\xd8\xff")
        assert b"ftypavif" not in sent_image[:32]
        with Image.open(io.BytesIO(sent_image)) as decoded:
            assert decoded.format == "JPEG"
            assert decoded.mode == "RGB"
            assert decoded.size == (48, 64)

    # (b) Corrupt AVIF raises ValueError instead of silently returning []
    corrupt_avif = b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00mif1avif" + b"\x00garbage"
    try:
        search_imsearch(corrupt_avif, base_url="http://localhost:8765")
        assert False, "Corrupt AVIF must raise ValueError"
    except ValueError as exc:
        assert "AVIF" in str(exc)

    # (c) Oversized AVIF exceeding Image.MAX_IMAGE_PIXELS raises ValueError
    with patch.object(Image, "MAX_IMAGE_PIXELS", 100):
        try:
            search_imsearch(avif_bytes, base_url="http://localhost:8765")
            assert False, "Oversized AVIF must raise ValueError"
        except ValueError as exc:
            assert "AVIF" in str(exc)


def test_is_valid_search_image_avif():
    assert is_valid_search_image(b"\x00\x00\x00\x10ftypavif\x00\x00\x00\x00")
    assert is_valid_search_image(b"\x00\x00\x00\x10ftypavis\x00\x00\x00\x00")
    assert is_valid_search_image(b"\x00\x00\x00\x24ftypmif1\x00\x00\x00\x00mif1miafMA1Bheicavif")
    # Plain HEIC without avif/avis brand must be rejected
    assert not is_valid_search_image(b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic")
    # Malformed ftyp box size < 16 (e.g. 4 or 12) must be rejected
    assert not is_valid_search_image(b"\x00\x00\x00\x04ftypavif\x00\x00\x00\x00")
    assert not is_valid_search_image(b"\x00\x00\x00\x0cftypavif\x00\x00\x00\x00")
    # box_size > len(data) (e.g. forged 4GB header or truncated box) must be rejected
    assert not is_valid_search_image(b"\xff\xff\xff\xffftypavif<script>")
    assert not is_valid_search_image(b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00")
    # Misaligned box_size (not multiple of 4, e.g. 18) must be rejected
    assert not is_valid_search_image(b"\x00\x00\x00\x12ftypmif1\x00\x00\x00\x00avif")
    # Oversized ftyp box_size must stay bounded to 4096 bytes (anti-DoS)
    bounded_payload = b"ftypmif1\x00\x00\x00\x00" + (b"heic" * 1024) + b"avif"
    oversized = (len(bounded_payload) + 4).to_bytes(4, "big") + bounded_payload
    assert not is_valid_search_image(oversized)
    # Existing BMP & short JPEG magic headers remain accepted
    assert is_valid_search_image(b"BM\x00\x00\x00\x00")
    assert is_valid_search_image(b"\xff\xd8\xff\xe0fake-bytes")


if __name__ == "__main__":
    test_parse_imsearch_path()
    test_check_imsearch_status()
    test_search_imsearch()
    test_fastapi_endpoints()
    test_search_imsearch_avif_transcoding_and_error_handling()
    test_is_valid_search_image_avif()
    print("All backend imsearch tests passed!")
