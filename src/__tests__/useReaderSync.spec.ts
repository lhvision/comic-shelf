import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { useReaderSync } from '@/composables/useReaderSync'
import { useReadingSession } from '@/composables/useReadingSession'
import type { ComicDetail } from '@/types'

describe('useReaderSync', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    useReadingSession().clearSession()
  })

  it('deactivates the previous comic session when switching comics in-place', async () => {
    const readingSession = useReadingSession()
    const deactivateSpy = vi.spyOn(readingSession, 'deactivateSession')

    const source = ref('jm')
    const sourceId = ref('comic-a')
    const detail = ref<ComicDetail | null>(null)
    const currentPage = ref(3)
    const lastRead = ref(1)

    const Host = defineComponent({
      setup() {
        useReaderSync({
          source,
          sourceId,
          detail,
          currentPage,
          lastRead,
          clearActiveComic: vi.fn<() => void>(),
          applyComicPreferences: vi.fn<() => void>(),
          preloadAround: vi.fn<() => void>(),
        })
        return () => null
      },
    })

    const wrapper = mount(Host)
    await flushPromises()
    expect(readingSession.session.value).toMatchObject({
      source: 'jm',
      sourceId: 'comic-a',
      page: 3,
      active: true,
    })

    sourceId.value = 'comic-b'
    await flushPromises()

    expect(deactivateSpy).toHaveBeenCalledTimes(1)
    expect(readingSession.session.value).toMatchObject({
      source: 'jm',
      sourceId: 'comic-b',
      active: true,
    })

    wrapper.unmount()
  })
})
