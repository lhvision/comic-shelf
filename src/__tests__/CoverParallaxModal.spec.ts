import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import CoverParallaxModal from '@/components/CoverParallaxModal.vue'

const reducedMotionRef = ref(false)
const hasWebGpuMock = vi.fn<() => Promise<boolean>>()

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>()
  return {
    ...actual,
    useMediaQuery: () => reducedMotionRef,
  }
})

vi.mock('img-auto-parallax', () => ({
  hasWebGpu: () => hasWebGpuMock(),
}))

vi.mock('img-auto-parallax/define', () => ({}))

const ModalStub = {
  props: ['open', 'title'],
  template: '<div v-if="open" class="modal-stub"><h2>{{ title }}</h2><slot /></div>',
}

describe('CoverParallaxModal', () => {
  const covers = ['/cover-1.webp', '/cover-2.webp', '/cover-3.webp']

  beforeEach(() => {
    reducedMotionRef.value = false
    hasWebGpuMock.mockReset()
    hasWebGpuMock.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('falls back to static image when prefers-reduced-motion is enabled', async () => {
    reducedMotionRef.value = true
    const wrapper = mount(CoverParallaxModal, {
      props: {
        open: true,
        covers,
        title: '测试漫画',
      },
      global: {
        stubs: { Modal: ModalStub },
      },
    })

    await flushPromises()

    expect(wrapper.find('img.parallax-media').exists()).toBe(true)
    expect(wrapper.find('img-auto-parallax').exists()).toBe(false)
    expect(wrapper.find('.parallax-status').text()).toContain('减弱动效')
  })

  it('falls back to static image when WebGPU is unavailable', async () => {
    hasWebGpuMock.mockResolvedValue(false)
    const wrapper = mount(CoverParallaxModal, {
      props: {
        open: true,
        covers,
        title: '测试漫画',
      },
      global: {
        stubs: { Modal: ModalStub },
      },
    })

    await flushPromises()

    expect(wrapper.find('img.parallax-media').exists()).toBe(true)
    expect(wrapper.find('img-auto-parallax').exists()).toBe(false)
    expect(wrapper.find('.parallax-status').text()).toContain('暂不支持立体视差')
  })

  it('mounts img-auto-parallax, enables mode switch after ready, and toggles depth view', async () => {
    const wrapper = mount(CoverParallaxModal, {
      props: {
        open: true,
        covers,
        title: '测试漫画',
        initialIndex: 1,
      },
      global: {
        stubs: { Modal: ModalStub },
      },
    })

    await flushPromises()

    const parallaxEl = wrapper.find('img-auto-parallax')
    expect(parallaxEl.exists()).toBe(true)
    expect(parallaxEl.attributes('src')).toBe('/cover-2.webp')
    expect(wrapper.find('.parallax-loading-pill').exists()).toBe(true)

    await parallaxEl.trigger('parallax-ready')
    expect(wrapper.find('.parallax-loading-pill').exists()).toBe(false)
    expect(wrapper.find('.parallax-status').text()).toContain('移动指针')

    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs.length).toBe(2)
    await tabs[1]!.trigger('click')
    expect(wrapper.find('img-auto-parallax').attributes('view')).toBe('depth')
  })

  it('shows retry action on parallax-error and supports keyboard cover stepping', async () => {
    const wrapper = mount(CoverParallaxModal, {
      props: {
        open: true,
        covers,
        title: '测试漫画',
        initialIndex: 0,
      },
      global: {
        stubs: { Modal: ModalStub },
      },
    })

    await flushPromises()
    await wrapper.find('img-auto-parallax').trigger('parallax-error', {
      detail: { state: 'error', error: new Error('decode failed') },
    })

    expect(wrapper.find('img.parallax-media').exists()).toBe(true)
    const retryBtn = wrapper.findAll('button').find((b) => b.text().includes('重试立体鉴赏'))
    expect(retryBtn?.exists()).toBe(true)

    await retryBtn!.trigger('click')
    await flushPromises()
    expect(wrapper.find('img-auto-parallax').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    await flushPromises()
    expect(wrapper.find('.parallax-counter').text()).toContain('02 /')

    // Modified shortcuts (Cmd/Ctrl/Alt + Arrow) must NOT hijack browser navigation
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', metaKey: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true }))
    await flushPromises()
    expect(wrapper.find('.parallax-counter').text()).toContain('02 /')

    wrapper.unmount()
  })

  it('falls back gracefully to static cover when navigator.gpu exists but requestAdapter resolves to null', async () => {
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn<() => Promise<null>>(async () => null),
      },
    })

    try {
      const wrapper = mount(CoverParallaxModal, {
        props: {
          open: true,
          covers,
          title: '测试漫画',
        },
        global: {
          stubs: { Modal: ModalStub },
        },
      })

      await flushPromises()

      expect(wrapper.find('img.parallax-media').exists()).toBe(true)
      expect(wrapper.find('img-auto-parallax').exists()).toBe(false)
      expect(wrapper.find('.parallax-status').text()).toContain('暂不支持立体视差')
      wrapper.unmount()
    } finally {
      if (origGpu) {
        Object.defineProperty(navigator, 'gpu', origGpu)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
    }
  })

  it('preserves reduced-motion status if prefers-reduced-motion enables while adapter probe is pending', async () => {
    const adapterDeferred = Promise.withResolvers<null>()
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn<() => Promise<null>>(() => adapterDeferred.promise),
      },
    })

    try {
      const wrapper = mount(CoverParallaxModal, {
        props: {
          open: true,
          covers,
          title: '测试漫画',
        },
        global: {
          stubs: { Modal: ModalStub },
        },
      })

      await Promise.resolve()
      reducedMotionRef.value = true
      await nextTick()
      expect(wrapper.find('.parallax-status').text()).toContain('减弱动效')

      adapterDeferred.resolve(null)
      await flushPromises()

      expect(wrapper.find('.parallax-status').text()).toContain('减弱动效')
      expect(wrapper.find('img.parallax-media').exists()).toBe(true)
      expect(wrapper.find('img-auto-parallax').exists()).toBe(false)
      wrapper.unmount()
    } finally {
      if (origGpu) {
        Object.defineProperty(navigator, 'gpu', origGpu)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
    }
  })

  it('ignores late parallax ready/error events after modal closes or reduced-motion activates', async () => {
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
          features: new Set<string>(),
        })),
      },
    })

    try {
      const wrapper = mount(CoverParallaxModal, {
        props: {
          open: true,
          covers,
          title: '测试漫画',
        },
        global: {
          stubs: { Modal: ModalStub },
        },
      })

      await flushPromises()
      const parallaxEl = wrapper.find('img-auto-parallax')
      expect(parallaxEl.exists()).toBe(true)

      await wrapper.setProps({ open: false } as Record<string, unknown>)
      parallaxEl.element.dispatchEvent(new CustomEvent('error', { detail: { state: 'error' } }))
      await nextTick()

      await wrapper.setProps({ open: true } as Record<string, unknown>)
      await flushPromises()
      expect(wrapper.find('.parallax-status').text()).not.toContain('加载失败')
      wrapper.unmount()
    } finally {
      if (origGpu) {
        Object.defineProperty(navigator, 'gpu', origGpu)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
    }
  })
})
