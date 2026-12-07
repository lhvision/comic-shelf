<script setup lang="ts">
/**
 * @file ReaderViewport.vue
 * @description 阅读器画卷视口组件（承载纵向连续、纵向翻页、横向翻页三种排版模式与分屏画页渲染）。
 *
 * 核心职责：
 * 1. 物理滚动容器（`<section class="reader-scroll">`）承载与 DOM 节点挂载；
 * 2. 多屏分组（`orderedGroups`）与双联页（Spread）排版循环渲染；
 * 3. 单页图片（`ComicPageImage`）自适应装订与页脚页码指示；
 * 4. 结尾卡片（`ReaderEndCard`）在横向 RTL 日漫模式与常规模式下的分发；
 * 5. 抛出滚动、滚轮、鼠标移动与视图点击等高频视口交互事件。
 */

import { computed, useTemplateRef, watch, type CSSProperties } from 'vue'
import type { TargetBubble } from '@/components/ReaderBubbleOverlay.vue'
import ReaderSpread from '@/components/reader/ReaderSpread.vue'
import ReaderEndCard from '@/components/reader/ReaderEndCard.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { useReaderHydration, type OrderedGroup } from '@/composables/useReaderHydration'
import type { ReaderSettings } from '@/composables/useReaderSettings'
import type { ClarityLevel } from '@/composables/useZoomClarity'
import type { ZoomSettledViewport } from '@/composables/usePageZoom'
import type { LibrarySummary, Chapter, PageRecord } from '@/types'

export type { OrderedGroup }

/**
 * `ReaderViewport` 组件 Props 契约
 */
export interface ReaderViewportProps {
  /** 阅读器设置（排版模式、适应宽度/高度、每屏页数等） */
  settings: ReaderSettings
  /** 漫画数据源 Provider 名称 */
  source: string
  /** 漫画唯一 ID */
  sourceId: string
  /** 排序后的分屏分组列表（RTL 模式下已倒序） */
  orderedGroups: OrderedGroup[]
  /** 当前聚焦的分屏分组索引（0-based），用于惰性注水计算 */
  currentGroupIndex?: number
  /** 是否展示卷末完结卡片 */
  showEndCard: boolean
  /** 是否处于横向 RTL 日漫翻页模式 */
  rtlHorizontal: boolean
  /** 随机看板插画序号或路径（保证整本书加载占位一致） */
  loadingVariant: string | number
  /** 全局页码转分章本地页码函数 */
  toLocalPage: (page: number) => number
  /** 卷末接卷推荐藏书列表 */
  recommendations?: LibrarySummary[]
  /** 当前锁定的章节 ID（无则为整本全局），用于分章 DOM Key 隔离 */
  scopeId?: string | null
  /** 是否处于跨章节切换过渡中（禁用连击进入下一话按钮） */
  isSwitchingChapter?: boolean
  /** 待高亮呈现的目标气泡（来自台词检索等直接定位） */
  targetBubble?: TargetBubble | null
  /** 下一话章节元数据（若有下一话） */
  nextChapter?: Chapter | null
  /** 章节简写标题格式化函数 */
  chapterShortLabel?: (chapter: Chapter) => string
  /** 当前是否处于画页双击放大状态 */
  isZoomed?: boolean
  /** 当前处于放大态的画页页号（无则为 null） */
  zoomedPage?: number | null
  /** 当前放大画页平移落定后的视口快照（供 ZoomClarityCanvas 静态高精度重绘） */
  settledViewport?: ZoomSettledViewport | null
  /** 当前作品的画页清晰度增强档位（仅在放大态且非 'off' 时懒加载覆层画布） */
  clarityLevel?: ClarityLevel
  /** 获取画页放大变换样式 */
  getPageZoomStyle?: (page: number) => CSSProperties | undefined
  /** 按全局页码索引的画页元数据（ext / w / h），缺省时安全回退 */
  pageRecords?: Map<number, PageRecord>
  /** 自定义重装页缓存穿透版本（附带至 ?v=） */
  pageCacheVersion?: string
}

const props = defineProps<ReaderViewportProps>()

const emit = defineEmits<{
  /** 容器滚动事件 */
  scroll: [event: Event]
  /** 容器滚动结束事件（用于同步 ARIA 进度与触发邻域预解码） */
  scrollend: [event: Event]
  /** 容器滚轮事件 */
  wheel: [event: WheelEvent]
  /** 鼠标滑移事件（唤醒顶栏） */
  mousemove: [event: MouseEvent]
  /** 视口点击事件（切换顶栏显隐） */
  readerClick: [event: MouseEvent]
  /** 用户主动交互（触屏/按压） */
  userInteract: []
  /** 视口触控起点事件（供边界超拉换话判定） */
  touchStart: [event: TouchEvent]
  /** 视口触控结束事件（供边界超拉换话判定） */
  touchEnd: [event: TouchEvent]
  /** 单页图片加载就绪事件（用于连续模式微调定位） */
  pageReady: [page: number]
  /** 点击完结卡片返回详情页 */
  backToDetail: []
  /** 返回书架首页 */
  backToShelf: []
  /** 直接开读推荐作品 */
  selectComic: [source: string, sourceId: string]
  /** 查看推荐作品详情 */
  openComicDetail: [source: string, sourceId: string]
  /** 触达末页完成阅读事件 */
  completed: []
  /** 点击行内卡片进入下一话 */
  nextChapter: []
  /** 画页双击事件（触发放大/还原） */
  pageDblClick: [page: number, event: MouseEvent]
  /** 画页指针按下事件（平移拖拽开始或双触探测） */
  pagePointerDown: [page: number, event: PointerEvent]
  /** 画页指针移动事件（执行放大平移） */
  pagePointerMove: [page: number, event: PointerEvent]
  /** 画页指针抬起事件（结算平移或移动端双触） */
  pagePointerUp: [page: number, event: PointerEvent]
  /** 画页指针取消事件 */
  pagePointerCancel: [page: number, event: PointerEvent]
  /** 画页指针捕获丢失事件（兜底清理拖拽态） */
  pageLostPointerCapture: [page: number, event: PointerEvent]
}>()

const scrollEl = useTemplateRef<HTMLElement>('scrollEl')

const comicKey = computed(() => `${props.source}/${props.sourceId}`)
const activeGroupIndex = computed(() =>
  typeof props.currentGroupIndex === 'number' && Number.isFinite(props.currentGroupIndex)
    ? props.currentGroupIndex
    : 0,
)

const { isGroupHydrated, getPageRatio, onPageImageReady } = useReaderHydration({
  orderedGroups: computed(() => props.orderedGroups),
  currentGroupIndex: computed(() => props.currentGroupIndex),
  comicKey,
  targetBubble: computed(() => props.targetBubble),
  pagesPerView: computed(() => props.settings.pagesPerView),
})

const showPageFooter = computed(
  () => !props.settings.seamless || props.settings.mode !== 'vertical-continuous',
)

const zoomedGroupIndex = computed<number | null>(() => {
  const zp = props.zoomedPage
  if (zp == null) return null
  const target = props.orderedGroups.find((g) => g.pages.includes(zp))
  return target ? target.index : null
})

const activeZoomStyle = computed<CSSProperties | undefined>(() =>
  props.zoomedPage != null ? props.getPageZoomStyle?.(props.zoomedPage) : undefined,
)

const targetBubbleGroupIndex = computed<number | null>(() => {
  const bubble = props.targetBubble
  if (!bubble) return null
  const target = props.orderedGroups.find((g) => g.pages.includes(bubble.page))
  return target ? target.index : null
})

// 仅在放大态或横向翻页模式需要 preventDefault() 拦截默认滚动；
// 纵向非放大态恒定使用 passive: true，彻底解除合成线程滚动阻塞且无需随滚动中途反复拆装监听。
const wheelNeedsPreventDefault = computed(
  () => Boolean(props.isZoomed) || props.settings.mode === 'horizontal',
)

watch(
  [scrollEl, wheelNeedsPreventDefault],
  ([el, nonPassive], _prev, onCleanup) => {
    if (!el) return
    const onWheel = (event: WheelEvent) => emit('wheel', event)
    if (nonPassive) {
      el.addEventListener('wheel', onWheel, { passive: false })
    } else {
      el.addEventListener('wheel', onWheel, { passive: true })
    }
    onCleanup(() => {
      el.removeEventListener('wheel', onWheel)
    })
  },
  { immediate: true },
)

function handlePageImageReady(page: number, ratio?: string | null) {
  onPageImageReady(page, ratio)
  emit('pageReady', page)
}

function handlePageDblClick(page: number, event: MouseEvent) {
  emit('pageDblClick', page, event)
}

function handlePagePointerDown(page: number, event: PointerEvent) {
  emit('pagePointerDown', page, event)
}

function handlePagePointerMove(page: number, event: PointerEvent) {
  emit('pagePointerMove', page, event)
}

function handlePagePointerUp(page: number, event: PointerEvent) {
  emit('pagePointerUp', page, event)
}

function handlePagePointerCancel(page: number, event: PointerEvent) {
  emit('pagePointerCancel', page, event)
}

function handlePageLostPointerCapture(page: number, event: PointerEvent) {
  emit('pageLostPointerCapture', page, event)
}

defineExpose({
  /** 暴露滚动容器 DOM 引用供导航 Hook 执行物理滚动与定位 */
  scrollEl,
})
</script>

<template>
  <section
    ref="scrollEl"
    class="reader-scroll"
    aria-label="漫画画卷视口"
    :class="{ 'is-zoom-locked': isZoomed, 'scrollbar-none': settings.mode === 'horizontal' }"
    :data-mode="settings.mode"
    :data-pages="settings.pagesPerView"
    :data-direction="settings.direction"
    :data-seamless="
      settings.mode === 'vertical-continuous' && settings.seamless ? 'true' : undefined
    "
    tabindex="0"
    @scroll.passive="$emit('scroll', $event)"
    @scrollend.passive="$emit('scrollend', $event)"
    @touchstart.passive="
      $emit('userInteract');
      $emit('touchStart', $event)
    "
    @touchmove.passive="$emit('userInteract')"
    @touchend.passive="$emit('touchEnd', $event)"
    @pointerdown.passive="$emit('userInteract')"
    @mousemove="$emit('mousemove', $event)"
    @click="$emit('readerClick', $event)"
  >
    <ReaderEndCard
      v-if="rtlHorizontal && showEndCard"
      :key="`${source}/${sourceId}`"
      :snap="settings.mode !== 'vertical-continuous'"
      :group-index="showEndCard ? orderedGroups.length : undefined"
      class="reader-end-rtl"
      :recommendations="recommendations"
      @back="$emit('backToDetail')"
      @home="$emit('backToShelf')"
      @select="(src, sid) => $emit('selectComic', src, sid)"
      @detail="(src, sid) => $emit('openComicDetail', src, sid)"
      @completed="$emit('completed')"
    />

    <ReaderSpread
      v-for="group in orderedGroups"
      :key="`${scopeId || 'all'}-${group.index}`"
      :group="group"
      :hydrated="isGroupHydrated(group.index)"
      :priority-mode="
        group.index === activeGroupIndex
          ? 'active'
          : group.index === activeGroupIndex + 1
            ? 'next'
            : undefined
      "
      :fit="settings.fit"
      :show-footer="showPageFooter"
      :source="source"
      :source-id="sourceId"
      :loading-variant="loadingVariant"
      :page-cache-version="pageCacheVersion"
      :page-records="pageRecords"
      :to-local-page="toLocalPage"
      :get-page-ratio="getPageRatio"
      :zoomed-page="group.index === zoomedGroupIndex ? (zoomedPage ?? null) : null"
      :zoom-style="group.index === zoomedGroupIndex ? activeZoomStyle : undefined"
      :settled-viewport="group.index === zoomedGroupIndex ? (settledViewport ?? null) : null"
      :clarity-level="group.index === zoomedGroupIndex ? clarityLevel : undefined"
      :target-bubble="group.index === targetBubbleGroupIndex ? (targetBubble ?? null) : null"
      @page-ready="handlePageImageReady"
      @page-dbl-click="handlePageDblClick"
      @page-pointer-down="handlePagePointerDown"
      @page-pointer-move="handlePagePointerMove"
      @page-pointer-up="handlePagePointerUp"
      @page-pointer-cancel="handlePagePointerCancel"
      @page-lost-pointer-capture="handlePageLostPointerCapture"
    />

    <!-- 竖向连续条漫模式：流式行内章末过渡卡片（In-flow Chapter Transition） -->
    <div
      v-if="settings.mode === 'vertical-continuous' && nextChapter"
      class="reader-webtoon-chapter-end"
      data-chapter-end-card="true"
    >
      <div class="webtoon-chapter-end-card">
        <span class="webtoon-end-badge">本话完 · 继续向下滚动自动切换</span>
        <p class="webtoon-next-title">
          下一话：{{
            chapterShortLabel
              ? chapterShortLabel(nextChapter)
              : nextChapter.title || `第 ${nextChapter.index} 話`
          }}
        </p>
        <AppButton
          variant="primary"
          theme="reader"
          size="sm"
          type="button"
          class="webtoon-next-btn"
          :disabled="isSwitchingChapter"
          @click="$emit('nextChapter')"
        >
          <span>进入下一话</span>
          <template #suffix>
            <AppIcon name="arrow-right" size="xs" />
          </template>
        </AppButton>
      </div>
    </div>

    <ReaderEndCard
      v-if="!rtlHorizontal && showEndCard"
      :key="`${source}/${sourceId}`"
      :snap="settings.mode !== 'vertical-continuous'"
      :group-index="showEndCard ? orderedGroups.length : undefined"
      :recommendations="recommendations"
      @back="$emit('backToDetail')"
      @home="$emit('backToShelf')"
      @select="(src, sid) => $emit('selectComic', src, sid)"
      @detail="(src, sid) => $emit('openComicDetail', src, sid)"
      @completed="$emit('completed')"
    />
  </section>
</template>

<style scoped>
.reader-scroll {
  --pages-per-view: 1;
  --page-footer-h: 1.3125rem;
  position: relative;
  height: 100dvh;
  overflow-y: auto;
  overflow-x: hidden;
  overflow-anchor: none;
  background:
    radial-gradient(circle at 50% 0%, var(--reader-glow), transparent 38rem), var(--reader-bg);
  overscroll-behavior: contain;
  scroll-timeline-name: --reader-scroll;
  scroll-timeline-axis: block;
}

.reader-scroll[data-pages='1'] {
  --pages-per-view: 1;
}

.reader-scroll[data-pages='2'] {
  --pages-per-view: 2;
}

.reader-scroll[data-pages='4'] {
  --pages-per-view: 4;
}

.reader-scroll.is-zoom-locked {
  overflow: hidden !important;
  touch-action: none !important;
  user-select: none !important;
}

.reader-scroll.is-zoom-locked .reader-spread:has(.page-frame[data-zoomed='true']) {
  content-visibility: visible !important;
  contain: none !important;
  overflow: visible !important;
}

.reader-scroll.is-zoom-locked :deep(.reader-page:has(.page-frame[data-zoomed='true'])) {
  overflow: visible !important;
  animation: none !important;
}

.reader-scroll.is-zoom-locked :deep(.page-frame:not([data-zoomed='true'])),
.reader-scroll.is-zoom-locked .reader-webtoon-chapter-end,
.reader-scroll.is-zoom-locked :deep(.reader-end-card) {
  opacity: 0.35;
  pointer-events: none;
  transition: opacity var(--duration-2) var(--ease-out);
}

.reader-scroll[data-mode='vertical-paged'] .reader-spread,
.reader-scroll[data-mode='horizontal'] .reader-spread {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 100dvh;
  contain-intrinsic-inline-size: auto 100dvw;
}

/* 竖向连续模式（含无缝与非无缝）：严禁 content-visibility: auto / 100dvh（PITFALLS #111）与 contain: paint（PITFALLS #7），统一仅隔离 layout style */
.reader-scroll[data-mode='vertical-continuous'] .reader-spread {
  contain: layout style;
}

.reader-scroll[data-mode='vertical-continuous'][data-seamless='true'] :deep(.quiescent-paper) {
  border: none;
  box-shadow: none;
  border-radius: 0;
  background: var(--reader-bg);
}

/* ------------------------------ 竖向连续 ------------------------------ */
.reader-scroll[data-mode='vertical-continuous'] {
  display: block;
  scroll-snap-type: none;
}

.reader-scroll[data-mode='vertical-continuous'] .reader-spread {
  min-height: 0;
  display: grid;
  gap: var(--reader-gap-tight);
  grid-template-columns: repeat(var(--pages-per-view), minmax(0, 1fr));
  align-content: start;
  justify-items: center;
  padding: 0 var(--reader-gutter);
  max-width: var(--content-width);
  margin-inline: auto;
}

.reader-scroll[data-mode='vertical-continuous'] .reader-spread:first-child {
  padding-top: max(
    var(--reader-chrome-h),
    calc(var(--header-h) + env(safe-area-inset-top, 0px) + var(--space-2))
  );
}

.reader-scroll[data-mode='vertical-continuous'] .reader-spread:not(:first-child) {
  padding-top: var(--reader-gap);
}

.reader-scroll[data-mode='vertical-continuous'] .reader-spread:last-of-type {
  padding-bottom: max(var(--space-6), env(safe-area-inset-bottom, 0px));
}

/* 非无缝连续模式未注水页：以 padding-bottom 精确预留页脚空间（--space-2 + --page-footer-h = 29px），消除注水/脱水 CLS */
.reader-scroll[data-mode='vertical-continuous']:not([data-seamless='true'])
  :deep(.reader-page:not(.is-hydrated)) {
  padding-bottom: calc(var(--space-2) + var(--page-footer-h));
}

/* ---------------- 条漫无缝长卷模式（Webtoon Seamless） ---------------- */
.reader-scroll[data-mode='vertical-continuous'][data-seamless='true'] .reader-spread {
  gap: 0;
  padding-left: 0;
  padding-right: 0;
}

.reader-scroll[data-mode='vertical-continuous'][data-seamless='true']
  .reader-spread:not(:first-child) {
  padding-top: 0;
  margin-top: -1px; /* 亚像素微咬合，消除高 DPR 屏与浏览器缩放下的微缝漏光 */
}

.reader-scroll[data-mode='vertical-continuous'][data-seamless='true']
  :deep(.page-frame .comic-page-img) {
  box-shadow: none;
  background: transparent;
  vertical-align: bottom;
}

.reader-scroll[data-mode='vertical-continuous'][data-seamless='true']
  :deep(.page-frame .comic-page-image) {
  vertical-align: bottom;
}

.reader-scroll[data-mode='vertical-continuous'] :deep(.reader-page) {
  width: 100%;
  height: auto;
}

.reader-scroll[data-mode='vertical-continuous'] :deep(.page-frame) {
  height: auto;
}

/* 连续模式 适应宽度：全宽纵向下流 */
.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='width'] .comic-page-image),
.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='width'] .comic-page-img-frame) {
  width: 100%;
  height: auto;
}

.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='width'] .comic-page-img) {
  width: 100%;
  height: auto;
  max-width: 100%;
  max-height: none;
  object-fit: contain;
}

/* 连续模式 适应高度：高度受限，保持整页入目 */
.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='height'] .comic-page-image) {
  width: 100%;
  height: auto;
  display: flex;
  justify-content: center;
}

.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='height'] .quiescent-paper) {
  --_fit-max-h: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
  /* 与注水就绪态 .comic-page-img-frame 采用同一确定性宽度公式，消除自然高度矮于视口时的脱水/注水 CLS 跳变 */
  width: min(
    100%,
    var(--quiescent-w, 100%),
    calc(var(--_fit-max-h) * var(--quiescent-ratio-num, 0.72))
  );
  height: auto;
  min-height: 0;
  max-width: 100%;
  max-height: var(--_fit-max-h);
}

.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='height'] .comic-page-image[data-state='loading']),
.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='height'] .comic-page-image[data-state='error']) {
  --_fit-max-h: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
  width: min(
    100%,
    var(--page-w, var(--quiescent-w, 100%)),
    calc(var(--_fit-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num, 0.72)))
  );
  height: auto;
  min-height: 0;
  max-width: 100%;
  max-height: var(--_fit-max-h);
}

.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='height'] .comic-page-img-frame) {
  --_fit-max-h: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
  /* 已知宽高比时在 T=0 即锁定与就绪态 100% 相同的精确盒宽，消除加载期 auto/100% 环状依赖导致的 71×40 塌陷与 CLS；无比例时经 IACVT 回落 width: auto */
  width: min(
    100%,
    var(--page-w, var(--quiescent-w, 100%)),
    calc(var(--_fit-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num)))
  );
  height: auto;
  max-width: 100%;
  max-height: var(--_fit-max-h);
}

.reader-scroll[data-mode='vertical-continuous']
  :deep(.page-frame[data-fit='height'] .comic-page-img) {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
  object-fit: contain;
}

/* ------------------------------ 竖向翻页 ------------------------------ */
.reader-scroll[data-mode='vertical-paged'] {
  display: block;
  scroll-snap-type: y mandatory;
}

.reader-scroll[data-mode='vertical-paged'] .reader-spread {
  height: 100dvh;
  min-height: 100dvh;
  display: grid;
  gap: var(--reader-gap);
  grid-template-columns: repeat(var(--pages-per-view), minmax(0, 1fr));
  align-content: center;
  justify-items: center;
  padding: var(--reader-chrome-h) var(--reader-gutter) var(--space-4);
  scroll-snap-align: start;
  scroll-snap-stop: always;
  box-sizing: border-box;
}

/* ------------------------------ 横向翻页 ------------------------------ */
.reader-scroll[data-mode='horizontal'] {
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-snap-type: x mandatory;
  scroll-timeline-axis: inline;
}

.reader-scroll[data-mode='horizontal'] .reader-spread {
  flex: 0 0 100%;
  min-width: 100%;
  height: 100dvh;
  display: grid;
  gap: var(--reader-gap-tight);
  grid-template-columns: repeat(var(--pages-per-view), minmax(0, 1fr));
  align-content: center;
  justify-items: center;
  padding: var(--reader-chrome-h) var(--reader-gutter) var(--space-4);
  scroll-snap-align: start;
  scroll-snap-stop: always;
  box-sizing: border-box;
}

/* 日漫模式 (RTL) 多页排版：右起读 (2 | 1 开本) */
.reader-scroll[data-mode='horizontal'][data-direction='rtl'] .reader-spread,
.reader-scroll[data-mode='vertical-paged'][data-direction='rtl'] .reader-spread {
  direction: rtl;
}

.reader-scroll[data-mode='horizontal'][data-direction='rtl'] .reader-spread :deep(.reader-page),
.reader-scroll[data-mode='vertical-paged'][data-direction='rtl']
  .reader-spread
  :deep(.reader-page) {
  direction: ltr;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal']) :deep(.reader-page) {
  height: 100%;
  max-height: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
  width: 100%;
  justify-content: center;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal']) :deep(.page-frame) {
  flex: 1;
  height: 100%;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal'])
  :deep(.page-frame .comic-page-image) {
  width: 100%;
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal'])
  :deep(.page-frame .comic-page-img-frame) {
  --_paged-max-h: calc(
    100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v) - var(--space-2) -
      var(--page-footer-h)
  );
  width: min(
    100%,
    var(--page-w, var(--quiescent-w, 100%)),
    calc(var(--_paged-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num)))
  );
  height: auto;
  max-width: 100%;
  max-height: 100%;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal'])
  :deep(.page-frame .comic-page-img) {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

/* ---------------- 连续模式页面进场（原生 view-timeline 驱动） ----------------
   双引擎（Chromium 139+ & Safari/iOS 27.3+）原生支持 view()，提供微位移与淡入（≤6px）提升翻阅物理质感；
   采用 entry 0% entry 100% 覆盖区间，确保超高条漫切页也能稳定过渡；
   并在 prefers-reduced-motion: reduce 下静默禁用。 */
@media (prefers-reduced-motion: no-preference) {
  .reader-scroll[data-mode='vertical-continuous']:not([data-seamless='true']):not(.is-zoom-locked)
    :deep(.reader-page.is-hydrated) {
    animation-name: reader-page-appear;
    animation-duration: auto;
    animation-timing-function: var(--ease-out);
    animation-fill-mode: both;
    animation-timeline: view();
    animation-range: entry 0% entry 100%;
  }

  @keyframes reader-page-appear {
    from {
      opacity: 0.15;
      transform: translateY(6px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
}

/* ---------------- 连续条漫模式流式行内收尾卡片 ---------------- */
.reader-webtoon-chapter-end {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: var(--space-8) var(--reader-gutter) clamp(6rem, 25dvh, 16rem);
  width: 100%;
  box-sizing: border-box;
}

.webtoon-chapter-end-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-3);
  padding: var(--space-6) var(--space-8);
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-3);
  background: var(--reader-surface);
  box-shadow: var(--shadow-3);
  max-width: min(calc(100vw - var(--space-6) * 2), 26rem);
  width: 100%;
  box-sizing: border-box;
}

.webtoon-end-badge {
  display: inline-flex;
  align-items: center;
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-pill);
  background: --mix(var(--reader-accent), 18%);
  color: var(--reader-accent);
  border: 1px solid --mix(var(--reader-accent), 35%);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  letter-spacing: 0.1em;
}

.webtoon-next-title {
  color: var(--reader-ink);
  font-family: var(--font-body);
  font-size: var(--text-sm);
  font-weight: 500;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
