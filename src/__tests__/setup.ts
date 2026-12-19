/**
 * @file setup.ts
 * @description 前端单测全局环境基线（Vitest setupFiles）。
 *
 * 统一提供浏览器 API 安全桩（matchMedia / IntersectionObserver / ResizeObserver / scrollTo），
 * 并在每个用例结束后自动停止当前 Pinia EffectScope，避免 store 级模块监听器（鉴权/SSE/轮询）跨用例累积。
 */

import { afterEach, beforeEach, vi } from 'vite-plus/test'
import { getActivePinia, setActivePinia } from 'pinia'

function createMatchMedia(query: string): MediaQueryList {
  return {
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  } as unknown as MediaQueryList
}

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class NoopIntersectionObserver {
  readonly root = null
  readonly rootMargin = ''
  readonly thresholds: readonly number[] = []
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

beforeEach(() => {
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => createMatchMedia(query),
    })
    Object.defineProperty(window, 'scrollTo', {
      configurable: true,
      writable: true,
      value: () => {},
    })
  }
  globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver
  globalThis.IntersectionObserver =
    NoopIntersectionObserver as unknown as typeof IntersectionObserver
})

afterEach(() => {
  const pinia = getActivePinia()
  const scope = (pinia as unknown as { _e?: { stop: () => void } } | undefined)?._e
  scope?.stop()
  setActivePinia(undefined)
  vi.useRealTimers()
})
