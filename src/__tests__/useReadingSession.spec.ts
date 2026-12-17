import { describe, it, expect, beforeEach, vi } from 'vite-plus/test'
import { nextTick } from 'vue'
import { useReadingSession } from '@/composables/useReadingSession'
import { useAuth } from '@/composables/useAuth'
import { api } from '@/api/client'
import { ApiError, notifyUnauthorized } from '@/api/core/http'

describe('useReadingSession', () => {
  beforeEach(() => {
    localStorage.clear()
    const { clearSession, resumeOnLaunch } = useReadingSession()
    clearSession()
    resumeOnLaunch.value = true
    vi.restoreAllMocks()
  })

  it('records an active reading session when not completed', () => {
    const { session, recordSession } = useReadingSession()

    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 12,
      totalPages: 30,
    })

    expect(session.value).not.toBeNull()
    expect(session.value?.source).toBe('jm')
    expect(session.value?.sourceId).toBe('12345')
    expect(session.value?.page).toBe(12)
    expect(session.value?.totalPages).toBe(30)
    expect(session.value?.active).toBe(true)
  })

  it('marks active as false when comic is read to completion', () => {
    const { session, recordSession } = useReadingSession()

    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 30,
      totalPages: 30,
    })

    expect(session.value?.active).toBe(false)
  })

  it('deactivates active session when user leaves normally', () => {
    const { session, recordSession, deactivateSession } = useReadingSession()

    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 15,
      totalPages: 40,
    })
    expect(session.value?.active).toBe(true)

    deactivateSession()
    expect(session.value?.active).toBe(false)
    // Page progress is preserved
    expect(session.value?.page).toBe(15)
  })

  it('resumes session on cold launch with valid active session', async () => {
    const { recordSession, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/12345/read/10')
    const aligned = await consumePendingResumeAlignment('jm', '12345')
    expect(aligned).toEqual({ status: 'resume', page: 10 })
  })

  it('synchronizes with newer server reading progress during cold launch resume', async () => {
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 25,
      total_pages: 30,
      updated_at: 2000,
    })

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/12345/read/10')
    const aligned = await consumePendingResumeAlignment('jm', '12345')
    expect(aligned).toEqual({ status: 'resume', page: 25 })
    expect(session.value?.page).toBe(25)
  })

  it('deactivates session and redirects home when comic was finished on another device', async () => {
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 30,
      total_pages: 30,
      updated_at: 2500,
    })

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/12345/read/10')
    const aligned = await consumePendingResumeAlignment('jm', '12345')
    expect(aligned).toEqual({ status: 'redirect_home' })
    expect(session.value?.active).toBe(false)
  })

  it('gracefully falls back to local session when server progress fetch fails or times out', async () => {
    vi.spyOn(api, 'getReadingProgress').mockRejectedValue(new Error('Network offline'))

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/12345/read/10')
    const aligned = await consumePendingResumeAlignment('jm', '12345')
    expect(aligned).toEqual({ status: 'resume', page: 10 })
    expect(session.value?.page).toBe(10)
  })

  it('clears ghost session and cancels resume if comic was deleted (404) or forbidden (403)', async () => {
    vi.spyOn(api, 'getReadingProgress').mockRejectedValue(new ApiError(404, 'Comic not found'))

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'deleted_book',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/deleted_book/read/10')
    const aligned = await consumePendingResumeAlignment('jm', 'deleted_book')
    expect(aligned).toEqual({ status: 'redirect_home' })
    expect(session.value).toBeNull()
  })

  it('defends against TOCTOU resurrection if session is cleared during async progress fetch', async () => {
    const {
      recordSession,
      session,
      clearSession,
      resolveColdStartResumeTarget,
      consumePendingResumeAlignment,
    } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'race_book',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/race_book/read/10')

    // Simulate concurrent logout or clearSession while HTTP request is in-flight
    vi.spyOn(api, 'getReadingProgress').mockImplementation(async () => {
      clearSession()
      return { ok: true, last_page: 25, total_pages: 30, updated_at: 2000 }
    })

    const aligned = await consumePendingResumeAlignment('jm', 'race_book')
    expect(aligned).toEqual({ status: 'redirect_home' })
    // Session MUST NOT be resurrected with the in-flight data
    expect(session.value).toBeNull()
  })

  it('refuses to resume if resumeOnLaunch is toggled off', () => {
    const { recordSession, resumeOnLaunch, resolveColdStartResumeTarget } = useReadingSession()
    resumeOnLaunch.value = false

    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 8,
      totalPages: 24,
    })

    expect(resolveColdStartResumeTarget()).toBeNull()
  })

  it('isolates reading sessions across user identities', async () => {
    const { recordSession, session, resolveColdStartResumeTarget } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'curator_secret',
      page: 10,
      totalPages: 50,
    })
    expect(session.value?.sourceId).toBe('curator_secret')
    expect(session.value?.userId).toBe('curator')

    await nextTick()

    // Session contains userId
    const raw = localStorage.getItem('comic-shelf:active-reading-session:v1')
    expect(raw).toContain('curator_secret')
    expect(raw).toContain('curator')

    // Simulate session owned by a different user
    if (session.value) {
      session.value.userId = 'guest_different_account'
    }

    expect(resolveColdStartResumeTarget()).toBeNull()

    // Now if userId of auth profile is different (e.g. guest:pass_1), it still rejects
    const { userId } = useAuth()
    userId.value = 'guest:pass_1'
    expect(resolveColdStartResumeTarget()).toBeNull()
    userId.value = ''
  })

  it('preserves reading session during initial auth hydration, but clears on logout or account switch', async () => {
    const { userId } = useAuth()
    userId.value = '' // initial unhydrated state

    const { recordSession, session } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'shelf_book',
      page: 5,
      totalPages: 20,
    })
    expect(session.value).not.toBeNull()

    // 1. Initial auth hydration from "" to "curator" MUST NOT wipe session
    userId.value = 'curator'
    await nextTick()
    expect(session.value).not.toBeNull()
    expect(session.value?.sourceId).toBe('shelf_book')

    // 2. Account switch from "curator" to "guest:pass_abc" MUST wipe session
    userId.value = 'guest:pass_abc'
    await nextTick()
    expect(session.value).toBeNull()

    // 3. New session for guest
    recordSession({
      source: 'jm',
      sourceId: 'guest_book',
      page: 2,
      totalPages: 10,
    })
    expect(session.value?.sourceId).toBe('guest_book')

    // 4. Explicit logout ("guest:pass_abc" to "") MUST wipe session
    userId.value = ''
    await nextTick()
    expect(session.value).toBeNull()
  })

  it('refuses to resume session if auth is required and user is unauthenticated', () => {
    const { authRequired, authenticated } = useAuth()
    authRequired.value = true
    authenticated.value = false

    const { recordSession, resolveColdStartResumeTarget } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'secret_book',
      page: 10,
      totalPages: 30,
    })

    expect(resolveColdStartResumeTarget()).toBeNull()

    authRequired.value = false
    authenticated.value = true
  })

  it('strictly enforces single-book sandbox boundary during resume and skips server progress fetch', async () => {
    const { userId, role, authenticated } = useAuth()
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'direct:local:book_allowed'

    // Backend returns 403 on GET /progress for direct: passes; cold-start alignment must skip it and preserve local session
    const progressSpy = vi
      .spyOn(api, 'getReadingProgress')
      .mockRejectedValue(new ApiError(403, '单本直达链接为只读模式'))

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()

    // 1. Session for a DIFFERENT comic must be rejected
    recordSession({
      source: 'local',
      sourceId: 'book_forbidden',
      page: 5,
      totalPages: 20,
    })
    // Simulate user identity on session
    if (session.value) {
      session.value.userId = 'direct:local:book_allowed'
    }

    expect(resolveColdStartResumeTarget()).toBeNull()
    expect(progressSpy).not.toHaveBeenCalled()

    // 2. Session for the ALLOWED comic succeeds from local page without hitting GET /progress
    recordSession({
      source: 'local',
      sourceId: 'book_allowed',
      page: 7,
      totalPages: 20,
    })
    if (session.value) {
      session.value.userId = 'direct:local:book_allowed'
    }

    expect(resolveColdStartResumeTarget()).toBe('/comic/local/book_allowed/read/7')
    const aligned = await consumePendingResumeAlignment('local', 'book_allowed')
    expect(aligned).toEqual({ status: 'resume', page: 7 })
    expect(progressSpy).not.toHaveBeenCalled()
    expect(session.value?.page).toBe(7)

    role.value = 'admin'
    userId.value = ''
  })

  it('sanitizes NaN and non-finite page inputs defensively', () => {
    const { session, recordSession } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: NaN,
      totalPages: 20,
    })
    expect(session.value?.page).toBe(1)

    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: -5,
      totalPages: 20,
    })
    expect(session.value?.page).toBe(1)

    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 12.8,
      totalPages: 20,
    })
    expect(session.value?.page).toBe(12)
  })

  it('clears active reading session on clearSession', () => {
    const { session, recordSession, clearSession } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: '12345',
      page: 5,
      totalPages: 20,
    })
    expect(session.value).not.toBeNull()

    clearSession()
    expect(session.value).toBeNull()
  })

  it('keeps multi-chapter long series active across sub-chapter boundaries and marks completed only on final page', () => {
    const { session, recordSession } = useReadingSession()

    // 长篇多章节夹具：单话结束时，全书尚未读完。
    recordSession({
      source: 'jm',
      sourceId: 'long_series_3104',
      page: 697,
      totalPages: 3104,
    })

    expect(session.value?.active).toBe(true)
    expect(session.value?.totalPages).toBe(3104)

    // 翻到全书最终完结页
    recordSession({
      source: 'jm',
      sourceId: 'long_series_3104',
      page: 3104,
      totalPages: 3104,
    })

    expect(session.value?.active).toBe(false)
  })

  it('reuses existing session totalPages when detail hydration temporarily yields 0', () => {
    const { session, recordSession } = useReadingSession()

    // 1. 已建立有效会话
    recordSession({
      source: 'jm',
      sourceId: 'offline_book',
      page: 15,
      totalPages: 100,
    })
    expect(session.value?.totalPages).toBe(100)
    expect(session.value?.active).toBe(true)

    // 2. 离线或弱网首屏重新触发 watch，detail.value?.meta.page_count 为 undefined (传入 0)
    recordSession({
      source: 'jm',
      sourceId: 'offline_book',
      page: 16,
      totalPages: 0,
    })

    // 成功复用已有总页数 100，避免被 0 冲刷
    expect(session.value?.page).toBe(16)
    expect(session.value?.totalPages).toBe(100)
    expect(session.value?.active).toBe(true)
  })

  it('ignores switched user identity if progress fetch times out during async alignment', async () => {
    const { userId, authenticated } = useAuth()
    authenticated.value = true
    userId.value = 'curator'

    const { recordSession, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'curator_private_book',
      page: 12,
      totalPages: 40,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/curator_private_book/read/12')

    vi.spyOn(api, 'getReadingProgress').mockImplementation(async () => {
      // Simulate user switching to guest while the 600ms timeout request is in flight, then timing out
      userId.value = 'guest:42'
      throw new DOMException('请求超时，请重试', 'TimeoutError')
    })

    const aligned = await consumePendingResumeAlignment('jm', 'curator_private_book')
    expect(aligned).toEqual({ status: 'redirect_home' })

    userId.value = ''
  })

  it('resolves cold-start resume target synchronously for router pre-interception and aligns server progress via one-shot token', async () => {
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 28,
      total_pages: 40,
      updated_at: 3000,
    })

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'fast_resume',
      page: 12,
      totalPages: 40,
    })

    const target = resolveColdStartResumeTarget()
    expect(target).toBe('/comic/jm/fast_resume/read/12')

    const alignmentPromise = consumePendingResumeAlignment('jm', 'fast_resume')
    expect(alignmentPromise).not.toBeNull()
    // One-shot token is consumed immediately
    expect(consumePendingResumeAlignment('jm', 'fast_resume')).toBeNull()

    const aligned = await alignmentPromise
    expect(aligned).toEqual({ status: 'resume', page: 28 })
    expect(session.value?.page).toBe(28)
  })

  it('discards stale one-shot alignment token when consumed for a different comic', () => {
    const {
      recordSession,
      resolveColdStartResumeTarget,
      hasPendingResumeAlignment,
      consumePendingResumeAlignment,
    } = useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'comic_a',
      page: 12,
      totalPages: 40,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/comic_a/read/12')
    expect(hasPendingResumeAlignment('jm', 'comic_a')).toBe(true)
    expect(consumePendingResumeAlignment('jm', 'comic_b')).toBeNull()
    // Token must not survive after mismatch so later manual visits to comic_a are unaffected
    expect(hasPendingResumeAlignment('jm', 'comic_a')).toBe(false)
    expect(consumePendingResumeAlignment('jm', 'comic_a')).toBeNull()
  })

  it('returns redirect_home from pending cold-start alignment when comic was completed on another device', async () => {
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 40,
      total_pages: 40,
      updated_at: 3500,
    })

    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()
    recordSession({
      source: 'jm',
      sourceId: 'done_elsewhere',
      page: 12,
      totalPages: 40,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/done_elsewhere/read/12')
    const aligned = await consumePendingResumeAlignment('jm', 'done_elsewhere')

    expect(aligned).toEqual({ status: 'redirect_home' })
    expect(session.value?.active).toBe(false)
  })

  it('ignores corrupted or non-positive page sessions in resolveColdStartResumeTarget', () => {
    const { session, resolveColdStartResumeTarget } = useReadingSession()
    session.value = {
      userId: '',
      source: 'jm',
      sourceId: 'corrupt_page',
      page: 0,
      totalPages: 20,
      updatedAt: Date.now(),
      active: true,
    }
    expect(resolveColdStartResumeTarget()).toBeNull()
    expect(useReadingSession().consumePendingResumeAlignment('jm', 'corrupt_page')).toBeNull()

    session.value = {
      userId: '',
      source: 'jm',
      sourceId: 'corrupt_nan',
      page: Number.NaN,
      totalPages: 20,
      updatedAt: Date.now(),
      active: true,
    }
    expect(resolveColdStartResumeTarget()).toBeNull()
  })

  it('returns abort instead of false redirect_home when real HTTP 401 triggers session reset during reauthentication', async () => {
    const { reauthenticating } = useAuth()
    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()

    recordSession({
      source: 'jm',
      sourceId: 'reauth_book',
      page: 9,
      totalPages: 40,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/reauth_book/read/9')

    vi.spyOn(api, 'getReadingProgress').mockImplementation(async () => {
      // Simulate real http.ts 401 sequence: notifyUnauthorized -> notifySessionReset -> reauthenticating=true
      notifyUnauthorized()
      reauthenticating.value = true
      throw new ApiError(401, 'Unauthorized')
    })

    try {
      const aligned = await consumePendingResumeAlignment('jm', 'reauth_book')
      expect(aligned).toEqual({ status: 'abort' })
      expect(session.value).toBeNull()
    } finally {
      reauthenticating.value = false
    }
  })

  it('preserves session without false redirect when 401 occurs while session stays intact during reauthentication', async () => {
    const { reauthenticating } = useAuth()
    const { recordSession, session, resolveColdStartResumeTarget, consumePendingResumeAlignment } =
      useReadingSession()

    recordSession({
      source: 'jm',
      sourceId: 'reauth_book_intact',
      page: 9,
      totalPages: 40,
    })

    expect(resolveColdStartResumeTarget()).toBe('/comic/jm/reauth_book_intact/read/9')

    vi.spyOn(api, 'getReadingProgress').mockImplementation(async () => {
      reauthenticating.value = true
      throw new ApiError(401, 'Unauthorized')
    })

    try {
      const aligned = await consumePendingResumeAlignment('jm', 'reauth_book_intact')
      expect(aligned).toEqual({ status: 'resume', page: 9 })
      expect(session.value?.active).toBe(true)
    } finally {
      reauthenticating.value = false
    }
  })

  it('rejects tampered non-comic sources or path traversal sourceIds and isolates anonymous guests from curator', () => {
    const { role, userId } = useAuth()
    const { session, resolveColdStartResumeTarget, recordSession } = useReadingSession()

    session.value = {
      userId: 'curator',
      source: '../auth',
      sourceId: 'logout',
      page: 2,
      totalPages: 20,
      updatedAt: Date.now(),
      active: true,
    }
    expect(resolveColdStartResumeTarget()).toBeNull()

    session.value = {
      userId: 'curator',
      source: 'jm',
      sourceId: '../../secret',
      page: 2,
      totalPages: 20,
      updatedAt: Date.now(),
      active: true,
    }
    expect(resolveColdStartResumeTarget()).toBeNull()

    // Curator session must not be exposed to an anonymous guest (role='guest', userId='')
    role.value = 'admin'
    userId.value = ''
    recordSession({
      source: 'jm',
      sourceId: 'curator_only',
      page: 5,
      totalPages: 20,
    })
    role.value = 'guest'
    userId.value = ''
    expect(resolveColdStartResumeTarget()).toBeNull()

    role.value = 'admin'
    userId.value = ''
  })
})
