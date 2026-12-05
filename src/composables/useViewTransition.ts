/**
 * 纸间 · View Transitions API 统一门面。
 *
 * 遵循 W3C / MDN 规范与 Modern Web Guidance，支持：
 * 1. 局部 Element-Scoped View Transition (`element.startViewTransition`，Chrome 147+ 渐进增强，Safari 27.3+ 静默直行)
 * 2. 全局 Document View Transition (`document.startViewTransition` + `types`，Chrome 125+ / Safari 18.2+ 双引擎原生)
 * 3. 优雅降级（无 DOM 宿主、用户开启 `prefers-reduced-motion` 或被后续过渡抢占中断时安全处理 AbortError）
 */
import { prefersReducedMotion } from '@/utils/is'

export interface ViewTransitionOptions {
  /** 目标容器元素（用于 element-scoped view transition） */
  element?: HTMLElement | null
  /** 视图过渡类型（配合 :active-view-transition-type()） */
  types?: string[]
}

interface GenericViewTransition {
  ready?: Promise<void>
  finished?: Promise<void>
  updateCallbackDone?: Promise<void>
}

interface ElementWithScopedViewTransition {
  startViewTransition?: (cb: () => Promise<void>) => GenericViewTransition
}

async function runTransition<T>(
  start: (update: () => Promise<void>) => GenericViewTransition | undefined,
  callback: () => T | Promise<T>,
): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  // 防止 callback 在 transition.finished 结束前已拒付时触发瞬态 unhandledrejection
  promise.catch(() => {})
  let executed = false

  const ensureExecuted = () => {
    if (!executed) {
      executed = true
      Promise.try(callback).then(resolve, reject)
    }
  }

  let transition: GenericViewTransition | undefined
  try {
    transition = start(async () => {
      executed = true
      const task = Promise.try(callback)
      task.then(resolve, reject)
      await task.catch(() => {})
    })
  } catch {
    ensureExecuted()
    return await promise
  }

  transition?.ready?.catch(() => {})
  transition?.updateCallbackDone?.catch(ensureExecuted)
  await transition?.finished?.catch(ensureExecuted)
  ensureExecuted()
  return await promise
}

export function useViewTransition() {
  const isSupported =
    typeof document !== 'undefined' && typeof document.startViewTransition === 'function'

  /**
   * 执行带有 View Transition 的状态变更。
   * 采用原生 Promise.withResolvers() 与 Promise.try() 解耦结果承诺与快照周期，
   * 杜绝 mutable 变量逃逸与 non-null 断言。
   */
  async function withViewTransition<T>(
    callback: () => T | Promise<T>,
    options?: ViewTransitionOptions,
  ): Promise<T> {
    if (prefersReducedMotion()) {
      return await Promise.try(callback)
    }

    // 若显式指定了 element 局部作用域（Chrome 147+ 渐进增强，Safari 27.3+ 不支持）
    const targetEl = options?.element
    if (targetEl !== undefined) {
      const scopedStart = (targetEl as ElementWithScopedViewTransition | null)?.startViewTransition
      if (targetEl && typeof scopedStart === 'function') {
        return await runTransition((update) => scopedStart.call(targetEl, update), callback)
      }
      // 不支持局部过渡时直接执行，避免多图并发加载时触发频繁全屏快照
      return await Promise.try(callback)
    }

    // 全局 document.startViewTransition（Chrome 125+ & Safari 18.2+ 均原生支持 { update, types }）
    if (isSupported) {
      const types = options?.types
      return await runTransition(
        (update) =>
          types && types.length > 0
            ? document.startViewTransition({ update, types })
            : document.startViewTransition(update),
        callback,
      )
    }

    // 最终降级：直接执行
    return await Promise.try(callback)
  }

  return {
    isSupported,
    withViewTransition,
  }
}
