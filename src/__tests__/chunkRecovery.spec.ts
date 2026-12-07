/**
 * @file chunkRecovery.spec.ts
 * @description 验证部署切换期陈旧分片 404 的识别、冷却防抖、离线避让、Waiting SW 接管及 vite:preloadError 监听。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  installChunkErrorRecovery,
  isChunkLoadError,
  recoverFromChunkError,
} from '@/utils/chunkRecovery'

describe('chunkRecovery', () => {
  const origOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine')
  const origSwDescriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')

  beforeEach(() => {
    window.sessionStorage.clear()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  })

  afterEach(() => {
    window.sessionStorage.clear()
    vi.useRealTimers()
    if (origOnLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', origOnLineDescriptor)
    }
    if (origSwDescriptor) {
      Object.defineProperty(navigator, 'serviceWorker', origSwDescriptor)
    } else {
      delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker
    }
  })

  it('matches known dynamic import and CSS preload error shapes while ignoring ordinary errors', () => {
    expect(
      isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/a.js')),
    ).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError('ChunkLoadError: Loading chunk 42 failed')).toBe(true)

    expect(isChunkLoadError(new Error('Network timeout'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
  })

  it('reloads once within cooldown window and skips when offline', async () => {
    const reload = vi.fn<() => void>()

    // Offline -> never reload
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    expect(recoverFromChunkError({ reload })).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    // Back online -> first call triggers reload; concurrent & within-cooldown calls are suppressed
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    expect(recoverFromChunkError({ reload })).toBe(true)
    expect(recoverFromChunkError({ reload })).toBe(false)

    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })

    // Still inside 15s cooldown -> suppressed
    expect(recoverFromChunkError({ reload })).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('activates a waiting service worker via SKIP_WAITING before reloading', async () => {
    const reload = vi.fn<() => void>()
    const listeners = new Map<string, Set<EventListener>>()
    const postMessage = vi.fn<(msg: unknown) => void>(() => {
      // Simulate controllerchange right after SKIP_WAITING
      const cbs = listeners.get('controllerchange')
      cbs?.forEach((cb) => cb(new Event('controllerchange')))
    })

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn<() => Promise<unknown>>().mockResolvedValue({
          waiting: { postMessage },
        }),
        addEventListener: vi.fn<(type: string, cb: EventListener) => void>((type, cb) => {
          const set = listeners.get(type) ?? new Set<EventListener>()
          set.add(cb)
          listeners.set(type, set)
        }),
        removeEventListener: vi.fn<(type: string, cb: EventListener) => void>((type, cb) => {
          listeners.get(type)?.delete(cb)
        }),
      },
    })

    expect(recoverFromChunkError({ reload })).toBe(true)
    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
  })

  it('installs vite:preloadError handler, suppresses in-flight bursts, and stops preventing default after reload cooldown', async () => {
    installChunkErrorRecovery()
    installChunkErrorRecovery() // idempotent

    // Same-tick burst (e.g. multiple stale CSS/JS preloads failing together before reload fires)
    const firstEvent = new Event('vite:preloadError', { cancelable: true })
    const burstEvent = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(firstEvent)
    window.dispatchEvent(burstEvent)
    expect(firstEvent.defaultPrevented).toBe(true)
    expect(burstEvent.defaultPrevented).toBe(true)

    // Wait for async reload attempt to settle; subsequent events inside cooldown must not swallow error
    await new Promise((resolve) => setTimeout(resolve, 10))
    const cooldownEvent = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(cooldownEvent)
    expect(cooldownEvent.defaultPrevented).toBe(false)
  })
})
