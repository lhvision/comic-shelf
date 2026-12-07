import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import {
  useAuth,
  setSessionPendingToken,
  getStoredAuthProfile,
  setStoredAuthProfile,
} from '@/composables/useAuth'
import { useGuestPasses } from '@/composables/useGuestPasses'
import { useImageSearch } from '@/composables/useImageSearch'
import { useShelfState } from '@/composables/useShelfState'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useLibraryStore } from '@/stores/library'
import {
  api,
  ApiError,
  getStoredToken,
  memoizedDetail,
  notifyUnauthorized,
  onUnauthorized,
  setStoredToken,
} from '@/api/client'

describe('useAuth', () => {
  beforeEach(() => {
    setStoredToken('')
    setSessionPendingToken('')
    setStoredAuthProfile(null)
    useAuth().resetAuthFormState()
    vi.restoreAllMocks()
  })

  it('checks auth status when auth is disabled', async () => {
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: false,
      authenticated: true,
      can_write: true,
      role: 'admin',
    })

    const { authRequired, authenticated, canWrite, isGuest, checkStatus } = useAuth()
    await checkStatus()

    expect(authRequired.value).toBe(false)
    expect(authenticated.value).toBe(true)
    expect(canWrite.value).toBe(true)
    expect(isGuest.value).toBe(false)
  })

  it('persists and restores auth profile across offline sessions', async () => {
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: false,
      authenticated: true,
      can_write: true,
      role: 'admin',
      user_id: 'curator',
      username: '馆长',
    })

    const { checkStatus, userId, role } = useAuth()
    await checkStatus()

    expect(userId.value).toBe('curator')
    expect(role.value).toBe('admin')

    const saved = getStoredAuthProfile()
    expect(saved?.userId).toBe('curator')
    expect(saved?.role).toBe('admin')
  })

  it('updates auth state when auth is required and not authenticated', async () => {
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })

    const { authRequired, authenticated, canWrite, isGuest, checkStatus } = useAuth()
    await checkStatus()

    expect(authRequired.value).toBe(true)
    expect(authenticated.value).toBe(false)
    expect(canWrite.value).toBe(false)
    expect(isGuest.value).toBe(false)
  })

  it('handles login flow as curator', async () => {
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'curator-pass-123',
      role: 'admin',
    })

    const { authenticated, canWrite, isGuest, login } = useAuth()
    const success = await login('curator-pass-123')

    expect(success).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(canWrite.value).toBe(true)
    expect(isGuest.value).toBe(false)
    expect(getStoredToken()).toBe('curator-pass-123')
  })

  it('handles login flow as guest', async () => {
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'guest-pass-456',
      role: 'guest',
    })

    const { authenticated, canWrite, isGuest, login } = useAuth()
    const success = await login('guest-pass-456')

    expect(success).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(canWrite.value).toBe(false)
    expect(isGuest.value).toBe(true)
    expect(getStoredToken()).toBe('guest-pass-456')
  })

  it('handles logout flow and clears stored token', async () => {
    setStoredToken('test-pass-123')
    vi.spyOn(api, 'logout').mockResolvedValueOnce({ ok: true })

    const { authenticated, canWrite, logout } = useAuth()
    await logout()

    expect(authenticated.value).toBe(false)
    expect(canWrite.value).toBe(false)
    expect(getStoredToken()).toBe('')
    const saved = getStoredAuthProfile()
    expect(saved?.authenticated).toBe(false)
    expect(saved?.role).toBe('unauthorized')
  })

  it('restores curator privileges when status returns guest but valid curator token exists', async () => {
    setStoredToken('curator-secret-777')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: true,
      can_write: false,
      role: 'guest',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'curator-secret-777',
      role: 'admin',
    })

    const { authenticated, canWrite, isGuest, role, checkStatus } = useAuth()
    await checkStatus()

    expect(authenticated.value).toBe(true)
    expect(canWrite.value).toBe(true)
    expect(isGuest.value).toBe(false)
    expect(role.value).toBe('admin')
    expect(getStoredToken()).toBe('curator-secret-777')
  })

  it('preserves stored token on transient network failure during checkStatus', async () => {
    setStoredToken('curator-secret-888')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new TypeError('Failed to fetch (offline)'))

    const { checkStatus } = useAuth()
    await checkStatus()

    // Token must NOT be wiped on network errors
    expect(getStoredToken()).toBe('curator-secret-888')
  })

  it('clears stored token when server rejects credentials with ApiError 401', async () => {
    setStoredToken('invalid-secret-999')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new ApiError(401, '通行口令错误，请重试'))

    const { checkStatus } = useAuth()
    await checkStatus()

    expect(getStoredToken()).toBe('')
  })

  it('preserves stored token on gateway/server error with ApiError 502', async () => {
    setStoredToken('valid-secret-999')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new ApiError(502, 'Bad Gateway'))

    const { checkStatus } = useAuth()
    await checkStatus()

    expect(getStoredToken()).toBe('valid-secret-999')
  })

  it('automatically logs in when ?token=... is present in URL search', async () => {
    const origLocation = window.location
    const mockLocation = new URL('http://localhost:5173/?token=share-token-123')
    Object.defineProperty(window, 'location', {
      value: mockLocation,
      writable: true,
      configurable: true,
    })

    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'share-token-123',
      role: 'guest',
      username: 'AliceFriend',
      user_id: 'guest:5',
    })

    const { authenticated, isGuest, username, userId, checkStatus } = useAuth()
    const ok = await checkStatus()

    expect(ok).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(isGuest.value).toBe(true)
    expect(username.value).toBe('AliceFriend')
    expect(userId.value).toBe('guest:5')
    expect(getStoredToken()).toBe('share-token-123')

    Object.defineProperty(window, 'location', {
      value: origLocation,
      writable: true,
      configurable: true,
    })
  })

  it('automatically logs in when direct link without trailing slash is present', async () => {
    const origLocation = window.location
    const mockLocation = new URL('http://localhost:5173?token=clean-share-token-456')
    Object.defineProperty(window, 'location', {
      value: mockLocation,
      writable: true,
      configurable: true,
    })

    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'clean-share-token-456',
      role: 'guest',
      username: 'CleanUrlUser',
      user_id: 'guest:6',
    })

    const { authenticated, isGuest, username, checkStatus } = useAuth()
    const ok = await checkStatus()

    expect(ok).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(isGuest.value).toBe(true)
    expect(username.value).toBe('CleanUrlUser')
    expect(getStoredToken()).toBe('clean-share-token-456')

    Object.defineProperty(window, 'location', {
      value: origLocation,
      writable: true,
      configurable: true,
    })
  })

  it('handles requires_claim state and executes claimPass', async () => {
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: false,
      token: 'unclaimed-token-777',
      role: 'guest',
      username: 'InitialGuest',
      is_claimed: false,
      requires_claim: true,
    })

    const { requiresClaim, pendingToken, username, login, claimPass, authenticated } = useAuth()
    const loginRes = await login('unclaimed-token-777')

    expect(loginRes).toBe(false)
    expect(requiresClaim.value).toBe(true)
    expect(pendingToken.value).toBe('unclaimed-token-777')
    expect(username.value).toBe('InitialGuest')

    vi.spyOn(api, 'claimPass').mockResolvedValueOnce({
      ok: true,
      token: 'unclaimed-token-777',
      role: 'guest',
      username: 'CustomNick',
      user_id: 'guest:10',
      is_claimed: true,
    })

    const claimRes = await claimPass('2026', 'CustomNick')
    expect(claimRes).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(requiresClaim.value).toBe(false)
    expect(username.value).toBe('CustomNick')
  })

  it('handles requires_pin state when claimed pass is opened on new device', async () => {
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: false,
      token: 'claimed-token-888',
      role: 'guest',
      username: 'ClaimedGuest',
      is_claimed: true,
      requires_pin: true,
    })

    const { requiresPin, pendingToken, username, login, authenticated } = useAuth()
    const loginAttempt1 = await login('claimed-token-888')

    expect(loginAttempt1).toBe(false)
    expect(requiresPin.value).toBe(true)
    expect(pendingToken.value).toBe('claimed-token-888')
    expect(username.value).toBe('ClaimedGuest')

    // Second attempt with PIN
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'claimed-token-888',
      role: 'guest',
      username: 'ClaimedGuest',
      user_id: 'guest:11',
      device_token: 'dev-token-999',
      is_claimed: true,
    })

    const loginAttempt2 = await login('claimed-token-888', '2026')
    expect(loginAttempt2).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(requiresPin.value).toBe(false)
  })

  it('handles 401 onUnauthorized by prompting for PIN if evicted pass has PIN', async () => {
    setStoredToken('evicted-token-111')
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: false,
      token: 'evicted-token-111',
      role: 'guest',
      username: 'EvictedUser',
      is_claimed: true,
      requires_pin: true,
    })

    const { requiresPin, pendingToken, username, authenticated } = useAuth()
    notifyUnauthorized()

    await flushPromises()

    expect(authenticated.value).toBe(false)
    expect(requiresPin.value).toBe(true)
    expect(pendingToken.value).toBe('evicted-token-111')
    expect(username.value).toBe('EvictedUser')
  })

  it('recovers pendingToken from sessionStorage on reload when awaiting PIN', async () => {
    setSessionPendingToken('session-token-333')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: false,
      token: 'session-token-333',
      role: 'guest',
      username: 'SessionUser',
      is_claimed: true,
      requires_pin: true,
    })

    const { requiresPin, pendingToken, username, checkStatus } = useAuth()
    await checkStatus()

    expect(requiresPin.value).toBe(true)
    expect(pendingToken.value).toBe('session-token-333')
    expect(username.value).toBe('SessionUser')
  })

  it('clears stale sessionStorage pendingToken when ?token= URL auto-login succeeds', async () => {
    setSessionPendingToken('stale-pending-token')
    window.history.replaceState({}, '', '/?token=fresh-valid-token')

    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'fresh-valid-token',
      role: 'guest',
      username: 'GuestReader',
      user_id: 'u-guest',
    })

    const { checkStatus, authenticated, username } = useAuth()
    const ok = await checkStatus()

    expect(ok).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(username.value).toBe('GuestReader')
    expect(window.sessionStorage.getItem('comic-shelf:pending-token')).toBeNull()
  })

  it('clears memoizedDetail cache and notifies unauthorized listeners on logout', async () => {
    setStoredToken('curator-secret-123')
    vi.spyOn(api, 'logout').mockResolvedValueOnce({ ok: true })

    memoizedDetail.cache.set(
      'jm/private-1',
      Promise.resolve({
        meta: {
          source: 'jm',
          source_id: 'private-1',
          display_id: 'JMprivate-1',
          title: 'Private Comic',
          authors: [],
          works: [],
          actors: [],
          tags: [],
          description: '',
          uploader: '',
          page_count: 1,
          cover_count: 1,
          cover_indices: [],
          pages: [],
          chapters: [],
          views: '0',
          likes: '0',
          comment_count: 0,
          favorite: false,
          hidden_from_guest: true,
          source_url: '',
          published_at: '',
          updated_at: '',
          imported_at: '',
          last_checked_at: '',
          raw: {},
        },
        cached_pages: 0,
        cache_complete: false,
        cover_paths: [],
      }),
    )
    expect(memoizedDetail.cache.has('jm/private-1')).toBe(true)

    const unauthSpy = vi.fn<() => void>()
    const unsubscribe = onUnauthorized(unauthSpy)
    try {
      const { logout } = useAuth()
      await logout()
      expect(memoizedDetail.cache.has('jm/private-1')).toBe(false)
      expect(unauthSpy).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('resets all sensitive singletons on in-tab identity switch from curator to direct-pass', async () => {
    setActivePinia(createPinia())
    const libraryStore = useLibraryStore()
    const guestPasses = useGuestPasses()
    const imageSearch = useImageSearch()
    const shelfState = useShelfState()
    const systemEvents = useSystemEvents()
    const { login } = useAuth()

    // 1. Authenticate as curator and populate sensitive singleton caches
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'curator-secret',
      role: 'admin',
      username: '馆长',
      user_id: 'curator',
    })
    vi.spyOn(api, 'library').mockResolvedValue({
      items: [],
      page: 1,
      page_size: 24,
      total: 0,
      has_more: false,
    })
    vi.spyOn(api, 'libraryFacets').mockResolvedValue({
      stats: { total_books: 0, total_pages: 0, cached_pages: 0 },
      top_tags: [],
    })
    vi.spyOn(api, 'cacheJobs').mockResolvedValue([])

    await login('curator-secret')
    libraryStore.facets = {
      stats: { total_books: 99, total_pages: 990, cached_pages: 500 },
      top_tags: [['私藏标签', 12]],
    }
    libraryStore.liveCache = { 'jm/secret': { running: true, cached: 5, total: 10 } }
    libraryStore.total = 99
    guestPasses.passes.value = [
      {
        id: 1,
        token: 'SECRET-GUEST-TOKEN',
        username: '访客A',
        is_active: true,
        is_expired: false,
        max_devices: 2,
        device_count: 1,
        activation_status: 'active',
        created_at: 1700000000,
        updated_at: 1700000000,
        expires_at: 1800000000,
        devices: [],
      },
    ]
    guestPasses.modalVisible.value = true
    imageSearch.searchResults.value = [
      { source: 'jm', source_id: 'secret', page_index: 1, is_cover: false, score: 0.99 },
    ]
    shelfState.search.value = '私密关键词'
    shelfState.activeTags.value = ['私藏标签']
    systemEvents.lastLibraryEvent.value = { action: 'import', source: 'jm', source_id: 'secret' }

    // 2. Switch identity in-place to single-book direct-pass (no logout in between)
    const loadSpy = vi.spyOn(libraryStore, 'load')
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'direct-temp-token',
      role: 'guest',
      username: '临时直达',
      user_id: 'direct:jm:42',
    })
    await login('direct-temp-token')
    await flushPromises()

    expect(libraryStore.items).toEqual([])
    expect(libraryStore.facets).toBeNull()
    expect(libraryStore.liveCache).toEqual({})
    expect(libraryStore.total).toBe(0)
    expect(guestPasses.passes.value).toEqual([])
    expect(guestPasses.modalVisible.value).toBe(false)
    expect(imageSearch.searchResults.value).toBeNull()
    expect(shelfState.search.value).toBe('')
    expect(shelfState.activeTags.value).toEqual([])
    expect(systemEvents.lastLibraryEvent.value).toBeNull()
    expect(loadSpy).not.toHaveBeenCalled()
  })

  it('clears stale userId and username on 401 unauthorized fallback', async () => {
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'curator-token',
      role: 'admin',
      username: '馆长',
      user_id: 'curator',
    })

    const { login, authenticated, role, username, userId } = useAuth()
    await login('curator-token')
    expect(userId.value).toBe('curator')
    expect(username.value).toBe('馆长')

    setStoredToken('')
    notifyUnauthorized()
    await flushPromises()

    expect(authenticated.value).toBe(false)
    expect(role.value).toBe('unauthorized')
    expect(userId.value).toBe('')
    expect(username.value).toBe('')
    const saved = getStoredAuthProfile()
    expect(saved?.authenticated).toBe(false)
    expect(saved?.role).toBe('unauthorized')
    expect(saved?.userId).toBe('')
    expect(saved?.username).toBe('')
  })

  it('marks unauthorized and resets session when ?token= requires PIN while already authenticated', async () => {
    window.history.replaceState({}, '', '/?token=guest-pin-token')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: true,
      can_write: true,
      role: 'admin',
      username: '馆长',
      user_id: 'curator',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: false,
      token: 'guest-pin-token',
      role: 'guest',
      username: 'GuestPending',
      is_claimed: true,
      requires_pin: true,
    })

    const { checkStatus, authenticated, role, userId, username, requiresPin } = useAuth()
    const ok = await checkStatus()

    expect(ok).toBe(false)
    expect(authenticated.value).toBe(false)
    expect(role.value).toBe('unauthorized')
    expect(userId.value).toBe('')
    expect(username.value).toBe('GuestPending')
    expect(requiresPin.value).toBe(true)
    const saved = getStoredAuthProfile()
    expect(saved?.authenticated).toBe(false)
    expect(saved?.userId).toBe('')
    expect(saved?.username).toBe('')
  })
})
