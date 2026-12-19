import { describe, it, expect, beforeEach, vi } from 'vite-plus/test'
import { effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { useLastRead } from '@/composables/useLastRead'
import { useAuth } from '@/composables/useAuth'
import { api, ApiError, notifySessionReset } from '@/api/client'
import * as offlineDb from '@/utils/offlineDb'

describe('useLastRead LWW synchronization', () => {
  beforeEach(() => {
    localStorage.clear()
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    vi.restoreAllMocks()
  })

  it('adopts server progress when server record is newer than local timestamp', async () => {
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 25,
      total_pages: 50,
      updated_at: 2000,
    })

    const source = ref('jm')
    const sourceId = ref('123')

    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await nextTick()
    await nextTick()

    expect(lastReadRef?.value).toBe(25)
    scope.stop()
  })

  it('preserves local progress when reader intentionally rewinds and local timestamp is newer', async () => {
    vi.useFakeTimers()
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 1,
      total_pages: 50,
      updated_at: 3000,
    })

    // Local already has page 1 recorded with timestamp 3000
    const source = ref('jm')
    const sourceId = ref('456')
    localStorage.setItem('comic-shelf:last-read:default:jm/456', '1')
    localStorage.setItem('comic-shelf:last-read:default:jm/456:ts', '3000')

    // Server returns older record (page 40, updated at 1000)
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 40,
      total_pages: 50,
      updated_at: 1000,
    })

    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await nextTick()
    await nextTick()

    // Local progress 1 MUST NOT be overwritten by server 40!
    expect(lastReadRef?.value).toBe(1)

    // Advance debounce timer (800ms)
    vi.advanceTimersByTime(800)
    expect(saveSpy).toHaveBeenCalledWith('jm', '456', 1)

    scope.stop()
    vi.useRealTimers()
  })

  it('flushes pending progress on window pagehide and scope disposal', async () => {
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 15,
      total_pages: 50,
      updated_at: 4000,
    })
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 50,
      updated_at: 0,
    })

    const source = ref('jm')
    const sourceId = ref('789')

    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await nextTick()
    // Turn page to 15
    if (lastReadRef) {
      lastReadRef.value = 15
    }
    // Allow watch(storage) to fire and queue reportProgress
    await nextTick()

    // Simulate pagehide before debounce 800ms expires
    window.dispatchEvent(new Event('pagehide'))

    expect(saveSpy).toHaveBeenCalledWith('jm', '789', 15)

    scope.stop()
  })

  it('flushes pending progress on visibilitychange when page becomes hidden', async () => {
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 22,
      total_pages: 50,
      updated_at: 4500,
    })
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 50,
      updated_at: 0,
    })

    const source = ref('jm')
    const sourceId = ref('790')

    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await nextTick()
    if (lastReadRef) {
      lastReadRef.value = 22
    }
    await nextTick()

    const originalState = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      expect(saveSpy).toHaveBeenCalledWith('jm', '790', 22)
    } finally {
      if (originalState) {
        Object.defineProperty(document, 'visibilityState', originalState)
      } else {
        delete (document as unknown as Record<string, unknown>).visibilityState
      }
      scope.stop()
    }
  })

  it('skips offline enqueue when saveReadingProgress fails with 401 or 403', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 50,
      updated_at: 0,
    })
    const saveSpy = vi
      .spyOn(api, 'saveReadingProgress')
      .mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
      .mockRejectedValueOnce(new ApiError(403, 'Forbidden'))
    const enqueueSpy = vi.spyOn(offlineDb, 'enqueueOfflineAction').mockResolvedValue(1)

    const source = ref('jm')
    const sourceId = ref('901')
    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await flushPromises()
    if (lastReadRef) lastReadRef.value = 10
    await nextTick()
    await vi.advanceTimersByTimeAsync(800)
    await flushPromises()

    if (lastReadRef) lastReadRef.value = 11
    await nextTick()
    await vi.advanceTimersByTimeAsync(800)
    await flushPromises()

    expect(saveSpy).toHaveBeenCalledTimes(2)
    expect(enqueueSpy).not.toHaveBeenCalled()

    scope.stop()
    vi.useRealTimers()
  })

  it('cancels pending debounced progress on session reset so unmount never cross-enqueues', async () => {
    vi.useFakeTimers()
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'

    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 50,
      updated_at: 0,
    })
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockRejectedValue(new TypeError('offline'))
    const enqueueSpy = vi.spyOn(offlineDb, 'enqueueOfflineAction').mockResolvedValue(1)

    const source = ref('jm')
    const sourceId = ref('secret-book')
    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await flushPromises()
    // Page turn queues debounced save within 800ms window
    if (lastReadRef) lastReadRef.value = 18
    await nextTick()

    // Simulate logout/role switch firing session reset before ReaderView unmounts
    userId.value = 'guest:7'
    role.value = 'guest'
    notifySessionReset()

    // Unmount scope (calls tryOnScopeDispose -> flushProgress)
    scope.stop()
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()

    expect(saveSpy).not.toHaveBeenCalled()
    expect(enqueueSpy).not.toHaveBeenCalled()

    vi.useRealTimers()
  })

  it('does not overwrite lastUpdated or echo-POST on server LWW sync or reactive key switches, and skips writing defaults', async () => {
    vi.useFakeTimers()
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 25,
      total_pages: 50,
      updated_at: 5000,
    })

    // Pre-populate comic B in localStorage with older known timestamp 1200
    localStorage.setItem('comic-shelf:last-read:default:jm/book-b', '18')
    localStorage.setItem('comic-shelf:last-read:default:jm/book-b:ts', '1200')

    vi.spyOn(api, 'getReadingProgress')
      .mockResolvedValueOnce({
        ok: true,
        last_page: 25,
        total_pages: 50,
        updated_at: 2000,
      })
      .mockResolvedValueOnce({
        ok: true,
        last_page: 18,
        total_pages: 50,
        updated_at: 1200,
      })

    const source = ref('jm')
    const sourceId = ref('book-a')

    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    // writeDefaults: false -> unvisited book-a must not have '0' persisted before sync
    expect(localStorage.getItem('comic-shelf:last-read:default:jm/book-a')).toBeNull()

    await flushPromises()
    expect(lastReadRef?.value).toBe(25)
    // Server timestamp 2000 must be preserved (NOT overwritten with Date.now()/1000)
    expect(localStorage.getItem('comic-shelf:last-read:default:jm/book-a:ts')).toBe('2000')

    await vi.advanceTimersByTimeAsync(1000)
    expect(saveSpy).not.toHaveBeenCalled()

    // Reactive comic switch to book-b must NOT overwrite book-b's timestamp or echo-POST
    sourceId.value = 'book-b'
    await flushPromises()
    expect(lastReadRef?.value).toBe(18)
    expect(localStorage.getItem('comic-shelf:last-read:default:jm/book-b:ts')).toBe('1200')

    await vi.advanceTimersByTimeAsync(1000)
    expect(saveSpy).not.toHaveBeenCalled()

    // Subsequent genuine page turn on book-b DOES report to server
    if (lastReadRef) lastReadRef.value = 19
    await vi.advanceTimersByTimeAsync(800)
    expect(saveSpy).toHaveBeenCalledExactlyOnceWith('jm', 'book-b', 19)

    scope.stop()
    vi.useRealTimers()
  })

  it('pushes offline local progress when server has last_page=0 and flushes comic A after switching to unread comic B', async () => {
    vi.useFakeTimers()
    localStorage.setItem('comic-shelf:last-read:default:jm/offline-new', '15')
    localStorage.setItem('comic-shelf:last-read:default:jm/offline-new:ts', '5000')

    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 30,
      updated_at: 0,
    })
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 15,
      total_pages: 30,
      updated_at: 5000,
    })

    const source = ref('jm')
    const sourceId = ref('offline-new')
    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    // 1. Server returns last_page=0 -> local offline progress 15 must be scheduled & pushed
    await flushPromises()
    await vi.advanceTimersByTimeAsync(800)
    expect(saveSpy).toHaveBeenCalledExactlyOnceWith('jm', 'offline-new', 15)

    // 2. Flip page on comic A (pending 800ms debounce), switch to unread comic B (storage=0), then pagehide
    saveSpy.mockClear()
    if (lastReadRef) lastReadRef.value = 16
    sourceId.value = 'unread-comic-b'
    await flushPromises()
    expect(lastReadRef?.value).toBe(0)

    window.dispatchEvent(new Event('pagehide'))
    expect(saveSpy).toHaveBeenCalledExactlyOnceWith('jm', 'offline-new', 16)

    scope.stop()
    vi.useRealTimers()
  })

  it('flushes pending progress for multiple comics when switching rapidly within debounce window', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 50,
      updated_at: 0,
    })
    const saveSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 0,
      total_pages: 50,
      updated_at: 6000,
    })

    const source = ref('jm')
    const sourceId = ref('book-a')
    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await flushPromises()
    if (lastReadRef) lastReadRef.value = 4
    await nextTick()
    if (lastReadRef) lastReadRef.value = 5
    await nextTick()

    sourceId.value = 'book-b'
    await flushPromises()
    if (lastReadRef) lastReadRef.value = 3
    await nextTick()

    await vi.advanceTimersByTimeAsync(800)
    await flushPromises()

    expect(saveSpy).toHaveBeenCalledTimes(2)
    expect(saveSpy).toHaveBeenCalledWith('jm', 'book-a', 5)
    expect(saveSpy).toHaveBeenCalledWith('jm', 'book-b', 3)

    scope.stop()
    vi.useRealTimers()
  })

  it('keeps reading progress local-only for single-book direct: sessions without calling server progress endpoints', async () => {
    vi.useFakeTimers()
    const { authRequired, authenticated, role, userId, isDirectPass } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'direct:jm:777'
    expect(isDirectPass.value).toBe(true)

    const getSpy = vi.spyOn(api, 'getReadingProgress')
    const saveSpy = vi.spyOn(api, 'saveReadingProgress')
    const enqueueSpy = vi.spyOn(offlineDb, 'enqueueOfflineAction')

    const source = ref('jm')
    const sourceId = ref('777')
    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId)
    })

    await flushPromises()
    expect(getSpy).not.toHaveBeenCalled()

    if (lastReadRef) {
      lastReadRef.value = 9
    }
    await nextTick()
    expect(lastReadRef?.value).toBe(9)
    expect(localStorage.getItem('comic-shelf:last-read:direct:jm:777:jm/777')).toBe('9')

    await vi.advanceTimersByTimeAsync(1000)
    window.dispatchEvent(new Event('pagehide'))
    scope.stop()

    expect(getSpy).not.toHaveBeenCalled()
    expect(saveSpy).not.toHaveBeenCalled()
    expect(enqueueSpy).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('skips only the initial server progress fetch when skipInitialFetch is enabled, then fetches on comic change', async () => {
    const getSpy = vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 22,
      total_pages: 40,
      updated_at: 3000,
    })

    const source = ref('jm')
    const sourceId = ref('100')
    const scope = effectScope()
    let lastReadRef: { value: number } | undefined
    scope.run(() => {
      lastReadRef = useLastRead(source, sourceId, { skipInitialFetch: true })
    })

    await flushPromises()
    expect(getSpy).not.toHaveBeenCalled()
    expect(lastReadRef?.value).toBe(0)

    // Switching to another comic resumes normal server progress synchronization
    sourceId.value = '200'
    await flushPromises()
    expect(getSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).toHaveBeenCalledWith(
      'jm',
      '200',
      expect.objectContaining({ priority: 'low', signal: expect.any(AbortSignal) }),
    )
    expect(lastReadRef?.value).toBe(22)

    scope.stop()
  })
})
