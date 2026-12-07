/**
 * @file chunkRecovery.ts
 * @description 部署切换期静态分片（JS/CSS）404 自动自愈工具（遵循 Vite `vite:preloadError` 官方实践）。
 *
 * 1. 同时兜底 `vite:preloadError` 与 Vue Router `onError` 的动态分片 / CSS 预加载失败；
 * 2. 校验异常负载仅对典型分片/样式加载失败触发重载，且不调用 `preventDefault()` 以保留 `import()` 拒绝契约；
 * 3. 仅在线触发，经内存防重入锁 + 15s `sessionStorage` 冷却窗（受限存储 fail-closed）避免无限刷新；
 * 4. 若存在活跃或等待态 Service Worker，先在有界超时内探测/等待新 SW 就绪并发送 `SKIP_WAITING` 交接后再重载，
 *    防止旧 SW 的 Workbox `NavigationRoute` 继续吐出旧 `index.html`。
 */

const RELOAD_STORAGE_KEY = 'paper-room:chunk-reload-at'
const RELOAD_COOLDOWN_MS = 15_000
const SW_UPDATE_TIMEOUT_MS = 2_500
const SW_HANDOFF_TIMEOUT_MS = 800

const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Failed to load module script|Importing a module script failed|Unable to preload CSS|error loading dynamically imported module|ChunkLoadError|Loading (?:CSS )?chunk/i

let reloading = false
let activePreloadDisposer: (() => void) | null = null

function extractErrorText(error: unknown): string {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (error instanceof Error) return `${error.name}: ${error.message}`
  if (typeof error === 'object') {
    const record = error as { name?: unknown; message?: unknown }
    const name = typeof record.name === 'string' ? record.name : ''
    const message = typeof record.message === 'string' ? record.message : ''
    if (name && message) return `${name}: ${message}`
    return name || message
  }
  return ''
}

/**
 * 判断异常是否属于动态分片或 CSS 预加载失败（部署后旧 hash 资源 404）。
 *
 * @param error 捕获到的路由或模块加载异常
 * @returns 若为典型分片加载失败返回 `true`
 */
export function isChunkLoadError(error: unknown): boolean {
  const message = extractErrorText(error)
  return message !== '' && CHUNK_ERROR_RE.test(message)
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

function waitForWaitingWorker(
  reg: ServiceWorkerRegistration,
  timeoutMs: number,
): Promise<ServiceWorker | null> {
  if (reg.waiting) return Promise.resolve(reg.waiting)

  return new Promise<ServiceWorker | null>((resolve) => {
    let settled = false
    let trackedWorker: ServiceWorker | null = null

    const finish = (worker: ServiceWorker | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reg.removeEventListener?.('updatefound', onUpdateFound)
      trackedWorker?.removeEventListener?.('statechange', onStateChange)
      resolve(worker)
    }

    const onStateChange = () => {
      if (reg.waiting) {
        finish(reg.waiting)
        return
      }
      if (!trackedWorker) return
      if (trackedWorker.state === 'installed') {
        finish(trackedWorker)
      } else if (trackedWorker.state === 'redundant' || trackedWorker.state === 'activated') {
        finish(null)
      }
    }

    const track = (worker: ServiceWorker | null | undefined) => {
      if (!worker || worker === trackedWorker) return
      trackedWorker?.removeEventListener?.('statechange', onStateChange)
      trackedWorker = worker
      onStateChange()
      if (!settled) {
        worker.addEventListener?.('statechange', onStateChange)
      }
    }

    const onUpdateFound = () => {
      track(reg.installing)
    }

    const timer = setTimeout(() => finish(reg.waiting ?? null), timeoutMs)
    reg.addEventListener?.('updatefound', onUpdateFound)

    if (reg.installing) {
      track(reg.installing)
      return
    }

    if (typeof reg.update !== 'function') {
      finish(null)
      return
    }

    Promise.resolve()
      .then(() => reg.update())
      .then(() => {
        if (reg.waiting) {
          finish(reg.waiting)
        } else if (reg.installing) {
          track(reg.installing)
        } else {
          finish(null)
        }
      })
      .catch(() => {
        finish(null)
      })
  })
}

async function activateLatestServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const swContainer = navigator.serviceWorker
  if (typeof swContainer.getRegistration !== 'function') return

  try {
    const reg = await swContainer.getRegistration()
    if (!reg) return

    const waiting =
      reg.waiting ??
      (swContainer.controller ? await waitForWaitingWorker(reg, SW_UPDATE_TIMEOUT_MS) : null)
    if (!waiting) return

    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        swContainer.removeEventListener('controllerchange', finish)
        resolve()
      }
      const timer = setTimeout(finish, SW_HANDOFF_TIMEOUT_MS)
      swContainer.addEventListener('controllerchange', finish, { once: true })
      try {
        waiting.postMessage({ type: 'SKIP_WAITING' })
      } catch {
        finish()
      }
    })
  } catch {
    // SW 探测或接管异常时直接回退标准重载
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
  void activateLatestServiceWorker().finally(() => {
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
 * 仅对分片/样式加载失败触发重载，且不阻止事件默认抛错以保持动态 `import()` 拒绝契约；
 * 返回卸载函数便于测试或受控生命周期清理。
 *
 * @param options 可选配置（透传给 `recoverFromChunkError`，便于单测注入 `reload`）
 * @returns 用于移除当前监听器的清理函数
 */
export function installChunkErrorRecovery(options?: { reload?: () => void }): () => void {
  if (typeof window === 'undefined') return () => {}
  if (activePreloadDisposer) return activePreloadDisposer

  const onPreloadError = (event: Event) => {
    const payload = (event as Event & { payload?: unknown }).payload
    if (payload !== undefined && !isChunkLoadError(payload)) return
    recoverFromChunkError(options)
  }

  window.addEventListener('vite:preloadError', onPreloadError)
  const dispose = () => {
    window.removeEventListener('vite:preloadError', onPreloadError)
    if (activePreloadDisposer === dispose) {
      activePreloadDisposer = null
    }
  }
  activePreloadDisposer = dispose
  return dispose
}
