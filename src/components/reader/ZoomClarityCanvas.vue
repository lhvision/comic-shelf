<script setup lang="ts">
/**
 * @file ZoomClarityCanvas.vue
 * @description 阅读器单页放大沙箱统一清晰度覆层画布（ADR 0042 Track B1 + Track C 纯 3A，按需 `defineAsyncComponent` 懒加载）。
 *
 * 架构边界与 GPU 工程护栏：
 * 1. **非破坏性覆层**：仅在唯一激活的 `.page-frame[data-zoomed='true']` 内的 `.comic-page-img-frame`
 *    上叠放单个 `<canvas>`，声明 `pointer-events: none` 与 `aria-hidden="true"`，原生 `<img>` 与气泡层留在底层；
 * 2. **统一四档清晰度驱动（`off / soft / sharp / ai`）**：
 *    - `'soft'` / `'sharp'`：直接走 Stage 1 B1 防振铃 RCAS（`< 1–3ms`）；
 *    - `'ai'` 在不支持 `WebGPU + shader-f16` 的设备上无感按 `'soft'` RCAS 渲染（零 Worker、零模型请求）；
 *    - `'ai'` 在支持设备上先以 Stage 1 `'soft'` RCAS 即时预览，随后由独立 Module Worker 自适应规划整页（普通页）
 *      或 15% 过扫描视口裁剪（长条漫）执行 2× Tile SR 并常驻 2× GPU 纹理；后续覆盖区内的任意平移走 0ms UV 重投影直出，
 *      绝不反复拉起 Worker 或闪烁；
 * 3. **首帧落盘揭示 + 异常瞬时露底**：默认 `opacity: 0`，仅在首个有效帧提交后显现；一旦发生
 *    `device.lost`、`webglcontextlost` 或绘制失败，立即置 `opacity: 0` 瞬时露回原生 `<img>`；
 * 4. **Canvas 上下文互斥与节点重建**：依托响应式 `canvasKey`，在 WebGPU 回退 WebGL2 或 `device.lost`
 *    恢复时卸载并重建全新 `<canvas>` DOM 节点，彻底避免已绑定 WebGPU 的画布调用 `getContext('webgl2')` 返回 `null`；
 * 5. **视口物理尺寸硬钳制**：优先通过 `ResizeObserver` `{ box: 'device-pixel-content-box' }` 测量物理像素
 *    （不支持时平滑回退 `contentRect * devicePixelRatio`），严格钳制于可见视口、4096 边长与 16.7 MP 红线之内；
 * 6. **确定性显存释放防线**：退出放大（`!active`）、切离 `'ai'` / 切回 `'off'`、组件卸载（`onBeforeUnmount` / `onScopeDispose`）
 *    或 `IntersectionObserver` 离屏时，即刻中止在途 Worker 推理、驱逐常驻 2× GPU 纹理、释放 ORT 会话（触发 30s 空闲终止）
 *    并强制 `canvas.width = 0; canvas.height = 0`。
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
import { useZoomClarity, type ClarityLevel } from '@/composables/useZoomClarity'
import {
  getSharedTileUpscaler,
  isCoarsePointerDevice,
  supportsWebGpuF16,
} from '@/composables/useTileUpscaler'
import type { ZoomSettledViewport, ZoomSrcRect } from '@/composables/usePageZoom'
import {
  clampCanvasBackingSize,
  getSharedRcasRuntime,
  type ClarityBackend,
  type RcasClarityLevel,
} from '@/utils/rcasShaders'
import {
  isSrcRectCovered,
  mapSubRectToCoverage,
  planSrSourceCrop,
  type SrSourceCropMode,
} from '@/utils/tileSrMath'

/** 覆层画布当前呈现阶段 */
export type ClarityRenderStage = 'none' | 'rcas' | 'sr'

/** 单次渲染周期最多允许的 `<canvas>` 节点替换次数（防循环重建） */
const MAX_CANVAS_SWAPS = 2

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

const canvasKey = ref(0)
const frameCommitted = ref(false)
const activeBackend = ref<ClarityBackend>('none')
const activeStage = ref<ClarityRenderStage>('none')
const isIntersecting = ref(true)
const isDisposed = ref(false)

const runtime = getSharedRcasRuntime()
const upscaler = getSharedTileUpscaler()
const { aiUpscaleSupported, aiUpscaleStatus, setAiUpscaleStatus } = useZoomClarity()

interface PendingSrPresentation {
  srGen: number
  bitmap: ImageBitmap
  cacheKey: string
  imageIdentity: string
  coverageNorm: ZoomSrcRect
}

interface InFlightSrJob {
  srGen: number
  imageIdentity: string
  mode: SrSourceCropMode
  coverageNorm: ZoomSrcRect
  controller: AbortController
}

interface PresentingSrJob {
  srGen: number
  imageIdentity: string
  coverageNorm: ZoomSrcRect
}

interface CachedSrRecord {
  key: string
  imageIdentity: string
  coverageNorm: ZoomSrcRect
}

let renderGeneration = 0
let srJobGeneration = 0
let isRendering = false
let pendingRender = false
let inFlightSr: InFlightSrJob | null = null
let presentingSr: PresentingSrJob | null = null
let pendingSrPresentation: PendingSrPresentation | null = null
let cachedSr: CachedSrRecord | null = null
let lastRenderedTarget: { width: number; height: number } | null = null
let lastScheduledTarget: { width: number; height: number } | null = null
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

/** 当前是否真正激活端侧 AI 2× 超分管线（需同时选中 `'ai'` 且本机具备 `WebGPU + shader-f16`） */
const isAiMode = computed(() => props.clarityLevel === 'ai' && aiUpscaleSupported.value)

/** Stage 1 / 常规 RCAS 渲染档位（`'ai'` 无论预览还是硬件降级均采用 `'soft'` RCAS） */
const rcasLevel = computed<RcasClarityLevel>(() => {
  if (props.clarityLevel === 'off') return 'off'
  if (props.clarityLevel === 'sharp') return 'sharp'
  return 'soft'
})

const shouldRender = computed(
  () =>
    !isDisposed.value &&
    props.active &&
    props.clarityLevel !== 'off' &&
    props.imageReady &&
    isIntersecting.value,
)

function getImageIdentity(img: HTMLImageElement): string {
  return `${img.currentSrc || img.src}|${img.naturalWidth}x${img.naturalHeight}`
}

function makeSrCacheKey(
  imageIdentity: string,
  mode: SrSourceCropMode,
  coverageNorm: ZoomSrcRect,
): string {
  return `${imageIdentity}|${mode}|${round(coverageNorm.sx, 6)},${round(coverageNorm.sy, 6)},${round(coverageNorm.sw, 6)},${round(coverageNorm.sh, 6)}`
}

function clearCachedSr(evictGpu = true) {
  cachedSr = null
  if (evictGpu) {
    runtime.clearCachedBitmap()
  }
}

function matchCachedSr(img: HTMLImageElement | null, rect: ZoomSrcRect): CachedSrRecord | null {
  if (!isAiMode.value || !cachedSr || !img) return null
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null
  if (cachedSr.imageIdentity !== getImageIdentity(img)) return null
  if (!runtime.hasCachedBitmap(cachedSr.key)) return null
  if (!isSrcRectCovered(rect, cachedSr.coverageNorm)) return null
  return cachedSr
}

function sameSrcRect(a: ZoomSrcRect, b: ZoomSrcRect): boolean {
  return a.sx === b.sx && a.sy === b.sy && a.sw === b.sw && a.sh === b.sh
}

function isSrCoverageActive(
  img: HTMLImageElement | null,
  rect: ZoomSrcRect,
  srGen: number,
  imageIdentity: string,
  coverageNorm: ZoomSrcRect,
): boolean {
  if (!isAiMode.value || !img) return false
  if (srGen !== srJobGeneration) return false
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return false
  if (imageIdentity !== getImageIdentity(img)) return false
  return isSrcRectCovered(rect, coverageNorm)
}

function isInFlightSrCovering(img: HTMLImageElement | null, rect: ZoomSrcRect): boolean {
  if (
    inFlightSr &&
    !inFlightSr.controller.signal.aborted &&
    isSrCoverageActive(
      img,
      rect,
      inFlightSr.srGen,
      inFlightSr.imageIdentity,
      inFlightSr.coverageNorm,
    )
  ) {
    return true
  }
  if (
    pendingSrPresentation &&
    isSrCoverageActive(
      img,
      rect,
      pendingSrPresentation.srGen,
      pendingSrPresentation.imageIdentity,
      pendingSrPresentation.coverageNorm,
    )
  ) {
    return true
  }
  if (
    presentingSr &&
    isSrCoverageActive(
      img,
      rect,
      presentingSr.srGen,
      presentingSr.imageIdentity,
      presentingSr.coverageNorm,
    )
  ) {
    return true
  }
  return false
}

function updateStage(next: ClarityRenderStage) {
  if (activeStage.value !== next) {
    activeStage.value = next
    emit('stageChange', next)
  }
}

function clearPendingSrPresentation() {
  if (pendingSrPresentation) {
    try {
      pendingSrPresentation.bitmap.close()
    } catch {
      // ignore
    }
    pendingSrPresentation = null
  }
}

function resetInFlightAiStatus() {
  if (aiUpscaleStatus.value === 'downloading' || aiUpscaleStatus.value === 'processing') {
    setAiUpscaleStatus('idle')
  }
}

function abortPendingSr() {
  srJobGeneration += 1
  if (inFlightSr) {
    const job = inFlightSr
    inFlightSr = null
    job.controller.abort()
  }
  presentingSr = null
  clearPendingSrPresentation()
  resetInFlightAiStatus()
}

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

function handleBackingShrunk() {
  // 缩容清零 backing buffer 后先立即隐去旧画布，避免异步重绘前闪白
  frameCommitted.value = false
  lastRenderedTarget = null
  lastScheduledTarget = null
  if (!matchCachedSr(resolveSourceImage(), activeSrcRect.value)) {
    updateStage('none')
  }
  if (shouldRender.value) {
    requestRender()
  }
}

/**
 * 立即中止在途渲染与 Worker 超分任务、驱逐常驻 2× 纹理、隐藏覆层画布并将 `<canvas>` 物理尺寸清零。
 */
function teardownResources() {
  renderGeneration += 1
  pendingRender = false
  abortPendingSr()
  clearCachedSr(true)
  lastRenderedTarget = null
  lastScheduledTarget = null
  clearPendingImageListener()
  frameCommitted.value = false
  activeBackend.value = 'none'
  updateStage('none')
  const canvas = canvasEl.value
  if (canvas) {
    runtime.releaseCanvas(canvas)
    canvas.width = 0
    canvas.height = 0
  }
}

/**
 * 单飞渲染调度：确保同一 `<canvas>` 绝不并发重入 `runtime.render()` / `runtime.renderBitmap()`
 * （避免 WebGPU error scopes 交错与 `ResizeObserver` 初始回调撞车），在途渲染结束后自动补跑最新状态。
 */
function requestRender() {
  if (!shouldRender.value) {
    pendingRender = false
    teardownResources()
    return
  }
  pendingRender = true
  if (isRendering) {
    return
  }
  void runRenderLoop()
}

async function runRenderLoop(): Promise<void> {
  isRendering = true
  try {
    do {
      if (pendingSrPresentation) {
        const item = pendingSrPresentation
        pendingSrPresentation = null
        const hadPendingRender = pendingRender
        pendingRender = false
        presentingSr = {
          srGen: item.srGen,
          imageIdentity: item.imageIdentity,
          coverageNorm: item.coverageNorm,
        }
        let presented = false
        try {
          presented = await presentSrBitmap(item, 0, 0)
        } finally {
          if (presentingSr?.srGen === item.srGen) {
            presentingSr = null
          }
          try {
            item.bitmap.close()
          } catch {
            // ignore
          }
        }
        if (!presented && hadPendingRender && shouldRender.value && !isDisposed.value) {
          pendingRender = true
        }
      } else if (pendingRender) {
        pendingRender = false
        await renderCurrentFrame(0, 0)
      }
    } while (
      (pendingRender || pendingSrPresentation !== null) &&
      shouldRender.value &&
      !isDisposed.value
    )
  } finally {
    isRendering = false
    if (!shouldRender.value || isDisposed.value) {
      clearPendingSrPresentation()
    }
  }
}

/**
 * Stage 2：在独立 Module Web Worker 中执行自适应整页/过扫描视口 2× Tile SR，并在完成后序列化移交主线程画布直通呈现。
 * 任意不支持、OOM 或推理异常均静默维持 Stage 1 `'soft'` RCAS，绝不弹窗或阻塞主线程。
 */
async function scheduleStage2TileSr(
  img: HTMLImageElement,
  uvRect: ZoomSrcRect,
  targetWidth: number,
  targetHeight: number,
): Promise<void> {
  if (!isAiMode.value || !shouldRender.value) {
    return
  }
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return
  }
  if (isInFlightSrCovering(img, uvRect)) {
    return
  }

  // 入口即同步完成 planSrSourceCrop 并注册 inFlightSr（位于 await supportsWebGpuF16() 之前），
  // 避免微任务空窗期内平移重复拉起或误杀在途覆盖式 SR。
  abortPendingSr()
  const srGen = srJobGeneration
  const maxTextureDimension2D = runtime.getMaxTextureDimension2D()
  const cropPlan = planSrSourceCrop(img.naturalWidth, img.naturalHeight, uvRect, {
    maxTextureDimension2D,
    isCoarsePointer: isCoarsePointerDevice(),
  })
  const imageIdentity = getImageIdentity(img)
  const controller = new AbortController()
  const job: InFlightSrJob = {
    srGen,
    imageIdentity,
    mode: cropPlan.mode,
    coverageNorm: cropPlan.coverageNorm,
    controller,
  }
  inFlightSr = job

  try {
    const supported = await supportsWebGpuF16()
    if (
      controller.signal.aborted ||
      srGen !== srJobGeneration ||
      !shouldRender.value ||
      !isAiMode.value
    ) {
      if (inFlightSr === job) {
        inFlightSr = null
      }
      return
    }
    if (!supported) {
      if (inFlightSr === job) {
        inFlightSr = null
      }
      setAiUpscaleStatus('fallback')
      return
    }

    const result = await upscaler.upscale({
      image: img,
      uvRect,
      targetWidth,
      targetHeight,
      maxTextureDimension2D,
      cropPlan,
      signal: controller.signal,
      onStatus: (status) => {
        if (
          !controller.signal.aborted &&
          srGen === srJobGeneration &&
          shouldRender.value &&
          isAiMode.value
        ) {
          setAiUpscaleStatus(status)
        }
      },
    })

    if (inFlightSr === job) {
      inFlightSr = null
    }

    if (controller.signal.aborted || srGen !== srJobGeneration || !shouldRender.value) {
      if (result.ok) {
        try {
          result.bitmap.close()
        } catch {
          // ignore
        }
      }
      return
    }

    if (!isAiMode.value) {
      if (result.ok) {
        try {
          result.bitmap.close()
        } catch {
          // ignore
        }
      }
      setAiUpscaleStatus('idle')
      return
    }

    if (!result.ok) {
      if (result.skipped && result.reason === 'native-res-sufficient') {
        setAiUpscaleStatus('ready')
        return
      }
      if (!result.skipped || result.reason === 'tile-budget-exceeded') {
        setAiUpscaleStatus('fallback')
        return
      }
      resetInFlightAiStatus()
      return
    }

    const coverageNorm = result.coverageNorm ?? cropPlan.coverageNorm
    const mode = result.mode ?? cropPlan.mode
    const cacheKey = makeSrCacheKey(imageIdentity, mode, coverageNorm)

    clearPendingSrPresentation()
    pendingSrPresentation = {
      srGen,
      bitmap: result.bitmap,
      cacheKey,
      imageIdentity,
      coverageNorm,
    }
    if (!isRendering) {
      void runRenderLoop()
    }
  } catch {
    if (inFlightSr === job) {
      inFlightSr = null
    }
    if (
      !controller.signal.aborted &&
      srGen === srJobGeneration &&
      shouldRender.value &&
      isAiMode.value
    ) {
      setAiUpscaleStatus('fallback')
    }
  }
}

async function presentSrBitmap(
  item: PendingSrPresentation,
  swapAttempt = 0,
  blankRetryAttempt = 0,
): Promise<boolean> {
  if (item.srGen !== srJobGeneration || !shouldRender.value || !isAiMode.value) {
    return false
  }

  await nextTick()
  if (item.srGen !== srJobGeneration || !shouldRender.value || !isAiMode.value) {
    return false
  }

  const canvas = canvasEl.value
  const img = resolveSourceImage()
  if (!canvas || !img) {
    setAiUpscaleStatus('fallback')
    return false
  }

  if (
    !img.complete ||
    img.naturalWidth <= 0 ||
    img.naturalHeight <= 0 ||
    getImageIdentity(img) !== item.imageIdentity
  ) {
    resetInFlightAiStatus()
    requestRender()
    return false
  }

  const currentRect = activeSrcRect.value
  if (!isSrcRectCovered(currentRect, item.coverageNorm)) {
    // 用户恰好拖出局部 viewport-crop 覆盖区：安全丢弃过时位图并补算新视口
    resetInFlightAiStatus()
    requestRender()
    return false
  }

  const localUvRect = mapSubRectToCoverage(currentRect, item.coverageNorm)
  const { width: targetWidth, height: targetHeight } = measureClampedTarget(img)
  const result = await runtime.renderBitmap({
    canvas,
    bitmap: item.bitmap,
    cacheKey: item.cacheKey,
    uvRect: localUvRect,
    targetWidth,
    targetHeight,
    onBackingShrunk: handleBackingShrunk,
  })

  if (item.srGen !== srJobGeneration || !shouldRender.value || !isAiMode.value) {
    if (!shouldRender.value) {
      runtime.releaseCanvas(canvas)
      teardownResources()
    } else {
      clearCachedSr(true)
    }
    return false
  }

  const latestImg = resolveSourceImage()
  if (
    !latestImg ||
    !latestImg.complete ||
    latestImg.naturalWidth <= 0 ||
    latestImg.naturalHeight <= 0 ||
    getImageIdentity(latestImg) !== item.imageIdentity
  ) {
    clearCachedSr(true)
    resetInFlightAiStatus()
    requestRender()
    return false
  }

  if (result.ok) {
    if (!isSrcRectCovered(activeSrcRect.value, item.coverageNorm)) {
      clearCachedSr(true)
      resetInFlightAiStatus()
      requestRender()
      return false
    }

    cachedSr = {
      key: item.cacheKey,
      imageIdentity: item.imageIdentity,
      coverageNorm: item.coverageNorm,
    }
    lastRenderedTarget = { width: targetWidth, height: targetHeight }
    if (activeBackend.value !== result.backend) {
      activeBackend.value = result.backend
      emit('backendChange', result.backend)
    }
    if (!sameSrcRect(activeSrcRect.value, currentRect)) {
      // renderBitmap 异步期间用户又发生覆盖区内平移：保留已缓存 2× 纹理并走下一轮 0ms UV 重投影
      requestRender()
      return true
    }
    updateStage('sr')
    frameCommitted.value = true
    setAiUpscaleStatus('ready')
    return true
  }

  if (result.needsCanvasReplacement && swapAttempt < MAX_CANVAS_SWAPS) {
    runtime.releaseCanvas(canvas)
    canvasKey.value += 1
    await nextTick()
    if (item.srGen === srJobGeneration && shouldRender.value && isAiMode.value) {
      return presentSrBitmap(item, swapAttempt + 1, blankRetryAttempt)
    }
    return false
  }

  if (result.reason === 'silent-blank-detected' && blankRetryAttempt < 1) {
    return presentSrBitmap(item, swapAttempt, blankRetryAttempt + 1)
  }

  // Stage 2 呈现失败时静默维持 Stage 1 'soft' RCAS
  clearCachedSr(false)
  setAiUpscaleStatus('fallback')
  if (activeStage.value !== 'rcas') {
    frameCommitted.value = false
    activeBackend.value = 'none'
    updateStage('none')
    emit('fallback', result.reason ?? 'sr-present-failed')
  }
  return false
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
    abortPendingSr()
    frameCommitted.value = false
    updateStage('none')
    return
  }

  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    abortPendingSr()
    frameCommitted.value = false
    updateStage('none')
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
  lastScheduledTarget = { width: targetWidth, height: targetHeight }

  // 0ms 平移快速路径：当前视口完全落于常驻 2× 超分 GPU 纹理覆盖区内，直接 UV 重投影零推理零闪烁
  const cachedHit = matchCachedSr(img, activeSrcRect.value)
  if (cachedHit) {
    const localUvRect = mapSubRectToCoverage(activeSrcRect.value, cachedHit.coverageNorm)
    const fastRes = await runtime.renderBitmap({
      canvas,
      bitmap: null,
      cacheKey: cachedHit.key,
      uvRect: localUvRect,
      targetWidth,
      targetHeight,
      onBackingShrunk: handleBackingShrunk,
    })

    if (gen !== renderGeneration || !shouldRender.value) {
      if (!shouldRender.value) {
        runtime.releaseCanvas(canvas)
        teardownResources()
      }
      return
    }

    if (fastRes.ok) {
      lastRenderedTarget = { width: targetWidth, height: targetHeight }
      if (activeBackend.value !== fastRes.backend) {
        activeBackend.value = fastRes.backend
        emit('backendChange', fastRes.backend)
      }
      updateStage('sr')
      frameCommitted.value = true
      setAiUpscaleStatus('ready')
      return
    }

    if (fastRes.reason === 'silent-blank-detected' && blankRetryAttempt < 1) {
      await renderCurrentFrame(swapAttempt, blankRetryAttempt + 1)
      return
    }

    // 缓存纹理丢失（如 device.lost / context reset）或画布异常：清除缓存并无缝降级到冷路径重建
    cachedSr = null
    if (fastRes.needsCanvasReplacement && swapAttempt < MAX_CANVAS_SWAPS) {
      lastRenderedTarget = null
      frameCommitted.value = false
      updateStage('none')
      runtime.releaseCanvas(canvas)
      canvasKey.value += 1
      await nextTick()
      if (gen === renderGeneration && shouldRender.value) {
        await renderCurrentFrame(swapAttempt + 1, blankRetryAttempt)
      }
      return
    }
  }

  // 冷路径 / 常规清晰度路径：仅在无在途覆盖式 SR 时中止残留任务，随后以 Stage 1 RCAS 即时落盘
  if (!isInFlightSrCovering(img, activeSrcRect.value)) {
    abortPendingSr()
  }
  cachedSr = null

  const result = await runtime.render({
    canvas,
    image: img,
    level: rcasLevel.value,
    uvRect: activeSrcRect.value,
    targetWidth,
    targetHeight,
    onBackingShrunk: handleBackingShrunk,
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
    updateStage('rcas')
    frameCommitted.value = true
    if (isAiMode.value && !isInFlightSrCovering(img, activeSrcRect.value)) {
      void scheduleStage2TileSr(img, activeSrcRect.value, targetWidth, targetHeight)
    }
    return
  }

  // 渲染失败：先瞬时隐藏画布露回原生 <img>，再决定是否重建新 <canvas> 节点走回退后端
  lastRenderedTarget = null
  frameCommitted.value = false
  updateStage('none')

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
  if (isAiMode.value) {
    abortPendingSr()
    setAiUpscaleStatus('fallback')
  }
  emit('fallback', result.reason ?? 'render-failed')
}

// 监听 WebGPU device.lost / uncapturederror：瞬间露回原生 <img> 并换新 <canvas> 降级 WebGL2
const unsubscribeDeviceLost = runtime.onDeviceLost((reason) => {
  renderGeneration += 1
  abortPendingSr()
  clearCachedSr(false)
  lastRenderedTarget = null
  lastScheduledTarget = null
  frameCommitted.value = false
  activeBackend.value = 'none'
  updateStage('none')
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
      clearCachedSr(false)
      frameCommitted.value = false
      activeBackend.value = 'none'
      updateStage('none')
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

// 同步守卫：退出放大态、切离 `'ai'` 或关闭清晰度时零延迟中止推理、驱逐常驻 2× 纹理并释放会话
watch(
  [() => props.active, () => props.clarityLevel, isAiMode],
  ([isActive, level, aiActive], prev) => {
    const wasAiActive = prev?.[2] ?? false
    if (!isActive) {
      teardownResources()
      setAiUpscaleStatus('idle')
      upscaler.releaseSession()
      return
    }
    if (!aiActive && wasAiActive) {
      abortPendingSr()
      clearCachedSr(true)
      setAiUpscaleStatus('idle')
      upscaler.releaseSession()
    }
    if (level === 'off') {
      teardownResources()
      setAiUpscaleStatus('idle')
    }
  },
  { flush: 'sync' },
)

// 裁剪矩形变化时：
// 1. 命中常驻 2× 纹理 -> 保留已提交 SR 帧无缝 0ms 重投影；
// 2. 未命中缓存但命中在途覆盖式 SR -> 绝不中止在途任务，仅隐去旧帧交由 Stage 1 RCAS 即时跟手重绘；
// 3. 未被覆盖 -> 立即中止旧 SR 并隐去旧帧防错位闪烁。
watch(
  activeSrcRect,
  (next, prev) => {
    if (prev && sameSrcRect(next, prev)) {
      return
    }
    const img = resolveSourceImage()
    if (matchCachedSr(img, next)) {
      lastScheduledTarget = null
      if (!prev || next.sw !== prev.sw || next.sh !== prev.sh) {
        observedDevicePx = null
        observedCssSize = null
      }
      return
    }
    if (!isInFlightSrCovering(img, next)) {
      abortPendingSr()
    }
    cachedSr = null
    frameCommitted.value = false
    updateStage('none')
    lastScheduledTarget = null
    if (!prev || next.sw !== prev.sw || next.sh !== prev.sh) {
      observedDevicePx = null
      observedCssSize = null
    }
  },
  { flush: 'sync' },
)

// 响应激活态、档位、硬件能力、静止落定视口与底图就绪变化触发重绘
watch(
  [
    shouldRender,
    () => props.clarityLevel,
    isAiMode,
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
        const refTarget = lastRenderedTarget ?? lastScheduledTarget
        if (!isRendering && img && refTarget && frameCommitted.value) {
          const nextTarget = measureClampedTarget(img)
          if (nextTarget.width === refTarget.width && nextTarget.height === refTarget.height) {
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
          setAiUpscaleStatus('idle')
          upscaler.releaseSession()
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
  setAiUpscaleStatus('idle')
  upscaler.releaseSession()
}

onBeforeUnmount(cleanupAll)
onScopeDispose(cleanupAll)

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
