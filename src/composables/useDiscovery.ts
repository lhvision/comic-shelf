import { ref, shallowRef, watch } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'
import { api, onAuthSuccess, onSessionReset } from '@/api/client'
import { getTaskId, useSystemEvents, type LibraryChangedEvent } from '@/composables/useSystemEvents'
import { useToast } from '@/composables/useToast'
import { useLibraryStore } from '@/stores/library'
import type { DiscoveryFeed, DiscoveryItem, DiscoverySource, DiscoveryTimeframe } from '@/types'

const MAX_IMPORT_TOAST_TITLE_LENGTH = 16
const DISCOVERY_CACHE_TTL_MS = 3 * 60_000

interface CachedDiscoveryEntry {
  data: DiscoveryFeed
  cachedAt: number
  catalogVersion: number
  eventRef: LibraryChangedEvent | null
}

/** 按 Pinia Store 实例隔离的发现榜内存 SWR 缓存：SPA 会话内跨路由与切 Tab 0ms 复用，单测重建 Pinia 与会话切换自动隔离 */
let discoveryCacheByStore = new WeakMap<object, Map<string, CachedDiscoveryEntry>>()

function clearAllDiscoveryCaches(): void {
  discoveryCacheByStore = new WeakMap()
}

onSessionReset(clearAllDiscoveryCaches)
onAuthSuccess(clearAllDiscoveryCaches)

function getDiscoveryCache(store: object): Map<string, CachedDiscoveryEntry> {
  let cache = discoveryCacheByStore.get(store)
  if (!cache) {
    cache = new Map()
    discoveryCacheByStore.set(store, cache)
  }
  return cache
}

function isCatalogMutationEvent(event: LibraryChangedEvent | null): boolean {
  return Boolean(
    event &&
    (event.action === 'import' || event.action === 'delete' || event.action === 'reconcile'),
  )
}

function markComicInLibrary(
  feedData: DiscoveryFeed,
  targetSource: string,
  targetSourceId: string,
): DiscoveryFeed {
  let changed = false
  const nextItems = feedData.items.map((entry) => {
    if (entry.source === targetSource && entry.source_id === targetSourceId && !entry.in_library) {
      changed = true
      return { ...entry, in_library: true }
    }
    return entry
  })
  return changed ? { ...feedData, items: nextItems } : feedData
}

export function useDiscovery() {
  const source = ref<DiscoverySource>('jm')
  const timeframe = ref<DiscoveryTimeframe>('week')
  const feed = shallowRef<DiscoveryFeed | null>(null)
  const loading = ref(false)
  const refreshing = ref(false)
  const error = ref<string | null>(null)
  const ingestingMap = ref<Record<string, boolean>>({})
  let activeAbortController: AbortController | null = null
  let sessionEpoch = 0

  const { toast } = useToast()
  const { beginTask, broadcastLocalChange, lastLibraryEvent } = useSystemEvents()
  const libraryStore = useLibraryStore()

  watch(lastLibraryEvent, (event) => {
    if (isCatalogMutationEvent(event)) {
      getDiscoveryCache(libraryStore).clear()
    }
  })

  const stopSessionReset = onSessionReset(() => {
    sessionEpoch += 1
    if (activeAbortController) {
      activeAbortController.abort()
      activeAbortController = null
    }
    feed.value = null
    error.value = null
    loading.value = false
    refreshing.value = false
    ingestingMap.value = {}
  })

  tryOnScopeDispose(() => {
    stopSessionReset()
    if (activeAbortController) {
      activeAbortController.abort()
      activeAbortController = null
    }
  })

  async function loadRanking(timeframe?: DiscoveryTimeframe, refresh?: boolean): Promise<void>
  async function loadRanking(
    source: DiscoverySource,
    timeframe?: DiscoveryTimeframe,
    refresh?: boolean,
  ): Promise<void>
  async function loadRanking(
    arg1?: DiscoverySource | DiscoveryTimeframe,
    arg2?: DiscoveryTimeframe | boolean,
    arg3?: boolean,
  ): Promise<void> {
    if (activeAbortController) {
      activeAbortController.abort()
    }
    const controller = new AbortController()
    activeAbortController = controller

    let src: DiscoverySource = source.value
    let tf: DiscoveryTimeframe = timeframe.value
    let refresh = false

    if (arg1 === 'jm' || arg1 === 'picacg') {
      src = arg1
      if (arg2 === 'week' || arg2 === 'month' || arg2 === 'day') tf = arg2
      if (typeof arg3 === 'boolean') refresh = arg3
    } else {
      if (arg1 === 'week' || arg1 === 'month' || arg1 === 'day') tf = arg1
      if (typeof arg2 === 'boolean') refresh = arg2
    }

    source.value = src
    timeframe.value = tf
    const cacheKey = `${src}:${tf}`
    const cache = getDiscoveryCache(libraryStore)
    const rawCached = !refresh ? cache.get(cacheKey) : undefined
    const currentEvent = lastLibraryEvent.value
    const invalidatedByMutation = Boolean(
      rawCached &&
      (rawCached.catalogVersion !== libraryStore.catalogVersion ||
        (currentEvent !== rawCached.eventRef && isCatalogMutationEvent(currentEvent))),
    )
    if (invalidatedByMutation) {
      cache.clear()
    }
    const cached = invalidatedByMutation ? undefined : rawCached
    const isFreshCache = Boolean(cached && Date.now() - cached.cachedAt < DISCOVERY_CACHE_TTL_MS)

    if (isFreshCache && cached) {
      feed.value = cached.data
      error.value = null
      loading.value = false
      refreshing.value = false
      activeAbortController = null
      return
    }

    if (cached) {
      feed.value = cached.data
    } else if (feed.value && feed.value.source !== src) {
      feed.value = null
    }

    if (refresh || cached) {
      refreshing.value = true
    } else {
      loading.value = true
    }
    error.value = null

    try {
      const data = await api.discoveryRanking(src, tf, refresh, { signal: controller.signal })
      if (activeAbortController === controller) {
        feed.value = data
        getDiscoveryCache(libraryStore).set(cacheKey, {
          data,
          cachedAt: Date.now(),
          catalogVersion: libraryStore.catalogVersion,
          eventRef: lastLibraryEvent.value,
        })
      }
    } catch (err) {
      if (controller.signal.aborted) return
      const msg = err instanceof Error ? err.message : String(err)
      error.value = msg
      toast(`获取排行榜失败：${msg}`, 'error')
    } finally {
      if (activeAbortController === controller) {
        loading.value = false
        refreshing.value = false
        activeAbortController = null
      }
    }
  }

  async function ingestComic(item: DiscoveryItem) {
    if (item.in_library || ingestingMap.value[item.source_id]) {
      return
    }

    const epoch = sessionEpoch
    ingestingMap.value[item.source_id] = true
    try {
      const result = await api.importComic({
        id: item.source_id,
        source: item.source,
        prefetch_covers: 4,
        prefetch_all: false,
      })
      if (epoch !== sessionEpoch) return
      if (result.background) {
        libraryStore.markCaching(result.meta.source, result.meta.source_id)
        beginTask(getTaskId.import(result.meta.source, result.meta.source_id))
      }

      // 不可变同步跨时段缓存与当前 shallowRef feed（确保 inLibraryCount 与切榜状态即时响应）
      const cache = getDiscoveryCache(libraryStore)
      for (const [key, entry] of cache.entries()) {
        const updated = markComicInLibrary(entry.data, item.source, item.source_id)
        if (updated !== entry.data) {
          cache.set(key, { ...entry, data: updated })
        }
      }
      if (feed.value) {
        const updatedFeed = markComicInLibrary(feed.value, item.source, item.source_id)
        if (updatedFeed !== feed.value) {
          feed.value = updatedFeed
        }
      }

      // 非阻塞静默刷新书架，收录按钮与提示立即反馈
      void libraryStore.load(true)
      broadcastLocalChange({
        action: 'import',
        source: item.source,
        source_id: item.source_id,
        timestamp: Date.now(),
      })
      const title =
        item.title.length > MAX_IMPORT_TOAST_TITLE_LENGTH
          ? item.title.slice(0, MAX_IMPORT_TOAST_TITLE_LENGTH) + '…'
          : item.title
      toast(`已收录《${title}》`, 'info')
    } catch (err) {
      if (epoch !== sessionEpoch) return
      toast(`收录失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      if (epoch === sessionEpoch) {
        delete ingestingMap.value[item.source_id]
      }
    }
  }

  return {
    source,
    timeframe,
    feed,
    loading,
    refreshing,
    error,
    ingestingMap,
    loadRanking,
    ingestComic,
  }
}
