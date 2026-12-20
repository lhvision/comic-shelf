import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { AuthStatus } from '@/types'

vi.mock('@/views/LibraryView.vue', () => ({ default: { template: '<div>Library</div>' } }))
vi.mock('@/views/ComicDetailView.vue', () => ({ default: { template: '<div>Detail</div>' } }))
vi.mock('@/views/DiscoveryView.vue', () => ({ default: { template: '<div>Discovery</div>' } }))
vi.mock('@/views/CreateComicView.vue', () => ({ default: { template: '<div>Create</div>' } }))
vi.mock('@/views/ReaderView.vue', () => ({ default: { template: '<div>Reader</div>' } }))
vi.mock('@/views/ChapterView.vue', () => ({ default: { template: '<div>Chapter</div>' } }))

const DEFAULT_STATUS: AuthStatus = {
  auth_required: false,
  authenticated: true,
  can_write: true,
  role: 'admin',
}

describe('router auth-ready gate and navigation failure handling', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  it('awaits auth readiness before enforcing direct-pass route clamp', async () => {
    vi.resetModules()
    const { api } = await import('@/api/client')
    const deferred = Promise.withResolvers<AuthStatus>()
    const statusSpy = vi.spyOn(api, 'authStatus').mockReturnValue(deferred.promise)
    const { default: router } = await import('@/router/index')

    const nav = router.push('/discovery')
    await vi.waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(1))
    expect(router.currentRoute.value.fullPath).not.toBe('/discovery')

    deferred.resolve({
      auth_required: false,
      authenticated: true,
      can_write: false,
      role: 'guest',
      user_id: 'direct:jm:42',
      username: '临时读者',
    })
    await nav
    expect(router.currentRoute.value.fullPath).toBe('/comic/jm/42')
  })

  it('ignores cancelled/duplicated navigation in afterEach without clobbering title', async () => {
    vi.resetModules()
    const { api } = await import('@/api/client')
    vi.spyOn(api, 'authStatus').mockResolvedValue(DEFAULT_STATUS)
    const { default: router } = await import('@/router/index')

    await router.push('/')
    await router.isReady()
    document.title = 'KEEP-TITLE'

    await router.push('/')
    expect(document.title).toBe('KEEP-TITLE')
  })

  it('handles malformed direct-pass identity with logout failure without redirect loop', async () => {
    vi.resetModules()
    const { api } = await import('@/api/client')
    vi.spyOn(api, 'authStatus').mockResolvedValue({
      auth_required: false,
      authenticated: true,
      can_write: false,
      role: 'guest',
      user_id: 'direct:',
    })
    const logoutSpy = vi.spyOn(api, 'logout').mockRejectedValue(new Error('network down'))
    const { default: router } = await import('@/router/index')

    await router.push('/discovery')
    expect(logoutSpy).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.fullPath).toBe('/')
  })

  it('does not call window.scrollTo before redirecting a direct-pass guest away from another comic reader', async () => {
    vi.resetModules()
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const { api } = await import('@/api/client')
    vi.spyOn(api, 'authStatus').mockResolvedValue({
      auth_required: false,
      authenticated: true,
      can_write: false,
      role: 'guest',
      user_id: 'direct:jm:42',
      username: '临时读者',
    })
    const { default: router } = await import('@/router/index')

    await router.push('/comic/jm/42')
    await router.isReady()
    scrollSpy.mockClear()

    await router.push('/comic/jm/999/read/1')
    expect(router.currentRoute.value.fullPath).toBe('/comic/jm/42')
    expect(scrollSpy).not.toHaveBeenCalledWith({ top: 0, behavior: 'instant' })
  })
})
