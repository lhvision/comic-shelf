/**
 * @file libraryFilterCore.ts
 * @description 书架多维检索与排序核心纯函数（主线程与 Web Worker 共享）。
 */

import type { LibrarySummary, ReadingStatus, SortKey } from '@/types'

export const MAX_LIBRARY_FILTER_TAGS = 5

const RELEVANCE_TIER = { exactMatch: 0, titleMatch: 1, authorMatch: 2, otherMatch: 3 }
const RECENT_SORT_TIER = { newChapters: 0, lastRead: 1, other: 2, completed: 3 }

export function isCompletedComic(item: LibrarySummary | null | undefined): boolean {
  if (!item) return false
  return (item.last_page ?? 0) >= item.page_count && item.page_count > 0
}

export function isInProgressComic(item: LibrarySummary | null | undefined): boolean {
  if (!item) return false
  return (item.last_page ?? 0) > 0 && (item.last_page ?? 0) < item.page_count && item.page_count > 0
}

/**
 * 判定作品是否处于「追更新话未翻阅」状态（此前读过，但总页数增加）。
 */
export function hasNewChapters(item: LibrarySummary | null | undefined): boolean {
  if (!item) return false
  const readTotal = item.read_total_pages ?? 0
  return readTotal > 0 && item.page_count > readTotal
}

export function isLocalComic(source: string | null | undefined): boolean {
  return source === 'local'
}

export function isPicacgComic(source: string | null | undefined): boolean {
  return source === 'picacg'
}

export function isJmComic(source: string | null | undefined): boolean {
  return source === 'jm'
}

export function isCopymangaComic(source: string | null | undefined): boolean {
  return source === 'copymanga'
}

const zhCollator = new Intl.Collator('zh-CN', { numeric: true })

const itemSearchTextCache = new WeakMap<LibrarySummary, string>()
const itemTagSetCache = new WeakMap<LibrarySummary, Set<string>>()
const itemImportedTimeCache = new WeakMap<LibrarySummary, { raw: string; time: number }>()

function getItemTagSet(item: LibrarySummary): Set<string> {
  let cached = itemTagSetCache.get(item)
  if (cached !== undefined) return cached
  cached = new Set(Array.isArray(item.tags) ? item.tags : [])
  itemTagSetCache.set(item, cached)
  return cached
}

/**
 * 解析并缓存单本漫画的入库时间戳（毫秒），避免热路径重复调用 Date.parse。
 */
export function getImportedTimestamp(item: LibrarySummary): number {
  const raw = item.imported_at || ''
  if (!raw) return 0
  const cached = itemImportedTimeCache.get(item)
  if (cached !== undefined && cached.raw === raw) return cached.time
  const time = Date.parse(raw) || 0
  itemImportedTimeCache.set(item, { raw, time })
  return time
}

export function getSearchText(item: LibrarySummary): string {
  if (!item) return ''
  let cached = itemSearchTextCache.get(item)
  if (cached !== undefined) return cached

  const parts = [
    item.title || '',
    item.display_id || '',
    ...(item.authors || []),
    ...(item.works || []),
    ...(item.actors || []),
    ...(item.tags || []),
    ...(item.chapter_titles || []),
  ]
  cached = parts.join('\n').toLowerCase()
  itemSearchTextCache.set(item, cached)
  return cached
}

export type SearchScope = 'all' | 'title_id' | 'id' | 'author' | 'tag'

const SEARCH_SCOPE_MATCHERS: Record<
  SearchScope,
  (item: LibrarySummary, needle: string) => boolean
> = {
  id: (item, needle) =>
    (item.display_id || '').toLowerCase().includes(needle) ||
    (item.source_id || '').toLowerCase().includes(needle),
  title_id: (item, needle) =>
    (item.title || '').toLowerCase().includes(needle) ||
    (item.display_id || '').toLowerCase().includes(needle) ||
    (item.source_id || '').toLowerCase().includes(needle),
  author: (item, needle) =>
    Array.isArray(item.authors) && item.authors.some((a) => a.toLowerCase().includes(needle)),
  tag: (item, needle) =>
    Array.isArray(item.tags) && item.tags.some((t) => t.toLowerCase().includes(needle)),
  all: (item, needle) => getSearchText(item).includes(needle),
}

export interface FilterParams {
  activeSource: string
  search: string
  searchScope?: SearchScope
  activeTags?: string[]
  favoritesOnly: boolean
  readingStatus: ReadingStatus
  sortBy: SortKey
  imageSearchMatches?: Record<string, number>
}

function matchesReadingStatus(item: LibrarySummary, status: ReadingStatus): boolean {
  switch (status) {
    case 'all':
      return true
    case 'reading':
      return isInProgressComic(item)
    case 'completed':
      return isCompletedComic(item)
    default:
      return (item.last_page ?? 0) === 0
  }
}

function getRelevanceTier(item: LibrarySummary, needle: string): number {
  const title = (item.title || '').toLowerCase()
  const displayId = (item.display_id || '').toLowerCase()
  const sourceId = (item.source_id || '').toLowerCase()

  // Tier 0: 完全匹配标题或车号
  if (title === needle || displayId === needle || sourceId === needle) {
    return RELEVANCE_TIER.exactMatch
  }
  // Tier 1: 标题包含关键词
  if (title.includes(needle)) {
    return RELEVANCE_TIER.titleMatch
  }
  // Tier 2: 作者包含关键词
  if (Array.isArray(item.authors) && item.authors.some((a) => a.toLowerCase().includes(needle))) {
    return RELEVANCE_TIER.authorMatch
  }
  // Tier 3: 标签/原作/角色/章节标题等包含关键词
  return RELEVANCE_TIER.otherMatch
}

function getRecentSortTier(
  item: LibrarySummary,
  mostRecentReadingItem: LibrarySummary | null,
): number {
  if (hasNewChapters(item)) return RECENT_SORT_TIER.newChapters
  if (item === mostRecentReadingItem) return RECENT_SORT_TIER.lastRead
  if (isCompletedComic(item)) return RECENT_SORT_TIER.completed
  return RECENT_SORT_TIER.other
}

export function filterAndSortLibrary(
  items: LibrarySummary[],
  params: FilterParams,
): LibrarySummary[] {
  const needle = params.search.trim().toLowerCase()
  const activeSource = params.activeSource
  const rawTags = params.activeTags ?? []
  const activeTags = rawTags
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, MAX_LIBRARY_FILTER_TAGS)
  const activeTagSet = activeTags.length > 0 ? new Set(activeTags) : null
  const favoritesOnly = params.favoritesOnly
  const readingStatus = params.readingStatus
  const sortBy = params.sortBy
  const imageSearchMatches = params.imageSearchMatches
  const searchScope = params.searchScope ?? 'all'

  const searchMatcher =
    needle.length > 0
      ? Object.hasOwn(SEARCH_SCOPE_MATCHERS, searchScope)
        ? SEARCH_SCOPE_MATCHERS[searchScope]
        : SEARCH_SCOPE_MATCHERS.all
      : null

  // 廉价谓词前置短路，避免对不命中来源/收藏/状态/以图搜图/标签的条目执行全文字符串扫描
  const list: LibrarySummary[] = []
  if (Array.isArray(items)) {
    for (const item of items) {
      if (!item) continue
      if (activeSource && item.source !== activeSource) continue
      if (favoritesOnly && !item.favorite) continue
      if (!matchesReadingStatus(item, readingStatus)) continue
      if (
        imageSearchMatches &&
        !Object.hasOwn(imageSearchMatches, `${item.source}_${item.source_id}`)
      ) {
        continue
      }
      if (activeTagSet !== null && !activeTagSet.isSubsetOf(getItemTagSet(item))) continue
      if (searchMatcher !== null && !searchMatcher(item, needle)) continue
      list.push(item)
    }
  }

  if (imageSearchMatches) {
    list.sort((a, b) => {
      const scoreA = imageSearchMatches[`${a.source}_${a.source_id}`] || 0
      const scoreB = imageSearchMatches[`${b.source}_${b.source_id}`] || 0
      return scoreB - scoreA
    })
    return list
  }

  let mostRecentReadingItem: LibrarySummary | null = null
  let maxReadUpdatedAt = 0

  if (sortBy === 'recent') {
    for (const item of list) {
      if (!isInProgressComic(item)) continue
      const t = item.read_updated_at ?? 0
      if (
        t > maxReadUpdatedAt ||
        (t === maxReadUpdatedAt &&
          t > 0 &&
          mostRecentReadingItem &&
          getImportedTimestamp(item) > getImportedTimestamp(mostRecentReadingItem))
      ) {
        maxReadUpdatedAt = t
        mostRecentReadingItem = item
      }
    }
  }

  const compareBySortKey = (a: LibrarySummary, b: LibrarySummary): number => {
    switch (sortBy) {
      case 'title':
        return zhCollator.compare(a.title, b.title)
      case 'pages':
        return b.page_count - a.page_count
      case 'cached':
        return (
          b.cached_pages / Math.max(b.page_count, 1) - a.cached_pages / Math.max(a.page_count, 1)
        )
      default: {
        const aTier = getRecentSortTier(a, mostRecentReadingItem)
        const bTier = getRecentSortTier(b, mostRecentReadingItem)
        if (aTier !== bTier) {
          return aTier - bTier
        }
        return getImportedTimestamp(b) - getImportedTimestamp(a)
      }
    }
  }

  if (needle.length > 0 && searchScope === 'all') {
    const tierMap = new Map<LibrarySummary, number>()
    for (const item of list) {
      tierMap.set(item, getRelevanceTier(item, needle))
    }
    list.sort((a, b) => {
      const tierA = tierMap.get(a) ?? RELEVANCE_TIER.otherMatch
      const tierB = tierMap.get(b) ?? RELEVANCE_TIER.otherMatch
      if (tierA !== tierB) {
        return tierA - tierB
      }
      return compareBySortKey(a, b)
    })
  } else {
    list.sort(compareBySortKey)
  }

  return list
}

export function filterAndSortLibraryIds(items: LibrarySummary[], params: FilterParams): string[] {
  const result = filterAndSortLibrary(items, params)
  return result.map((item) => `${item.source}:${item.source_id}`)
}
