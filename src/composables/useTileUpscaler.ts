/**
 * @file useTileUpscaler.ts
 * @description 端侧 AI 画页高清修复（ADR 0042 Track C 纯 3A）主线程调度器与 Worker 生命周期管理。
 *
 * 核心契约：
 * 1. **轻量硬件探测缓存（`supportsWebGpuF16`）**：在主线程直接检测 `WebGPU + shader-f16 + Worker + OffscreenCanvas`，
 *    不支持的设备绝不拉起 Worker、绝不下载或解析 `onnxruntime-web` 与 `.onnx` 权重；
 * 2. **自适应整页/过扫描视口规划与原生高清短路**：经 `planSrSourceCrop` 规划普通单页整页一次推理（桌面 ≤ 36 块 /
 *    粗指针 ≤ 16 块）或长条漫 15% 过扫描视口裁剪（桌面 ≤ 12 块 / 粗指针 ≤ 6 块）；当可见视口源图分辨率已达画布物理像素
 *    95% 以上时直接短路跳过；其余走 `createImageBitmap` 零拷贝移交 Worker；
 * 3. **单飞抢占与 `AbortSignal` 取消**：新平移落定、退出放大或组件卸载时立即向 Worker 发送取消令牌，
 *    过时回传的 `ImageBitmap` 立即 `close()` 绝不泄漏显存；
 * 4. **30s 空闲自动终止 + 彻底回收**：`releaseSession()` 后若 30 秒内无新推理任务，自动 `worker.terminate()`
 *    彻底释放 Worker 线程、~30 MB WASM 堆与 WebGPU 设备句柄；发生 `device-lost`、未捕获崩溃或 `destroy()` 时立即终止。
 */

import { clamp, toFiniteNumber } from '@/utils/math'
import type { NormalizedUvRect } from '@/utils/rcasShaders'
import {
  mapSubRectToCoverage,
  planSrSourceCrop,
  shouldSkipSrForHighRes,
  type SrSourceCropMode,
  type SrSourceCropPlan,
} from '@/utils/tileSrMath'
import type { TileSrWorkerRequest, TileSrWorkerResponse } from '@/workers/tileSrWorker'

/** 单次视口/整页 Tile SR 超分请求 */
export interface TileUpscaleRequest {
  /** 已解码就绪的底层漫画 `<img>` 元素 */
  image: HTMLImageElement
  /** 归一化 `[0..1]` 源图可见裁剪矩形 */
  uvRect: NormalizedUvRect
  /** 当前画布期望物理像素宽度（用于原生高清短路判定） */
  targetWidth: number
  /** 当前画布期望物理像素高度（用于原生高清短路判定） */
  targetHeight: number
  /** 可选硬件最大 2D 纹理边长（供 `planSrSourceCrop` 全页输出红线校验，缺省 4096） */
  maxTextureDimension2D?: number
  /** 可选显式传入预先计算好的裁剪与瓦片预算计划（缺省由 `planSrSourceCrop` 自动计算） */
  cropPlan?: SrSourceCropPlan
  /** 可选外部中止信号（平移、退出放大或卸载时触发） */
  signal?: AbortSignal
  /** 下载或推理阶段进度回调 */
  onStatus?: (status: 'downloading' | 'processing') => void
}

/** 单次视口/整页 Tile SR 超分结果 */
export type TileUpscaleResult =
  | {
      ok: true
      /** Worker 拼接完成的 2× `ImageBitmap`（调用方使用完毕后必须在 `finally` 中 `close()`） */
      bitmap: ImageBitmap
      /** 精确亚像素 UV 矩形，供 `runtime.renderBitmap` 与底层 `<img>` 逐像素对齐 */
      localUvRect: NormalizedUvRect
      /** 该 2× 位图在源图归一化 `[0..1]` 坐标系中的覆盖范围（供后续 0ms 平移 UV 重投影判定） */
      coverageNorm: NormalizedUvRect
      /** 本次实际采用的源图推理模式（整页全量或过扫描视口裁剪） */
      mode: SrSourceCropMode
      /** 本次实际推理的静态瓦片块数 */
      tileCount: number
    }
  | {
      ok: false
      /** 是否为正常跳过或抢占取消（而非硬件/推理异常） */
      skipped?: boolean
      /** 跳过或回退原因 */
      reason: string
    }

/** 共享端侧 Tile SR 调度器契约 */
export interface SharedTileUpscaler {
  /** 对指定画页执行自适应 2× Tile 超分（自动抢占前序未完成任务） */
  upscale: (request: TileUpscaleRequest) => Promise<TileUpscaleResult>
  /** 中止当前在途推理任务 */
  cancelActive: () => void
  /** 通知 Worker 释放 ORT 会话显存，并启动 30s 空闲 Worker 自动终止倒计时 */
  releaseSession: () => void
  /** 立即终止 Worker 并回收所有状态与定时器 */
  destroy: () => void
}

/** Worker 构造工厂（默认拉起 `tileSrWorker.ts`，测试环境可注入替身） */
export type TileSrWorkerFactory = () => Worker

/** 调度器可选配置 */
export interface CreateTileUpscalerOptions {
  /** 单次推理看门狗超时（毫秒，默认 30000；每次收到 Worker 进度状态时自动续期） */
  jobTimeoutMs?: number
  /** `releaseSession()` 后空闲 Worker 自动终止等待时长（毫秒，默认 30000；用于回收 WASM 堆与 GPU 句柄） */
  idleTerminateMs?: number
}

/** 默认单次 Worker 任务静默超时红线（防 WebGPU/ORT 挂起导致 UI 永久停在「修复中」） */
const SR_DEFAULT_JOB_TIMEOUT_MS = 30_000

/** `releaseSession()` 后空闲 Worker 自动终止超时（毫秒） */
export const IDLE_WORKER_TERMINATE_MS = 30_000

let f16SupportPromise: Promise<boolean> | null = null

/**
 * 探测当前浏览器是否满足纯 3A 端侧 Tile 超分的全部硬件与运行时前提：
 * `navigator.gpu.requestAdapter()` 可用、适配器具备 `shader-f16`、且支持 `Worker` / `OffscreenCanvas` / `createImageBitmap`。
 * 结果在当前会话内缓存，绝不在探测阶段启动 Worker 或拉取模型。
 */
export function supportsWebGpuF16(): Promise<boolean> {
  if (f16SupportPromise) return f16SupportPromise

  f16SupportPromise = (async () => {
    if (
      typeof navigator === 'undefined' ||
      typeof Worker === 'undefined' ||
      typeof OffscreenCanvas === 'undefined' ||
      typeof createImageBitmap !== 'function'
    ) {
      return false
    }
    const gpu = (navigator as Navigator & { gpu?: GPU }).gpu
    if (!gpu?.requestAdapter) {
      return false
    }
    try {
      const adapter = await gpu.requestAdapter()
      return Boolean(adapter?.features?.has('shader-f16'))
    } catch {
      return false
    }
  })()

  return f16SupportPromise
}

/**
 * 重置 `supportsWebGpuF16()` 会话缓存（供单测隔离或设备丢失后重新探测使用）。
 */
export function resetWebGpuF16SupportCache(): void {
  f16SupportPromise = null
}

/**
 * 判断当前设备主指针是否为粗指针（移动端触屏，用于收紧整页与视口瓦片预算）。
 */
export function isCoarsePointerDevice(): boolean {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(pointer: coarse)').matches
    } catch {
      // ignore
    }
  }
  return false
}

function defaultCreateWorker(): Worker {
  return new Worker(new URL('../workers/tileSrWorker.ts', import.meta.url), {
    type: 'module',
  })
}

function normalizeUvRect(uvRect?: NormalizedUvRect | null): NormalizedUvRect {
  const sx = clamp(toFiniteNumber(uvRect?.sx, 0), 0, 1)
  const sy = clamp(toFiniteNumber(uvRect?.sy, 0), 0, 1)
  const rawSw = clamp(toFiniteNumber(uvRect?.sw, 1), 0, 1 - sx)
  const rawSh = clamp(toFiniteNumber(uvRect?.sh, 1), 0, 1 - sy)
  return {
    sx,
    sy,
    sw: rawSw > 0 ? rawSw : 1 - sx,
    sh: rawSh > 0 ? rawSh : 1 - sy,
  }
}

interface PendingJob {
  jobId: number
  localUvRect: NormalizedUvRect
  coverageNorm: NormalizedUvRect
  mode: SrSourceCropMode
  resolve: (result: TileUpscaleResult) => void
  onStatus?: (status: 'downloading' | 'processing') => void
  cleanupAbort: () => void
  resetWatchdog: () => void
  clearWatchdog: () => void
}

/**
 * 创建独立的 Tile SR 调度器实例（生产走模块级共享单例，单测可注入模拟 Worker）。
 */
export function createTileUpscaler(
  createWorker: TileSrWorkerFactory = defaultCreateWorker,
  options: CreateTileUpscalerOptions = {},
): SharedTileUpscaler {
  const jobTimeoutMs =
    typeof options.jobTimeoutMs === 'number' &&
    Number.isFinite(options.jobTimeoutMs) &&
    options.jobTimeoutMs > 0
      ? options.jobTimeoutMs
      : SR_DEFAULT_JOB_TIMEOUT_MS
  const idleTerminateMs =
    typeof options.idleTerminateMs === 'number' &&
    Number.isFinite(options.idleTerminateMs) &&
    options.idleTerminateMs >= 0
      ? options.idleTerminateMs
      : IDLE_WORKER_TERMINATE_MS

  let worker: Worker | null = null
  let nextJobId = 0
  let cancelEpoch = 0
  let activeJob: PendingJob | null = null
  let idleTerminateTimer: ReturnType<typeof setTimeout> | null = null
  let isSessionReleased = false

  function clearIdleTerminateTimer() {
    if (idleTerminateTimer !== null) {
      clearTimeout(idleTerminateTimer)
      idleTerminateTimer = null
    }
  }

  function scheduleIdleTerminateTimer() {
    clearIdleTerminateTimer()
    if (!worker) return
    idleTerminateTimer = setTimeout(() => {
      idleTerminateTimer = null
      if (!activeJob && worker) {
        terminateWorker()
      }
    }, idleTerminateMs)
  }

  function maybeRestoreIdleTimer() {
    if (isSessionReleased && worker && !activeJob) {
      scheduleIdleTerminateTimer()
    }
  }

  function finishActiveJob(result: TileUpscaleResult) {
    const job = activeJob
    if (!job) return
    activeJob = null
    job.clearWatchdog()
    job.cleanupAbort()
    job.resolve(result)
  }

  function postToWorker(msg: TileSrWorkerRequest) {
    worker?.postMessage(msg)
  }

  function terminateWorker(reason?: string) {
    clearIdleTerminateTimer()
    isSessionReleased = false
    const w = worker
    worker = null
    if (w) {
      w.onmessage = null
      w.onerror = null
      w.onmessageerror = null
      try {
        w.terminate()
      } catch {
        // ignore
      }
    }
    if (reason && activeJob) {
      finishActiveJob({ ok: false, reason })
    }
  }

  function ensureWorker(): Worker {
    if (worker) return worker
    const instance = createWorker()
    instance.onmessage = (event: MessageEvent<TileSrWorkerResponse>) => {
      const msg = event.data
      if (!msg) return

      if (msg.type === 'device-lost') {
        resetWebGpuF16SupportCache()
        terminateWorker(msg.reason)
        return
      }

      if (msg.type === 'status') {
        if (activeJob && activeJob.jobId === msg.jobId) {
          activeJob.resetWatchdog()
          activeJob.onStatus?.(msg.status)
        }
        return
      }

      if (msg.type === 'result') {
        if (!activeJob || activeJob.jobId !== msg.jobId) {
          // 过时任务的结果位图立即关闭，绝不泄漏显存
          try {
            msg.bitmap.close()
          } catch {
            // ignore
          }
          return
        }
        const { localUvRect, coverageNorm, mode } = activeJob
        finishActiveJob({
          ok: true,
          bitmap: msg.bitmap,
          localUvRect,
          coverageNorm,
          mode,
          tileCount: msg.tileCount,
        })
        return
      }

      if (msg.type === 'skipped') {
        if (activeJob && activeJob.jobId === msg.jobId) {
          finishActiveJob({ ok: false, skipped: true, reason: msg.reason })
        }
        return
      }

      if (msg.type === 'error') {
        if (msg.fatalDeviceLost) {
          resetWebGpuF16SupportCache()
          terminateWorker(msg.reason)
          return
        }
        if (activeJob && activeJob.jobId === msg.jobId) {
          finishActiveJob({ ok: false, reason: msg.reason })
        }
      }
    }

    instance.onerror = (event: ErrorEvent) => {
      terminateWorker(`worker-error:${event.message || 'unknown'}`)
    }

    instance.onmessageerror = () => {
      terminateWorker('worker-message-error')
    }

    worker = instance
    return instance
  }

  function cancelActive() {
    cancelEpoch += 1
    nextJobId += 1
    if (!activeJob) return
    const cancelledId = activeJob.jobId
    postToWorker({ type: 'cancel', jobId: cancelledId })
    finishActiveJob({ ok: false, skipped: true, reason: 'cancelled' })
  }

  async function upscale(request: TileUpscaleRequest): Promise<TileUpscaleResult> {
    const { image, uvRect, targetWidth, targetHeight, maxTextureDimension2D, signal, onStatus } =
      request

    if (signal?.aborted) {
      return { ok: false, skipped: true, reason: 'aborted' }
    }

    if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
      return { ok: false, skipped: true, reason: 'image-not-ready' }
    }

    clearIdleTerminateTimer()

    const startEpoch = cancelEpoch
    const supported = await supportsWebGpuF16()
    if (!supported) {
      maybeRestoreIdleTimer()
      return { ok: false, reason: 'webgpu-f16-unsupported' }
    }

    if (signal?.aborted || startEpoch !== cancelEpoch) {
      maybeRestoreIdleTimer()
      return { ok: false, skipped: true, reason: signal?.aborted ? 'aborted' : 'cancelled' }
    }

    const safeUvRect = normalizeUvRect(uvRect)
    const visibleSrcW = safeUvRect.sw * image.naturalWidth
    const visibleSrcH = safeUvRect.sh * image.naturalHeight
    if (shouldSkipSrForHighRes(visibleSrcW, visibleSrcH, targetWidth, targetHeight)) {
      maybeRestoreIdleTimer()
      return { ok: false, skipped: true, reason: 'native-res-sufficient' }
    }

    const cropPlan =
      request.cropPlan ??
      planSrSourceCrop(image.naturalWidth, image.naturalHeight, safeUvRect, {
        maxTextureDimension2D,
        isCoarsePointer: isCoarsePointerDevice(),
      })
    const localUvRect = mapSubRectToCoverage(safeUvRect, cropPlan.coverageNorm)

    // 抢占前序尚未结束的任务
    if (activeJob) {
      const prevId = activeJob.jobId
      postToWorker({ type: 'cancel', jobId: prevId })
      finishActiveJob({ ok: false, skipped: true, reason: 'superseded' })
    }

    const jobId = ++nextJobId
    let cropBitmap: ImageBitmap
    try {
      cropBitmap = await createImageBitmap(
        image,
        cropPlan.cropX,
        cropPlan.cropY,
        cropPlan.cropW,
        cropPlan.cropH,
      )
    } catch (err) {
      maybeRestoreIdleTimer()
      return {
        ok: false,
        reason: `crop-bitmap-failed:${err instanceof Error ? err.message : String(err)}`,
      }
    }

    // 异步裁切期间若被 cancelActive / releaseSession / destroy / AbortSignal 或更新任务抢占，立即释放位图并退出，杜绝拉起僵尸 Worker
    if (signal?.aborted || startEpoch !== cancelEpoch || jobId !== nextJobId) {
      try {
        cropBitmap.close()
      } catch {
        // ignore
      }
      maybeRestoreIdleTimer()
      const reason = signal?.aborted
        ? 'aborted'
        : startEpoch !== cancelEpoch
          ? 'cancelled'
          : 'superseded'
      return { ok: false, skipped: true, reason }
    }

    isSessionReleased = false
    clearIdleTerminateTimer()

    let targetWorker: Worker
    try {
      targetWorker = ensureWorker()
    } catch (err) {
      try {
        cropBitmap.close()
      } catch {
        // ignore
      }
      return {
        ok: false,
        reason: `worker-spawn-failed:${err instanceof Error ? err.message : String(err)}`,
      }
    }

    return new Promise<TileUpscaleResult>((resolve) => {
      let watchdogTimer: ReturnType<typeof setTimeout> | null = null
      const clearWatchdog = () => {
        if (watchdogTimer !== null) {
          clearTimeout(watchdogTimer)
          watchdogTimer = null
        }
      }
      const resetWatchdog = () => {
        clearWatchdog()
        watchdogTimer = setTimeout(() => {
          watchdogTimer = null
          if (activeJob && activeJob.jobId === jobId) {
            terminateWorker('worker-timeout')
          }
        }, jobTimeoutMs)
      }

      const onAbort = () => {
        if (activeJob && activeJob.jobId === jobId) {
          postToWorker({ type: 'cancel', jobId })
          finishActiveJob({ ok: false, skipped: true, reason: 'aborted' })
        }
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      activeJob = {
        jobId,
        localUvRect,
        coverageNorm: cropPlan.coverageNorm,
        mode: cropPlan.mode,
        resolve,
        onStatus,
        cleanupAbort: () => {
          signal?.removeEventListener('abort', onAbort)
        },
        resetWatchdog,
        clearWatchdog,
      }
      resetWatchdog()

      try {
        const msg: TileSrWorkerRequest = {
          type: 'upscale',
          jobId,
          bitmap: cropBitmap,
          maxTiles: cropPlan.maxTiles,
        }
        targetWorker.postMessage(msg, [cropBitmap])
      } catch (err) {
        try {
          cropBitmap.close()
        } catch {
          // ignore
        }
        finishActiveJob({
          ok: false,
          reason: `worker-post-failed:${err instanceof Error ? err.message : String(err)}`,
        })
      }
    })
  }

  function releaseSession() {
    cancelActive()
    isSessionReleased = true
    if (worker) {
      postToWorker({ type: 'release' })
      scheduleIdleTerminateTimer()
    }
  }

  function destroy() {
    cancelActive()
    terminateWorker()
  }

  return {
    upscale,
    cancelActive,
    releaseSession,
    destroy,
  }
}

let sharedUpscalerSingleton: SharedTileUpscaler | null = null

/**
 * 获取阅读器全局懒加载共享 Tile SR 调度器单例（首次真正推理时才拉起 Worker）。
 */
export function getSharedTileUpscaler(): SharedTileUpscaler {
  if (!sharedUpscalerSingleton) {
    sharedUpscalerSingleton = createTileUpscaler()
  }
  return sharedUpscalerSingleton
}

/**
 * 彻底销毁共享 Tile SR 调度器并终止 Worker（供单测隔离或退出阅读器彻底回收使用）。
 */
export function destroySharedTileUpscaler(): void {
  if (sharedUpscalerSingleton) {
    sharedUpscalerSingleton.destroy()
    sharedUpscalerSingleton = null
  }
}
