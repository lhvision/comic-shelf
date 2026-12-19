import { describe, expect, it, beforeEach, vi } from 'vite-plus/test'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { useLibraryStore } from '@/stores/library'
import { useAuth } from '@/composables/useAuth'
import { api, ApiError, notifySessionReset } from '@/api/client'
import * as offlineDb from '@/utils/offlineDb'
import type {
  ComicDetail,
  LibraryFacetsResponse,
  LibraryPageResponse,
  LibrarySummary,
} from '@/types'

describe('useLibraryStore offline resilience', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    const { authRequired, authenticated, role, userId, checking } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    checking.value = false
    vi.restoreAllMocks()
  })

  it('hydrates items from offline snapshot when initial load is offline', async () => {
    const mockSnapshot: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '999',
        display_id: '999',
        title: 'Offline Comic',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        page_count: 15,
        cover_count: 1,
        cover_paths: ['/cover.jpg'],
        cached_pages: 15,
        views: '10',
        likes: '2',
        favorite: true,
        hidden_from_guest: false,
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
    ]

    vi.spyOn(offlineDb, 'getShelfSnapshot').mockResolvedValue({
      key: 'shelf_default',
      items: mockSnapshot,
      facets: null,
      providers: [],
      timestamp: Date.now(),
    })

    vi.spyOn(api, 'library').mockRejectedValue(new TypeError('Failed to fetch'))
    vi.spyOn(api, 'libraryFacets').mockRejectedValue(new TypeError('Failed to fetch'))

    const store = useLibraryStore()
    await store.load()

    expect(store.items).toHaveLength(1)
    expect(store.items[0]?.title).toBe('Offline Comic')
    expect(store.isOffline).toBe(true)
    expect(store.error).toBe('') // Does not expose loud error when offline snapshot exists
  })

  it('saves shelf snapshot when load succeeds with default status=all params', async () => {
    const mockBooks: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Online Comic',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        page_count: 10,
        cover_count: 1,
        cover_paths: ['/cover.jpg'],
        cached_pages: 10,
        views: '10',
        likes: '2',
        favorite: false,
        hidden_from_guest: false,
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
    ]

    const saveSpy = vi.spyOn(offlineDb, 'saveShelfSnapshot').mockResolvedValue()
    vi.spyOn(api, 'library').mockResolvedValue({
      items: mockBooks,
      total: 1,
      page: 1,
      page_size: 60,
      has_more: false,
    })
    vi.spyOn(api, 'libraryFacets').mockResolvedValue({
      stats: { total_books: 1, total_pages: 10, cached_pages: 10 },
      top_tags: [],
    })

    const store = useLibraryStore()
    await store.load(false, { status: 'all', sort: 'recent' })

    expect(saveSpy).toHaveBeenCalledTimes(1)
    expect(saveSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        items: mockBooks,
      }),
    )
  })

  it('synthesizes items from cached comic details when shelf snapshot is empty', async () => {
    vi.spyOn(offlineDb, 'getShelfSnapshot').mockResolvedValue(null)
    vi.spyOn(offlineDb, 'getAllCachedComicDetails').mockResolvedValue([
      {
        meta: {
          source: 'jm',
          source_id: '628005',
          display_id: 'JM628005',
          title: 'Direct Read Comic',
          authors: ['Artist A'],
          works: [],
          actors: [],
          tags: ['Action'],
          description: '',
          uploader: '',
          page_count: 249,
          cover_count: 1,
          cover_indices: [],
          pages: [],
          views: '500',
          likes: '50',
          comment_count: 0,
          favorite: false,
          hidden_from_guest: false,
          source_url: '',
          published_at: '2026-01-01',
          updated_at: '2026-01-01',
          imported_at: '2026-01-01',
          last_checked_at: '2026-01-01',
          raw: {},
        },
        cached_pages: 249,
        cache_complete: true,
        cover_paths: ['/cover.jpg'],
      },
    ])

    vi.spyOn(api, 'library').mockRejectedValue(new TypeError('Failed to fetch'))
    vi.spyOn(api, 'libraryFacets').mockRejectedValue(new TypeError('Failed to fetch'))

    const store = useLibraryStore()
    await store.load()

    expect(store.items).toHaveLength(1)
    expect(store.items[0]?.title).toBe('Direct Read Comic')
    expect(store.items[0]?.cached_pages).toBe(249)
    expect(store.isOffline).toBe(true)
  })

  it('merges newly read cached details into existing snapshot', async () => {
    const existingSnapshotBook: LibrarySummary = {
      source: 'jm',
      source_id: '100',
      display_id: '100',
      title: 'Existing Shelf Comic',
      authors: [],
      works: [],
      actors: [],
      tags: [],
      page_count: 20,
      cover_count: 1,
      cover_paths: ['/cover.jpg'],
      cached_pages: 20,
      views: '10',
      likes: '2',
      favorite: false,
      hidden_from_guest: false,
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
    }

    vi.spyOn(offlineDb, 'getShelfSnapshot').mockResolvedValue({
      key: 'shelf_default',
      items: [existingSnapshotBook],
      facets: null,
      providers: [],
      timestamp: Date.now(),
    })

    vi.spyOn(offlineDb, 'getAllCachedComicDetails').mockResolvedValue([
      {
        meta: {
          source: 'jm',
          source_id: '200',
          display_id: 'JM200',
          title: 'Newly Read Offline Comic',
          authors: [],
          works: [],
          actors: [],
          tags: [],
          description: '',
          uploader: '',
          page_count: 50,
          cover_count: 1,
          cover_indices: [],
          pages: [],
          views: '0',
          likes: '0',
          comment_count: 0,
          favorite: false,
          hidden_from_guest: false,
          source_url: '',
          published_at: '',
          updated_at: '',
          imported_at: '',
          last_checked_at: '',
          raw: {},
        },
        cached_pages: 50,
        cache_complete: true,
        cover_paths: ['/cover2.jpg'],
      },
    ])

    vi.spyOn(api, 'library').mockRejectedValue(new TypeError('Failed to fetch'))
    vi.spyOn(api, 'libraryFacets').mockRejectedValue(new TypeError('Failed to fetch'))

    const store = useLibraryStore()
    await store.load()

    expect(store.items).toHaveLength(2)
    const titles = store.items.map((i) => i.title)
    expect(titles).toContain('Existing Shelf Comic')
    expect(titles).toContain('Newly Read Offline Comic')
  })

  it('filters out hidden_from_guest items when hydrating offline snapshot for guest users', async () => {
    const publicBook: LibrarySummary = {
      source: 'jm',
      source_id: 'pub-1',
      display_id: 'pub-1',
      title: 'Public Book',
      authors: [],
      works: [],
      actors: [],
      tags: [],
      page_count: 10,
      cover_count: 1,
      cover_paths: ['/cover.jpg'],
      cached_pages: 10,
      views: '0',
      likes: '0',
      favorite: false,
      hidden_from_guest: false,
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
    }

    const hiddenBook: LibrarySummary = {
      source: 'jm',
      source_id: 'priv-1',
      display_id: 'priv-1',
      title: 'Hidden Book',
      authors: [],
      works: [],
      actors: [],
      tags: [],
      page_count: 10,
      cover_count: 1,
      cover_paths: ['/cover.jpg'],
      cached_pages: 10,
      views: '0',
      likes: '0',
      favorite: false,
      hidden_from_guest: true,
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
    }

    vi.spyOn(offlineDb, 'getShelfSnapshot').mockResolvedValue({
      key: 'shelf_guest:user-1',
      items: [publicBook, hiddenBook],
      facets: null,
      providers: [],
      timestamp: Date.now(),
    })

    vi.spyOn(offlineDb, 'getAllCachedComicDetails').mockResolvedValue([
      {
        meta: {
          source: 'jm',
          source_id: 'hidden-detail',
          display_id: 'hidden-detail',
          title: 'Hidden Detail',
          authors: [],
          works: [],
          actors: [],
          tags: [],
          description: '',
          uploader: '',
          page_count: 10,
          cover_count: 1,
          cover_indices: [],
          pages: [],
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
        cached_pages: 10,
        cache_complete: true,
        cover_paths: [],
      },
    ])

    const store = useLibraryStore()
    const result = await store.hydrateFromOfflineSnapshot('guest:user-1')

    expect(result).toBe(true)
    expect(store.items).toHaveLength(1)
    expect(store.items[0]?.source_id).toBe('pub-1')
    expect(store.items.some((i) => i.hidden_from_guest)).toBe(false)
  })

  it('preserves source query in loadFacets when recovering from offline with store.load(true)', async () => {
    const store = useLibraryStore()
    const facetsSpy = vi.spyOn(api, 'libraryFacets').mockResolvedValue({
      stats: { total_books: 1, total_pages: 10, cached_pages: 10 },
      top_tags: [],
    })
    vi.spyOn(api, 'library').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 20,
      has_more: false,
    })

    // 1. Initial load with specific source (e.g. copymanga)
    await store.load(false, { source: 'copymanga' })
    expect(facetsSpy).toHaveBeenLastCalledWith(
      'copymanga',
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    // 2. Offline recovery triggers store.load(true) without params
    await store.load(true)
    expect(facetsSpy).toHaveBeenLastCalledWith(
      'copymanga',
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('does not overwrite full shelf snapshot when reloading parameterlessly under filtered source/query state or during auth check', async () => {
    const store = useLibraryStore()
    const saveSpy = vi.spyOn(offlineDb, 'saveShelfSnapshot').mockResolvedValue()
    vi.spyOn(api, 'libraryFacets').mockResolvedValue({
      stats: { total_books: 1, total_pages: 10, cached_pages: 10 },
      top_tags: [],
    })
    vi.spyOn(api, 'library').mockResolvedValue({
      items: [
        {
          source: 'jm',
          source_id: 'filtered-1',
          display_id: 'filtered-1',
          title: 'JM Only Comic',
          authors: [],
          works: [],
          actors: [],
          tags: [],
          page_count: 10,
          cover_count: 1,
          cover_paths: [],
          cached_pages: 10,
          views: '0',
          likes: '0',
          favorite: false,
          hidden_from_guest: false,
          uploaded_at: '',
          published_at: '',
          updated_at: '',
          imported_at: '',
        },
      ],
      total: 1,
      page: 1,
      page_size: 24,
      has_more: false,
    })

    // Filtered by source -> parameterless store.load(true) still carries currentParams.source
    await store.load(false, { source: 'jm' })
    await store.load(true)
    expect(saveSpy).not.toHaveBeenCalled()

    // Clear filter, but auth is checking -> still must not persist shelf_default
    const { checking } = useAuth()
    checking.value = true
    await store.load(false, { source: '' })
    expect(saveSpy).not.toHaveBeenCalled()
    checking.value = false
  })

  it('aborts superseded concurrent loadFacets calls and drops out-of-order stale facets', async () => {
    const store = useLibraryStore()
    const slowJm = Promise.withResolvers<LibraryFacetsResponse>()
    const fastPica = Promise.withResolvers<LibraryFacetsResponse>()
    let firstSignal: AbortSignal | undefined

    vi.spyOn(api, 'libraryFacets')
      .mockImplementationOnce((_src, _bypass, opts) => {
        firstSignal = opts?.signal
        return slowJm.promise
      })
      .mockImplementationOnce(() => fastPica.promise)

    const p1 = store.loadFacets('jm')
    const p2 = store.loadFacets('picacg')
    expect(firstSignal?.aborted).toBe(true)

    fastPica.resolve({
      stats: { total_books: 5, total_pages: 50, cached_pages: 50 },
      top_tags: [['PicaTag', 5]],
    })
    await p2
    expect(store.facets?.stats.total_books).toBe(5)

    // Stale first response resolves late -> must be dropped
    slowJm.resolve({
      stats: { total_books: 99, total_pages: 990, cached_pages: 990 },
      top_tags: [['JmTag', 99]],
    })
    await p1
    expect(store.facets?.stats.total_books).toBe(5)
  })

  it('drops getOrFetchOfflineDetail result if session resets while awaiting IndexedDB', async () => {
    const store = useLibraryStore()
    const deferred = Promise.withResolvers<ComicDetail | null>()
    vi.spyOn(offlineDb, 'getComicDetail').mockReturnValueOnce(deferred.promise)

    const lookup = store.getOrFetchOfflineDetail('jm', 'secret-id', 'curator')
    notifySessionReset()

    deferred.resolve({
      meta: {
        source: 'jm',
        source_id: 'secret-id',
        display_id: 'secret-id',
        title: 'Secret',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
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
      cached_pages: 1,
      cache_complete: true,
      cover_paths: [],
    })

    expect(await lookup).toBeNull()
    expect(store.getDetail('jm', 'secret-id')).toBeUndefined()
  })

  it('aborts and discards stale loadMore response when filter changes mid-flight', async () => {
    const store = useLibraryStore()
    const makeItem = (source: 'jm' | 'picacg', id: string): LibrarySummary => ({
      source,
      source_id: id,
      display_id: id,
      title: `Book ${id}`,
      authors: [],
      works: [],
      actors: [],
      tags: [],
      page_count: 10,
      cover_count: 1,
      cover_paths: [],
      cached_pages: 10,
      views: '0',
      likes: '0',
      favorite: false,
      hidden_from_guest: false,
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
    })

    store.items = [makeItem('picacg', 'p1')]
    store.hasMore = true
    store.page = 1

    const loadMoreDeferred = Promise.withResolvers<LibraryPageResponse>()
    let capturedLoadMoreSignal: AbortSignal | undefined
    vi.spyOn(api, 'library')
      .mockImplementationOnce((_params, opts) => {
        capturedLoadMoreSignal = opts?.signal
        return loadMoreDeferred.promise
      })
      .mockResolvedValueOnce({
        items: [makeItem('jm', 'j1')],
        page: 1,
        page_size: 24,
        total: 1,
        has_more: false,
      })

    const moreTask = store.loadMore()
    expect(store.loadingMore).toBe(true)

    // User switches source filter to 'jm' while unfiltered loadMore is still in flight
    await store.loadItems(false, false, { source: 'jm' })
    expect(capturedLoadMoreSignal?.aborted).toBe(true)
    expect(store.loadingMore).toBe(false)

    // Stale unfiltered page-2 resolves late -> must NOT append into filtered 'jm' list
    loadMoreDeferred.resolve({
      items: [makeItem('picacg', 'stale-p2')],
      page: 2,
      page_size: 24,
      total: 99,
      has_more: true,
    })
    await moreTask

    expect(store.items.map((i) => i.source_id)).toEqual(['j1'])
    expect(store.total).toBe(1)
    expect(store.hasMore).toBe(false)
  })

  it('breaks loadAll loop immediately on API failure or zero-progress page without infinite looping', async () => {
    const store = useLibraryStore()
    store.items = [
      {
        source: 'jm',
        source_id: 'initial',
        display_id: 'initial',
        title: 'Initial',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        page_count: 10,
        cover_count: 1,
        cover_paths: [],
        cached_pages: 10,
        views: '0',
        likes: '0',
        favorite: false,
        hidden_from_guest: false,
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
    ]
    store.hasMore = true
    store.page = 1

    // 1. Server 500 error stops loop after 1 attempt
    const libSpy = vi.spyOn(api, 'library').mockRejectedValue(new ApiError(500, 'Server Error'))
    await store.loadAll(240)
    expect(libSpy).toHaveBeenCalledTimes(1)
    expect(store.loadingMore).toBe(false)

    // 2. Duplicate/empty page with has_more=true also terminates instead of looping forever
    libSpy.mockReset()
    libSpy.mockResolvedValue({
      items: [],
      page: 2,
      page_size: 24,
      total: 100,
      has_more: true,
    })
    await store.loadAll(240)
    expect(libSpy).toHaveBeenCalledTimes(1)
  })

  it('suppresses store.error on ApiError(401) even when detail text omits 401/未授权', async () => {
    const store = useLibraryStore()
    vi.spyOn(api, 'library').mockRejectedValueOnce(new ApiError(401, '访问需要通行口令'))

    await store.loadItems(false, false)
    expect(store.error).toBe('')
  })

  it('debounces optimistic snapshot persistence and cancels pending timer on session reset', () => {
    vi.useFakeTimers()
    try {
      const saveSpy = vi.spyOn(offlineDb, 'saveShelfSnapshot').mockResolvedValue()
      const store = useLibraryStore()
      store.items = [
        {
          source: 'jm',
          source_id: '555',
          display_id: '555',
          title: 'Optimistic Book',
          authors: [],
          works: [],
          actors: [],
          tags: [],
          page_count: 10,
          cover_count: 1,
          cover_paths: [],
          cached_pages: 10,
          views: '0',
          likes: '0',
          favorite: false,
          hidden_from_guest: false,
          uploaded_at: '',
          published_at: '',
          updated_at: '',
          imported_at: '',
        },
      ]

      store.setFavoriteLocal('jm', '555', true, 'curator')
      vi.advanceTimersByTime(500)
      expect(saveSpy).not.toHaveBeenCalled()

      // Second update within 800ms resets timer and passes latest uid
      store.setReadingProgressLocal('jm', '555', 3, 'curator')
      vi.advanceTimersByTime(799)
      expect(saveSpy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(saveSpy).toHaveBeenCalledTimes(1)
      expect(saveSpy).toHaveBeenCalledWith(
        'curator',
        expect.objectContaining({
          items: expect.arrayContaining([
            expect.objectContaining({ source_id: '555', favorite: true, last_page: 3 }),
          ]),
        }),
      )

      // Session reset cancels pending snapshot persist timer
      saveSpy.mockClear()
      store.setFavoriteLocal('jm', '555', false, 'curator')
      notifySessionReset()
      vi.advanceTimersByTime(1000)
      expect(saveSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('auto-dismisses importMessage with reactive delay and keeps sticky message when autoDismissMs <= 0', () => {
    vi.useFakeTimers()
    try {
      const store = useLibraryStore()

      store.setImportMessage('已收录', 1500)
      expect(store.importMessage).toBe('已收录')
      vi.advanceTimersByTime(1499)
      expect(store.importMessage).toBe('已收录')
      vi.advanceTimersByTime(1)
      expect(store.importMessage).toBe('')

      // Sticky message (autoDismissMs <= 0) cancels previous timer and stays visible
      store.setImportMessage('临时提示', 1000)
      store.setImportMessage('常驻提示', 0)
      vi.advanceTimersByTime(10000)
      expect(store.importMessage).toBe('常驻提示')

      store.setImportMessage('')
      expect(store.importMessage).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })
})
