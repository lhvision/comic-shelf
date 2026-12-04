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

import { computed, defineAsyncComponent, useTemplateRef, type CSSProperties } from 'vue'
import { pageFileUrl } from '@/api/client'
import ComicPageImage from '@/components/ComicPageImage.vue'
import ReaderBubbleOverlay, { type TargetBubble } from '@/components/ReaderBubbleOverlay.vue'
import ReaderEndCard from '@/components/reader/ReaderEndCard.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { useReaderHydration, type OrderedGroup } from '@/composables/useReaderHydration'
import type { ReaderSettings } from '@/composables/useReaderSettings'
import type { ClarityLevel } from '@/composables/useZoomClarity'
import type { ZoomSettledViewport } from '@/composables/usePageZoom'
import type { LibrarySummary, Chapter, PageRecord } from '@/types'

const ZoomClarityCanvas = defineAsyncComponent(
  () => import('@/components/reader/ZoomClarityCanvas.vue'),
)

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
})

function getPageSrc(page: number): string {
  const rec = props.pageRecords?.get(page)
  return pageFileUrl(props.source, props.sourceId, page, {
    ext: rec?.ext,
    v: props.pageCacheVersion,
  })
}

function getFrameStyle(page: number): CSSProperties | undefined {
  // 仅向下传递 --quiescent-ratio CSS 变量供静默占位 (.quiescent-paper) 与加载/错误态 (.comic-page-image) 继承，
  // 绝不在 .page-frame 上写死 aspect-ratio，既保证异构比例加载后自由撑开，又实现批量解码零父级 VDOM 重算
  const rec = props.pageRecords?.get(page)
  const ratio =
    rec?.w && rec?.h && rec.w > 0 && rec.h > 0 ? `${rec.w} / ${rec.h}` : getPageRatio(page)
  return ratio ? ({ '--quiescent-ratio': ratio } as CSSProperties) : undefined
}

function getPagePriority(
  groupIndex: number,
  pageIndexInGroup: number,
): 'high' | 'default' | undefined {
  if (groupIndex === activeGroupIndex.value) {
    // 仅当前视口活跃屏最多前 2 页享有 fetchpriority="high"，避免多图争抢 LCP 带宽
    return pageIndexInGroup < 2 ? 'high' : 'default'
  }
  if (groupIndex === activeGroupIndex.value + 1) {
    return 'default'
  }
  return undefined
}

function handlePageImageReady(page: number, ratio?: string | null) {
  onPageImageReady(page, ratio)
  emit('pageReady', page)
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
    @wheel="$emit('wheel', $event)"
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

    <section
      v-for="group in orderedGroups"
      :key="`${scopeId || 'all'}-${group.index}`"
      class="reader-spread"
      :data-group-index="group.index"
    >
      <article
        v-for="(page, pageIdx) in group.pages"
        :key="page"
        class="reader-page"
        :class="{ 'is-hydrated': isGroupHydrated(group.index) }"
        :data-page="page"
        :id="`page-${page}`"
      >
        <div
          class="page-frame"
          :data-fit="settings.fit"
          :data-zoomed="zoomedPage === page ? 'true' : undefined"
          :style="[getFrameStyle(page), getPageZoomStyle?.(page)]"
          @dblclick="$emit('pageDblClick', page, $event)"
          @pointerdown="$emit('pagePointerDown', page, $event)"
          @pointermove="$emit('pagePointerMove', page, $event)"
          @pointerup="$emit('pagePointerUp', page, $event)"
          @pointercancel="$emit('pagePointerCancel', page, $event)"
          @lostpointercapture="$emit('pageLostPointerCapture', page, $event)"
        >
          <ComicPageImage
            v-if="isGroupHydrated(group.index)"
            :src="getPageSrc(page)"
            :alt="`第 ${toLocalPage(page)} 页`"
            :priority="getPagePriority(group.index, pageIdx)"
            :width="pageRecords?.get(page)?.w"
            :height="pageRecords?.get(page)?.h"
            :loading-variant="loadingVariant"
            @ready="handlePageImageReady(page, $event)"
            v-slot="{ ready: imageReady }"
          >
            <ZoomClarityCanvas
              v-if="zoomedPage === page && clarityLevel && clarityLevel !== 'off'"
              :clarity-level="clarityLevel"
              :active="zoomedPage === page"
              :page-index="page"
              :settled-viewport="settledViewport"
              :image-ready="imageReady"
            />
            <ReaderBubbleOverlay
              v-if="targetBubble && targetBubble.page === page"
              :page-index="page"
              :target-bubble="targetBubble"
              :image-ready="imageReady"
            />
          </ComicPageImage>
          <div v-else class="quiescent-paper" aria-hidden="true">
            <span class="quiescent-page-num">{{ String(toLocalPage(page)).padStart(3, '0') }}</span>
          </div>
        </div>
        <footer
          v-if="
            isGroupHydrated(group.index) &&
            (!settings.seamless || settings.mode !== 'vertical-continuous')
          "
          class="page-footer"
        >
          <span>{{ String(toLocalPage(page)).padStart(3, '0') }}</span>
        </footer>
      </article>
    </section>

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
  --pages-per-view: v-bind('settings.pagesPerView');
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

.reader-scroll.is-zoom-locked .reader-page:has(.page-frame[data-zoomed='true']) {
  overflow: visible !important;
  animation: none !important;
}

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
  contain-intrinsic-inline-size: auto 100vw;
}

/* 竖向连续模式（含无缝与非无缝）：严禁 content-visibility: auto / 100dvh（PITFALLS #111）与 contain: paint（PITFALLS #7），统一仅隔离 layout style */
.reader-scroll[data-mode='vertical-continuous'] .reader-spread {
  contain: layout style;
}

/* ------------------------------ 页面与图片 ------------------------------ */
.reader-page {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.page-frame {
  position: relative;
  width: 100%;
  min-height: 0;
  min-width: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
}

/* ---------------- 画页放大动静分相高清栅格化 (ADR 0038) ---------------- */
.page-frame[data-zoomed='true'] {
  z-index: 20;
  touch-action: none;
}

.page-frame[data-zoomed='true'] :deep(.comic-page-image) {
  min-height: inherit;
  contain: none;
}

.page-frame[data-zoomed='true'] :deep(.comic-page-img-frame) {
  position: absolute;
  left: 50%;
  top: 50%;
  width: var(--zoomed-width) !important;
  height: var(--zoomed-height) !important;
  max-width: none !important;
  max-height: none !important;
  transform: translate(-50%, -50%);
  animation: if(
    media(prefers-reduced-motion: reduce): none; else: zoom-supersampled-enter var(--duration-2)
      var(--ease-out) forwards
  );
}

@keyframes zoom-supersampled-enter {
  from {
    transform: translate(-50%, -50%) scale(calc(1 / var(--zoom-scale, 2.5)));
  }
  to {
    transform: translate(-50%, -50%) scale(1);
  }
}

.page-frame[data-zoomed='true'] :deep(.comic-page-img) {
  width: 100% !important;
  height: 100% !important;
  max-width: none !important;
  max-height: none !important;
  object-fit: contain;
}

.page-frame :deep(.comic-page-img) {
  min-height: 40px;
  background: var(--reader-page-bg);
  box-shadow: var(--shadow-3);
}

.quiescent-paper {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  aspect-ratio: var(--quiescent-ratio, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  background: --mix(var(--paper-0), 4%, var(--reader-page-bg));
  border: 1px dashed --mix(var(--line), 18%);
  border-radius: var(--radius-1);
  box-shadow: var(--shadow-2);
  user-select: none;
  pointer-events: none;
  contain: layout style;
  box-sizing: border-box;
}

.quiescent-page-num {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  color: --mix(var(--reader-muted), 55%);
  letter-spacing: 0.12em;
}

.reader-scroll[data-mode='vertical-continuous'][data-seamless='true'] .quiescent-paper {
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
  .page-frame
  :deep(.comic-page-img) {
  box-shadow: none;
  background: transparent;
  vertical-align: bottom;
}

.reader-scroll[data-mode='vertical-continuous'][data-seamless='true']
  .page-frame
  :deep(.comic-page-image) {
  vertical-align: bottom;
}

.reader-scroll[data-mode='vertical-continuous'] .reader-page {
  width: 100%;
  height: auto;
}

.reader-scroll[data-mode='vertical-continuous'] .page-frame {
  height: auto;
}

/* 连续模式 适应宽度：全宽纵向下流 */
.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='width']
  :deep(.comic-page-image),
.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='width']
  :deep(.comic-page-img-frame) {
  width: 100%;
  height: auto;
}

.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='width']
  :deep(.comic-page-img) {
  width: 100%;
  height: auto;
  max-width: 100%;
  max-height: none;
  object-fit: contain;
}

/* 连续模式 适应高度：高度受限，保持整页入目 */
.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='height']
  :deep(.comic-page-image) {
  width: 100%;
  height: auto;
  display: flex;
  justify-content: center;
}

.reader-scroll[data-mode='vertical-continuous'] .page-frame[data-fit='height'] .quiescent-paper,
.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='height']
  :deep(.comic-page-image[data-state='loading']),
.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='height']
  :deep(.comic-page-image[data-state='error']) {
  height: auto;
  min-height: 0;
  max-height: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
}

.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='height']
  :deep(.comic-page-img-frame) {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
}

.reader-scroll[data-mode='vertical-continuous']
  .page-frame[data-fit='height']
  :deep(.comic-page-img) {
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

.reader-scroll[data-mode='horizontal'][data-direction='rtl'] .reader-spread .reader-page,
.reader-scroll[data-mode='vertical-paged'][data-direction='rtl'] .reader-spread .reader-page {
  direction: ltr;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal']) .reader-page {
  height: 100%;
  max-height: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v));
  width: 100%;
  justify-content: center;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal']) .page-frame {
  flex: 1;
  height: 100%;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal'])
  .page-frame
  :deep(.comic-page-image) {
  width: 100%;
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal'])
  .page-frame
  :deep(.comic-page-img-frame) {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 100%;
}

.reader-scroll:is([data-mode='vertical-paged'], [data-mode='horizontal'])
  .page-frame
  :deep(.comic-page-img) {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.page-footer {
  display: flex;
  justify-content: center;
  margin-top: var(--space-2);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--reader-muted);
  letter-spacing: 0.16em;
}

/* ---------------- 连续模式页面进场（view-timeline 增强） ----------------
   支持 view() 的浏览器在连续模式下提供微位移与淡入（≤6px），提升翻阅物理质感；
   采用 entry 0% entry 100% 覆盖区间，确保超高条漫切页也能稳定过渡；
   并在 prefers-reduced-motion: reduce 下秒级静默禁用。 */
@supports (animation-timeline: view()) {
  @media (prefers-reduced-motion: no-preference) {
    .reader-scroll[data-mode='vertical-continuous']:not([data-seamless='true']):not(.is-zoom-locked)
      .reader-page.is-hydrated {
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
