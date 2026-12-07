import { describe, it, expect, beforeEach, afterEach, vi } from 'vite-plus/test'
import { ref } from 'vue'
import { createMemoryHistory, createRouter, routerKey } from 'vue-router'
import { useReaderCompletion } from '@/composables/useReaderCompletion'
import { useAuth } from '@/composables/useAuth'
import { useLibraryStore } from '@/stores/library'
import { withSetup, flushAsync } from './testUtils'

describe('useReaderCompletion', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    const { authRequired, authenticated, role, userId, checking } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    checking.value = false
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function createTestRouter() {
    return createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'library', component: { template: '<div />' } },
        {
          path: '/comic/:source/:sourceId',
          name: 'comic-detail',
          component: { template: '<div />' },
        },
      ],
    })
  }

  it('guards libraryStore.load while auth checking is active and skips direct-pass after check', async () => {
    const { authRequired, authenticated, role, userId, checking } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    checking.value = true

    const router = createTestRouter()
    const shouldPrepare = ref(true)
    let loadSpy!: ReturnType<typeof vi.spyOn>

    const [, app] = withSetup(
      () => {
        const store = useLibraryStore()
        loadSpy = vi.spyOn(store, 'load').mockResolvedValue()
        return useReaderCompletion({
          source: ref('jm'),
          sourceId: ref('123'),
          detail: ref(null),
          total: ref(0),
          lastRead: ref(1),
          shouldPrepare,
        })
      },
      { providers: [[routerKey, router]] },
    )

    // Still checking auth -> must not hit /api/library
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadSpy).not.toHaveBeenCalled()

    // Auth check resolves as direct-pass -> still must never call libraryStore.load()
    role.value = 'guest'
    userId.value = 'direct:jm:123'
    checking.value = false
    await flushAsync()
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadSpy).not.toHaveBeenCalled()

    app.unmount()
  })

  it('defers library prefetch by 2500ms when shouldPrepare is false and loads immediately when prepared', async () => {
    const { checking } = useAuth()
    checking.value = true

    const router = createTestRouter()
    const shouldPrepare = ref(false)
    let loadSpy!: ReturnType<typeof vi.spyOn>

    const [, app] = withSetup(
      () => {
        const store = useLibraryStore()
        loadSpy = vi.spyOn(store, 'load').mockResolvedValue()
        return useReaderCompletion({
          source: ref('jm'),
          sourceId: ref('456'),
          detail: ref(null),
          total: ref(20),
          lastRead: ref(1),
          shouldPrepare,
        })
      },
      { providers: [[routerKey, router]] },
    )

    // Auth resolves for normal curator while on page 1 (shouldPrepare = false)
    checking.value = false
    await flushAsync()
    expect(loadSpy).not.toHaveBeenCalled()

    // Before 2500ms idle delay elapses, flipping shouldPrepare = true triggers immediate load
    await vi.advanceTimersByTimeAsync(1000)
    expect(loadSpy).not.toHaveBeenCalled()

    shouldPrepare.value = true
    await flushAsync()
    expect(loadSpy).toHaveBeenCalledTimes(1)

    app.unmount()
  })
})
