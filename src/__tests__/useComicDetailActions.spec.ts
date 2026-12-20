import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, nextTick, ref } from 'vue'
import { toggleComicFavorite, useComicDetailActions } from '@/composables/useComicDetailActions'
import { MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useToast } from '@/composables/useToast'
import { useLibraryStore } from '@/stores/library'
import { api, notifySessionReset } from '@/api/client'
import type { Chapter, ComicDetail, ComicSource } from '@/types'

describe('useComicDetailActions entry animation rAF cleanup and modal error recovery', () => {
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame

  beforeEach(() => {
    setActivePinia(createTestPinia())
  })

  afterEach(() => {
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancelRaf
    vi.restoreAllMocks()
  })

  it('cancels pending double-rAF callbacks on re-entry and unmount, and recovers from modal load error', async () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    const cancelSpy = vi.fn<(id: number) => void>((id: number) => {
      callbacks.delete(id)
    })
    globalThis.requestAnimationFrame = vi.fn<(cb: FrameRequestCallback) => number>(
      (cb: FrameRequestCallback) => {
        const id = nextId++
        callbacks.set(id, cb)
        return id
      },
    )
    globalThis.cancelAnimationFrame = cancelSpy

    const isPlaceholder = ref(true)
    const detail = ref<ComicDetail | null>(null)
    const chapters = ref<Chapter[]>([])
    const toastState = useToast()
    const beforeErrorCount = toastState.toasts.value.filter((t) => t.tone === 'error').length

    let exposed!: ReturnType<typeof useComicDetailActions>
    const Host = defineComponent({
      setup() {
        exposed = useComicDetailActions({
          source: ref<ComicSource>('jm'),
          sourceId: ref('1001'),
          detail,
          chapters,
          lastReadPage: ref(0),
          chapterForPage: () => null,
          load: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
          isPlaceholder,
        })
        return () => null
      },
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'library', component: { template: '<div />' } },
        { path: '/comic/:source/:sourceId', name: 'comic-detail', component: Host },
      ],
    })
    await router.push('/comic/jm/1001')
    await router.isReady()

    const wrapper = mount(
      defineComponent({
        template: '<router-view />',
      }),
      {
        global: { plugins: [router] },
      },
    )

    expect(exposed.suppressIndexEntry.value).toBe(true)

    // 1. 占位态 -> 真实态：排入外层 rAF
    isPlaceholder.value = false
    await nextTick()
    expect(callbacks.size).toBe(1)
    const firstOuterId = Array.from(callbacks.keys())[0]!

    // 切到另一本漫画重新回到占位态：必须取消前一本挂起的 rAF，防止早 1 帧错误释放
    isPlaceholder.value = true
    await nextTick()
    expect(cancelSpy).toHaveBeenCalledWith(firstOuterId)
    expect(callbacks.size).toBe(0)
    expect(exposed.suppressIndexEntry.value).toBe(true)

    // 2. 再次进入真实态并在两帧内正常释放
    isPlaceholder.value = false
    await nextTick()
    const outerId = Array.from(callbacks.keys())[0]!
    callbacks.get(outerId)!(16)
    callbacks.delete(outerId)
    expect(exposed.suppressIndexEntry.value).toBe(true)

    const innerId = Array.from(callbacks.keys())[0]!
    callbacks.get(innerId)!(32)
    callbacks.delete(innerId)
    expect(exposed.suppressIndexEntry.value).toBe(false)

    // 3. 弹窗异步加载失败时，复位 open 与 mountedModals 并弹出错误提示
    exposed.editOpen.value = true
    await nextTick()
    expect(exposed.mountedModals.edit).toBe(true)

    exposed.onModalLoadError('edit')
    expect(exposed.editOpen.value).toBe(false)
    expect(exposed.mountedModals.edit).toBe(false)
    expect(toastState.toasts.value.filter((t) => t.tone === 'error').length).toBeGreaterThan(
      beforeErrorCount,
    )
    expect(
      toastState.toasts.value.some(
        (t) => t.tone === 'error' && t.text === MODAL_LOAD_ERROR_MESSAGE,
      ),
    ).toBe(true)

    // 4. 卸载时清理任何挂起 rAF
    isPlaceholder.value = true
    await nextTick()
    isPlaceholder.value = false
    await nextTick()
    const unmountRafId = Array.from(callbacks.keys())[0]!
    wrapper.unmount()
    expect(cancelSpy).toHaveBeenCalledWith(unmountRafId)
  })

  it('optimistically updates favorite, broadcasts on success, and rolls back detail & libraryStore on failure', async () => {
    const store = useLibraryStore()
    store.items = [
      {
        source: 'jm',
        source_id: '1001',
        display_id: '1001',
        title: 'Fav Comic',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 10,
        cached_pages: 10,
        cover_count: 1,
        cover_paths: [],
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
    ]

    const detail = ref<ComicDetail | null>({
      meta: {
        source: 'jm',
        source_id: '1001',
        display_id: '1001',
        title: 'Fav Comic',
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
    })

    const broadcastSpy = vi.spyOn(useSystemEvents(), 'broadcastLocalChange')
    const setFavoriteSpy = vi
      .spyOn(api, 'setFavorite')
      .mockResolvedValueOnce({ ok: true, favorite: true })
      .mockRejectedValueOnce(new Error('Network fail'))

    await toggleComicFavorite({ source: 'jm', sourceId: '1001', detail, userId: 'curator' })
    expect(detail.value?.meta.favorite).toBe(true)
    expect(store.byId('jm', '1001')?.favorite).toBe(true)
    expect(broadcastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'favorite_changed',
        source: 'jm',
        source_id: '1001',
        favorite: true,
      }),
    )

    broadcastSpy.mockClear()
    await expect(
      toggleComicFavorite({ source: 'jm', sourceId: '1001', detail, userId: 'curator' }),
    ).rejects.toThrow('Network fail')
    expect(setFavoriteSpy).toHaveBeenCalledTimes(2)
    expect(detail.value?.meta.favorite).toBe(true)
    expect(store.byId('jm', '1001')?.favorite).toBe(true)
    expect(broadcastSpy).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent toggleComicFavorite clicks and skips rollback after session reset', async () => {
    const store = useLibraryStore()
    store.items = [
      {
        source: 'jm',
        source_id: '2002',
        display_id: '2002',
        title: 'Race Comic',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 10,
        cached_pages: 10,
        cover_count: 1,
        cover_paths: [],
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
    ]

    const detail = ref<ComicDetail | null>({
      meta: {
        source: 'jm',
        source_id: '2002',
        display_id: '2002',
        title: 'Race Comic',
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
    })

    const deferred = Promise.withResolvers<{ ok: boolean; favorite: boolean }>()
    const favSpy = vi.spyOn(api, 'setFavorite').mockReturnValueOnce(deferred.promise)

    const first = toggleComicFavorite({ source: 'jm', sourceId: '2002', detail, userId: 'curator' })
    // Rapid second tap while first is in flight is ignored
    await toggleComicFavorite({ source: 'jm', sourceId: '2002', detail, userId: 'curator' })
    expect(favSpy).toHaveBeenCalledTimes(1)

    // Session reset fires before failure -> rollback must NOT mutate new session store
    const setFavLocalSpy = vi.spyOn(store, 'setFavoriteLocal')
    notifySessionReset()
    deferred.reject(new Error('401 after reset'))
    await expect(first).rejects.toThrow('401 after reset')
    expect(setFavLocalSpy).not.toHaveBeenCalled()
  })
})
