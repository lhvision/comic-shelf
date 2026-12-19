import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import BackToTop from '@/components/BackToTop.vue'

let currentScrollY = 0

function setScrollY(y: number, dispatch = true) {
  currentScrollY = y
  if (dispatch) {
    window.dispatchEvent(new Event('scroll'))
  }
}

describe('BackToTop', () => {
  beforeEach(() => {
    currentScrollY = 0
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    })
    vi.restoreAllMocks()
  })

  it('remains hidden when scroll distance is below threshold', async () => {
    setScrollY(200, false)
    const wrapper = mount(BackToTop)
    await nextTick()

    expect(wrapper.find('.back-to-top').exists()).toBe(false)
  })

  it('becomes visible when scroll distance exceeds default threshold (400px)', async () => {
    const wrapper = mount(BackToTop)
    setScrollY(450)
    await nextTick()

    expect(wrapper.find('.back-to-top').exists()).toBe(true)
    const btn = wrapper.find('.back-to-top-btn')
    expect(btn.exists()).toBe(true)
    expect(btn.attributes('aria-label')).toBe('回到顶部')
  })

  it('becomes visible on a single programmatic scroll event (no dropped leading event)', async () => {
    const wrapper = mount(BackToTop)
    await nextTick()
    expect(wrapper.find('.back-to-top').exists()).toBe(false)

    setScrollY(800)
    await nextTick()

    expect(wrapper.find('.back-to-top').exists()).toBe(true)
  })

  it('respects custom threshold prop', async () => {
    setScrollY(250, false)
    const wrapper = mount(BackToTop, {
      props: { threshold: 200 },
    })
    await nextTick()

    expect(wrapper.find('.back-to-top').exists()).toBe(true)
  })

  it('calls window.scrollTo with top 0 and smooth behavior on click by default', async () => {
    const scrollToMock = vi.fn<(options?: ScrollToOptions) => void>()
    window.scrollTo = scrollToMock

    const wrapper = mount(BackToTop)
    setScrollY(500)
    await nextTick()
    const btn = wrapper.find('.back-to-top-btn')
    await btn.trigger('click')

    expect(scrollToMock).toHaveBeenCalledWith({
      top: 0,
      behavior: 'smooth',
    })
  })

  it('respects prefers-reduced-motion by using behavior auto', async () => {
    const scrollToMock = vi.fn<(options?: ScrollToOptions) => void>()
    window.scrollTo = scrollToMock

    window.matchMedia = vi
      .fn<(query: string) => MediaQueryList>()
      .mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion: reduce'),
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
        addEventListener: vi.fn<() => void>(),
        removeEventListener: vi.fn<() => void>(),
        dispatchEvent: vi.fn<() => boolean>().mockReturnValue(true),
      }))

    const wrapper = mount(BackToTop)
    setScrollY(500)
    await nextTick()
    const btn = wrapper.find('.back-to-top-btn')
    await btn.trigger('click')

    expect(scrollToMock).toHaveBeenCalledWith({
      top: 0,
      behavior: 'auto',
    })
  })

  it('safely focuses main element on click to prevent focus loss', async () => {
    window.scrollTo = vi.fn<() => void>()
    const mainEl = document.createElement('main')
    mainEl.className = 'app-main'
    document.body.appendChild(mainEl)

    const wrapper = mount(BackToTop, {
      attachTo: document.body,
    })
    setScrollY(500)
    await nextTick()
    try {
      const btn = wrapper.find('.back-to-top-btn')
      await btn.trigger('click')

      expect(document.activeElement).toBe(mainEl)
      expect(mainEl.getAttribute('tabindex')).toBe('-1')
    } finally {
      document.body.removeChild(mainEl)
      wrapper.unmount()
    }
  })
})
