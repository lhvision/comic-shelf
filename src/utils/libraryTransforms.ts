import type { ComicDetail, LibraryQueryParams, LibrarySummary } from '@/types'

/** 后台缓存任务在书架卡片上的实时进度快照 */
export interface LiveCacheState {
  running: boolean
  cached: number
  total: number
}

/**
 * 生成后台缓存任务在 `liveCache` 字典中的唯一键。
 * @param source 图源标识
 * @param sourceId 图源内作品 ID
 */
export const liveCacheKey = (source: string, sourceId: string) => `${source}/${sourceId}`

/**
 * 判断书架查询参数是否包含任一筛选条件。
 * 筛选态结果不得覆盖端侧全量书架快照。
 * @param queryParams 当前书架查询参数
 */
export function isFilteredLibraryParams(queryParams: LibraryQueryParams): boolean {
  return Boolean(
    queryParams.source ||
    queryParams.q ||
    queryParams.tag ||
    queryParams.tags ||
    (queryParams.status && queryParams.status !== 'all') ||
    queryParams.favorite ||
    queryParams.ids,
  )
}

/**
 * 基于 ComicDetail 构造 LibrarySummary 概要结构。
 * 用于离线兜底时直接从本地缓存的单本漫画详情逆向恢复书架条目。
 */
export function createSummaryFromDetail(detail: ComicDetail): LibrarySummary {
  const meta = detail.meta
  const pageCount = meta.page_count || meta.pages?.length || 0
  const cachedPages = detail.cached_pages || 0
  return {
    source: meta.source,
    source_id: meta.source_id,
    display_id: meta.display_id || meta.source_id,
    title: meta.title || '',
    page_count: pageCount,
    authors: meta.authors || [],
    works: meta.works || [],
    actors: meta.actors || [],
    tags: meta.tags || [],
    favorite: Boolean(meta.favorite),
    hidden_from_guest: meta.hidden_from_guest,
    views: meta.views || '0',
    likes: meta.likes || '0',
    uploaded_at: meta.published_at || '',
    published_at: meta.published_at || '',
    updated_at: meta.updated_at || '',
    imported_at: meta.imported_at || '',
    cover_paths: detail.cover_paths || [],
    cached_pages: cachedPages,
    cover_count: detail.cover_paths?.length || meta.cover_count || 1,
    chapter_titles: meta.chapters?.map((c) => c.title) || [],
    auto_update_interval_days: meta.auto_update_interval_days,
    last_page: 0,
  }
}

/**
 * 基于书架概要数据构造初始 ComicDetail 占位结构。
 * 用于从书架进入详情页时立即呈现 Hero 头部（标题、封面轮播、元数据与操作栏），
 * 让 View Transition 能精准捕获并连贯执行 Shared Cover Morph，杜绝白屏/灰骨架屏闪烁。
 *
 * @param s 书架概要数据
 * @param options `includePages: false` 时跳过生成占位页数组，避免详情页 Hero 占位分配数千个临时 PageRecord
 */
export function createPlaceholderDetail(
  s: LibrarySummary,
  options?: { includePages?: boolean },
): ComicDetail {
  const includePages = options?.includePages ?? true
  return {
    meta: {
      source: s.source,
      source_id: s.source_id,
      display_id: s.display_id,
      title: s.title,
      authors: s.authors,
      works: s.works,
      actors: s.actors,
      tags: s.tags,
      description: '',
      uploader: '',
      page_count: s.page_count,
      cover_count: s.cover_count,
      cover_indices: [],
      pages: includePages
        ? Array.from({ length: s.page_count }, (_, idx) => ({
            index: idx + 1,
            file: `${String(idx + 1).padStart(5, '0')}.webp`,
            ext: '.webp',
            cached: idx < s.cached_pages,
            chapter: s.chapter_titles?.length ? '1' : undefined,
          }))
        : [],
      chapters: (s.chapter_titles ?? []).map((title, idx) => ({
        id: String(idx + 1),
        index: idx + 1,
        title,
        page_count: 0,
        start: 1,
      })),
      views: s.views,
      likes: s.likes,
      comment_count: 0,
      favorite: s.favorite,
      hidden_from_guest: s.hidden_from_guest,
      auto_update_interval_days: s.auto_update_interval_days,
      source_url: '',
      published_at: s.published_at,
      updated_at: s.updated_at,
      imported_at: s.imported_at,
      last_checked_at: s.imported_at,
      raw: {},
    },
    cached_pages: s.cached_pages,
    cache_complete: s.cached_pages >= s.page_count,
    cover_paths: s.cover_paths,
  }
}
