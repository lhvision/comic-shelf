/**
 * @file chunkRecovery.ts
 * @description 部署切换期静态分片（JS/CSS）404 自动自愈工具（遵循 Vite `vite:preloadError` 官方实践）。
 *
 * 1. 同时兜底 `vite:preloadError` 与 Vue Router `onError` 的动态分片 / CSS 预加载失败；
 * 2. 仅在线触发，经内存防重入锁 + 15s `sessionStorage` 冷却窗避免断网或真实故障下无限刷新；
 * 3. 若已有等待接管的 Service Worker（`reg.waiting`），先发 `SKIP_WAITING` 再重载以防旧 SW 继续吐出旧 `index.html`。
 */

const RELOAD_STORAGE_KEY = 'paper-room:chunk-reload-at'
const RELOAD_COOLDOWN_MS = 15_000
const SW_HANDOFF_TIMEOUT_MS = 800

const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|Unable to preload CSS|error loading dynamically imported module|ChunkLoadError|Loading (?:CSS )?chunk/i

let reloading = false
let preloadListenerInstalled = false

/**
 * 判断异常是否属于动态分片或 CSS 预加载失败（部署后旧 hash 资源 404）。
 *
 * @param error 捕获到的路由或模块加载异常
 * @returns 若为典型分片加载失败返回 `true`
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? `${error.name}: ${error.message}`
        : typeof error === 'object' && 'message' in error
          ? String((error as { message: unknown }).message)
          : ''
  return CHUNK_ERROR_RE.test(message)
}

function claimReloadSlot(now: number): boolean {
  try {
    const prev = Number(window.sessionStorage.getItem(RELOAD_STORAGE_KEY) || 0)
    if (Number.isFinite(prev) && prev > 0 && now >= prev && now - prev < RELOAD_COOLDOWN_MS) {
      return false
    }
    window.sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now))
    return true
  } catch {
    return false
  }
}

async function activateWaitingServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const swContainer = navigator.serviceWorker
  if (typeof swContainer.getRegistration !== 'function') return

  try {
    const reg = await swContainer.getRegistration()
    const waiting = reg?.waiting
    if (!waiting) return

    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        swContainer.removeEventListener('controllerchange', finish)
        resolve()
      }
      const timer = setTimeout(finish, SW_HANDOFF_TIMEOUT_MS)
      swContainer.addEventListener('controllerchange', finish, { once: true })
      waiting.postMessage({ type: 'SKIP_WAITING' })
    })
  } catch {
    // SW 接管异常时直接回退标准重载
  }
}

function defaultReload(): void {
  try {
    window.location.reload()
  } catch {
    // jsdom 等无头测试环境兜底
  }
}

/**
 * 尝试从部署切换引发的旧分片 404 中自动重载恢复。
 * 并发多次触发仅执行一次，并在 15s 冷却期内拒绝对同一会话重复重载。
 *
 * @param options 可选配置（主要用于单测注入自定义重载执行器）
 * @returns 本次调用是否已启动自愈重载流程
 */
export function recoverFromChunkError(options?: { reload?: () => void }): boolean {
  if (typeof window === 'undefined') return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  if (reloading) return false
  if (!claimReloadSlot(Date.now())) return false

  reloading = true
  const reloadFn = options?.reload ?? defaultReload
  void activateWaitingServiceWorker().finally(() => {
    try {
      reloadFn()
    } finally {
      reloading = false
    }
  })
  return true
}

/**
 * 在应用启动期注册 Vite `vite:preloadError` 全局监听器（幂等）。
 * 仅当已触发或正在执行自愈重载时阻止默认抛错，离线或冷却期内保留原始异常以供调用方降级提示。
 */
export function installChunkErrorRecovery(): void {
  if (typeof window === 'undefined' || preloadListenerInstalled) return
  preloadListenerInstalled = true
  window.addEventListener('vite:preloadError', (event) => {
    if (reloading || recoverFromChunkError()) {
      event.preventDefault()
    }
  })
}
