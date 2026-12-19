<script setup lang="ts">
/**
 * @file ReaderFilmstrip.vue
 * @description 阅读器胶片预览轨组件（Filmstrip Scrubber / Reader Filmstrip）。
 *
 * 核心职责：
 * 1. 胶片卷轴抽屉（Filmstrip Drawer）：
 *    - 以半透明磨砂浮层（Overlay Scrim）覆盖在阅读器底边，主画卷视口 0 重排、0 颠簸；
 * 2. 章节专注轨与自适应跨度（Adaptive Scope）：
 *    - 单章节漫画一轨到底；多章节作品自动锁定当前话并提供跨话快速切换；
 * 3. 视窗注水与物理宽高比共享：
 *    - 实例化 useReaderHydration 并设定 bufferOverride 为 ±12，结合 O(log N) 二分收敛仅加载视窗邻近 WebP 缩略图；
 *    - 共享 useComicRatioPool 只读比例池供悬停画中画定盘，定尺寸胶片单元格未注水时由静默纸印骨架渲染；
 * 4. 组级光标框（Group-level Framing Cursor）：
 *    - 针对 1/2/4 页分屏，单页微缩独立平铺，通过朱砂金色高亮外框整体圈定当前分屏组；
 * 5. RTL 镜像流向（RTL Inverted Filmstrip Flow）：
 *    - 横向日漫模式下严格遵循 dir="rtl"，滑动方向与阅读流向 100% 吻合；
 * 6. 零胶水悬停画中画（ReaderHoverPreview 集成）：
 *    - 鼠标悬停单元格时防抖浮现单页画中画气泡。
 */

import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useResizeObserver, useTimeoutFn } from '@vueuse/core'
import { pageThumbUrl } from '@/api/client'
import { useReaderHydration, type OrderedGroup } from '@/composables/useReaderHydration'
import type { Chapter } from '@/types'
import type { ReaderMode } from '@/composables/useReaderSettings'
import AppButton from '@/components/AppButton.vue'
import ReaderHoverPreview from '@/components/reader/ReaderHoverPreview.vue'
import { binarySearchNearestIndex, clamp } from '@/utils/math'
import { prefersReducedMotion } from '@/utils/is'

const CLICK_NAVIGATION_LOCK_MS = 500
const ACTIVE_TILE_CENTER_DEBOUNCE_MS = 80
const HOVER_HIDE_DELAY_MS = 100
const HOVER_EDGE_PADDING_PX = 80
const RAIL_DRAG_THRESHOLD_PX = 5
const RAIL_DRAG_RESET_DELAY_MS = 120

const props = withDefaults(
  defineProps<{
    /** 抽屉展开状态 */
    open: boolean
    /** 漫画来源标识 */
    source: string
    /** 漫画编号标识 */
    sourceId: string
    /** 全局分屏分组列表 */
    orderedGroups: OrderedGroup[]
    /** 当前激活的分屏分组全局索引 */
    currentGroupIndex: number
    /** 当前全局页码 */
    currentPage: number
    /** 全书总页数 */
    total: number
    /** 阅读模式 */
    mode: ReaderMode
    /** 每屏页数 */
    pagesPerView: number
    /** 是否横向日漫右翻模式 */
    rtlHorizontal: boolean
    /** 漫画所有章节列表（多章节作品） */
    chapters?: Chapter[]
    /** 当前阅读的章节标识 */
    currentChapterId?: string | null
    /** 章节相对页码转换函数 */
    toLocalPage?: (p: number) => number
    /** 画页重装或分组变更后的缓存穿透版本标识 */
    pageCacheVersion?: string
  }>(),
  {
    chapters: () => [],
    currentChapterId: undefined,
    toLocalPage: undefined,
    pageCacheVersion: undefined,
  },
)

const emit = defineEmits<{
  selectGroup: [groupIndex: number]
  selectPage: [page: number]
  selectChapter: [chapterId: string]
  close: []
}>()

const comicKey = computed(() => `${props.source}/${props.sourceId}`)
const railEl = useTemplateRef<HTMLElement>('railEl')
const containerEl = useTemplateRef<HTMLElement>('containerEl')

// 1. 章节切片与作用域自适应
const currentChapter = computed<Chapter | null>(() => {
  if (!props.chapters || props.chapters.length === 0 || !props.currentChapterId) {
    return null
  }
  return props.chapters.find((c) => c.id === props.currentChapterId) ?? null
})

const currentChapterIndex = computed<number>(() => {
  if (!currentChapter.value || !props.chapters) return -1
  return props.chapters.findIndex((c) => c.id === currentChapter.value?.id)
})

const prevChapter = computed<Chapter | null>(() => {
  if (currentChapterIndex.value <= 0 || !props.chapters) return null
  return props.chapters[currentChapterIndex.value - 1] ?? null
})

const nextChapter = computed<Chapter | null>(() => {
  if (currentChapterIndex.value < 0 || !props.chapters) return null
  if (currentChapterIndex.value >= props.chapters.length - 1) return null
  return props.chapters[currentChapterIndex.value + 1] ?? null
})

/** 局限于当前章节或全本的分组切片（抽屉收起时短路返回空数组，避免后台重复过滤） */
const scopedGroups = computed<OrderedGroup[]>(() => {
  if (!props.open) return []
  const chap = currentChapter.value
  if (!chap) {
    return props.orderedGroups
  }
  const start = chap.start
  const end = chap.start + chap.page_count
  return props.orderedGroups.filter((g) => g.pages.some((p) => p >= start && p < end))
})

const scopedCurrentGroupIndex = computed<number>(() => {
  const groups = scopedGroups.value
  if (groups.length === 0) return 0
  const idx = groups.findIndex((g) => g.index === props.currentGroupIndex)
  if (idx >= 0) return idx
  if (props.currentGroupIndex >= props.orderedGroups.length) {
    // 位于卷末结尾卡片（End Card）时，锚定至最后一屏阅读组的视觉位置：
    // LTR 升序数组位于末尾，RTL 倒序数组位于索引 0
    return groups[0]!.index > groups[groups.length - 1]!.index ? 0 : groups.length - 1
  }
  return 0
})

/** 用户拖拽/滚轮漫游胶片轨后的视口中心组索引（scrollend 更新，切页或重开抽屉时重置回当前页） */
const scrolledAnchorIndex = ref<number | null>(null)
const hydrationAnchorIndex = computed<number>(
  () => scrolledAnchorIndex.value ?? scopedCurrentGroupIndex.value,
)

watch(
  [() => props.currentGroupIndex, () => props.currentChapterId, comicKey, () => props.open],
  () => {
    scrolledAnchorIndex.value = null
  },
)

// 2. 胶片轨注水视窗与宽高比共享池：默认锚定当前阅读页，漫游至远端缩略图时随 scrollend 视口中心平滑迁移注水窗
const { isGroupHydrated, getPageRatio, onPageImageReady } = useReaderHydration({
  orderedGroups: scopedGroups,
  currentGroupIndex: hydrationAnchorIndex,
  comicKey,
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
    const rtl = props.rtlHorizontal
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

// 4. 视口滚动居中锚定（精确物理像素居中，杜绝 scrollIntoView 在 absolute 抽屉中的失效偏差）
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
  nextTick(() => {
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
      const targetLeft = props.rtlHorizontal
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
  () => props.open,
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
  () => props.currentGroupIndex,
  () => {
    if (props.open && !isClickNavigating) {
      scheduleCenterActiveTile()
    }
  },
)

// 5. 画中画悬停气泡联动与防抖（120ms）
const hoverState = ref<{
  show: boolean
  page: number
  anchorX: number
  groupTip?: string
}>({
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

  // 边界钳位：保证画中画中心不超出胶片轨左右 80px 边缘
  const clampedX = clamp(
    centerX,
    HOVER_EDGE_PADDING_PX,
    containerRect.width - HOVER_EDGE_PADDING_PX,
  )

  let tip: string | undefined
  if (props.pagesPerView > 1 && group.pages.length > 1) {
    tip = `第 ${group.index + 1} 屏 · [${group.pages.map((p) => (props.toLocalPage ? props.toLocalPage(p) : p)).join('-')}]`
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
    const factor = props.rtlHorizontal ? 1 : -1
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

function onRailWheel(e: WheelEvent) {
  const rail = railEl.value
  if (!rail) return
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  const factor = props.rtlHorizontal ? -1 : 1
  rail.scrollLeft += delta * factor
}

function handleTileClick(group: OrderedGroup, page: number) {
  if (hasDragged) return
  cancelHideHover()
  hoverState.value.show = false
  lockClickNavigation()
  centerTileByGroupIndex(group.index, true)
  emit('selectGroup', group.index)
  emit('selectPage', page)
}

function handleThumbLoad(page: number, e: Event) {
  const img = e.target as HTMLImageElement
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    onPageImageReady(page, `${img.naturalWidth} / ${img.naturalHeight}`)
  }
}
</script>

<template>
  <Transition name="filmstrip-fade">
    <div v-if="open" class="filmstrip-backdrop" aria-hidden="true" @click="emit('close')" />
  </Transition>

  <Transition name="filmstrip-drawer">
    <div
      v-if="open"
      ref="containerEl"
      class="reader-filmstrip reader-glass"
      :data-mode="mode"
      :data-pages="pagesPerView"
      role="region"
      aria-label="分卷缩略胶卷"
      @contextmenu="onContextMenu"
    >
      <!-- 画中画悬停气泡 -->
      <ReaderHoverPreview
        :show="hoverState.show"
        :page="hoverState.page"
        :source="source"
        :source-id="sourceId"
        :anchor-x="hoverState.anchorX"
        :ratio="getPageRatio(hoverState.page)"
        :to-local-page="toLocalPage"
        :group-tip="hoverState.groupTip"
        :cache-version="pageCacheVersion"
        @image-ready="(page, ratio) => onPageImageReady(page, ratio)"
      />

      <!-- 顶栏元信息与控制 -->
      <header class="filmstrip-header">
        <div class="filmstrip-meta">
          <span class="filmstrip-label">胶片画卷</span>
          <span v-if="currentChapter" class="filmstrip-chapter-title truncate">
            {{ currentChapter.title || `第 ${currentChapter.index + 1} 话` }}
          </span>
          <span class="filmstrip-counter">
            {{ toLocalPage ? toLocalPage(currentPage) : currentPage }} / {{ total }}
          </span>
        </div>

        <div class="filmstrip-actions">
          <AppButton
            v-if="prevChapter"
            theme="reader"
            variant="ghost"
            size="xs"
            icon="arrow-left"
            class="filmstrip-chap-btn"
            aria-label="上一话胶卷"
            @click="emit('selectChapter', prevChapter.id)"
          >
            上一话
          </AppButton>
          <AppButton
            v-if="nextChapter"
            theme="reader"
            variant="ghost"
            size="xs"
            icon="arrow-right"
            icon-position="right"
            class="filmstrip-chap-btn"
            aria-label="下一话胶卷"
            @click="emit('selectChapter', nextChapter.id)"
          >
            下一话
          </AppButton>
          <AppButton
            theme="reader"
            variant="ghost"
            size="sm"
            shape="circle"
            icon="close"
            class="filmstrip-close-btn"
            aria-label="收起胶片轨"
            @click="emit('close')"
          />
        </div>
      </header>

      <!-- 核心胶片横向滚动轨 -->
      <nav
        ref="railEl"
        class="filmstrip-rail scrollbar-thin"
        :dir="rtlHorizontal ? 'rtl' : 'ltr'"
        tabindex="0"
        aria-label="微缩胶片列表"
        @scrollend.passive="onRailScrollEnd"
        @wheel.prevent.stop="onRailWheel"
        @pointerdown="onRailPointerDown"
        @pointermove="onRailPointerMove"
        @pointerup="onRailPointerUp"
        @pointercancel="onRailPointerUp"
        @lostpointercapture="onRailPointerUp"
        @contextmenu="onContextMenu"
      >
        <section
          v-for="(group, gIdx) in scopedGroups"
          :key="group.index"
          v-memo="[
            group.index === currentGroupIndex,
            group.pages.includes(currentPage) ? currentPage : -1,
            isGroupHydrated(gIdx),
            source,
            sourceId,
            pageCacheVersion,
            toLocalPage,
            group.pages,
            group.pages.length,
          ]"
          class="filmstrip-group"
          :data-group-index="group.index"
          :data-group-pages="group.pages.length"
          :data-group-active="group.index === currentGroupIndex"
          :data-hydrated="isGroupHydrated(gIdx) ? 'true' : undefined"
          :class="{ 'group-active': group.index === currentGroupIndex }"
        >
          <article
            v-for="page in group.pages"
            :key="page"
            class="filmstrip-tile"
            :data-page="page"
            :data-page-active="page === currentPage"
            :data-hydrated="isGroupHydrated(gIdx) ? 'true' : undefined"
            role="button"
            tabindex="0"
            :aria-label="`第 ${toLocalPage ? toLocalPage(page) : page} 页`"
            :aria-current="page === currentPage ? 'page' : undefined"
            @mouseenter="onTileHover($event, page, group)"
            @mouseleave="onTileLeave"
            @click="handleTileClick(group, page)"
            @keydown.enter.prevent="handleTileClick(group, page)"
            @keydown.space.prevent="handleTileClick(group, page)"
          >
            <img
              v-if="isGroupHydrated(gIdx)"
              :src="pageThumbUrl(source, sourceId, page, pageCacheVersion)"
              :alt="`第 ${toLocalPage ? toLocalPage(page) : page} 页缩略图`"
              class="tile-thumb"
              draggable="false"
              loading="lazy"
              decoding="async"
              @load="handleThumbLoad(page, $event)"
            />

            <span class="tile-badge" aria-hidden="true">
              {{ toLocalPage ? toLocalPage(page) : page }}
            </span>
          </article>
        </section>
      </nav>
    </div>
  </Transition>
</template>

<style scoped>
.filmstrip-backdrop {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-dropdown, 35) - 1);
  background: var(--reader-scrim-soft);
  cursor: pointer;
}

.reader-filmstrip {
  --_glass-bg: var(--reader-scrim-strong);
  --_glass-blur: 18px;
  --tile-w: 3.25rem;
  --tile-h: 4.25rem;
  /* contain-intrinsic-* 对应 content-box，按各组实际页数 [data-group-pages] 精确计算，覆盖多页模式下的单页封面/尾页 */
  --group-intrinsic-w: var(--tile-w);
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: var(--z-dropdown, 35);
  display: flex;
  flex-direction: column;
  border: 0;
  border-top: 1px solid var(--reader-line-strong);
  box-shadow: 0 -12px 36px var(--reader-backdrop);
  user-select: none;
  touch-action: pan-x;
}

.filmstrip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1-5) max(var(--space-4), env(safe-area-inset-right)) var(--space-1)
    max(var(--space-4), env(safe-area-inset-left));
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--reader-ink);
  border-bottom: 1px solid var(--reader-line-soft);
}

.filmstrip-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1 1 auto;
}

.filmstrip-label {
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--reader-accent);
  white-space: nowrap;
  flex-shrink: 0;
}

.filmstrip-chapter-title {
  min-width: 0;
  max-width: 12.5rem;
  color: var(--reader-ink);
}

.filmstrip-counter {
  color: var(--reader-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.filmstrip-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex-shrink: 0;
}

/* 核心滚动轨：显式点击居中由 JS 控制 smooth，拖拽与滚轮保持零粘滞跟手 */
.filmstrip-rail {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) max(var(--space-4), env(safe-area-inset-right))
    max(var(--space-2), env(safe-area-inset-bottom)) max(var(--space-4), env(safe-area-inset-left));
  overflow-x: auto;
  overflow-y: hidden;
  --_scrollbar-thumb: var(--reader-line);
}

/* 分屏成组与组级光标框：屏外未注水组按实际页数启用 content-visibility: auto 跳过布局/绘制；
   当前活跃组、已注水视窗组及交互态保持 visible，确保首屏即时渲染且不裁切悬停阴影与焦点环 (PITFALLS #7) */
.filmstrip-group {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px;
  border-radius: var(--radius-1);
  border: 2px solid transparent;
  transition:
    border-color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out);
  flex-shrink: 0;
  content-visibility: auto;
  contain-intrinsic-inline-size: auto var(--group-intrinsic-w);
  contain-intrinsic-block-size: auto var(--tile-h);
}

.filmstrip-group[data-group-pages='1'] {
  --group-intrinsic-w: var(--tile-w);
}

.filmstrip-group[data-group-pages='2'] {
  --group-intrinsic-w: calc(var(--tile-w) * 2 + var(--space-1));
}

.filmstrip-group[data-group-pages='3'] {
  --group-intrinsic-w: calc(var(--tile-w) * 3 + var(--space-1) * 2);
}

.filmstrip-group[data-group-pages='4'] {
  --group-intrinsic-w: calc(var(--tile-w) * 4 + var(--space-1) * 3);
}

.filmstrip-group:is([data-group-active='true'], [data-hydrated='true'], :hover, :focus-within) {
  content-visibility: visible;
}

/* 组级光标：朱砂金色装订线框 */
.filmstrip-group.group-active {
  border-color: var(--accent);
  background-color: --mix(var(--accent), 12%);
}

/* 单张胶片单元 */
.filmstrip-tile {
  position: relative;
  width: var(--tile-w);
  height: var(--tile-h);
  border-radius: var(--radius-1);
  overflow: hidden;
  background: var(--reader-page-bg);
  box-shadow: 0 2px 6px var(--reader-scrim);
  border: none;
  cursor: pointer;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transition:
    transform var(--duration-1) var(--ease-out),
    box-shadow var(--duration-1) var(--ease-out),
    outline-color var(--duration-1) var(--ease-out);
}

.filmstrip-tile:not([data-hydrated='true']) {
  background: linear-gradient(
    145deg,
    --mix(var(--reader-page-bg), 90%, var(--reader-ink)),
    var(--reader-page-bg)
  );
}

.filmstrip-tile:hover {
  transform: if(media(hover: hover): translateY(-2px); else: none);
  box-shadow: if(
    media(hover: hover): 0 4px 12px var(--reader-scrim-strong); else: 0 2px 6px var(--reader-scrim)
  );
}

.filmstrip-tile[data-page-active='true'] {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.filmstrip-tile:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tile-thumb {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.tile-badge {
  position: absolute;
  right: 2px;
  bottom: 2px;
  padding: 0 3px;
  border-radius: var(--radius-1);
  background: var(--reader-scrim-strong);
  color: var(--reader-ink);
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  line-height: 1.2;
}

.filmstrip-tile[data-page-active='true'] .tile-badge {
  background: var(--accent);
  color: var(--accent-contrast);
  font-weight: 600;
}

/* 抽屉平滑推展与收起动画 */
.filmstrip-drawer-enter-active,
.filmstrip-drawer-leave-active {
  transition:
    translate var(--duration-2) var(--ease-out),
    opacity var(--duration-2) var(--ease-out);
}

.filmstrip-drawer-enter-from,
.filmstrip-drawer-leave-to {
  translate: 0 100%;
  opacity: 0;
}

@media (width <= 680px) {
  .filmstrip-header {
    padding-inline: max(var(--space-3), env(safe-area-inset-left))
      max(var(--space-3), env(safe-area-inset-right));
  }

  .filmstrip-label {
    display: none;
  }

  .filmstrip-meta {
    gap: var(--space-1-5);
  }

  .filmstrip-chapter-title {
    max-width: none;
  }

  .filmstrip-actions {
    gap: var(--space-1);
  }

  .reader-filmstrip {
    --tile-w: 2.75rem;
    --tile-h: 3.625rem;
  }

  /* 视觉上保持紧凑单行；粗指针 44×44px 触控热区由 AppButton 内置 .touch-target / .touch-target--y 承担 */
  .filmstrip-chap-btn {
    padding-inline: var(--space-1-5);
    gap: var(--space-0-5);
  }

  .filmstrip-close-btn {
    --btn-size: 1.875rem;
    margin-inline-start: var(--space-1);
  }
}

.filmstrip-fade-enter-active,
.filmstrip-fade-leave-active {
  transition: opacity var(--duration-2) var(--ease-out);
}

.filmstrip-fade-enter-from,
.filmstrip-fade-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .filmstrip-fade-enter-active,
  .filmstrip-fade-leave-active {
    transition: none;
  }

  .filmstrip-drawer-enter-active,
  .filmstrip-drawer-leave-active {
    transition: opacity var(--duration-1) linear;
  }
  .filmstrip-drawer-enter-from,
  .filmstrip-drawer-leave-to {
    translate: 0 0;
  }
}
</style>
