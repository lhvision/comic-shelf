from __future__ import annotations

from typing import Any

from pydantic import AliasChoices, BaseModel, ConfigDict, Field


class PageRecord(BaseModel):
    """A cached page descriptor (no remote URL leaked to the UI).

    ``chapter`` identifies the chapter this page belongs to. For legacy
    single-chapter albums (and new single-chapter imports) it is empty, so
    the on-disk layout stays the flat ``pages/<file>`` we've always used.
    Multi-chapter albums set it to the chapter id, and storage routes the page
    into ``pages/<chapter>/<file>`` (and ``thumbs/<chapter>/``).
    """

    index: int
    file: str
    ext: str
    cached: bool = False
    chapter: str = ""
    w: int | None = None
    h: int | None = None


class Chapter(BaseModel):
    """One chapter/section inside a multi-chapter album.

    ``start`` is the 1-based *global* page index at which this chapter begins,
    so the whole album can still be addressed as one flat ``pages`` list
    (uniform reader page numbers, covers from the first chapter, etc.).
    """

    id: str = Field(description="Chapter/section id, e.g. JM photo id")
    index: int = Field(description="1-based chapter ordinal within the album")
    title: str = Field(default="", description="Chapter title, e.g. 第 1 話")
    page_count: int = Field(default=0, description="Pages inside this chapter")
    start: int = Field(ge=1, description="1-based global page index of the first page")
    group: str | None = Field(default=None, description="Optional group key, e.g. 'default', 'tankobon'")


class ComicMeta(BaseModel):
    """Provider-neutral comic metadata.

    Providers translate their native format into this shape, so the UI and the
    on-disk cache never need to know about a specific comic site.
    """

    source: str = Field(description="Provider key, e.g. 'jm'")
    source_id: str = Field(description="Original id, e.g. '523607'")
    display_id: str = Field(description="Human id, e.g. 'JM523607'")
    title: str
    authors: list[str] = Field(default_factory=list)
    works: list[str] = Field(default_factory=list)
    actors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    description: str = ""
    uploader: str | None = None
    page_count: int = 0
    published_at: str = ""
    updated_at: str = ""
    views: str = ""
    likes: str = ""
    comment_count: int = 0
    favorite: bool = False
    hidden_from_guest: bool = Field(
        default=False,
        description="True if comic is visible to curator only and hidden from guests",
    )
    cover_count: int = 4
    cover_indices: list[int] = Field(
        default_factory=list,
        description="Explicit 1-based page indices to use as covers (up to 4 items); empty defaults to 1..min(cover_count, page_count)",
    )
    custom_pages: bool = Field(
        default=False,
        description="True if pages were manually replaced by curator, preventing remote auto-overwrite",
    )
    source_url: str = ""
    pages: list[PageRecord] = Field(default_factory=list)
    imported_at: str = ""
    last_checked_at: str = ""
    raw: dict[str, Any] = Field(default_factory=dict)
    chapters: list[Chapter] = Field(
        default_factory=list,
        description="Chapter/section list for multi-chapter albums; empty for single-chapter",
    )
    auto_update_interval_days: int = Field(
        default=15,
        description="Auto update check interval in days for multi-chapter comics; 0 disables auto update",
    )
    last_auto_checked_at: str = Field(
        default="",
        description="ISO timestamp when the comic was last checked by the auto-update worker",
    )

    def cover_paths(self) -> list[str]:
        if self.page_count == 0:
            return []
        count = len(self.cover_indices) if self.cover_indices else min(self.cover_count, self.page_count)
        v_tag = ""
        if self.updated_at:
            import hashlib

            v_tag = f"?v={hashlib.md5(self.updated_at.encode()).hexdigest()[:8]}"
        return [
            f"/api/library/{self.source}/{self.source_id}/covers/{index}/file.webp{v_tag}"
            for index in range(1, max(1, count) + 1)
        ]


class RemotePage(BaseModel):
    """Where a page can be downloaded from. Kept server-side only."""

    index: int
    url: str
    file: str
    ext: str
    headers: dict[str, str] = Field(default_factory=dict)
    scramble_id: str = ""
    """JM-specific scramble key. Other providers can leave it empty."""
    chapter: str = ""
    """Chapter id this page belongs to (multi-chapter albums); empty otherwise."""


class FetchedComic(BaseModel):
    meta: ComicMeta
    remote_pages: list[RemotePage] = Field(default_factory=list)


class ImportRequest(BaseModel):
    id: str
    source: str
    prefetch_covers: int = 4
    prefetch_all: bool = False
    refresh: bool = False


class DuplicateCheckMatch(BaseModel):
    source: str
    source_id: str
    display_id: str
    title: str
    page_count: int = 0


_CLIENT_RAW_KEYS = ("available_groups", "selected_groups", "groups_revision")


def _append_dim_run(out: list[Any], w: int | None, h: int | None, count: int) -> None:
    if w is None and h is None:
        out.append(count)
    elif count == 1:
        out.append([w, h])
    else:
        out.append([w, h, count])


class CompactPages(BaseModel):
    """Lossless run-length encoded page descriptor for HTTP detail/import wire responses."""

    n: int = 0
    ext: list[tuple[str, int]] = Field(default_factory=list)
    cached: list[tuple[int, int]] = Field(default_factory=list)
    dims: list[Any] = Field(default_factory=list)
    indices: list[int] | None = None
    chapter_rle: list[tuple[str, int]] | None = None


class CompactComicMeta(BaseModel):
    """Wire-compact projection of ``ComicMeta`` keeping scalar fields at identical paths."""

    source: str
    source_id: str
    display_id: str
    title: str
    authors: list[str] = Field(default_factory=list)
    works: list[str] = Field(default_factory=list)
    actors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    description: str = ""
    uploader: str | None = None
    page_count: int = 0
    published_at: str = ""
    updated_at: str = ""
    views: str = ""
    likes: str = ""
    comment_count: int = 0
    favorite: bool = False
    hidden_from_guest: bool = False
    cover_count: int = 4
    cover_indices: list[int] = Field(default_factory=list)
    custom_pages: bool = False
    source_url: str = ""
    imported_at: str = ""
    last_checked_at: str = ""
    raw: dict[str, Any] = Field(default_factory=dict)
    chapters_compact: list[list[Any]] = Field(default_factory=list)
    pages_compact: CompactPages = Field(default_factory=CompactPages)
    auto_update_interval_days: int = 15
    last_auto_checked_at: str = ""


class CompactComicDetail(BaseModel):
    """Wire-compact ``ComicDetail`` response model."""

    meta: CompactComicMeta
    cached_pages: int
    cache_complete: bool
    cover_paths: list[str]
    mirrors: list[DuplicateCheckMatch] = Field(default_factory=list)


def encode_compact_meta(meta: ComicMeta) -> tuple[CompactComicMeta, int, bool]:
    """Encode ``ComicMeta`` into wire-compact ``CompactComicMeta`` in a single O(N) pass.

    Returns ``(compact_meta, cached_count, needs_dim_backfill)`` without mutating ``meta``.
    """
    pages = meta.pages
    chapters = meta.chapters
    n = len(pages)

    ext_rle: list[tuple[str, int]] = []
    cached_ranges: list[tuple[int, int]] = []
    dims_rle: list[Any] = []
    chapter_rle: list[tuple[str, int]] = []

    cur_ext: str | None = None
    cur_ext_count = 0
    cached_start: int | None = None
    cached_count = 0
    needs_dim_backfill = False

    cur_dim: tuple[int | None, int | None] | None = None
    cur_dim_count = 0

    cur_chap: str | None = None
    cur_chap_count = 0

    indices_canonical = True
    chapter_matches = True
    chap_len = len(chapters)
    chap_idx = 0

    for pos, page in enumerate(pages):
        expected_index = pos + 1
        if page.index != expected_index:
            indices_canonical = False

        if chapter_matches:
            if chap_len == 0:
                if page.chapter:
                    chapter_matches = False
            else:
                while (
                    chap_idx < chap_len and expected_index >= chapters[chap_idx].start + chapters[chap_idx].page_count
                ):
                    chap_idx += 1
                if chap_idx < chap_len and chapters[chap_idx].start <= expected_index:
                    if page.chapter != chapters[chap_idx].id:
                        chapter_matches = False
                elif page.chapter:
                    chapter_matches = False

        ext = page.ext
        if ext == cur_ext:
            cur_ext_count += 1
        else:
            if cur_ext is not None:
                ext_rle.append((cur_ext, cur_ext_count))
            cur_ext = ext
            cur_ext_count = 1

        ch = page.chapter
        if ch == cur_chap:
            cur_chap_count += 1
        else:
            if cur_chap is not None:
                chapter_rle.append((cur_chap, cur_chap_count))
            cur_chap = ch
            cur_chap_count = 1

        if page.cached:
            cached_count += 1
            if cached_start is None:
                cached_start = pos
            if page.w is None or page.h is None:
                needs_dim_backfill = True
        elif cached_start is not None:
            cached_ranges.append((cached_start, pos - 1))
            cached_start = None

        dim_key = (page.w, page.h)
        if dim_key == cur_dim:
            cur_dim_count += 1
        else:
            if cur_dim is not None:
                _append_dim_run(dims_rle, cur_dim[0], cur_dim[1], cur_dim_count)
            cur_dim = dim_key
            cur_dim_count = 1

    if cur_ext is not None:
        ext_rle.append((cur_ext, cur_ext_count))
    if cur_chap is not None:
        chapter_rle.append((cur_chap, cur_chap_count))
    if cached_start is not None:
        cached_ranges.append((cached_start, n - 1))
    if cur_dim is not None:
        _append_dim_run(dims_rle, cur_dim[0], cur_dim[1], cur_dim_count)

    pages_compact = CompactPages.model_construct(
        n=n,
        ext=ext_rle,
        cached=cached_ranges,
        dims=dims_rle,
        indices=[p.index for p in pages] if not indices_canonical else None,
        chapter_rle=chapter_rle if (not chapter_matches or not indices_canonical) else None,
    )

    chapters_compact = [
        [c.id, c.index, c.title, c.page_count, c.start, c.group]
        if c.group is not None
        else [c.id, c.index, c.title, c.page_count, c.start]
        for c in chapters
    ]

    raw_src = meta.raw
    raw_trimmed = {k: raw_src[k] for k in _CLIENT_RAW_KEYS if k in raw_src} if raw_src else {}

    compact_meta = CompactComicMeta.model_construct(
        source=meta.source,
        source_id=meta.source_id,
        display_id=meta.display_id,
        title=meta.title,
        authors=list(meta.authors),
        works=list(meta.works),
        actors=list(meta.actors),
        tags=list(meta.tags),
        description=meta.description,
        uploader=meta.uploader,
        page_count=meta.page_count,
        published_at=meta.published_at,
        updated_at=meta.updated_at,
        views=meta.views,
        likes=meta.likes,
        comment_count=meta.comment_count,
        favorite=meta.favorite,
        hidden_from_guest=meta.hidden_from_guest,
        cover_count=meta.cover_count,
        cover_indices=list(meta.cover_indices),
        custom_pages=meta.custom_pages,
        source_url=meta.source_url,
        imported_at=meta.imported_at,
        last_checked_at=meta.last_checked_at,
        raw=raw_trimmed,
        chapters_compact=chapters_compact,
        pages_compact=pages_compact,
        auto_update_interval_days=meta.auto_update_interval_days,
        last_auto_checked_at=meta.last_auto_checked_at,
    )
    return compact_meta, cached_count, needs_dim_backfill


class ImportResult(BaseModel):
    meta: CompactComicMeta
    from_cache: bool
    prefetched: int = 0
    warnings: list[str] = Field(default_factory=list)
    background: bool = False
    """True when page caching is still running in the background."""
    cross_matches: list[DuplicateCheckMatch] = Field(default_factory=list)


class JobInfo(BaseModel):
    source: str
    source_id: str
    chapter_id: str | None = None
    running: bool
    done: bool
    total: int
    prefetched: int
    warnings: list[str] = Field(default_factory=list)
    error: str = ""
    started_at: float | None = None
    finished_at: float | None = None


class ConcurrencyInfo(BaseModel):
    limit: int
    min: int
    max: int
    env_controlled: bool


class ConcurrencyRequest(BaseModel):
    limit: int = Field(ge=1, le=16)


class LibrarySummary(BaseModel):
    source: str
    source_id: str
    display_id: str
    title: str
    authors: list[str]
    works: list[str]
    actors: list[str]
    tags: list[str]
    favorite: bool = False
    hidden_from_guest: bool = False
    page_count: int
    views: str
    likes: str
    uploaded_at: str = ""
    published_at: str = ""
    updated_at: str = ""
    imported_at: str = ""
    cover_paths: list[str]
    cached_pages: int
    cover_count: int
    last_page: int = 0
    read_total_pages: int = 0
    read_updated_at: int = 0
    chapter_titles: list[str] = Field(
        default_factory=list,
        description="Chapter titles, so the shelf search can match '第 5 话' too",
    )
    auto_update_interval_days: int = Field(
        default=15,
        description="Auto update check interval in days for multi-chapter comics; 0 disables auto update",
    )


class LibraryPageResponse(BaseModel):
    items: list[LibrarySummary]
    total: int
    page: int
    page_size: int
    has_more: bool


class LibraryStats(BaseModel):
    total_books: int
    total_pages: int
    cached_pages: int


class LibraryFacetsResponse(BaseModel):
    stats: LibraryStats
    top_tags: list[tuple[str, int]]


class PageResponse(BaseModel):
    index: int
    url: str
    cached: bool


class CacheProgress(BaseModel):
    cached: int
    total: int
    complete: bool


class DeleteResponse(BaseModel):
    ok: bool
    source: str
    source_id: str


class FavoriteRequest(BaseModel):
    favorite: bool = True


class FavoriteResponse(BaseModel):
    ok: bool
    favorite: bool


class ProviderInfo(BaseModel):
    key: str
    label: str
    short_label: str = ""
    id_pattern: str
    example: str
    description: str


class ImageSearchItem(BaseModel):
    source: str
    source_id: str
    page_index: int
    is_cover: bool
    score: float


class ImageSearchStatusResponse(BaseModel):
    available: bool


class AuthStatusResponse(BaseModel):
    auth_required: bool
    authenticated: bool
    can_write: bool = True
    role: str = "admin"  # "admin" | "guest" | "unauthorized"
    username: str = ""
    user_id: str = ""
    is_claimed: bool = True
    requires_pin: bool = False
    requires_claim: bool = False


class LoginRequest(BaseModel):
    secret: str
    pin: str | None = Field(default=None, max_length=10)
    username: str | None = Field(default=None, max_length=20)


class LoginResponse(BaseModel):
    ok: bool
    token: str
    role: str = "admin"  # "admin" | "guest"
    username: str = ""
    user_id: str = ""
    device_token: str = ""
    is_claimed: bool = True
    requires_pin: bool = False
    requires_claim: bool = False


class ClaimGuestPassRequest(BaseModel):
    token: str
    pin: str = Field(min_length=4, max_length=6, pattern=r"^\d{4,6}$")
    username: str | None = Field(default=None, max_length=20)


class GuestDeviceItem(BaseModel):
    id: int
    pass_id: int
    device_token: str
    device_name: str
    user_agent: str = ""
    last_ip: str = ""
    created_at: int
    last_active_at: int


class GuestPassItem(BaseModel):
    id: int
    username: str
    token: str
    expires_at: int | None = None
    is_active: bool
    is_expired: bool
    is_claimed: bool = False
    has_pin: bool = False
    max_devices: int = 2
    device_count: int = 0
    devices: list[GuestDeviceItem] = Field(default_factory=list)
    activation_status: str = "pending"  # "pending" | "active" | "full" | "disabled" | "expired"
    is_cooling_locked: bool = False
    is_rate_limited: bool = False
    created_at: int
    updated_at: int


class GuestPrivacySettings(BaseModel):
    guest_hide_new_comics: bool = False


class DirectPassCreateRequest(BaseModel):
    source: str = Field(description="图源标识，如 jm, picacg, local")
    source_id: str = Field(description="作品 ID")
    page_index: int = Field(default=1, ge=1, description="直达画页序号")
    ttl_seconds: int = Field(default=7200, ge=60, le=86400 * 7, description="有效秒数")


class DirectPassResponse(BaseModel):
    token: str
    source: str
    source_id: str
    page_index: int
    expires_at: int
    expires_in: int
    direct_url: str


class CreateGuestPassRequest(BaseModel):
    username: str = Field(min_length=1, max_length=20)
    expires_days: int | None = Field(default=None, gt=0)
    custom_token: str | None = Field(default=None, min_length=4, max_length=64, pattern=r"^[A-Za-z0-9_\-]+$")
    pin: str | None = Field(default=None, pattern=r"^\d{4,6}$")
    max_devices: int = Field(default=2, ge=1, le=5)


class UpdateGuestPassRequest(BaseModel):
    username: str | None = Field(default=None, max_length=20)
    is_active: bool | None = None
    extend_days: int | None = Field(default=None, gt=0)
    reset_token: bool = False
    reset_pin: bool = False
    custom_pin: str | None = Field(default=None, pattern=r"^\d{4,6}$")
    expires_days: int | None = Field(default=None, gt=0)
    max_devices: int | None = Field(default=None, ge=1, le=5)


class ReadingProgressRequest(BaseModel):
    page: int = Field(ge=1)
    total_pages: int = 0


class ReadingProgressResponse(BaseModel):
    ok: bool = True
    last_page: int
    total_pages: int
    updated_at: int


class MetadataUpdateRequest(BaseModel):
    title: str | None = None
    authors: list[str] | None = None
    works: list[str] | None = None
    actors: list[str] | None = None
    tags: list[str] | None = None
    description: str | None = None
    uploader: str | None = None
    cover_indices: list[int] | None = None
    hidden_from_guest: bool | None = None
    custom_pages: bool | None = None
    auto_update_interval_days: int | None = Field(default=None, ge=0, le=365)


class LocalChapterInput(BaseModel):
    id: str
    title: str = ""
    start: int = 1
    page_count: int = 0


class PdfChapterPreview(BaseModel):
    id: str
    index: int
    title: str
    start: int
    page_count: int


class PdfInspectResponse(BaseModel):
    staging_token: str
    title: str
    authors: list[str] = Field(default_factory=list)
    total_pages: int
    chapters: list[PdfChapterPreview] = Field(default_factory=list)
    detection_track: str = "fallback"


class CreateFromStagedPdfRequest(BaseModel):
    staging_token: str
    id: str = ""
    title: str
    authors: list[str] = Field(default_factory=list)
    works: list[str] = Field(default_factory=list)
    actors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    description: str = ""
    uploader: str = "PDF导入"
    chapters: list[PdfChapterPreview] = Field(default_factory=list)
    cover_indices: list[int] = Field(default_factory=list)
    hidden_from_guest: bool = False


class LocalComicCreateRequest(BaseModel):
    id: str = ""
    title: str
    authors: list[str] = Field(default_factory=list)
    works: list[str] = Field(default_factory=list)
    actors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    description: str = ""
    uploader: str = "自制"
    chapters: list[LocalChapterInput] = Field(default_factory=list)
    cover_indices: list[int] = Field(default_factory=list)
    hidden_from_guest: bool = False


class LocalPathImportRequest(BaseModel):
    path: str
    id: str = ""
    title: str = ""
    authors: list[str] = Field(default_factory=list)
    works: list[str] = Field(default_factory=list)
    actors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    description: str = ""
    uploader: str = "本地导入"
    cover_indices: list[int] = Field(default_factory=list)
    chapters: list[LocalChapterInput] = Field(default_factory=list)
    hidden_from_guest: bool = False


class ComicAppendRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    target_chapter: str = ""
    new_chapter_title: str = ""
    server_path: str = Field(default="", validation_alias=AliasChoices("server_path", "path"))


class ReplacePathRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    server_path: str = Field(default="", validation_alias=AliasChoices("server_path", "path"))
    target_chapter: str = ""


class ChapterUpdateRequest(BaseModel):
    title: str = ""


class UpdateGroupsRequest(BaseModel):
    selected_groups: list[str] = Field(default_factory=list, description="Selected chapter group keys")


class DiscoveryItem(BaseModel):
    id: str
    source_id: str
    source: str = "jm"
    title: str
    author: str = ""
    category: str = ""
    cover_url: str = ""
    url: str = ""
    updated_at: str = ""
    in_library: bool = False
    mirror_source: str = ""
    mirror_source_id: str = ""


class DiscoveryFeed(BaseModel):
    source: str = "jm"  # "jm" | "picacg"
    timeframe: str  # "week" | "month" | "day"
    updated_at: str = ""
    items: list[DiscoveryItem] = Field(default_factory=list)


class DialogueSearchItem(BaseModel):
    source: str
    source_id: str
    display_id: str = ""
    title: str = ""
    page_index: int
    bubble_id: int | str = 0
    bubble_count: int | None = None
    text: str
    snippet: str = ""
    box: list[float] = Field(default_factory=list)
    other_boxes: list[list[float]] = Field(default_factory=list)
    lang: str = "zh"
    cover: str = ""
    authors: list[str] = Field(default_factory=list)
    # 刻意不带默认值：写成 `= 0.0` 会在后端漏发时伪造出"相关度最低"（DESIGN_NOTES §64.4）
    rank_score: float


class DialogueSearchResponse(BaseModel):
    results: list[DialogueSearchItem] = Field(default_factory=list)
    total: int = 0


class SemanticDialogueItem(BaseModel):
    """语义检索的一条命中：一页一条，取该页相似度最高的气泡，不带 snippet。

    与 `DialogueSearchItem` 分开建模是有意的——语义命中没有"字面命中区间"可高亮，
    分数也不是同一个口径（`similarity` 是余弦相似度，-1..1，只在同一次查询内比高低；
    `rank_score` 是池内 min-max 归一，换一次查询就换一把尺子）。合成一个模型迟早被下游当成同一个数用。
    """

    source: str
    source_id: str
    display_id: str = ""
    title: str = ""
    page_index: int
    bubble_id: int | str = 0
    text: str
    box: list[float] = Field(default_factory=list)
    lang: str = "zh"
    cover: str = ""
    authors: list[str] = Field(default_factory=list)
    similarity: float


class SemanticDialogueResponse(BaseModel):
    results: list[SemanticDialogueItem] = Field(default_factory=list)
    total: int = 0
    # 没有分数下限；"这次没走检索"只能看 reason。走了检索也可能返回空列表、reason 为空（source 或访客可见性过滤后没剩下）：
    # encoder_unavailable / vectors_missing / dim_mismatch / model_mismatch（available=False）
    # query_too_short（available=True）；model_mismatch 也包括旧向量缺少可核验签名。
    available: bool = True
    reason: str = ""


class DialogueVectorsResponse(BaseModel):
    ok: bool = True
    reason: str = ""
    encoded: int = 0
    comics: int = 0
    dim: int = 0


class DialogueVectorStatusResponse(BaseModel):
    """仅馆长可见的全库向量完成状态，与检索入口的 available 分开。"""

    available: bool
    reason: str
    complete: bool
    vectors: int
    dim: int
    eligible_comics: int
    pending_comics: int
    failed_comics: int
    model_mismatch_comics: int
    unverified_pages: int


class StoryContextLine(BaseModel):
    """一行原始台词。line_id 是 "页号:气泡号"，用于把 boxes 数组对回对应行。"""

    line_id: str
    page_index: int
    reading_order: int
    text: str


class StoryContextBox(BaseModel):
    line_id: str
    box: list[float] = Field(default_factory=list)


class StoryContextResponse(BaseModel):
    """台词取料出口的响应：按剧情原序的连续切片，不带相关度、高亮等展示态字段。"""

    source: str
    source_id: str
    title: str = ""
    # 实际覆盖的页区间：跨度被夹到 200 页时比请求的短（同时 truncated=True），下游据它接着往后取
    requested_pages: list[int] = Field(default_factory=list)
    lines: list[StoryContextLine] = Field(default_factory=list)
    boxes: list[StoryContextBox] = Field(default_factory=list)
    truncated: bool = False
    budget_lines: int = 0
