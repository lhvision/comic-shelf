/**
 * @file useZoomClarityController.ts
 * @description 单页放大清晰度覆层画布（`ZoomClarityCanvas.vue`）核心控制器状态机（ADR 0042 Track B1 + Track C 纯 3A）。
 *
 * 核心职责：
 * 1. **统一四档清晰度管线调度**：`'soft' / 'sharp'` 走 Stage 1 RCAS；`'ai'` 在不支持硬件上无感走 `'soft'` RCAS，
 *    在 `WebGPU + shader-f16` 硬件上先以 `'soft'` RCAS 即时落盘，再由独立 Worker 规划整页/15% 过扫描视口 2× Tile SR；
 * 2. **在途平移保活与 0ms 缓存 UV 重投影**：将 `srJobGeneration` 与 Stage 1 `renderGeneration` 物理分离，
 *    平移仍落于在途或已缓存覆盖区内时不中断 Worker 或直接 0ms UV 重投影；整页 2× 纹理上传后主动驱逐 Stage 1 源纹理控显存；
 * 3. **防入场动画误测量**：测量目标物理尺寸时优先使用不受 CSS `transform: scale(0.4)` 影响的 `clientWidth / clientHeight`，
 *    配合 `ResizeObserver`（`device-pixel-content-box` + DPR 校验）与 `IntersectionObserver` 离屏回收；
 * 4. **首帧落盘揭示 + 异常瞬时露底 + `<canvas>` 节点重建**：`device.lost`、`webglcontextlost` 或绘制失败立即置 `frameCommitted = false`
 *    露回原生 `<img>`，并在需要切换后端时递增 `canvasKey` 卸载重建全新 `<canvas>` DOM 节点。
 */

import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  ref,
  watch,
  type CSSProperties,
  type ShallowRef,
} from 'vue'
import { round } from '@/utils/math'
import { clampCanvasBackingSize } from '@/utils/canvasBackingGuard'
import { getSharedRcasRuntime, type SharedRcasRuntime } from '@/utils/rcasRuntime'
import type { ClarityBackend, RcasClarityLevel } from '@/utils/rcasShaders'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'
import { useZoomClarity, type ClarityLevel } from '@/composables/useZoomClarity'
import {
  getSharedTileUpscaler,
  isCoarsePointerDevice,
  supportsWebGpuF16,
  type SharedTileUpscaler,
} from '@/composables/useTileUpscaler'
import type { ZoomSettledViewport, ZoomSrcRect } from '@/composables/usePageZoom'
import {
  buildSrImageIdentity,
  buildSrResultCacheKey,
  findCoveringSrCachedResult,
  putSrCachedResult,
  SR_MODEL_URL,
} from '@/utils/srResultCache'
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

/** `useZoomClarityController` 入参契约 */
export interface UseZoomClarityControllerOptions {
  /** 覆层外框容器模板引用 */
  hostEl: Readonly<ShallowRef<HTMLDivElement | null>>
  /** 覆层 `<canvas>` 模板引用 */
  canvasEl: Readonly<ShallowRef<HTMLCanvasElement | null>>
  /** 响应式 Props 读取源 */
  props: {
    readonly clarityLevel: ClarityLevel
    readonly active: boolean
    readonly pageIndex?: number
    readonly settledViewport: ZoomSettledViewport | null
    readonly imageReady: boolean
    readonly sourceImage: HTMLImageElement | null
  }
  /** 后端变化回调 */
  onBackendChange: (backend: ClarityBackend) => void
  /** 阶段变化回调 */
  onStageChange: (stage: ClarityRenderStage) => void
  /** 降级露回原生 `<img>` 回调 */
  onFallback: (reason: string) => void
}

interface PendingSrPresentation {
  srGen: number
  bitmap: ImageBitmap
  cacheKey: string
  imageIdentity: string
  mode: SrSourceCropMode
  coverageNorm: ZoomSrcRect
}

interface InFlightSrJob {
  srGen: number
  imageIdentity: string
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

function makeSrCacheKey(
  imageIdentity: string,
  mode: SrSourceCropMode,
  coverageNorm: ZoomSrcRect,
): string {
  return `${imageIdentity}|${mode}|${round(coverageNorm.sx, 6)},${round(coverageNorm.sy, 6)},${round(coverageNorm.sw, 6)},${round(coverageNorm.sh, 6)}`
}

function sameSrcRect(a: ZoomSrcRect, b: ZoomSrcRect): boolean {
  return a.sx === b.sx && a.sy === b.sy && a.sw === b.sw && a.sh === b.sh
}

/**
 * 阅读器单页放大清晰度覆层画布控制器。
 */
export function useZoomClarityController(options: UseZoomClarityControllerOptions) {
  const { hostEl, canvasEl, props, onBackendChange, onStageChange, onFallback } = options

  const canvasKey = ref(0)
  const frameCommitted = ref(false)
  const activeBackend = ref<ClarityBackend>('none')
  const activeStage = ref<ClarityRenderStage>('none')
  const isIntersecting = ref(true)
  const isDisposed = ref(false)

  let boundRuntime: SharedRcasRuntime | null = null
  let boundUpscaler: SharedTileUpscaler | null = null
  let unsubscribeDeviceLost: (() => void) | null = null
  const intentionallyDisposedCanvases = new WeakSet<HTMLCanvasElement>()
  const { authenticated, role, userId } = useAuth()
  const { aiUpscaleSupported, aiUpscaleStatus, setAiUpscaleStatus } = useZoomClarity()

  function getCurrentSessionIdentity(): string {
    return normalizeSessionIdentity(authenticated.value, role.value, userId.value)
  }

  function ensureRuntime(): SharedRcasRuntime {
    const current = getSharedRcasRuntime()
    if (boundRuntime !== current) {
      unsubscribeDeviceLost?.()
      boundRuntime = current
      unsubscribeDeviceLost = current.onDeviceLost(handleRuntimeDeviceLost)
    }
    return current
  }

  function ensureUpscaler(): SharedTileUpscaler {
    const current = getSharedTileUpscaler()
    boundUpscaler = current
    return current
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
  let visibilityChangeCleanup: (() => void) | null = null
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

  function clearCachedSr(evictGpu = true) {
    cachedSr = null
    if (evictGpu) {
      boundRuntime?.clearCachedBitmap()
    }
  }

  function matchCachedSr(img: HTMLImageElement | null, rect: ZoomSrcRect): CachedSrRecord | null {
    if (!isAiMode.value || !cachedSr || !img) return null
    if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null
    if (cachedSr.imageIdentity !== buildSrImageIdentity(img)) return null
    if (!boundRuntime?.hasCachedBitmap(cachedSr.key)) return null
    if (!isSrcRectCovered(rect, cachedSr.coverageNorm)) return null
    return cachedSr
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
    if (imageIdentity !== buildSrImageIdentity(img)) return false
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
      onStageChange(next)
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
    // 优先读取不受 zoom-supersampled-enter scale(0.4) 变换影响的布局尺寸（clientWidth/clientHeight），
    // 仅在无布局盒（如 jsdom 单测）时回退 getBoundingClientRect()
    const clientW =
      host && Number.isFinite(host.clientWidth) && host.clientWidth > 0 ? host.clientWidth : 0
    const clientH =
      host && Number.isFinite(host.clientHeight) && host.clientHeight > 0 ? host.clientHeight : 0
    const hostRect = clientW > 0 && clientH > 0 ? null : host?.getBoundingClientRect()
    const cssW =
      observedCssSize && observedCssSize.width > 0
        ? observedCssSize.width
        : clientW > 0
          ? clientW
          : hostRect && Number.isFinite(hostRect.width) && hostRect.width > 0
            ? hostRect.width
            : (matchedViewport.value?.viewportWidth ?? img.naturalWidth)
    const cssH =
      observedCssSize && observedCssSize.height > 0
        ? observedCssSize.height
        : clientH > 0
          ? clientH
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
      maxTextureDimension2D: ensureRuntime().getMaxTextureDimension2D(),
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

  function releaseCanvas(
    runtime: SharedRcasRuntime | null,
    canvas: HTMLCanvasElement | null | undefined,
    disposeContext = false,
  ) {
    if (!canvas) return
    if (disposeContext) {
      intentionallyDisposedCanvases.add(canvas)
    }
    runtime?.releaseCanvas(canvas, disposeContext ? { disposeContext: true } : undefined)
  }

  function teardownResources(disposeContext = false) {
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
    releaseCanvas(boundRuntime, canvasEl.value, disposeContext)
  }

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
    const maxTextureDimension2D = ensureRuntime().getMaxTextureDimension2D()
    const cropPlan = planSrSourceCrop(img.naturalWidth, img.naturalHeight, uvRect, {
      maxTextureDimension2D,
      isCoarsePointer: isCoarsePointerDevice(),
    })
    const imageIdentity = buildSrImageIdentity(img)
    const controller = new AbortController()
    const job: InFlightSrJob = {
      srGen,
      imageIdentity,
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

      // 优先命中内存有界压缩 Blob LRU（跨退出放大 / 重进阅读器零 Worker 唤醒、零瓦片重算）
      const sessionIdentity = getCurrentSessionIdentity()
      const cachedBlobEntry = findCoveringSrCachedResult({
        sessionIdentity,
        imageIdentity,
        srcRect: uvRect,
        modelUrl: SR_MODEL_URL,
      })
      if (cachedBlobEntry && typeof createImageBitmap === 'function') {
        job.coverageNorm = cachedBlobEntry.coverageNorm
        let decodedBitmap: ImageBitmap | null = null
        try {
          const candidate = await createImageBitmap(cachedBlobEntry.blob)
          if (candidate && candidate.width > 0 && candidate.height > 0) {
            decodedBitmap = candidate
          } else {
            candidate?.close?.()
          }
        } catch {
          decodedBitmap = null
        }

        if (decodedBitmap) {
          if (inFlightSr === job) {
            inFlightSr = null
          }
          if (
            controller.signal.aborted ||
            srGen !== srJobGeneration ||
            !shouldRender.value ||
            !isAiMode.value
          ) {
            try {
              decodedBitmap.close()
            } catch {
              // ignore
            }
            return
          }
          const cacheKey = makeSrCacheKey(
            imageIdentity,
            cachedBlobEntry.mode,
            cachedBlobEntry.coverageNorm,
          )
          clearPendingSrPresentation()
          pendingSrPresentation = {
            srGen,
            bitmap: decodedBitmap,
            cacheKey,
            imageIdentity,
            mode: cachedBlobEntry.mode,
            coverageNorm: cachedBlobEntry.coverageNorm,
          }
          if (!isRendering) {
            void runRenderLoop()
          }
          return
        }
        job.coverageNorm = cropPlan.coverageNorm
      }

      let resolvedMode: SrSourceCropMode = cropPlan.mode
      let resolvedCoverageNorm: ZoomSrcRect = cropPlan.coverageNorm
      const result = await ensureUpscaler().upscale({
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
        onEncodedCache: (blob) => {
          if (getCurrentSessionIdentity() !== sessionIdentity) {
            return
          }
          const blobCacheKey = buildSrResultCacheKey({
            sessionIdentity,
            imageIdentity,
            mode: resolvedMode,
            coverageNorm: resolvedCoverageNorm,
            modelUrl: SR_MODEL_URL,
          })
          putSrCachedResult({
            key: blobCacheKey,
            sessionIdentity,
            imageIdentity,
            mode: resolvedMode,
            coverageNorm: resolvedCoverageNorm,
            modelUrl: SR_MODEL_URL,
            blob,
          })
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
      resolvedCoverageNorm = coverageNorm
      resolvedMode = mode
      const cacheKey = makeSrCacheKey(imageIdentity, mode, coverageNorm)

      clearPendingSrPresentation()
      pendingSrPresentation = {
        srGen,
        bitmap: result.bitmap,
        cacheKey,
        imageIdentity,
        mode,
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
      buildSrImageIdentity(img) !== item.imageIdentity
    ) {
      resetInFlightAiStatus()
      requestRender()
      return false
    }

    const currentRect = activeSrcRect.value
    if (!isSrcRectCovered(currentRect, item.coverageNorm)) {
      resetInFlightAiStatus()
      requestRender()
      return false
    }

    const localUvRect = mapSubRectToCoverage(currentRect, item.coverageNorm)
    const { width: targetWidth, height: targetHeight } = measureClampedTarget(img)
    const activeRuntime = ensureRuntime()
    const result = await activeRuntime.renderBitmap({
      canvas,
      bitmap: item.bitmap,
      cacheKey: item.cacheKey,
      uvRect: localUvRect,
      targetWidth,
      targetHeight,
      evictSourceTexture: item.mode === 'full-page',
      onBackingShrunk: handleBackingShrunk,
    })

    if (item.srGen !== srJobGeneration || !shouldRender.value || !isAiMode.value) {
      if (!shouldRender.value) {
        releaseCanvas(activeRuntime, canvas, isDisposed.value)
        teardownResources(isDisposed.value)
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
      buildSrImageIdentity(latestImg) !== item.imageIdentity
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
        onBackendChange(result.backend)
      }
      if (!sameSrcRect(activeSrcRect.value, currentRect)) {
        requestRender()
        return true
      }
      updateStage('sr')
      frameCommitted.value = true
      setAiUpscaleStatus('ready')
      return true
    }

    if (result.needsCanvasReplacement && swapAttempt < MAX_CANVAS_SWAPS) {
      // 替换 <canvas> 节点前即刻隐去旧覆层露回原生 <img>，避免重建期间或后续失败残留空白画布遮挡
      frameCommitted.value = false
      activeBackend.value = 'none'
      updateStage('none')
      releaseCanvas(activeRuntime, canvas, true)
      canvasKey.value += 1
      await nextTick()
      if (item.srGen === srJobGeneration && shouldRender.value && isAiMode.value) {
        return presentSrBitmap(item, swapAttempt + 1, blankRetryAttempt)
      }
      return false
    }

    if (result.reason === 'silent-blank-detected' && blankRetryAttempt < 1) {
      frameCommitted.value = false
      updateStage('none')
      return presentSrBitmap(item, swapAttempt, blankRetryAttempt + 1)
    }

    // Stage 2 呈现失败时必须同步驱逐刚上传的 2× 纹理（防止白屏探测失败后 56 MB 纹理滞留 VRAM）
    clearCachedSr(true)
    setAiUpscaleStatus('fallback')
    const canvasTouched =
      swapAttempt > 0 ||
      blankRetryAttempt > 0 ||
      result.reason === 'silent-blank-detected' ||
      activeStage.value !== 'rcas'
    if (canvasTouched) {
      frameCommitted.value = false
      activeBackend.value = 'none'
      updateStage('none')
      onFallback(result.reason ?? 'sr-present-failed')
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
    const activeRuntime = ensureRuntime()
    const cachedHit = matchCachedSr(img, activeSrcRect.value)
    if (cachedHit) {
      const localUvRect = mapSubRectToCoverage(activeSrcRect.value, cachedHit.coverageNorm)
      const fastRes = await activeRuntime.renderBitmap({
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
          releaseCanvas(activeRuntime, canvas, isDisposed.value)
          teardownResources(isDisposed.value)
        }
        return
      }

      if (fastRes.ok) {
        lastRenderedTarget = { width: targetWidth, height: targetHeight }
        if (activeBackend.value !== fastRes.backend) {
          activeBackend.value = fastRes.backend
          onBackendChange(fastRes.backend)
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

      cachedSr = null
      if (fastRes.needsCanvasReplacement && swapAttempt < MAX_CANVAS_SWAPS) {
        lastRenderedTarget = null
        frameCommitted.value = false
        updateStage('none')
        releaseCanvas(activeRuntime, canvas, true)
        canvasKey.value += 1
        await nextTick()
        if (gen === renderGeneration && shouldRender.value) {
          await renderCurrentFrame(swapAttempt + 1, blankRetryAttempt)
        }
        return
      }
    }

    if (!isInFlightSrCovering(img, activeSrcRect.value)) {
      abortPendingSr()
    }
    cachedSr = null

    const result = await activeRuntime.render({
      canvas,
      image: img,
      level: rcasLevel.value,
      uvRect: activeSrcRect.value,
      targetWidth,
      targetHeight,
      onBackingShrunk: handleBackingShrunk,
    })

    if (gen !== renderGeneration || !shouldRender.value) {
      if (!shouldRender.value) {
        releaseCanvas(activeRuntime, canvas, isDisposed.value)
        teardownResources(isDisposed.value)
      }
      return
    }

    if (result.ok) {
      lastRenderedTarget = { width: targetWidth, height: targetHeight }
      if (activeBackend.value !== result.backend) {
        activeBackend.value = result.backend
        onBackendChange(result.backend)
      }
      updateStage('rcas')
      frameCommitted.value = true
      if (isAiMode.value && !isInFlightSrCovering(img, activeSrcRect.value)) {
        void scheduleStage2TileSr(img, activeSrcRect.value, targetWidth, targetHeight)
      }
      return
    }

    lastRenderedTarget = null
    frameCommitted.value = false
    updateStage('none')

    if (result.needsCanvasReplacement && swapAttempt < MAX_CANVAS_SWAPS) {
      releaseCanvas(activeRuntime, canvas, true)
      canvasKey.value += 1
      await nextTick()
      if (gen === renderGeneration && shouldRender.value) {
        await renderCurrentFrame(swapAttempt + 1, blankRetryAttempt)
      }
      return
    }

    if (result.reason === 'silent-blank-detected' && blankRetryAttempt < 1) {
      await renderCurrentFrame(swapAttempt, blankRetryAttempt + 1)
      return
    }

    activeBackend.value = 'none'
    if (isAiMode.value) {
      abortPendingSr()
      setAiUpscaleStatus('fallback')
    }
    onFallback(result.reason ?? 'render-failed')
  }

  // 监听 WebGPU device.lost / uncapturederror：瞬间露回原生 <img> 并换新 <canvas> 降级 WebGL2
  function handleRuntimeDeviceLost(reason: string) {
    renderGeneration += 1
    abortPendingSr()
    clearCachedSr(false)
    lastRenderedTarget = null
    lastScheduledTarget = null
    frameCommitted.value = false
    activeBackend.value = 'none'
    updateStage('none')
    onFallback(reason)

    const prevCanvas = canvasEl.value
    if (prevCanvas) {
      releaseCanvas(boundRuntime, prevCanvas, true)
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
  }

  ensureRuntime()
  ensureUpscaler()

  // 为当前挂载的 <canvas> 绑定 WebGL2 上下文丢失与恢复事件（随 canvasKey 重建自动重绑）
  watch(
    canvasEl,
    (canvas, _prev, onCleanup) => {
      if (!canvas) return
      const onContextLost = (event: Event) => {
        if (isDisposed.value) return
        event.preventDefault()
        const isDeliberateTeardown =
          intentionallyDisposedCanvases.has(canvas) ||
          boundRuntime === null ||
          (typeof document !== 'undefined' && document.visibilityState === 'hidden')
        renderGeneration += 1
        abortPendingSr()
        clearCachedSr(false)
        lastRenderedTarget = null
        lastScheduledTarget = null
        frameCommitted.value = false
        activeBackend.value = 'none'
        updateStage('none')
        boundRuntime?.handleWebGLContextLost(canvas)
        if (!isDeliberateTeardown) {
          onFallback('webglcontextlost')
        }
      }
      const onContextRestored = () => {
        if (isDisposed.value) return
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

  // 同步守卫：退出放大时立即驱逐 2× 纹理并进入宽限期空闲回收（保活温热 ORT 会话）；
  // 显式切离 `'ai'` 时立即释放 ORT 会话；关闭清晰度时同步释放画布资源。
  watch(
    [() => props.active, () => props.clarityLevel, isAiMode],
    ([isActive, level, aiActive], prev) => {
      const wasAiActive = prev?.[2] ?? false
      if (!isActive) {
        teardownResources()
        setAiUpscaleStatus('idle')
        boundUpscaler?.markIdle()
        return
      }
      if (!aiActive && wasAiActive) {
        abortPendingSr()
        clearCachedSr(true)
        setAiUpscaleStatus('idle')
        boundUpscaler?.releaseSession()
      }
      if (level === 'off') {
        teardownResources()
        setAiUpscaleStatus('idle')
      }
    },
    { flush: 'sync' },
  )

  // 裁剪矩形变化时：保留缓存命中或保活在途覆盖式 SR，其余立即中止防错位闪烁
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
          // 防御部分浏览器/合成环境下 devicePixelContentBoxSize 漏乘 DPR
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
            boundUpscaler?.markIdle()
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

    if (typeof document !== 'undefined') {
      // 标签页切后台时全局钩子会硬销毁共享 GPU/Worker；回前台后重新绑定新单例并无缝重绘（可直命 Blob LRU）
      const onVisibilityChange = () => {
        if (isDisposed.value) return
        if (document.visibilityState === 'hidden') {
          if (canvasEl.value) {
            intentionallyDisposedCanvases.add(canvasEl.value)
          }
          renderGeneration += 1
          pendingRender = false
          abortPendingSr()
          clearCachedSr(false)
          lastRenderedTarget = null
          lastScheduledTarget = null
          frameCommitted.value = false
          activeBackend.value = 'none'
          updateStage('none')
          unsubscribeDeviceLost?.()
          unsubscribeDeviceLost = null
          boundRuntime = null
          boundUpscaler = null
          setAiUpscaleStatus('idle')
        } else if (document.visibilityState === 'visible') {
          const needsCanvasReplacement = Boolean(
            canvasEl.value && intentionallyDisposedCanvases.has(canvasEl.value),
          )
          if (needsCanvasReplacement || shouldRender.value) {
            // 切后台硬销毁可能已调用 WEBGL_lose_context，且旧 <canvas> 已登记为 deliberate teardown；
            // 回前台时无论当前是否处于放大态均递增 canvasKey 换新节点，确保后续放大不会沿用旧节点吞掉真实 webglcontextlost
            canvasKey.value += 1
          }
          if (shouldRender.value) {
            requestRender()
          }
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      visibilityChangeCleanup = () => {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  })

  function cleanupAll() {
    if (isDisposed.value) return
    isDisposed.value = true
    unsubscribeDeviceLost?.()
    unsubscribeDeviceLost = null
    if (visibilityChangeCleanup) {
      visibilityChangeCleanup()
      visibilityChangeCleanup = null
    }
    if (resizeObserver) {
      resizeObserver.disconnect()
      resizeObserver = null
    }
    if (intersectionObserver) {
      intersectionObserver.disconnect()
      intersectionObserver = null
    }
    teardownResources(true)
    setAiUpscaleStatus('idle')
    boundUpscaler?.markIdle()
    boundRuntime = null
    boundUpscaler = null
  }

  onBeforeUnmount(cleanupAll)
  onScopeDispose(cleanupAll)

  return {
    canvasKey,
    frameCommitted,
    activeBackend,
    activeStage,
    overlayBoxStyle,
  }
}
