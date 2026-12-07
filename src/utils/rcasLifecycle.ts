/**
 * @file rcasLifecycle.ts
 * @description 画页放大 GPU/AI 运行时的轻量探测与生命周期回收注册表。
 *
 * 架构目的：
 * 1. 让 `useReaderInteraction` 与 `useZoomClarity` 无需静态导入重型 `rcasRuntime.ts` / `useTileUpscaler.ts` / `tileSrMath.ts`，
 *    将其彻底代码分割出 `ReaderView` 首屏包，仅在用户双击放大并启用清晰度增强时由 `ZoomClarityCanvas` 懒加载；
 * 2. 集中承载零依赖的 `supportsWebGpuF16()` 硬件能力探针与缓存管理；
 * 3. 在退出阅读器时统一回调已实例化运行时的销毁函数，保持与原先显式销毁完全等价的显存/Worker 回收契约。
 */

let f16SupportPromise: Promise<boolean> | null = null
const registeredCleanups = new Set<() => void>()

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
 * 注册画页放大清晰度运行时（RCAS GPU / Tile SR Worker）的清理回调。
 * 由各运行时单例在首次按需初始化时自动登记，不产生反向静态模块依赖。
 */
export function registerZoomRuntimeCleanup(cleanup: () => void): void {
  registeredCleanups.add(cleanup)
}

/**
 * 触发所有已初始化放大运行时的销毁回收（退出阅读器时调用）。
 */
export function destroyRegisteredZoomRuntimes(): void {
  for (const cleanup of Array.from(registeredCleanups)) {
    try {
      cleanup()
    } catch {
      // 忽略单项销毁异常，确保其余运行时均被释放
    }
  }
}
