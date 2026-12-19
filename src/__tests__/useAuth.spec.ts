import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { defineComponent, ref } from 'vue'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { flushPromises, mount } from '@vue/test-utils'
import {
  useAuth,
  getSessionPendingToken,
  setSessionPendingToken,
  getStoredAuthProfile,
  setStoredAuthProfile,
  normalizeStorageUserKey,
  purgeLegacyNonGuestToken,
} from '@/composables/useAuth'
import { useGuestPasses } from '@/composables/useGuestPasses'
import { useImageSearch } from '@/composables/useImageSearch'
import { useReaderSync } from '@/composables/useReaderSync'
import { SESSION_KEY, useReadingSession } from '@/composables/useReadingSession'
import { getSearchHistoryStorageKey, useSearchHistory } from '@/composables/useSearchHistory'
import { getShelfPreferencesStorageKey, useShelfState } from '@/composables/useShelfState'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useLibraryStore } from '@/stores/library'
import * as offlineDb from '@/utils/offlineDb'
import {
  api,
  ApiError,
  COVER_RUNTIME_CACHE_NAME,
  getStoredToken,
  memoizedDetail,
  notifyAuthSuccess,
  notifySessionReset,
  notifyUnauthorized,
  onAuthSuccess,
  onSessionReset,
  onUnauthorized,
  setStoredToken,
} from '@/api/client'
import type { LibraryFacetsResponse, LibraryPageResponse } from '@/types'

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

  it('handles login flow as curator in pure HttpOnly cookie mode without storing token in localStorage', async () => {
    setStoredToken('stale-guest-token')
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: '',
      role: 'admin',
      user_id: 'curator',
    })

    const { authenticated, canWrite, isGuest, login } = useAuth()
    const success = await login('curator-pass-123')

    expect(success).toBe(true)
    expect(authenticated.value).toBe(true)
    expect(canWrite.value).toBe(true)
    expect(isGuest.value).toBe(false)
    expect(getStoredToken()).toBe('')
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

  it('purges legacy cs_curator_* and non-guest tokens on bootstrap, checkStatus, and URL curator/direct login', async () => {
    // 1. Bootstrap purge of legacy cs_curator_* token in localStorage
    localStorage.setItem('comic-shelf:auth-token', 'cs_curator_legacy_tok')
    purgeLegacyNonGuestToken(null)
    expect(getStoredToken()).toBe('')

    // 2. Bootstrap purge of legacy raw secret paired with admin profile
    localStorage.setItem('comic-shelf:auth-token', 'legacy-raw-master-secret')
    setStoredAuthProfile({
      authRequired: true,
      authenticated: true,
      role: 'admin',
      username: '馆长',
      userId: 'curator',
    })
    purgeLegacyNonGuestToken()
    expect(getStoredToken()).toBe('')

    // 3. checkStatus purges leftover localStorage token when Cookie session is admin
    setStoredAuthProfile(null)
    localStorage.setItem('comic-shelf:auth-token', 'leftover-secret')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: true,
      can_write: true,
      role: 'admin',
      user_id: 'curator',
      username: '馆长',
    })
    const { authenticated, canWrite, role, checkStatus } = useAuth()
    await checkStatus()
    expect(authenticated.value).toBe(true)
    expect(canWrite.value).toBe(true)
    expect(role.value).toBe('admin')
    expect(getStoredToken()).toBe('')

    // 4. URL ?token=<raw-curator-secret> or ?temp_token=<direct> NEVER writes secret to localStorage
    window.history.replaceState({}, '', '/?token=RAW_MASTER_SECRET_IN_URL')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: '',
      role: 'admin',
      user_id: 'curator',
      username: '馆长',
    })
    await checkStatus()
    expect(getStoredToken()).toBe('')
    expect(window.location.search).toBe('')

    window.history.replaceState({}, '', '/comic/jm/42/read/1?temp_token=direct-ticket-xyz')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: '',
      role: 'guest',
      user_id: 'direct:jm:42',
      username: '临时单本读者',
    })
    await checkStatus()
    expect(getStoredToken()).toBe('')
    expect(window.location.search).toBe('')
  })

  it('preserves stored guest token on transient network failure during checkStatus', async () => {
    setStoredToken('guest-pass-888')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new TypeError('Failed to fetch (offline)'))

    const { checkStatus } = useAuth()
    await checkStatus()

    // Guest pass token must NOT be wiped on network errors
    expect(getStoredToken()).toBe('guest-pass-888')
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
    setActivePinia(createTestPinia())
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
    vi.spyOn(api, 'getCuratorPasses').mockResolvedValueOnce([])
    guestPasses.openModal()
    expect(guestPasses.modalVisible.value).toBe(true)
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
    setStoredToken('curator-secret-token')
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
    // P0 #2: 旧馆长 token 必须立刻从 localStorage 清除，待校验 guest token 保留在 sessionStorage
    expect(getStoredToken()).toBe('')
    expect(getSessionPendingToken()).toBe('guest-pin-token')
    const saved = getStoredAuthProfile()
    expect(saved?.authenticated).toBe(false)
    expect(saved?.userId).toBe('')
    expect(saved?.username).toBe('')
  })

  it('prevents useReaderSync unmount flush from writing prior user progress or session after session reset', async () => {
    setActivePinia(createTestPinia())
    const libraryStore = useLibraryStore()
    const readingSession = useReadingSession()
    readingSession.clearSession()

    const source = ref('jm')
    const sourceId = ref('hidden-comic-77')
    const detail = ref(null)
    const currentPage = ref(5)
    const lastRead = ref(1)
    const clearActiveComic = vi.fn<() => void>()

    const Host = defineComponent({
      setup() {
        useReaderSync({
          source,
          sourceId,
          detail,
          currentPage,
          lastRead,
          clearActiveComic,
          applyComicPreferences: vi.fn<() => void>(),
          preloadAround: vi.fn<() => void>(),
        })
        return () => null
      },
    })

    const wrapper = mount(Host)
    currentPage.value = 8
    await flushPromises()

    const progressSpy = vi.spyOn(libraryStore, 'setReadingProgressLocal')
    const broadcastSpy = vi.spyOn(useSystemEvents(), 'broadcastLocalChange')

    // Simulate logout / identity switch while ReaderView is still mounted
    notifySessionReset()
    expect(readingSession.session.value).toBeNull()
    lastRead.value = 0

    // Subsequent unmount of ReaderView must not write old progress or resurrect session
    wrapper.unmount()

    expect(clearActiveComic).toHaveBeenCalledTimes(1)
    expect(lastRead.value).toBe(0)
    expect(progressSpy).not.toHaveBeenCalled()
    expect(broadcastSpy).not.toHaveBeenCalled()
    expect(readingSession.session.value).toBeNull()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })

  it('re-enables useReaderSync after transient 401 silent re-auth for the same identity, but stays blocked on identity switch', async () => {
    setActivePinia(createTestPinia())
    const libraryStore = useLibraryStore()
    const readingSession = useReadingSession()
    readingSession.clearSession()

    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'curator-token',
      role: 'admin',
      username: '馆长',
      user_id: 'curator',
    })
    await useAuth().login('curator-token')

    const source = ref('jm')
    const sourceId = ref('same-user-book')
    const detail = ref(null)
    const currentPage = ref(3)
    const lastRead = ref(1)

    const Host = defineComponent({
      setup() {
        useReaderSync({
          source,
          sourceId,
          detail,
          currentPage,
          lastRead,
          clearActiveComic: vi.fn<() => void>(),
          applyComicPreferences: vi.fn<() => void>(),
          preloadAround: vi.fn<() => void>(),
        })
        return () => null
      },
    })

    const wrapper = mount(Host)
    const progressSpy = vi.spyOn(libraryStore, 'setReadingProgressLocal')

    // 1. Transient 401 triggers session reset, followed by silent re-auth as the SAME identity
    notifySessionReset()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    notifyAuthSuccess()

    currentPage.value = 6
    await flushPromises()
    wrapper.unmount()

    expect(lastRead.value).toBe(6)
    expect(progressSpy).toHaveBeenCalledWith('jm', 'same-user-book', 6, 'curator')
    expect(useReadingSession().session.value?.page).toBe(6)

    // 2. Identity switch (curator -> guest) fires both reset & authSuccess, but must keep unmount flush blocked
    readingSession.clearSession()
    progressSpy.mockClear()
    const currentPage2 = ref(4)
    const lastRead2 = ref(1)
    const Host2 = defineComponent({
      setup() {
        useReaderSync({
          source: ref('jm'),
          sourceId: ref('hidden-curator-book'),
          detail: ref(null),
          currentPage: currentPage2,
          lastRead: lastRead2,
          clearActiveComic: vi.fn<() => void>(),
          applyComicPreferences: vi.fn<() => void>(),
          preloadAround: vi.fn<() => void>(),
        })
        return () => null
      },
    })
    const wrapper2 = mount(Host2)
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'guest-token',
      role: 'guest',
      username: '访客B',
      user_id: 'guest:9',
    })
    await useAuth().login('guest-token')
    lastRead2.value = 0
    wrapper2.unmount()

    expect(lastRead2.value).toBe(0)
    expect(progressSpy).not.toHaveBeenCalled()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })

  it('drops in-flight libraryStore loadFacets and loadMore responses that settle after session reset', async () => {
    setActivePinia(createTestPinia())
    const libraryStore = useLibraryStore()
    libraryStore.items = [
      {
        source: 'jm',
        source_id: 'initial-1',
        display_id: 'JM1',
        title: '初始页',
        page_count: 10,
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        views: '',
        likes: '',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-11-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 10,
        cover_count: 1,
      },
    ]
    libraryStore.hasMore = true
    libraryStore.page = 1

    const facetsDeferred = Promise.withResolvers<LibraryFacetsResponse>()
    const loadMoreDeferred = Promise.withResolvers<LibraryPageResponse>()
    vi.spyOn(api, 'libraryFacets').mockReturnValueOnce(facetsDeferred.promise)
    vi.spyOn(api, 'library').mockReturnValueOnce(loadMoreDeferred.promise)

    const facetsTask = libraryStore.loadFacets()
    const moreTask = libraryStore.loadMore()

    // Identity switch / logout happens while both requests are still in flight
    notifySessionReset()

    facetsDeferred.resolve({
      stats: { total_books: 42, total_pages: 420, cached_pages: 200 },
      top_tags: [['馆长私藏', 9]],
    })
    loadMoreDeferred.resolve({
      items: [
        {
          source: 'jm',
          source_id: 'secret-2',
          display_id: 'JM2',
          title: '隐藏漫画',
          page_count: 20,
          authors: [],
          works: [],
          actors: [],
          tags: ['馆长私藏'],
          favorite: false,
          views: '',
          likes: '',
          uploaded_at: '',
          published_at: '',
          updated_at: '',
          imported_at: '2026-11-02T00:00:00Z',
          cover_paths: [],
          cached_pages: 20,
          cover_count: 1,
        },
      ],
      page: 2,
      page_size: 24,
      total: 42,
      has_more: false,
    })

    await Promise.all([facetsTask, moreTask])
    await flushPromises()

    expect(libraryStore.facets).toBeNull()
    expect(libraryStore.items).toEqual([])
    expect(libraryStore.total).toBe(0)
    expect(libraryStore.hasMore).toBe(false)
    expect(libraryStore.loadingMore).toBe(false)
  })

  it('purges manga-images-covers-cache on logout, 401, identity switch, and cold-start direct-pass entry', async () => {
    const deleteMock = vi.fn<(name: string) => Promise<boolean>>().mockResolvedValue(true)
    const originalCaches = globalThis.caches
    Object.defineProperty(globalThis, 'caches', {
      value: { delete: deleteMock },
      configurable: true,
    })

    try {
      const { login, logout, checkStatus, authenticated, role, userId } = useAuth()

      // 1. Logout awaits cover cache purge
      vi.spyOn(api, 'logout').mockResolvedValueOnce({ ok: true })
      await logout()
      expect(deleteMock).toHaveBeenCalledWith(COVER_RUNTIME_CACHE_NAME)
      deleteMock.mockClear()

      // 2. 401 unauthorized triggers cover cache purge
      notifyUnauthorized()
      await flushPromises()
      expect(deleteMock).toHaveBeenCalledWith(COVER_RUNTIME_CACHE_NAME)
      deleteMock.mockClear()

      // 3. In-tab identity switch (curator -> guest) purges cover cache
      vi.spyOn(api, 'login').mockResolvedValueOnce({
        ok: true,
        token: 'curator-tok',
        role: 'admin',
        username: '馆长',
        user_id: 'curator',
      })
      await login('curator-tok')
      deleteMock.mockClear()

      vi.spyOn(api, 'login').mockResolvedValueOnce({
        ok: true,
        token: 'guest-tok',
        role: 'guest',
        username: '访客',
        user_id: 'guest:3',
      })
      await login('guest-tok')
      await flushPromises()
      expect(deleteMock).toHaveBeenCalledWith(COVER_RUNTIME_CACHE_NAME)
      deleteMock.mockClear()

      // 4. Cold-start direct-pass entry from unauthorized state purges cover cache
      authenticated.value = false
      role.value = 'unauthorized'
      userId.value = ''
      window.history.replaceState({}, '', '/?temp_token=direct-cold-token')
      vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
        auth_required: true,
        authenticated: false,
        can_write: false,
        role: 'unauthorized',
      })
      vi.spyOn(api, 'login').mockResolvedValueOnce({
        ok: true,
        token: 'direct-cold-token',
        role: 'guest',
        username: '临时直达',
        user_id: 'direct:jm:42',
      })

      await checkStatus()
      await flushPromises()
      expect(deleteMock).toHaveBeenCalledWith(COVER_RUNTIME_CACHE_NAME)
    } finally {
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
    }
  })

  it('resets active session and clears stored token when login() hits requires_pin challenge', async () => {
    setStoredToken('curator-tok-active')
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: 'curator-tok-active',
      role: 'admin',
      username: '馆长',
      user_id: 'curator',
    })
    const { authenticated, role, requiresPin, login } = useAuth()
    await login('curator-tok-active')
    expect(authenticated.value).toBe(true)

    const onReset = vi.fn<() => void>()
    const stop = onSessionReset(onReset)
    try {
      vi.spyOn(api, 'login').mockResolvedValueOnce({
        ok: false,
        token: 'guest-pass-needs-pin',
        role: 'guest',
        username: '受邀访客',
        user_id: 'guest:9',
        requires_pin: true,
      })

      const ok = await login('guest-pass-needs-pin')
      expect(ok).toBe(false)
      expect(requiresPin.value).toBe(true)
      expect(authenticated.value).toBe(false)
      expect(role.value).toBe('unauthorized')
      expect(getStoredToken()).toBe('')
      expect(onReset).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  })

  it('normalizes storage user keys consistently via normalizeStorageUserKey', () => {
    expect(normalizeStorageUserKey('')).toBe('default')
    expect(normalizeStorageUserKey('   ')).toBe('default')
    expect(normalizeStorageUserKey(null)).toBe('default')
    expect(normalizeStorageUserKey(undefined, 'curator')).toBe('curator')
    expect(normalizeStorageUserKey('  guest:7  ')).toBe('guest:7')
  })

  it('hydrates new user preferences & search history and emits authSuccess when checkStatus detects an identity switch', async () => {
    setActivePinia(createTestPinia())
    localStorage.clear()
    const { authRequired, authenticated, role, userId, checkStatus } = useAuth()
    const shelf = useShelfState()
    const searchHistory = useSearchHistory()

    // Pre-populate saved preferences and search history for guest:5
    const guestShelfKey = getShelfPreferencesStorageKey('guest:5', 'guest', true)
    const guestHistKey = getSearchHistoryStorageKey('guest:5', 'guest', true)
    localStorage.setItem(
      guestShelfKey,
      JSON.stringify({
        sortBy: 'pages',
        readingStatus: 'reading',
        favoritesOnly: true,
        source: 'jm',
      }),
    )
    localStorage.setItem(
      guestHistKey,
      JSON.stringify([{ id: 'g1', query: '访客检索词', command: null, timestamp: 1000 }]),
    )

    // Start as curator
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    shelf.sortBy.value = 'title'

    const events: string[] = []
    const stopReset = onSessionReset(() => {
      events.push(`reset:${role.value}:${userId.value}`)
    })
    const stopAuth = onAuthSuccess(() => {
      events.push(`auth:${role.value}:${userId.value}`)
    })

    try {
      vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
        auth_required: true,
        authenticated: true,
        can_write: false,
        role: 'guest',
        username: '访客5',
        user_id: 'guest:5',
      })

      await checkStatus()

      // Reset fired BEFORE auth refs switched; authSuccess fired AFTER refs switched
      expect(events).toEqual(['reset:admin:curator', 'auth:guest:guest:5'])
      expect(shelf.sortBy.value).toBe('pages')
      expect(shelf.favoritesOnly.value).toBe(true)
      expect(searchHistory.history.value).toHaveLength(1)
      expect(searchHistory.history.value[0]?.query).toBe('访客检索词')
    } finally {
      stopReset()
      stopAuth()
    }
  })

  it('clears expired or invalid stored tokens on any 401/403 from checkStatus login', async () => {
    const { checkStatus } = useAuth()

    setStoredToken('expired-guest-pass')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new ApiError(401, '通行证已过期，请联系馆长续期'))
    await checkStatus()
    expect(getStoredToken()).toBe('')

    setStoredToken('invalid-token')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new ApiError(401, '口令无效，请核对后重试'))
    await checkStatus()
    expect(getStoredToken()).toBe('')
  })

  it('blocks concurrent 401 auto-reauth while logout is in flight and purges legacy stored token', async () => {
    localStorage.setItem('comic-shelf:auth-token', 'cs_curator_live_tok')
    const logoutDeferred = Promise.withResolvers<{ ok: boolean }>()
    const logoutSpy = vi.spyOn(api, 'logout').mockReturnValueOnce(logoutDeferred.promise)
    const loginSpy = vi.spyOn(api, 'login').mockResolvedValue({
      ok: true,
      token: '',
      role: 'admin',
      user_id: 'curator',
    })

    const { logout, authenticated } = useAuth()
    authenticated.value = true

    const logoutTask = logout()
    // Token is cleared synchronously before network logout settles
    expect(getStoredToken()).toBe('')
    expect(logoutSpy).toHaveBeenCalledExactlyOnceWith('cs_curator_live_tok')

    // A concurrent 401 mid-logout must NOT trigger api.login re-auth
    notifyUnauthorized()
    await flushPromises()
    expect(loginSpy).not.toHaveBeenCalled()

    logoutDeferred.resolve({ ok: true })
    await logoutTask
    expect(authenticated.value).toBe(false)
    expect(getStoredToken()).toBe('')
  })

  it('syncs cross-tab logout and identity switch via window storage event', () => {
    const { authRequired, authenticated, role, userId, username } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    username.value = '馆长'

    const resetSpy = vi.fn<() => void>()
    const stopReset = onSessionReset(resetSpy)

    try {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'comic-shelf:last-auth-profile',
          newValue: JSON.stringify({
            authRequired: true,
            authenticated: false,
            role: 'unauthorized',
            username: '',
            userId: '',
          }),
        }),
      )

      expect(resetSpy).toHaveBeenCalledTimes(1)
      expect(authenticated.value).toBe(false)
      expect(role.value).toBe('unauthorized')
      expect(userId.value).toBe('')
    } finally {
      stopReset()
      authRequired.value = false
    }
  })

  it('collapses leading double slashes before replaceState when scrubbing ?token= from URL', async () => {
    const origLocation = window.location
    const mockLocation = new URL('http://localhost:5173//evil.com?token=secret-url-tok&keep=1#p2')
    Object.defineProperty(window, 'location', {
      value: mockLocation,
      writable: true,
      configurable: true,
    })

    const replaceSpy = vi
      .spyOn(window.history, 'replaceState')
      .mockImplementation((_data, _unused, url) => {
        if (typeof url === 'string' && url.startsWith('//')) {
          throw new DOMException('Cross-origin replaceState blocked', 'SecurityError')
        }
      })

    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: true,
      token: '',
      role: 'admin',
      user_id: 'curator',
      username: '馆长',
    })

    try {
      const { checkStatus, authenticated } = useAuth()
      const ok = await checkStatus()
      expect(ok).toBe(true)
      expect(authenticated.value).toBe(true)
      expect(replaceSpy).toHaveBeenCalledWith(window.history.state, '', '/evil.com?keep=1#p2')
    } finally {
      Object.defineProperty(window, 'location', {
        value: origLocation,
        writable: true,
        configurable: true,
      })
    }
  })

  it('purges curator IndexedDB offline metadata on explicit logout', async () => {
    const purgeSpy = vi.spyOn(offlineDb, 'purgeUserOfflineMetadata').mockResolvedValueOnce()
    vi.spyOn(api, 'logout').mockResolvedValueOnce({ ok: true })

    const { authenticated, role, userId, username, logout } = useAuth()
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    username.value = '馆长'

    await logout()

    expect(purgeSpy).toHaveBeenCalledExactlyOnceWith('curator', 'admin')
    expect(authenticated.value).toBe(false)
    expect(role.value).toBe('unauthorized')
    expect(userId.value).toBe('')
  })

  it('purges IndexedDB offline metadata on unrecovered 401 and unauthenticated checkStatus transition while preserving transient guest offline cache', async () => {
    const purgeSpy = vi.spyOn(offlineDb, 'purgeUserOfflineMetadata').mockResolvedValue()
    const { authRequired, authenticated, role, userId, username, checkStatus } = useAuth()

    // 1. Unrecovered 401 for curator session (no stored localStorage token) purges curator IndexedDB metadata
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    username.value = '馆长'
    setStoredToken('')

    notifyUnauthorized()
    await flushPromises()

    expect(purgeSpy).toHaveBeenCalledExactlyOnceWith('curator', 'admin')
    expect(authenticated.value).toBe(false)
    expect(role.value).toBe('unauthorized')
    purgeSpy.mockClear()

    // 2. checkStatus() detecting remotely revoked curator session purges curator IndexedDB metadata
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    username.value = '馆长'
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })

    await checkStatus()
    expect(purgeSpy).toHaveBeenCalledExactlyOnceWith('curator', 'admin')
    expect(authenticated.value).toBe(false)
    purgeSpy.mockClear()

    // 3. Roaming guest transient network error during stored silent re-auth preserves offline cache,
    //    whereas explicit 401 rejection or PIN challenge purges guest offline metadata
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest:5'
    setStoredToken('roam-guest-tok')
    vi.spyOn(api, 'authStatus').mockResolvedValueOnce({
      auth_required: true,
      authenticated: false,
      can_write: false,
      role: 'unauthorized',
    })
    vi.spyOn(api, 'login').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await checkStatus()
    expect(purgeSpy).not.toHaveBeenCalled()

    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest:5'
    vi.spyOn(api, 'login').mockResolvedValueOnce({
      ok: false,
      token: 'roam-guest-tok',
      role: 'guest',
      username: 'Guest5',
      requires_pin: true,
    })
    notifyUnauthorized()
    await flushPromises()
    expect(purgeSpy).toHaveBeenCalledExactlyOnceWith('guest:5', 'guest')
  })
})
