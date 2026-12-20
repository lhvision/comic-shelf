import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h, nextTick, ref } from 'vue'
import { defineLazyModal, MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useChapterManagement } from '@/composables/useChapterManagement'
import { useToast } from '@/composables/useToast'
import type { Chapter } from '@/types'

const ResolvedModal = defineComponent({
  name: 'ResolvedModal',
  props: {
    open: { type: Boolean, required: true },
    label: { type: String, default: '' },
  },
  emits: ['close'],
  setup(props, { emit }) {
    return () =>
      h(
        'div',
        {
          class: 'resolved-modal',
          'data-open': String(props.open),
          onClick: () => emit('close'),
        },
        props.label,
      )
  },
})

describe('useLazyModal / defineLazyModal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('exports the single-source Chinese load error message', () => {
    expect(MODAL_LOAD_ERROR_MESSAGE).toBe('弹窗模块加载失败，请检查网络或刷新后重试')
  })

  it('loads the async modal on first open, forwards props/emits, and keeps it mounted across close/reopen', async () => {
    const loader = vi.fn<() => Promise<typeof ResolvedModal>>().mockResolvedValue(ResolvedModal)
    const onLoadError = vi.fn<() => void>()
    const LazyModal = defineLazyModal(loader, onLoadError)

    const open = ref(false)
    const everOpened = ref(false)
    const onClose = vi.fn<() => void>(() => {
      open.value = false
    })

    const Host = defineComponent({
      setup() {
        return () =>
          everOpened.value
            ? h(LazyModal, { open: open.value, label: '测试弹窗', onClose })
            : h('span', { class: 'closed-placeholder' })
      },
    })

    const wrapper = mount(Host)
    expect(loader).not.toHaveBeenCalled()
    expect(wrapper.find('.resolved-modal').exists()).toBe(false)

    // 首次打开触发异步加载
    everOpened.value = true
    open.value = true
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(1)
    expect(onLoadError).not.toHaveBeenCalled()
    const modal = wrapper.find('.resolved-modal')
    expect(modal.exists()).toBe(true)
    expect(modal.attributes('data-open')).toBe('true')
    expect(modal.text()).toBe('测试弹窗')

    // 触发关闭事件后保持挂载（维持关闭过渡与焦点归还），再次打开不再重新请求 chunk
    await modal.trigger('click')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(open.value).toBe(false)
    expect(wrapper.find('.resolved-modal').attributes('data-open')).toBe('false')

    open.value = true
    await nextTick()
    expect(loader).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.resolved-modal').attributes('data-open')).toBe('true')

    wrapper.unmount()
  })

  it('invokes onLoadError and fail() on chunk failure so unmount + remount can retry cleanly', async () => {
    let attempt = 0
    const loader = vi.fn<() => Promise<typeof ResolvedModal>>(() => {
      attempt += 1
      if (attempt === 1) {
        return Promise.reject(new Error('ChunkLoadError: network offline'))
      }
      return Promise.resolve(ResolvedModal)
    })

    const open = ref(false)
    const everOpened = ref(false)
    const onLoadError = vi.fn<() => void>(() => {
      open.value = false
      everOpened.value = false
    })

    const LazyModal = defineLazyModal(loader, onLoadError)

    const Host = defineComponent({
      setup() {
        return () =>
          everOpened.value
            ? h(LazyModal, { open: open.value, label: '重试成功弹窗' })
            : h('span', { class: 'unmounted' })
      },
    })

    const wrapper = mount(Host)

    // 第 1 次点击：chunk 加载失败 -> 触发 onLoadError 回滚并调用 fail() 释放 pendingRequest
    everOpened.value = true
    open.value = true
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(1)
    expect(onLoadError).toHaveBeenCalledTimes(1)
    expect(open.value).toBe(false)
    expect(everOpened.value).toBe(false)
    expect(wrapper.find('.resolved-modal').exists()).toBe(false)
    expect(wrapper.find('.unmounted').exists()).toBe(true)

    // 第 2 次点击：重新挂载后应重新调用 loader（未卡在挂起的 pendingRequest）并成功渲染
    everOpened.value = true
    open.value = true
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(2)
    expect(onLoadError).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.resolved-modal').exists()).toBe(true)
    expect(wrapper.find('.resolved-modal').text()).toBe('重试成功弹窗')

    wrapper.unmount()
  })

  it('supports retrying across multiple consecutive chunk failures until network recovers', async () => {
    let attempt = 0
    const loader = vi.fn<() => Promise<typeof ResolvedModal>>(() => {
      attempt += 1
      if (attempt <= 2) {
        return Promise.reject(new Error(`ChunkLoadError #${attempt}`))
      }
      return Promise.resolve(ResolvedModal)
    })

    const open = ref(false)
    const everOpened = ref(false)
    const onLoadError = vi.fn<() => void>(() => {
      open.value = false
      everOpened.value = false
    })
    const LazyModal = defineLazyModal(loader, onLoadError)

    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            everOpened.value ? h(LazyModal, { open: open.value, label: '第三次成功' }) : null
        },
      }),
    )

    for (let i = 1; i <= 2; i++) {
      everOpened.value = true
      open.value = true
      await flushPromises()
      expect(loader).toHaveBeenCalledTimes(i)
      expect(onLoadError).toHaveBeenCalledTimes(i)
      expect(everOpened.value).toBe(false)
    }

    everOpened.value = true
    open.value = true
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(3)
    expect(onLoadError).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.resolved-modal').text()).toBe('第三次成功')

    wrapper.unmount()
  })

  it('still calls fail() when onLoadError throws so unmount + remount can retry', async () => {
    let attempt = 0
    const loader = vi.fn<() => Promise<typeof ResolvedModal>>(() => {
      attempt += 1
      if (attempt === 1) {
        return Promise.reject(new Error('ChunkLoadError: boom'))
      }
      return Promise.resolve(ResolvedModal)
    })

    const open = ref(false)
    const everOpened = ref(false)
    const onLoadError = vi.fn<() => void>(() => {
      throw new Error('onLoadError callback failed')
    })
    const LazyModal = defineLazyModal(loader, onLoadError)

    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            everOpened.value
              ? h(LazyModal, { open: open.value, label: '异常后重试成功' })
              : h('span', { class: 'unmounted' })
        },
      }),
      {
        global: {
          config: {
            errorHandler: () => {
              // 抑制 Vue 异步组件加载失败向上传播的告警日志
            },
          },
        },
      },
    )

    // 第 1 次点击：onLoadError 抛出异常，但 finally { fail() } 仍须执行以释放 pendingRequest
    everOpened.value = true
    open.value = true
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(1)
    expect(onLoadError).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.resolved-modal').exists()).toBe(false)

    // 卸载后重新挂载：若 fail() 未执行，Vue 会卡在挂起的 pendingRequest 上且不会再次调用 loader
    everOpened.value = false
    open.value = false
    await nextTick()
    expect(wrapper.find('.unmounted').exists()).toBe(true)

    everOpened.value = true
    open.value = true
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(2)
    expect(onLoadError).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.resolved-modal').exists()).toBe(true)
    expect(wrapper.find('.resolved-modal').text()).toBe('异常后重试成功')

    wrapper.unmount()
  })
})

function clearAllToasts() {
  const { toasts, dismiss } = useToast()
  for (const id of toasts.value.map((item) => item.id)) {
    dismiss(id)
  }
}

describe('useChapterManagement lazy modal latches and error recovery', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    clearAllToasts()
  })

  afterEach(() => {
    clearAllToasts()
  })

  it('latches replace/append modals on open and resets switch, latch, and toast on load error', async () => {
    const toastState = useToast()
    expect(toastState.toasts.value).toHaveLength(0)

    let exposed!: ReturnType<typeof useChapterManagement>
    const activeChapter = ref<Chapter | null>({
      id: 'ch-1',
      index: 1,
      title: '第一话',
      page_count: 20,
      start: 1,
    })

    const Host = defineComponent({
      setup() {
        exposed = useChapterManagement({
          source: ref('jm'),
          sourceId: ref('1001'),
          activeChapter,
        })
        return () => null
      },
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/comic/:source/:sourceId/chapter/:chapterId',
          name: 'comic-chapter',
          component: Host,
        },
        { path: '/comic/:source/:sourceId', name: 'comic-detail', component: Host },
      ],
    })
    await router.push('/comic/jm/1001/chapter/ch-1')
    await router.isReady()

    const wrapper = mount(defineComponent({ template: '<router-view />' }), {
      global: { plugins: [router] },
    })

    expect(exposed.mountedModals.replace).toBe(false)
    expect(exposed.mountedModals.append).toBe(false)

    // 打开重新装订弹窗 -> 单向闩置 true，关闭后仍维持挂载
    exposed.replaceOpen.value = true
    await nextTick()
    expect(exposed.mountedModals.replace).toBe(true)

    exposed.replaceOpen.value = false
    await nextTick()
    expect(exposed.mountedModals.replace).toBe(true)

    // 加载失败 -> 双复位并精准弹出 1 条错误 toast
    exposed.replaceOpen.value = true
    await nextTick()
    exposed.onModalLoadError('replace')
    expect(exposed.replaceOpen.value).toBe(false)
    expect(exposed.mountedModals.replace).toBe(false)
    expect(toastState.toasts.value).toHaveLength(1)
    expect(toastState.toasts.value[0]).toMatchObject({
      tone: 'error',
      text: MODAL_LOAD_ERROR_MESSAGE,
    })

    // 清理上一条 toast 后验证追加画页弹窗失败同样独立弹错误 toast
    clearAllToasts()
    expect(toastState.toasts.value).toHaveLength(0)

    exposed.appendOpen.value = true
    await nextTick()
    expect(exposed.mountedModals.append).toBe(true)

    exposed.onModalLoadError('append')
    expect(exposed.appendOpen.value).toBe(false)
    expect(exposed.mountedModals.append).toBe(false)
    expect(toastState.toasts.value).toHaveLength(1)
    expect(toastState.toasts.value[0]).toMatchObject({
      tone: 'error',
      text: MODAL_LOAD_ERROR_MESSAGE,
    })

    wrapper.unmount()
  })
})
