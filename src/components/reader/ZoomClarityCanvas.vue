<script setup lang="ts">
/**
 * @file ZoomClarityCanvas.vue
 * @description 阅读器单页放大沙箱统一清晰度覆层画布（ADR 0042 Track B1，按需 `defineAsyncComponent` 懒加载）。
 *
 * 架构边界与 GPU 工程护栏：
 * 1. **非破坏性覆层**：仅在唯一激活的 `.page-frame[data-zoomed='true']` 内的 `.comic-page-img-frame`
 *    上叠放单个 `<canvas>`，声明 `pointer-events: none` 与 `aria-hidden="true"`，原生 `<img>` 与气泡层留在底层；
 * 2. **首帧落盘揭示 + 异常瞬时露底**：默认 `opacity: 0`，仅在首个有效帧提交后显现；一旦发生
 *    `device.lost`、`webglcontextlost` 或绘制失败，立即置 `opacity: 0` 瞬时露回原生 `<img>`；
 * 3. **Canvas 上下文互斥与节点重建**：依托响应式 `canvasKey`，在 WebGPU 回退 WebGL2 或 `device.lost`
 *    恢复时卸载并重建全新 `<canvas>` DOM 节点，彻底避免已绑定 WebGPU 的画布调用 `getContext('webgl2')` 返回 `null`；
 * 4. **视口物理尺寸硬钳制**：优先通过 `ResizeObserver` `{ box: 'device-pixel-content-box' }` 测量物理像素
 *    （不支持时平滑回退 `contentRect * devicePixelRatio`），严格钳制于可见视口、4096 边长与 16.7 MP 红线之内；
 * 5. **确定性显存释放防线**：退出放大（`!active`）、切换为 `'off'`、组件卸载（`onBeforeUnmount` / `onScopeDispose`）
 *    或 `IntersectionObserver` 离屏时，即刻销毁 GPU 纹理/缓冲并强制 `canvas.width = 0; canvas.height = 0`。
 */

import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  ref,
  useTemplateRef,
  watch,
  type CSSProperties,
} from 'vue'
import { round } from '@/utils/math'
import type { ClarityLevel } from '@/composables/useZoomClarity'
import type { ZoomSettledViewport, ZoomSrcRect } from '@/composables/usePageZoom'
import {
  clampCanvasBackingSize,
  getSharedRcasRuntime,
  type ClarityBackend,
} from '@/utils/rcasShaders'

/** 单次渲染周期最多允许的 `<canvas>` 节点替换次数（防循环重建） */
const MAX_CANVAS_SWAPS = 2

export interface ZoomClarityCanvasProps {
  /** 画页清晰度增强档位（`'off'` 时隐藏画布并立即释放 GPU 资源） */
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
  /** 发生设备丢失、上下文丢失或渲染降级露回原生 `<img>` 时通知 */
  fallback: [reason: string]
}>()

const hostEl = useTemplateRef<HTMLDivElement>('hostEl')
const canvasEl = useTemplateRef<HTMLCanvasElement>('canvasEl')

const canvasKey = ref(0)
const frameCommitted = ref(false)
const activeBackend = ref<ClarityBackend>('none')
const isIntersecting = ref(true)
const isDisposed = ref(false)

const runtime = getSharedRcasRuntime()

let renderGeneration = 0
let isRendering = false
let pendingRender = false
let lastRenderedTarget: { width: number; height: number } | null = null
let observedDevicePx: { width: number; height: number } | null = null
let observedCssSize: { width: number; height: number } | null = null
let resizeObserver: ResizeObserver | null = null
let intersectionObserver: IntersectionObserver | null = null
let pendingImageLoadCleanup: (() => void) | null = null

const matchedViewport = computed<ZoomSettledViewport | null>(() => {
  const vp = props.settledViewport
  if (!vp) return null
  if (props.pageIndex !== undefined && vp.pageIndex !== props.pageIndex) {
    return null
  }
  return vp
})

const activeSrcRect = computed<ZoomSrcRect>(() => {
  return matchedViewport.value?.srcRect ?? { sx: 0, sy: 0, sw: 1, sh: 1 }
})

const overlayBoxStyle = computed<CSSProperties>(() => {
  const { sx, sy, sw, sh } = activeSrcRect.value
  return {
    left: `${round(sx * 100, 4)}%`,
    top: `${round(sy * 100, 4)}%`,
    width: `${round(sw * 100, 4)}%`,
    height: `${round(sh * 100, 4)}%`,
  }
})

const shouldRender = computed(
  () =>
    !isDisposed.value &&
    props.active &&
    props.clarityLevel !== 'off' &&
    props.imageReady &&
    isIntersecting.value,
)

function clearPendingImageListener() {
  if (pendingImageLoadCleanup) {
    pendingImageLoadCleanup()
    pendingImageLoadCleanup = null
  }
}

function resolveSourceImage(): HTMLImageElement | null {
  if (props.sourceImage) {
    return props.sourceImage
  }
  const host = hostEl.value
  if (host) {
    const frameImg = host
      .closest('.comic-page-img-frame')
      ?.querySelector<HTMLImageElement>('img.comic-page-img')
    if (frameImg) return frameImg
  }
  if (props.pageIndex !== undefined && typeof document !== 'undefined') {
    return document.querySelector<HTMLImageElement>(`#page-${props.pageIndex} img.comic-page-img`)
  }
  return null
}

function measureClampedTarget(img: HTMLImageElement): { width: number; height: number } {
  const host = hostEl.value
  const hostRect = host?.getBoundingClientRect()
  const cssW =
    observedCssSize && observedCssSize.width > 0
      ? observedCssSize.width
      : hostRect && Number.isFinite(hostRect.width) && hostRect.width > 0
        ? hostRect.width
        : (matchedViewport.value?.viewportWidth ?? img.naturalWidth)
  const cssH =
    observedCssSize && observedCssSize.height > 0
      ? observedCssSize.height
      : hostRect && Number.isFinite(hostRect.height) && hostRect.height > 0
        ? hostRect.height
        : (matchedViewport.value?.viewportHeight ?? img.naturalHeight)

  const vpW =
    matchedViewport.value?.viewportWidth ??
    (typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : undefined)
  const vpH =
    matchedViewport.value?.viewportHeight ??
    (typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : undefined)

  const clamped = clampCanvasBackingSize({
    cssWidth: cssW,
    cssHeight: cssH,
    devicePixelWidth: observedDevicePx?.width,
    devicePixelHeight: observedDevicePx?.height,
    viewportWidth: vpW,
    viewportHeight: vpH,
    maxTextureDimension2D: runtime.getMaxTextureDimension2D(),
  })

  return { width: clamped.width, height: clamped.height }
}

/**
 * 立即中止在途渲染、隐藏覆层画布、销毁 GPU 资源并将 `<canvas>` 物理尺寸清零。
 */
function teardownResources() {
  renderGeneration += 1
  pendingRender = false
  lastRenderedTarget = null
  clearPendingImageListener()
  frameCommitted.value = false
  activeBackend.value = 'none'
  const canvas = canvasEl.value
  if (canvas) {
    runtime.releaseCanvas(canvas)
    canvas.width = 0
    canvas.height = 0
  }
}

/**
 * 单飞渲染调度：确保同一 `<canvas>` 绝不并发重入 `runtime.render()`（避免 WebGPU error scopes 交错与
 * `ResizeObserver` 初始回调撞车），在途渲染结束后自动补跑一次最新状态。
 */
function requestRender() {
  if (!shouldRender.value) {
    pendingRender = false
    teardownResources()
    return
  }
  if (isRendering) {
    pendingRender = true
    return
  }
  void runRenderLoop()
}

async function runRenderLoop(): Promise<void> {
  isRendering = true
  try {
    do {
      pendingRender = false
      await renderCurrentFrame(0, 0)
    } while (pendingRender && shouldRender.value && !isDisposed.value)
  } finally {
    isRendering = false
  }
}

async function renderCurrentFrame(swapAttempt = 0, blankRetryAttempt = 0): Promise<void> {
  if (!shouldRender.value) {
    teardownResources()
    return
  }

  const gen = ++renderGeneration
  clearPendingImageListener()

  await nextTick()
  if (gen !== renderGeneration || !shouldRender.value) return

  const canvas = canvasEl.value
  const img = resolveSourceImage()
  if (!canvas || !img) {
    frameCommitted.value = false
    return
  }

  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    frameCommitted.value = false
    if (!img.complete) {
      const onImgLoad = () => {
        pendingImageLoadCleanup = null
        if (shouldRender.value) {
          requestRender()
        }
      }
      img.addEventListener('load', onImgLoad, { once: true })
      pendingImageLoadCleanup = () => {
        img.removeEventListener('load', onImgLoad)
      }
    }
    return
  }

  const { width: targetWidth, height: targetHeight } = measureClampedTarget(img)
  const result = await runtime.render({
    canvas,
    image: img,
    level: props.clarityLevel,
    uvRect: activeSrcRect.value,
    targetWidth,
    targetHeight,
    onBackingShrunk: () => {
      // 缩容清零 backing buffer 后先立即隐去旧画布，避免异步重绘前闪白
      frameCommitted.value = false
      lastRenderedTarget = null
      if (shouldRender.value) {
        requestRender()
      }
    },
  })

  if (gen !== renderGeneration || !shouldRender.value) {
    // 异步渲染期间已退出放大、离屏或组件已卸载：显式释放本次捕获的 canvas（卸载后 canvasEl.value 已为 null）
    if (!shouldRender.value) {
      runtime.releaseCanvas(canvas)
      teardownResources()
    }
    return
  }

  if (result.ok) {
    lastRenderedTarget = { width: targetWidth, height: targetHeight }
    if (activeBackend.value !== result.backend) {
      activeBackend.value = result.backend
      emit('backendChange', result.backend)
    }
    frameCommitted.value = true
    return
  }

  // 渲染失败：先瞬时隐藏画布露回原生 <img>，再决定是否重建新 <canvas> 节点走回退后端
  lastRenderedTarget = null
  frameCommitted.value = false

  if (result.needsCanvasReplacement && swapAttempt < MAX_CANVAS_SWAPS) {
    runtime.releaseCanvas(canvas)
    canvasKey.value += 1
    await nextTick()
    if (gen === renderGeneration && shouldRender.value) {
      await renderCurrentFrame(swapAttempt + 1, blankRetryAttempt)
    }
    return
  }

  // 检出 iOS 16.7 MP 静默白屏后安全面积上限已自动减半，立即以新上限重试一次
  if (result.reason === 'silent-blank-detected' && blankRetryAttempt < 1) {
    await renderCurrentFrame(swapAttempt, blankRetryAttempt + 1)
    return
  }

  activeBackend.value = 'none'
  emit('fallback', result.reason ?? 'render-failed')
}

// 监听 WebGPU device.lost / uncapturederror：瞬间露回原生 <img> 并换新 <canvas> 降级 WebGL2
const unsubscribeDeviceLost = runtime.onDeviceLost((reason) => {
  renderGeneration += 1
  lastRenderedTarget = null
  frameCommitted.value = false
  activeBackend.value = 'none'
  emit('fallback', reason)

  const prevCanvas = canvasEl.value
  if (prevCanvas) {
    runtime.releaseCanvas(prevCanvas)
    prevCanvas.width = 0
    prevCanvas.height = 0
  }

  if (shouldRender.value) {
    canvasKey.value += 1
    if (isRendering) {
      pendingRender = true
    } else {
      void nextTick().then(() => {
        if (shouldRender.value) {
          requestRender()
        }
      })
    }
  }
})

// 为当前挂载的 <canvas> 绑定 WebGL2 上下文丢失与恢复事件（随 canvasKey 重建自动重绑）
watch(
  canvasEl,
  (canvas, _prev, onCleanup) => {
    if (!canvas) return
    const onContextLost = (event: Event) => {
      event.preventDefault()
      frameCommitted.value = false
      activeBackend.value = 'none'
      runtime.handleWebGLContextLost(canvas)
      emit('fallback', 'webglcontextlost')
    }
    const onContextRestored = () => {
      if (shouldRender.value) {
        lastRenderedTarget = null
        requestRender()
      }
    }
    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)
    onCleanup(() => {
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
    })
  },
  { immediate: true },
)

// 同步守卫：一旦退出放大态或关闭清晰度，零延迟销毁纹理并清零 canvas.width / height
watch(
  [() => props.active, () => props.clarityLevel],
  ([isActive, level]) => {
    if (!isActive || level === 'off') {
      teardownResources()
    }
  },
  { flush: 'sync' },
)

// 裁剪矩形变化时：立即隐去旧帧防平移错位闪烁；仅当宽高比例变化时才重置 ResizeObserver 物理尺寸缓存，
// 避免纯平移（sx/sy 变而 sw/sh 不变）时永久丢失 devicePixelContentBoxSize
watch(
  activeSrcRect,
  (next, prev) => {
    if (
      prev &&
      next.sx === prev.sx &&
      next.sy === prev.sy &&
      next.sw === prev.sw &&
      next.sh === prev.sh
    ) {
      return
    }
    frameCommitted.value = false
    if (!prev || next.sw !== prev.sw || next.sh !== prev.sh) {
      observedDevicePx = null
      observedCssSize = null
    }
  },
  { flush: 'sync' },
)

// 响应激活态、档位、静止落定视口与底图就绪变化触发重绘
watch(
  [
    shouldRender,
    () => props.clarityLevel,
    matchedViewport,
    () => props.sourceImage,
    () => props.pageIndex,
  ],
  ([canRender]) => {
    if (!canRender) {
      teardownResources()
      return
    }
    requestRender()
  },
  { immediate: true },
)

onMounted(() => {
  const host = hostEl.value
  if (!host) return

  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return

      const dpcb = entry.devicePixelContentBoxSize?.[0]
      let nextDevicePx: { width: number; height: number } | null = null
      let nextCssSize: { width: number; height: number } | null = null

      if (
        entry.contentRect &&
        Number.isFinite(entry.contentRect.width) &&
        entry.contentRect.width > 0 &&
        Number.isFinite(entry.contentRect.height) &&
        entry.contentRect.height > 0
      ) {
        nextCssSize = { width: entry.contentRect.width, height: entry.contentRect.height }
      }
      if (
        dpcb &&
        Number.isFinite(dpcb.inlineSize) &&
        dpcb.inlineSize > 0 &&
        Number.isFinite(dpcb.blockSize) &&
        dpcb.blockSize > 0
      ) {
        // 防御部分浏览器/合成环境下 devicePixelContentBoxSize 漏乘 DPR（如 DPR=2 却回传 1× CSS 像素导致覆层比底层 <img> 发糊）
        const dpr =
          typeof window !== 'undefined' &&
          Number.isFinite(window.devicePixelRatio) &&
          window.devicePixelRatio > 0
            ? window.devicePixelRatio
            : 1
        const looksUnscaledCssPx =
          dpr > 1.25 &&
          nextCssSize !== null &&
          dpcb.inlineSize < nextCssSize.width * dpr * 0.75 &&
          Math.abs(dpcb.inlineSize - nextCssSize.width) <= 2
        if (!looksUnscaledCssPx) {
          nextDevicePx = { width: dpcb.inlineSize, height: dpcb.blockSize }
        }
      }

      const prevDev = observedDevicePx
      const prevCss = observedCssSize
      observedDevicePx = nextDevicePx
      observedCssSize = nextCssSize

      const changed =
        prevDev?.width !== nextDevicePx?.width ||
        prevDev?.height !== nextDevicePx?.height ||
        prevCss?.width !== nextCssSize?.width ||
        prevCss?.height !== nextCssSize?.height

      if (changed && shouldRender.value) {
        const img = resolveSourceImage()
        if (!isRendering && frameCommitted.value && img && lastRenderedTarget) {
          const nextTarget = measureClampedTarget(img)
          if (
            nextTarget.width === lastRenderedTarget.width &&
            nextTarget.height === lastRenderedTarget.height
          ) {
            return
          }
        }
        requestRender()
      }
    })

    try {
      resizeObserver.observe(host, { box: 'device-pixel-content-box' })
    } catch {
      resizeObserver.observe(host)
    }
  }

  if (typeof IntersectionObserver === 'function') {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        if (!entry.isIntersecting) {
          isIntersecting.value = false
          teardownResources()
        } else if (!isIntersecting.value) {
          isIntersecting.value = true
          if (shouldRender.value) {
            requestRender()
          }
        }
      },
      { threshold: 0 },
    )
    intersectionObserver.observe(host)
  }
})

function cleanupAll() {
  if (isDisposed.value) return
  isDisposed.value = true
  unsubscribeDeviceLost()
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (intersectionObserver) {
    intersectionObserver.disconnect()
    intersectionObserver = null
  }
  teardownResources()
}

onBeforeUnmount(cleanupAll)
onScopeDispose(cleanupAll)

defineExpose({
  /** 当前挂载的 `<canvas>` DOM 元素引用 */
  canvasEl,
  /** 当前活跃渲染后端（`'webgpu' | 'webgl2' | 'none'`） */
  activeBackend,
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
    />
  </div>
</template>

<style scoped>
.zoom-clarity-layer {
  position: absolute;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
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
