/**
 * @file useReaderFilmstripInteraction.ts
 * @description 阅读器胶片预览轨交互状态机：滚动居中、拖拽漫游、迟滞注水同步与悬停画中画联动。
 *
 * 将 `ReaderFilmstrip.vue` 中的 DOM 交互与状态编排下沉到此组合式函数：
 * 1. 滚轮、桌面指针拖拽与选中页居中锁定；
 * 2. 基于 `useReaderHydration` 的视窗注水窗口随 `scrollend` 平滑迁移；
 * 3. 画中画悬停气泡防抖、容器边界钳位与 rAF 几何缓存失效；
 * 4. 缩略图加载完成后的宽高比回填。
 */

import {
  computed,
  nextTick,
  ref,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { useEventListener, useResizeObserver, useTimeoutFn } from '@vueuse/core'
import { useReaderHydration, type OrderedGroup } from '@/composables/useReaderHydration'
import { binarySearchNearestIndex, clamp } from '@/utils/math'
import { prefersReducedMotion } from '@/utils/is'

const CLICK_NAVIGATION_LOCK_MS = 500
const ACTIVE_TILE_CENTER_DEBOUNCE_MS = 80
const HOVER_HIDE_DELAY_MS = 100
const HOVER_EDGE_PADDING_PX = 80
const RAIL_DRAG_THRESHOLD_PX = 5
const RAIL_DRAG_RESET_DELAY_MS = 120

export interface FilmstripHoverState {
  show: boolean
  page: number
  anchorX: number
  groupTip?: string
}

export interface UseReaderFilmstripInteractionOptions {
  /** 当前章节或全本的分组切片 */
  scopedGroups: ComputedRef<OrderedGroup[]>
  /** 当前分组在切片内的相对索引 */
  scopedCurrentGroupIndex: ComputedRef<number>
  /** 当前激活的全局分组索引 */
  currentGroupIndex: MaybeRefOrGetter<number>
  /** 当前阅读章节标识 */
  currentChapterId: MaybeRefOrGetter<string | null | undefined>
  /** 当前漫画复合键 */
  comicKey: MaybeRefOrGetter<string>
  /** 抽屉开闭状态 */
  open: MaybeRefOrGetter<boolean>
  /** 每屏页数 */
  pagesPerView: MaybeRefOrGetter<number>
  /** 是否横向日漫右翻模式 */
  rtlHorizontal: MaybeRefOrGetter<boolean>
  /** 获取章节相对页码转换函数（避免函数值被误当 getter 调用） */
  getToLocalPage: () => ((page: number) => number) | undefined
  /** 胶片轨滚动容器模板引用 */
  railEl: Ref<HTMLElement | null>
  /** 胶片抽屉容器模板引用 */
  containerEl: Ref<HTMLElement | null>
  /** 选中分组回调 */
  onSelectGroup: (groupIndex: number) => void
  /** 选中页码回调 */
  onSelectPage: (page: number) => void
}

/**
 * 驱动胶片预览轨的滚动、拖拽、注水窗同步与悬停预览状态。
 *
 * @param options 宿主提供的分组切片、响应式输入、模板引用与选择回调
 * @returns 供模板绑定的事件处理器、悬停状态与注水查询函数
 */
export function useReaderFilmstripInteraction(options: UseReaderFilmstripInteractionOptions) {
  const { scopedGroups, scopedCurrentGroupIndex, railEl, containerEl } = options

  /** 用户拖拽/滚轮漫游胶片轨后的视口中心组索引（scrollend 更新，切页或重开抽屉时重置回当前页） */
  const scrolledAnchorIndex = ref<number | null>(null)
  const hydrationAnchorIndex = computed<number>(
    () => scrolledAnchorIndex.value ?? scopedCurrentGroupIndex.value,
  )

  watch(
    [
      () => toValue(options.currentGroupIndex),
      () => toValue(options.currentChapterId),
      () => toValue(options.comicKey),
      () => toValue(options.open),
    ],
    () => {
      scrolledAnchorIndex.value = null
    },
  )

  // 胶片轨注水视窗与宽高比共享池：默认锚定当前阅读页，漫游至远端缩略图时随 scrollend 视口中心平滑迁移注水窗
  const { isGroupHydrated, getPageRatio, onPageImageReady } = useReaderHydration({
    orderedGroups: scopedGroups,
    currentGroupIndex: hydrationAnchorIndex,
    comicKey: computed(() => toValue(options.comicKey)),
    bufferOverride: { forward: 12, backward: 12 },
  })

  function syncHydrationToRailViewport() {
    const rail = railEl.value
    const count = scopedGroups.value.length
    if (!rail || count === 0) return

    const railRect = rail.getBoundingClientRect()
    const children = rail.children
    if (railRect.width > 0 && children.length > 0) {
      const railCenter = railRect.left + railRect.width / 2
      const rtl = toValue(options.rtlHorizontal)
      const fallbackIdx = clamp(hydrationAnchorIndex.value, 0, children.length - 1)
      let measured = false
      const nearest = binarySearchNearestIndex(children.length, fallbackIdx, (idx) => {
        const child = children[idx]
        if (!child) return null
        const rect = child.getBoundingClientRect()
        if (rect.width <= 0) return null
        measured = true
        const intersects = railCenter >= rect.left && railCenter <= rect.right
        // RTL 下子元素从右向左排列（rect.right 随 idx 递减），取反投影为递增区间以复用 O(log N) 二分收敛
        return rtl
          ? { intersects, start: -rect.right, size: rect.width, target: -railCenter }
          : { intersects, start: rect.left, size: rect.width, target: railCenter }
      })
      if (measured) {
        scrolledAnchorIndex.value = clamp(nearest, 0, count - 1)
        return
      }
    }

    const maxScroll = Math.max(0, rail.scrollWidth - rail.clientWidth)
    if (maxScroll > 0) {
      const ratio = clamp(Math.abs(rail.scrollLeft) / maxScroll, 0, 1)
      scrolledAnchorIndex.value = clamp(Math.round(ratio * (count - 1)), 0, count - 1)
    }
  }

  function onRailScrollEnd() {
    syncHydrationToRailViewport()
  }

  // 视口滚动居中锚定（精确物理像素居中，杜绝 scrollIntoView 在 absolute 抽屉中的失效偏差）
  let isClickNavigating = false
  const { start: startClickNavTimer, stop: stopClickNavTimer } = useTimeoutFn(
    () => {
      isClickNavigating = false
    },
    CLICK_NAVIGATION_LOCK_MS,
    { immediate: false },
  )

  function lockClickNavigation() {
    isClickNavigating = true
    stopClickNavTimer()
    startClickNavTimer()
  }

  function centerTile(selector: string, smooth = true) {
    void nextTick(() => {
      const rail = railEl.value
      if (!rail) return
      const targetEl = rail.querySelector<HTMLElement>(selector)
      if (!targetEl) return

      const railRect = rail.getBoundingClientRect()
      const targetRect = targetEl.getBoundingClientRect()
      const hasGeometry = railRect.width > 0 && targetRect.width > 0
      const delta = hasGeometry
        ? targetRect.left + targetRect.width / 2 - (railRect.left + railRect.width / 2)
        : targetEl.offsetLeft - rail.clientWidth / 2 + targetEl.clientWidth / 2
      const behavior: ScrollBehavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto'

      if (typeof rail.scrollBy === 'function' && hasGeometry) {
        if (Math.abs(delta) > 1) {
          rail.scrollBy({
            left: delta,
            behavior,
          })
        }
      } else if (typeof rail.scrollTo === 'function') {
        const targetLeft = toValue(options.rtlHorizontal)
          ? rail.scrollLeft + delta
          : Math.max(0, rail.scrollLeft + delta)
        rail.scrollTo({
          left: targetLeft,
          behavior,
        })
      } else {
        rail.scrollLeft += delta
      }
    })
  }

  function centerTileByGroupIndex(groupIndex: number, smooth = true) {
    centerTile(`[data-group-index="${groupIndex}"]`, smooth)
  }

  function centerActiveTile(smooth = true) {
    centerTile('[data-group-active="true"]', smooth)
  }

  const { start: scheduleCenterActiveTile, stop: cancelCenterActiveTile } = useTimeoutFn(
    () => {
      centerActiveTile(true)
    },
    ACTIVE_TILE_CENTER_DEBOUNCE_MS,
    { immediate: false },
  )

  let cachedContainerRect: { left: number; width: number } | null = null

  function refreshContainerRect() {
    const container = containerEl.value
    if (!container) {
      cachedContainerRect = null
      return
    }
    const rect = container.getBoundingClientRect()
    cachedContainerRect = rect.width > 0 ? { left: rect.left, width: rect.width } : null
  }

  useResizeObserver(containerEl, () => {
    // 仅失效缓存，推迟至首次悬停时按需读取 getBoundingClientRect，消除抽屉展开时的 ForcedReflow
    cachedContainerRect = null
  })

  watch(
    () => toValue(options.open),
    (isOpen) => {
      cachedContainerRect = null
      cancelCenterActiveTile()
      if (isOpen) {
        centerActiveTile(false)
      }
    },
    { immediate: true },
  )

  watch(
    () => toValue(options.currentGroupIndex),
    () => {
      if (toValue(options.open) && !isClickNavigating) {
        scheduleCenterActiveTile()
      }
    },
  )

  // 画中画悬停气泡联动与防抖（120ms）
  const hoverState = ref<FilmstripHoverState>({
    show: false,
    page: 0,
    anchorX: 0,
    groupTip: undefined,
  })

  const { start: scheduleHideHover, stop: cancelHideHover } = useTimeoutFn(
    () => {
      hoverState.value.show = false
    },
    HOVER_HIDE_DELAY_MS,
    { immediate: false },
  )

  function onTileHover(e: MouseEvent, page: number, group: OrderedGroup) {
    cancelHideHover()
    const container = containerEl.value
    if (!container) return
    if (!cachedContainerRect) {
      refreshContainerRect()
    }
    const containerRect = cachedContainerRect ?? container.getBoundingClientRect()
    const tileRect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const centerX = tileRect.left + tileRect.width / 2 - containerRect.left

    // 边界钳位：保证画中画中心不超出胶片轨左右 80px 边缘（超窄容器退化为居中，避免 min > max）
    const edgePad = Math.min(HOVER_EDGE_PADDING_PX, containerRect.width / 2)
    const clampedX = clamp(centerX, edgePad, containerRect.width - edgePad)

    const toLocalPage = options.getToLocalPage()
    let tip: string | undefined
    if (toValue(options.pagesPerView) > 1 && group.pages.length > 1) {
      tip = `第 ${group.index + 1} 屏 · [${group.pages.map((p) => (toLocalPage ? toLocalPage(p) : p)).join('-')}]`
    }

    hoverState.value = {
      show: true,
      page,
      anchorX: clampedX,
      groupTip: tip,
    }
  }

  function onTileLeave() {
    scheduleHideHover()
  }

  function onContextMenu() {
    cancelHideHover()
    hoverState.value.show = false
  }

  let isDraggingRail = false
  let dragStartX = 0
  let dragScrollLeft = 0
  let hasDragged = false
  let activePointerId: number | null = null

  function onRailPointerDown(e: PointerEvent) {
    if (e.button !== 0) return
    // 触控端放行浏览器原生硬件加速平滑动量滚动，仅桌面鼠标接管拖拽漫游
    if (e.pointerType === 'touch') return
    const rail = railEl.value
    if (!rail) return
    isDraggingRail = true
    hasDragged = false
    dragStartX = e.clientX
    dragScrollLeft = rail.scrollLeft
    activePointerId = e.pointerId
    // 核心避坑：绝对不能在 pointerdown 时抢先调用 rail.setPointerCapture(e.pointerId)！
    // 现代浏览器在容器提前 capture 后，会将随后的原生 click 事件截胡重定向给 rail 容器，
    // 导致子元素 .filmstrip-tile 无法接收到原生 click 事件。
  }

  function onRailPointerMove(e: PointerEvent) {
    if (!isDraggingRail) return
    const rail = railEl.value
    if (!rail) return
    const diff = e.clientX - dragStartX
    if (!hasDragged && Math.abs(diff) > RAIL_DRAG_THRESHOLD_PX) {
      hasDragged = true
      // 仅在判定为真实位移拖拽后，才按需接管 Pointer Capture 确保平稳跟手
      if (activePointerId !== null && !rail.hasPointerCapture(activePointerId)) {
        try {
          rail.setPointerCapture(activePointerId)
        } catch {
          // Defensive: ignore InvalidPointerId if gesture ended abruptly
        }
      }
    }
    if (hasDragged) {
      const factor = toValue(options.rtlHorizontal) ? 1 : -1
      rail.scrollLeft = dragScrollLeft + diff * factor
    }
  }

  const { start: startDragResetTimer } = useTimeoutFn(
    () => {
      hasDragged = false
    },
    RAIL_DRAG_RESET_DELAY_MS,
    { immediate: false },
  )

  function onRailPointerUp() {
    if (!isDraggingRail) return
    isDraggingRail = false
    const rail = railEl.value
    if (rail && activePointerId !== null && rail.hasPointerCapture(activePointerId)) {
      try {
        rail.releasePointerCapture(activePointerId)
      } catch {
        // Ignored
      }
    }
    activePointerId = null
    if (hasDragged) {
      syncHydrationToRailViewport()
      startDragResetTimer()
    }
  }

  // 鼠标在轨道外抬起时 pointerup 不会命中 rail 自身，挂到 window 确保拖拽态必定清理
  useEventListener(['pointerup', 'pointercancel'], onRailPointerUp)

  function onRailWheel(e: WheelEvent) {
    const rail = railEl.value
    if (!rail) return
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    const factor = toValue(options.rtlHorizontal) ? -1 : 1
    rail.scrollLeft += delta * factor
  }

  function handleTileClick(group: OrderedGroup, page: number) {
    if (hasDragged) return
    cancelHideHover()
    hoverState.value.show = false
    lockClickNavigation()
    centerTileByGroupIndex(group.index, true)
    options.onSelectGroup(group.index)
    options.onSelectPage(page)
  }

  function handleThumbLoad(page: number, e: Event) {
    const img = e.target as HTMLImageElement
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      onPageImageReady(page, `${img.naturalWidth} / ${img.naturalHeight}`)
    }
  }

  return {
    hoverState,
    isGroupHydrated,
    getPageRatio,
    onPageImageReady,
    onRailScrollEnd,
    onRailWheel,
    onRailPointerDown,
    onRailPointerMove,
    onRailPointerUp,
    onContextMenu,
    onTileHover,
    onTileLeave,
    handleTileClick,
    handleThumbLoad,
  }
}
