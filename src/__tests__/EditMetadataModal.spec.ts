import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import EditMetadataModal from '@/components/detail/EditMetadataModal.vue'
import type { ComicDetail, ComicMeta } from '@/types'

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

const mockBroadcastLocalChange = vi.fn<(...args: unknown[]) => void>()
vi.mock('@/composables/useSystemEvents', () => ({
  useSystemEvents: () => ({ broadcastLocalChange: mockBroadcastLocalChange }),
}))

const mockStoreLoad = vi.fn<() => Promise<void>>()
vi.mock('@/stores/library', () => ({
  useLibraryStore: () => ({ load: mockStoreLoad }),
}))

const mockUpdateMetadata = vi.fn<(...args: unknown[]) => Promise<ComicDetail>>()
const mockPurgeCoverRuntimeCache = vi.fn<() => Promise<void>>()
vi.mock('@/api/client', () => ({
  api: {
    updateMetadata: (...args: unknown[]) => mockUpdateMetadata(...args),
  },
  purgeCoverRuntimeCache: () => mockPurgeCoverRuntimeCache(),
}))

describe('EditMetadataModal', () => {
  const baseMeta: ComicMeta = {
    source: 'jm',
    source_id: '523607',
    display_id: 'JM523607',
    title: '测试藏书',
    authors: ['作者甲'],
    works: [],
    actors: [],
    tags: ['标签一'],
    description: '简介',
    uploader: null,
    page_count: 12,
    published_at: '2026-01-01',
    updated_at: '2026-01-01',
    views: '0',
    likes: '0',
    comment_count: 0,
    favorite: false,
    cover_count: 1,
    source_url: '',
    pages: [],
    imported_at: '2026-01-01',
    last_checked_at: '2026-01-01',
    raw: {},
    hidden_from_guest: false,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockStoreLoad.mockResolvedValue(undefined)
    mockPurgeCoverRuntimeCache.mockResolvedValue(undefined)
  })

  function mountModal(metaOverrides: Partial<ComicMeta> = {}) {
    const meta: ComicMeta = { ...baseMeta, ...metaOverrides }
    return mount(EditMetadataModal, {
      props: {
        open: true,
        meta,
      },
      global: {
        stubs: {
          Teleport: true,
          TagManager: true,
          CoverIndicesPicker: true,
          AppDropdown: true,
        },
      },
    })
  }

  it('awaits purgeCoverRuntimeCache() before store.load() and emit("saved") when hidden_from_guest flips false -> true', async () => {
    const events: string[] = []
    const purgeDeferred = Promise.withResolvers<void>()
    const updatedMeta: ComicMeta = { ...baseMeta, hidden_from_guest: true }

    mockUpdateMetadata.mockImplementation(async () => {
      events.push('updateMetadata')
      return { meta: updatedMeta, cached_pages: 0, cache_complete: false, cover_paths: [] }
    })
    mockPurgeCoverRuntimeCache.mockImplementation(() => {
      events.push('purgeStart')
      return purgeDeferred.promise.then(() => {
        events.push('purgeDone')
      })
    })
    mockStoreLoad.mockImplementation(async () => {
      events.push('storeLoad')
    })

    const wrapper = mountModal({ hidden_from_guest: false })
    const checkbox = wrapper.find<HTMLInputElement>('#edit-hidden-guest')
    await checkbox.setValue(true)

    await wrapper.find('form.edit-meta-form').trigger('submit')
    await flushPromises()
    await nextTick()

    // purgeCoverRuntimeCache 尚未 resolve 前，不得提前刷新书库或派发 saved
    expect(mockUpdateMetadata).toHaveBeenCalledTimes(1)
    expect(mockPurgeCoverRuntimeCache).toHaveBeenCalledTimes(1)
    expect(mockStoreLoad).not.toHaveBeenCalled()
    expect(wrapper.emitted('saved')).toBeUndefined()
    expect(events).toEqual(['updateMetadata', 'purgeStart'])

    purgeDeferred.resolve()
    await flushPromises()
    await nextTick()

    expect(mockStoreLoad).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('saved')).toEqual([[updatedMeta]])
    expect(events).toEqual(['updateMetadata', 'purgeStart', 'purgeDone', 'storeLoad'])
  })

  it('skips purgeCoverRuntimeCache() when hidden_from_guest remains false or flips true -> false', async () => {
    const updatedMeta: ComicMeta = { ...baseMeta, hidden_from_guest: false }
    mockUpdateMetadata.mockResolvedValue({
      meta: updatedMeta,
      cached_pages: 0,
      cache_complete: false,
      cover_paths: [],
    })

    // 1) false -> false
    const wrapper1 = mountModal({ hidden_from_guest: false })
    await wrapper1.find('form.edit-meta-form').trigger('submit')
    await flushPromises()

    expect(mockPurgeCoverRuntimeCache).not.toHaveBeenCalled()
    expect(mockStoreLoad).toHaveBeenCalledTimes(1)
    expect(wrapper1.emitted('saved')).toEqual([[updatedMeta]])

    // 2) true -> false（重新公开）
    vi.clearAllMocks()
    mockStoreLoad.mockResolvedValue(undefined)
    mockUpdateMetadata.mockResolvedValue({
      meta: updatedMeta,
      cached_pages: 0,
      cache_complete: false,
      cover_paths: [],
    })

    const wrapper2 = mountModal({ hidden_from_guest: true })
    await wrapper2.find<HTMLInputElement>('#edit-hidden-guest').setValue(false)
    await wrapper2.find('form.edit-meta-form').trigger('submit')
    await flushPromises()

    expect(mockPurgeCoverRuntimeCache).not.toHaveBeenCalled()
    expect(mockStoreLoad).toHaveBeenCalledTimes(1)
    expect(wrapper2.emitted('saved')).toEqual([[updatedMeta]])
  })
})
