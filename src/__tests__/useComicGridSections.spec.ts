import { describe, expect, it, vi } from 'vite-plus/test'
import { effectScope, nextTick, ref } from 'vue'
import { useComicGridSections } from '@/composables/useComicGridSections'
import type { LibrarySummary } from '@/types'

function makeComic(id: number, completed = false): LibrarySummary {
  return {
    source: 'jm',
    source_id: String(id),
    display_id: `JM${id}`,
    title: `Comic ${id}`,
    page_count: 10,
    authors: [],
    works: [],
    actors: [],
    tags: [],
    favorite: false,
    views: '0',
    likes: '0',
    uploaded_at: '',
    published_at: '',
    updated_at: '',
    imported_at: '',
    cover_paths: [],
    cached_pages: 0,
    cover_count: 1,
    chapter_titles: [],
    last_page: completed ? 10 : 0,
  }
}

describe('useComicGridSections', () => {
  it('separates active/completed comics in recent sort and preserves raised brake threshold on pagination append', async () => {
    const items = ref<LibrarySummary[]>([
      ...Array.from({ length: 65 }, (_, i) => makeComic(i + 1, false)),
      makeComic(900, true),
    ])
    const loadingMore = ref(false)
    const hasMore = ref(true)
    const archiveOpen = ref(false)
    const activeCount = ref<number | undefined>(60)
    const archiveCount = ref<number | undefined>(undefined)
    const unifiedCount = ref<number | undefined>(undefined)
    const onLoadMore = vi.fn<() => void>()
    const onLoadAll = vi.fn<() => void>()

    const scope = effectScope()
    try {
      const grid = scope.run(() =>
        useComicGridSections({
          items,
          isRecentSort: true,
          loading: false,
          loadingMore,
          hasMore,
          batchStep: 12,
          brakeThreshold: 60,
          totalCount: () => items.value.length,
          gridWrapEl: ref(null),
          archiveDrawerEl: ref(null),
          activeSentinelEl: ref(null),
          unifiedSentinelEl: ref(null),
          archiveOpen,
          activeCount,
          archiveCount,
          unifiedCount,
          onLoadMore,
          onLoadAll,
        }),
      )!

      expect(grid.isSplitMode.value).toBe(true)
      expect(grid.completedCount.value).toBe(1)
      expect(grid.isBrakedActive.value).toBe(true)

      // 释放刹车后阈值提升至 84，再追加新一页不应把阈值重置回 60
      grid.handleContinueActive()
      expect(grid.isBrakedActive.value).toBe(false)

      loadingMore.value = true
      items.value = [
        ...items.value,
        ...Array.from({ length: 12 }, (_, i) => makeComic(100 + i, false)),
      ]
      await nextTick()
      loadingMore.value = false
      await nextTick()

      expect(grid.visibleActiveItems.value.length).toBeGreaterThan(60)
      expect(grid.isBrakedActive.value).toBe(false)
    } finally {
      scope.stop()
    }
  })

  it('cancels pending sentinel recheck rAF when effectScope disposes', async () => {
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame')
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(77)

    const loadingMore = ref(true)
    const scope = effectScope()
    scope.run(() =>
      useComicGridSections({
        items: ref([makeComic(1)]),
        isRecentSort: true,
        loading: false,
        loadingMore,
        hasMore: false,
        batchStep: 12,
        brakeThreshold: 60,
        totalCount: 1,
        gridWrapEl: ref(null),
        archiveDrawerEl: ref(null),
        activeSentinelEl: ref(null),
        unifiedSentinelEl: ref(null),
        archiveOpen: ref(false),
        activeCount: ref<number | undefined>(undefined),
        archiveCount: ref<number | undefined>(undefined),
        unifiedCount: ref<number | undefined>(undefined),
        onLoadMore: () => {},
        onLoadAll: () => {},
      }),
    )

    loadingMore.value = false
    await nextTick()

    scope.stop()
    expect(cancelSpy).toHaveBeenCalledWith(77)
  })
})
