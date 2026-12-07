import { computed, ref, shallowRef } from 'vue'
import { tryOnScopeDispose, useIntervalFn } from '@vueuse/core'
import { defineStore } from 'pinia'
import { api, ApiError, onAuthSuccess, onSessionReset } from '@/api/client'
import { DEFAULT_LIBRARY_PAGE_SIZE, MAX_LIBRARY_PAGE_SIZE } from '@/api/modules/library'
import { getTaskId, useSystemEvents } from '@/composables/useSystemEvents'
import { useAuth } from '@/composables/useAuth'
import {
  getShelfSnapshot,
  saveShelfSnapshot,
  getComicDetail as getOfflineComicDetail,
  saveComicDetail as saveOfflineComicDetail,
  getAllCachedComicDetails,
  deleteCachedComicDetail,
  removeOfflineActionsForComic,
} from '@/utils/offlineDb'
import type {
  ComicDetail,
  ImportRequest,
  LibraryFacetsResponse,
  LibraryQueryParams,
  LibrarySummary,
} from '@/types'

const LIVE_CACHE_POLL_INTERVAL_MS = 2000
const IMPORT_MESSAGE_DURATION_MS = 6000

export interface LiveCacheState {
  running: boolean
  cached: number
  total: number
}

export const liveCacheKey = (source: string, sourceId: string) => `${source}/${sourceId}`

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

export const useLibraryStore = defineStore('library', () => {
  const { beginTask, endTask, broadcastLocalChange } = useSystemEvents()
  const { userId, isGuest, isDirectPass, canWrite, authRequired, authenticated, checking } =
    useAuth()

  const items = shallowRef<LibrarySummary[]>([])
  const catalogVersion = ref(0)
  const loading = ref(false)
  const importing = ref(false)
  const error = ref('')
  const importMessage = ref('')
  const isOffline = ref(false)
  const hydratedFromOffline = ref(false)

  /** Live cache progress for comics with a running background prefetch job. */
  const liveCache = ref<Record<string, LiveCacheState>>({})
  /** In-memory cache for full ComicDetail to prevent re-fetching/re-parsing huge JSONs on view navigation */
  const detailCache = shallowRef<Record<string, ComicDetail>>({})

  const facets = shallowRef<LibraryFacetsResponse | null>(null)
  const page = ref(1)
  const pageSize = ref(DEFAULT_LIBRARY_PAGE_SIZE)
  const total = ref(0)
  const hasMore = ref(false)
  const loadingMore = ref(false)
  const currentParams = ref<LibraryQueryParams>({})

  const activeCachingCount = computed(() => Object.keys(liveCache.value).length)
  /** 按 `source:source_id` 懒构建的 O(1) 索引表，避免 byId / 乐观更新全表线性扫描 */
  const itemIndexMap = computed(() => {
    const map = new Map<string, number>()
    const list = items.value
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      if (item) map.set(`${item.source}:${item.source_id}`, i)
    }
    return map
  })

  let libraryAbortController: AbortController | null = null
  let loadMoreAbortController: AbortController | null = null
  let facetsAbortController: AbortController | null = null
  let facetsRequestSeq = 0
  let querySeq = 0
  let lastAppendSucceeded = false
  let snapshotPersistTimer: ReturnType<typeof setTimeout> | null = null
  let sessionEpoch = 0

  function canPersistShelfSnapshot(uid: string): boolean {
    if (checking.value) return false
    if (authRequired.value && !authenticated.value) return false
    if (isDirectPass.value || uid.trim().startsWith('direct:')) return false
    return true
  }

  function isFilteredLibraryParams(queryParams: LibraryQueryParams): boolean {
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

  function scheduleSnapshotSave(uid: string): void {
    if (!canPersistShelfSnapshot(uid) || isFilteredLibraryParams(currentParams.value)) return
    if (snapshotPersistTimer !== null) clearTimeout(snapshotPersistTimer)
    snapshotPersistTimer = setTimeout(() => {
      snapshotPersistTimer = null
      if (
        items.value.length > 0 &&
        canPersistShelfSnapshot(uid) &&
        !isFilteredLibraryParams(currentParams.value)
      ) {
        void saveShelfSnapshot(uid, { items: items.value, facets: facets.value })
      }
    }, 800)
  }

  /**
   * 从端侧 IndexedDB 离线镜像中秒级还原书架数据。
   * - 在线冷启动预热（`includeCachedDetails: false`）：仅读取轻量书架快照，跳过全库 `getAllCachedComicDetails` 反序列化；
   * - 离线兜底或显式调用（默认 `includeCachedDetails: true`）：同时合入单本离线缓存详情。
   */
  async function hydrateFromOfflineSnapshot(
    targetUserId?: string,
    options?: { includeCachedDetails?: boolean; allowOverwriteHydrated?: boolean },
  ): Promise<boolean> {
    const includeCachedDetails = options?.includeCachedDetails ?? true
    const allowOverwriteHydrated = options?.allowOverwriteHydrated ?? false
    const epoch = sessionEpoch
    try {
      const uid = (targetUserId ?? userId.value ?? '').trim()
      if (isDirectPass.value || uid.startsWith('direct:')) {
        return false
      }
      const allowCuratorAccess = uid === 'curator' && !isGuest.value && canWrite.value
      const snapshot = await getShelfSnapshot(uid)
      if (epoch !== sessionEpoch) return false
      let candidateItems: LibrarySummary[] = []
      let snapshotFacets: LibraryFacetsResponse | null = null

      if (snapshot && Array.isArray(snapshot.items) && snapshot.items.length > 0) {
        candidateItems = allowCuratorAccess
          ? [...snapshot.items]
          : snapshot.items.filter((i) => !i.hidden_from_guest)
        snapshotFacets = snapshot.facets ?? null
      }

      // 离线兜底时合并 comic_details 中缓存但快照中遗漏的离线阅读漫画
      if (includeCachedDetails) {
        try {
          const cachedDetails = await getAllCachedComicDetails(uid)
          if (epoch !== sessionEpoch) return false
          if (cachedDetails.length > 0) {
            const existingKeys = new Set(candidateItems.map((i) => `${i.source}:${i.source_id}`))
            for (const detail of cachedDetails) {
              if (!allowCuratorAccess && detail.meta?.hidden_from_guest) {
                continue
              }
              const key = `${detail.meta.source}:${detail.meta.source_id}`
              if (!existingKeys.has(key)) {
                candidateItems.push(createSummaryFromDetail(detail))
                existingKeys.add(key)
              }
            }
          }
        } catch {
          // 忽略单本详情读取异常
        }
      }

      if (!allowCuratorAccess) {
        candidateItems = candidateItems.filter((i) => !i.hidden_from_guest)
      }

      if (candidateItems.length > 0) {
        if (items.value.length === 0 || (allowOverwriteHydrated && hydratedFromOffline.value)) {
          items.value = candidateItems
          facets.value = snapshotFacets
          total.value = candidateItems.length
        }
        hydratedFromOffline.value = true
        return true
      }
    } catch {
      // ignore IndexedDB error
    }
    return false
  }

  async function loadFacets(source?: string, bypassCache = false) {
    const epoch = sessionEpoch
    const seq = ++facetsRequestSeq
    if (facetsAbortController) {
      facetsAbortController.abort()
    }
    const controller = new AbortController()
    facetsAbortController = controller
    try {
      const res = await api.libraryFacets(source, bypassCache, { signal: controller.signal })
      if (epoch !== sessionEpoch || seq !== facetsRequestSeq || controller.signal.aborted) return
      facets.value = res
    } catch {
      // ignore
    } finally {
      if (facetsAbortController === controller) {
        facetsAbortController = null
      }
    }
  }

  async function loadItems(
    silent = false,
    append = false,
    params?: LibraryQueryParams,
    targetUserId?: string,
  ) {
    const epoch = sessionEpoch
    if (!append) {
      querySeq += 1
      if (libraryAbortController) {
        libraryAbortController.abort()
      }
      if (loadMoreAbortController) {
        loadMoreAbortController.abort()
        loadMoreAbortController = null
        loadingMore.value = false
      }
    } else {
      lastAppendSucceeded = false
      if (loadMoreAbortController) {
        loadMoreAbortController.abort()
      }
    }
    const seq = querySeq
    const controller = new AbortController()
    if (append) {
      loadMoreAbortController = controller
    } else {
      libraryAbortController = controller
    }

    if (params) {
      const { page: _p, offset: _o, page_size: _ps, ...filters } = params
      currentParams.value = { ...currentParams.value, ...filters }
    }

    const targetPage = append ? page.value + 1 : (params?.page ?? 1)
    const queryParams: LibraryQueryParams = {
      ...currentParams.value,
      page: targetPage,
      page_size: params?.page_size ?? pageSize.value,
      offset: params?.offset ?? (append ? items.value.length : undefined),
    }

    const uid = targetUserId ?? userId.value ?? ''

    if (append) {
      loadingMore.value = true
    } else if (!silent && items.value.length === 0) {
      loading.value = true
      // 仅离线启动时立即从轻量快照预热，在线冷启动跳过 200 本详情 IDB 全表扫描避免阻塞 LCP 与三重闪烁
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        void hydrateFromOfflineSnapshot(uid, { includeCachedDetails: false })
      }
    }

    try {
      const data = await api.library(queryParams, { signal: controller.signal })
      if (epoch !== sessionEpoch || seq !== querySeq) return
      if (append ? loadMoreAbortController !== controller : libraryAbortController !== controller) {
        return
      }

      if (append) {
        const existingKeys = new Set(items.value.map((i) => `${i.source}:${i.source_id}`))
        const incoming = Array.isArray(data?.items) ? data.items : []
        const uniqueIncoming = incoming.filter(
          (i) => !existingKeys.has(`${i.source}:${i.source_id}`),
        )
        items.value = [...items.value, ...uniqueIncoming]
        lastAppendSucceeded = true
      } else {
        items.value = Array.isArray(data?.items) ? data.items : []
      }
      page.value = data.page
      total.value = data.total
      hasMore.value = data.has_more
      error.value = ''
      isOffline.value = false

      // 默认全量首页刷新时（非临时关键词搜索/标签/图源细分），异步更新端侧 IndexedDB 快照镜像
      const isFilteredQuery = isFilteredLibraryParams(queryParams)
      if (
        !append &&
        !isFilteredQuery &&
        canPersistShelfSnapshot(uid) &&
        Array.isArray(items.value) &&
        items.value.length > 0
      ) {
        void saveShelfSnapshot(uid, {
          items: items.value,
          facets: facets.value,
        })
      }
    } catch (e) {
      if (controller.signal.aborted || epoch !== sessionEpoch || seq !== querySeq) return
      const msg = e instanceof Error ? e.message : String(e)

      // 探测是否属于断网或离线故障
      const isNetworkError =
        msg.includes('Failed to fetch') ||
        msg.includes('NetworkError') ||
        msg.includes('Load failed') ||
        msg.includes('请求超时') ||
        (typeof navigator !== 'undefined' && !navigator.onLine)

      if (isNetworkError) {
        isOffline.value = true
        if (items.value.length === 0 || hydratedFromOffline.value) {
          await hydrateFromOfflineSnapshot(uid, {
            includeCachedDetails: true,
            allowOverwriteHydrated: true,
          })
        }
        if (epoch !== sessionEpoch) return
      }

      // 仅在非未授权且当前界面完全空屏时暴露错误，有离线缓存时保持从容
      const isUnauthorized =
        (e instanceof ApiError && e.status === 401) || msg.includes('401') || msg.includes('未授权')
      if (!isUnauthorized && items.value.length === 0) {
        error.value = msg
      }
    } finally {
      if (epoch === sessionEpoch) {
        if (append && loadMoreAbortController === controller) {
          loadingMore.value = false
          loadMoreAbortController = null
        } else if (!append && libraryAbortController === controller) {
          loading.value = false
          libraryAbortController = null
        }
      }
    }
  }

  async function loadMore() {
    if (loadingMore.value || !hasMore.value) return
    await loadItems(true, true)
  }

  async function loadAll(maxCap = 240) {
    if (loadingMore.value || !hasMore.value) return
    const startEpoch = sessionEpoch
    const startSeq = querySeq
    while (
      hasMore.value &&
      items.value.length < maxCap &&
      sessionEpoch === startEpoch &&
      querySeq === startSeq
    ) {
      const prevLen = items.value.length
      const remaining = Math.min(MAX_LIBRARY_PAGE_SIZE, maxCap - prevLen)
      await loadItems(true, true, {
        offset: prevLen,
        page_size: remaining,
      })
      if (!lastAppendSucceeded || items.value.length <= prevLen) {
        break
      }
    }
  }

  function resetSessionState(): void {
    sessionEpoch += 1
    facetsRequestSeq += 1
    querySeq += 1
    lastAppendSucceeded = false
    if (libraryAbortController) {
      libraryAbortController.abort()
      libraryAbortController = null
    }
    if (loadMoreAbortController) {
      loadMoreAbortController.abort()
      loadMoreAbortController = null
    }
    if (facetsAbortController) {
      facetsAbortController.abort()
      facetsAbortController = null
    }
    if (snapshotPersistTimer !== null) {
      clearTimeout(snapshotPersistTimer)
      snapshotPersistTimer = null
    }
    clearImportMessage()
    stopPolling()
    items.value = []
    detailCache.value = {}
    facets.value = null
    liveCache.value = {}
    page.value = 1
    total.value = 0
    hasMore.value = false
    loading.value = false
    loadingMore.value = false
    importing.value = false
    error.value = ''
    isOffline.value = false
    hydratedFromOffline.value = false
    currentParams.value = {}
    catalogVersion.value += 1
  }

  let activeSyncOwners = 0

  /** 注册当前接管书架筛选拉取的视图同步器（如 useLibrarySync），避免 onAuthSuccess 触发冗余无筛选 load() */
  function registerSyncOwner(): () => void {
    activeSyncOwners += 1
    let released = false
    return () => {
      if (released) return
      released = true
      activeSyncOwners = Math.max(0, activeSyncOwners - 1)
    }
  }

  // Reload data automatically as soon as auth succeeds (skip shelf load in single-book direct-pass sandbox
  // or when an active useLibrarySync instance already owns filtered shelf fetching)
  const stopAuthSuccess = onAuthSuccess(() => {
    error.value = ''
    detailCache.value = {}
    if (!isDirectPass.value && activeSyncOwners === 0) {
      void load()
    }
  })

  // Full state teardown on logout, 401 expiry, or in-tab identity switch
  const stopSessionReset = onSessionReset(resetSessionState)

  let isRefreshingLiveCache = false
  let refreshAbortController: AbortController | null = null

  async function refreshLiveCache() {
    if (isRefreshingLiveCache || isOffline.value) return
    const epoch = sessionEpoch
    isRefreshingLiveCache = true
    const controller = new AbortController()
    refreshAbortController = controller
    const signal = controller.signal
    const previousKeys = new Set(Object.keys(liveCache.value))
    try {
      const jobs = await api.cacheJobs({ signal })
      const running = jobs.filter((job) => job.running)
      const next: Record<string, LiveCacheState> = {}
      await Promise.all(
        running.map(async (job) => {
          const key = liveCacheKey(job.source, job.source_id)
          const prev = liveCache.value[key]
          try {
            const progress = await api.cacheProgress(job.source, job.source_id, { signal })
            const cached = Math.max(progress.cached, prev?.cached ?? 0)
            next[key] = { running: true, cached, total: progress.total }
          } catch {
            const cached = Math.max(job.prefetched, prev?.cached ?? 0)
            next[key] = {
              running: true,
              cached,
              total: Math.max(job.total, job.prefetched, prev?.total ?? 0),
            }
          }
        }),
      )

      if (epoch !== sessionEpoch) return

      // A finished job must not leave the card showing stale static counts;
      // resync the shelf snapshot from disk BEFORE releasing the live cache lock.
      const finishedSomething =
        previousKeys.size > 0 && Object.keys(next).length < previousKeys.size

      if (finishedSomething) {
        await loadItems(true)
        await loadFacets(currentParams.value.source)
        if (epoch !== sessionEpoch) return
        if (importMessage.value.includes('后台存档')) {
          clearImportMessage()
        }
      }

      if (epoch !== sessionEpoch) return
      liveCache.value = next

      if (running.length > 0) {
        beginTask(getTaskId.liveCache())
      } else {
        endTask(getTaskId.liveCache())
        poll.pause()
      }
    } catch {
      /* transient; keep whatever we had and pause polling to avoid hammering failing backend/WAF */
      if (
        epoch === sessionEpoch &&
        refreshAbortController === controller &&
        !controller.signal.aborted
      ) {
        endTask(getTaskId.liveCache())
        poll.pause()
      }
    } finally {
      if (refreshAbortController === controller) {
        isRefreshingLiveCache = false
        refreshAbortController = null
      }
    }
  }

  let importMessageTimer: ReturnType<typeof setTimeout> | null = null

  function setImportMessage(msg: string, autoDismissMs = 6000) {
    if (importMessageTimer) clearTimeout(importMessageTimer)
    importMessage.value = msg
    if (msg && autoDismissMs > 0) {
      importMessageTimer = setTimeout(() => {
        if (importMessage.value === msg) {
          importMessage.value = ''
        }
      }, autoDismissMs)
    }
  }

  function clearImportMessage() {
    if (importMessageTimer) clearTimeout(importMessageTimer)
    importMessage.value = ''
  }

  tryOnScopeDispose(() => {
    stopAuthSuccess()
    stopSessionReset()
    if (libraryAbortController) {
      libraryAbortController.abort()
      libraryAbortController = null
    }
    if (loadMoreAbortController) {
      loadMoreAbortController.abort()
      loadMoreAbortController = null
    }
    if (facetsAbortController) {
      facetsAbortController.abort()
      facetsAbortController = null
    }
    if (importMessageTimer) clearTimeout(importMessageTimer)
    if (snapshotPersistTimer !== null) clearTimeout(snapshotPersistTimer)
    stopPolling()
  })

  const poll = useIntervalFn(refreshLiveCache, LIVE_CACHE_POLL_INTERVAL_MS, { immediate: false })

  function startPollingIfActive() {
    if (isOffline.value) return
    poll.resume()
    void refreshLiveCache()
  }

  function stopPolling() {
    poll.pause()
    endTask(getTaskId.liveCache())
    if (refreshAbortController) {
      refreshAbortController.abort()
      refreshAbortController = null
    }
    isRefreshingLiveCache = false
  }

  function markCaching(source: string, sourceId: string) {
    const key = liveCacheKey(source, sourceId)
    const existing = byId(source, sourceId)
    const initialCached = existing?.cached_pages ?? 0
    const initialTotal = existing?.page_count ?? 0
    if (!liveCache.value[key]) {
      liveCache.value[key] = { running: true, cached: initialCached, total: initialTotal }
    }
    poll.resume()
  }

  function liveFor(item: LibrarySummary) {
    return liveCache.value[liveCacheKey(item.source, item.source_id)]
  }

  async function load(
    silent = false,
    params?: LibraryQueryParams,
    userId?: string,
    bypassCache = false,
  ) {
    const effectiveSource = params ? params.source : currentParams.value.source
    await Promise.all([
      loadItems(silent, false, params, userId),
      loadFacets(effectiveSource, bypassCache),
    ])
    if (!isOffline.value) {
      void refreshLiveCache()
    }
  }

  async function importComic(payload: ImportRequest) {
    const epoch = sessionEpoch
    importing.value = true
    clearImportMessage()
    try {
      const result = await api.importComic(payload)
      if (epoch !== sessionEpoch) return result
      const msg = result.from_cache
        ? `${result.meta.display_id} 已在书库中，没有访问远端`
        : result.background
          ? `${result.meta.display_id} 已收录，画页正在后台存档`
          : `${result.meta.display_id} 已收录，本次预存档 ${result.prefetched} 页`
      const fullMsg =
        result.warnings.length > 0 ? `${msg}（${result.warnings.length} 条提醒）` : msg
      setImportMessage(fullMsg, IMPORT_MESSAGE_DURATION_MS)

      if (result.background) {
        markCaching(result.meta.source, result.meta.source_id)
        beginTask(getTaskId.import(result.meta.source, result.meta.source_id))
      }
      broadcastLocalChange({
        action: 'import',
        source: result.meta.source,
        source_id: result.meta.source_id,
        timestamp: Date.now(),
      })
      catalogVersion.value += 1
      await load()
      return result
    } finally {
      if (epoch === sessionEpoch) {
        importing.value = false
      }
    }
  }

  async function remove(source: string, sourceId: string) {
    const epoch = sessionEpoch
    await api.deleteComic(source, sourceId)
    removeDetail(source, sourceId)
    void deleteCachedComicDetail(source, sourceId)
    void removeOfflineActionsForComic(source, sourceId)
    if (epoch !== sessionEpoch) return
    catalogVersion.value += 1
    await load()
    if (epoch !== sessionEpoch) return
    broadcastLocalChange({
      action: 'delete',
      source,
      source_id: sourceId,
      timestamp: Date.now(),
    })
  }

  function byId(source: string, sourceId: string) {
    const idx = itemIndexMap.value.get(`${source}:${sourceId}`)
    return idx !== undefined ? items.value[idx] : undefined
  }

  /**
   * 本地乐观更新「喜欢」标记：书架卡片的 FavoriteButton 已经完成了 API 调用或离线入队，
   * 这里原地替换内存中的条目对象引用，触发 shallowRef 与下游各计算属性/子组件响应式更新。
   */
  function setFavoriteLocal(
    source: string,
    sourceId: string,
    favorite: boolean,
    targetUserId?: string,
  ) {
    const idx = itemIndexMap.value.get(`${source}:${sourceId}`)
    const current = idx !== undefined ? items.value[idx] : undefined
    if (idx !== undefined && current) {
      items.value = items.value.with(idx, { ...current, favorite })
      const uid = targetUserId ?? userId.value ?? ''
      scheduleSnapshotSave(uid)
    }
  }

  /**
   * 本地乐观更新「阅读进度」标记：读者在阅读器翻页或读完时，
   * 替换内存中的条目对象引用，保证书架排序与状态印章即时响应。
   */
  function setReadingProgressLocal(
    source: string,
    sourceId: string,
    page: number,
    targetUserId?: string,
  ) {
    const idx = itemIndexMap.value.get(`${source}:${sourceId}`)
    const current = idx !== undefined ? items.value[idx] : undefined
    if (idx !== undefined && current) {
      items.value = items.value.with(idx, {
        ...current,
        last_page: page,
        read_updated_at: Math.floor(Date.now() / 1000),
      })
      const uid = targetUserId ?? userId.value ?? ''
      scheduleSnapshotSave(uid)
    }
  }

  /**
   * 本地不可变更新「已存档页数」：通过 `Array.prototype.with()` 替换 `shallowRef` 列表条目引用，
   * 确保下游视图与计算属性即时响应且不原地篡改对象。
   */
  function setCachedPagesLocal(source: string, sourceId: string, cachedPages: number) {
    const idx = itemIndexMap.value.get(`${source}:${sourceId}`)
    const current = idx !== undefined ? items.value[idx] : undefined
    if (idx === undefined || !current) return
    const next = Math.max(0, cachedPages)
    if (next === current.cached_pages) return
    items.value = items.value.with(idx, { ...current, cached_pages: next })
  }

  const MAX_DETAIL_CACHE = 20

  function getDetail(source: string, sourceId: string): ComicDetail | undefined {
    return detailCache.value[`${source}/${sourceId}`]
  }

  async function getOrFetchOfflineDetail(
    source: string,
    sourceId: string,
    targetUserId?: string,
  ): Promise<ComicDetail | null> {
    const memory = getDetail(source, sourceId)
    if (memory) return memory

    const epoch = sessionEpoch
    const uid = targetUserId ?? userId.value ?? ''
    const offlineRecord = await getOfflineComicDetail(uid, source, sourceId)
    if (epoch !== sessionEpoch) return null
    if (offlineRecord) {
      // 刚从 IndexedDB 读出的离线记录无需回写同一份 Blob
      setDetail(offlineRecord, uid, false)
      return offlineRecord
    }
    return null
  }

  function setDetail(detail: ComicDetail, targetUserId?: string, persist = true) {
    const key = `${detail.meta.source}/${detail.meta.source_id}`
    const prev = detailCache.value[key]
    if (prev !== detail) {
      const next = { ...detailCache.value, [key]: detail }
      const keys = Object.keys(next)
      if (keys.length > MAX_DETAIL_CACHE) {
        const oldest = keys[0]
        if (oldest) delete next[oldest]
      }
      detailCache.value = next

      // 异步同步到端侧 IndexedDB 镜像
      if (persist) {
        const uid = targetUserId ?? userId.value ?? ''
        void saveOfflineComicDetail(uid, detail)
      }
    }

    // 若当前书架条目中已存在该漫画，不可变同步其缓存进度
    setCachedPagesLocal(detail.meta.source, detail.meta.source_id, detail.cached_pages)
  }

  function removeDetail(source: string, sourceId: string) {
    const key = `${source}/${sourceId}`
    if (key in detailCache.value) {
      const next = { ...detailCache.value }
      delete next[key]
      detailCache.value = next
    }
  }

  return {
    items,
    catalogVersion,
    loading,
    importing,
    error,
    importMessage,
    isOffline,
    hydratedFromOffline,
    liveCache,
    activeCachingCount,
    facets,
    page,
    pageSize,
    total,
    hasMore,
    loadingMore,
    currentParams,
    hydrateFromOfflineSnapshot,
    load,
    loadItems,
    loadFacets,
    loadMore,
    loadAll,
    importComic,
    remove,
    byId,
    getDetail,
    getOrFetchOfflineDetail,
    setDetail,
    removeDetail,
    markCaching,
    setCachedPagesLocal,
    setFavoriteLocal,
    setReadingProgressLocal,
    liveFor,
    startPollingIfActive,
    stopPolling,
    setImportMessage,
    clearImportMessage,
    registerSyncOwner,
  }
})
