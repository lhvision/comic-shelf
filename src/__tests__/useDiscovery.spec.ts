import { computed } from 'vue'
import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { useDiscovery } from '@/composables/useDiscovery'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useLibraryStore } from '@/stores/library'
import { api, notifySessionReset } from '@/api/client'
import type { DiscoveryFeed, DiscoveryItem } from '@/types'

describe('useDiscovery', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    vi.restoreAllMocks()
  })

  it('loads weekly ranking successfully', async () => {
    const mockFeed: DiscoveryFeed = {
      timeframe: 'week',
      updated_at: '2026-08-26 00:00:00',
      items: [
        {
          id: 'JM1001',
          source_id: '1001',
          source: 'jm',
          title: 'Top Weekly Manga',
          author: 'Artist A',
          category: 'Single',
          in_library: false,
        },
      ],
    }

    vi.spyOn(api, 'discoveryRanking').mockResolvedValueOnce(mockFeed)

    const { timeframe, feed, loading, loadRanking } = useDiscovery()
    expect(timeframe.value).toBe('week')
    expect(feed.value).toBeNull()

    await loadRanking('week', false)

    expect(loading.value).toBe(false)
    expect(feed.value?.items.length).toBe(1)
    expect(feed.value?.items[0]?.title).toBe('Top Weekly Manga')
  })

  it('ingests comic into library immutably without mutating passed item in place', async () => {
    const item: DiscoveryItem = {
      id: 'JM1002',
      source_id: '1002',
      source: 'jm',
      title: 'Monthly Gem',
      author: 'Artist B',
      category: 'Single',
      in_library: false,
    }

    vi.spyOn(api, 'discoveryRanking').mockResolvedValueOnce({
      source: 'jm',
      timeframe: 'month',
      updated_at: '2026-08-26 00:00:00',
      items: [item],
    })
    vi.spyOn(api, 'importComic').mockResolvedValueOnce({
      meta: {
        source: 'jm',
        source_id: '1002',
        display_id: 'JM1002',
        title: 'Monthly Gem',
        authors: ['Artist B'],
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
        cover_count: 4,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      from_cache: false,
      prefetched: 0,
      warnings: [],
    })

    const { feed, loadRanking, ingestComic } = useDiscovery()
    await loadRanking('jm', 'month', false)
    await ingestComic(item)

    expect(feed.value?.items[0]?.in_library).toBe(true)
    expect(item.in_library).toBe(false)
  })

  it('switches between jm and picacg sources and clears stale feed', async () => {
    const jmFeed: DiscoveryFeed = {
      source: 'jm',
      timeframe: 'week',
      updated_at: '2026-08-26 00:00:00',
      items: [
        {
          id: 'jm_1001',
          source_id: '1001',
          source: 'jm',
          title: 'JM Manga',
          author: 'Artist A',
          category: 'Single',
          in_library: false,
        },
      ],
    }

    const picaFeed: DiscoveryFeed = {
      source: 'picacg',
      timeframe: 'day',
      updated_at: '2026-09-19 12:00:00',
      items: [
        {
          id: 'picacg_6aa41d',
          source_id: '6aa41d',
          source: 'picacg',
          title: 'PicAcg Daily Top',
          author: 'Artist P',
          category: 'Doujin',
          in_library: false,
        },
      ],
    }

    const spy = vi.spyOn(api, 'discoveryRanking').mockImplementation(async (src, _tf) => {
      if (src === 'picacg') return picaFeed
      return jmFeed
    })

    const { source, timeframe, feed, loadRanking } = useDiscovery()

    // 1. Load JM weekly
    await loadRanking('jm', 'week', false)
    expect(source.value).toBe('jm')
    expect(feed.value?.source).toBe('jm')
    expect(feed.value?.items[0]?.title).toBe('JM Manga')

    // 2. Switch to PicAcg daily
    await loadRanking('picacg', 'day', false)
    expect(source.value).toBe('picacg')
    expect(timeframe.value).toBe('day')
    expect(feed.value?.source).toBe('picacg')
    expect(feed.value?.items[0]?.title).toBe('PicAcg Daily Top')
    expect(spy).toHaveBeenCalledTimes(2)

    // 3. Call loadRanking with undefined timeframe and refresh=true
    await loadRanking(undefined, true)
    expect(spy).toHaveBeenLastCalledWith('picacg', 'day', true, expect.any(Object))
  })

  it('immutably updates shallowRef feed on ingest, syncs across cached timeframes, and invalidates on library/session events', async () => {
    const makeItem = (inLib = false): DiscoveryItem => ({
      id: 'JM2001',
      source_id: '2001',
      source: 'jm',
      title: 'Shared Trending Comic',
      author: 'Artist C',
      category: 'Single',
      in_library: inLib,
    })

    const rankingSpy = vi.spyOn(api, 'discoveryRanking').mockImplementation(async (_src, tf) => ({
      source: 'jm',
      timeframe: tf ?? 'week',
      updated_at: '2026-12-07 00:00:00',
      items: [makeItem(false)],
    }))
    vi.spyOn(api, 'importComic').mockResolvedValueOnce({
      meta: {
        source: 'jm',
        source_id: '2001',
        display_id: 'JM2001',
        title: 'Shared Trending Comic',
        authors: ['Artist C'],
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
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      from_cache: false,
      prefetched: 0,
      warnings: [],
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

    const { feed, loadRanking, ingestComic } = useDiscovery()
    const inLibraryCount = computed(
      () => (feed.value?.items ?? []).filter((it) => it.in_library).length,
    )

    // Populate both day & week caches
    await loadRanking('jm', 'day', false)
    await loadRanking('jm', 'week', false)
    expect(rankingSpy).toHaveBeenCalledTimes(2)
    expect(inLibraryCount.value).toBe(0)

    // Ingesting updates shallowRef feed reference so computed inLibraryCount reacts immediately
    const prevFeedRef = feed.value
    await ingestComic(feed.value!.items[0]!)
    expect(feed.value).not.toBe(prevFeedRef)
    expect(inLibraryCount.value).toBe(1)

    // Switching back to cached 'day' reflects synced in_library=true without refetching
    await loadRanking('jm', 'day', false)
    expect(rankingSpy).toHaveBeenCalledTimes(2)
    expect(inLibraryCount.value).toBe(1)

    // Library delete event invalidates discovery cache and forces refetch
    const { lastLibraryEvent } = useSystemEvents()
    lastLibraryEvent.value = { action: 'delete', source: 'jm', source_id: '2001', timestamp: 1 }
    await loadRanking('jm', 'day', false)
    expect(rankingSpy).toHaveBeenCalledTimes(3)

    // Session reset clears feed and cached rankings
    const libraryStore = useLibraryStore()
    libraryStore.catalogVersion += 1
    notifySessionReset()
    expect(feed.value).toBeNull()
    await loadRanking('jm', 'day', false)
    expect(rankingSpy).toHaveBeenCalledTimes(4)
  })

  it('drops ingestComic side effects when session resets while importComic is in flight', async () => {
    const libraryStore = useLibraryStore()
    const markCachingSpy = vi.spyOn(libraryStore, 'markCaching')
    const loadSpy = vi.spyOn(libraryStore, 'load').mockResolvedValue()
    const broadcastSpy = vi.spyOn(useSystemEvents(), 'broadcastLocalChange')

    const importDeferred = Promise.withResolvers<Awaited<ReturnType<typeof api.importComic>>>()
    vi.spyOn(api, 'importComic').mockReturnValueOnce(importDeferred.promise)

    const { ingestComic } = useDiscovery()
    const pending = ingestComic({
      id: 'JM3001',
      source_id: '3001',
      source: 'jm',
      title: 'Reset Race Comic',
      author: 'Artist',
      category: 'Single',
      in_library: false,
    })

    notifySessionReset()

    importDeferred.resolve({
      meta: {
        source: 'jm',
        source_id: '3001',
        display_id: 'JM3001',
        title: 'Reset Race Comic',
        authors: [],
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
        cover_count: 1,
        source_url: '',
        pages: [],
        imported_at: '',
        last_checked_at: '',
        raw: {},
      },
      from_cache: false,
      background: true,
      prefetched: 0,
      warnings: [],
    })
    await pending

    expect(markCachingSpy).not.toHaveBeenCalled()
    expect(loadSpy).not.toHaveBeenCalled()
    expect(broadcastSpy).not.toHaveBeenCalled()
  })
})
