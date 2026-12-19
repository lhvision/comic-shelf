import { describe, it, expect, vi, afterEach } from 'vite-plus/test'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resolveCoverMaxPage, useLocalWorkshop } from '@/composables/useLocalWorkshop'
import { api } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { useLibraryStore } from '@/stores/library'
import { useToast } from '@/composables/useToast'
import type { ComicDetail } from '@/types'

describe('resolveCoverMaxPage', () => {
  it('uses staged PDF page count when a PDF is ready', () => {
    expect(resolveCoverMaxPage(180, 'path', 0)).toBe(180)
    expect(resolveCoverMaxPage(12, 'upload', 3)).toBe(12)
  })

  it('does not cap path imports when page count is unknown', () => {
    expect(resolveCoverMaxPage(null, 'path', 0)).toBeNull()
  })

  it('uses staged file count for web uploads, falling back to 1', () => {
    expect(resolveCoverMaxPage(null, 'upload', 24)).toBe(24)
    expect(resolveCoverMaxPage(null, 'upload', 0)).toBe(1)
  })
})

describe('useLocalWorkshop upload cancellation on unmount', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stops remaining chapters and skips finishImport when unmounted mid multi-chapter upload', async () => {
    const pinia = createTestPinia()
    setActivePinia(pinia)

    const auth = useAuth()
    auth.authRequired.value = false
    auth.authenticated.value = true
    auth.role.value = 'admin'

    const store = useLibraryStore()
    const loadSpy = vi.spyOn(store, 'load').mockResolvedValue()
    const { toasts, dismiss } = useToast()
    for (const id of toasts.value.map((t) => t.id)) dismiss(id)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/workshop', component: { template: '<div />' } },
        { path: '/comic/:source/:sourceId', component: { template: '<div />' } },
      ],
    })
    await router.push('/workshop')
    await router.isReady()
    const replaceSpy = vi.spyOn(router, 'replace')

    const createdDetail = {
      meta: {
        source: 'local',
        source_id: 'demo-multi',
        display_id: 'LOC_demo-multi',
        title: '多话测试',
        authors: ['自制'],
        works: [],
        actors: [],
        tags: [],
        page_count: 0,
        cover_count: 0,
        source_url: '',
        chapters: [
          { id: 'ch1', index: 1, title: '第 1 话', start: 1, page_count: 0 },
          { id: 'ch2', index: 2, title: '第 2 话', start: 1, page_count: 0 },
        ],
        pages: [],
      },
      cached_pages: 0,
      cache_complete: false,
      cover_paths: [],
      favorite: false,
      last_page: 0,
    } as unknown as ComicDetail

    vi.spyOn(api, 'createLocalComic').mockResolvedValueOnce(createdDetail)

    let firstChapterSignal: AbortSignal | undefined
    const uploadSpy = vi
      .spyOn(api, 'uploadPages')
      .mockImplementation((_src, _id, _chunk, _chap, _title, options) => {
        firstChapterSignal = options?.signal
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          )
        })
      })

    let workshop!: ReturnType<typeof useLocalWorkshop>
    const Host = defineComponent({
      setup() {
        workshop = useLocalWorkshop()
        return () => null
      },
    })

    const wrapper = mount(Host, {
      global: { plugins: [pinia, router] },
    })

    workshop.title.value = '多话测试'
    workshop.isMulti.value = true
    workshop.chapters.value = [
      { id: 'ch1', title: '第 1 话', files: [new File(['a'], '001.jpg', { type: 'image/jpeg' })] },
      { id: 'ch2', title: '第 2 话', files: [new File(['b'], '001.jpg', { type: 'image/jpeg' })] },
    ]

    const submitTask = workshop.submit()
    await flushPromises()

    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(firstChapterSignal?.aborted).toBe(false)

    // Unmount mid-upload: chapter 1 is aborted, chapter 2 must never start, and finishImport must not run
    wrapper.unmount()
    await submitTask
    await flushPromises()

    expect(firstChapterSignal?.aborted).toBe(true)
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy).not.toHaveBeenCalled()
    expect(replaceSpy).not.toHaveBeenCalled()
    expect(toasts.value).toHaveLength(0)
  })

  it('prevents concurrent submit re-entry and skips router.replace when unmounted during path import', async () => {
    const pinia = createTestPinia()
    setActivePinia(pinia)

    const auth = useAuth()
    auth.authRequired.value = false
    auth.authenticated.value = true
    auth.role.value = 'admin'

    const store = useLibraryStore()
    const loadSpy = vi.spyOn(store, 'load').mockResolvedValue()
    const { toasts, dismiss } = useToast()
    for (const id of toasts.value.map((t) => t.id)) dismiss(id)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/workshop', component: { template: '<div />' } },
        { path: '/comic/:source/:sourceId', component: { template: '<div />' } },
      ],
    })
    await router.push('/workshop')
    await router.isReady()
    const replaceSpy = vi.spyOn(router, 'replace')

    const importDeferred = Promise.withResolvers<ComicDetail>()
    const importSpy = vi
      .spyOn(api, 'importLocalPath')
      .mockImplementation(() => importDeferred.promise)

    let workshop!: ReturnType<typeof useLocalWorkshop>
    const Host = defineComponent({
      setup() {
        workshop = useLocalWorkshop()
        return () => null
      },
    })

    const wrapper = mount(Host, {
      global: { plugins: [pinia, router] },
    })

    workshop.title.value = '路径导入测试'
    workshop.mode.value = 'path'
    workshop.serverPath.value = '/comics/sample'

    const firstSubmit = workshop.submit()
    // Re-entrant submit while already submitting must be ignored
    const secondSubmit = workshop.submit()
    await secondSubmit
    expect(importSpy).toHaveBeenCalledTimes(1)

    // Unmount before server import finishes: store refreshes, toast fires, but router.replace is skipped
    wrapper.unmount()
    importDeferred.resolve({
      meta: {
        source: 'local',
        source_id: 'path-book',
        display_id: 'LOC_path-book',
        title: '路径导入测试',
        authors: ['本地导入'],
        works: [],
        actors: [],
        tags: [],
        page_count: 12,
        cover_count: 1,
        source_url: '',
        chapters: [],
        pages: [],
      },
      cached_pages: 12,
      cache_complete: true,
      cover_paths: [],
      favorite: false,
      last_page: 0,
    } as unknown as ComicDetail)

    await firstSubmit
    await flushPromises()

    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(replaceSpy).not.toHaveBeenCalled()
    expect(toasts.value).toHaveLength(1)
  })
})
