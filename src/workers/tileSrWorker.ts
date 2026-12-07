/**
 * @file tileSrWorker.ts
 * @description 端侧 AI 画页高清修复（ADR 0042 Track C 纯 3A）独立 Module Web Worker。
 *
 * 架构与安全护栏：
 * 1. **硬门禁与零慢速 CPU 回退**：严格先探测 `navigator.gpu.requestAdapter()` 与 `adapter.features.has('shader-f16')`，
 *    不满足时直接返回不支持，绝不动态加载 `onnxruntime-web/webgpu` 或退回慢速 WASM CPU 推理；
 * 2. **零外部 CDN 与按需 Cache API 自托管缓存**：模型权重 `2x_ModernSpanimationV1.onnx` 与 ~28 MB
 *    `ort-wasm-simd-threaded.asyncify.wasm` 仅在首次启用高清修复时按需拉取并经 Worker Cache API
 *    （`comic-shelf:sr-models:v2`）按内容哈希持久缓存；WASM 字节经 `ort.env.wasm.wasmBinary` 直传（初始化完成立即置空释放堆引用）
 *    并保留对象式 `{ wasm }` `wasmPaths` 兜底（保留内联 Emscripten `.mjs` 胶水、0 CDN 请求）；
 * 3. **单会话顺序推理与 `< 100 MB` VRAM 守卫**：采用静态 `[1, 3, 256, 256]` 瓦片 + `storageBufferCacheMode: 'simple'`
 *    复用定长显存缓冲；每次 `session.run()` 均包裹 `'out-of-memory'` 与 `'validation'` error scopes，
 *    并在 `try/finally` 中立即 `tensor.dispose()`；监听 `uncapturederror`（不覆写 ORT 内部回调）与 `device.lost`；
 * 4. **即时抢占取消、首帧零延迟回传与空闲异步缓存编码**：拼接完成后先立即回传 `ImageBitmap` 保障首帧 0ms 额外延迟，
 *    仅在未被取消且无后续排队任务时再异步执行 `OffscreenCanvas.convertToBlob()` 压缩回传主线程内存 LRU。
 */

import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import modelUrl from '@/assets/models/2x_ModernSpanimationV1.onnx?url'
import {
  SR_DEFAULT_MAX_TILES,
  SR_OUTPUT_TILE_SIZE,
  SR_SCALE,
  SR_TILE_OVERLAP,
  SR_TILE_SIZE,
  accumulateTileOutput,
  extractTileToNchw,
  finalizeStitchedRgba,
  getNativeFloat16ArrayCtor,
  isCropGrayscale,
  planTileGrid,
  type SrTensorDtype,
} from '@/utils/tileSrMath'
import { runInWebGpuErrorScopes } from '@/utils/webgpuErrorScope'

/** Worker 内持久缓存自托管 ONNX 权重与 ORT WASM 的 Cache API 存储名（含元数据修订版本） */
const MODEL_CACHE_PREFIX = 'comic-shelf:sr-models:'
const MODEL_CACHE_NAME = `${MODEL_CACHE_PREFIX}v2`

/** 内存缓存编码质量与 Safari PNG 回落重编码阈值（2 MiB） */
const SR_CACHE_WEBP_QUALITY = 0.92
const SR_CACHE_JPEG_QUALITY = 0.92
const SR_CACHE_PNG_REENCODE_THRESHOLD_BYTES = 2 * 1024 * 1024

/** 主线程发往 Tile SR Worker 的消息协议 */
export type TileSrWorkerRequest =
  | { type: 'upscale'; jobId: number; bitmap: ImageBitmap; maxTiles?: number; maxOutDim?: number }
  | { type: 'cancel'; jobId: number }
  | { type: 'release' }

/** Tile SR Worker 回传主线程的消息协议 */
export type TileSrWorkerResponse =
  | {
      type: 'status'
      jobId: number
      status: 'downloading' | 'processing'
      completedTiles?: number
      totalTiles?: number
    }
  | { type: 'result'; jobId: number; bitmap: ImageBitmap; tileCount: number }
  | { type: 'encoded-cache'; jobId: number; blob: Blob }
  | { type: 'skipped'; jobId: number; reason: string }
  | {
      type: 'error'
      jobId: number
      reason: string
      fatalDeviceLost?: boolean
      fatalWasmInit?: boolean
    }
  | { type: 'device-lost'; reason: string }

type OrtModule = typeof import('onnxruntime-web/webgpu')
type OrtSession = import('onnxruntime-web/webgpu').InferenceSession
type OrtTensor = import('onnxruntime-web/webgpu').Tensor

interface WorkerScopeLike {
  location: Location
  onmessage: ((event: MessageEvent<TileSrWorkerRequest>) => void) | null
  postMessage: (message: TileSrWorkerResponse, transfer?: Transferable[]) => void
}

const workerSelf = self as unknown as WorkerScopeLike

interface SessionBundle {
  ort: OrtModule
  session: OrtSession
  device: GPUDevice | null
  inputName: string
  outputName: string
  inputDtype: SrTensorDtype
  uncapturedErrorHandler: ((event: Event) => void) | null
}

let cachedAdapter: GPUAdapter | null = null
let cachedDevice: GPUDevice | null = null
const lostTrackedDevices = new WeakSet<GPUDevice>()
let activeBundle: SessionBundle | null = null
let sessionInitPromise: Promise<SessionBundle> | null = null
let initEmittedDownloading = false
let ortWasmInitialized = false
let wasmInitFailed = false
let preferJpegCacheEncoding: boolean | null = null
let sessionEpoch = 0
let deviceLostSignaled = false

let activeJobId = 0
let cancelledJobId = 0
let isProcessing = false
let pendingRelease = false
let queuedJob: { jobId: number; bitmap: ImageBitmap; maxTiles: number; maxOutDim?: number } | null =
  null

function postMsg(msg: TileSrWorkerResponse, transfer?: Transferable[]) {
  if (transfer && transfer.length > 0) {
    workerSelf.postMessage(msg, transfer)
  } else {
    workerSelf.postMessage(msg)
  }
}

function isJobCancelled(jobId: number): boolean {
  return jobId <= cancelledJobId || deviceLostSignaled
}

function hasPendingWork(): boolean {
  return queuedJob !== null || pendingRelease
}

function resolveAbsoluteUrl(relativeOrAbsolute: string): string {
  return new URL(relativeOrAbsolute, workerSelf.location.href).href
}

/**
 * 探测 Worker 线程内是否同时具备 WebGPU 与 `shader-f16` 硬件特性。
 */
async function probeHardware(): Promise<{
  supported: boolean
  adapter: GPUAdapter | null
  reason?: string
}> {
  const gpu = (navigator as Navigator & { gpu?: GPU }).gpu
  if (!gpu?.requestAdapter) {
    return { supported: false, adapter: null, reason: 'no-webgpu' }
  }
  if (typeof OffscreenCanvas === 'undefined') {
    return { supported: false, adapter: null, reason: 'no-offscreen-canvas' }
  }
  try {
    const adapter = cachedAdapter ?? (await gpu.requestAdapter())
    if (!adapter) {
      return { supported: false, adapter: null, reason: 'no-adapter' }
    }
    if (!adapter.features?.has('shader-f16')) {
      return { supported: false, adapter: null, reason: 'no-shader-f16' }
    }
    cachedAdapter = adapter
    return { supported: true, adapter }
  } catch (err) {
    return {
      supported: false,
      adapter: null,
      reason: err instanceof Error ? err.message : 'adapter-probe-error',
    }
  }
}

interface LoadedAssetPayload {
  bytes: Uint8Array
  fromCache: boolean
  cacheStorage: CacheStorage | null
  cacheClone: Response | null
}

function isValidWasmBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  )
}

function getSafeCacheStorage(): CacheStorage | null {
  try {
    return typeof caches !== 'undefined' ? caches : null
  } catch {
    // 部分受限 Worker 上下文访问 self.caches getter 会直接抛 SecurityError，降级直连 fetch
    return null
  }
}

function emitDownloadingStatusOnce(jobId: number): void {
  if (initEmittedDownloading) return
  initEmittedDownloading = true
  postMsg({ type: 'status', jobId: queuedJob?.jobId ?? jobId, status: 'downloading' })
}

async function persistAssetToCache(
  cacheStorage: CacheStorage | null,
  resolvedUrl: string,
  cacheClone: Response | null,
  keepUrls: ReadonlySet<string>,
): Promise<void> {
  if (!cacheStorage || !cacheClone) return
  try {
    const cache = await cacheStorage.open(MODEL_CACHE_NAME)
    await cache.put(resolvedUrl, cacheClone)
    // 清理旧版本内容哈希权重或 WASM，同时保留当前活跃的 .onnx 与 .wasm
    const existingKeys = await cache.keys()
    await Promise.all(
      existingKeys.filter((req) => !keepUrls.has(req.url)).map((req) => cache.delete(req)),
    )
  } catch {
    // 忽略缓存写入配额异常，已取到的内存字节照常推理
  }
}

async function evictAssetFromCache(
  cacheStorage: CacheStorage | null,
  resolvedUrl: string,
): Promise<void> {
  if (!cacheStorage) return
  try {
    const cache = await cacheStorage.open(MODEL_CACHE_NAME)
    await cache.delete(resolvedUrl)
  } catch {
    // ignore cache eviction errors
  }
}

/**
 * 从 Worker Cache API 读取或同源拉取自托管 `.onnx` 权重，并校验非 HTML 异常回落。
 * 新拉取的权重延后至 `InferenceSession.create()` 校验通过后再持久化，杜绝坏响应缓存投毒。
 */
async function loadSelfHostedModelBytes(
  jobId: number,
  resolvedModelUrl: string,
): Promise<LoadedAssetPayload> {
  const cacheStorage = getSafeCacheStorage()

  if (cacheStorage) {
    try {
      // 清理旧版本号缓存桶（如 v1 含旧模型元数据），避免开发态无哈希 URL 命中过时权重
      const bucketNames = await cacheStorage.keys()
      await Promise.all(
        bucketNames
          .filter((name) => name.startsWith(MODEL_CACHE_PREFIX) && name !== MODEL_CACHE_NAME)
          .map((name) => cacheStorage.delete(name)),
      )
      const cache = await cacheStorage.open(MODEL_CACHE_NAME)
      const hit = await cache.match(resolvedModelUrl)
      if (hit && hit.ok) {
        const hitContentType = (hit.headers?.get?.('content-type') ?? '').toLowerCase()
        const cachedBytes = new Uint8Array(await hit.arrayBuffer())
        if (!hitContentType.includes('text/html') && cachedBytes.byteLength > 0) {
          return { bytes: cachedBytes, fromCache: true, cacheStorage, cacheClone: null }
        }
        await cache.delete(resolvedModelUrl)
      }
    } catch {
      // Cache API 受限（如无痕模式）时降级直接同源 fetch
    }
  }

  emitDownloadingStatusOnce(jobId)

  const response = await fetch(resolvedModelUrl, { credentials: 'same-origin' })
  if (!response.ok) {
    throw new Error(`model-fetch-http-${response.status}`)
  }
  const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase()
  if (contentType.includes('text/html')) {
    throw new Error('model-fetch-invalid-html')
  }

  const cacheClone = cacheStorage && typeof response.clone === 'function' ? response.clone() : null
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0) {
    throw new Error('model-fetch-empty')
  }

  return { bytes, fromCache: false, cacheStorage, cacheClone }
}

/**
 * 按需经 Worker Cache API 读取或同源拉取 ~28 MB ORT `.wasm` 二进制（严格校验 `\0asm` 魔数）。
 * 当 Cache API 不可用或响应未通过校验时返回 `null`，平滑回退至 ORT 原生 `wasmPaths` 加载，绝不阻断推理。
 */
async function loadCachedWasmBytes(
  jobId: number,
  resolvedWasmUrl: string,
  cacheStorage: CacheStorage | null,
): Promise<LoadedAssetPayload | null> {
  if (!cacheStorage) return null
  try {
    const cache = await cacheStorage.open(MODEL_CACHE_NAME)
    const hit = await cache.match(resolvedWasmUrl)
    if (hit && hit.ok) {
      const hitContentType = (hit.headers?.get?.('content-type') ?? '').toLowerCase()
      const cachedBytes = new Uint8Array(await hit.arrayBuffer())
      if (!hitContentType.includes('text/html') && isValidWasmBytes(cachedBytes)) {
        return { bytes: cachedBytes, fromCache: true, cacheStorage, cacheClone: null }
      }
      await cache.delete(resolvedWasmUrl)
    }

    emitDownloadingStatusOnce(jobId)

    const response = await fetch(resolvedWasmUrl, { credentials: 'same-origin' })
    if (!response.ok) {
      return null
    }
    const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/html')) {
      return null
    }
    const cacheClone = typeof response.clone === 'function' ? response.clone() : null
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!isValidWasmBytes(bytes)) {
      return null
    }
    return { bytes, fromCache: false, cacheStorage, cacheClone }
  } catch {
    return null
  }
}

function resolveTensorDtype(
  meta: ReadonlyArray<{ isTensor: boolean; type?: string }> | undefined,
  fallback: SrTensorDtype,
): SrTensorDtype {
  const first = meta?.[0]
  if (first && first.isTensor) {
    if (first.type === 'float32') return 'float32'
    if (first.type === 'float16') return 'float16'
  }
  return fallback
}

function handleFatalDeviceLoss(reason: string) {
  if (deviceLostSignaled) return
  deviceLostSignaled = true
  const bundle = activeBundle
  activeBundle = null
  sessionInitPromise = null
  cachedAdapter = null
  cachedDevice = null
  if (bundle?.device && bundle.uncapturedErrorHandler) {
    try {
      bundle.device.removeEventListener('uncapturederror', bundle.uncapturedErrorHandler)
    } catch {
      // ignore
    }
  }
  postMsg({ type: 'device-lost', reason })
}

async function disposeSessionBundle(bundle: SessionBundle) {
  if (bundle.device && bundle.uncapturedErrorHandler) {
    try {
      bundle.device.removeEventListener('uncapturederror', bundle.uncapturedErrorHandler)
    } catch {
      // ignore
    }
  }
  try {
    await bundle.session.release()
  } catch {
    // ignore
  }
}

function trackDeviceLost(device: GPUDevice) {
  if (lostTrackedDevices.has(device)) return
  lostTrackedDevices.add(device)
  void device.lost?.then((info) => {
    if (cachedDevice === device) {
      cachedDevice = null
    }
    handleFatalDeviceLoss(`webgpu-device-lost:${info?.reason ?? 'unknown'}`)
  })
}

async function acquireWebGpuDevice(adapter: GPUAdapter): Promise<GPUDevice | null> {
  if (deviceLostSignaled) return null
  if (cachedDevice) return cachedDevice
  if (typeof adapter.requestDevice !== 'function') {
    return null
  }
  const withSubgroups: GPUFeatureName[] = ['shader-f16']
  if (adapter.features?.has('subgroups')) {
    withSubgroups.push('subgroups' as GPUFeatureName)
  }

  let device: GPUDevice | null = null
  try {
    device = await adapter.requestDevice({ requiredFeatures: withSubgroups })
  } catch {
    if (withSubgroups.length > 1) {
      try {
        device = await adapter.requestDevice({ requiredFeatures: ['shader-f16'] })
      } catch {
        device = null
      }
    }
  }

  if (!device) return null
  // 获取到设备瞬间即绑定一次性 device.lost 监听，杜绝初始化中止或 create 失败后缓存失效句柄
  trackDeviceLost(device)
  if (deviceLostSignaled) {
    try {
      device.destroy?.()
    } catch {
      // ignore
    }
    return null
  }
  cachedDevice = device
  return device
}

async function ensureSession(jobId: number): Promise<SessionBundle> {
  if (deviceLostSignaled) {
    throw new Error('webgpu-device-lost')
  }
  if (activeBundle) return activeBundle
  if (sessionInitPromise) {
    if (initEmittedDownloading) {
      postMsg({ type: 'status', jobId, status: 'downloading' })
    }
    return sessionInitPromise
  }

  const initEpoch = sessionEpoch
  initEmittedDownloading = false
  const initPromise = (async () => {
    const hw = await probeHardware()
    if (!hw.supported || !hw.adapter) {
      throw new Error(hw.reason ?? 'webgpu-f16-unsupported')
    }

    const resolvedModelUrl = resolveAbsoluteUrl(modelUrl)
    const resolvedWasmUrl = resolveAbsoluteUrl(wasmUrl)
    const modelPayload = await loadSelfHostedModelBytes(jobId, resolvedModelUrl)
    if (initEpoch !== sessionEpoch || deviceLostSignaled) {
      throw new Error('session-released-during-init')
    }

    // 仅在本 Worker 尚未初始化 ORT WASM 时按需从 Cache API 预取/复用 28 MB .wasm，避免重复拉取网络
    const wasmPayload = ortWasmInitialized
      ? null
      : await loadCachedWasmBytes(jobId, resolvedWasmUrl, modelPayload.cacheStorage)
    if (initEpoch !== sessionEpoch || deviceLostSignaled) {
      throw new Error('session-released-during-init')
    }

    // 复用已探测适配器主动申请含 shader-f16 的 GPUDevice 并直传 ORT，避免 ORT 内部重复调用
    // requestAdapter({ powerPreference }) 触发 Windows 控制台告警
    const explicitDevice = await acquireWebGpuDevice(hw.adapter)
    if (initEpoch !== sessionEpoch || deviceLostSignaled) {
      throw new Error('session-released-during-init')
    }

    // 严格在硬件探测通过后才动态加载 ORT WebGPU 运行时，不支持设备零解析成本
    const ort = await import('onnxruntime-web/webgpu')
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
    // 仅覆写对象式 `{ wasm }`（不传字符串前缀），保留内联 Emscripten `.mjs` 胶水并确保 0 CDN 请求；
    // 命中或拉取到合法 WASM 字节时直传 `wasmBinary` 跳过 Emscripten 内部 fetch，初始化结束后即刻置空释放 28 MB JS 堆引用
    ort.env.wasm.wasmPaths = { wasm: resolvedWasmUrl }
    ort.env.wasm.wasmBinary = wasmPayload ? wasmPayload.bytes : undefined
    ort.env.webgpu.adapter = hw.adapter

    const webgpuEpOptions = explicitDevice
      ? {
          name: 'webgpu' as const,
          device: explicitDevice,
          storageBufferCacheMode: 'simple' as const,
        }
      : { name: 'webgpu' as const, storageBufferCacheMode: 'simple' as const }

    let session: OrtSession
    try {
      session = await ort.InferenceSession.create(modelPayload.bytes, {
        executionProviders: [webgpuEpOptions],
        graphOptimizationLevel: 'all',
      })
    } catch (err) {
      // 若命中损坏的持久化缓存导致会话创建失败，立即驱逐对应缓存条目以自愈
      if (modelPayload.fromCache) {
        await evictAssetFromCache(modelPayload.cacheStorage, resolvedModelUrl)
      }
      if (wasmPayload?.fromCache) {
        await evictAssetFromCache(wasmPayload.cacheStorage, resolvedWasmUrl)
      }
      if (!ortWasmInitialized) {
        // ORT 在首次 WASM 初始化失败后会永久锁存模块级失败标记，须通知主线程终止并重建 Worker 自愈
        wasmInitFailed = true
      }
      throw err
    } finally {
      ort.env.wasm.wasmBinary = undefined
    }

    ortWasmInitialized = true

    // 仅在 ONNX 会话成功校验通过后再持久化至 Cache API，彻底防止坏响应投毒，并保留当前活跃的 .onnx 与 .wasm
    const keepUrls = new Set([resolvedModelUrl, resolvedWasmUrl])
    if (!modelPayload.fromCache) {
      await persistAssetToCache(
        modelPayload.cacheStorage,
        resolvedModelUrl,
        modelPayload.cacheClone,
        keepUrls,
      )
    }
    if (wasmPayload && !wasmPayload.fromCache) {
      await persistAssetToCache(
        wasmPayload.cacheStorage,
        resolvedWasmUrl,
        wasmPayload.cacheClone,
        keepUrls,
      )
    }

    let device: GPUDevice | null = explicitDevice
    let uncapturedErrorHandler: ((event: Event) => void) | null = null
    if (!device) {
      try {
        device = (await ort.env.webgpu.device) ?? null
      } catch {
        device = null
      }
    }

    const inputName = session.inputNames[0] ?? 'input'
    const outputName = session.outputNames[0] ?? 'output'
    const inputDtype = resolveTensorDtype(session.inputMetadata, 'float16')

    const bundle: SessionBundle = {
      ort,
      session,
      device,
      inputName,
      outputName,
      inputDtype,
      uncapturedErrorHandler,
    }

    // 若初始化期间收到 release 或发生 device-lost，立即释放刚建好的会话，绝不泄漏到 activeBundle
    if (initEpoch !== sessionEpoch || deviceLostSignaled) {
      await disposeSessionBundle(bundle)
      throw new Error('session-released-during-init')
    }

    if (device) {
      uncapturedErrorHandler = (event: Event) => {
        const gpuErr = (event as Event & { error?: { message?: string } }).error
        handleFatalDeviceLoss(`webgpu-uncapturederror:${gpuErr?.message ?? 'unknown'}`)
      }
      bundle.uncapturedErrorHandler = uncapturedErrorHandler
      // 严禁覆写 `device.onuncapturederror`（ORT 内部 Dawn 胶水已挂载），须走 addEventListener
      device.addEventListener('uncapturederror', uncapturedErrorHandler)
      trackDeviceLost(device)
    }

    activeBundle = bundle
    return bundle
  })()

  sessionInitPromise = initPromise
  try {
    return await initPromise
  } finally {
    if (sessionInitPromise === initPromise) {
      sessionInitPromise = null
      initEmittedDownloading = false
    }
  }
}

/**
 * 将已拼接的 2× `OffscreenCanvas` 异步编码为压缩 `Blob`（优先 WebP q0.92；若 Safari/iOS 回落大图 PNG 则探测切 JPEG q0.92）。
 */
async function encodeCanvasToCachedBlob(canvas: OffscreenCanvas): Promise<Blob | null> {
  if (typeof canvas.convertToBlob !== 'function') {
    return null
  }
  try {
    if (preferJpegCacheEncoding === true) {
      return await canvas.convertToBlob({
        type: 'image/jpeg',
        quality: SR_CACHE_JPEG_QUALITY,
      })
    }
    const blob = await canvas.convertToBlob({
      type: 'image/webp',
      quality: SR_CACHE_WEBP_QUALITY,
    })
    if (blob.type === 'image/webp') {
      preferJpegCacheEncoding = false
      return blob
    }
    preferJpegCacheEncoding = true
    if (blob.size > SR_CACHE_PNG_REENCODE_THRESHOLD_BYTES) {
      return await canvas.convertToBlob({
        type: 'image/jpeg',
        quality: SR_CACHE_JPEG_QUALITY,
      })
    }
    return blob
  } catch {
    return null
  }
}

function readBitmapRgba(bitmap: ImageBitmap, targetW: number, targetH: number): Uint8ClampedArray {
  const scratch = new OffscreenCanvas(targetW, targetH)
  try {
    const ctx = scratch.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      throw new Error('offscreen-2d-unavailable')
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, targetW, targetH)
    return ctx.getImageData(0, 0, targetW, targetH).data
  } finally {
    scratch.width = 0
    scratch.height = 0
  }
}

async function executeUpscaleJob(job: {
  jobId: number
  bitmap: ImageBitmap
  maxTiles: number
  maxOutDim?: number
}) {
  const { jobId, bitmap, maxTiles, maxOutDim } = job
  activeJobId = jobId

  try {
    if (isJobCancelled(jobId)) {
      postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
      return
    }

    const plan = planTileGrid(bitmap.width, bitmap.height, {
      tileSize: SR_TILE_SIZE,
      overlap: SR_TILE_OVERLAP,
      maxTiles,
      scale: SR_SCALE,
      maxOutDim,
    })

    if (plan.tooLarge || plan.tiles.length === 0) {
      postMsg({ type: 'skipped', jobId, reason: 'tile-budget-exceeded' })
      return
    }

    const bundle = await ensureSession(jobId)
    if (isJobCancelled(jobId)) {
      postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
      return
    }

    const totalTiles = plan.tiles.length
    postMsg({ type: 'status', jobId, status: 'processing', completedTiles: 0, totalTiles })

    let srcRgba: Uint8ClampedArray | null = readBitmapRgba(bitmap, plan.procW, plan.procH)
    // 源位图提取 RGBA 后立即释放，无需持有至整个瓦片推理结束
    bitmap.close()

    // 在整幅裁剪区级别统一判定黑白灰阶（防止彩色页中局部白底对白框与邻块产生色度接缝，且保护暖黄纸张）
    const cropIsGrayscale = isCropGrayscale(srcRgba, plan.procW, plan.procH)
    // 纯黑白漫画仅分配单通道亮度累加缓冲，14 MP 整页可直省 ~112 MB CPU 内存
    let accRgb: Float32Array | null = new Float32Array(
      plan.outW * plan.outH * (cropIsGrayscale ? 1 : 3),
    )
    let accWeight: Float32Array | null = new Float32Array(plan.outW * plan.outH)
    const nativeF16Ctor = getNativeFloat16ArrayCtor()
    const dims = [1, 3, SR_TILE_SIZE, SR_TILE_SIZE] as const
    // 跨瓦片复用单一 NCHW 输入缓冲（ORT CPU Tensor.dispose 仅清引用不 detach 底层 ArrayBuffer）
    let tileInputBuf: ReturnType<typeof extractTileToNchw> | undefined

    for (let tileIdx = 0; tileIdx < totalTiles; tileIdx++) {
      const tile = plan.tiles[tileIdx]!
      if (isJobCancelled(jobId)) {
        postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
        return
      }

      tileInputBuf = extractTileToNchw(
        srcRgba,
        plan.procW,
        plan.procH,
        tile,
        bundle.inputDtype,
        SR_TILE_SIZE,
        tileInputBuf,
      )

      const inputTensor: OrtTensor =
        bundle.inputDtype === 'float16'
          ? new bundle.ort.Tensor('float16', tileInputBuf as Uint16Array, dims)
          : new bundle.ort.Tensor('float32', tileInputBuf as Float32Array, dims)

      const captured: { output: OrtTensor | null } = { output: null }
      try {
        const runRes = await runInWebGpuErrorScopes(bundle.device, async () => {
          const outputs = await bundle.session.run({ [bundle.inputName]: inputTensor })
          const primary = outputs[bundle.outputName] ?? Object.values(outputs)[0] ?? null
          // 先捕获主输出张量并立即释放多余输出，确保即使 popErrorScope 报 OOM/validation 也能在 finally 中释放
          captured.output = primary
          for (const extra of Object.values(outputs)) {
            if (extra && extra !== primary) {
              try {
                extra.dispose()
              } catch {
                // ignore
              }
            }
          }
          if (!primary) {
            throw new Error('missing-output-tensor')
          }
        })

        if (!runRes.ok) {
          if (runRes.isOom) {
            handleFatalDeviceLoss(runRes.error)
          }
          postMsg({
            type: 'error',
            jobId,
            reason: runRes.error,
            fatalDeviceLost: runRes.isOom || deviceLostSignaled,
          })
          return
        }

        const primaryOut = captured.output
        if (!primaryOut) {
          postMsg({ type: 'error', jobId, reason: 'missing-output-tensor' })
          return
        }

        if (isJobCancelled(jobId)) {
          postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
          return
        }

        // 传 releaseData=true 在回读至 CPU 后立即释放 ORT 底层 GPU 输出缓冲，缩短 VRAM 驻留窗口
        const rawOutput = (await primaryOut.getData(true)) as ArrayLike<number>
        // 运行时关键分支：Chromium 139+ / Safari 27.3+ 原生支持 Float16Array 时 ORT 返回 Float16Array
        // 浮点值，严禁对其误做 Uint16 位模式解码；仅当无原生 Float16Array 返回 Uint16Array 时才位解码
        const isRawUint16Float16 =
          primaryOut.type === 'float16' &&
          rawOutput instanceof Uint16Array &&
          (nativeF16Ctor === null || !(rawOutput instanceof nativeF16Ctor))

        const finiteOk = accumulateTileOutput(
          rawOutput,
          tile,
          plan.outW,
          plan.outH,
          accRgb,
          accWeight,
          {
            scale: SR_SCALE,
            overlap: SR_TILE_OVERLAP,
            outputTileSize: SR_OUTPUT_TILE_SIZE,
            isRawUint16Float16,
            forceGrayscale: cropIsGrayscale,
          },
        )

        if (!finiteOk) {
          postMsg({ type: 'error', jobId, reason: 'non-finite-output' })
          return
        }

        // 每块瓦片完成后向主线程发回进度心跳，续期看门狗并防止桌面 72 块整页健康推理被 30s 静态超时误杀
        postMsg({
          type: 'status',
          jobId,
          status: 'processing',
          completedTiles: tileIdx + 1,
          totalTiles,
        })
      } finally {
        inputTensor.dispose()
        captured.output?.dispose()
      }
    }

    // 瓦片循环结束后立即解除源像素与瓦片输入缓冲引用，降低拼接前瞬时内存峰值
    srcRgba = null
    tileInputBuf = undefined

    if (isJobCancelled(jobId)) {
      postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
      return
    }

    let stitchedRgba: Uint8ClampedArray<ArrayBuffer> | null = finalizeStitchedRgba(
      accRgb,
      accWeight,
      plan.outW,
      plan.outH,
    )
    // 在分配 OffscreenCanvas 前立即释放 2× 浮点累加缓冲（彩页可提前释放 224 MB）
    accRgb = null
    accWeight = null

    const outCanvas = new OffscreenCanvas(plan.outW, plan.outH)
    const canEncodeCache =
      typeof outCanvas.convertToBlob === 'function' && typeof createImageBitmap === 'function'
    let resultBitmap: ImageBitmap | null = null
    let shouldEncodeCache = false
    try {
      const outCtx = outCanvas.getContext('2d')
      if (!outCtx) {
        throw new Error('offscreen-output-2d-unavailable')
      }
      outCtx.putImageData(new ImageData(stitchedRgba, plan.outW, plan.outH), 0, 0)
      stitchedRgba = null

      if (isJobCancelled(jobId)) {
        postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
        return
      }

      // 仅在无后续排队任务且支持异步压缩时保留 outCanvas 供首帧后编码，否则直走零拷贝 transferToImageBitmap
      if (canEncodeCache && !hasPendingWork()) {
        try {
          resultBitmap = await createImageBitmap(outCanvas)
          shouldEncodeCache = true
        } catch {
          resultBitmap = outCanvas.transferToImageBitmap()
        }
      } else {
        resultBitmap = outCanvas.transferToImageBitmap()
      }

      if (isJobCancelled(jobId)) {
        resultBitmap.close()
        resultBitmap = null
        postMsg({ type: 'skipped', jobId, reason: 'cancelled' })
        return
      }

      try {
        postMsg({ type: 'result', jobId, bitmap: resultBitmap, tileCount: totalTiles }, [
          resultBitmap,
        ])
        resultBitmap = null
      } catch (err) {
        resultBitmap?.close()
        resultBitmap = null
        throw err
      }

      // 首帧 ImageBitmap 已零延迟发出；仅在仍未被取消且无排队新任务时异步压缩回传缓存 Blob，绝不阻塞快切/快移
      if (shouldEncodeCache && !isJobCancelled(jobId) && !hasPendingWork()) {
        const encodedBlob = await encodeCanvasToCachedBlob(outCanvas)
        if (encodedBlob && encodedBlob.size > 0 && !isJobCancelled(jobId) && !hasPendingWork()) {
          postMsg({ type: 'encoded-cache', jobId, blob: encodedBlob })
        }
      }
    } finally {
      if (resultBitmap) {
        try {
          resultBitmap.close()
        } catch {
          // ignore
        }
      }
      outCanvas.width = 0
      outCanvas.height = 0
    }
  } catch (err) {
    postMsg({
      type: 'error',
      jobId,
      reason: err instanceof Error ? err.message : String(err),
      fatalDeviceLost: deviceLostSignaled,
      ...(wasmInitFailed ? { fatalWasmInit: true } : {}),
    })
  } finally {
    try {
      bitmap.close()
    } catch {
      // already closed
    }
  }
}

async function performSerializedRelease() {
  sessionEpoch += 1
  const inflight = sessionInitPromise
  sessionInitPromise = null
  const bundle = activeBundle
  activeBundle = null

  if (bundle) {
    await disposeSessionBundle(bundle)
  }
  if (inflight) {
    await inflight
      .then(async (lateBundle) => {
        if (lateBundle !== bundle) {
          await disposeSessionBundle(lateBundle)
        }
      })
      .catch(() => {
        // 已因 epoch 变更中止初始化或失败
      })
  }
}

async function drainJobQueue() {
  if (isProcessing) return
  isProcessing = true
  try {
    while (queuedJob || pendingRelease) {
      if (queuedJob) {
        const next = queuedJob
        queuedJob = null
        await executeUpscaleJob(next)
      } else if (pendingRelease) {
        // 严格串行于所有在途 session.run() 结束后才释放会话，杜绝并发 release 竞态
        pendingRelease = false
        try {
          await performSerializedRelease()
        } catch {
          // ignore release errors so job queue never stalls
        }
      }
    }
  } finally {
    isProcessing = false
  }
}

workerSelf.onmessage = (event: MessageEvent<TileSrWorkerRequest>) => {
  const msg = event.data
  if (!msg) return

  if (msg.type === 'cancel') {
    cancelledJobId = Math.max(cancelledJobId, msg.jobId)
    if (queuedJob && queuedJob.jobId <= cancelledJobId) {
      const dropped = queuedJob
      queuedJob = null
      try {
        dropped.bitmap.close()
      } catch {
        // ignore
      }
      postMsg({ type: 'skipped', jobId: dropped.jobId, reason: 'cancelled' })
    }
    return
  }

  if (msg.type === 'release') {
    // 递增取消水位与 sessionEpoch，并把 session.release() 排队至当前 run 结束后串行执行
    cancelledJobId = Math.max(cancelledJobId, activeJobId)
    sessionEpoch += 1
    if (queuedJob) {
      const dropped = queuedJob
      queuedJob = null
      try {
        dropped.bitmap.close()
      } catch {
        // ignore
      }
      postMsg({ type: 'skipped', jobId: dropped.jobId, reason: 'cancelled' })
    }
    pendingRelease = true
    void drainJobQueue()
    return
  }

  if (msg.type === 'upscale') {
    // 新推理任务覆盖待执行的 release，并抢占正在运行的旧任务，杜绝并发 session.run() 与显存泄漏
    pendingRelease = false
    if (activeJobId > 0) {
      cancelledJobId = Math.max(cancelledJobId, activeJobId)
    }
    if (queuedJob) {
      try {
        queuedJob.bitmap.close()
      } catch {
        // ignore
      }
      postMsg({ type: 'skipped', jobId: queuedJob.jobId, reason: 'superseded' })
    }
    queuedJob = {
      jobId: msg.jobId,
      bitmap: msg.bitmap,
      maxTiles: msg.maxTiles ?? SR_DEFAULT_MAX_TILES,
      maxOutDim: msg.maxOutDim,
    }
    if (initEmittedDownloading) {
      postMsg({ type: 'status', jobId: msg.jobId, status: 'downloading' })
    }
    void drainJobQueue()
  }
}
