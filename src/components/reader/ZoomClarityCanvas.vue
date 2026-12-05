<script setup lang="ts">
/**
 * @file ZoomClarityCanvas.vue
 * @description 阅读器单页放大沙箱统一清晰度覆层画布外壳（ADR 0042 Track B1 + Track C 纯 3A，按需 `defineAsyncComponent` 懒加载）。
 *
 * 状态机、观测器、Stage 1 RCAS / Stage 2 2× Tile SR 编排及 GPU/Worker 生命周期已全部下沉至
 * `src/composables/useZoomClarityController.ts`，本 SFC 仅承担非破坏性覆层 DOM 挂载与事件透传。
 */

import { useTemplateRef } from 'vue'
import type { ClarityLevel } from '@/composables/useZoomClarity'
import type { ZoomSettledViewport } from '@/composables/usePageZoom'
import type { ClarityBackend } from '@/utils/rcasShaders'
import {
  useZoomClarityController,
  type ClarityRenderStage,
} from '@/composables/useZoomClarityController'

export type { ClarityRenderStage }

export interface ZoomClarityCanvasProps {
  /** 画页清晰度增强档位（`'off'` 隐藏并释放资源；`'ai'` 启用自适应 2× 超分并在不支持硬件上无感降级 `'soft'`） */
  clarityLevel: ClarityLevel
  /** 当前画页是否处于放大激活态（变为 `false` 时同步清空纹理与 backing buffer） */
  active?: boolean
  /** 当前放大画页的全局页码（用于校验 `settledViewport` 与兜底定位同页 `<img>`） */
  pageIndex?: number
  /** 由 `usePageZoom` 发布的平移落定视口快照（决定可见裁剪区 `srcRect` 与静止重绘） */
  settledViewport?: ZoomSettledViewport | null
  /** 底层画页 `<img>` 是否已完成解码就绪 */
  imageReady?: boolean
  /** 可选显式传入底层 `<img>` 元素；缺省时自动在所属 `.comic-page-img-frame` 内查找 */
  sourceImage?: HTMLImageElement | null
}

const props = withDefaults(defineProps<ZoomClarityCanvasProps>(), {
  active: true,
  pageIndex: undefined,
  settledViewport: null,
  imageReady: true,
  sourceImage: null,
})

const emit = defineEmits<{
  /** 有效帧提交或后端切换时通知外部 */
  backendChange: [backend: ClarityBackend]
  /** 当前画布阶段切换（`'none' | 'rcas' | 'sr'`）时通知外部 */
  stageChange: [stage: ClarityRenderStage]
  /** 发生设备丢失、上下文丢失或渲染降级露回原生 `<img>` 时通知 */
  fallback: [reason: string]
}>()

const hostEl = useTemplateRef<HTMLDivElement>('hostEl')
const canvasEl = useTemplateRef<HTMLCanvasElement>('canvasEl')

const { canvasKey, frameCommitted, activeBackend, activeStage, overlayBoxStyle } =
  useZoomClarityController({
    hostEl,
    canvasEl,
    props,
    onBackendChange: (backend) => emit('backendChange', backend),
    onStageChange: (stage) => emit('stageChange', stage),
    onFallback: (reason) => emit('fallback', reason),
  })

defineExpose({
  /** 当前挂载的 `<canvas>` DOM 元素引用 */
  canvasEl,
  /** 当前活跃渲染后端（`'webgpu' | 'webgl2' | 'none'`） */
  activeBackend,
  /** 当前覆层呈现阶段（`'none' | 'rcas' | 'sr'`） */
  activeStage,
  /** 首个有效帧是否已提交并显现 */
  frameCommitted,
})
</script>

<template>
  <div
    ref="hostEl"
    class="zoom-clarity-layer"
    :class="{ 'is-visible': frameCommitted }"
    :style="overlayBoxStyle"
    aria-hidden="true"
  >
    <canvas
      :key="canvasKey"
      ref="canvasEl"
      class="zoom-clarity-canvas"
      width="0"
      height="0"
      :data-backend="activeBackend"
      :data-clarity="clarityLevel"
      :data-stage="activeStage"
    />
  </div>
</template>

<style scoped>
.zoom-clarity-layer {
  position: absolute;
  pointer-events: none;
  /* MDN BCD: safari_ios / webview_ios 仍要求 -webkit-user-select，按红线 #36 保持前缀在前、标准在后 */
  -webkit-user-select: none;
  user-select: none;
  z-index: 1;
  opacity: 0;
  overflow: hidden;
}

.zoom-clarity-layer.is-visible {
  opacity: 1;
}

.zoom-clarity-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
