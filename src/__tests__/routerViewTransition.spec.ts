import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { RouteLocationNormalized } from 'vue-router'

vi.mock('@/views/LibraryView.vue', () => ({ default: { template: '<div>Library</div>' } }))
vi.mock('@/views/ComicDetailView.vue', () => ({ default: { template: '<div>Detail</div>' } }))
vi.mock('@/views/DiscoveryView.vue', () => ({ default: { template: '<div>Discovery</div>' } }))
vi.mock('@/views/CreateComicView.vue', () => ({ default: { template: '<div>Create</div>' } }))
vi.mock('@/views/ReaderView.vue', () => ({ default: { template: '<div>Reader</div>' } }))
vi.mock('@/views/ChapterView.vue', () => ({ default: { template: '<div>Chapter</div>' } }))

describe('router View Transition guard timeout', () => {
  const originalStartViewTransitionDesc = Object.getOwnPropertyDescriptor(
    document,
    'startViewTransition',
  )
  const originalMatchMediaDesc = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  const originalScrollToDesc = Object.getOwnPropertyDescriptor(window, 'scrollTo')

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn<() => { matches: boolean }>().mockReturnValue({ matches: false }),
    })
    Object.defineProperty(window, 'scrollTo', {
      configurable: true,
      value: vi.fn<() => void>(),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalStartViewTransitionDesc) {
      Object.defineProperty(document, 'startViewTransition', originalStartViewTransitionDesc)
    } else {
      Reflect.deleteProperty(document, 'startViewTransition')
    }
    if (originalMatchMediaDesc) {
      Object.defineProperty(window, 'matchMedia', originalMatchMediaDesc)
    }
    if (originalScrollToDesc) {
      Object.defineProperty(window, 'scrollTo', originalScrollToDesc)
    }
    vi.restoreAllMocks()
  })

  it('ignores late performUpdate after 350ms guard timeout without leaking scroll state or stalling 200ms', async () => {
    const { default: router } = await import('@/router/index')
    await router.push('/')
    await router.isReady()

    let capturedUpdate: (() => Promise<void>) | undefined
    const startVtMock = vi
      .fn<(arg: { update?: () => Promise<void> }) => ViewTransition>()
      .mockImplementation((arg: { update?: () => Promise<void> }) => {
        capturedUpdate = arg.update
        return {
          ready: Promise.resolve(),
          updateCallbackDone: new Promise(() => {}),
          finished: new Promise(() => {}),
          skipTransition: () => {},
          types: new Set<string>(),
        } as unknown as ViewTransition
      })
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startVtMock,
    })

    const navPromise = router.push('/comic/jm/12345')
    // 触发 350ms 护栏超时放行导航（模拟 iPadOS / 主线程繁忙导致的快照阻塞）
    await vi.advanceTimersByTimeAsync(360)
    await navPromise

    expect(router.currentRoute.value.fullPath).toBe('/comic/jm/12345')
    expect(capturedUpdate).toBeTypeOf('function')

    const scrollSpy = vi.mocked(window.scrollTo)
    scrollSpy.mockClear()

    // 超时放行之后浏览器才姗姗来迟调用 performUpdate：应立即短路返回（不强制滚顶、不等 200ms）
    let settled = false
    const latePromise = capturedUpdate!().then(() => {
      settled = true
    })
    await Promise.resolve()
    await latePromise
    expect(settled).toBe(true)
    expect(scrollSpy).not.toHaveBeenCalled()

    // 验证后续导航未受到泄漏的 hasPreScrolled 污染
    const scrollBehavior = router.options.scrollBehavior!
    const toLoc = router.resolve('/discovery') as unknown as RouteLocationNormalized
    const fromLoc = router.resolve('/comic/jm/12345') as unknown as RouteLocationNormalized
    const nextScroll = scrollBehavior(toLoc, fromLoc, null)
    expect(nextScroll).toEqual({ top: 0 })
  })

  it('ignores stale transition update callbacks after a newer navigation supersedes it', async () => {
    localStorage.clear()
    window.history.replaceState({}, '', '/')
    vi.resetModules()
    const { api } = await import('@/api/client')
    vi.spyOn(api, 'authStatus').mockResolvedValue({
      auth_required: false,
      authenticated: true,
      can_write: true,
      role: 'admin',
    })
    const { default: router } = await import('@/router/index')
    await router.push('/')
    await router.isReady()

    const updateCallbacks: Array<() => Promise<void>> = []
    const startVtMock = vi
      .fn<(arg: { update?: () => Promise<void> }) => ViewTransition>()
      .mockImplementation((arg: { update?: () => Promise<void> }) => {
        updateCallbacks.push(arg.update!)
        return {
          ready: Promise.resolve(),
          updateCallbackDone: new Promise(() => {}),
          finished: new Promise(() => {}),
          skipTransition: () => {},
          types: new Set<string>(),
        } as unknown as ViewTransition
      })
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startVtMock,
    })

    const firstNav = router.push('/comic/jm/11111').catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(updateCallbacks).toHaveLength(1)

    const secondNav = router.push('/comic/jm/22222')
    await vi.advanceTimersByTimeAsync(0)
    expect(updateCallbacks).toHaveLength(2)

    // 放行第二次导航（350ms 护栏超时），使新路由提交完成
    await vi.advanceTimersByTimeAsync(360)
    await secondNav
    await firstNav
    expect(router.currentRoute.value.fullPath).toBe('/comic/jm/22222')

    const scrollSpy = vi.mocked(window.scrollTo)
    scrollSpy.mockClear()

    // 第一次导航迟到的 update 回调必须因导航令牌失配而立即退出，不污染滚动标记与提交槽
    await updateCallbacks[0]!()
    expect(scrollSpy).not.toHaveBeenCalled()

    const scrollBehavior = router.options.scrollBehavior!
    const toLoc = router.resolve('/discovery') as unknown as RouteLocationNormalized
    const fromLoc = router.resolve('/comic/jm/22222') as unknown as RouteLocationNormalized
    expect(scrollBehavior(toLoc, fromLoc, null)).toEqual({ top: 0 })
  })

  it('intercepts cold-start navigation to queryless / for active reading session, but leaves in-app and query navigation untouched', async () => {
    localStorage.clear()
    vi.resetModules()
    const { useReadingSession } = await import('@/composables/useReadingSession')
    useReadingSession().clearSession()
    useReadingSession().recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 10,
      totalPages: 30,
    })

    const { default: coldRouter } = await import('@/router/index')
    await coldRouter.push('/')
    await coldRouter.isReady()
    expect(coldRouter.currentRoute.value.fullPath).toBe('/comic/jm/12345/read/10')

    // In-app navigation back to / must NOT be hijacked even if session is still active
    await coldRouter.push('/discovery')
    await coldRouter.push('/')
    expect(coldRouter.currentRoute.value.fullPath).toBe('/')

    // Cold start with explicit query parameters must NOT be hijacked
    vi.resetModules()
    const { useReadingSession: useFreshSession } = await import('@/composables/useReadingSession')
    useFreshSession().clearSession()
    const { default: queryColdRouter } = await import('@/router/index')
    await queryColdRouter.push('/?source=jm')
    await queryColdRouter.isReady()
    expect(queryColdRouter.currentRoute.value.fullPath).toBe('/?source=jm')

    localStorage.clear()
  })
})
