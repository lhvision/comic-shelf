/**
 * @file rcasLifecycle.ts
 * @description 画页放大 GPU/AI 运行时的轻量探测、宽限期保活与硬销毁回收注册表。
 *
 * 架构目的：
 * 1. 让 `useReaderInteraction` 与 `useZoomClarity` 无需静态导入重型 `rcasRuntime.ts` / `useTileUpscaler.ts` / `tileSrMath.ts`，
 *    将其彻底代码分割出 `ReaderView` 首屏包，仅在用户双击放大并启用清晰度增强时由 `ZoomClarityCanvas` 懒加载；
 * 2. 集中承载零依赖的 `supportsWebGpuF16()` 硬件能力探针与 `isCoarsePointerDevice()` 设备探测；
 * 3. 在退出阅读器时提供短时宽限期保活（桌面 60s / 移动端 30s），重进阅读器自动取消倒计时复用温热 GPU/Worker；
 *    宽限期到期，或发生 `onSessionReset()`（登出/401/身份切换）、`visibilitychange(hidden)`、`pagehide` 时立即硬回收至 0 驻留。
 */

import { onSessionReset } from '@/api/core/http'

/** 退出阅读器后桌面端共享 GPU / Tile SR 运行时宽限期保活时长（毫秒） */
export const ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS = 60_000

/** 退出阅读器后移动端粗指针设备共享 GPU / Tile SR 运行时宽限期保活时长（毫秒） */
export const ZOOM_RUNTIME_IDLE_CLEANUP_COARSE_MS = 30_000

let f16SupportPromise: Promise<boolean> | null = null
const registeredCleanups = new Set<() => void>()
let idleCleanupTimer: ReturnType<typeof setTimeout> | null = null
let hardTeardownHooksInstalled = false

/**
 * 判断当前设备主指针是否为粗指针（移动端触屏，用于收紧瓦片预算、缓存上限与空闲回收时长）。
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
 * 幂等绑定全局硬销毁守卫（全生命周期仅注册一次）：
 * - 登出、401 或跨角色切换（`onSessionReset`）；
 * - 标签页切入后台（`document.visibilityState === 'hidden'`）；
 * - 页面卸载或进入 bfcache（`window.pagehide`）。
 * 确保即使阅读器已卸载处于宽限期内，上述事件仍能立即归零 GPU 显存与 Worker WASM 堆。
 */
export function ensureZoomRuntimeHardTeardownHooks(): void {
  if (hardTeardownHooksInstalled) return
  hardTeardownHooksInstalled = true

  onSessionReset(() => {
    destroyRegisteredZoomRuntimes()
  })

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        destroyRegisteredZoomRuntimes()
      }
    })
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      destroyRegisteredZoomRuntimes()
    })
  }
}

/**
 * 注册画页放大清晰度运行时（RCAS GPU / Tile SR Worker）的清理回调。
 * 由各运行时单例在首次按需初始化时自动登记，不产生反向静态模块依赖。
 */
export function registerZoomRuntimeCleanup(cleanup: () => void): void {
  ensureZoomRuntimeHardTeardownHooks()
  registeredCleanups.add(cleanup)
}

/**
 * 取消尚未触发的退出阅读器宽限期销毁定时器（重新进入阅读器时调用，复用温热运行时）。
 */
export function cancelIdleZoomRuntimeCleanup(): void {
  if (idleCleanupTimer !== null) {
    clearTimeout(idleCleanupTimer)
    idleCleanupTimer = null
  }
}

/**
 * 安排退出阅读器后的宽限期空闲销毁（缺省桌面 60s / 粗指针移动端 30s）。
 * 若期间重新进入阅读器可通过 `cancelIdleZoomRuntimeCleanup()` 取消；到期后立即触发硬回收。
 */
export function scheduleIdleZoomRuntimeCleanup(delayMs?: number): void {
  ensureZoomRuntimeHardTeardownHooks()
  cancelIdleZoomRuntimeCleanup()
  if (registeredCleanups.size === 0) return

  const resolvedDelay =
    typeof delayMs === 'number' && Number.isFinite(delayMs)
      ? delayMs
      : isCoarsePointerDevice()
        ? ZOOM_RUNTIME_IDLE_CLEANUP_COARSE_MS
        : ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS

  if (resolvedDelay <= 0) {
    destroyRegisteredZoomRuntimes()
    return
  }

  idleCleanupTimer = setTimeout(() => {
    idleCleanupTimer = null
    destroyRegisteredZoomRuntimes()
  }, resolvedDelay)
}

/**
 * 立即触发所有已初始化放大运行时的硬销毁回收（宽限期到期、切后台、登出或单测隔离时调用）。
 */
export function destroyRegisteredZoomRuntimes(): void {
  cancelIdleZoomRuntimeCleanup()
  for (const cleanup of Array.from(registeredCleanups)) {
    try {
      cleanup()
    } catch {
      // 忽略单项销毁异常，确保其余运行时均被释放
    }
  }
}
