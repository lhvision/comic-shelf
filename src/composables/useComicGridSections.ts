/**
 * @file useComicGridSections.ts
 * @description 书架网格分区折叠、流式加载与卷末归档抽屉状态机。
 *
 * 将 `ComicGrid.vue` 中三类展现形态（未读/在读双分区、卷末归档专匣、单网格退化模式）的
 * 分批增量折叠、流式触底加载、数量模型同步与“追加分页自动展批”等状态逻辑下沉到此组合式函数，
 * 让网格组件只负责 DOM 编排、模板引用与样式呈现。
 */

import {
  computed,
  onBeforeUnmount,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { useIntersectionObserver } from '@vueuse/core'
import type { LibrarySummary } from '@/types'
import { isCompletedComic } from '@/utils/is'
import { usePaginationFold, DEFAULT_LOAD_ALL_CAP } from '@/composables/usePaginationFold'

const SENTINEL_OBSERVER_ROOT_MARGIN = '300px 0px'
const SENTINEL_RECHECK_DISTANCE_PX = 600

export interface UseComicGridSectionsOptions {
  /** 书库条目列表（只读输入） */
  items: MaybeRefOrGetter<LibrarySummary[]>
  /** 是否为最近收录排序（用于区分未读/已读双分区） */
  isRecentSort: MaybeRefOrGetter<boolean>
  /** 是否处于骨架加载态 */
  loading: MaybeRefOrGetter<boolean>
  /** 服务端是否正在加载更多 */
  loadingMore: MaybeRefOrGetter<boolean>
  /** 服务端是否仍有更多页数据 */
  hasMore: MaybeRefOrGetter<boolean>
  /** 每批增量渲染本数 */
  batchStep: MaybeRefOrGetter<number>
  /** 流式加载安全刹车阈值 */
  brakeThreshold: MaybeRefOrGetter<number>
  /** 服务端总条目数 */
  totalCount: MaybeRefOrGetter<number | undefined>
  /** 网格外层容器模板引用（收起时回滚目标） */
  gridWrapEl: Ref<HTMLElement | null>
  /** 卷末归档抽屉模板引用（归档收起时回滚目标） */
  archiveDrawerEl: Ref<HTMLElement | null>
  /** 未读分区触底侦测桩模板引用 */
  activeSentinelEl: Ref<HTMLElement | null>
  /** 单网格模式触底侦测桩模板引用 */
  unifiedSentinelEl: Ref<HTMLElement | null>
  /** 卷末归档专匣开闭模型 */
  archiveOpen: Ref<boolean>
  /** 未读分区已展示数量模型 */
  activeCount: Ref<number | undefined>
  /** 归档分区已展示数量模型 */
  archiveCount: Ref<number | undefined>
  /** 单网格模式已展示数量模型 */
  unifiedCount: Ref<number | undefined>
  /** 请求宿主向服务端拉取下一页 */
  onLoadMore: () => void
  /** 请求宿主全量拉取剩余页 */
  onLoadAll: () => void
}

/**
 * 驱动 ComicGrid 的分区折叠与流式加载状态机。
 *
 * @param options 宿主提供的响应式输入、模板引用与加载回调
 * @returns 供模板直接消费的分区数据、折叠操作与加载触发器
 */
export function useComicGridSections(options: UseComicGridSectionsOptions) {
  const {
    gridWrapEl,
    archiveDrawerEl,
    activeSentinelEl,
    unifiedSentinelEl,
    archiveOpen,
    activeCount,
    archiveCount,
    unifiedCount,
    onLoadMore,
    onLoadAll,
  } = options

  const isCompleted = isCompletedComic
  const itemsValue = computed(() => toValue(options.items))

  // 未读/在读藏书与已读完藏书在最近排序下分离
  const activeComics = computed(() =>
    toValue(options.isRecentSort)
      ? itemsValue.value.filter((item) => !isCompleted(item))
      : itemsValue.value,
  )

  const completedComics = computed(() =>
    toValue(options.isRecentSort) ? itemsValue.value.filter((item) => isCompleted(item)) : [],
  )

  const completedCount = computed(() => completedComics.value.length)

  const allCompleted = computed(
    () =>
      toValue(options.isRecentSort) &&
      itemsValue.value.length > 0 &&
      itemsValue.value.every(isCompleted),
  )

  // 双分区模式：在最近收录排序下，同时存在未读和已读书籍时启用
  const isSplitMode = computed(
    () =>
      toValue(options.isRecentSort) &&
      activeComics.value.length > 0 &&
      completedComics.value.length > 0,
  )

  function toggleArchive() {
    archiveOpen.value = !archiveOpen.value
  }

  // 1. 未读区分批状态
  const {
    visibleItems: visibleActiveItems,
    remainingCount: remainingActiveCount,
    canCollapse: canCollapseActiveRaw,
    visibleCount: activeVisibleCount,
    isBraked: isBrakedActive,
    loadMore: loadMoreActive,
    loadAll: loadAllActive,
    releaseBrake: releaseBrakeActive,
    collapse: collapseActive,
    reset: resetActive,
  } = usePaginationFold({
    items: activeComics,
    step: () => toValue(options.batchStep),
    initialVisibleCount: () => activeCount.value,
    brakeThreshold: () => toValue(options.brakeThreshold),
    totalCount: () => (isSplitMode.value ? undefined : toValue(options.totalCount)),
    scrollTarget: gridWrapEl,
    onChange: (count) => {
      activeCount.value = count
    },
  })
  const canCollapseActive = computed(() => canCollapseActiveRaw.value)

  // 2. 卷末归档专匣状态
  const {
    visibleItems: visibleArchiveItems,
    remainingCount: remainingArchiveCount,
    canCollapse: canCollapseArchive,
    visibleCount: archiveVisibleCount,
    loadMore: loadMoreArchive,
    loadAll: loadAllArchive,
    collapse: collapseArchive,
    reset: resetArchive,
  } = usePaginationFold({
    items: completedComics,
    step: () => toValue(options.batchStep),
    initialVisibleCount: () => archiveCount.value,
    brakeThreshold: () => toValue(options.brakeThreshold),
    scrollTarget: archiveDrawerEl,
    onChange: (count) => {
      archiveCount.value = count
    },
  })

  // 3. 全局单网格（非 splitMode 时：如全已读、全未读、非最近收录）
  const {
    visibleItems: rawVisibleItems,
    remainingCount,
    canCollapse: canCollapseRaw,
    visibleCount: unifiedVisibleCount,
    isBraked: isBrakedUnified,
    loadMore,
    loadAll,
    releaseBrake: releaseBrakeUnified,
    collapse,
    reset: resetUnified,
  } = usePaginationFold({
    items: itemsValue,
    step: () => toValue(options.batchStep),
    initialVisibleCount: () => unifiedCount.value,
    brakeThreshold: () => toValue(options.brakeThreshold),
    totalCount: () => toValue(options.totalCount),
    scrollTarget: gridWrapEl,
    onChange: (count) => {
      unifiedCount.value = count
    },
  })

  useIntersectionObserver(
    activeSentinelEl,
    ([entry]) => {
      if (entry?.isIntersecting && !toValue(options.loading) && !toValue(options.loadingMore)) {
        triggerActiveStreamLoad()
      }
    },
    { rootMargin: SENTINEL_OBSERVER_ROOT_MARGIN },
  )

  useIntersectionObserver(
    unifiedSentinelEl,
    ([entry]) => {
      if (entry?.isIntersecting && !toValue(options.loading) && !toValue(options.loadingMore)) {
        triggerUnifiedStreamLoad()
      }
    },
    { rootMargin: SENTINEL_OBSERVER_ROOT_MARGIN },
  )

  function triggerActiveStreamLoad() {
    if (isBrakedActive.value) return

    if (visibleActiveItems.value.length < activeComics.value.length) {
      loadMoreActive()
    } else if (toValue(options.hasMore)) {
      onLoadMore()
    }
  }

  function triggerUnifiedStreamLoad() {
    if (isBrakedUnified.value) return

    if (visibleItems.value.length < itemsValue.value.length) {
      loadMore()
    } else if (toValue(options.hasMore)) {
      onLoadMore()
    }
  }

  const isExpandingAllActive = ref(false)
  const isExpandingAllUnified = ref(false)

  function onCollapseActive() {
    isExpandingAllActive.value = false
    collapseActive()
  }

  function onCollapseUnified() {
    isExpandingAllUnified.value = false
    collapse()
  }

  function handleContinueActive() {
    if (isBrakedActive.value) {
      releaseBrakeActive(toValue(options.batchStep) * 2)
    } else {
      loadMoreActive()
    }
    if (visibleActiveItems.value.length >= activeComics.value.length && toValue(options.hasMore)) {
      onLoadMore()
    }
  }

  function handleLoadAllActive() {
    isExpandingAllActive.value = true
    loadAllActive(DEFAULT_LOAD_ALL_CAP)
    if (toValue(options.hasMore)) {
      onLoadAll()
    }
  }

  function handleContinueUnified() {
    if (isBrakedUnified.value) {
      releaseBrakeUnified(toValue(options.batchStep) * 2)
    } else {
      loadMore()
    }
    if (visibleItems.value.length >= itemsValue.value.length && toValue(options.hasMore)) {
      onLoadMore()
    }
  }

  function handleLoadAllUnified() {
    isExpandingAllUnified.value = true
    loadAll(DEFAULT_LOAD_ALL_CAP)
    if (toValue(options.hasMore)) {
      onLoadAll()
    }
  }

  function handleLoadAllArchive() {
    loadAllArchive(DEFAULT_LOAD_ALL_CAP)
  }

  const visibleItems = computed(() => rawVisibleItems.value)
  const canCollapse = computed(() => canCollapseRaw.value)

  watch(activeCount, (count) => {
    if (count !== undefined && count !== activeVisibleCount.value) {
      resetActive(count)
    }
  })
  watch(archiveCount, (count) => {
    if (count !== undefined && count !== archiveVisibleCount.value) {
      resetArchive(count)
    }
  })
  watch(unifiedCount, (count) => {
    if (count !== undefined && count !== unifiedVisibleCount.value) {
      resetUnified(count)
    }
  })

  watch(isSplitMode, (isSplit, wasSplit) => {
    if (isSplit && !wasSplit) {
      if (activeVisibleCount.value < unifiedVisibleCount.value) {
        activeVisibleCount.value = Math.min(activeComics.value.length, unifiedVisibleCount.value)
        activeCount.value = activeVisibleCount.value
      }
    }
  })

  function hasItemOverlap(oldItems: LibrarySummary[], newItems: LibrarySummary[]): boolean {
    const newKeys = new Set<string>()
    for (let i = 0; i < newItems.length; i++) {
      const n = newItems[i]
      if (n) newKeys.add(`${n.source}:${n.source_id}`)
    }
    for (let i = 0; i < oldItems.length; i++) {
      const old = oldItems[i]
      if (old && newKeys.has(`${old.source}:${old.source_id}`)) return true
    }
    return false
  }

  // 当数据源发生变化时：
  // 1. 若为增量分页加载（append），自动向外顺延展现新拉取的批次，解决第二页加载后仍不渲染问题；
  // 2. 若为全新查询/筛选变更，收拢全量展开态并重置可见数；
  // 3. 若为原地状态更新且当前可见数越界，进行安全钳制。
  watch(itemsValue, (newItems, oldItems) => {
    const batchStep = toValue(options.batchStep)
    const isAppend =
      oldItems.length > 0 &&
      newItems.length > oldItems.length &&
      (toValue(options.loadingMore) ||
        (newItems[0]?.source === oldItems[0]?.source &&
          newItems[0]?.source_id === oldItems[0]?.source_id) ||
        hasItemOverlap(oldItems, newItems))

    if (isAppend) {
      const oldActiveCount = oldItems.filter((i) => !isCompleted(i)).length
      if (isExpandingAllActive.value) {
        loadAllActive(DEFAULT_LOAD_ALL_CAP)
      } else {
        // 用户滚动触发新一页加载到达后，自动向外展开新拉取的整批条目
        const addedActive = Math.max(batchStep, activeComics.value.length - oldActiveCount)
        activeVisibleCount.value = Math.min(
          activeComics.value.length,
          activeVisibleCount.value + addedActive,
        )
        activeCount.value = activeVisibleCount.value
      }

      if (isExpandingAllUnified.value) {
        loadAll(DEFAULT_LOAD_ALL_CAP)
      } else {
        // 单网格模式下同理
        const addedUnified = Math.max(batchStep, newItems.length - oldItems.length)
        unifiedVisibleCount.value = Math.min(
          newItems.length,
          unifiedVisibleCount.value + addedUnified,
        )
        unifiedCount.value = unifiedVisibleCount.value
      }
    } else {
      isExpandingAllActive.value = false
      isExpandingAllUnified.value = false
      if (activeCount.value === undefined) {
        resetActive()
        resetArchive()
        resetUnified()
      } else {
        if (activeVisibleCount.value > activeComics.value.length) {
          resetActive(Math.max(batchStep, activeComics.value.length))
        }
        if (archiveVisibleCount.value > completedComics.value.length) {
          resetArchive(Math.max(batchStep, completedComics.value.length))
        }
        if (unifiedVisibleCount.value > newItems.length) {
          resetUnified(Math.max(batchStep, newItems.length))
        }
      }
    }
  })

  let sentinelRecheckRaf: number | null = null

  function cancelSentinelRecheck() {
    if (sentinelRecheckRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(sentinelRecheckRaf)
      sentinelRecheckRaf = null
    }
  }

  onBeforeUnmount(cancelSentinelRecheck)

  watch(
    () => toValue(options.loadingMore),
    (loadingMore, prevLoadingMore) => {
      if (prevLoadingMore && !loadingMore) {
        if (!toValue(options.hasMore)) {
          isExpandingAllActive.value = false
          isExpandingAllUnified.value = false
        }
        // 流式加载结束后安排到下一帧 rAF 测量触底桩，避免在 DOM 变更后同步强制重排
        cancelSentinelRecheck()
        const checkSentinel = () => {
          sentinelRecheckRaf = null
          if (isSplitMode.value && activeSentinelEl.value) {
            const rect = activeSentinelEl.value.getBoundingClientRect()
            if (rect.top <= window.innerHeight + SENTINEL_RECHECK_DISTANCE_PX) {
              triggerActiveStreamLoad()
            }
          } else if (!isSplitMode.value && unifiedSentinelEl.value) {
            const rect = unifiedSentinelEl.value.getBoundingClientRect()
            if (rect.top <= window.innerHeight + SENTINEL_RECHECK_DISTANCE_PX) {
              triggerUnifiedStreamLoad()
            }
          }
        }
        if (typeof requestAnimationFrame === 'function') {
          sentinelRecheckRaf = requestAnimationFrame(checkSentinel)
        } else {
          checkSentinel()
        }
      }
    },
  )

  return {
    activeComics,
    completedComics,
    completedCount,
    allCompleted,
    isSplitMode,
    toggleArchive,
    visibleActiveItems,
    remainingActiveCount,
    canCollapseActive,
    isBrakedActive,
    handleContinueActive,
    handleLoadAllActive,
    onCollapseActive,
    visibleArchiveItems,
    remainingArchiveCount,
    canCollapseArchive,
    loadMoreArchive,
    handleLoadAllArchive,
    collapseArchive,
    visibleItems,
    remainingCount,
    canCollapse,
    isBrakedUnified,
    handleContinueUnified,
    handleLoadAllUnified,
    onCollapseUnified,
  }
}
