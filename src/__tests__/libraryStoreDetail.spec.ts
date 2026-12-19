import { describe, expect, it, beforeEach } from 'vite-plus/test'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { notifyAuthSuccess } from '@/api/client'
import { useLibraryStore, createPlaceholderDetail, createSummaryFromDetail } from '@/stores/library'
import type { ComicDetail } from '@/types'

function makeMockDetail(sourceId: string): ComicDetail {
  return {
    meta: {
      source: 'jm',
      source_id: sourceId,
      display_id: sourceId,
      title: `Comic ${sourceId}`,
      authors: [],
      works: [],
      actors: [],
      tags: [],
      description: '',
      uploader: null,
      page_count: 10,
      cover_count: 1,
      cover_indices: [],
      pages: [],
      chapters: [],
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
    cached_pages: 0,
    cache_complete: false,
    cover_paths: [],
  }
}

describe('useLibraryStore detailCache', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
  })

  it('stores and retrieves comic details by source and sourceId', () => {
    const store = useLibraryStore()
    const detail = makeMockDetail('123')

    expect(store.getDetail('jm', '123')).toBeUndefined()
    store.setDetail(detail)
    expect(store.getDetail('jm', '123')).toEqual(detail)
  })

  it('removes detail from cache using removeDetail', () => {
    const store = useLibraryStore()
    const detail = makeMockDetail('456')

    store.setDetail(detail)
    expect(store.getDetail('jm', '456')).toBeDefined()

    store.removeDetail('jm', '456')
    expect(store.getDetail('jm', '456')).toBeUndefined()
  })

  it('enforces LRU capacity limit of 20 items', () => {
    const store = useLibraryStore()

    // Insert 25 details
    for (let i = 1; i <= 25; i++) {
      store.setDetail(makeMockDetail(String(i)))
    }

    // Oldest items (1..5) should have been evicted
    for (let i = 1; i <= 5; i++) {
      expect(store.getDetail('jm', String(i))).toBeUndefined()
    }

    // Newest items (6..25) should be present
    for (let i = 6; i <= 25; i++) {
      expect(store.getDetail('jm', String(i))).toBeDefined()
    }
  })

  it('refreshes recency on cache hit so least-recently-used detail is evicted', () => {
    const store = useLibraryStore()
    for (let i = 1; i <= 20; i++) {
      store.setDetail(makeMockDetail(String(i)))
    }

    // Access oldest item so it becomes most recently used
    expect(store.getDetail('jm', '1')).toBeDefined()
    store.setDetail(makeMockDetail('21'))

    expect(store.getDetail('jm', '1')).toBeDefined()
    expect(store.getDetail('jm', '2')).toBeUndefined()
    expect(store.getDetail('jm', '21')).toBeDefined()
  })

  it('clears LRU access order when auth success resets the detail cache', () => {
    const store = useLibraryStore()
    const releaseSyncOwner = store.registerSyncOwner()
    try {
      for (let i = 1; i <= 20; i++) {
        store.setDetail(makeMockDetail(`old-${i}`))
      }

      notifyAuthSuccess()

      for (let i = 1; i <= 21; i++) {
        store.setDetail(makeMockDetail(`new-${i}`))
      }

      expect(store.getDetail('jm', 'new-1')).toBeUndefined()
      expect(store.getDetail('jm', 'new-2')).toBeDefined()
      expect(store.getDetail('jm', 'new-21')).toBeDefined()
    } finally {
      releaseSyncOwner()
    }
  })

  it('updates last_page and sets read_updated_at epoch timestamp in setReadingProgressLocal', () => {
    const store = useLibraryStore()
    const nowBefore = Math.floor(Date.now() / 1000)

    store.items = [
      {
        source: 'jm',
        source_id: '999',
        display_id: '999',
        title: 'Test Progress',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        hidden_from_guest: false,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 5,
        cover_count: 1,
        page_count: 30,
        last_page: 0,
      },
    ]

    store.setReadingProgressLocal('jm', '999', 15)

    const updated = store.items.find((i) => i.source_id === '999')
    expect(updated).toBeDefined()
    expect(updated?.last_page).toBe(15)
    expect(updated?.read_updated_at).toBeGreaterThanOrEqual(nowBefore)
  })

  it('preserves auto_update_interval_days in createPlaceholderDetail and createSummaryFromDetail', () => {
    const placeholder = createPlaceholderDetail({
      source: 'jm',
      source_id: '286368',
      display_id: 'JM286368',
      title: 'Retired Series',
      authors: [],
      works: [],
      actors: [],
      tags: [],
      favorite: false,
      hidden_from_guest: false,
      views: '0',
      likes: '0',
      uploaded_at: '',
      published_at: '',
      updated_at: '2024-01-01',
      imported_at: '2024-01-01T00:00:00Z',
      cover_paths: [],
      cached_pages: 62,
      cover_count: 4,
      page_count: 62,
      chapter_titles: ['第 1 话', '第 2 话'],
      auto_update_interval_days: 0,
    })

    expect(placeholder.meta.auto_update_interval_days).toBe(0)

    const roundtripSummary = createSummaryFromDetail(placeholder)
    expect(roundtripSummary.auto_update_interval_days).toBe(0)
  })

  it('immutably updates cached_pages via setCachedPagesLocal and setDetail without mutating prior references', () => {
    const store = useLibraryStore()
    store.items = [
      {
        source: 'jm',
        source_id: '777',
        display_id: '777',
        title: 'Immutable Test',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        hidden_from_guest: false,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 2,
        cover_count: 1,
        page_count: 10,
      },
    ]

    const initialListRef = store.items
    const initialItemRef = store.items[0]!

    // Short-circuit when unchanged
    store.setCachedPagesLocal('jm', '777', 2)
    expect(store.items).toBe(initialListRef)

    // Immutable update when changed
    store.setCachedPagesLocal('jm', '777', 6)
    expect(store.items).not.toBe(initialListRef)
    expect(store.items[0]).not.toBe(initialItemRef)
    expect(initialItemRef.cached_pages).toBe(2)
    expect(store.items[0]?.cached_pages).toBe(6)

    // setDetail also updates immutably
    const beforeDetailList = store.items
    const detail = makeMockDetail('777')
    detail.cached_pages = 10
    store.setDetail(detail, undefined, false)
    expect(store.items).not.toBe(beforeDetailList)
    expect(store.items[0]?.cached_pages).toBe(10)
  })
})
