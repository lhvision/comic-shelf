import { describe, expect, it, beforeEach, vi } from 'vite-plus/test'
import { nextTick } from 'vue'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { useOfflineSync } from '@/composables/useOfflineSync'
import { useAuth } from '@/composables/useAuth'
import { useLibraryStore } from '@/stores/library'
import { api, ApiError, notifyAuthSuccess, notifySessionReset } from '@/api/client'
import * as offlineDb from '@/utils/offlineDb'

describe('useOfflineSync', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    vi.restoreAllMocks()
  })

  it('records offline action into indexeddb queue and reports persistence status', async () => {
    const enqueueSpy = vi
      .spyOn(offlineDb, 'enqueueOfflineAction')
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(null)
    const { recordOfflineAction } = useOfflineSync()

    const persisted = await recordOfflineAction('favorite', {
      source: 'jm',
      sourceId: '123',
      favorite: true,
    })
    expect(persisted).toBe(true)
    expect(enqueueSpy).toHaveBeenCalledWith({
      type: 'favorite',
      payload: { source: 'jm', sourceId: '123', favorite: true },
      userId: 'default',
    })

    const failed = await recordOfflineAction('favorite', {
      source: 'jm',
      sourceId: '124',
      favorite: true,
    })
    expect(failed).toBe(false)
  })

  it('flushes pending reading_progress and favorite actions when online', async () => {
    const mockActions = [
      {
        id: 1,
        userId: 'default',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: '100', page: 8, total_pages: 20 },
        timestamp: Date.now(),
      },
      {
        id: 2,
        userId: 'default',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: '200', favorite: true },
        timestamp: Date.now(),
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue(mockActions)
    const removeSpy = vi.spyOn(offlineDb, 'removeOfflineAction').mockResolvedValue()
    const progressSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 8,
      total_pages: 20,
      updated_at: 0,
    })
    const favoriteSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({
      ok: true,
      favorite: true,
    })

    const { flushPendingActions } = useOfflineSync()
    await flushPendingActions()

    expect(progressSpy).toHaveBeenCalledWith('jm', '100', 8, 20)
    expect(favoriteSpy).toHaveBeenCalledWith('jm', '200', true)
    expect(removeSpy).toHaveBeenCalledWith(1)
    expect(removeSpy).toHaveBeenCalledWith(2)
  })

  it('discards non-retryable 4xx actions to prevent queue head-of-line blocking', async () => {
    const { ApiError } = await import('@/api/client')
    const mockActions = [
      {
        id: 1,
        userId: 'default',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'deleted-comic', page: 5 },
        timestamp: Date.now(),
      },
      {
        id: 2,
        userId: 'default',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: 'valid-comic', favorite: true },
        timestamp: Date.now(),
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue(mockActions)
    const removeSpy = vi.spyOn(offlineDb, 'removeOfflineAction').mockResolvedValue()
    vi.spyOn(api, 'saveReadingProgress').mockRejectedValue(new ApiError(404, 'Comic not found'))
    const favoriteSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({
      ok: true,
      favorite: true,
    })

    const { flushPendingActions } = useOfflineSync()
    await flushPendingActions()

    // Even though action 1 failed with 404, it was discarded and did not block action 2
    expect(removeSpy).toHaveBeenCalledWith(1)
    expect(favoriteSpy).toHaveBeenCalledWith('jm', 'valid-comic', true)
    expect(removeSpy).toHaveBeenCalledWith(2)
  })

  it('coalesces superseded reading_progress and favorite actions for the same comic', async () => {
    const mockActions = [
      {
        id: 10,
        userId: 'default',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: '100', page: 2, total_pages: 50 },
        timestamp: 1000,
      },
      {
        id: 11,
        userId: 'default',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: '100', page: 15, total_pages: 50 },
        timestamp: 2000,
      },
      {
        id: 12,
        userId: 'default',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: '100', favorite: true },
        timestamp: 2500,
      },
      {
        id: 13,
        userId: 'default',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: '100', favorite: false },
        timestamp: 3000,
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue(mockActions)
    const removeBatchSpy = vi.spyOn(offlineDb, 'removeOfflineActions').mockResolvedValue()
    const progressSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 15,
      total_pages: 50,
      updated_at: 0,
    })
    const favoriteSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({
      ok: true,
      favorite: false,
    })

    const { flushPendingActions } = useOfflineSync()
    await flushPendingActions()

    expect(progressSpy).toHaveBeenCalledTimes(1)
    expect(progressSpy).toHaveBeenCalledWith('jm', '100', 15, 50)
    expect(favoriteSpy).toHaveBeenCalledTimes(1)
    expect(favoriteSpy).toHaveBeenCalledWith('jm', '100', false)
    expect(removeBatchSpy).toHaveBeenCalledWith([10, 11])
    expect(removeBatchSpy).toHaveBeenCalledWith([12, 13])
  })

  it('fails closed on empty/missing userId and foreign records', async () => {
    const { userId } = useAuth()
    userId.value = 'guest:5'

    const mockActions = [
      {
        id: 21,
        userId: '',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'legacy-empty', page: 3 },
        timestamp: 1000,
      },
      {
        id: 22,
        userId: '   ',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: 'legacy-blank', favorite: true },
        timestamp: 1100,
      },
      {
        id: 23,
        userId: 'curator',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'curator-book', page: 9 },
        timestamp: 1200,
      },
      {
        id: 24,
        userId: 'guest:5',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'guest-book', page: 4 },
        timestamp: 1300,
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue(mockActions)
    const removeSpy = vi.spyOn(offlineDb, 'removeOfflineAction').mockResolvedValue()
    const progressSpy = vi.spyOn(api, 'saveReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 4,
      total_pages: 10,
      updated_at: 0,
    })
    const favoriteSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({
      ok: true,
      favorite: true,
    })

    const { flushPendingActions } = useOfflineSync()
    await flushPendingActions()

    expect(progressSpy).toHaveBeenCalledExactlyOnceWith('jm', 'guest-book', 4, undefined)
    expect(favoriteSpy).not.toHaveBeenCalled()
    expect(removeSpy).toHaveBeenCalledExactlyOnceWith(24)
  })

  it('preserves queued actions on HTTP 401 instead of deleting them', async () => {
    const { userId } = useAuth()
    userId.value = 'curator'

    const mockActions = [
      {
        id: 31,
        userId: 'curator',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'expired-cookie-book', page: 12 },
        timestamp: 1000,
      },
      {
        id: 32,
        userId: 'curator',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: 'second-book', favorite: true },
        timestamp: 1100,
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue(mockActions)
    const removeSpy = vi.spyOn(offlineDb, 'removeOfflineAction').mockResolvedValue()
    const removeBatchSpy = vi.spyOn(offlineDb, 'removeOfflineActions').mockResolvedValue()
    vi.spyOn(api, 'saveReadingProgress').mockRejectedValue(new ApiError(401, 'Unauthorized'))
    const favoriteSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({
      ok: true,
      favorite: true,
    })

    const { flushPendingActions } = useOfflineSync()
    await flushPendingActions()

    expect(removeSpy).not.toHaveBeenCalled()
    expect(removeBatchSpy).not.toHaveBeenCalled()
    expect(favoriteSpy).not.toHaveBeenCalled()
  })

  it('aborts remaining replay when userId switches mid-flush and skips when unauthenticated', async () => {
    const { authRequired, authenticated, userId } = useAuth()
    authRequired.value = true
    authenticated.value = false
    userId.value = ''

    const getSpy = vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue([])
    const { flushPendingActions } = useOfflineSync()
    await flushPendingActions()
    expect(getSpy).not.toHaveBeenCalled()

    // Authenticated curator starts flushing two items, then switches to guest mid-flight
    authenticated.value = true
    userId.value = 'curator'
    getSpy.mockResolvedValue([
      {
        id: 41,
        userId: 'curator',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'book-a', page: 5 },
        timestamp: 1000,
      },
      {
        id: 42,
        userId: 'curator',
        type: 'favorite' as const,
        payload: { source: 'jm', sourceId: 'book-b', favorite: true },
        timestamp: 1100,
      },
    ])
    const removeSpy = vi.spyOn(offlineDb, 'removeOfflineAction').mockResolvedValue()
    vi.spyOn(api, 'saveReadingProgress').mockImplementation(async () => {
      userId.value = 'guest:9'
      return { ok: true, last_page: 5, total_pages: 10, updated_at: 0 }
    })
    const favoriteSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({
      ok: true,
      favorite: true,
    })

    await flushPendingActions()

    expect(removeSpy).toHaveBeenCalledExactlyOnceWith(41)
    expect(favoriteSpy).not.toHaveBeenCalled()
  })

  it('skips libraryStore.load(true) on reconnect for direct-pass and unauthenticated sessions', async () => {
    const { authRequired, authenticated, role, userId } = useAuth()
    const { isOnline } = useOfflineSync()
    const libraryStore = useLibraryStore()
    const loadSpy = vi.spyOn(libraryStore, 'load').mockResolvedValue()
    vi.spyOn(offlineDb, 'getOfflineActions').mockResolvedValue([])

    // Direct-pass reconnect
    authRequired.value = true
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'direct:jm:42'
    window.dispatchEvent(new Event('offline'))
    await nextTick()
    expect(isOnline.value).toBe(false)
    window.dispatchEvent(new Event('online'))
    await nextTick()
    await Promise.resolve()
    expect(isOnline.value).toBe(true)
    expect(loadSpy).not.toHaveBeenCalled()

    // Unauthenticated reconnect
    authenticated.value = false
    role.value = 'unauthorized'
    userId.value = ''
    window.dispatchEvent(new Event('offline'))
    await nextTick()
    expect(isOnline.value).toBe(false)
    window.dispatchEvent(new Event('online'))
    await nextTick()
    await Promise.resolve()
    expect(isOnline.value).toBe(true)
    expect(loadSpy).not.toHaveBeenCalled()
  })

  it('rescans newly enqueued actions that arrive while a flush is in progress and resets lastSyncTime on session reset', async () => {
    const firstBatchDone = Promise.withResolvers<{
      ok: boolean
      last_page: number
      total_pages: number
      updated_at: number
    }>()

    const queue: Array<{
      id: number
      userId: string
      type: 'reading_progress'
      payload: { source: string; sourceId: string; page: number }
      timestamp: number
    }> = [
      {
        id: 101,
        userId: 'default',
        type: 'reading_progress',
        payload: { source: 'jm', sourceId: 'first', page: 3 },
        timestamp: 1000,
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockImplementation(async () => [...queue])
    vi.spyOn(offlineDb, 'enqueueOfflineAction').mockImplementation(async (action) => {
      const nextId = 102
      queue.push({
        id: nextId,
        userId: action.userId ?? 'default',
        type: 'reading_progress',
        payload: action.payload as { source: string; sourceId: string; page: number },
        timestamp: 2000,
      })
      return nextId
    })
    vi.spyOn(offlineDb, 'removeOfflineAction').mockImplementation(async (id) => {
      const idx = queue.findIndex((item) => item.id === id)
      if (idx !== -1) queue.splice(idx, 1)
    })

    const progressSpy = vi
      .spyOn(api, 'saveReadingProgress')
      .mockReturnValueOnce(firstBatchDone.promise)
      .mockResolvedValueOnce({ ok: true, last_page: 9, total_pages: 20, updated_at: 2000 })

    const { flushPendingActions, recordOfflineAction, lastSyncTime, isSyncing } = useOfflineSync()
    const firstFlush = flushPendingActions()
    await Promise.resolve()
    expect(isSyncing.value).toBe(true)

    // Enqueue a second action while the first flush is actively syncing
    await recordOfflineAction('reading_progress', { source: 'jm', sourceId: 'second', page: 9 })

    firstBatchDone.resolve({ ok: true, last_page: 3, total_pages: 20, updated_at: 1000 })
    await firstFlush

    expect(progressSpy).toHaveBeenCalledTimes(2)
    expect(progressSpy).toHaveBeenNthCalledWith(1, 'jm', 'first', 3, undefined)
    expect(progressSpy).toHaveBeenNthCalledWith(2, 'jm', 'second', 9, undefined)
    expect(lastSyncTime.value).not.toBeNull()

    notifySessionReset()
    expect(lastSyncTime.value).toBeNull()
  })

  it('automatically replays preserved offline actions on auth success and foreground visibility wake-up', async () => {
    const { userId } = useAuth()
    userId.value = 'curator'

    const queued = [
      {
        id: 201,
        userId: 'curator',
        type: 'reading_progress' as const,
        payload: { source: 'jm', sourceId: 'resume-401', page: 14 },
        timestamp: 1000,
      },
    ]

    vi.spyOn(offlineDb, 'getOfflineActions').mockImplementation(async () => [...queued])
    vi.spyOn(offlineDb, 'removeOfflineAction').mockImplementation(async (id) => {
      const idx = queued.findIndex((item) => item.id === id)
      if (idx !== -1) queued.splice(idx, 1)
    })
    const saveSpy = vi
      .spyOn(api, 'saveReadingProgress')
      .mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
      .mockResolvedValue({ ok: true, last_page: 14, total_pages: 30, updated_at: 2000 })

    const { flushPendingActions } = useOfflineSync()
    // First flush hits 401 and preserves the action
    await flushPendingActions()
    expect(queued).toHaveLength(1)

    // Silent re-authentication fires notifyAuthSuccess -> automatically flushes queue
    notifyAuthSuccess()
    await nextTick()
    await Promise.resolve()
    await Promise.resolve()
    expect(saveSpy).toHaveBeenCalledTimes(2)
    expect(queued).toHaveLength(0)

    // Queue another action and verify visibilitychange (hidden -> visible) auto-flushes
    queued.push({
      id: 202,
      userId: 'curator',
      type: 'reading_progress' as const,
      payload: { source: 'jm', sourceId: 'wake-book', page: 7 },
      timestamp: 2000,
    })

    const originalState = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    try {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await nextTick()

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await nextTick()
      await Promise.resolve()
      await Promise.resolve()

      expect(saveSpy).toHaveBeenCalledWith('jm', 'wake-book', 7, undefined)
      expect(queued).toHaveLength(0)
    } finally {
      if (originalState) {
        Object.defineProperty(document, 'visibilityState', originalState)
      } else {
        delete (document as unknown as Record<string, unknown>).visibilityState
      }
    }
  })
})
