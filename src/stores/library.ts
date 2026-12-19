import { computed, ref, shallowRef } from 'vue'
import { tryOnScopeDispose, useTimeoutFn } from '@vueuse/core'
import { defineStore } from 'pinia'
import { api, ApiError, onAuthSuccess, onSessionReset } from '@/api/client'
import { DEFAULT_LIBRARY_PAGE_SIZE, MAX_LIBRARY_PAGE_SIZE } from '@/api/modules/library'
import { getTaskId, useSystemEvents } from '@/composables/useSystemEvents'
import { useAuth } from '@/composables/useAuth'
import {
  deleteCachedComicDetail,
  removeOfflineActionsForComic,
  saveShelfSnapshot,
} from '@/utils/offlineDb'
import { isFilteredLibraryParams } from '@/utils/libraryTransforms'
import { createLibraryDetailCache } from '@/stores/libraryDetailCache'
import { createLibraryLiveCache } from '@/stores/libraryLiveCache'
import { createLibraryOfflineSnapshot } from '@/stores/libraryOfflineSnapshot'
import type {
  ImportRequest,
  LibraryFacetsResponse,
  LibraryQueryParams,
  LibrarySummary,
} from '@/types'

export {
  createPlaceholderDetail,
  createSummaryFromDetail,
  liveCacheKey,
} from '@/utils/libraryTransforms'
export type { LiveCacheState } from '@/utils/libraryTransforms'

const IMPORT_MESSAGE_DURATION_MS = 6000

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

  const facets = shallowRef<LibraryFacetsResponse | null>(null)
  const page = ref(1)
  const pageSize = ref(DEFAULT_LIBRARY_PAGE_SIZE)
  const total = ref(0)
  const hasMore = ref(false)
  const loadingMore = ref(false)
  const currentParams = ref<LibraryQueryParams>({})

  type RequestSlot = 'library' | 'loadMore' | 'facets'
  const controllers: Record<RequestSlot, AbortController | null> = {
    library: null,
    loadMore: null,
    facets: null,
  }
  let facetsRequestSeq = 0
  let querySeq = 0
  let lastAppendSucceeded = false
  let sessionEpoch = 0
  let activeSyncOwners = 0

  function replaceController(slot: RequestSlot): AbortController {
    controllers[slot]?.abort()
    const next = new AbortController()
    controllers[slot] = next
    return next
  }

  function abortControllers(...slots: RequestSlot[]): void {
    for (const slot of slots) {
      controllers[slot]?.abort()
      controllers[slot] = null
    }
  }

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

  function byId(source: string, sourceId: string) {
    const idx = itemIndexMap.value.get(`${source}:${sourceId}`)
    return idx !== undefined ? items.value[idx] : undefined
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

  const importMessageDelay = ref(IMPORT_MESSAGE_DURATION_MS)
  const { start: startImportMessageDismiss, stop: stopImportMessageDismiss } = useTimeoutFn(
    (msg: string) => {
      if (importMessage.value === msg) {
        importMessage.value = ''
      }
    },
    importMessageDelay,
    { immediate: false },
  )

  function setImportMessage(msg: string, autoDismissMs = IMPORT_MESSAGE_DURATION_MS) {
    stopImportMessageDismiss()
    importMessage.value = msg
    if (msg && autoDismissMs > 0) {
      importMessageDelay.value = autoDismissMs
      startImportMessageDismiss(msg)
    }
  }

  function clearImportMessage() {
    stopImportMessageDismiss()
    importMessage.value = ''
  }

  const { getDetail, getOrFetchOfflineDetail, setDetail, removeDetail, clearDetailCache } =
    createLibraryDetailCache({
      getUserId: () => userId.value ?? '',
      getSessionEpoch: () => sessionEpoch,
      onDetailCachedPages: setCachedPagesLocal,
    })

  const {
    canPersistShelfSnapshot,
    scheduleSnapshotSave,
    hydrateFromOfflineSnapshot,
    stopSnapshotPersist,
  } = createLibraryOfflineSnapshot({
    auth: { userId, checking, authRequired, authenticated, isDirectPass, isGuest, canWrite },
    items,
    facets,
    total,
    hydratedFromOffline,
    currentParams,
    getSessionEpoch: () => sessionEpoch,
  })

  const { liveCache, refreshLiveCache, markCaching, liveFor, startPollingIfActive, stopPolling } =
    createLibraryLiveCache({
      isOffline,
      importMessage,
      currentParams,
      getSessionEpoch: () => sessionEpoch,
      loadItems: (silent) => loadItems(silent),
      loadFacets: (source) => loadFacets(source),
      byId,
      clearImportMessage,
      beginTask,
      endTask,
    })

  const activeCachingCount = computed(() => Object.keys(liveCache.value).length)

  async function loadFacets(source?: string, bypassCache = false) {
    const epoch = sessionEpoch
    const seq = ++facetsRequestSeq
    const controller = replaceController('facets')
    try {
      const res = await api.libraryFacets(source, bypassCache, { signal: controller.signal })
      if (epoch !== sessionEpoch || seq !== facetsRequestSeq || controller.signal.aborted) return
      facets.value = res
    } catch {
      // ignore
    } finally {
      if (controllers.facets === controller) {
        controllers.facets = null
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
    const slot: RequestSlot = append ? 'loadMore' : 'library'
    if (!append) {
      querySeq += 1
      if (controllers.loadMore) {
        abortControllers('loadMore')
        loadingMore.value = false
      }
    } else {
      lastAppendSucceeded = false
    }
    const seq = querySeq
    const controller = replaceController(slot)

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
      if (epoch !== sessionEpoch || seq !== querySeq || controllers[slot] !== controller) return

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
        if (epoch !== sessionEpoch || seq !== querySeq || controller.signal.aborted) return
      }

      // 仅在非未授权且当前界面完全空屏时暴露错误，有离线缓存时保持从容
      const isUnauthorized =
        (e instanceof ApiError && e.status === 401) || msg.includes('401') || msg.includes('未授权')
      if (!isUnauthorized && items.value.length === 0) {
        error.value = msg
      }
    } finally {
      if (epoch === sessionEpoch && controllers[slot] === controller) {
        if (append) {
          loadingMore.value = false
        } else {
          loading.value = false
        }
        controllers[slot] = null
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
    abortControllers('library', 'loadMore', 'facets')
    stopSnapshotPersist()
    clearImportMessage()
    stopPolling()
    items.value = []
    clearDetailCache()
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
    clearDetailCache()
    if (!isDirectPass.value && activeSyncOwners === 0) {
      void load()
    }
  })

  // Full state teardown on logout, 401 expiry, or in-tab identity switch
  const stopSessionReset = onSessionReset(resetSessionState)

  tryOnScopeDispose(() => {
    stopAuthSuccess()
    stopSessionReset()
    abortControllers('library', 'loadMore', 'facets')
    stopPolling()
  })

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
