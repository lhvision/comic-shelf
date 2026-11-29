import { ref, shallowRef } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'
import { api } from '@/api/client'
import { getTaskId, useSystemEvents } from '@/composables/useSystemEvents'
import { useToast } from '@/composables/useToast'
import { useLibraryStore } from '@/stores/library'
import type { DiscoveryFeed, DiscoveryItem, DiscoverySource, DiscoveryTimeframe } from '@/types'

const MAX_IMPORT_TOAST_TITLE_LENGTH = 16

export function useDiscovery() {
  const source = ref<DiscoverySource>('jm')
  const timeframe = ref<DiscoveryTimeframe>('week')
  const feed = shallowRef<DiscoveryFeed | null>(null)
  const loading = ref(false)
  const refreshing = ref(false)
  const error = ref<string | null>(null)
  const ingestingMap = ref<Record<string, boolean>>({})
  let activeAbortController: AbortController | null = null

  const { toast } = useToast()
  const { beginTask, broadcastLocalChange } = useSystemEvents()
  const libraryStore = useLibraryStore()

  tryOnScopeDispose(() => {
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
    if (feed.value && feed.value.source !== src) {
      feed.value = null
    }
    if (refresh) {
      refreshing.value = true
    } else {
      loading.value = true
    }
    error.value = null

    try {
      const data = await api.discoveryRanking(src, tf, refresh, { signal: controller.signal })
      if (activeAbortController === controller) {
        feed.value = data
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

    ingestingMap.value[item.source_id] = true
    try {
      const result = await api.importComic({
        id: item.source_id,
        source: item.source,
        prefetch_covers: 4,
        prefetch_all: false,
      })
      if (result.background) {
        libraryStore.markCaching(result.meta.source, result.meta.source_id)
        beginTask(getTaskId.import(result.meta.source, result.meta.source_id))
      }
      item.in_library = true
      await libraryStore.load()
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
      toast(`收录失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      delete ingestingMap.value[item.source_id]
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
