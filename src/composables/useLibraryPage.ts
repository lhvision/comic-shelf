/**
 * @file useLibraryPage.ts
 * @description 书架主视图（LibraryView）页面级编排 Composable。
 *
 * 收敛来源上下文、图源清单拉取、以图搜图唤起、筛选直达链接复制、收藏同步广播与 URL 双向恢复生命周期，使 LibraryView 保持视图轻量化（≤150 行脚本）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import type { LocationQuery } from 'vue-router'
import { useClipboard, useEventListener, useFileDialog } from '@vueuse/core'
import { useLibraryStore } from '@/stores/library'
import { useLibraryFilter } from '@/composables/useLibraryFilter'
import { useLibrarySync } from '@/composables/useLibrarySync'
import { useShelfState } from '@/composables/useShelfState'
import { useImageSearch } from '@/composables/useImageSearch'
import { useShelfSearch } from '@/composables/useShelfSearch'
import { useLazyWebMCP } from '@/composables/useLazyWebMCP'
import { useToast } from '@/composables/useToast'
import { useAuth } from '@/composables/useAuth'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useOfflineSync } from '@/composables/useOfflineSync'
import { isComicSource } from '@/utils/is'
import { ALL_LIBRARY_SOURCES } from '@/utils/source'
import { api, DEFAULT_PROVIDERS } from '@/api/client'
import type { ComicSource, ProviderInfo } from '@/types'

const SHELF_TITLES: Record<string, string> = {
  jm: '禁漫天堂藏书',
  picacg: '哔咔漫画藏书',
  local: '本地自建图集',
  copymanga: '拷贝漫画藏书',
}

/** 与 `useShelfState.hydrateFromQuery` 对齐的筛选相关 query 键 */
const SHELF_FILTER_QUERY_KEYS = [
  'tags',
  'tag',
  'status',
  'favorite',
  'fav',
  'q',
  'search',
  'sort',
  'cmd',
] as const

export interface UseLibraryPageOptions {
  /** 搜索区域根容器引用（供检索浮层外部点击感知） */
  searchContainerRef: Ref<HTMLElement | null>
  /** 搜索输入框引用（供快捷指令和焦点控制） */
  searchInputRef: Ref<HTMLInputElement | null>
}

/**
 * 编排书架主视图的全部响应式状态与生命周期钩子。
 * 返回的 Ref 需在视图 `<script setup>` 顶层解构使用（DESIGN_NOTES §13）。
 */
export function useLibraryPage(options: UseLibraryPageOptions) {
  const store = useLibraryStore()
  const route = useRoute()
  const router = useRouter()
  useLazyWebMCP(
    () => import('@/composables/useShelfWebMCP'),
    ({ useShelfWebMCP }) => useShelfWebMCP({ router }),
  )

  const { toast } = useToast()
  const { canWrite, userId } = useAuth()
  const { broadcastLocalChange } = useSystemEvents()
  const { isOnline } = useOfflineSync()
  const { copy: copyToClipboard, isSupported: isClipboardSupported } = useClipboard({
    legacy: true,
  })
  const providers = ref<ProviderInfo[]>(DEFAULT_PROVIDERS)

  const shelf = useShelfState()
  const activeSource = computed(() =>
    typeof route.query.source === 'string' ? route.query.source : ALL_LIBRARY_SOURCES,
  )
  const activeComicSource = computed<ComicSource | undefined>(() =>
    isComicSource(activeSource.value) ? activeSource.value : undefined,
  )
  const shelfTitle = computed(() => SHELF_TITLES[activeSource.value] ?? '全部藏书')

  const imageSearch = useImageSearch()
  const cameraBtnTooltip = computed(() =>
    imageSearch.isChecking.value
      ? '正在探测识图服务...'
      : imageSearch.isAvailable.value
        ? '上传图片以图搜图'
        : '识图服务未连接，点击重新探测',
  )

  const { open: openFileDialog, onChange: onFileDialogChange } = useFileDialog({
    accept: 'image/*',
    multiple: false,
  })
  onFileDialogChange((files) => {
    if (files?.[0]) void imageSearch.searchWithFile(files[0])
  })

  async function onCameraClick() {
    if (imageSearch.isChecking.value) return
    if (imageSearch.isAvailable.value || (await imageSearch.checkStatus(true))) {
      openFileDialog()
    } else {
      toast('识图服务未启动或无法连接，请确认后台服务已开启', 'error')
    }
  }

  useEventListener(window, 'paste', imageSearch.handlePaste)

  const filter = useLibraryFilter(
    computed(() => store.items || []),
    activeSource,
    imageSearch.searchResults,
    {
      search: shelf.search,
      activeTags: shelf.activeTags,
      favoritesOnly: shelf.favoritesOnly,
      readingStatus: shelf.readingStatus,
      sortBy: shelf.sortBy,
      facets: computed(() => store.facets),
    },
  )

  const { fetchLibrary } = useLibrarySync({
    activeSource,
    search: filter.search,
    searchScope: filter.searchScope,
    activeTags: filter.activeTags,
    favoritesOnly: filter.favoritesOnly,
    readingStatus: filter.readingStatus,
    sortBy: filter.sortBy,
    imageSearchResults: imageSearch.searchResults,
  })

  const shelfSearch = useShelfSearch({
    activeSource,
    shelfSearch: filter.search,
    shelfScope: filter.searchScope,
    shelfCommand: shelf.searchActiveCommand,
    filteredItems: filter.filtered,
    allItems: computed(() => store.items || []),
    router,
    toast,
    searchContainerRef: options.searchContainerRef,
    searchInputRef: options.searchInputRef,
  })

  async function onCopyShareLink() {
    const shareUrl = shelf.buildShareUrl(undefined, activeSource.value)
    try {
      if (isClipboardSupported.value) {
        await copyToClipboard(shareUrl)
        toast('已复制筛选直达链接到剪贴板', 'success')
      } else {
        toast('当前浏览器不支持剪贴板，请手动复制地址栏', 'error')
      }
    } catch {
      toast('复制直达链接失败，请重试', 'error')
    }
  }

  function onClearAllFilters() {
    filter.activeTags.value = []
    filter.favoritesOnly.value = false
    filter.readingStatus.value = 'all'
  }

  function onFavoriteToggled(source: string, sourceId: string, favorite: boolean) {
    store.setFavoriteLocal(source, sourceId, favorite, userId.value)
    broadcastLocalChange({
      action: 'favorite_changed',
      source,
      source_id: sourceId,
      favorite,
      timestamp: Date.now(),
    })
  }

  function openComic(source: string, id: string) {
    shelfSearch.commitSearchHistory()
    void router.push({ name: 'comic-detail', params: { source, sourceId: id } })
  }

  let isUnmounted = false
  let providersAbortController: AbortController | null = null

  onBeforeRouteLeave(() => {
    shelf.saveScrollPosition(window.scrollY)
    store.stopPolling()
  })

  onBeforeUnmount(() => {
    isUnmounted = true
    if (providersAbortController) {
      providersAbortController.abort()
      providersAbortController = null
    }
    store.stopPolling()
  })

  let isHydratingSource = false

  function restoreShelfFromQuery(query: LocationQuery, source: string, scrollToTop = true) {
    shelf.resetAllShelfState()
    const hasHydrated = shelf.hydrateFromQuery(query)
    shelfSearch.searchInput.value = hasHydrated ? shelf.search.value : ''
    shelf.persistedSource.value = source
    if (scrollToTop) {
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
  }

  function getShelfFilterQuerySignature(query: LocationQuery): string {
    return JSON.stringify(SHELF_FILTER_QUERY_KEYS.map((key) => query[key] ?? null))
  }

  function isOnLibraryRoute(): boolean {
    return route.name ? route.name === 'library' : route.path === '/'
  }

  watch(activeSource, (newSource, oldSource) => {
    if (!isOnLibraryRoute()) return
    if (isHydratingSource) {
      isHydratingSource = false
      return
    }
    if (oldSource !== undefined && newSource !== oldSource) {
      restoreShelfFromQuery(route.query, newSource)
    }
  })

  // 同路径筛选 query 实际变化（浏览器前进/后退切换直达筛选链接）时恢复书架状态；
  // hash-only 或无关参数变更不重置筛选与滚动位置
  watch(
    () => route.query,
    (newQuery, oldQuery) => {
      if (!isOnLibraryRoute()) return
      if (isHydratingSource) return
      const newSource = typeof newQuery.source === 'string' ? newQuery.source : ALL_LIBRARY_SOURCES
      const oldSource = typeof oldQuery.source === 'string' ? oldQuery.source : ALL_LIBRARY_SOURCES
      if (newSource !== oldSource) return
      if (getShelfFilterQuerySignature(newQuery) === getShelfFilterQuerySignature(oldQuery)) return
      restoreShelfFromQuery(newQuery, newSource, false)
    },
  )

  onMounted(async () => {
    // 仅在初始挂载时单向恢复 URL 参数（SSOT 保持内存驱动，杜绝交互过程高频 replace 污染导航）
    const hasHydrated = shelf.hydrateFromQuery(route.query)
    let triggeredSourceSync = false
    if (hasHydrated && shelf.search.value && !shelfSearch.searchInput.value) {
      shelfSearch.searchInput.value = shelf.search.value
    } else if (!hasHydrated && route.query.source === undefined && shelf.persistedSource.value) {
      const prevSource = activeSource.value
      isHydratingSource = true
      try {
        await router.replace({ query: { ...route.query, source: shelf.persistedSource.value } })
      } finally {
        isHydratingSource = false
      }
      if (isUnmounted) return
      triggeredSourceSync = activeSource.value !== prevSource
    }
    if (shelf.shelfScrollY.value > 0) {
      void nextTick(() => window.scrollTo({ top: shelf.shelfScrollY.value, behavior: 'instant' }))
    }
    if (!triggeredSourceSync) {
      void fetchLibrary(true, true)
    }
    store.startPollingIfActive()
    imageSearch.scheduleProbe()
    const providersController = new AbortController()
    providersAbortController = providersController
    api
      .providers({ signal: providersController.signal })
      .then((res) => {
        if (!isUnmounted && !providersController.signal.aborted) {
          providers.value = res
        }
      })
      .catch(() => {})
  })

  watch([() => store.error, imageSearch.error], ([err1, err2]) => {
    const err = err1 || err2
    if (err) toast(err, 'error')
  })

  return {
    store,
    canWrite,
    isOnline,
    providers,
    activeSource,
    activeComicSource,
    shelfTitle,
    activeUnfoldCount: shelf.activeUnfoldCount,
    archiveOpen: shelf.archiveOpen,
    archiveUnfoldCount: shelf.archiveUnfoldCount,
    unifiedUnfoldCount: shelf.unifiedUnfoldCount,
    tagTrayExpanded: shelf.tagTrayExpanded,
    imageSearchPreviewUrl: imageSearch.searchImagePreviewUrl,
    isImageSearching: imageSearch.isSearching,
    isImageSearchAvailable: imageSearch.isAvailable,
    isImageSearchChecking: imageSearch.isChecking,
    handleImageDrop: imageSearch.handleDrop,
    clearImageSearch: imageSearch.clearImage,
    cameraBtnTooltip,
    onCameraClick,
    onCopyShareLink,
    onClearAllFilters,
    onFavoriteToggled,
    openComic,
    ...filter,
    ...shelfSearch,
  }
}
