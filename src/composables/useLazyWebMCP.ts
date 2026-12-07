/**
 * @file useLazyWebMCP.ts
 * @description WebMCP 按需异步加载器（零常规浏览器主包成本，支持鉴权身份响应式重挂与卸载自动清理）。
 *
 * 仅当宿主浏览器真实暴露 `document.modelContext.registerTool` 且鉴权探测就绪、
 * 当前身份允许暴露工具（非未登录且非单本直达沙箱 `isDirectPass`）时，
 * 才通过动态 `import()` 拉取对应视图的 WebMCP 工具 Schema 并在独立 EffectScope 中注册，
 * 同时经 `document.modelContext.waitForToolsUntil(promise)` 告知宿主异步工具尚未就绪；
 * 视图卸载、EffectScope 销毁或身份/写权限变动时自动销毁并按最新权限重建注册，
 * 避免冷启动直达链接竞态越权、跨路由工具泄漏与首屏主包膨胀。
 */

import { effectScope, onScopeDispose, watch, type EffectScope } from 'vue'
import { useAuth } from '@/composables/useAuth'

interface WebMCPModelContext {
  registerTool?: (...args: unknown[]) => unknown
  waitForToolsUntil?: (promise: Promise<unknown>) => unknown
}

interface WebMCPHost {
  modelContext?: WebMCPModelContext
}

function getModelContext(): WebMCPModelContext | null {
  if (typeof document === 'undefined') return null
  const ctx = (document as unknown as WebMCPHost).modelContext
  return ctx && typeof ctx.registerTool === 'function' ? ctx : null
}

/**
 * 检测当前宿主环境是否启用 WebMCP 能力（仅识别标准 `document.modelContext.registerTool`）。
 */
export function hasWebMCPSupport(): boolean {
  return getModelContext() !== null
}

/**
 * 仅在浏览器暴露 WebMCP `document.modelContext` 且鉴权身份就绪时异步加载模块并在受管作用域内注册工具。
 * 监听鉴权状态变动（`checking` / `authRequired` / `authenticated` / `isDirectPass` / `canWrite`）自动重建或销毁作用域，
 * 并在宿主 EffectScope 销毁时释放所有已注册工具。
 *
 * @param loader 动态模块加载函数（如 `() => import('@/composables/useShelfWebMCP')`）
 * @param setup 模块就绪后的同步注册回调，将在受管 `effectScope` 中执行并在卸载或权限切换时自动清理
 */
export function useLazyWebMCP<T>(loader: () => Promise<T>, setup: (mod: T) => void): void {
  if (!hasWebMCPSupport()) return

  const { authRequired, authenticated, checking, isDirectPass, canWrite } = useAuth()

  let disposed = false
  let loadedMod: T | null = null
  let loadingPromise: Promise<void> | null = null
  let activeScope: EffectScope | null = null
  let pendingReady: { promise: Promise<void>; resolve: () => void } | null = null

  function isEligible(): boolean {
    if (disposed) return false
    if (checking.value) return false
    if (authRequired.value && !authenticated.value) return false
    if (isDirectPass.value) return false
    return true
  }

  function stopActiveScope(): void {
    if (activeScope) {
      activeScope.stop()
      activeScope = null
    }
  }

  function notifyHostWait(promise: Promise<unknown>): void {
    try {
      const waitResult = getModelContext()?.waitForToolsUntil?.(promise)
      if (waitResult && typeof (waitResult as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(waitResult).catch((err: unknown) => {
          console.warn('[WebMCP] waitForToolsUntil 异步通知失败:', err)
        })
      }
    } catch (err) {
      console.warn('[WebMCP] waitForToolsUntil 调用失败:', err)
    }
  }

  function ensureReadinessPromise(): void {
    if (pendingReady) return
    const { promise, resolve } = Promise.withResolvers<void>()
    pendingReady = { promise, resolve }
    notifyHostWait(promise)
  }

  function settleReadiness(): void {
    if (!pendingReady) return
    const { resolve } = pendingReady
    pendingReady = null
    resolve()
  }

  function mountTools(mod: T): void {
    if (!isEligible()) return
    stopActiveScope()
    const scope = effectScope(true)
    activeScope = scope
    try {
      scope.run(() => {
        setup(mod)
      })
    } catch (err) {
      console.warn('[WebMCP] 工具注册回调执行失败，已回滚作用域:', err)
      stopActiveScope()
    }
  }

  function ensureLoadedAndMount(): void {
    if (disposed) {
      stopActiveScope()
      settleReadiness()
      return
    }
    if (checking.value) {
      stopActiveScope()
      // 冷启动鉴权探活在途时提前通知宿主等待，避免 Agent 在鉴权与懒加载完成前读到空工具列表
      ensureReadinessPromise()
      return
    }
    if (!isEligible()) {
      stopActiveScope()
      settleReadiness()
      return
    }
    if (loadedMod) {
      mountTools(loadedMod)
      settleReadiness()
      return
    }
    ensureReadinessPromise()
    if (loadingPromise) return
    loadingPromise = loader()
      .then((mod) => {
        loadedMod = mod
        if (isEligible()) {
          mountTools(mod)
          settleReadiness()
        } else if (!checking.value) {
          settleReadiness()
        }
      })
      .catch((err) => {
        console.warn('[WebMCP] 工具模块按需加载失败:', err)
        stopActiveScope()
        if (!checking.value) {
          settleReadiness()
        }
      })
      .finally(() => {
        loadingPromise = null
      })
  }

  watch(
    [checking, authRequired, authenticated, isDirectPass, canWrite],
    () => {
      stopActiveScope()
      ensureLoadedAndMount()
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    disposed = true
    stopActiveScope()
    settleReadiness()
  })
}
