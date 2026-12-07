<script setup lang="ts">
/**
 * @file ReaderSpread.vue
 * @description 阅读器单屏分屏组件（薄封装 `<section class="reader-spread">`，隔离 `v-for` 渲染边界）。
 *
 * 核心职责：
 * 1. 接收浅层、按分屏收敛的 Props（`hydrated` / `priorityMode` / 命中本屏时才传入的缩放与气泡快照），
 *    令 Vue `shouldUpdateComponent` 在滚动与翻页时直接跳过 912+ 个未变动分屏；
 * 2. 渲染常驻 DOM 外壳（`.reader-spread` / `.reader-page` / `.page-frame`），在注水态挂载 `ComicPageImage`
 *    与按需覆盖层（`ZoomClarityCanvas` / `ReaderBubbleOverlay`），脱水态渲染静默纸印（`.quiescent-paper`）；
 * 3. 在非无缝竖向连续及翻页模式下以固定行高渲染行内页脚（`.page-footer`），与未注水态底部留白保持 0px 高度一致。
 */

import { computed, defineAsyncComponent, type CSSProperties } from 'vue'
import { pageFileUrl } from '@/api/client'
import ComicPageImage from '@/components/ComicPageImage.vue'
import ReaderBubbleOverlay, { type TargetBubble } from '@/components/ReaderBubbleOverlay.vue'
import type { OrderedGroup } from '@/composables/useReaderHydration'
import type { ReaderSettings } from '@/composables/useReaderSettings'
import type { ClarityLevel } from '@/composables/useZoomClarity'
import type { ZoomSettledViewport } from '@/composables/usePageZoom'
import type { PageRecord } from '@/types'

const ZoomClarityCanvas = defineAsyncComponent(
  () => import('@/components/reader/ZoomClarityCanvas.vue'),
)

/**
 * `ReaderSpread` 组件 Props 契约
 */
export interface ReaderSpreadProps {
  /** 当前分屏分组数据（含原始索引与全局页码列表） */
  group: OrderedGroup
  /** 当前分屏是否处于活跃注水视窗内 */
  hydrated: boolean
  /** 当前分屏的网络抓取优先级档位（活跃屏 / 邻近下一屏 / 其余省略） */
  priorityMode?: 'active' | 'next'
  /** 画页缩放适配策略（适应宽度 / 适应高度） */
  fit: ReaderSettings['fit']
  /** 注水态下是否展示行内页码页脚（条漫无缝模式为 false） */
  showFooter: boolean
  /** 漫画数据源 Provider 名称 */
  source: string
  /** 漫画唯一 ID */
  sourceId: string
  /** 随机看板插画序号或路径（保证整本书加载占位一致） */
  loadingVariant: string | number
  /** 全局页码转分章本地页码函数 */
  toLocalPage: (page: number) => number
  /** 只读获取指定页码物理宽高比的函数 */
  getPageRatio: (page: number) => string | null
  /** 按全局页码索引的画页元数据（ext / w / h），缺省时安全回退 */
  pageRecords?: Map<number, PageRecord>
  /** 自定义重装页缓存穿透版本（附带至 ?v=） */
  pageCacheVersion?: string
  /** 命中本分屏时的放大画页页号（未命中恒为 null） */
  zoomedPage?: number | null
  /** 命中本分屏时放大画页的变换与尺寸内联样式 */
  zoomStyle?: CSSProperties
  /** 命中本分屏时放大画页平移落定后的视口快照 */
  settledViewport?: ZoomSettledViewport | null
  /** 命中本分屏时的画页清晰度增强档位 */
  clarityLevel?: ClarityLevel
  /** 命中本分屏时的待高亮目标气泡 */
  targetBubble?: TargetBubble | null
}

const props = defineProps<ReaderSpreadProps>()

const emit = defineEmits<{
  /** 单页图片解码就绪（透传全局页号与自然宽高比） */
  pageReady: [page: number, ratio?: string | null]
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

interface PageFrameState {
  hasRatio: boolean
  style: CSSProperties | undefined
}

function parseRatioNumber(ratio: string): number | null {
  const parts = ratio.split('/')
  if (parts.length !== 2) return null
  const w = Number(parts[0])
  const h = Number(parts[1])
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : null
}

const pageFrames = computed<PageFrameState[]>(() =>
  props.group.pages.map((page) => {
    // 仅向下传递 --quiescent-ratio、数值 --quiescent-ratio-num 与已知原宽 --quiescent-w 供静默占位 (.quiescent-paper) 与加载态画框继承，
    // 绝不在 .page-frame 上写死 aspect-ratio，既保证异构比例加载后自由撑开，又避免批量解码触发父级重算
    const rec = props.pageRecords?.get(page)
    const hasMetaDims = Boolean(rec?.w && rec?.h && rec.w > 0 && rec.h > 0)
    const ratio = hasMetaDims ? `${rec!.w} / ${rec!.h}` : props.getPageRatio(page)
    const ratioNum = hasMetaDims ? rec!.w! / rec!.h! : ratio ? parseRatioNumber(ratio) : null
    const baseStyle = ratio
      ? ({
          '--quiescent-ratio': ratio,
          ...(ratioNum ? { '--quiescent-ratio-num': String(Number(ratioNum.toFixed(6))) } : {}),
          ...(hasMetaDims ? { '--quiescent-w': `${rec!.w}px` } : {}),
        } as CSSProperties)
      : undefined
    let style = baseStyle
    if (props.zoomedPage === page && props.zoomStyle) {
      style = baseStyle ? { ...baseStyle, ...props.zoomStyle } : props.zoomStyle
    }
    return {
      hasRatio: Boolean(ratio),
      style,
    }
  }),
)

function getPageSrc(page: number): string {
  const rec = props.pageRecords?.get(page)
  return pageFileUrl(props.source, props.sourceId, page, {
    ext: rec?.ext,
    v: props.pageCacheVersion,
  })
}

function getPagePriority(pageIndexInGroup: number): 'high' | 'default' | undefined {
  if (props.priorityMode === 'active') {
    // 仅当前视口活跃屏最多前 2 页享有 fetchpriority="high"，避免多图争抢 LCP 带宽
    return pageIndexInGroup < 2 ? 'high' : 'default'
  }
  if (props.priorityMode === 'next') {
    return 'default'
  }
  return undefined
}
</script>

<template>
  <section class="reader-spread" :data-group-index="group.index">
    <article
      v-for="(page, pageIdx) in group.pages"
      :key="page"
      class="reader-page"
      :class="{ 'is-hydrated': hydrated }"
      :data-page="page"
      :id="`page-${page}`"
    >
      <div
        class="page-frame"
        :data-fit="fit"
        :data-zoomed="zoomedPage === page ? 'true' : undefined"
        :data-has-ratio="pageFrames[pageIdx]?.hasRatio ? 'true' : undefined"
        :style="pageFrames[pageIdx]?.style"
        @dblclick="emit('pageDblClick', page, $event)"
        @pointerdown="emit('pagePointerDown', page, $event)"
        @pointermove="emit('pagePointerMove', page, $event)"
        @pointerup="emit('pagePointerUp', page, $event)"
        @pointercancel="emit('pagePointerCancel', page, $event)"
        @lostpointercapture="emit('pageLostPointerCapture', page, $event)"
      >
        <ComicPageImage
          v-if="hydrated"
          :src="getPageSrc(page)"
          :alt="`第 ${toLocalPage(page)} 页`"
          :priority="getPagePriority(pageIdx)"
          :width="pageRecords?.get(page)?.w"
          :height="pageRecords?.get(page)?.h"
          :loading-variant="loadingVariant"
          @ready="emit('pageReady', page, $event)"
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
      <footer v-if="hydrated && showFooter" class="page-footer">
        <span>{{ String(toLocalPage(page)).padStart(3, '0') }}</span>
      </footer>
    </article>
  </section>
</template>

<style scoped>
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
  -webkit-user-select: none;
  user-select: none;
}

.page-frame[data-has-ratio='true'] :deep(.comic-page-image[data-state='loading']) {
  min-height: 0;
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
}

@media (prefers-reduced-motion: no-preference) {
  .page-frame[data-zoomed='true'] :deep(.comic-page-img-frame) {
    /* animation-name 独立声明于 if() 之外，确保 Vue scoped CSS 正确重写 @keyframes 哈希 */
    animation-name: zoom-supersampled-enter;
    animation-duration: var(--duration-2);
    animation-timing-function: var(--ease-out);
    animation-fill-mode: forwards;
  }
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

.page-footer {
  display: flex;
  justify-content: center;
  align-items: center;
  height: var(--page-footer-h);
  line-height: var(--page-footer-h);
  margin-top: var(--space-2);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--reader-muted);
  letter-spacing: 0.16em;
}
</style>
