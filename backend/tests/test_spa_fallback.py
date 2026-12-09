"""Unit test for SPAStaticFiles fallback and file extension filtering."""

import asyncio
import gzip
import tempfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware

from app.main import _DIST_DIR, _GZIP_EXCLUDED_CONTENT_TYPES, SPAStaticFiles
from app.main import app as main_app


def create_test_spa_app(dist_dir: Path) -> FastAPI:
    app = FastAPI()

    @app.get("/api/ping")
    def ping():
        return {"pong": True}

    app.mount("/", SPAStaticFiles(directory=str(dist_dir), html=True), name="spa")
    return app


async def run_request_with_meta(
    app: FastAPI,
    path: str,
    req_headers: list[tuple[bytes, bytes]] | None = None,
):
    status_code = 0
    headers: dict[str, str] = {}
    body_chunks: list[bytes] = []

    async def send(msg):
        nonlocal status_code, headers
        if msg["type"] == "http.response.start":
            status_code = msg["status"]
            headers = {k.decode().lower(): v.decode() for k, v in msg.get("headers", [])}
        elif msg["type"] == "http.response.body":
            body_chunks.append(msg.get("body", b""))

    async def receive():
        # 客户端始终在线、永不断开：starlette 发文件时会并发监听 http.disconnect，发完后自行取消本协程
        await asyncio.Event().wait()

    scope = {
        "type": "http",
        "method": "GET",
        "path": path,
        "headers": req_headers or [],
        "query_string": b"",
    }
    await app(scope, receive, send)
    return status_code, headers, b"".join(body_chunks), body_chunks


async def run_request_with_headers(
    app: FastAPI,
    path: str,
    req_headers: list[tuple[bytes, bytes]] | None = None,
):
    status_code, headers, body, _ = await run_request_with_meta(app, path, req_headers)
    return status_code, headers, body


async def run_request(app: FastAPI, path: str) -> int:
    status_code, _, _ = await run_request_with_headers(app, path)
    return status_code


async def test_spa_fallback():
    # --- Part 1: Isolated custom dist directory test using real SPAStaticFiles class ---
    with tempfile.TemporaryDirectory() as tmpdir:
        dist = Path(tmpdir)
        (dist / "index.html").write_text("<!DOCTYPE html><html><body>SPA</body></html>")
        assets = dist / "assets"
        assets.mkdir()
        (assets / "app.js").write_text("console.log('app');")

        test_app = create_test_spa_app(dist)

        # 1. API routes should not be intercepted by SPA
        assert await run_request(test_app, "/api/ping") == 200, "API route failed"

        # 2. Existing static files should be served directly
        assert await run_request(test_app, "/index.html") == 200, "Existing index.html failed"
        assert await run_request(test_app, "/assets/app.js") == 200, "Existing app.js failed"

        # 3. Client routes should fall back to index.html (status 200)
        assert await run_request(test_app, "/") == 200, "Root path failed"
        assert await run_request(test_app, "/discovery") == 200, "/discovery route failed"
        assert await run_request(test_app, "/comic/jm/547901") == 200, "/comic/:source/:id failed"
        assert await run_request(test_app, "/comic/jm/547901/chapter/c1") == 200, "Chapter route failed"

        # 4. Missing static assets with extensions should return 404 (not HTML)
        assert await run_request(test_app, "/assets/missing.js") == 404, "Missing .js should 404"
        assert await run_request(test_app, "/missing.png") == 404, "Missing .png should 404"
        assert await run_request(test_app, "/missing.PNG") == 404, "Missing uppercase .PNG should 404"
        assert await run_request(test_app, "/manifest.json") == 404, "Missing .json should 404"
        assert await run_request(test_app, "/fonts/icon.woff2") == 404, "Missing .woff2 should 404"

        # 5. PWA deployment requirements: Cache-Control and MIME types
        (dist / "sw.js").write_text("/* sw */")
        (dist / "manifest.webmanifest").write_text("{}")

        code, headers, _ = await run_request_with_headers(test_app, "/")
        assert (
            code == 200
            and "no-cache" in headers.get("cache-control", "")
            and "no-store" in headers.get("cache-control", "")
        ), f"Root / cache-control missing: {headers.get('cache-control')}"

        etag = headers.get("etag")
        assert etag, "Root / response should include ETag for conditional request check"
        code_304, headers_304, _ = await run_request_with_headers(
            test_app,
            "/",
            req_headers=[(b"if-none-match", etag.encode())],
        )
        assert (
            code_304 == 304
            and "no-cache" in headers_304.get("cache-control", "")
            and "no-store" in headers_304.get("cache-control", "")
        ), f"Root / 304 cache-control missing: {headers_304.get('cache-control')}"

        code, headers, _ = await run_request_with_headers(test_app, "/index.html")
        assert (
            code == 200
            and "no-cache" in headers.get("cache-control", "")
            and "no-store" in headers.get("cache-control", "")
        ), f"/index.html cache-control missing: {headers.get('cache-control')}"

        code, headers, _ = await run_request_with_headers(test_app, "/sw.js")
        assert code == 200 and "no-cache" in headers.get("cache-control", ""), "sw.js cache-control failed"

        code, headers, _ = await run_request_with_headers(test_app, "/manifest.webmanifest")
        assert code == 200 and "no-cache" in headers.get("cache-control", ""), "manifest cache-control failed"
        assert "application/manifest+json" in headers.get("content-type", ""), "manifest content-type failed"

        code, headers, _ = await run_request_with_headers(test_app, "/assets/app.js")
        assert code == 200 and "immutable" in headers.get("cache-control", ""), "assets cache-control failed"

        code, headers, _ = await run_request_with_headers(test_app, "/discovery")
        assert code == 200 and "no-cache" in headers.get("cache-control", ""), "SPA fallback cache-control failed"

    # --- Part 2: End-to-end test directly on main_app ---
    # When dist/ exists in workspace (matching main.py's mount predicate), verify main_app directly
    if (_DIST_DIR / "index.html").exists():
        code_root, headers_root, _ = await run_request_with_headers(main_app, "/")
        assert code_root == 200, f"main_app root / failed with status {code_root}"
        assert "no-cache" in headers_root.get("cache-control", "") and "no-store" in headers_root.get(
            "cache-control", ""
        ), f"main_app root / missing no-cache/no-store header: {headers_root.get('cache-control')}"

        code, headers, body = await run_request_with_headers(main_app, "/comic/jm/547901")
        assert code == 200, f"main_app direct route refresh failed with status {code}"
        assert "text/html" in headers.get("content-type", ""), "main_app should return text/html for SPA route"
        assert b"<html" in body.lower() or b"<!doctype" in body.lower(), "main_app should return HTML document body"

        code_missing, _, _ = await run_request_with_headers(main_app, "/assets/definitely_missing_12345.js")
        assert code_missing == 404, "main_app missing asset should return 404"

    print("All SPAStaticFiles fallback unit tests passed successfully!")


async def test_spa_gzip_single_chunk_content_length():
    """Verify >64 KiB and <512 KiB SPA assets compress in one chunk with exact gzipped Content-Length,
    while >512 KiB binary/wasm assets continue streaming in 512 KiB chunks.
    """
    with tempfile.TemporaryDirectory() as tmpdir:
        dist = Path(tmpdir)
        (dist / "index.html").write_text("<!DOCTYPE html><html><body>SPA</body></html>")
        assets = dist / "assets"
        assets.mkdir()

        # ~120 KiB JS bundle (> 64 KiB Starlette default, < 512 KiB SPA chunk_size)
        js_payload = ("export const item = 'paper-room-spa-bundle-chunk';\n" * 2400).encode("utf-8")
        assert 64 * 1024 < len(js_payload) < 512 * 1024
        (assets / "core-bundle.js").write_bytes(js_payload)

        # ~600 KiB .wasm asset (> 512 KiB, compressible) & ~600 KiB .onnx asset (> 512 KiB, gzip-excluded)
        large_wasm_payload = (b"\x00asm\x01\x00\x00\x00" + b"wasm-code-section-payload" * 24576)[: 600 * 1024]
        (assets / "runtime.wasm").write_bytes(large_wasm_payload)
        large_onnx_payload = bytes(range(256)) * (600 * 1024 // 256)
        (assets / "model.onnx").write_bytes(large_onnx_payload)

        gzip_app = FastAPI()
        gzip_app.add_middleware(
            GZipMiddleware,
            minimum_size=1000,
            compresslevel=4,
            exclude_content_types=_GZIP_EXCLUDED_CONTENT_TYPES,
        )
        gzip_app.mount("/", SPAStaticFiles(directory=str(dist), html=True), name="spa")

        # 1. >64 KiB JS file: single-chunk gzip with exact compressed Content-Length
        code, headers, body, chunks = await run_request_with_meta(
            gzip_app,
            "/assets/core-bundle.js",
            req_headers=[(b"accept-encoding", b"gzip")],
        )
        assert code == 200, f"core-bundle.js failed with status {code}"
        assert headers.get("content-encoding") == "gzip", f"Expected gzip encoding, got {headers}"
        assert "content-length" in headers, f"Expected explicit gzipped Content-Length header, got {headers}"
        cl = int(headers["content-length"])
        assert cl == len(body), f"Content-Length {cl} != compressed body length {len(body)}"
        assert cl < len(js_payload), f"Expected compressed length {cl} < raw {len(js_payload)}"
        assert len(chunks) == 1, f"Expected single body chunk for <512 KiB asset, got {len(chunks)}"
        assert gzip.decompress(body) == js_payload, "Decompressed JS body mismatch"

        # 2. >512 KiB .wasm file: still streams in multiple 512 KiB chunks under GZip (no full-file buffering)
        code, headers, body, chunks = await run_request_with_meta(
            gzip_app,
            "/assets/runtime.wasm",
            req_headers=[(b"accept-encoding", b"gzip")],
        )
        assert code == 200, f"runtime.wasm failed with status {code}"
        assert headers.get("content-encoding") == "gzip", f"Expected gzip for .wasm, got {headers}"
        assert "content-length" not in headers, f"Expected chunked streaming for >512 KiB gzip asset, got {headers}"
        assert len(chunks) >= 2, f"Expected >=2 streamed chunks for 600 KiB .wasm, got {len(chunks)}"
        assert gzip.decompress(body) == large_wasm_payload, "Decompressed .wasm body mismatch"

        # 3. >512 KiB .onnx file (excluded from gzip): streams in 512 KiB chunks with exact raw Content-Length
        code, headers, body, chunks = await run_request_with_meta(
            gzip_app,
            "/assets/model.onnx",
            req_headers=[(b"accept-encoding", b"gzip")],
        )
        assert code == 200, f"model.onnx failed with status {code}"
        assert "content-encoding" not in headers, f"Expected .onnx excluded from gzip, got {headers}"
        assert int(headers["content-length"]) == len(large_onnx_payload)
        assert len(chunks) == 2 and len(chunks[0]) == 512 * 1024, (
            f"Expected 512 KiB + remainder chunks for 600 KiB .onnx, got {[len(c) for c in chunks]}"
        )
        assert body == large_onnx_payload

    # 4. End-to-end check on real main_app with built dist/assets/ if mounted
    dist_assets = _DIST_DIR / "assets"
    if (_DIST_DIR / "index.html").exists() and dist_assets.is_dir():
        mid_sized_js = [p for p in sorted(dist_assets.glob("*.js")) if 64 * 1024 < p.stat().st_size < 512 * 1024]
        if mid_sized_js:
            target = mid_sized_js[0]
            raw_bytes = target.read_bytes()
            code, headers, body, chunks = await run_request_with_meta(
                main_app,
                f"/assets/{target.name}",
                req_headers=[(b"accept-encoding", b"gzip")],
            )
            assert code == 200, f"main_app /assets/{target.name} failed with {code}"
            assert headers.get("content-encoding") == "gzip", f"main_app missing gzip on {target.name}: {headers}"
            assert "content-length" in headers, f"main_app missing Content-Length on {target.name}: {headers}"
            assert int(headers["content-length"]) == len(body) < len(raw_bytes)
            assert len(chunks) == 1
            assert gzip.decompress(body) == raw_bytes

    print("All SPAStaticFiles gzip single-chunk Content-Length tests passed successfully!")


async def main():
    await test_spa_fallback()
    await test_spa_gzip_single_chunk_content_length()


if __name__ == "__main__":
    asyncio.run(main())
