/**
 * @file useComicDetail.spec.ts
 * @description 回归测试：详情占位态标识（isPlaceholder）、无离线详情失败报错（loadError）与离线降级行为。
 */

import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, ref } from 'vue'
import { useLibraryStore } from '@/stores/library'
import { useComicDetail, type UseComicDetailOptions } from '@/composables/useComicDetail'
import { api, ApiError, clearApiDetailCache } from '@/api/client'
import * as offlineDb from '@/utils/offlineDb'
import type { ComicDetail, LibrarySummary } from '@/types'

function mountUseComicDetail(options: UseComicDetailOptions) {
  let result!: ReturnType<typeof useComicDetail>
  const wrapper = mount(
    defineComponent({
      setup() {
        result = useComicDetail(options)
        return () => null
      },
    }),
  )
  return { ...result, unmount: () => wrapper.unmount() }
}

const toastSpy = vi.fn<(message: string, type?: string) => void>()

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ toast: toastSpy }),
}))

vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({
    userId: ref('curator'),
    isGuest: ref(false),
    canWrite: ref(true),
  }),
}))

vi.mock('@/composables/useSystemEvents', () => ({
  useSystemEvents: () => ({
    lastLibraryEvent: ref(null),
    beginTask: vi.fn<() => void>(),
    endTask: vi.fn<() => void>(),
    broadcastLocalChange: vi.fn<() => void>(),
  }),
  getTaskId: {
    liveCache: () => 'library:live-cache',
  },
}))

function makeSummary(overrides: Partial<LibrarySummary> = {}): LibrarySummary {
  return {
    source: 'jm',
    source_id: '286368',
    display_id: 'JM286368',
    title: 'DRAWING',
    authors: ['林達永'],
    works: [],
    actors: [],
    tags: ['连载'],
    favorite: false,
    hidden_from_guest: false,
    page_count: 100,
    views: '4.5M',
    likes: '214K',
    uploaded_at: '2021-10-22',
    published_at: '2021-10-22',
    updated_at: '2026-11-27',
    imported_at: '2026-01-01T00:00:00Z',
    cover_paths: ['/api/library/jm/286368/covers/1/file.webp'],
    cached_pages: 100,
    cover_count: 1,
    chapter_titles: ['第 1 话', '第 2 话'],
    auto_update_interval_days: 0,
    ...overrides,
  }
}

function makeRealDetail(): ComicDetail {
  return {
    meta: {
      source: 'jm',
      source_id: '286368',
      display_id: 'JM286368',
      title: 'DRAWING',
      authors: ['林達永'],
      works: [],
      actors: [],
      tags: ['连载'],
      description: '真实简介',
      uploader: null,
      page_count: 4,
      cover_count: 1,
      cover_indices: [],
      pages: [
        { index: 1, file: '00001.webp', ext: '.webp', cached: true, chapter: '101' },
        { index: 2, file: '00002.webp', ext: '.webp', cached: true, chapter: '101' },
        { index: 3, file: '00001.webp', ext: '.webp', cached: true, chapter: '102' },
        { index: 4, file: '00002.webp', ext: '.webp', cached: true, chapter: '102' },
      ],
      chapters: [
        { id: '101', index: 1, title: '第 1 话', page_count: 2, start: 1 },
        { id: '102', index: 2, title: '第 2 话', page_count: 2, start: 3 },
      ],
      views: '4.5M',
      likes: '214K',
      comment_count: 0,
      favorite: false,
      hidden_from_guest: false,
      auto_update_interval_days: 0,
      source_url: 'https://18comic.vip/album/286368',
      published_at: '2021-10-22',
      updated_at: '2026-11-27',
      imported_at: '2026-01-01T00:00:00Z',
      last_checked_at: '2026-01-01T00:00:00Z',
      raw: {},
    },
    cached_pages: 4,
    cache_complete: true,
    cover_paths: ['/api/library/jm/286368/covers/1/file.webp'],
  }
}

describe('useComicDetail placeholder & error handling', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
    toastSpy.mockReset()
  })

  it('starts in placeholder mode from shelf summary and transitions cleanly once detail loads', async () => {
    const store = useLibraryStore()
    store.items = [makeSummary()]

    const realDetail = makeRealDetail()
    vi.spyOn(api, 'detail').mockResolvedValue(realDetail)
    vi.spyOn(api, 'cacheJob').mockResolvedValue({
      source: 'jm',
      source_id: '286368',
      running: false,
      done: true,
      total: 0,
      prefetched: 0,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })

    const { detail, isPlaceholder, loadError, load, unmount } = mountUseComicDetail({
      source: ref('jm'),
      sourceId: ref('286368'),
    })

    expect(isPlaceholder.value).toBe(true)
    expect(loadError.value).toBe('')
    expect(detail.value?.meta.auto_update_interval_days).toBe(0)

    await load()

    expect(isPlaceholder.value).toBe(false)
    expect(loadError.value).toBe('')
    expect(detail.value?.meta.chapters?.[0]?.page_count).toBe(2)
    unmount()
  })

  it('surfaces loadError and toast instead of silently freezing on placeholder when detail fetch fails without offline copy', async () => {
    const store = useLibraryStore()
    store.items = [makeSummary()]
    vi.spyOn(store, 'getOrFetchOfflineDetail').mockResolvedValue(null)
    vi.spyOn(api, 'detail').mockRejectedValue(new Error('请求超时'))

    const { isPlaceholder, loadError, load, unmount } = mountUseComicDetail({
      source: ref('jm'),
      sourceId: ref('286368'),
    })

    await load()

    expect(isPlaceholder.value).toBe(true)
    expect(loadError.value).toBe('请求超时')
    expect(toastSpy).toHaveBeenCalledWith('请求超时', 'error')
    unmount()
  })

  it('clears placeholder and error when falling back to real IndexedDB offline detail', async () => {
    const store = useLibraryStore()
    store.items = [makeSummary()]
    const offlineCopy = makeRealDetail()
    vi.spyOn(store, 'getOrFetchOfflineDetail').mockResolvedValue(offlineCopy)
    vi.spyOn(api, 'detail').mockRejectedValue(new Error('Failed to fetch'))

    const onFallback = vi.fn<(detail: ComicDetail) => void>()
    const { detail, isPlaceholder, loadError, load, unmount } = mountUseComicDetail({
      source: ref('jm'),
      sourceId: ref('286368'),
      onFallback,
    })

    await load()

    expect(isPlaceholder.value).toBe(false)
    expect(loadError.value).toBe('')
    expect(detail.value?.meta.description).toBe('真实简介')
    expect(onFallback).toHaveBeenCalledWith(offlineCopy)
    expect(toastSpy).not.toHaveBeenCalled()
    unmount()
  })

  it('hydrates synchronously with isPlaceholder=false on frame 1 when hover prefetch already resolved', async () => {
    clearApiDetailCache()
    const store = useLibraryStore()
    store.items = [makeSummary()]
    const real = makeRealDetail()

    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify(real), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    try {
      // 模拟首页 ComicCard 悬停预取：写入 memoizedDetail 但未写入 store.detailCache
      await api.detail('jm', '286368')
      expect(store.getDetail('jm', '286368')).toBeUndefined()

      const { detail, isPlaceholder, unmount } = mountUseComicDetail({
        source: ref('jm'),
        sourceId: ref('286368'),
      })

      expect(isPlaceholder.value).toBe(false)
      expect(detail.value?.meta.description).toBe('真实简介')
      expect(detail.value?.meta.chapters?.[0]?.page_count).toBe(2)
      unmount()
    } finally {
      globalThis.fetch = originalFetch
      clearApiDetailCache()
    }
  })

  it('skips offline fallback and evicts stale detail cache on 403/404/401 ApiError', async () => {
    const store = useLibraryStore()
    const real = makeRealDetail()
    store.items = [makeSummary()]
    store.setDetail(real)

    const offlineSpy = vi.spyOn(store, 'getOrFetchOfflineDetail').mockResolvedValue(real)
    const removeSpy = vi.spyOn(store, 'removeDetail')
    const deleteIdbSpy = vi.spyOn(offlineDb, 'deleteCachedComicDetail').mockResolvedValue()
    vi.spyOn(api, 'detail').mockRejectedValueOnce(new ApiError(403, '仅馆长可见'))

    const onError = vi.fn<(err: unknown) => void>()
    const { detail, isPlaceholder, loadError, load, unmount } = mountUseComicDetail({
      source: ref('jm'),
      sourceId: ref('286368'),
      onError,
    })

    await load()

    expect(offlineSpy).not.toHaveBeenCalled()
    expect(removeSpy).toHaveBeenCalledWith('jm', '286368')
    expect(deleteIdbSpy).toHaveBeenCalledWith('jm', '286368')
    expect(detail.value).toBeNull()
    expect(isPlaceholder.value).toBe(false)
    expect(loadError.value).toBe('仅馆长可见')
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }))

    // 401 同样不得降级读取离线缓存，但保留 IDB 离线数据
    deleteIdbSpy.mockClear()
    vi.spyOn(api, 'detail').mockRejectedValueOnce(new ApiError(401, '未授权'))
    await load()
    expect(offlineSpy).not.toHaveBeenCalled()
    expect(deleteIdbSpy).not.toHaveBeenCalled()
    expect(detail.value).toBeNull()
    unmount()
  })
})
