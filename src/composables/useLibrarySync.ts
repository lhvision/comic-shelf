/**
 * @file useLibrarySync.ts
 * @description 书架多维筛选状态与服务端流式分页协同 Composable。
 *
 * 核心契约：
 * 1. 监听 activeSource, search, activeTags, favoritesOnly, readingStatus, sortBy, imageSearchResults 变化；
 * 2. 内存单例驱动，零路由污染，杜绝滥用路由 replace 导致顶栏导航被中断取消；
 * 3. 首屏加载与离散筛选点击（来源、标签、喜欢、阅读状态、排序、以图搜图）0ms 立即请求，仅对文本搜索输入做防抖；
 * 4. `/api/library` 与 `/api/library/facets` 并行请求，且仅在来源变化、尚未拉取或数据变更时刷新 facets；
 * 5. 监听跨标签/跨设备 SSE 事件（import, delete, reconcile, update_metadata）自动同步。
 */

import { watch, type Ref } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'
import { onAuthSuccess, onSessionReset } from '@/api/client'
import { DEFAULT_LIBRARY_PAGE_SIZE, MAX_LIBRARY_PAGE_SIZE } from '@/api/modules/library'
import { useAuth } from '@/composables/useAuth'
import { useLibraryStore } from '@/stores/library'
import { useSystemEvents } from '@/composables/useSystemEvents'
import type { ReadingStatus, ImageSearchResultItem } from '@/types'
import type { SortKey, SearchScope } from '@/composables/useLibraryFilter'
import { MAX_LIBRARY_FILTER_TAGS } from '@/utils/libraryFilterCore'

export interface UseLibrarySyncOptions {
  /** 外部激活的数据源 Ref */
  activeSource: Ref<string>
  /** 外部搜索关键词 Ref */
  search: Ref<string>
  /** 外部检索范围限制 Ref */
  searchScope?: Ref<SearchScope>
  /** 外部选中多标签集合 Ref */
  activeTags: Ref<string[]>
  /** 外部只看喜欢 Ref */
  favoritesOnly: Ref<boolean>
  /** 外部阅读状态单选 Ref */
  readingStatus: Ref<ReadingStatus>
  /** 外部排序方式 Ref */
  sortBy: Ref<SortKey>
  /** 以图搜图结果集（若存在则精准筛选目标漫画） */
  imageSearchResults?: Ref<ImageSearchResultItem[] | null>
  /** 分页拉取单页大小（默认 24） */
  pageSize?: number
  /** 文本搜索防抖毫秒数（默认 250ms） */
  debounceMs?: number
}

export interface UseLibrarySyncReturn {
  /** 手动触发服务端书架拉取（reset=true 重置回第 1 页；keepLoadedCount=true 在返回视图时按已加载数量刷新） */
  fetchLibrary: (reset?: boolean, keepLoadedCount?: boolean) => Promise<void>
}

const UNFETCHED_SOURCE = Symbol('unfetched-facets-source')

export function useLibrarySync(options: UseLibrarySyncOptions): UseLibrarySyncReturn {
  const store = useLibraryStore()
  const unregisterSyncOwner = store.registerSyncOwner()
  const { isDirectPass } = useAuth()
  const { lastLibraryEvent } = useSystemEvents()
  const {
    activeSource,
    search,
    searchScope,
    activeTags,
    favoritesOnly,
    readingStatus,
    sortBy,
    imageSearchResults,
    pageSize = DEFAULT_LIBRARY_PAGE_SIZE,
    debounceMs = 250,
  } = options

  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let lastFetchedFacetsSource: string | undefined | typeof UNFETCHED_SOURCE = UNFETCHED_SOURCE
  let lastFetchedFilterKey = ''

  function clearSearchDebounce(): void {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer)
      searchDebounceTimer = null
    }
  }

  function buildQuerySnapshot(reset: boolean, keepLoadedCount: boolean) {
    const hasImageSearch = Boolean(imageSearchResults?.value && imageSearchResults.value.length > 0)
    const targetIds = hasImageSearch
      ? [...new Set(imageSearchResults!.value!.map((r) => `${r.source}:${r.source_id}`))].join(',')
      : undefined

    const effectivePageSize = hasImageSearch
      ? Math.max(pageSize, imageSearchResults!.value!.length)
      : keepLoadedCount && store.items.length > pageSize
        ? Math.min(MAX_LIBRARY_PAGE_SIZE, store.items.length)
        : pageSize

    const tagsParam = activeTags.value
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, MAX_LIBRARY_FILTER_TAGS)
      .join(',')

    const source = activeSource.value || undefined
    const q = hasImageSearch ? undefined : search.value.trim() || undefined
    const scope = hasImageSearch ? undefined : searchScope?.value
    const favorite = favoritesOnly.value ? true : undefined
    const status = readingStatus.value
    const sort = sortBy.value

    const filterKey = JSON.stringify([
      source ?? '',
      q ?? '',
      scope ?? '',
      tagsParam,
      favorite ? 1 : 0,
      status,
      sort,
      targetIds ?? '',
    ])

    return {
      source,
      filterKey,
      params: {
        source,
        q,
        scope,
        tags: tagsParam || undefined,
        favorite,
        status,
        sort,
        page: reset ? 1 : undefined,
        page_size: effectivePageSize,
        ids: targetIds,
      },
    }
  }

  async function executeFetch(
    reset = true,
    keepLoadedCount = false,
    forceFacets = false,
  ): Promise<void> {
    clearSearchDebounce()
    const { source, filterKey, params } = buildQuerySnapshot(reset, keepLoadedCount)
    lastFetchedFilterKey = filterKey

    const shouldLoadFacets =
      forceFacets || store.facets === null || source !== lastFetchedFacetsSource
    if (shouldLoadFacets) {
      lastFetchedFacetsSource = source
    }

    if (shouldLoadFacets) {
      await Promise.all([store.loadItems(false, false, params), store.loadFacets(source)])
    } else {
      await store.loadItems(false, false, params)
    }
  }

  function fetchLibrary(reset = true, keepLoadedCount = false): Promise<void> {
    return executeFetch(reset, keepLoadedCount, true)
  }

  function scheduleSearchFetch(): void {
    clearSearchDebounce()
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null
      const { filterKey } = buildQuerySnapshot(true, false)
      if (filterKey === lastFetchedFilterKey) return
      void executeFetch(true, false, false)
    }, debounceMs)
  }

  // 离散筛选变更（来源、标签、喜欢、阅读状态、排序）：0ms 立即拉取，消除 250ms 人工延迟
  watch(
    [activeSource, activeTags, favoritesOnly, readingStatus, sortBy],
    () => {
      const { filterKey } = buildQuerySnapshot(true, false)
      if (filterKey === lastFetchedFilterKey) return
      void executeFetch(true, false, false)
    },
    { deep: true },
  )

  // 文本关键词与范围切换：仅文本搜索保持防抖，避免高频击键击穿后端
  const searchWatchSources = searchScope ? [search, searchScope] : [search]
  watch(searchWatchSources, () => {
    const { filterKey } = buildQuerySnapshot(true, false)
    if (filterKey === lastFetchedFilterKey) return
    scheduleSearchFetch()
  })

  if (imageSearchResults) {
    watch(imageSearchResults, () => {
      const { filterKey } = buildQuerySnapshot(true, false)
      if (filterKey === lastFetchedFilterKey) return
      void executeFetch(true, false, false)
    })
  }

  watch(lastLibraryEvent, (event) => {
    if (!event) return
    if (
      event.action === 'import' ||
      event.action === 'delete' ||
      event.action === 'reconcile' ||
      event.action === 'update_metadata'
    ) {
      void executeFetch(true, true, true)
    }
  })

  // 登出、401 或身份切换时清空本地去重键，确保瞬态 401 静默续登后仍能按当前激活筛选重拉书架
  const stopSessionReset = onSessionReset(() => {
    clearSearchDebounce()
    lastFetchedFilterKey = ''
    lastFetchedFacetsSource = UNFETCHED_SOURCE
  })

  const stopAuthSuccess = onAuthSuccess(() => {
    if (!isDirectPass.value) {
      void executeFetch(true, false, true)
    }
  })

  tryOnScopeDispose(() => {
    unregisterSyncOwner()
    stopSessionReset()
    stopAuthSuccess()
    clearSearchDebounce()
  })

  return {
    fetchLibrary,
  }
}
