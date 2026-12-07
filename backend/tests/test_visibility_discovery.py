import json
import tempfile
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import app.auth as auth_mod
import app.db as db_mod
import app.main as main_mod
import app.storage.base as storage_base_mod
from app.models import (
    Chapter,
    ChapterUpdateRequest,
    ComicMeta,
    DiscoveryFeed,
    DiscoveryItem,
    FetchedComic,
    MetadataUpdateRequest,
)
from app.routers.chapters import update_chapter_title
from app.routers.library import comic_detail, update_comic_metadata

# 整个模块跑在临时数据目录里：下面要签一张口令已知的访客通行证（guest-secret-456），
# 还要写发现页缓存。落进真库就是一张谁都能用的有效访客证，落进真 discovery/ 就是拿假榜单盖掉真缓存
_temp_dir = Path(tempfile.mkdtemp(prefix="test_visibility_"))
db_mod.init_db(_temp_dir / "comic_shelf.db")
storage_base_mod.DATA_DIR = _temp_dir


def make_mock_request(path="/api/library", token=""):
    req = MagicMock()
    req.state = type("State", (), {})()
    req.url.path = path
    headers_dict = {"authorization": f"Bearer {token}"} if token else {}
    req.headers.get = lambda k, default="": headers_dict.get(k.lower(), default)
    req.cookies.get = lambda k, default="": ""
    req.query_params.get = lambda k, default="": ""
    return req


def test_visibility_filtering():
    auth_mod.AUTH_SECRET = "admin-secret-123"
    if not db_mod.get_guest_pass_by_token("guest-secret-456"):
        db_mod.create_guest_pass("VisGuest", expires_days=30, custom_token="guest-secret-456")

    # Guest request
    req_guest = make_mock_request("/api/library", token="guest-secret-456")
    assert auth_mod.is_curator(req_guest) is False

    # Curator request
    req_curator = make_mock_request("/api/library", token="admin-secret-123")
    assert auth_mod.is_curator(req_curator) is True


def test_detail_favorite_stays_per_reader():
    """详情接口的喜欢状态属于当前读者：不得写到全体读者共享的元数据缓存上，更不得随后续保存落进 album.json。"""
    store = main_mod.store
    store.save_fetched(
        FetchedComic(
            meta=ComicMeta(
                source="local",
                source_id="fav_1",
                display_id="LOC_fav_1",
                title="Fav Book",
                chapters=[Chapter(id="c1", index=1, title="第 1 话", start=1)],
            ),
            remote_pages=[],
        )
    )
    auth_mod.AUTH_SECRET = "admin-secret-123"
    req = make_mock_request("/api/library/local/fav_1", token="admin-secret-123")
    db_mod.set_user_favorite(auth_mod.get_current_user_id(req), "local", "fav_1", True)

    assert comic_detail("local", "fav_1", req).meta.favorite is True
    cached = store.load_meta("local", "fav_1")
    assert cached is not None and cached.favorite is False

    store.update_metadata("local", "fav_1", {"tags": ["改一次标签"]})
    assert json.loads(store.album_path("local", "fav_1").read_text(encoding="utf-8"))["favorite"] is False

    # 修改类接口同样返回详情（章节改名的响应会被前端直接当成新详情）：喜欢也得是当前读者自己的
    assert update_comic_metadata("local", "fav_1", MetadataUpdateRequest(tags=["再改一次"]), req).meta.favorite is True
    renamed = update_chapter_title("local", "fav_1", "c1", ChapterUpdateRequest(title="改名"), req)
    assert renamed.meta.favorite is True
    assert json.loads(store.album_path("local", "fav_1").read_text(encoding="utf-8"))["favorite"] is False


def test_discovery_models():
    feed = DiscoveryFeed(
        source="jm",
        timeframe="week",
        updated_at="2026-08-26 00:00:00",
        items=[
            DiscoveryItem(
                id="JM123456",
                source_id="123456",
                source="jm",
                title="Test Ranking Manga",
                author="Artist",
                category="Single",
                in_library=False,
            )
        ],
    )
    assert len(feed.items) == 1
    assert feed.source == "jm"
    assert feed.items[0].in_library is False

    feed_pica = DiscoveryFeed(
        source="picacg",
        timeframe="day",
        updated_at="2026-09-19 12:00:00",
        items=[
            DiscoveryItem(
                id="pica_654321",
                source_id="654321",
                source="picacg",
                title="PicAcg Top 1",
                author="Pica Artist",
                category="Pica Cat",
                in_library=True,
            )
        ],
    )
    assert feed_pica.source == "picacg"
    assert feed_pica.items[0].in_library is True

    jm_path = main_mod.store.discovery_path("week", "jm")
    pica_path = main_mod.store.discovery_path("week", "picacg")
    assert jm_path != pica_path
    assert "jm_week.json" in str(jm_path)
    assert "picacg_week.json" in str(pica_path)


def test_picacg_ranking_fetch():
    from app.providers.picacg import PicacgProvider

    provider = PicacgProvider()
    mock_data = {
        "code": 200,
        "message": "success",
        "data": {
            "comics": [
                {
                    "_id": "6aa41d3bf7e21a74faf94e42",
                    "title": "测试哔咔周榜作品",
                    "author": "测试画师",
                    "categories": ["同人"],
                    "thumb": {
                        "fileServer": "https://storage-b.picacomic.com",
                        "path": "tobeimg/sample.jpg",
                    },
                }
            ]
        },
    }

    original_request = provider._request
    captured_params = {}

    def mock_req(method, endpoint, params=None, **kwargs):
        captured_params.update(params or {})
        return mock_data

    provider._request = mock_req  # type: ignore[assignment]
    try:
        items = provider.fetch_ranking("week")
        assert len(items) == 1
        assert items[0].id == "picacg_6aa41d3bf7e21a74faf94e42"
        assert items[0].source == "picacg"
        assert items[0].title == "测试哔咔周榜作品"
        assert items[0].category == "同人"
        assert items[0].cover_url == "https://storage-b.picacomic.com/static/tobeimg/sample.jpg"
        assert items[0].url == "https://picawang.com/comic/6aa41d3bf7e21a74faf94e42"
        # Verify required ct parameter is passed to prevent 400 validation error
        assert captured_params.get("tt") == "D7"
        assert captured_params.get("ct") == "VC"
    finally:
        provider._request = original_request


def test_discovery_ranking_router():
    from app.providers import get_provider
    from app.routers.library import discovery_ranking

    provider = get_provider("picacg")
    mock_data = {
        "code": 200,
        "message": "success",
        "data": {
            "comics": [
                {
                    "_id": "6aa41d3bf7e21a74faf94e42",
                    "title": "测试哔咔路由作品",
                    "author": "测试画师",
                    "categories": ["同人"],
                    "thumb": {
                        "fileServer": "https://storage-b.picacomic.com",
                        "path": "static/sample.jpg",
                    },
                }
            ]
        },
    }
    original_req = provider._request
    provider._request = lambda method, endpoint, params=None, **kwargs: mock_data  # type: ignore[assignment]
    try:
        req = make_mock_request("/api/discovery/ranking", token="admin-secret-123")
        feed = discovery_ranking(req, source="picacg", timeframe="day", refresh=True)
        assert feed.source == "picacg"
        assert feed.timeframe == "day"
        assert len(feed.items) == 1
        assert feed.items[0].source_id == "6aa41d3bf7e21a74faf94e42"

        # When live ranking fetch raises and no cached feed exists, router must raise 502 HTTPException
        from fastapi import HTTPException

        provider._request = MagicMock(side_effect=RuntimeError("Upstream service connection failed"))
        try:
            discovery_ranking(req, source="picacg", timeframe="nonexistent_timeframe_test", refresh=True)
            assert False, "Should raise 502 when live fetch fails and no cache exists"
        except HTTPException as exc:
            assert exc.status_code == 502
            assert "拉取排行榜失败" in str(exc.detail)

        # Test cache hit (refresh=False) ensures provider is properly bound and self-heals cover_url
        from datetime import UTC, datetime

        cached_jm_feed = DiscoveryFeed(
            source="jm",
            timeframe="week",
            updated_at=datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
            items=[DiscoveryItem(id="JM12345", source="jm", source_id="12345", title="缓存作品", cover_url="")],
        )
        main_mod.store.save_discovery_feed(cached_jm_feed)
        feed_hit = discovery_ranking(req, source="jm", timeframe="week", refresh=False)
        assert feed_hit.source == "jm"
        assert len(feed_hit.items) == 1
        assert feed_hit.items[0].cover_url.startswith("https://cdn-msp.jmdanjonproxy.vip/media/albums/12345_3x4.jpg")

        # When refresh=True but provider.fetch_ranking returns empty list, cached_feed should be preserved
        jm_prov = get_provider("jm")
        with patch.object(jm_prov, "fetch_ranking", return_value=[]):
            feed_fallback = discovery_ranking(req, source="jm", timeframe="week", refresh=True)
            assert len(feed_fallback.items) == 1
            assert feed_fallback.items[0].source_id == "12345"
            # Ensure on-disk cache was not wiped with empty feed
            disk_feed = main_mod.store.load_discovery_feed("week", source="jm")
            assert disk_feed is not None
            assert len(disk_feed.items) == 1
    finally:
        provider._request = original_req


def test_legacy_discovery_cache_migration():
    import json

    legacy_file = main_mod.store.discovery_dir() / "test_legacy_migration.json"
    legacy_file.write_text(
        json.dumps(
            {
                "source": "jm",
                "timeframe": "test_legacy_migration",
                "updated_at": "2026-09-19 12:00:00",
                "items": [],
            }
        ),
        encoding="utf-8",
    )
    # Load via store
    feed = main_mod.store.load_discovery_feed("test_legacy_migration", source="jm")
    assert feed is not None
    assert feed.timeframe == "test_legacy_migration"
    # Verify migrated file exists and legacy file was unlinked
    new_path = main_mod.store.discovery_path("test_legacy_migration", "jm")
    assert new_path.exists()
    assert not legacy_file.exists()
    # Cleanup
    new_path.unlink(missing_ok=True)


def test_discovery_cover_router():
    from fastapi import HTTPException

    from app.providers import get_provider
    from app.routers.library import _discovery_cover_cache, _discovery_cover_lock, discovery_cover

    provider = get_provider("picacg")
    fake_img = b"\xff\xd8\xff\xe0" + b"\x00" * 32
    original_download = getattr(provider, "download_cover_by_url", None)
    provider.download_cover_by_url = lambda url: fake_img  # type: ignore[assignment]

    # Clear cache before test
    with _discovery_cover_lock:
        _discovery_cover_cache.clear()

    try:
        # 1. Guest request must be blocked
        req_guest = make_mock_request("/api/discovery/cover", token="guest-secret-456")
        try:
            discovery_cover(
                req_guest,
                source="picacg",
                source_id="test_pica_1",
                cover_url="https://storage-b.picacomic.com/static/cover.jpg",
            )
            assert False, "Guest should not be allowed to fetch discovery cover"
        except HTTPException as exc:
            assert exc.status_code == 401

        # 2. Curator request should fetch and return MISS
        req_curator = make_mock_request("/api/discovery/cover", token="admin-secret-123")
        resp1 = discovery_cover(
            req_curator,
            source="picacg",
            source_id="test_pica_1",
            cover_url="https://storage-b.picacomic.com/static/cover.jpg",
        )
        assert resp1.status_code == 200
        assert resp1.media_type == "image/jpeg"
        assert resp1.body == fake_img
        assert resp1.headers.get("X-Discovery-Cover-Cache") == "MISS"
        assert resp1.headers.get("X-Content-Type-Options") == "nosniff"

        # 3. Second request should hit memory cache (HIT)
        resp2 = discovery_cover(req_curator, source="picacg", source_id="test_pica_1")
        assert resp2.status_code == 200
        assert resp2.media_type == "image/jpeg"
        assert resp2.body == fake_img
        assert resp2.headers.get("X-Discovery-Cover-Cache") == "HIT"
        assert resp2.headers.get("X-Content-Type-Options") == "nosniff"

        # 4. Unknown item without cover_url raises 404
        try:
            discovery_cover(req_curator, source="picacg", source_id="nonexistent_id")
            assert False, "Should raise 404 for nonexistent cover"
        except HTTPException as exc:
            assert exc.status_code == 404

        # 5. JM cover router proxying test with format_cover_url provider delegation
        jm_provider = get_provider("jm")
        orig_jm_download = getattr(jm_provider, "download_cover_by_url", None)
        jm_provider.download_cover_by_url = lambda url: fake_img  # type: ignore[assignment]
        try:
            # Do NOT pass cover_url; router should resolve via jm_provider.format_cover_url("12345")
            resp_jm = discovery_cover(
                req_curator,
                source="jm",
                source_id="12345",
            )
            assert resp_jm.status_code == 200
            assert resp_jm.media_type == "image/jpeg"
            assert resp_jm.body == fake_img
            assert resp_jm.headers.get("X-Discovery-Cover-Cache") == "MISS"

            # 6. True LRU cache eviction test: accessing an item moves it to end so it survives eviction
            from app.routers.library import _DISCOVERY_COVER_CACHE_MAX

            with _discovery_cover_lock:
                _discovery_cover_cache.clear()
                for i in range(_DISCOVERY_COVER_CACHE_MAX):
                    _discovery_cover_cache[f"test:{i}"] = (time.time(), fake_img, "image/jpeg")

            # Access item 0 (moves it to end in LRU)
            resp_lru = discovery_cover(req_curator, source="test", source_id="0")
            assert resp_lru.headers.get("X-Discovery-Cover-Cache") == "HIT"

            # Insert 1 new item via router
            resp_new = discovery_cover(req_curator, source="jm", source_id="99999")
            assert resp_new.status_code == 200
            with _discovery_cover_lock:
                # Item 1 was untouched and oldest, should have been evicted
                assert "test:1" not in _discovery_cover_cache
                # Item 0 was accessed, should survive eviction
                assert "test:0" in _discovery_cover_cache
        finally:
            if orig_jm_download is not None:
                jm_provider.download_cover_by_url = orig_jm_download  # type: ignore[assignment]
    finally:
        if original_download is not None:
            provider.download_cover_by_url = original_download  # type: ignore[assignment]
        with _discovery_cover_lock:
            _discovery_cover_cache.clear()


def test_sniff_image_media_type_avif():
    from app.routers.common import _guess_media_type
    from app.routers.library import _sniff_image_media_type

    assert _sniff_image_media_type(b"\x00\x00\x00\x10ftypavif\x00\x00\x00\x00") == "image/avif"
    assert _sniff_image_media_type(b"\x00\x00\x00\x10ftypavis\x00\x00\x00\x00") == "image/avif"
    assert _sniff_image_media_type(b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1heicavif") == "image/avif"
    # Plain HEIC without avif brand falls back to default image/jpeg
    assert _sniff_image_media_type(b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic") == "image/jpeg"
    assert _sniff_image_media_type(b"RIFF\x20\x00\x00\x00WEBPVP8 ") == "image/webp"
    assert _guess_media_type(".bmp") == "image/bmp"
    assert _guess_media_type(".avif") == "image/avif"


def test_library_query_q_max_length_validation():
    from fastapi.testclient import TestClient

    auth_mod.AUTH_SECRET = "admin-secret-123"
    client = TestClient(main_mod.app)
    headers = {"Authorization": "Bearer admin-secret-123"}

    resp_ok = client.get("/api/library", params={"q": "a" * 200}, headers=headers)
    assert resp_ok.status_code == 200, resp_ok.text

    resp_too_long = client.get("/api/library", params={"q": "a" * 201}, headers=headers)
    assert resp_too_long.status_code == 422, resp_too_long.text


def test_direct_pass_comic_detail_hides_mirrors():
    """单本直达沙箱（direct:）访问 GET /api/library/{source}/{source_id} 必须清空 mirrors 且跳过 find_comic_mirrors。"""
    import app.routers.library as library_router_mod

    store = main_mod.store
    store.save_fetched(
        FetchedComic(
            meta=ComicMeta(
                source="local",
                source_id="direct_dup_a",
                display_id="LOC_direct_dup_a",
                title="[测试社团] 同名沙箱测试本",
                hidden_from_guest=False,
            ),
            remote_pages=[],
        )
    )
    from app.models import PageRecord

    store.save_fetched(
        FetchedComic(
            meta=ComicMeta(
                source="jm",
                source_id="889900",
                display_id="JM889900",
                title="[另一汉化] 同名沙箱测试本",
                page_count=1,
                pages=[PageRecord(index=1, file="00001.webp", ext=".webp")],
                hidden_from_guest=False,
            ),
            remote_pages=[],
        )
    )
    auth_mod.AUTH_SECRET = "admin-secret-123"

    # Regular curator & guest both see the cross-source mirror
    req_cur = make_mock_request("/api/library/local/direct_dup_a", token="admin-secret-123")
    cur_detail = comic_detail("local", "direct_dup_a", req_cur)
    assert len(cur_detail.mirrors) == 1 and cur_detail.mirrors[0].source_id == "889900"

    req_guest = make_mock_request("/api/library/local/direct_dup_a")
    req_guest.state.user_context = ("guest:1", "VisGuest", "guest")
    guest_detail = comic_detail("local", "direct_dup_a", req_guest)
    assert len(guest_detail.mirrors) == 1 and guest_detail.mirrors[0].source_id == "889900"

    # Direct-pass reader MUST get mirrors == [] and MUST NOT even invoke find_comic_mirrors
    req_direct = make_mock_request("/api/library/local/direct_dup_a")
    req_direct.state.user_context = ("direct:local:direct_dup_a", "临时单本读者", "guest")
    with patch.object(
        library_router_mod,
        "find_comic_mirrors",
        side_effect=AssertionError("direct-pass must skip find_comic_mirrors"),
    ):
        direct_detail = comic_detail("local", "direct_dup_a", req_direct)
    assert direct_detail.mirrors == []


if __name__ == "__main__":
    test_visibility_filtering()
    test_detail_favorite_stays_per_reader()
    test_discovery_models()
    test_picacg_ranking_fetch()
    test_discovery_ranking_router()
    test_legacy_discovery_cache_migration()
    test_discovery_cover_router()
    test_sniff_image_media_type_avif()
    test_library_query_q_max_length_validation()
    test_direct_pass_comic_detail_hides_mirrors()
    print("Visibility & Discovery unit tests passed successfully!")
