/**
 * @file chunkRecovery.spec.ts
 * @description 验证部署切换期陈旧分片 404 的识别、冷却防抖、离线/受限存储避让、时钟回拨、SW 探测与接管及 vite:preloadError 过滤。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  installChunkErrorRecovery,
  isChunkLoadError,
  recoverFromChunkError,
} from '@/utils/chunkRecovery'

type SwListenerMap = Map<string, Set<EventListener>>

function createEventTargetMock() {
  const listeners: SwListenerMap = new Map()
  return {
    addEventListener: vi.fn<(type: string, cb: EventListener) => void>((type, cb) => {
      const set = listeners.get(type) ?? new Set<EventListener>()
      set.add(cb)
      listeners.set(type, set)
    }),
    removeEventListener: vi.fn<(type: string, cb: EventListener) => void>((type, cb) => {
      listeners.get(type)?.delete(cb)
    }),
    emit(type: string) {
      listeners.get(type)?.forEach((cb) => cb(new Event(type)))
    },
  }
}

describe('chunkRecovery', () => {
  const origOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine')
  const origSwDescriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  let disposePreload: (() => void) | null = null

  beforeEach(() => {
    window.sessionStorage.clear()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  })

  afterEach(() => {
    disposePreload?.()
    disposePreload = null
    window.sessionStorage.clear()
    vi.restoreAllMocks()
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

  it('matches known dynamic import, module MIME, and CSS preload error shapes including plain objects', () => {
    expect(
      isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/a.js')),
    ).toBe(true)
    expect(isChunkLoadError(new Error('Failed to load module script: Expected JS'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError('ChunkLoadError: Loading chunk 42 failed')).toBe(true)
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'failed' })).toBe(true)

    expect(isChunkLoadError(new ReferenceError('foo is not defined'))).toBe(false)
    expect(isChunkLoadError(new Error('Network timeout'))).toBe(false)
    expect(isChunkLoadError({ name: 'Error', message: 'ordinary failure' })).toBe(false)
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

  it('fails closed when sessionStorage throws and recovers cleanly after clock rollback', async () => {
    const reload = vi.fn<() => void>()
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })

    expect(recoverFromChunkError({ reload })).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    getItemSpy.mockRestore()

    // Future timestamp stored before system clock rollback must not lock out recovery
    window.sessionStorage.setItem('paper-room:chunk-reload-at', String(Date.now() + 60_000))
    expect(recoverFromChunkError({ reload })).toBe(true)
    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })
  })

  it('activates an already-waiting service worker via SKIP_WAITING before reloading', async () => {
    const reload = vi.fn<() => void>()
    const swEvents = createEventTargetMock()
    const postMessage = vi.fn<(msg: unknown) => void>(() => {
      swEvents.emit('controllerchange')
    })

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        getRegistration: vi.fn<() => Promise<unknown>>().mockResolvedValue({
          waiting: { postMessage },
        }),
        addEventListener: swEvents.addEventListener,
        removeEventListener: swEvents.removeEventListener,
      },
    })

    expect(recoverFromChunkError({ reload })).toBe(true)
    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
  })

  it('triggers reg.update() when active SW has no waiting worker, waits for install, then activates and reloads', async () => {
    const reload = vi.fn<() => void>()
    const swEvents = createEventTargetMock()
    const regEvents = createEventTargetMock()
    const workerEvents = createEventTargetMock()

    const postMessage = vi.fn<(msg: unknown) => void>(() => {
      swEvents.emit('controllerchange')
    })
    const installingWorker = {
      state: 'installing',
      postMessage,
      addEventListener: workerEvents.addEventListener,
      removeEventListener: workerEvents.removeEventListener,
    }

    const reg: {
      waiting: typeof installingWorker | null
      installing: typeof installingWorker | null
      update: ReturnType<typeof vi.fn<() => Promise<void>>>
      addEventListener: typeof regEvents.addEventListener
      removeEventListener: typeof regEvents.removeEventListener
    } = {
      waiting: null,
      installing: null,
      update: vi.fn<() => Promise<void>>(async () => {
        reg.installing = installingWorker
        regEvents.emit('updatefound')
        queueMicrotask(() => {
          installingWorker.state = 'installed'
          reg.installing = null
          reg.waiting = installingWorker
          workerEvents.emit('statechange')
        })
      }),
      addEventListener: regEvents.addEventListener,
      removeEventListener: regEvents.removeEventListener,
    }

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        getRegistration: vi.fn<() => Promise<unknown>>().mockResolvedValue(reg),
        addEventListener: swEvents.addEventListener,
        removeEventListener: swEvents.removeEventListener,
      },
    })

    expect(recoverFromChunkError({ reload })).toBe(true)
    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })
    expect(reg.update).toHaveBeenCalledTimes(1)
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
  })

  it('falls back to reloading when waiting SW never emits controllerchange within timeout', async () => {
    vi.useFakeTimers()
    const reload = vi.fn<() => void>()
    const swEvents = createEventTargetMock()
    const postMessage = vi.fn<(msg: unknown) => void>()

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        getRegistration: vi.fn<() => Promise<unknown>>().mockResolvedValue({
          waiting: { postMessage },
        }),
        addEventListener: swEvents.addEventListener,
        removeEventListener: swEvents.removeEventListener,
      },
    })

    expect(recoverFromChunkError({ reload })).toBe(true)
    await vi.advanceTimersByTimeAsync(799)
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('installs vite:preloadError listener idempotently, ignores non-chunk payloads, and preserves rejection contract', async () => {
    const reload = vi.fn<() => void>()
    const dispose1 = installChunkErrorRecovery({ reload })
    const dispose2 = installChunkErrorRecovery({ reload })
    disposePreload = dispose1
    expect(dispose2).toBe(dispose1)

    // Non-chunk runtime evaluation error in a lazy module must NOT reload or be swallowed
    const runtimeEvent = Object.assign(new Event('vite:preloadError', { cancelable: true }), {
      payload: new ReferenceError('lazyModuleVar is not defined'),
    })
    window.dispatchEvent(runtimeEvent)
    expect(runtimeEvent.defaultPrevented).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    // Stale chunk error triggers reload once without calling preventDefault()
    const chunkEvent = Object.assign(new Event('vite:preloadError', { cancelable: true }), {
      payload: new TypeError(
        'Failed to fetch dynamically imported module: /assets/DiscoveryView.js',
      ),
    })
    const burstEvent = Object.assign(new Event('vite:preloadError', { cancelable: true }), {
      payload: new Error('Unable to preload CSS for /assets/DiscoveryView.css'),
    })
    window.dispatchEvent(chunkEvent)
    window.dispatchEvent(burstEvent)
    expect(chunkEvent.defaultPrevented).toBe(false)
    expect(burstEvent.defaultPrevented).toBe(false)

    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })

    // Disposing cleanly detaches the listener
    dispose1()
    disposePreload = null
    window.sessionStorage.clear()
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError', { cancelable: true }), {
        payload: new TypeError('Failed to fetch dynamically imported module: /assets/Other.js'),
      }),
    )
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
