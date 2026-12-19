/**
 * @file useReaderCompletion.ts
 * @description 阅读器完读卡片、相关推荐与书架跳转编排。
 *
 * 遵循 docs/agents/frontend.md 规范：
 * - 纯领域逻辑组合式函数；
 * - 聚合完读进度保存、智能相关推荐与跨作品直达路由。
 */

import { computed, onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { useLibraryStore } from '@/stores/library'
import { useAuth } from '@/composables/useAuth'
import { scheduleBackgroundTask } from '@/composables/useIdlePrefetch'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useReaderRecommendations } from '@/composables/useReaderRecommendations'
import type { ComicDetail } from '@/types'

const IDLE_LIBRARY_LOAD_DELAY_MS = 2500

export interface UseReaderCompletionOptions {
  /** 漫画来源渠道 */
  source: Ref<string>
  /** 漫画车号 ID */
  sourceId: Ref<string>
  /** 漫画完整详情引用 */
  detail: Ref<ComicDetail | null>
  /** 全书/全话总页数 */
  total: Ref<number>
  /** 上次阅读进度页码 */
  lastRead: Ref<number>
  /** 是否接近末页或开启悬浮窗（未提供时默认即时准备） */
  shouldPrepare?: Ref<boolean>
}

export function useReaderCompletion(options: UseReaderCompletionOptions) {
  const { source, sourceId, detail, total, lastRead, shouldPrepare } = options
  const router = useRouter()
  const libraryStore = useLibraryStore()
  const { userId, isDirectPass, checking, authRequired, authenticated } = useAuth()
  const { broadcastLocalChange } = useSystemEvents()

  const isPrepareActive = computed(() => (shouldPrepare ? shouldPrepare.value : true))
  const canLoadLibrary = computed(
    () => !checking.value && !isDirectPass.value && (!authRequired.value || authenticated.value),
  )

  let isMounted = false
  let cancelDeferredLoadTask: (() => void) | null = null

  function cancelDeferredLoad() {
    cancelDeferredLoadTask?.()
    cancelDeferredLoadTask = null
  }

  function ensureLibraryLoaded() {
    if (libraryStore.items.length === 0 && canLoadLibrary.value) {
      cancelDeferredLoad()
      void libraryStore.load()
    }
  }

  function scheduleOrLoadLibrary() {
    if (!isMounted || libraryStore.items.length > 0 || !canLoadLibrary.value) return
    if (isPrepareActive.value) {
      ensureLibraryLoaded()
      return
    }
    if (cancelDeferredLoadTask) return
    // 首屏非末页场景将书库元数据预取延后到空闲后台任务，避免抢占首张画页 LCP 带宽
    cancelDeferredLoadTask = scheduleBackgroundTask(
      () => {
        cancelDeferredLoadTask = null
        ensureLibraryLoaded()
      },
      {
        delay: IDLE_LIBRARY_LOAD_DELAY_MS,
        timeout: IDLE_LIBRARY_LOAD_DELAY_MS,
      },
    )
  }

  onMounted(() => {
    isMounted = true
    scheduleOrLoadLibrary()
  })

  watch(checking, (isChecking) => {
    if (isChecking) {
      cancelDeferredLoad()
      return
    }
    scheduleOrLoadLibrary()
  })

  watch(isPrepareActive, (active) => {
    if (active) ensureLibraryLoaded()
  })

  onBeforeUnmount(() => {
    isMounted = false
    cancelDeferredLoad()
  })

  const recommendTarget = computed(() => {
    if (!isPrepareActive.value || !detail.value?.meta) return null
    return {
      source: source.value,
      source_id: sourceId.value,
      authors: detail.value.meta.authors,
      works: detail.value.meta.works,
      tags: detail.value.meta.tags,
    }
  })

  const { recommendations: rawRecommendations } = useReaderRecommendations(
    recommendTarget,
    computed(() => libraryStore.items),
    3,
  )
  const recommendations = computed(() => (isDirectPass.value ? [] : rawRecommendations.value))

  function onReaderCompleted() {
    const finalPage = detail.value?.meta.page_count ?? total.value
    if (finalPage > 0) {
      lastRead.value = finalPage
      libraryStore.setReadingProgressLocal(source.value, sourceId.value, finalPage, userId.value)
      broadcastLocalChange({
        action: 'reading_progress_changed',
        source: source.value,
        source_id: sourceId.value,
        last_page: finalPage,
        timestamp: Date.now(),
      })
    }
  }

  function onSelectComic(nextSource: string, nextSourceId: string) {
    const item = libraryStore.byId(nextSource, nextSourceId)
    const targetPage =
      item?.last_page && item.last_page > 0 && item.last_page < item.page_count ? item.last_page : 1
    void router.push({
      name: 'reader',
      params: { source: nextSource, sourceId: nextSourceId, page: targetPage },
    })
  }

  function onOpenComicDetail(nextSource: string, nextSourceId: string) {
    void router.push({
      name: 'comic-detail',
      params: { source: nextSource, sourceId: nextSourceId },
    })
  }

  function onBackToShelf() {
    if (isDirectPass.value) {
      void router.push({
        name: 'comic-detail',
        params: { source: source.value, sourceId: sourceId.value },
      })
    } else {
      void router.push('/')
    }
  }

  const libraryItems = computed(() => (isDirectPass.value ? [] : libraryStore.items))

  return {
    recommendations,
    libraryItems,
    isDirectPass,
    onReaderCompleted,
    onSelectComic,
    onOpenComicDetail,
    onBackToShelf,
  }
}
