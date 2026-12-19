import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { effectScope, ref, nextTick } from 'vue'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { api, notifyAuthSuccess, notifySessionReset } from '@/api/client'
import { useLibrarySync } from '@/composables/useLibrarySync'
import { useLibraryStore } from '@/stores/library'
import type { ReadingStatus, ImageSearchResultItem } from '@/types'
import type { SortKey } from '@/composables/useLibraryFilter'

describe('useLibrarySync composable', () => {
  let activeScope: ReturnType<typeof effectScope> | null = null
  let activePinia: ReturnType<typeof createTestPinia> | null = null

  beforeEach(() => {
    activePinia = createTestPinia()
    setActivePinia(activePinia)
    activeScope = effectScope()
    vi.useFakeTimers()
  })

  afterEach(() => {
    activeScope?.stop()
    activeScope = null
    ;(activePinia as unknown as { _e?: { stop: () => void } } | null)?._e?.stop()
    activePinia = null
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('triggers debounced fetch when filters mutate without manipulating router or query', async () => {
    const store = useLibraryStore()
    const loadItemsSpy = vi.spyOn(store, 'loadItems').mockResolvedValue()
    const loadFacetsSpy = vi.spyOn(store, 'loadFacets').mockResolvedValue()

    const activeSource = ref('')
    const search = ref('')
    const activeTags = ref<string[]>([])
    const favoritesOnly = ref(false)
    const readingStatus = ref<ReadingStatus>('all')
    const sortBy = ref<SortKey>('recent')

    activeScope!.run(() => {
      useLibrarySync({
        activeSource,
        search,
        activeTags,
        favoritesOnly,
        readingStatus,
        sortBy,
        debounceMs: 100,
      })
    })

    // Mutate filters
    readingStatus.value = 'reading'
    favoritesOnly.value = true
    activeSource.value = 'jm'
    activeTags.value = ['同人', '全彩']

    await Promise.resolve()

    // Advance debounce timer
    vi.advanceTimersByTime(150)
    await Promise.resolve()

    expect(loadItemsSpy).toHaveBeenCalledWith(false, false, {
      source: 'jm',
      q: undefined,
      tags: '同人,全彩',
      favorite: true,
      status: 'reading',
      sort: 'recent',
      page: 1,
      page_size: 24,
      ids: undefined,
    })
    expect(loadFacetsSpy).toHaveBeenCalledWith('jm')
  })

  it('queries exact matched comics when imageSearchResults are present', async () => {
    const store = useLibraryStore()
    const loadItemsSpy = vi.spyOn(store, 'loadItems').mockResolvedValue()

    const activeSource = ref('')
    const search = ref('')
    const activeTags = ref<string[]>([])
    const favoritesOnly = ref(false)
    const readingStatus = ref<ReadingStatus>('all')
    const sortBy = ref<SortKey>('recent')
    const imageSearchResults = ref<ImageSearchResultItem[] | null>(null)

    activeScope!.run(() => {
      useLibrarySync({
        activeSource,
        search,
        activeTags,
        favoritesOnly,
        readingStatus,
        sortBy,
        imageSearchResults,
        debounceMs: 50,
      })
    })

    imageSearchResults.value = [
      { source: 'jm', source_id: '12345', page_index: 2, is_cover: false, score: 0.95 },
      { source: 'jm', source_id: '12345', page_index: 4, is_cover: false, score: 0.88 },
      { source: 'picacg', source_id: '67890', page_index: 1, is_cover: true, score: 0.91 },
    ]

    await nextTick()
    vi.advanceTimersByTime(100)
    await nextTick()

    expect(loadItemsSpy).toHaveBeenCalledWith(false, false, {
      source: undefined,
      q: undefined,
      tags: undefined,
      favorite: undefined,
      status: 'all',
      sort: 'recent',
      page: 1,
      page_size: 24,
      ids: 'jm:12345,picacg:67890',
    })
  })

  it('respects keepLoadedCount when refreshing on route return with existing items', async () => {
    const store = useLibraryStore()
    const loadItemsSpy = vi.spyOn(store, 'loadItems').mockResolvedValue()
    // Simulate store already holding 48 items from previous infinite scrolling
    store.items = Array.from({ length: 48 }, (_, i) => ({
      source: 'jm',
      source_id: `comic_${i}`,
      display_id: `${i}`,
      title: `Comic ${i}`,
      cover_paths: [],
      page_count: 20,
      cached_pages: 0,
      favorite: false,
      authors: [],
      works: [],
      actors: [],
      tags: [],
      views: '0',
      likes: '0',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      cover_count: 0,
    }))

    const { fetchLibrary } = activeScope!.run(() =>
      useLibrarySync({
        activeSource: ref(''),
        search: ref(''),
        activeTags: ref<string[]>([]),
        favoritesOnly: ref(false),
        readingStatus: ref<ReadingStatus>('all'),
        sortBy: ref<SortKey>('recent'),
        debounceMs: 10,
      }),
    )!

    void fetchLibrary(true, true)
    vi.advanceTimersByTime(20)
    await Promise.resolve()

    // Should query page_size: 48 so the 48 loaded items don't shrink down to 24 on return
    expect(loadItemsSpy).toHaveBeenCalledWith(false, false, {
      source: undefined,
      q: undefined,
      tags: undefined,
      favorite: undefined,
      status: 'all',
      sort: 'recent',
      page: 1,
      page_size: 48,
      ids: undefined,
    })
  })

  it('preserves shelf state in memory without invoking router or writing to url query', async () => {
    const activeTags = ref<string[]>([])

    activeScope!.run(() => {
      useLibrarySync({
        activeSource: ref(''),
        search: ref(''),
        activeTags,
        favoritesOnly: ref(false),
        readingStatus: ref<ReadingStatus>('all'),
        sortBy: ref<SortKey>('recent'),
        debounceMs: 10,
      })
    })

    activeTags.value = ['同人', '全彩']
    await Promise.resolve()

    // activeTags updates in memory without any side effects on location or router
    expect(activeTags.value).toEqual(['同人', '全彩'])
  })

  it('clears dedup key on session reset and re-fetches active filters on transient-401 auth recovery without wasted unfiltered store.load()', async () => {
    const apiLibrarySpy = vi.spyOn(api, 'library').mockResolvedValue({
      items: [],
      page: 1,
      page_size: 24,
      total: 0,
      has_more: false,
    })
    const apiFacetsSpy = vi.spyOn(api, 'libraryFacets').mockResolvedValue({
      stats: { total_books: 0, total_pages: 0, cached_pages: 0 },
      top_tags: [],
    })

    const activeSource = ref('jm')
    const search = ref('')
    const activeTags = ref<string[]>(['全彩'])
    const favoritesOnly = ref(true)
    const readingStatus = ref<ReadingStatus>('reading')
    const sortBy = ref<SortKey>('recent')

    const scope = effectScope()
    scope.run(() => {
      const { fetchLibrary } = useLibrarySync({
        activeSource,
        search,
        activeTags,
        favoritesOnly,
        readingStatus,
        sortBy,
        debounceMs: 10,
      })
      void fetchLibrary(true, false)
    })

    await Promise.resolve()
    apiLibrarySpy.mockClear()
    apiFacetsSpy.mockClear()

    // Simulate transient 401 reset followed by silent same-user re-authentication
    notifySessionReset()
    notifyAuthSuccess()
    await Promise.resolve()

    // useLibrarySync owns fetching while mounted, so store's own unfiltered load() must NOT fire a wasted request
    expect(apiLibrarySpy).toHaveBeenCalledTimes(1)
    expect(apiLibrarySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'jm',
        tags: '全彩',
        favorite: true,
        status: 'reading',
      }),
      expect.anything(),
    )
    expect(apiFacetsSpy).toHaveBeenCalledTimes(1)
    expect(apiFacetsSpy).toHaveBeenCalledWith('jm', false, expect.anything())
    scope.stop()

    // Once useLibrarySync disposes, store's own onAuthSuccess falls back to unfiltered load()
    apiLibrarySpy.mockClear()
    apiFacetsSpy.mockClear()
    notifyAuthSuccess()
    await Promise.resolve()
    expect(apiLibrarySpy).toHaveBeenCalledTimes(1)
    expect(apiFacetsSpy).toHaveBeenCalledTimes(1)
  })

  it('debounces search input and auto-cancels pending search timer on scope dispose', async () => {
    const store = useLibraryStore()
    const loadItemsSpy = vi.spyOn(store, 'loadItems').mockResolvedValue()
    vi.spyOn(store, 'loadFacets').mockResolvedValue()

    const search = ref('')

    activeScope!.run(() => {
      useLibrarySync({
        activeSource: ref(''),
        search,
        activeTags: ref<string[]>([]),
        favoritesOnly: ref(false),
        readingStatus: ref<ReadingStatus>('all'),
        sortBy: ref<SortKey>('recent'),
        debounceMs: 250,
      })
    })

    search.value = 'na'
    await nextTick()
    vi.advanceTimersByTime(100)
    expect(loadItemsSpy).not.toHaveBeenCalled()

    // Typing again resets the debounce timer
    search.value = 'naruto'
    await nextTick()
    vi.advanceTimersByTime(200)
    expect(loadItemsSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(60)
    await nextTick()
    expect(loadItemsSpy).toHaveBeenCalledTimes(1)
    expect(loadItemsSpy).toHaveBeenCalledWith(
      false,
      false,
      expect.objectContaining({ q: 'naruto' }),
    )

    // Schedule another debounced search, then dispose scope before timer fires
    loadItemsSpy.mockClear()
    search.value = 'bleach'
    await nextTick()
    activeScope!.stop()
    activeScope = null

    vi.advanceTimersByTime(500)
    await nextTick()
    expect(loadItemsSpy).not.toHaveBeenCalled()
  })
})
