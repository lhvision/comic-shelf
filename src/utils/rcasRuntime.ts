/**
 * @file rcasRuntime.ts
 * @description 纸间画页清晰度共享 GPU 运行时管理器（WebGPU 优先 + WebGL2 兜底，ADR 0042 Track B1 / Track C 共用）。
 *
 * 工程护栏：
 * 1. **严格 Canvas 上下文互斥**：WebGPU Adapter / Device / Pipeline 全部就绪且画布非零前严禁调用 `getContext('webgpu')`；
 *    已绑定 WebGPU 的画布失效时返回 `needsCanvasReplacement: true`，由调用方重建全新 `<canvas>` DOM 后再回退 WebGL2；
 * 2. **初始化代次与销毁守卫（`gpuEpoch` / `isDestroyed`）**：若 `destroy()` 或 `teardownSharedWebGpu()` 发生在
 *    `requestAdapter` / `requestDevice` / 着色器编译异步期间，在途回调必须立即销毁新设备绝不泄漏；
 * 3. **双管线共享呈现通道**：Stage 1 RCAS 与 Stage 2 2× SR 位图直通（含 0ms 缓存 UV 重投影）共用同一套
 *    WebGPU / WebGL2 提交与 1×1 角像素静默白屏探测逻辑；整页 2× 纹理上传时支持主动驱逐 Stage 1 源纹理控显存。
 */

import { toFiniteNumber } from '@/utils/math'
import {
  computeSourceUploadRegion,
  createBackingHysteresisManager,
  getVerifiedNonBlankAreaPx,
  markVerifiedNonBlankAreaPx,
  MAX_CANVAS_DIMENSION,
  normalizeUvRect,
  probeWebGL2CornerNonBlank,
  recordCanvasSilentBlank,
  type NormalizedUvRect,
  type SourceUploadRegion,
} from '@/utils/canvasBackingGuard'
import {
  FSR_RCAS_LIMIT,
  RCAS_GLSL_FRAG_SHADER,
  RCAS_GLSL_VERT_SHADER,
  RCAS_SHARPNESS_PRESETS,
  RCAS_WGSL_SHADER,
  type ClarityBackend,
  type RcasClarityLevel,
} from '@/utils/rcasShaders'
import { runInWebGpuErrorScopes } from '@/utils/webgpuErrorScope'
import { registerZoomRuntimeCleanup } from '@/utils/rcasLifecycle'

/** WebGPU 标志位常量（兼容 jsdom 等无全局枚举环境） */
const GPU_TEX_COPY_SRC = 0x01
const GPU_TEX_COPY_DST = 0x02
const GPU_TEX_BINDING = 0x04
const GPU_TEX_RENDER_ATTACHMENT = 0x10
const GPU_BUF_MAP_READ = 0x0001
const GPU_BUF_COPY_DST = 0x0008
const GPU_BUF_UNIFORM = 0x0040
const GPU_MAP_READ = 0x0001
const GPU_STAGE_FRAGMENT = 0x2

/** 单次 RCAS 渲染请求 */
export interface RcasRenderRequest {
  /** 目标覆层 `<canvas>` 元素 */
  canvas: HTMLCanvasElement
  /** 已解码就绪的源漫画 `<img>` 元素 */
  image: HTMLImageElement
  /** 当前清晰度档位 */
  level: RcasClarityLevel
  /** 源图归一化可见裁剪矩形（缺省为全图 0..1） */
  uvRect?: NormalizedUvRect
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理宽度 */
  targetWidth: number
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理高度 */
  targetHeight: number
  /** 缩容迟滞窗口到期后回调，通知调用方在缩容后的画布重绘一帧 */
  onBackingShrunk?: () => void
}

/** 单次 RCAS / SR 渲染结果 */
export interface RcasRenderResult {
  ok: boolean
  backend: ClarityBackend
  /** 若当前 `<canvas>` 曾绑定过 WebGPU 且已失效，调用方须卸载重建新 `<canvas>` 再降级 WebGL2 */
  needsCanvasReplacement?: boolean
  /** 失败或回退原因标识 */
  reason?: string
}

/** 单次位图直通呈现请求（供 Track C 3A 端侧 Tile SR 复用既有 WebGPU/WebGL2 上下文绘制或 0ms 缓存 UV 重投影） */
export interface BitmapPresentRequest {
  /** 目标覆层 `<canvas>` 元素（严禁在其上调用 `getContext('2d')`） */
  canvas: HTMLCanvasElement
  /**
   * 已拼接完成的 2× 超分 `ImageBitmap`（由调用方在重试/呈现结束后的 `finally` 中 `close()`）；
   * 传 `null` 时按 `cacheKey` 复用常驻 GPU 纹理直接重投影（0ms 平移重绘，跳过纹理上传），未命中返回 `bitmap-cache-miss`。
   */
  bitmap: ImageBitmap | null
  /** 可选驻留纹理缓存键（上传非空位图时绑定当前 GPU 纹理，传 `bitmap: null` 时用于命中校验） */
  cacheKey?: string
  /** 位图内精确亚像素 UV 裁剪矩形（缺省为全图 0..1） */
  uvRect?: NormalizedUvRect
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理宽度 */
  targetWidth: number
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理高度 */
  targetHeight: number
  /** 整页 2× 纹理上传完成后是否同步驱逐 Stage 1 源纹理以守住 `< 100 MB` VRAM 预算 */
  evictSourceTexture?: boolean
  /** 缩容迟滞窗口到期后回调，通知调用方在缩容后的画布重绘一帧 */
  onBackingShrunk?: () => void
}

/** 共享 GPU 清晰度运行时契约 */
export interface SharedRcasRuntime {
  /** 在指定画布上执行防振铃 RCAS 渲染（自动处理 WebGPU → WebGL2 回退与缩容迟滞） */
  render: (request: RcasRenderRequest) => Promise<RcasRenderResult>
  /** 在同一 WebGPU / WebGL2 画布上直通呈现 2× 超分 `ImageBitmap` 或复用常驻纹理执行 0ms UV 重投影 */
  renderBitmap: (request: BitmapPresentRequest) => Promise<RcasRenderResult>
  /** 查询指定 `cacheKey` 对应的 2× 超分纹理是否仍常驻于当前活跃 GPU 上下文 */
  hasCachedBitmap: (cacheKey: string) => boolean
  /** 主动销毁常驻 2× 超分 GPU 纹理并清空缓存键 */
  clearCachedBitmap: () => void
  /** 获取当前探测到的硬件最大 2D 纹理边长（未初始化时回落 4096） */
  getMaxTextureDimension2D: () => number
  /** 释放绑定于指定 `<canvas>` 的纹理/缓冲/迟滞定时器并清零画布（`disposeContext` 为 true 时同步释放 WebGL2 上下文槽位） */
  releaseCanvas: (
    canvas: HTMLCanvasElement | null | undefined,
    options?: { disposeContext?: boolean },
  ) => void
  /** 处理 WebGL2 `webglcontextlost` 通知，清理失活上下文缓存 */
  handleWebGLContextLost: (canvas: HTMLCanvasElement) => void
  /** 订阅 WebGPU `device.lost` / `uncapturederror` 事件，返回取消订阅函数 */
  onDeviceLost: (listener: (reason: string) => void) => () => void
  /** 彻底销毁共享 GPU Device、管线、全部纹理与定时器 */
  destroy: () => void
}

interface WebGpuState {
  device: GPUDevice
  pipeline: GPURenderPipeline
  passthroughPipeline: GPURenderPipeline
  sharedBindGroupLayout: GPUBindGroupLayout | null
  sampler: GPUSampler
  uniformBuffer: GPUBuffer
  uniformScratch: Float32Array<ArrayBuffer>
  format: GPUTextureFormat
  maxTextureDimension2D: number
  uncapturedErrorHandler: (event: Event) => void
}

interface CachedGpuSourceTexture {
  image: HTMLImageElement
  src: string
  cropX: number
  cropY: number
  srcCropW: number
  srcCropH: number
  width: number
  height: number
  texture: GPUTexture
  bindGroup: GPUBindGroup
}

interface CachedGpuBitmapTexture {
  texture: GPUTexture
  bindGroup: GPUBindGroup
  width: number
  height: number
  cacheKey: string | null
}

interface WebGl2CanvasState {
  gl: WebGL2RenderingContext
  program: WebGLProgram
  vao: WebGLVertexArrayObject | null
  texture: WebGLTexture | null
  sourceWidth: number
  sourceHeight: number
  bitmapTexture: WebGLTexture | null
  bitmapWidth: number
  bitmapHeight: number
  bitmapCacheKey: string | null
  boundTexture: WebGLTexture | null
  lastViewportW: number
  lastViewportH: number
  lastStepX: number
  lastStepY: number
  lastSharpness: number
  lastLimit: number
  uniforms: {
    uTex: WebGLUniformLocation | null
    uUvRect: WebGLUniformLocation | null
    uTexelStep: WebGLUniformLocation | null
    uSharpness: WebGLUniformLocation | null
    uLimit: WebGLUniformLocation | null
  }
  maxTextureDimension2D: number
  cachedSrc: string
  cachedCropKey: string
}

function createSharedRcasRuntime(): SharedRcasRuntime {
  // 严格记录曾调用过 getContext('webgpu') 的 <canvas>，杜绝在同节点误调 getContext('webgl2')
  const webgpuBoundCanvases = new WeakSet<HTMLCanvasElement>()
  const configuredWebGpuCanvases = new WeakMap<
    HTMLCanvasElement,
    { context: GPUCanvasContext; supportsCopySrc: boolean }
  >()
  const webgl2CanvasStates = new WeakMap<HTMLCanvasElement, WebGl2CanvasState>()
  const backingHysteresis = createBackingHysteresisManager()
  const trackedWebGpuCanvases = new Set<HTMLCanvasElement>()
  const trackedWebGlCanvases = new Set<HTMLCanvasElement>()
  const deviceLostListeners = new Set<(reason: string) => void>()

  let gpuState: WebGpuState | null = null
  let gpuInitPromise: Promise<WebGpuState | null> | null = null
  let gpuDisabled = false
  let gpuEpoch = 0
  let isDestroyed = false
  let directImageCopyUnsupported = false
  let activeGpuSourceTex: CachedGpuSourceTexture | null = null
  let activeGpuBitmapTex: CachedGpuBitmapTexture | null = null
  let cachedMaxTexDim = MAX_CANVAS_DIMENSION

  function notifyDeviceLost(reason: string) {
    for (const listener of Array.from(deviceLostListeners)) {
      try {
        listener(reason)
      } catch {
        // 隔离外部订阅者异常
      }
    }
  }

  function destroyActiveGpuSourceTexture() {
    if (activeGpuSourceTex) {
      try {
        activeGpuSourceTex.texture.destroy()
      } catch {
        // ignore
      }
      activeGpuSourceTex = null
    }
  }

  function destroyActiveGpuBitmapTexture() {
    if (activeGpuBitmapTex) {
      try {
        activeGpuBitmapTex.texture.destroy()
      } catch {
        // ignore
      }
      activeGpuBitmapTex = null
    }
  }

  function destroyWebGl2SourceTexture(glState: WebGl2CanvasState) {
    if (glState.texture) {
      if (glState.boundTexture === glState.texture) {
        glState.boundTexture = null
      }
      const lost = typeof glState.gl.isContextLost === 'function' && glState.gl.isContextLost()
      if (!lost) {
        try {
          glState.gl.deleteTexture(glState.texture)
        } catch {
          // ignore
        }
      }
      glState.texture = null
    }
    glState.sourceWidth = 0
    glState.sourceHeight = 0
    glState.cachedSrc = ''
    glState.cachedCropKey = ''
  }

  function destroyWebGl2BitmapTexture(glState: WebGl2CanvasState) {
    if (glState.bitmapTexture) {
      if (glState.boundTexture === glState.bitmapTexture) {
        glState.boundTexture = null
      }
      const lost = typeof glState.gl.isContextLost === 'function' && glState.gl.isContextLost()
      if (!lost) {
        try {
          glState.gl.deleteTexture(glState.bitmapTexture)
        } catch {
          // ignore
        }
      }
      glState.bitmapTexture = null
    }
    glState.bitmapWidth = 0
    glState.bitmapHeight = 0
    glState.bitmapCacheKey = null
  }

  function destroyDeviceSafely(
    device: GPUDevice,
    handler?: (event: Event) => void,
    uniformBuffer?: GPUBuffer,
  ) {
    if (handler) {
      try {
        device.removeEventListener?.('uncapturederror', handler)
      } catch {
        // ignore
      }
    }
    if (uniformBuffer) {
      try {
        uniformBuffer.destroy()
      } catch {
        // ignore
      }
    }
    try {
      device.destroy()
    } catch {
      // ignore
    }
  }

  function teardownSharedWebGpu(reason: string, markDisabled: boolean, zeroCanvases = false) {
    gpuEpoch += 1
    const prev = gpuState
    gpuState = null
    gpuInitPromise = null
    if (markDisabled) {
      gpuDisabled = true
    }
    for (const canvas of Array.from(trackedWebGpuCanvases)) {
      backingHysteresis.clear(canvas)
      const configuredGpu = configuredWebGpuCanvases.get(canvas)
      if (configuredGpu) {
        try {
          configuredGpu.context.unconfigure?.()
        } catch {
          // ignore
        }
        configuredWebGpuCanvases.delete(canvas)
      }
      trackedWebGpuCanvases.delete(canvas)
      if (zeroCanvases) {
        canvas.width = 0
        canvas.height = 0
      }
    }
    destroyActiveGpuSourceTexture()
    destroyActiveGpuBitmapTexture()
    if (prev) {
      destroyDeviceSafely(prev.device, prev.uncapturedErrorHandler, prev.uniformBuffer)
    }
    if (reason && !isDestroyed) {
      notifyDeviceLost(reason)
    }
  }

  /**
   * 懒初始化共享 WebGPU Device 与 RCAS 管线。
   * 严守上下文互斥与销毁代次不变量：全程不接触任何 `<canvas>`；初始化途中若遭遇 `destroy()` 或降级，立即销毁新设备。
   */
  async function ensureWebGpuReady(): Promise<WebGpuState | null> {
    if (isDestroyed || gpuDisabled) return null
    if (gpuState) return gpuState
    if (gpuInitPromise) return gpuInitPromise

    const initEpoch = gpuEpoch
    const isStale = () => isDestroyed || gpuDisabled || initEpoch !== gpuEpoch

    const initPromise = (async () => {
      if (typeof navigator === 'undefined' || !navigator.gpu?.requestAdapter) {
        gpuDisabled = true
        return null
      }
      let acquiredDevice: GPUDevice | null = null
      let attachedUncapturedHandler: ((event: Event) => void) | undefined
      try {
        const adapter = await navigator.gpu.requestAdapter()
        if (isStale()) return null
        if (!adapter || typeof adapter.requestDevice !== 'function') {
          gpuDisabled = true
          return null
        }

        const device = await adapter.requestDevice()
        if (!device) {
          if (!isStale()) gpuDisabled = true
          return null
        }
        acquiredDevice = device
        if (isStale()) {
          acquiredDevice = null
          destroyDeviceSafely(device)
          return null
        }

        const format: GPUTextureFormat =
          typeof navigator.gpu.getPreferredCanvasFormat === 'function'
            ? navigator.gpu.getPreferredCanvasFormat()
            : 'bgra8unorm'

        const hwLimit = toFiniteNumber(device.limits?.maxTextureDimension2D, MAX_CANVAS_DIMENSION)
        const maxTextureDimension2D = hwLimit > 0 ? hwLimit : MAX_CANVAS_DIMENSION

        const uncapturedErrorHandler = () => {
          if (!isDestroyed && gpuState?.device === device) {
            teardownSharedWebGpu('webgpu-uncapturederror', true)
          }
        }
        device.addEventListener?.('uncapturederror', uncapturedErrorHandler)
        attachedUncapturedHandler = uncapturedErrorHandler

        const setupResult = await runInWebGpuErrorScopes(device, async () => {
          const shaderModule = device.createShaderModule({ code: RCAS_WGSL_SHADER })
          if (typeof shaderModule.getCompilationInfo === 'function') {
            const info = await shaderModule.getCompilationInfo()
            const errMsg = info.messages.find((m) => m.type === 'error')
            if (errMsg) {
              throw new Error(`WGSL compile error: ${errMsg.message}`)
            }
          }

          const sampler = device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
          })

          const uniformBuffer = device.createBuffer({
            size: 32,
            usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
          })

          // 显式声明共享 BindGroupLayout（minBindingSize: 32）与 PipelineLayout，
          // 允许双管线共享绑定布局并支持纹理级 GPUBindGroup 长期缓存复用
          const hasExplicitLayout =
            typeof device.createBindGroupLayout === 'function' &&
            typeof device.createPipelineLayout === 'function'
          const sharedBindGroupLayout = hasExplicitLayout
            ? device.createBindGroupLayout({
                entries: [
                  { binding: 0, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
                  {
                    binding: 1,
                    visibility: GPU_STAGE_FRAGMENT,
                    texture: { sampleType: 'float', viewDimension: '2d', multisampled: false },
                  },
                  {
                    binding: 2,
                    visibility: GPU_STAGE_FRAGMENT,
                    buffer: { type: 'uniform', minBindingSize: 32 },
                  },
                ],
              })
            : null
          const pipelineLayout: GPUPipelineLayout | 'auto' = sharedBindGroupLayout
            ? device.createPipelineLayout({ bindGroupLayouts: [sharedBindGroupLayout] })
            : 'auto'

          // 显式指定 entryPoint（MDN BCD: Safari 不支持 optional_entryPoint）
          const rcasPipelineDesc: GPURenderPipelineDescriptor = {
            layout: pipelineLayout,
            vertex: { module: shaderModule, entryPoint: 'vsMain' },
            fragment: { module: shaderModule, entryPoint: 'fsMain', targets: [{ format }] },
            primitive: { topology: 'triangle-list' },
          }
          const passthroughPipelineDesc: GPURenderPipelineDescriptor = {
            layout: pipelineLayout,
            vertex: { module: shaderModule, entryPoint: 'vsMain' },
            fragment: {
              module: shaderModule,
              entryPoint: 'fsPassthrough',
              targets: [{ format }],
            },
            primitive: { topology: 'triangle-list' },
          }

          // 优先使用 createRenderPipelineAsync 并行编译双管线，避免冷启动阻塞主线程
          const [pipeline, passthroughPipeline] =
            typeof device.createRenderPipelineAsync === 'function'
              ? await Promise.all([
                  device.createRenderPipelineAsync(rcasPipelineDesc),
                  device.createRenderPipelineAsync(passthroughPipelineDesc),
                ])
              : [
                  device.createRenderPipeline(rcasPipelineDesc),
                  device.createRenderPipeline(passthroughPipelineDesc),
                ]

          return {
            pipeline,
            passthroughPipeline,
            sharedBindGroupLayout,
            sampler,
            uniformBuffer,
          }
        })

        if (!setupResult.ok) {
          acquiredDevice = null
          destroyDeviceSafely(device, uncapturedErrorHandler)
          if (!isStale()) gpuDisabled = true
          return null
        }

        if (isStale()) {
          acquiredDevice = null
          destroyDeviceSafely(device, uncapturedErrorHandler, setupResult.value.uniformBuffer)
          return null
        }

        cachedMaxTexDim = maxTextureDimension2D
        const state: WebGpuState = {
          device,
          pipeline: setupResult.value.pipeline,
          passthroughPipeline: setupResult.value.passthroughPipeline,
          sharedBindGroupLayout: setupResult.value.sharedBindGroupLayout,
          sampler: setupResult.value.sampler,
          uniformBuffer: setupResult.value.uniformBuffer,
          uniformScratch: new Float32Array(new ArrayBuffer(32)),
          format,
          maxTextureDimension2D,
          uncapturedErrorHandler,
        }

        gpuState = state
        acquiredDevice = null

        // 监听 device.lost：立即可见地通知调用方隐藏画布并切至全新 <canvas> 走 WebGL2 回退
        void device.lost?.then((info) => {
          if (!isDestroyed && gpuState?.device === device) {
            teardownSharedWebGpu(`webgpu-device-lost:${info?.reason ?? 'unknown'}`, true)
          }
        })

        return state
      } catch {
        if (acquiredDevice) {
          destroyDeviceSafely(acquiredDevice, attachedUncapturedHandler)
        }
        if (!isStale()) gpuDisabled = true
        return null
      }
    })()

    gpuInitPromise = initPromise
    const resolved = await initPromise
    if (!resolved && gpuInitPromise === initPromise) {
      gpuInitPromise = null
    }
    return resolved
  }

  function configureWebGpuCanvas(
    canvas: HTMLCanvasElement,
    state: WebGpuState,
  ): { context: GPUCanvasContext; supportsCopySrc: boolean } | null {
    // 严禁对 0×0 画布调用 context.configure()（Dawn 会立即抛出 Extent3D(0,0,1) ValidateTextureDescriptor 并触发 uncapturederror）
    if (canvas.width <= 0 || canvas.height <= 0) {
      return null
    }
    const existing = configuredWebGpuCanvases.get(canvas)
    if (existing) return existing

    // 只有走到这里（adapter/device/pipeline 全部就绪且画布已具备非零物理尺寸）才允许首次调用 getContext('webgpu')
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null
    if (!context) {
      return null
    }
    webgpuBoundCanvases.add(canvas)
    if (typeof context.configure !== 'function') {
      return null
    }

    const baseConfig = {
      device: state.device,
      format: state.format,
      alphaMode: 'opaque' as const,
    }
    try {
      context.configure({ ...baseConfig, usage: GPU_TEX_RENDER_ATTACHMENT | GPU_TEX_COPY_SRC })
      const entry = { context, supportsCopySrc: true }
      configuredWebGpuCanvases.set(canvas, entry)
      trackedWebGpuCanvases.add(canvas)
      return entry
    } catch {
      try {
        context.configure({ ...baseConfig, usage: GPU_TEX_RENDER_ATTACHMENT })
        const entry = { context, supportsCopySrc: false }
        configuredWebGpuCanvases.set(canvas, entry)
        trackedWebGpuCanvases.add(canvas)
        return entry
      } catch {
        return null
      }
    }
  }

  async function readWebGpuProbeBuffer(
    readBuffer: GPUBuffer,
  ): Promise<'non-blank' | 'blank' | 'skipped'> {
    if (typeof readBuffer.mapAsync !== 'function') {
      try {
        readBuffer.destroy()
      } catch {
        // ignore
      }
      return 'skipped'
    }
    try {
      await readBuffer.mapAsync(GPU_MAP_READ)
      const data = new Uint8Array(readBuffer.getMappedRange(0, 4))
      const alpha = data[3] ?? 0
      readBuffer.unmap()
      return alpha > 0 ? 'non-blank' : 'blank'
    } catch {
      return 'skipped'
    } finally {
      try {
        readBuffer.destroy()
      } catch {
        // ignore
      }
    }
  }

  function createTextureBindGroup(
    state: WebGpuState,
    pipeline: GPURenderPipeline,
    texture: GPUTexture,
  ): GPUBindGroup {
    return state.device.createBindGroup({
      layout: state.sharedBindGroupLayout ?? pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: state.sampler },
        { binding: 1, resource: texture.createView() },
        { binding: 2, resource: { buffer: state.uniformBuffer } },
      ],
    })
  }

  function withCroppedScratchCanvas<T>(
    image: HTMLImageElement,
    upload: SourceUploadRegion,
    onReady: (scratch: HTMLCanvasElement) => T,
  ): T | null {
    const scratch = document.createElement('canvas')
    scratch.width = upload.uploadW
    scratch.height = upload.uploadH
    try {
      const ctx2d = scratch.getContext('2d')
      if (!ctx2d) return null
      if (upload.needsDownscale) {
        ctx2d.imageSmoothingEnabled = true
        ctx2d.imageSmoothingQuality = 'high'
      }
      ctx2d.drawImage(
        image,
        upload.cropX,
        upload.cropY,
        upload.srcCropW,
        upload.srcCropH,
        0,
        0,
        upload.uploadW,
        upload.uploadH,
      )
      return onReady(scratch)
    } finally {
      scratch.width = 0
      scratch.height = 0
    }
  }

  function copyImageViaScratchCanvas(
    queue: GPUQueue,
    texture: GPUTexture,
    image: HTMLImageElement,
    upload: SourceUploadRegion,
  ) {
    const copied = withCroppedScratchCanvas(image, upload, (scratch) => {
      queue.copyExternalImageToTexture(
        { source: scratch, origin: { x: 0, y: 0 } },
        { texture },
        { width: upload.uploadW, height: upload.uploadH },
      )
      return true
    })
    if (!copied) {
      throw new Error('2d-scratch-unavailable')
    }
  }

  /**
   * 共享 WebGPU 全屏三角形提交管线（供 Stage 1 RCAS 与 Stage 2 位图直通/0ms 重投影共用）。
   * 在单一双错误边界内完成纹理准备、复用 BindGroup、均匀缓冲写入、RenderPass、可选 1×1 角像素探测与提交。
   */
  async function executeWebGpuPass(options: {
    canvas: HTMLCanvasElement
    state: WebGpuState
    pipeline: GPURenderPipeline
    targetWidth: number
    targetHeight: number
    onBackingShrunk?: () => void
    errorPrefix: string
    prepareBindGroup: () => GPUBindGroup
    uvRect: NormalizedUvRect
    stepX: number
    stepY: number
    sharpness: number
    limit: number
  }): Promise<RcasRenderResult> {
    const {
      canvas,
      state,
      pipeline,
      targetWidth,
      targetHeight,
      onBackingShrunk,
      errorPrefix,
      prepareBindGroup,
      uvRect,
      stepX,
      stepY,
      sharpness,
      limit,
    } = options

    // 必须先将画布物理尺寸置为非零（>= 1×1）再调用 context.configure()，避免 Dawn 报错 Extent3D(0,0,1)
    const { width: backingW, height: backingH } = backingHysteresis.apply(
      canvas,
      targetWidth,
      targetHeight,
      state.maxTextureDimension2D,
      onBackingShrunk,
    )

    const configured = configureWebGpuCanvas(canvas, state)
    if (!configured) {
      gpuDisabled = true
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: webgpuBoundCanvases.has(canvas),
        reason: 'webgpu-configure-failed',
      }
    }

    const areaPx = backingW * backingH
    const needsProbe =
      configured.supportsCopySrc &&
      areaPx > getVerifiedNonBlankAreaPx() &&
      typeof state.device.createBuffer === 'function'

    let probeReadBuffer: GPUBuffer | null = null

    const renderRes = await runInWebGpuErrorScopes(state.device, () => {
      const bindGroup = prepareBindGroup()
      const uniforms = state.uniformScratch
      uniforms[0] = uvRect.sx
      uniforms[1] = uvRect.sy
      uniforms[2] = uvRect.sw
      uniforms[3] = uvRect.sh
      uniforms[4] = stepX
      uniforms[5] = stepY
      uniforms[6] = sharpness
      uniforms[7] = limit
      state.device.queue.writeBuffer(state.uniformBuffer, 0, uniforms)

      const targetTexture = configured.context.getCurrentTexture()
      const encoder = state.device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: targetTexture.createView(),
            loadOp: 'clear',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            storeOp: 'store',
          },
        ],
      })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.draw(3)
      pass.end()

      // 在同一 CommandEncoder 与 error scope 内录完 1×1 角像素拷出，绝不跨异步边界引用过期的 swapchain 纹理
      if (needsProbe && typeof encoder.copyTextureToBuffer === 'function') {
        probeReadBuffer = state.device.createBuffer({
          size: 256, // WebGPU copyTextureToBuffer 要求 bytesPerRow 为 256 的倍数
          usage: GPU_BUF_COPY_DST | GPU_BUF_MAP_READ,
        })
        encoder.copyTextureToBuffer(
          { texture: targetTexture, origin: { x: 0, y: 0, z: 0 } },
          { buffer: probeReadBuffer, bytesPerRow: 256, rowsPerImage: 1 },
          { width: 1, height: 1, depthOrArrayLayers: 1 },
        )
      }

      state.device.queue.submit([encoder.finish()])
    })

    if (isDestroyed || gpuState !== state) {
      if (probeReadBuffer) {
        try {
          ;(probeReadBuffer as GPUBuffer).destroy()
        } catch {
          // ignore
        }
      }
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: !isDestroyed && webgpuBoundCanvases.has(canvas),
        reason: isDestroyed ? 'runtime-destroyed' : `${errorPrefix}:device-lost`,
      }
    }

    if (!renderRes.ok) {
      if (probeReadBuffer) {
        try {
          ;(probeReadBuffer as GPUBuffer).destroy()
        } catch {
          // ignore
        }
      }
      teardownSharedWebGpu('', true)
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: webgpuBoundCanvases.has(canvas),
        reason: `${errorPrefix}:${renderRes.error}`,
      }
    }

    if (probeReadBuffer) {
      const probeResult = await readWebGpuProbeBuffer(probeReadBuffer)
      if (isDestroyed || gpuState !== state) {
        return {
          ok: false,
          backend: 'none',
          needsCanvasReplacement: !isDestroyed && webgpuBoundCanvases.has(canvas),
          reason: isDestroyed ? 'runtime-destroyed' : `${errorPrefix}:device-lost`,
        }
      }
      if (probeResult === 'blank') {
        recordCanvasSilentBlank(areaPx)
        return { ok: false, backend: 'none', reason: 'silent-blank-detected' }
      }
      if (probeResult === 'non-blank') {
        markVerifiedNonBlankAreaPx(areaPx)
      }
    }

    return { ok: true, backend: 'webgpu' }
  }

  function matchesCachedGpuSource(
    cached: CachedGpuSourceTexture | null,
    image: HTMLImageElement,
    imgSrc: string,
    upload: SourceUploadRegion,
  ): boolean {
    return Boolean(
      cached &&
      cached.image === image &&
      cached.src === imgSrc &&
      cached.cropX === upload.cropX &&
      cached.cropY === upload.cropY &&
      cached.srcCropW === upload.srcCropW &&
      cached.srcCropH === upload.srcCropH &&
      cached.width === upload.uploadW &&
      cached.height === upload.uploadH,
    )
  }

  async function renderWithWebGpu(
    request: RcasRenderRequest,
    state: WebGpuState,
  ): Promise<RcasRenderResult> {
    const { canvas, image, level, onBackingShrunk } = request
    const sharpness = RCAS_SHARPNESS_PRESETS[level]
    if (sharpness <= 0) {
      return { ok: false, backend: 'none', reason: 'clarity-off' }
    }

    const uvRect = normalizeUvRect(request.uvRect)
    const upload = computeSourceUploadRegion(
      image.naturalWidth,
      image.naturalHeight,
      uvRect,
      state.maxTextureDimension2D,
    )
    const imgSrc = image.currentSrc || image.src

    // 若已探测到当前引擎（Safari / iOS WebGPU）不支持 copyExternalImageToTexture 直接传入 HTMLImageElement，
    // 优先经硬件加速的 createImageBitmap 裁切后上传（出错自动回退至同步 2D 离屏画布）
    let preCroppedBitmap: ImageBitmap | null = null
    if (
      directImageCopyUnsupported &&
      !upload.needsDownscale &&
      !matchesCachedGpuSource(activeGpuSourceTex, image, imgSrc, upload) &&
      typeof createImageBitmap === 'function'
    ) {
      try {
        preCroppedBitmap = await createImageBitmap(
          image,
          upload.cropX,
          upload.cropY,
          upload.uploadW,
          upload.uploadH,
        )
      } catch {
        preCroppedBitmap = null
      }
      if (isDestroyed || gpuState !== state) {
        try {
          preCroppedBitmap?.close()
        } catch {
          // ignore
        }
        return { ok: false, backend: 'none', reason: 'runtime-destroyed' }
      }
    }

    try {
      return await executeWebGpuPass({
        canvas,
        state,
        pipeline: state.pipeline,
        targetWidth: request.targetWidth,
        targetHeight: request.targetHeight,
        onBackingShrunk,
        errorPrefix: 'webgpu-render-error',
        uvRect: upload.localUvRect,
        stepX: 1 / upload.uploadW,
        stepY: 1 / upload.uploadH,
        sharpness,
        limit: FSR_RCAS_LIMIT,
        prepareBindGroup: () => {
          // 回到 Stage 1 RCAS 时立即销毁未被引用的 Stage 2 SR 纹理，避免残留占用 VRAM
          destroyActiveGpuBitmapTexture()
          const currentSource = activeGpuSourceTex
          if (currentSource && matchesCachedGpuSource(currentSource, image, imgSrc, upload)) {
            return currentSource.bindGroup
          }

          // 同尺寸翻页或长条漫局部平移：原地复写已有 GPUTexture 与 BindGroup，避免反复销毁/重分配 VRAM
          const reusable =
            currentSource !== null &&
            currentSource.width === upload.uploadW &&
            currentSource.height === upload.uploadH
              ? currentSource
              : null
          let sourceTexture: GPUTexture
          if (reusable) {
            sourceTexture = reusable.texture
          } else {
            destroyActiveGpuSourceTexture()
            sourceTexture = state.device.createTexture({
              size: { width: upload.uploadW, height: upload.uploadH },
              format: 'rgba8unorm',
              usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST | GPU_TEX_RENDER_ATTACHMENT,
            })
          }

          let bindGroup: GPUBindGroup
          try {
            bindGroup = reusable
              ? reusable.bindGroup
              : createTextureBindGroup(state, state.pipeline, sourceTexture)
            if (upload.needsDownscale) {
              copyImageViaScratchCanvas(state.device.queue, sourceTexture, image, upload)
            } else if (preCroppedBitmap) {
              state.device.queue.copyExternalImageToTexture(
                { source: preCroppedBitmap, origin: { x: 0, y: 0 } },
                { texture: sourceTexture },
                { width: upload.uploadW, height: upload.uploadH },
              )
              try {
                preCroppedBitmap.close()
              } catch {
                // ignore
              }
              preCroppedBitmap = null
            } else if (directImageCopyUnsupported) {
              copyImageViaScratchCanvas(state.device.queue, sourceTexture, image, upload)
            } else {
              try {
                state.device.queue.copyExternalImageToTexture(
                  { source: image, origin: { x: upload.cropX, y: upload.cropY } },
                  { texture: sourceTexture },
                  { width: upload.uploadW, height: upload.uploadH },
                )
              } catch (err) {
                // Safari / iOS / iPadOS WebGPU 的 copyExternalImageToTexture 不支持直接传 HTMLImageElement
                // （MDN BCD htmlimageelement_imagedata_source: false），捕获 TypeError 并回退至 2D 画布保活 WebGPU
                if (err instanceof TypeError) {
                  directImageCopyUnsupported = true
                  copyImageViaScratchCanvas(state.device.queue, sourceTexture, image, upload)
                } else {
                  throw err
                }
              }
            }
          } catch (err) {
            if (!reusable) {
              try {
                sourceTexture.destroy()
              } catch {
                // ignore
              }
            }
            throw err
          }

          activeGpuSourceTex = {
            image,
            src: imgSrc,
            cropX: upload.cropX,
            cropY: upload.cropY,
            srcCropW: upload.srcCropW,
            srcCropH: upload.srcCropH,
            width: upload.uploadW,
            height: upload.uploadH,
            texture: sourceTexture,
            bindGroup,
          }
          return bindGroup
        },
      })
    } finally {
      if (preCroppedBitmap) {
        try {
          preCroppedBitmap.close()
        } catch {
          // ignore
        }
      }
    }
  }

  async function renderBitmapWithWebGpu(
    request: BitmapPresentRequest,
    state: WebGpuState,
  ): Promise<RcasRenderResult> {
    const { canvas, bitmap, cacheKey, evictSourceTexture, onBackingShrunk } = request
    let bmpW = 0
    let bmpH = 0
    let reuseCachedBindGroup: GPUBindGroup | null = null

    if (bitmap === null) {
      if (!cacheKey || !activeGpuBitmapTex || activeGpuBitmapTex.cacheKey !== cacheKey) {
        return { ok: false, backend: 'none', reason: 'bitmap-cache-miss' }
      }
      reuseCachedBindGroup = activeGpuBitmapTex.bindGroup
      bmpW = activeGpuBitmapTex.width
      bmpH = activeGpuBitmapTex.height
    } else {
      bmpW = Math.floor(toFiniteNumber(bitmap.width, 0))
      bmpH = Math.floor(toFiniteNumber(bitmap.height, 0))
      if (bmpW <= 0 || bmpH <= 0) {
        return { ok: false, backend: 'none', reason: 'bitmap-empty' }
      }
      if (bmpW > state.maxTextureDimension2D || bmpH > state.maxTextureDimension2D) {
        return { ok: false, backend: 'none', reason: 'bitmap-exceeds-max-texture' }
      }
    }

    const uvRect = normalizeUvRect(request.uvRect)

    return executeWebGpuPass({
      canvas,
      state,
      pipeline: state.passthroughPipeline,
      targetWidth: request.targetWidth,
      targetHeight: request.targetHeight,
      onBackingShrunk,
      errorPrefix: 'webgpu-bitmap-error',
      uvRect,
      stepX: 1 / bmpW,
      stepY: 1 / bmpH,
      sharpness: 0,
      limit: 0,
      prepareBindGroup: () => {
        if (reuseCachedBindGroup) {
          return reuseCachedBindGroup
        }
        if (evictSourceTexture) {
          destroyActiveGpuSourceTexture()
        }
        const reuseSized =
          activeGpuBitmapTex !== null &&
          activeGpuBitmapTex.width === bmpW &&
          activeGpuBitmapTex.height === bmpH
        let srTexture: GPUTexture
        if (reuseSized && activeGpuBitmapTex) {
          srTexture = activeGpuBitmapTex.texture
        } else {
          destroyActiveGpuBitmapTexture()
          srTexture = state.device.createTexture({
            size: { width: bmpW, height: bmpH },
            format: 'rgba8unorm',
            usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST | GPU_TEX_RENDER_ATTACHMENT,
          })
        }
        let bindGroup: GPUBindGroup
        try {
          bindGroup =
            reuseSized && activeGpuBitmapTex
              ? activeGpuBitmapTex.bindGroup
              : createTextureBindGroup(state, state.passthroughPipeline, srTexture)
          state.device.queue.copyExternalImageToTexture(
            { source: bitmap!, origin: { x: 0, y: 0 } },
            { texture: srTexture },
            { width: bmpW, height: bmpH },
          )
        } catch (err) {
          if (!reuseSized) {
            try {
              srTexture.destroy()
            } catch {
              // ignore
            }
          }
          throw err
        }
        activeGpuBitmapTex = {
          texture: srTexture,
          bindGroup,
          width: bmpW,
          height: bmpH,
          cacheKey: cacheKey ?? null,
        }
        return bindGroup
      },
    })
  }

  function compileGlShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader)
      return null
    }
    return shader
  }

  function ensureWebGl2CanvasState(canvas: HTMLCanvasElement): WebGl2CanvasState | null {
    const existing = webgl2CanvasStates.get(canvas)
    if (existing) {
      if (typeof existing.gl.isContextLost === 'function' && existing.gl.isContextLost()) {
        webgl2CanvasStates.delete(canvas)
        trackedWebGlCanvases.delete(canvas)
      } else {
        return existing
      }
    }

    // 严守上下文互斥：已绑定过 WebGPU 的 <canvas> 严禁调用 getContext('webgl2')
    if (webgpuBoundCanvases.has(canvas)) {
      return null
    }

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    })
    if (!gl) return null

    const vert = compileGlShader(gl, gl.VERTEX_SHADER, RCAS_GLSL_VERT_SHADER)
    const frag = compileGlShader(gl, gl.FRAGMENT_SHADER, RCAS_GLSL_FRAG_SHADER)
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert)
      if (frag) gl.deleteShader(frag)
      return null
    }

    const program = gl.createProgram()
    if (!program) {
      gl.deleteShader(vert)
      gl.deleteShader(frag)
      return null
    }

    gl.attachShader(program, vert)
    gl.attachShader(program, frag)
    gl.linkProgram(program)
    gl.deleteShader(vert)
    gl.deleteShader(frag)

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      return null
    }

    const vao = typeof gl.createVertexArray === 'function' ? gl.createVertexArray() : null
    const rawMax = toFiniteNumber(gl.getParameter(gl.MAX_TEXTURE_SIZE), MAX_CANVAS_DIMENSION)
    const maxTextureDimension2D = rawMax > 0 ? rawMax : MAX_CANVAS_DIMENSION
    cachedMaxTexDim = maxTextureDimension2D

    const uniforms = {
      uTex: gl.getUniformLocation(program, 'uTex'),
      uUvRect: gl.getUniformLocation(program, 'uUvRect'),
      uTexelStep: gl.getUniformLocation(program, 'uTexelStep'),
      uSharpness: gl.getUniformLocation(program, 'uSharpness'),
      uLimit: gl.getUniformLocation(program, 'uLimit'),
    }

    // 本上下文独占单程序与单采样单元 TEXTURE0，静态管线状态仅初始化绑定一次，消除逐帧冗余调用
    gl.useProgram(program)
    if (vao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(vao)
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform1i(uniforms.uTex, 0)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)

    const glState: WebGl2CanvasState = {
      gl,
      program,
      vao,
      texture: null,
      sourceWidth: 0,
      sourceHeight: 0,
      bitmapTexture: null,
      bitmapWidth: 0,
      bitmapHeight: 0,
      bitmapCacheKey: null,
      boundTexture: null,
      lastViewportW: -1,
      lastViewportH: -1,
      lastStepX: -1,
      lastStepY: -1,
      lastSharpness: -1,
      lastLimit: -1,
      uniforms,
      maxTextureDimension2D,
      cachedSrc: '',
      cachedCropKey: '',
    }

    webgl2CanvasStates.set(canvas, glState)
    trackedWebGlCanvases.add(canvas)
    return glState
  }

  function bindGlTexture2D(glState: WebGl2CanvasState, texture: WebGLTexture | null) {
    if (glState.boundTexture !== texture) {
      glState.gl.bindTexture(glState.gl.TEXTURE_2D, texture)
      glState.boundTexture = texture
    }
  }

  function createLinearGlTexture2D(glState: WebGl2CanvasState): WebGLTexture | null {
    const { gl } = glState
    const texture = gl.createTexture()
    if (!texture) return null
    bindGlTexture2D(glState, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    return texture
  }

  function uploadGlTextureImage(
    glState: WebGl2CanvasState,
    texture: WebGLTexture,
    prevW: number,
    prevH: number,
    nextW: number,
    nextH: number,
    source: TexImageSource,
  ) {
    const { gl } = glState
    bindGlTexture2D(glState, texture)
    // 同尺寸更新走 texSubImage2D 原地覆写，避免 WebGL2 驱动反复重分配纹理显存
    if (prevW === nextW && prevH === nextH && typeof gl.texSubImage2D === 'function') {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source)
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    }
  }

  function uploadWebGl2SourceTexture(
    glState: WebGl2CanvasState,
    image: HTMLImageElement,
    upload: SourceUploadRegion,
  ): boolean {
    const imgSrc = image.currentSrc || image.src
    const cropKey = `${upload.cropX}:${upload.cropY}:${upload.srcCropW}:${upload.srcCropH}:${upload.uploadW}:${upload.uploadH}`
    if (glState.texture && glState.cachedSrc === imgSrc && glState.cachedCropKey === cropKey) {
      return true
    }

    const uploadFromSource = (source: TexImageSource): boolean => {
      const isNewTexture = glState.texture === null
      const texture = glState.texture ?? createLinearGlTexture2D(glState)
      if (!texture) return false
      glState.texture = texture
      uploadGlTextureImage(
        glState,
        texture,
        isNewTexture ? 0 : glState.sourceWidth,
        isNewTexture ? 0 : glState.sourceHeight,
        upload.uploadW,
        upload.uploadH,
        source,
      )
      return true
    }

    const uploaded = upload.isFullImage
      ? uploadFromSource(image)
      : Boolean(withCroppedScratchCanvas(image, upload, uploadFromSource))
    if (!uploaded) return false

    glState.sourceWidth = upload.uploadW
    glState.sourceHeight = upload.uploadH
    glState.cachedSrc = imgSrc
    glState.cachedCropKey = cropKey
    return true
  }

  /**
   * 共享 WebGL2 全屏三角形绘制与角像素白屏探测通道（缓存 viewport、纹理绑定与静态 uniform 减少冗余状态切换）。
   */
  function drawWebGl2Quad(
    glState: WebGl2CanvasState,
    backingW: number,
    backingH: number,
    texture: WebGLTexture | null,
    uvRect: NormalizedUvRect,
    stepX: number,
    stepY: number,
    sharpness: number,
    limit: number,
  ): RcasRenderResult {
    const { gl } = glState
    if (glState.lastViewportW !== backingW || glState.lastViewportH !== backingH) {
      gl.viewport(0, 0, backingW, backingH)
      glState.lastViewportW = backingW
      glState.lastViewportH = backingH
    }
    bindGlTexture2D(glState, texture)
    gl.uniform4f(glState.uniforms.uUvRect, uvRect.sx, uvRect.sy, uvRect.sw, uvRect.sh)
    if (glState.lastStepX !== stepX || glState.lastStepY !== stepY) {
      gl.uniform2f(glState.uniforms.uTexelStep, stepX, stepY)
      glState.lastStepX = stepX
      glState.lastStepY = stepY
    }
    if (glState.lastSharpness !== sharpness) {
      gl.uniform1f(glState.uniforms.uSharpness, sharpness)
      glState.lastSharpness = sharpness
    }
    if (glState.lastLimit !== limit) {
      gl.uniform1f(glState.uniforms.uLimit, limit)
      glState.lastLimit = limit
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    const areaPx = backingW * backingH
    if (areaPx > getVerifiedNonBlankAreaPx()) {
      const nonBlank = probeWebGL2CornerNonBlank(gl)
      if (!nonBlank) {
        recordCanvasSilentBlank(areaPx)
        return { ok: false, backend: 'none', reason: 'silent-blank-detected' }
      }
      markVerifiedNonBlankAreaPx(areaPx)
    }

    return { ok: true, backend: 'webgl2' }
  }

  function renderWithWebGl2(request: RcasRenderRequest): RcasRenderResult {
    const { canvas, image, level, onBackingShrunk } = request
    const sharpness = RCAS_SHARPNESS_PRESETS[level]
    if (sharpness <= 0) {
      return { ok: false, backend: 'none', reason: 'clarity-off' }
    }

    // 若此 <canvas> 曾绑定过 WebGPU，严禁在其上请求 webgl2，必须要求调用方重建全新 DOM 节点
    if (webgpuBoundCanvases.has(canvas)) {
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: true,
        reason: 'canvas-bound-to-webgpu',
      }
    }

    const glState = ensureWebGl2CanvasState(canvas)
    if (!glState) {
      return { ok: false, backend: 'none', reason: 'webgl2-unavailable' }
    }

    const { width: backingW, height: backingH } = backingHysteresis.apply(
      canvas,
      request.targetWidth,
      request.targetHeight,
      glState.maxTextureDimension2D,
      onBackingShrunk,
    )

    const uvRect = normalizeUvRect(request.uvRect)
    const upload = computeSourceUploadRegion(
      image.naturalWidth,
      image.naturalHeight,
      uvRect,
      glState.maxTextureDimension2D,
    )

    try {
      // 回到 Stage 1 RCAS 时立即销毁未被引用的 Stage 2 SR 纹理，避免残留占用 VRAM
      destroyWebGl2BitmapTexture(glState)
      if (!uploadWebGl2SourceTexture(glState, image, upload)) {
        return { ok: false, backend: 'none', reason: 'webgl2-texture-upload-failed' }
      }

      return drawWebGl2Quad(
        glState,
        backingW,
        backingH,
        glState.texture,
        upload.localUvRect,
        1 / upload.uploadW,
        1 / upload.uploadH,
        sharpness,
        FSR_RCAS_LIMIT,
      )
    } catch {
      destroyWebGl2SourceTexture(glState)
      return { ok: false, backend: 'none', reason: 'webgl2-render-error' }
    }
  }

  function renderBitmapWithWebGl2(request: BitmapPresentRequest): RcasRenderResult {
    const { canvas, bitmap, cacheKey, evictSourceTexture, onBackingShrunk } = request
    let glState: WebGl2CanvasState | null = null
    let bmpW = 0
    let bmpH = 0

    if (bitmap === null) {
      const existingState = webgl2CanvasStates.get(canvas)
      if (
        !existingState ||
        (typeof existingState.gl.isContextLost === 'function' &&
          existingState.gl.isContextLost()) ||
        !cacheKey ||
        !existingState.bitmapTexture ||
        existingState.bitmapCacheKey !== cacheKey ||
        existingState.bitmapWidth <= 0 ||
        existingState.bitmapHeight <= 0
      ) {
        return { ok: false, backend: 'none', reason: 'bitmap-cache-miss' }
      }
      glState = existingState
      bmpW = existingState.bitmapWidth
      bmpH = existingState.bitmapHeight
    } else {
      bmpW = Math.floor(toFiniteNumber(bitmap.width, 0))
      bmpH = Math.floor(toFiniteNumber(bitmap.height, 0))
      if (bmpW <= 0 || bmpH <= 0) {
        return { ok: false, backend: 'none', reason: 'bitmap-empty' }
      }
      if (webgpuBoundCanvases.has(canvas)) {
        return {
          ok: false,
          backend: 'none',
          needsCanvasReplacement: true,
          reason: 'canvas-bound-to-webgpu',
        }
      }
      glState = ensureWebGl2CanvasState(canvas)
      if (!glState) {
        return { ok: false, backend: 'none', reason: 'webgl2-unavailable' }
      }
      if (bmpW > glState.maxTextureDimension2D || bmpH > glState.maxTextureDimension2D) {
        return { ok: false, backend: 'none', reason: 'bitmap-exceeds-max-texture' }
      }
    }

    const { width: backingW, height: backingH } = backingHysteresis.apply(
      canvas,
      request.targetWidth,
      request.targetHeight,
      glState.maxTextureDimension2D,
      onBackingShrunk,
    )
    const uvRect = normalizeUvRect(request.uvRect)

    try {
      if (bitmap !== null) {
        if (evictSourceTexture) {
          destroyWebGl2SourceTexture(glState)
        }
        const isNewTexture = glState.bitmapTexture === null
        const texture = glState.bitmapTexture ?? createLinearGlTexture2D(glState)
        if (!texture) {
          return { ok: false, backend: 'none', reason: 'webgl2-texture-upload-failed' }
        }
        glState.bitmapTexture = texture
        uploadGlTextureImage(
          glState,
          texture,
          isNewTexture ? 0 : glState.bitmapWidth,
          isNewTexture ? 0 : glState.bitmapHeight,
          bmpW,
          bmpH,
          bitmap,
        )
        glState.bitmapWidth = bmpW
        glState.bitmapHeight = bmpH
        glState.bitmapCacheKey = cacheKey ?? null
      }

      return drawWebGl2Quad(
        glState,
        backingW,
        backingH,
        glState.bitmapTexture,
        uvRect,
        1 / bmpW,
        1 / bmpH,
        0,
        0,
      )
    } catch {
      destroyWebGl2BitmapTexture(glState)
      return { ok: false, backend: 'none', reason: 'webgl2-bitmap-error' }
    }
  }

  function releaseWebGl2Canvas(canvas: HTMLCanvasElement, disposeContext = false) {
    const glState = webgl2CanvasStates.get(canvas)
    if (!glState) return
    webgl2CanvasStates.delete(canvas)
    trackedWebGlCanvases.delete(canvas)
    destroyWebGl2BitmapTexture(glState)
    destroyWebGl2SourceTexture(glState)
    const { gl } = glState
    const lost = typeof gl.isContextLost === 'function' && gl.isContextLost()
    if (!lost) {
      try {
        if (glState.vao && typeof gl.deleteVertexArray === 'function') {
          gl.deleteVertexArray(glState.vao)
        }
        gl.deleteProgram(glState.program)
        if (disposeContext && typeof gl.getExtension === 'function') {
          // 仅在 <canvas> 永久卸载或替换时主动触发 WEBGL_lose_context，立即归还浏览器上下文槽位（Chrome 16 槽位 / Safari VRAM）
          gl.getExtension('WEBGL_lose_context')?.loseContext()
        }
      } catch {
        // ignore
      }
    }
  }

  return {
    async render(request: RcasRenderRequest): Promise<RcasRenderResult> {
      const { image, level } = request
      if (level === 'off') {
        return { ok: false, backend: 'none', reason: 'clarity-off' }
      }
      if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
        return { ok: false, backend: 'none', reason: 'image-not-ready' }
      }

      if (!gpuDisabled && !isDestroyed) {
        const readyGpu = await ensureWebGpuReady()
        if (isDestroyed) {
          return { ok: false, backend: 'none', reason: 'runtime-destroyed' }
        }
        if (readyGpu) {
          const gpuRes = await renderWithWebGpu(request, readyGpu)
          if (
            gpuRes.ok ||
            gpuRes.needsCanvasReplacement ||
            gpuRes.reason === 'silent-blank-detected' ||
            !gpuDisabled
          ) {
            return gpuRes
          }
        }
      }

      if (isDestroyed) {
        return { ok: false, backend: 'none', reason: 'runtime-destroyed' }
      }
      return renderWithWebGl2(request)
    },

    async renderBitmap(request: BitmapPresentRequest): Promise<RcasRenderResult> {
      const isCacheOnly = request.bitmap === null
      if (isCacheOnly) {
        if (!request.cacheKey) {
          return { ok: false, backend: 'none', reason: 'bitmap-cache-miss' }
        }
      } else if (!request.bitmap || request.bitmap.width <= 0 || request.bitmap.height <= 0) {
        return { ok: false, backend: 'none', reason: 'bitmap-empty' }
      }

      if (!gpuDisabled && !isDestroyed) {
        if (isCacheOnly) {
          if (gpuState && activeGpuBitmapTex?.cacheKey === request.cacheKey) {
            return renderBitmapWithWebGpu(request, gpuState)
          }
        } else {
          const readyGpu = await ensureWebGpuReady()
          if (isDestroyed) {
            return { ok: false, backend: 'none', reason: 'runtime-destroyed' }
          }
          if (readyGpu) {
            const gpuRes = await renderBitmapWithWebGpu(request, readyGpu)
            if (
              gpuRes.ok ||
              gpuRes.needsCanvasReplacement ||
              gpuRes.reason === 'silent-blank-detected' ||
              !gpuDisabled
            ) {
              return gpuRes
            }
          }
        }
      }

      if (isDestroyed) {
        return { ok: false, backend: 'none', reason: 'runtime-destroyed' }
      }
      return renderBitmapWithWebGl2(request)
    },

    hasCachedBitmap(cacheKey: string): boolean {
      if (!cacheKey || isDestroyed) return false
      if (gpuState && activeGpuBitmapTex && activeGpuBitmapTex.cacheKey === cacheKey) {
        return true
      }
      for (const canvas of trackedWebGlCanvases) {
        const glState = webgl2CanvasStates.get(canvas)
        if (
          glState &&
          glState.bitmapTexture &&
          glState.bitmapCacheKey === cacheKey &&
          !(typeof glState.gl.isContextLost === 'function' && glState.gl.isContextLost())
        ) {
          return true
        }
      }
      return false
    },

    clearCachedBitmap() {
      destroyActiveGpuBitmapTexture()
      for (const canvas of trackedWebGlCanvases) {
        const glState = webgl2CanvasStates.get(canvas)
        if (glState) {
          destroyWebGl2BitmapTexture(glState)
        }
      }
    },

    getMaxTextureDimension2D(): number {
      return cachedMaxTexDim
    },

    releaseCanvas(
      canvas: HTMLCanvasElement | null | undefined,
      options?: { disposeContext?: boolean },
    ) {
      if (!canvas) return
      backingHysteresis.clear(canvas)
      destroyActiveGpuSourceTexture()
      destroyActiveGpuBitmapTexture()
      const configuredGpu = configuredWebGpuCanvases.get(canvas)
      if (configuredGpu) {
        try {
          configuredGpu.context.unconfigure?.()
        } catch {
          // ignore
        }
        configuredWebGpuCanvases.delete(canvas)
      }
      trackedWebGpuCanvases.delete(canvas)
      releaseWebGl2Canvas(canvas, Boolean(options?.disposeContext))
      canvas.width = 0
      canvas.height = 0
    },

    handleWebGLContextLost(canvas: HTMLCanvasElement) {
      backingHysteresis.clear(canvas)
      webgl2CanvasStates.delete(canvas)
      trackedWebGlCanvases.delete(canvas)
    },

    onDeviceLost(listener: (reason: string) => void): () => void {
      deviceLostListeners.add(listener)
      return () => {
        deviceLostListeners.delete(listener)
      }
    },

    destroy() {
      isDestroyed = true
      teardownSharedWebGpu('', false, true)
      for (const canvas of Array.from(trackedWebGlCanvases)) {
        backingHysteresis.clear(canvas)
        releaseWebGl2Canvas(canvas, true)
        canvas.width = 0
        canvas.height = 0
      }
      trackedWebGlCanvases.clear()
      deviceLostListeners.clear()
      cachedMaxTexDim = MAX_CANVAS_DIMENSION
    },
  }
}

let sharedRuntimeSingleton: SharedRcasRuntime | null = null

/**
 * 获取阅读器全局懒加载共享 RCAS GPU 运行时单例（首次调用时才实例化）。
 */
export function getSharedRcasRuntime(): SharedRcasRuntime {
  if (!sharedRuntimeSingleton) {
    sharedRuntimeSingleton = createSharedRcasRuntime()
    registerZoomRuntimeCleanup(destroySharedRcasRuntime)
  }
  return sharedRuntimeSingleton
}

/**
 * 彻底销毁共享 RCAS GPU 运行时并清空单例引用（用于退出清理或单测隔离）。
 */
export function destroySharedRcasRuntime(): void {
  if (sharedRuntimeSingleton) {
    sharedRuntimeSingleton.destroy()
    sharedRuntimeSingleton = null
  }
}
