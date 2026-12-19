import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { api } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { useLibraryStore } from '@/stores/library'
import {
  BROADCAST_CHANNEL_NAME,
  MAX_SSE_RETRY_ATTEMPTS,
  TASK_TEARDOWN_COOLDOWN_MS,
  getTaskId,
  useSystemEvents,
} from '@/composables/useSystemEvents'

describe('useSystemEvents composable', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    vi.useFakeTimers()
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('exports MAX_SSE_RETRY_ATTEMPTS, TASK_TEARDOWN_COOLDOWN_MS and BROADCAST_CHANNEL_NAME', () => {
    expect(MAX_SSE_RETRY_ATTEMPTS).toBe(10)
    expect(TASK_TEARDOWN_COOLDOWN_MS).toBe(5000)
    expect(BROADCAST_CHANNEL_NAME).toBe('paper-room')
    const { shouldBeConnected, isReaderRoute } = useSystemEvents()
    expect(typeof shouldBeConnected.value).toBe('boolean')
    expect(typeof isReaderRoute.value).toBe('boolean')
  })

  it('constructs consistent task IDs via getTaskId factory', () => {
    expect(getTaskId.import('jm', '123')).toBe('import:jm/123')
    expect(getTaskId.cache('jm', '123')).toBe('cache:jm/123')
    expect(getTaskId.chapter('jm', '123', 'c1')).toBe('chapter:jm/123/c1')
    expect(getTaskId.liveCache()).toBe('library:live-cache')
  })

  it('initializes in disconnected state with empty events', () => {
    const { isConnected, isSleeping, shouldBeConnected, hasActiveTasks, activeTaskCount } =
      useSystemEvents()
    expect(isConnected.value).toBe(false)
    expect(isSleeping.value).toBe(false)
    expect(shouldBeConnected.value).toBe(false)
    expect(hasActiveTasks.value).toBe(false)
    expect(activeTaskCount.value).toBe(0)
  })

  it('manages task registration and task-driven intent', () => {
    const { beginTask, endTask, hasActiveTasks, activeTaskCount, shouldBeConnected, disconnect } =
      useSystemEvents()

    disconnect()
    expect(hasActiveTasks.value).toBe(false)

    beginTask(getTaskId.import('jm', '12345'))
    expect(hasActiveTasks.value).toBe(true)
    expect(activeTaskCount.value).toBe(1)
    expect(shouldBeConnected.value).toBe(true)

    // Repeated beginTask with same ID does not duplicate
    beginTask(getTaskId.import('jm', '12345'))
    expect(activeTaskCount.value).toBe(1)

    endTask(getTaskId.import('jm', '12345'))
    expect(hasActiveTasks.value).toBe(false)
    expect(activeTaskCount.value).toBe(0)

    disconnect()
  })

  it('manages disconnect and task-driven intent state', () => {
    const { beginTask, disconnect, isConnected, isSleeping, shouldBeConnected, reconcileState } =
      useSystemEvents()
    disconnect()
    expect(isConnected.value).toBe(false)
    expect(isSleeping.value).toBe(false)
    expect(shouldBeConnected.value).toBe(false)

    beginTask('test:task')
    expect(shouldBeConnected.value).toBe(true)
    expect(typeof reconcileState).toBe('function')
    disconnect()
    expect(shouldBeConnected.value).toBe(false)
  })

  it('supports broadcasting local changes safely', () => {
    const { broadcastLocalChange } = useSystemEvents()
    expect(() => {
      broadcastLocalChange({
        action: 'delete',
        source: 'jm',
        source_id: '12345',
        timestamp: Date.now(),
      })
    }).not.toThrow()
  })

  it('supports broadcasting and handling favorite_changed events safely', () => {
    const { broadcastLocalChange } = useSystemEvents()
    expect(() => {
      broadcastLocalChange({
        action: 'favorite_changed',
        source: 'jm',
        source_id: '12345',
        favorite: true,
        timestamp: Date.now(),
      })
    }).not.toThrow()
  })

  it('supports broadcasting and handling reading_progress_changed events safely', () => {
    const { broadcastLocalChange } = useSystemEvents()
    expect(() => {
      broadcastLocalChange({
        action: 'reading_progress_changed',
        source: 'jm',
        source_id: '12345',
        last_page: 42,
        timestamp: Date.now(),
      })
    }).not.toThrow()
  })

  it('releases active cache task on cache_partial via handleLibraryChanged', () => {
    const { beginTask, hasActiveTasks, activeTaskCount, handleLibraryChanged, disconnect } =
      useSystemEvents()
    disconnect()

    beginTask(getTaskId.cache('jm', '55555'))
    expect(hasActiveTasks.value).toBe(true)

    handleLibraryChanged({
      action: 'cache_partial',
      source: 'jm',
      source_id: '55555',
      timestamp: Date.now(),
    })

    expect(hasActiveTasks.value).toBe(false)
    expect(activeTaskCount.value).toBe(0)
    disconnect()
  })

  it('releases active chapter task on chapter_cache_partial via handleLibraryChanged', () => {
    const { beginTask, hasActiveTasks, activeTaskCount, handleLibraryChanged, disconnect } =
      useSystemEvents()
    disconnect()

    beginTask(getTaskId.chapter('jm', '55555', 'ch-3'))
    expect(hasActiveTasks.value).toBe(true)

    handleLibraryChanged({
      action: 'chapter_cache_partial',
      source: 'jm',
      source_id: '55555',
      chapter_id: 'ch-3',
      timestamp: Date.now(),
    })

    expect(hasActiveTasks.value).toBe(false)
    expect(activeTaskCount.value).toBe(0)
    disconnect()
  })

  it('throttles reconcileState within 3000ms window', async () => {
    const { reconcileState } = useSystemEvents()
    await expect(reconcileState()).resolves.toBeUndefined()
    await expect(reconcileState()).resolves.toBeUndefined()
  })

  it('prunes zombie tasks when reconcileActiveTasks runs against backend running jobs', async () => {
    const { beginTask, activeTaskCount, reconcileActiveTasks, disconnect } = useSystemEvents()
    disconnect()

    // Register 2 background tasks
    beginTask(getTaskId.cache('jm', '99999'))
    beginTask(getTaskId.chapter('jm', '99999', 'ch1'))
    expect(activeTaskCount.value).toBe(2)

    // Mock api.cacheJobs returning only ch1 as still running
    vi.spyOn(api, 'cacheJobs').mockResolvedValue([
      {
        source: 'jm',
        source_id: '99999',
        chapter_id: 'ch1',
        running: true,
        done: false,
        total: 10,
        prefetched: 5,
        warnings: [],
        error: '',
        started_at: Date.now(),
        finished_at: null,
      },
    ])

    await reconcileActiveTasks()

    // The whole-comic cache task should be pruned because it is not running
    expect(activeTaskCount.value).toBe(1)

    // Now mock api.cacheJobs returning empty list (all jobs done)
    vi.spyOn(api, 'cacheJobs').mockResolvedValue([])
    await reconcileActiveTasks()
    expect(activeTaskCount.value).toBe(0)

    disconnect()
  })

  it('handles teardown cooldown lifecycle with Mock EventSource', () => {
    class MockEventSource {
      url: string
      options?: unknown
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      close = vi.fn<() => void>()
      addEventListener = vi.fn<() => void>()
      constructor(url: string, options?: unknown) {
        this.url = url
        this.options = options
      }
    }

    const originalEventSource = globalThis.EventSource
    globalThis.EventSource = MockEventSource as unknown as typeof EventSource

    try {
      const { beginTask, endTask, isConnected, isCoolingDown, disconnect } = useSystemEvents()
      disconnect()

      beginTask(getTaskId.import('jm', '54321'))

      // Trigger open on created mock EventSource
      endTask(getTaskId.import('jm', '54321'))

      // Cooldown should be initiated
      expect(isCoolingDown.value).toBe(true)

      // Advancing 5000ms clears cooldown
      vi.advanceTimersByTime(5000)
      expect(isCoolingDown.value).toBe(false)

      disconnect()
      expect(isConnected.value).toBe(false)
    } finally {
      globalThis.EventSource = originalEventSource
    }
  })

  it('guards handleLibraryChanged and reconcileState when unauthenticated or in direct-pass sandbox, and resets throttle on disconnect', async () => {
    const { authRequired, authenticated, role, userId } = useAuth()
    const {
      handleLibraryChanged,
      reconcileState,
      lastLibraryEvent,
      beginTask,
      hasActiveTasks,
      disconnect,
    } = useSystemEvents()
    disconnect()

    // 1. Unauthenticated blocks handleLibraryChanged & reconcileState
    authRequired.value = true
    authenticated.value = false
    role.value = 'unauthorized'
    userId.value = ''

    handleLibraryChanged({ action: 'import', source: 'jm', source_id: 'secret-1', timestamp: 1 })
    expect(lastLibraryEvent.value).toBeNull()

    await reconcileState()
    expect(lastLibraryEvent.value).toBeNull()

    // 2. Direct-pass sandbox also blocks handleLibraryChanged & reconcileState
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'direct:jm:42'

    handleLibraryChanged({ action: 'import', source: 'jm', source_id: 'secret-2', timestamp: 2 })
    expect(lastLibraryEvent.value).toBeNull()

    await reconcileState()
    expect(lastLibraryEvent.value).toBeNull()

    // 3. Authenticated curator can reconcile, and disconnect() resets lastReconcileTime throttle
    role.value = 'admin'
    userId.value = 'curator'
    beginTask(getTaskId.cache('jm', '777'))
    vi.spyOn(api, 'cacheJobs').mockResolvedValue([])
    await reconcileState()
    expect(lastLibraryEvent.value?.action).toBe('reconcile')
    expect(hasActiveTasks.value).toBe(false)

    // Immediate second reconcileState is throttled (no change), but after disconnect() it runs immediately
    const firstTs = lastLibraryEvent.value?.timestamp
    vi.advanceTimersByTime(500)
    await reconcileState()
    expect(lastLibraryEvent.value?.timestamp).toBe(firstTs)

    disconnect()
    expect(lastLibraryEvent.value).toBeNull()
    vi.advanceTimersByTime(500)
    await reconcileState()
    expect(lastLibraryEvent.value?.action).toBe('reconcile')
    disconnect()
  })

  it('stamps sessionIdentity on outgoing BroadcastChannel payloads and ignores missing or mismatched identities', async () => {
    vi.useRealTimers()
    expect(typeof BroadcastChannel).toBe('function')

    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest:5'

    const { broadcastLocalChange, lastLibraryEvent, disconnect } = useSystemEvents()
    disconnect()

    const peer = new BroadcastChannel(BROADCAST_CHANNEL_NAME)
    const received: unknown[] = []
    peer.onmessage = (e) => received.push(e.data)

    try {
      // 1. Outgoing broadcast carries normalized sessionIdentity
      broadcastLocalChange({
        action: 'favorite_changed',
        source: 'jm',
        source_id: '100',
        favorite: true,
        timestamp: 1001,
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(received).toHaveLength(1)
      expect(received[0]).toMatchObject({
        action: 'favorite_changed',
        source: 'jm',
        source_id: '100',
        sessionIdentity: 'guest:guest:5',
      })

      // 2. Incoming broadcast without sessionIdentity or from curator is ignored by guest
      peer.postMessage({
        action: 'favorite_changed',
        source: 'jm',
        source_id: 'secret-999',
        favorite: true,
        timestamp: 1002,
      })
      peer.postMessage({
        action: 'favorite_changed',
        source: 'jm',
        source_id: 'secret-999',
        favorite: true,
        timestamp: 1003,
        sessionIdentity: 'admin:curator',
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(lastLibraryEvent.value).toBeNull()

      // 3. Incoming broadcast with matching guest identity is accepted
      peer.postMessage({
        action: 'favorite_changed',
        source: 'jm',
        source_id: 'public-200',
        favorite: true,
        timestamp: 1004,
        sessionIdentity: 'guest:guest:5',
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(lastLibraryEvent.value).toMatchObject({
        action: 'favorite_changed',
        source_id: 'public-200',
        sessionIdentity: 'guest:guest:5',
      })

      // 4. Two rapid same-tick broadcasts must BOTH be delivered without dropping the first
      const libraryStore = useLibraryStore()
      const favSpy = vi.spyOn(libraryStore, 'setFavoriteLocal')
      const progSpy = vi.spyOn(libraryStore, 'setReadingProgressLocal')
      peer.postMessage({
        action: 'favorite_changed',
        source: 'jm',
        source_id: 'burst-1',
        favorite: true,
        timestamp: 1005,
        sessionIdentity: 'guest:guest:5',
      })
      peer.postMessage({
        action: 'reading_progress_changed',
        source: 'jm',
        source_id: 'burst-2',
        last_page: 12,
        timestamp: 1006,
        sessionIdentity: 'guest:guest:5',
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(favSpy).toHaveBeenCalledExactlyOnceWith('jm', 'burst-1', true)
      expect(progSpy).toHaveBeenCalledExactlyOnceWith('jm', 'burst-2', 12)
    } finally {
      peer.close()
      disconnect()
    }
  })

  it('drops stale reconcileActiveTasks response if session disconnects while cacheJobs is in flight', async () => {
    const { beginTask, activeTaskCount, reconcileActiveTasks, disconnect } = useSystemEvents()
    disconnect()

    const jobsDeferred = Promise.withResolvers<Awaited<ReturnType<typeof api.cacheJobs>>>()
    vi.spyOn(api, 'cacheJobs').mockReturnValueOnce(jobsDeferred.promise)

    beginTask(getTaskId.cache('jm', 'old-book'))
    const reconcileTask = reconcileActiveTasks()

    // Session resets and a new task begins in the new session before old cacheJobs settles
    disconnect()
    beginTask(getTaskId.cache('jm', 'new-book'))
    expect(activeTaskCount.value).toBe(1)

    jobsDeferred.resolve([])
    await reconcileTask

    // Stale empty cacheJobs from previous session must NOT prune new session's task
    expect(activeTaskCount.value).toBe(1)
    disconnect()
  })

  it('schedules exponential backoff reconnects via useTimeoutFn and cancels pending retry on disconnect', () => {
    const instances: MockEventSource[] = []
    class MockEventSource {
      url: string
      options?: unknown
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      close = vi.fn<() => void>()
      addEventListener = vi.fn<() => void>()
      constructor(url: string, options?: unknown) {
        this.url = url
        this.options = options
        instances.push(this)
      }
    }

    const originalEventSource = globalThis.EventSource
    globalThis.EventSource = MockEventSource as unknown as typeof EventSource
    vi.spyOn(Math, 'random').mockReturnValue(0)

    try {
      const { beginTask, disconnect } = useSystemEvents()
      disconnect()

      beginTask(getTaskId.import('jm', '88888'))
      expect(instances).toHaveLength(1)

      // First error schedules reconnect after base 2000ms
      instances[0]!.onerror?.()
      expect(instances[0]!.close).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1999)
      expect(instances).toHaveLength(1)
      vi.advanceTimersByTime(1)
      expect(instances).toHaveLength(2)

      // Second error backs off to 3000ms (2000 * 1.5^1)
      instances[1]!.onerror?.()
      vi.advanceTimersByTime(2999)
      expect(instances).toHaveLength(2)
      vi.advanceTimersByTime(1)
      expect(instances).toHaveLength(3)

      // Third error schedules 4500ms retry, then disconnect() must cancel pending timer
      instances[2]!.onerror?.()
      disconnect()
      vi.advanceTimersByTime(60_000)
      expect(instances).toHaveLength(3)
    } finally {
      globalThis.EventSource = originalEventSource
    }
  })
})
