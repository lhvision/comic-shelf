/**
 * @file useIdlePrefetch.ts
 * @description 闲时意图预热钩子：在组件挂载且主线程空闲时静默预加载异步模块（如阅读器视图），
 * 避免未来视图 Chunk 混入当前页面的初始关键请求链（Critical Request Chains）。
 */

import { onBeforeUnmount, onMounted } from 'vue'

export interface IdlePrefetchOptions {
  /**
   * requestIdleCallback 期望的最大延迟上限（毫秒），默认 3000ms
   */
  timeout?: number
  /**
   * 当环境不支持 requestIdleCallback 时的回退延迟（毫秒），默认 2000ms
   */
  fallbackDelay?: number
}

export interface BackgroundTaskOptions {
  /** 期望延迟毫秒数（用于将非关键任务错峰至 LCP 之后），默认 0 */
  delay?: number
  /** requestIdleCallback 回退时的最大等待上限（毫秒），默认 3000ms */
  timeout?: number
}

interface PrioritizedScheduler {
  postTask: (
    callback: () => unknown,
    options?: {
      priority?: 'user-blocking' | 'user-visible' | 'background'
      delay?: number
      signal?: AbortSignal
    },
  ) => Promise<unknown>
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  )
}

/**
 * 将非关键后台任务调度至低优先级队列（MWG `schedule-tasks-by-priority`）。
 *
 * - Chromium 139+：优先使用 `scheduler.postTask({ priority: 'background' })`；
 * - Safari 27.3+ / 无 Scheduler API 环境：回退至 `requestIdleCallback` 或 `setTimeout`。
 * 返回取消句柄以便在组件卸载或用户手动触发时中止未执行的后台任务。
 */
export function scheduleBackgroundTask(
  task: () => void,
  options: BackgroundTaskOptions = {},
): () => void {
  const { delay = 0, timeout = 3000 } = options
  if (typeof window === 'undefined') {
    return () => {}
  }

  const sched = (globalThis as { scheduler?: PrioritizedScheduler }).scheduler
  if (sched && typeof sched.postTask === 'function') {
    const controller = new AbortController()
    void sched
      .postTask(task, {
        priority: 'background',
        delay: delay > 0 ? delay : undefined,
        signal: controller.signal,
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return
        console.error('[scheduleBackgroundTask] task failed:', err)
      })
    return () => controller.abort()
  }

  let idleHandle: number | null = null
  let timerHandle: ReturnType<typeof setTimeout> | null = null
  let cancelled = false

  const enqueueIdle = () => {
    if (cancelled || typeof window === 'undefined') return
    if (typeof window.requestIdleCallback === 'function') {
      idleHandle = window.requestIdleCallback(
        () => {
          idleHandle = null
          if (!cancelled && typeof window !== 'undefined') task()
        },
        { timeout },
      )
    } else {
      timerHandle = setTimeout(() => {
        timerHandle = null
        if (!cancelled && typeof window !== 'undefined') task()
      }, 0)
    }
  }

  if (delay > 0) {
    timerHandle = setTimeout(() => {
      timerHandle = null
      enqueueIdle()
    }, delay)
  } else {
    enqueueIdle()
  }

  return () => {
    cancelled = true
    if (timerHandle !== null) {
      clearTimeout(timerHandle)
      timerHandle = null
    }
    if (
      idleHandle !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      window.cancelIdleCallback(idleHandle)
      idleHandle = null
    }
  }
}

/**
 * 调度闲时预热异步模块
 *
 * @param loader 异步模块导入函数，如 `() => import('@/views/ReaderView.vue')`
 * @param options 调度配置项（超时上限与降级延时）
 */
export function useIdlePrefetch(
  loader: () => Promise<unknown>,
  options: IdlePrefetchOptions = {},
): void {
  const { timeout = 3000, fallbackDelay = 2000 } = options
  let idleHandle: number | null = null
  let timerHandle: ReturnType<typeof setTimeout> | null = null

  onMounted(() => {
    if (typeof window === 'undefined') return

    if (typeof window.requestIdleCallback === 'function') {
      idleHandle = window.requestIdleCallback(
        () => {
          idleHandle = null
          void loader().catch(() => {})
        },
        { timeout },
      )
    } else {
      timerHandle = setTimeout(() => {
        timerHandle = null
        void loader().catch(() => {})
      }, fallbackDelay)
    }
  })

  onBeforeUnmount(() => {
    if (timerHandle !== null) {
      clearTimeout(timerHandle)
      timerHandle = null
    }
    if (
      idleHandle !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      window.cancelIdleCallback(idleHandle)
      idleHandle = null
    }
  })
}
