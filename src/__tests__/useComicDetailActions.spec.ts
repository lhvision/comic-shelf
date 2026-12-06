import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, nextTick, ref } from 'vue'
import { useComicDetailActions } from '@/composables/useComicDetailActions'
import { MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useToast } from '@/composables/useToast'
import type { Chapter, ComicDetail, ComicSource } from '@/types'

describe('useComicDetailActions entry animation rAF cleanup and modal error recovery', () => {
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame

  beforeEach(() => {
    setActivePinia(createPinia())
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
          chapterForPage: () => null,
          load: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
          isPlaceholder,
        })
        return () => null
      },
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/comic/:source/:sourceId', component: Host }],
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
})
