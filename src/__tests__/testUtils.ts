/**
 * @file testUtils.ts
 * @description 纸间前端单测通用测试工具库，遵循 Vue 3 Testing Best Practices 与 Vitest 规范。
 * 提供 Composable 宿主上下文包装器 (withSetup)、Pinia 测试初始化与微任务/异步刷新助手。
 */

import { createApp, type App, type InjectionKey } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'

export interface WithSetupOptions {
  /** 自定义 Pinia 实例（若未提供且需状态管理，可自动创建或挂载） */
  pinia?: Pinia
  /** 依赖注入提供项 (Provide/Inject) */
  providers?: Array<[string | InjectionKey<unknown>, unknown]>
}

/**
 * 为依赖生命周期钩子 (onMounted, onUnmounted) 或依赖注入 (inject) 的复杂 Composable 提供宿主上下文。
 *
 * @param composable 需要测试的 Composable 函数
 * @param options 可选配置（自定义 Pinia、依赖注入 Provide 表等）
 * @returns [Composable 返回值, Vue App 实例, 挂载容器元素]
 *
 * @example
 * ```ts
 * const [result, app] = withSetup(() => useFetch('/api/data'))
 * await flushPromises()
 * expect(result.data.value).toBeDefined()
 * app.unmount()
 * ```
 */
export function withSetup<T>(
  composable: () => T,
  options: WithSetupOptions = {},
): [result: T, app: App, container: HTMLDivElement] {
  let result!: T

  const app = createApp({
    setup() {
      result = composable()
      // 返回空渲染函数抑制无模板警告
      return () => null
    },
  })

  // 挂载 Pinia
  const pinia = options.pinia ? trackTestPinia(options.pinia) : createTestPinia()
  app.use(pinia)
  setActivePinia(pinia)

  // 挂载 Provide 依赖
  if (options.providers) {
    for (const [key, value] of options.providers) {
      app.provide(key, value)
    }
  }

  const container = document.createElement('div')
  app.mount(container)

  return [result, app, container]
}

/**
 * 快速刷新所有已排队的 Promise 微任务与 DOM 更新队列。
 */
export async function flushAsync(): Promise<void> {
  await flushPromises()
}

const trackedPinias = new Set<Pinia>()

/**
 * 登记一个 Pinia 实例，使其 EffectScope 在用例结束时由全局 setup 统一停止。
 */
export function trackTestPinia(pinia: Pinia): Pinia {
  trackedPinias.add(pinia)
  return pinia
}

/**
 * 创建并激活一个测试专用 Pinia，并自动登记以便用例结束后停止其 EffectScope（清理 store 级监听器）。
 */
export function createTestPinia(): Pinia {
  const pinia = trackTestPinia(createPinia())
  setActivePinia(pinia)
  return pinia
}

/**
 * 停止当前用例中所有已登记的 Pinia EffectScope 并清空 activePinia。
 */
export function cleanupTestPinias(): void {
  for (const pinia of trackedPinias) {
    const scope = (pinia as unknown as { _e?: { stop: () => void } })._e
    scope?.stop()
  }
  trackedPinias.clear()
  setActivePinia(undefined)
}
