import { defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import LibraryView from '@/views/LibraryView.vue'
import { useLibraryStore } from '@/stores/library'
import { useImageSearch } from '@/composables/useImageSearch'
import { useShelfState } from '@/composables/useShelfState'
import { api, DEFAULT_PROVIDERS } from '@/api/client'

const RouterHost = defineComponent({
  components: { RouterView },
  template: '<RouterView />',
})

async function mountLibraryView(initialUrl = '/') {
  const pinia = createTestPinia()
  setActivePinia(pinia)
  useShelfState().resetAllShelfState()

  const store = useLibraryStore()
  vi.spyOn(store, 'loadItems').mockResolvedValue()
  vi.spyOn(store, 'loadFacets').mockResolvedValue()
  vi.spyOn(store, 'startPollingIfActive').mockImplementation(() => {})
  const stopPollingSpy = vi.spyOn(store, 'stopPolling').mockImplementation(() => {})

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: LibraryView }],
  })
  await router.push(initialUrl)
  await router.isReady()

  const warnings: string[] = []
  const warnHandler = vi.fn<(msg: string) => void>((msg) => {
    warnings.push(msg)
  })

  const wrapper = mount(RouterHost, {
    global: {
      plugins: [pinia, router],
      config: {
        warnHandler,
      },
    },
  })
  await flushPromises()

  return { wrapper, warnHandler, warnings, stopPollingSpy, router }
}

describe('LibraryView', () => {
  beforeEach(() => {
    vi.spyOn(api, 'providers').mockResolvedValue(DEFAULT_PROVIDERS)
    vi.spyOn(api, 'imageSearchStatus').mockResolvedValue({ available: false })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mounts cleanly with zero Vue runtime warnings and renders native <search> landmark', async () => {
    const { wrapper, warnHandler, warnings } = await mountLibraryView('/')

    expect(warnings).toEqual([])
    expect(warnHandler).not.toHaveBeenCalled()

    const searchLandmark = wrapper.find('search.search-field')
    expect(searchLandmark.exists()).toBe(true)
    expect(searchLandmark.element.tagName).toBe('SEARCH')
    expect(searchLandmark.find('input[type="search"]').exists()).toBe(true)
    expect(searchLandmark.find('button.camera-btn').exists()).toBe(true)

    wrapper.unmount()
  })

  it('keeps rendering native <search> landmark with zero warnings when search query is non-empty', async () => {
    const { wrapper, warnHandler, warnings } = await mountLibraryView('/?q=naruto')

    expect(warnings).toEqual([])
    expect(warnHandler).not.toHaveBeenCalled()

    const searchLandmark = wrapper.find('search.search-field')
    expect(searchLandmark.exists()).toBe(true)
    expect(searchLandmark.element.tagName).toBe('SEARCH')
    const input = searchLandmark.find<HTMLInputElement>('input[type="search"]')
    expect(input.exists()).toBe(true)
    expect(input.element.value).toBe('naruto')

    wrapper.unmount()
  })

  it('stops shelf live-cache polling when leaving or unmounting LibraryView', async () => {
    const { wrapper, stopPollingSpy } = await mountLibraryView('/')
    expect(stopPollingSpy).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(stopPollingSpy).toHaveBeenCalledTimes(1)
  })

  it('rehydrates shelf filters when same-path query changes via history navigation', async () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const { wrapper, router } = await mountLibraryView('/?source=jm&tags=Action')
    const shelf = useShelfState()
    expect(shelf.activeTags.value).toEqual(['Action'])

    await router.push('/?source=jm&tags=Comedy&q=bleach&favorite=true&sort=title&status=reading')
    await flushPromises()
    expect(shelf.activeTags.value).toEqual(['Comedy'])
    expect(shelf.search.value).toBe('bleach')
    expect(shelf.favoritesOnly.value).toBe(true)
    expect(shelf.sortBy.value).toBe('title')
    expect(shelf.readingStatus.value).toBe('reading')
    expect(wrapper.find<HTMLInputElement>('input[type="search"]').element.value).toBe('bleach')

    await router.push('/?source=jm')
    await flushPromises()
    expect(shelf.activeTags.value).toEqual([])
    expect(shelf.search.value).toBe('')
    expect(shelf.favoritesOnly.value).toBe(false)
    expect(shelf.sortBy.value).toBe('recent')
    expect(shelf.readingStatus.value).toBe('all')
    expect(scrollSpy).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('ignores hash-only and unrelated query changes without resetting shelf filters', async () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const { wrapper, router } = await mountLibraryView('/?source=jm&tags=Action')
    const shelf = useShelfState()
    shelf.search.value = 'kept'
    expect(shelf.activeTags.value).toEqual(['Action'])

    await router.push('/?source=jm&tags=Action#section')
    await flushPromises()
    expect(shelf.activeTags.value).toEqual(['Action'])
    expect(shelf.search.value).toBe('kept')

    await router.push('/?source=jm&tags=Action&utm_source=share')
    await flushPromises()
    expect(shelf.activeTags.value).toEqual(['Action'])
    expect(shelf.search.value).toBe('kept')
    expect(scrollSpy).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('handles DragEvent image drop on root container only when image search is available without mutating dragover dropEffect', async () => {
    const imageSearch = useImageSearch()
    imageSearch.resetState()
    const searchSpy = vi.spyOn(api, 'imageSearch').mockResolvedValue([])
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:drop-test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const { wrapper } = await mountLibraryView('/')
    try {
      const rootEl = wrapper.find('.library-view').element
      const imageFile = new File(['png'], 'sample.png', { type: 'image/png' })

      const dragOverDataTransfer = { dropEffect: 'none' }
      const dragOverEvent = new Event('dragover', { bubbles: true, cancelable: true })
      Object.defineProperty(dragOverEvent, 'dataTransfer', { value: dragOverDataTransfer })
      rootEl.dispatchEvent(dragOverEvent)
      expect(dragOverEvent.defaultPrevented).toBe(true)
      expect(dragOverDataTransfer.dropEffect).toBe('none')

      const dispatchDrop = () => {
        const event = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'dataTransfer', {
          value: {
            files: [imageFile],
          },
        })
        rootEl.dispatchEvent(event)
        return event
      }

      imageSearch.isAvailable.value = false
      const ignoredEvent = dispatchDrop()
      await flushPromises()
      expect(ignoredEvent.defaultPrevented).toBe(true)
      expect(searchSpy).not.toHaveBeenCalled()

      imageSearch.isAvailable.value = true
      const handledEvent = dispatchDrop()
      await flushPromises()
      expect(handledEvent.defaultPrevented).toBe(true)
      expect(searchSpy).toHaveBeenCalledTimes(1)
      expect(searchSpy).toHaveBeenCalledWith(imageFile, expect.anything())
    } finally {
      wrapper.unmount()
      imageSearch.resetState()
    }
  })
})
