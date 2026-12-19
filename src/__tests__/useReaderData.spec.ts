import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { defineComponent, reactive, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { useReaderData, type UseReaderDataReturn } from '@/composables/useReaderData'
import { useReaderSync } from '@/composables/useReaderSync'
import { useLibraryStore } from '@/stores/library'
import { useAuth } from '@/composables/useAuth'
import { SESSION_KEY, useReadingSession } from '@/composables/useReadingSession'
import { api, ApiError, notifyAuthSuccess, notifySessionReset } from '@/api/client'
import * as offlineDb from '@/utils/offlineDb'
import type { ComicDetail } from '@/types'

const mockPush = vi.fn<(_url: string) => Promise<void>>()
const mockReplace = vi.fn<(_url: string) => Promise<void>>()
const mockRouteParams = reactive<Record<string, string>>({ source: 'jm', sourceId: '123' })
const mockRouteQuery = reactive<Record<string, string | undefined>>({ chapter: undefined })

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRoute: () => ({
      params: mockRouteParams,
      query: mockRouteQuery,
    }),
    useRouter: () => ({
      push: mockPush,
      replace: mockReplace,
    }),
  }
})

const mockToast = vi.fn<(_msg: string, _type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}))

describe('useReaderData', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    vi.restoreAllMocks()
    mockPush.mockReset()
    mockReplace.mockReset()
    mockToast.mockReset()
    mockRouteParams.source = 'jm'
    mockRouteParams.sourceId = '123'
    mockRouteQuery.chapter = undefined
    localStorage.clear()
    const { clearSession, resumeOnLaunch } = useReadingSession()
    clearSession()
    resumeOnLaunch.value = true
  })

  it('loads detail on mount and triggers onLoaded callback', async () => {
    const mockDetail: ComicDetail = {
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Sample Book',
        authors: ['Sample Author'],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 10,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 4,
        source_url: '',
        pages: Array.from({ length: 10 }, (_, i) => ({
          index: i + 1,
          file: `${i + 1}.webp`,
          ext: 'webp',
          chapter: '',
          cached: true,
        })),
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 10,
      cache_complete: true,
      cover_paths: ['/cover-1.webp'],
    }

    vi.spyOn(api, 'detail').mockResolvedValueOnce(mockDetail)

    let loadingDuringOnLoaded: boolean | undefined
    const onLoadedMock = vi.fn<(_data: ComicDetail) => void>((_data) => {
      loadingDuringOnLoaded = hookResult.loading.value
    })
    let hookResult!: UseReaderDataReturn

    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData({
          onLoaded: onLoadedMock,
        })
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    expect(loadingDuringOnLoaded).toBe(false)
    expect(hookResult.loading.value).toBe(false)
    expect(hookResult.detail.value?.meta.title).toBe('Sample Book')
    expect(onLoadedMock).toHaveBeenCalledWith(mockDetail)

    wrapper.unmount()
  })

  it('handles API error with toast and redirects to comic detail view', async () => {
    vi.spyOn(api, 'detail').mockRejectedValueOnce(new Error('Network failure'))

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    expect(hookResult.loading.value).toBe(false)
    expect(mockToast).toHaveBeenCalledWith('Network failure', 'error')
    expect(mockReplace).toHaveBeenCalledWith({
      name: 'comic-detail',
      params: { source: 'jm', sourceId: '123' },
    })

    wrapper.unmount()
  })

  it('instantly renders cached detail and silently preserves it if background API fails', async () => {
    const store = useLibraryStore()
    const cachedDetail: ComicDetail = {
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Cached Book',
        authors: ['Cached Author'],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 5,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: Array.from({ length: 5 }, (_, i) => ({
          index: i + 1,
          file: `${i + 1}.webp`,
          ext: 'webp',
          chapter: '',
          cached: true,
        })),
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 5,
      cache_complete: true,
      cover_paths: ['/cover-1.webp'],
    }
    store.setDetail(cachedDetail)

    vi.spyOn(api, 'detail').mockRejectedValueOnce(new Error('Background offline error'))

    let hookResult!: UseReaderDataReturn
    const onLoadedMock = vi.fn<(_data: ComicDetail) => void>()
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData({ onLoaded: onLoadedMock })
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    // 首次挂载即命中内存缓存，loading 为 false，detail 立即就绪
    expect(hookResult.loading.value).toBe(false)
    expect(hookResult.detail.value?.meta.title).toBe('Cached Book')
    expect(onLoadedMock).toHaveBeenCalledWith(cachedDetail)

    await flushPromises()

    // 后台接口报错后静默保活，未中断阅读或重定向
    expect(hookResult.loading.value).toBe(false)
    expect(hookResult.detail.value?.meta.title).toBe('Cached Book')
    expect(mockToast).not.toHaveBeenCalled()
    expect(mockReplace).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('computes backTarget and executes backToDetail', () => {
    mockRouteParams.source = 'jm'
    mockRouteParams.sourceId = '999'
    mockRouteQuery.chapter = 'ch-5'

    let hookResult!: UseReaderDataReturn

    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)

    expect(hookResult.backTarget.value).toBe('/comic/jm/999/chapter/ch-5')
    hookResult.backToDetail()
    expect(mockReplace).toHaveBeenCalledWith('/comic/jm/999/chapter/ch-5')

    wrapper.unmount()
  })

  it('canonicalizes chapter scope when opening multi-chapter comic without query', async () => {
    mockRouteParams.source = 'jm'
    mockRouteParams.sourceId = 'multi-ch'
    mockRouteQuery.chapter = undefined

    const multiDetail: ComicDetail = {
      meta: {
        source: 'jm',
        source_id: 'multi-ch',
        display_id: 'multi-ch',
        title: 'Multi Chapter Comic',
        authors: ['Author'],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 50,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
        chapters: [
          { id: 'ch1', index: 1, title: 'Chapter 1', page_count: 20, start: 1 },
          { id: 'ch2', index: 2, title: 'Chapter 2', page_count: 30, start: 21 },
        ],
      },
      cached_pages: 50,
      cache_complete: true,
      cover_paths: ['/cover.webp'],
    }

    vi.spyOn(api, 'detail').mockResolvedValueOnce(multiDetail)

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    expect(hookResult.scopeId.value).toBe('ch1')
    expect(mockReplace).toHaveBeenCalledWith({
      query: {
        chapter: 'ch1',
      },
    })

    wrapper.unmount()
  })

  it('preserves existing chapter query without canonicalization override', async () => {
    mockRouteParams.source = 'jm'
    mockRouteParams.sourceId = 'multi-ch'
    mockRouteQuery.chapter = 'ch2'

    const multiDetail: ComicDetail = {
      meta: {
        source: 'jm',
        source_id: 'multi-ch',
        display_id: 'multi-ch',
        title: 'Multi Chapter Comic',
        authors: ['Author'],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 50,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
        chapters: [
          { id: 'ch1', index: 1, title: 'Chapter 1', page_count: 20, start: 1 },
          { id: 'ch2', index: 2, title: 'Chapter 2', page_count: 30, start: 21 },
        ],
      },
      cached_pages: 50,
      cache_complete: true,
      cover_paths: ['/cover.webp'],
    }

    vi.spyOn(api, 'detail').mockResolvedValueOnce(multiDetail)

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    expect(hookResult.scopeId.value).toBe('ch2')
    // mockReplace should NOT have been called with canonicalize
    expect(mockReplace).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('clears stale detail on uncached comic switch to avoid permanent loading deadlock, and evicts on 403/404', async () => {
    const store = useLibraryStore()
    const makeDetail = (id: string): ComicDetail => ({
      meta: {
        source: 'jm',
        source_id: id,
        display_id: id,
        title: `Book ${id}`,
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 5,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 5,
      cache_complete: true,
      cover_paths: [],
    })

    const bookA = makeDetail('A')
    store.setDetail(bookA)
    mockRouteParams.source = 'jm'
    mockRouteParams.sourceId = 'A'

    const detailSpy = vi
      .spyOn(api, 'detail')
      .mockResolvedValueOnce(bookA)
      .mockRejectedValueOnce(new Error('Network down on B'))
    vi.spyOn(store, 'getOrFetchOfflineDetail').mockResolvedValue(null)

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()
    expect(hookResult.detail.value?.meta.source_id).toBe('A')

    // Switch to uncached comic B whose fetch fails: must clear A's detail and exit loading instead of deadlocking
    mockRouteParams.sourceId = 'B'
    await flushPromises()

    expect(hookResult.detail.value).toBeNull()
    expect(hookResult.loading.value).toBe(false)
    expect(mockToast).toHaveBeenCalledWith('Network down on B', 'error')
    expect(mockReplace).toHaveBeenCalledWith({
      name: 'comic-detail',
      params: { source: 'jm', sourceId: 'B' },
    })

    // 403 on a cached comic must evict cache, skip SWR keep-alive & offline fallback, and redirect
    mockToast.mockReset()
    mockReplace.mockReset()
    store.setDetail(bookA)
    const removeSpy = vi.spyOn(store, 'removeDetail')
    const deleteIdbSpy = vi.spyOn(offlineDb, 'deleteCachedComicDetail').mockResolvedValue()
    detailSpy.mockRejectedValueOnce(new ApiError(403, '无权查看'))

    mockRouteParams.sourceId = 'A'
    await flushPromises()

    expect(removeSpy).toHaveBeenCalledWith('jm', 'A')
    expect(deleteIdbSpy).toHaveBeenCalledWith('jm', 'A', expect.any(String))
    expect(hookResult.detail.value).toBeNull()
    expect(hookResult.loading.value).toBe(false)
    expect(mockToast).toHaveBeenCalledWith('无权查看', 'error')
    expect(mockReplace).toHaveBeenCalledWith({
      name: 'comic-detail',
      params: { source: 'jm', sourceId: 'A' },
    })

    wrapper.unmount()
  })

  it('ignores offline fallback if aborted while awaiting getOrFetchOfflineDetail', async () => {
    const store = useLibraryStore()
    const deferred = Promise.withResolvers<ComicDetail | null>()
    vi.spyOn(api, 'detail').mockRejectedValueOnce(new Error('Offline'))
    vi.spyOn(store, 'getOrFetchOfflineDetail').mockReturnValueOnce(deferred.promise)

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    // Unmount aborts controller while IDB lookup is still pending
    wrapper.unmount()

    deferred.resolve({
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Late Offline',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 1,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 1,
      cache_complete: true,
      cover_paths: [],
    })
    await flushPromises()

    expect(hookResult.detail.value).toBeNull()
  })

  it('drops in-flight detail on session reset and reloads in place without redirecting on transient 401 re-auth', async () => {
    const store = useLibraryStore()
    const { authRequired, authenticated, role, userId, reauthenticating } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    reauthenticating.value = false

    const makeDetail = (title: string): ComicDetail => ({
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title,
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 3,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 3,
      cache_complete: true,
      cover_paths: [],
    })

    // 1. Transient 401 while silent re-auth is in flight must NOT redirect away
    const detailSpy = vi
      .spyOn(api, 'detail')
      .mockImplementationOnce(async () => {
        reauthenticating.value = true
        throw new ApiError(401, 'Session expired')
      })
      .mockResolvedValueOnce(makeDetail('Recovered After Reauth'))

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()
    expect(mockReplace).not.toHaveBeenCalled()
    expect(mockToast).not.toHaveBeenCalled()

    reauthenticating.value = false
    notifyAuthSuccess()
    await flushPromises()
    expect(hookResult.detail.value?.meta.title).toBe('Recovered After Reauth')

    // 2. Real http.ts 401 order: notifySessionReset() runs synchronously before reauthenticating=true;
    //    loading must stay true during silent re-auth and settle to false if re-auth fails
    const reauthReloadDeferred = Promise.withResolvers<ComicDetail>()
    detailSpy.mockReturnValueOnce(reauthReloadDeferred.promise)
    notifySessionReset()
    reauthenticating.value = true
    expect(hookResult.detail.value).toBeNull()
    expect(hookResult.loading.value).toBe(true)

    notifyAuthSuccess()
    reauthenticating.value = false
    expect(hookResult.loading.value).toBe(true)
    reauthReloadDeferred.resolve(makeDetail('Recovered Real 401'))
    await flushPromises()
    expect(hookResult.detail.value?.meta.title).toBe('Recovered Real 401')
    expect(hookResult.loading.value).toBe(false)

    // If silent re-auth fails (reauthenticating -> false, authenticated -> false), loading settles cleanly to false
    reauthenticating.value = true
    notifySessionReset()
    expect(hookResult.loading.value).toBe(true)
    reauthenticating.value = false
    authenticated.value = false
    role.value = 'unauthorized'
    expect(hookResult.loading.value).toBe(false)
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'

    // 3. Session reset while a reload is in flight must drop the stale response
    const staleDeferred = Promise.withResolvers<ComicDetail>()
    detailSpy.mockReturnValueOnce(staleDeferred.promise)
    const setDetailSpy = vi.spyOn(store, 'setDetail')
    const reloadTask = hookResult.loadDetail()
    notifySessionReset()
    staleDeferred.resolve(makeDetail('Stale Curator Book'))
    await reloadTask
    expect(hookResult.detail.value).toBeNull()
    expect(setDetailSpy).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('aligns cold-start resume page and chapter in parallel with detail load without flashing stale page', async () => {
    const readingSession = useReadingSession()
    readingSession.recordSession({
      source: 'jm',
      sourceId: '123',
      page: 2,
      totalPages: 20,
    })
    expect(readingSession.resolveColdStartResumeTarget()).toBe('/comic/jm/123/read/2')

    const multiChapterDetail: ComicDetail = {
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Multi Chapter Resume',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 20,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: Array.from({ length: 20 }, (_, i) => ({
          index: i + 1,
          file: `${i + 1}.webp`,
          ext: 'webp',
          chapter: i < 10 ? 'ch1' : 'ch2',
          cached: true,
        })),
        chapters: [
          { id: 'ch1', index: 1, title: '第1话', page_count: 10, start: 1 },
          { id: 'ch2', index: 2, title: '第2话', page_count: 10, start: 11 },
        ],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 20,
      cache_complete: true,
      cover_paths: [],
    }

    mockRouteParams.page = '2'
    vi.spyOn(api, 'detail').mockResolvedValueOnce(multiChapterDetail)
    const progressSpy = vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 16,
      total_pages: 20,
      updated_at: 5000,
    })

    const onLoadedSpy = vi.fn<(_data: ComicDetail, _initialPage?: number) => void>()
    let hookResult!: UseReaderDataReturn

    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData({ onLoaded: onLoadedSpy })
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    expect(hookResult.aligningResume.value).toBe(true)
    await flushPromises()

    // useLastRead skips its duplicate initial fetch when cold-start alignment owns progress probe
    expect(progressSpy).toHaveBeenCalledTimes(1)
    expect(hookResult.aligningResume.value).toBe(false)
    expect(hookResult.loading.value).toBe(false)
    expect(hookResult.scopeId.value).toBe('ch2')
    expect(mockReplace).toHaveBeenCalledWith({
      name: 'reader',
      params: { source: 'jm', sourceId: '123', page: 16 },
      query: { chapter: 'ch2' },
    })
    expect(onLoadedSpy).toHaveBeenCalledWith(multiChapterDetail, 16)
    expect(mockToast).toHaveBeenCalledWith('已为您恢复上次在读：第 16 页', 'info')

    delete mockRouteParams.page
    wrapper.unmount()
  })

  it('redirects back to shelf without invoking onLoaded or flashing empty viewport when cold-start alignment sees comic finished elsewhere', async () => {
    const readingSession = useReadingSession()
    readingSession.recordSession({
      source: 'jm',
      sourceId: '123',
      page: 5,
      totalPages: 20,
    })
    readingSession.resolveColdStartResumeTarget()

    vi.spyOn(api, 'detail').mockResolvedValueOnce({
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Finished Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 20,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 20,
      cache_complete: true,
      cover_paths: [],
    })
    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 20,
      total_pages: 20,
      updated_at: 6000,
    })

    const onLoadedSpy = vi.fn<() => void>()
    let hookResult!: UseReaderDataReturn

    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData({ onLoaded: onLoadedSpy })
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    expect(onLoadedSpy).not.toHaveBeenCalled()
    expect(hookResult.detail.value).toBeNull()
    expect(hookResult.loading.value).toBe(true)
    expect(hookResult.aligningResume.value).toBe(true)
    expect(mockReplace).toHaveBeenCalledWith('/')
    expect(JSON.parse(localStorage.getItem(SESSION_KEY) || '{}').active).toBe(false)

    wrapper.unmount()
  })

  it('suppresses premature resume toast and prevents session resurrection via useReaderSync on 403/404 cold-start detail failure', async () => {
    const readingSession = useReadingSession()
    readingSession.recordSession({
      source: 'jm',
      sourceId: '123',
      page: 5,
      totalPages: 20,
    })
    readingSession.resolveColdStartResumeTarget()

    vi.spyOn(api, 'getReadingProgress').mockResolvedValue({
      ok: true,
      last_page: 14,
      total_pages: 20,
      updated_at: 4000,
    })
    vi.spyOn(api, 'detail').mockRejectedValueOnce(new ApiError(404, 'Comic not found'))
    vi.spyOn(offlineDb, 'deleteCachedComicDetail').mockResolvedValue()

    let hookResult!: UseReaderDataReturn
    let deactivateSession!: () => void
    const currentPage = ref(5)

    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        const sync = useReaderSync({
          source: hookResult.source,
          sourceId: hookResult.sourceId,
          detail: hookResult.detail,
          currentPage,
          lastRead: hookResult.lastRead,
          clearActiveComic: vi.fn<() => void>(),
          applyComicPreferences: vi.fn<() => void>(),
          preloadAround: vi.fn<() => void>(),
          suspendSync: hookResult.aligningResume,
        })
        deactivateSession = sync.deactivateSession
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()

    expect(mockToast).not.toHaveBeenCalledWith('已为您恢复上次在读：第 14 页', 'info')
    expect(mockToast).toHaveBeenCalledWith('Comic not found', 'error')
    expect(hookResult.loading.value).toBe(true)
    expect(hookResult.aligningResume.value).toBe(true)
    expect(mockReplace).toHaveBeenCalledWith('/')
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()

    // Simulate ReaderView onBeforeRouteLeave -> deactivateSession() and unmount
    deactivateSession()
    wrapper.unmount()

    expect(readingSession.session.value).toBeNull()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })

  it('deactivates active cold-start session when reader explicitly leaves before alignment settles', async () => {
    const readingSession = useReadingSession()
    readingSession.recordSession({
      source: 'jm',
      sourceId: '123',
      page: 5,
      totalPages: 20,
    })
    readingSession.resolveColdStartResumeTarget()

    const detailDeferred = Promise.withResolvers<ComicDetail>()
    const progressDeferred = Promise.withResolvers<{
      ok: boolean
      last_page: number
      total_pages: number
      updated_at: number
    }>()
    vi.spyOn(api, 'detail').mockReturnValueOnce(detailDeferred.promise)
    vi.spyOn(api, 'getReadingProgress').mockReturnValueOnce(progressDeferred.promise)

    let deactivateSession!: () => void
    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        const sync = useReaderSync({
          source: hookResult.source,
          sourceId: hookResult.sourceId,
          detail: hookResult.detail,
          currentPage: ref(5),
          lastRead: hookResult.lastRead,
          clearActiveComic: vi.fn<() => void>(),
          applyComicPreferences: vi.fn<() => void>(),
          preloadAround: vi.fn<() => void>(),
          suspendSync: hookResult.aligningResume,
        })
        deactivateSession = sync.deactivateSession
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    expect(hookResult.aligningResume.value).toBe(true)

    // Reader clicks Back while alignment is still in-flight: must mark session inactive
    deactivateSession()
    wrapper.unmount()
    expect(readingSession.session.value?.active).toBe(false)

    // Late alignment completion must NOT reactivate the deactivated session
    progressDeferred.resolve({ ok: true, last_page: 12, total_pages: 20, updated_at: 5000 })
    await flushPromises()
    expect(readingSession.session.value?.active).toBe(false)
  })

  it('reloads detail in place when cold-start alignment aborts due to in-flight silent reauthentication', async () => {
    const { authRequired, authenticated, role, userId, reauthenticating } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest:1'

    const readingSession = useReadingSession()
    readingSession.recordSession({
      source: 'jm',
      sourceId: '123',
      page: 5,
      totalPages: 20,
    })
    readingSession.resolveColdStartResumeTarget()

    // Simulate background silent re-auth already active when ReaderView mounts
    reauthenticating.value = true
    const detailSpy = vi.spyOn(api, 'detail').mockResolvedValue({
      meta: {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Reauthenticated Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        page_count: 20,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      cached_pages: 20,
      cache_complete: true,
      cover_paths: [],
    })

    let hookResult!: UseReaderDataReturn
    const TestComponent = defineComponent({
      setup() {
        hookResult = useReaderData()
        return () => null
      },
    })

    const wrapper = mount(TestComponent)
    await flushPromises()
    expect(hookResult.loading.value).toBe(true)
    expect(mockReplace).not.toHaveBeenCalled()

    reauthenticating.value = false
    notifyAuthSuccess()
    await flushPromises()

    expect(detailSpy).toHaveBeenCalledTimes(2)
    expect(hookResult.loading.value).toBe(false)
    expect(hookResult.detail.value?.meta.title).toBe('Reauthenticated Book')

    authRequired.value = false
    role.value = 'admin'
    userId.value = ''
    wrapper.unmount()
  })
})
