import { ref } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { api } from '@/api/client'
import { getTaskId } from '@/composables/useSystemEvents'
import { liveCacheKey } from '@/utils/libraryTransforms'
import type { Ref } from 'vue'
import type { LibraryQueryParams, LibrarySummary } from '@/types'
import type { LiveCacheState } from '@/utils/libraryTransforms'

const LIVE_CACHE_POLL_INTERVAL_MS = 2000

/** `createLibraryLiveCache` 所需的书架状态与回调 */
export interface LibraryLiveCacheOptions {
  isOffline: Ref<boolean>
  importMessage: Ref<string>
  currentParams: Ref<LibraryQueryParams>
  getSessionEpoch: () => number
  loadItems: (silent?: boolean) => Promise<void>
  loadFacets: (source?: string) => Promise<void>
  byId: (source: string, sourceId: string) => LibrarySummary | undefined
  clearImportMessage: () => void
  beginTask: (taskId: string) => void
  endTask: (taskId: string) => void
}

/** 后台缓存实时进度状态与轮询控制接口 */
export interface LibraryLiveCache {
  /** 后台缓存进度字典（键为 `source/sourceId`） */
  liveCache: Ref<Record<string, LiveCacheState>>
  /** 拉取后台缓存任务进度，并在任务结束时重同步书架与统计 */
  refreshLiveCache: () => Promise<void>
  /** 本地登记一条后台缓存任务并恢复轮询 */
  markCaching: (source: string, sourceId: string) => void
  /** 读取指定书架条目的后台缓存进度 */
  liveFor: (item: LibrarySummary) => LiveCacheState | undefined
  /** 在线时启动轮询并立即刷新一次 */
  startPollingIfActive: () => void
  /** 停止轮询并取消在途进度请求 */
  stopPolling: () => void
}

/**
 * 创建书架后台缓存实时进度轮询控制器。
 * 使用 `useIntervalFn` + 显式在途互斥锁（`isRefreshingLiveCache`）与 `AbortController` 防重入。
 */
export function createLibraryLiveCache(options: LibraryLiveCacheOptions): LibraryLiveCache {
  const {
    isOffline,
    importMessage,
    currentParams,
    getSessionEpoch,
    loadItems,
    loadFacets,
    byId,
    clearImportMessage,
    beginTask,
    endTask,
  } = options

  /** Live cache progress for comics with a running background prefetch job. */
  const liveCache = ref<Record<string, LiveCacheState>>({})
  let isRefreshingLiveCache = false
  let refreshAbortController: AbortController | null = null

  async function refreshLiveCache() {
    if (isRefreshingLiveCache || isOffline.value) return
    const epoch = getSessionEpoch()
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

      if (epoch !== getSessionEpoch()) return

      // A finished job must not leave the card showing stale static counts;
      // resync the shelf snapshot from disk BEFORE releasing the live cache lock.
      const finishedSomething =
        previousKeys.size > 0 && Object.keys(next).length < previousKeys.size

      if (finishedSomething) {
        await loadItems(true)
        await loadFacets(currentParams.value.source)
        if (epoch !== getSessionEpoch()) return
        if (importMessage.value.includes('后台存档')) {
          clearImportMessage()
        }
      }

      if (epoch !== getSessionEpoch()) return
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
        epoch === getSessionEpoch() &&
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

  return {
    liveCache,
    refreshLiveCache,
    markCaching,
    liveFor,
    startPollingIfActive,
    stopPolling,
  }
}
