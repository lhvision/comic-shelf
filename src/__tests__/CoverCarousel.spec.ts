import { afterEach, beforeEach, describe, it, expect, vi } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import CoverCarousel from '@/components/CoverCarousel.vue'
import * as lazyModalModule from '@/composables/useLazyModal'
import { MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useToast } from '@/composables/useToast'

vi.mock('@/composables/useLazyModal', { spy: true })

function clearAllToasts() {
  const { toasts, dismiss } = useToast()
  for (const id of toasts.value.map((item) => item.id)) {
    dismiss(id)
  }
}

describe('CoverCarousel', () => {
  const covers = ['/cover1.webp', '/cover2.webp', '/cover3.webp', '/cover4.webp']

  beforeEach(() => {
    clearAllToasts()
  })

  afterEach(() => {
    clearAllToasts()
  })

  it('renders all cover slides and arrow buttons', () => {
    const wrapper = mount(CoverCarousel, {
      props: {
        covers,
        title: '测试漫画',
      },
    })

    const slides = wrapper.findAll('.cover-slide')
    expect(slides.length).toBe(4)
    expect(wrapper.findAll('.carousel-arrow').length).toBe(2)
  })

  it('resets arrow state to the first cover when covers change (detail-to-detail reuse)', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn<() => void>()
    const wrapper = mount(CoverCarousel, {
      props: { covers, title: '测试漫画' },
      attachTo: document.body,
    })

    await wrapper.findAll('.cover-slide')[3]!.trigger('click')
    expect(wrapper.findAll('.carousel-arrow')[1]!.attributes('disabled')).toBeDefined()

    await wrapper.setProps({ covers: ['/other1.webp', '/other2.webp'] } as Record<string, unknown>)
    const arrows = wrapper.findAll('.carousel-arrow')
    expect(arrows[0]!.attributes('disabled')).toBeDefined()
    expect(arrows[1]!.attributes('disabled')).toBeUndefined()

    wrapper.unmount()
  })

  it('scrolls into view when clicking next or prev arrows', async () => {
    const scrollIntoViewMock = vi.fn<() => void>()
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock

    const wrapper = mount(CoverCarousel, {
      props: {
        covers,
        title: '测试漫画',
      },
      attachTo: document.body,
    })

    const arrows = wrapper.findAll('.carousel-arrow')
    const rightArrow = arrows[1]!
    await rightArrow.trigger('click')

    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    })

    wrapper.unmount()
  })

  it('scrolls target slide into view when clicking on a cover slide', async () => {
    const scrollIntoViewMock = vi.fn<() => void>()
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock

    const wrapper = mount(CoverCarousel, {
      props: {
        covers,
        title: '测试漫画',
      },
      attachTo: document.body,
    })

    const slides = wrapper.findAll('.cover-slide')
    // Click the 3rd slide (index 2)
    await slides[2]!.trigger('click')

    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    })

    wrapper.unmount()
  })

  it('triggers centering on Enter and Space keypresses on slide', async () => {
    const scrollIntoViewMock = vi.fn<() => void>()
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock

    const wrapper = mount(CoverCarousel, {
      props: {
        covers,
        title: '测试漫画',
      },
      attachTo: document.body,
    })

    const slides = wrapper.findAll('.cover-slide')
    await slides[1]!.trigger('keydown.enter')
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1)

    await slides[3]!.trigger('keydown.space')
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(2)

    await slides[1]!.trigger('keydown.enter', { repeat: true })
    await slides[1]!.trigger('keydown.space', { repeat: true })
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(2)

    wrapper.unmount()
  })

  it('hides arrow buttons when there is only one cover', () => {
    const wrapper = mount(CoverCarousel, {
      props: {
        covers: ['/single-cover.webp'],
        title: '单封面漫画',
      },
    })

    expect(wrapper.findAll('.cover-slide').length).toBe(1)
    expect(wrapper.find('.carousel-actions').exists()).toBe(false)
  })

  it('uses mobile-fast / desktop-sharp sizes and renders on-demand parallax trigger', () => {
    const wrapper = mount(CoverCarousel, {
      props: {
        covers,
        title: '测试漫画',
      },
    })

    const img = wrapper.find('.cover-image')
    expect(img.attributes('sizes')).toBe('(max-width: 680px) 120px, 360px')

    const trigger = wrapper.find('.parallax-trigger')
    expect(trigger.exists()).toBe(true)
    expect(trigger.text()).toContain('立体鉴赏')
  })

  it('recovers state, notifies toast, and allows retry when CoverParallaxModal fails to load', async () => {
    const actualLazyModal = await vi.importActual<typeof import('@/composables/useLazyModal')>(
      '@/composables/useLazyModal',
    )
    const StubParallaxModal = defineComponent({
      name: 'StubParallaxModal',
      props: {
        open: { type: Boolean, default: false },
      },
      setup(props) {
        return () => h('div', { class: 'stub-parallax-modal', 'data-open': String(props.open) })
      },
    })

    let attempt = 0
    vi.mocked(lazyModalModule.defineLazyModal).mockImplementationOnce(
      (_loader, onLoadError) =>
        actualLazyModal.defineLazyModal(() => {
          attempt += 1
          if (attempt === 1) {
            return Promise.reject(new Error('ChunkLoadError'))
          }
          return Promise.resolve(StubParallaxModal)
        }, onLoadError) as never,
    )

    const toastState = useToast()
    expect(toastState.toasts.value).toHaveLength(0)

    const wrapper = mount(CoverCarousel, {
      props: {
        covers,
        title: '测试漫画',
      },
    })

    // 首次点击失败：应复位状态并精准弹出 1 条错误 toast，不挂死按钮
    await wrapper.find('.parallax-trigger').trigger('click')
    await flushPromises()

    expect(attempt).toBe(1)
    expect(wrapper.find('.stub-parallax-modal').exists()).toBe(false)
    expect(toastState.toasts.value).toHaveLength(1)
    expect(toastState.toasts.value[0]).toMatchObject({
      tone: 'error',
      text: MODAL_LOAD_ERROR_MESSAGE,
    })

    // 清理后再次点击应可正常重试并打开弹窗，且不再触发错误 toast
    clearAllToasts()
    await wrapper.find('.parallax-trigger').trigger('click')
    await flushPromises()

    expect(attempt).toBe(2)
    expect(toastState.toasts.value).toHaveLength(0)
    const modal = wrapper.find('.stub-parallax-modal')
    expect(modal.exists()).toBe(true)
    expect(modal.attributes('data-open')).toBe('true')

    wrapper.unmount()
  })
})
