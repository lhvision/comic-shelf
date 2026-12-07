import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ComicPageImage from '@/components/ComicPageImage.vue'
import comicPageImageSource from '@/components/ComicPageImage.vue?raw'

describe('ComicPageImage.vue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('renders initial loading state', () => {
    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file',
        alt: '第 1 页',
      },
    })
    expect(wrapper.attributes('data-state')).toBe('loading')
    expect(wrapper.find('.page-loading-wrapper').exists()).toBe(true)
    expect(wrapper.find('.page-error').exists()).toBe(false)
  })

  it('emits ready and updates state on image load', async () => {
    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file',
        alt: '第 1 页',
      },
    })
    const img = wrapper.find('img')
    await img.trigger('load')

    expect(wrapper.attributes('data-state')).toBe('ready')
    expect(wrapper.find('.page-loading-wrapper').exists()).toBe(false)
    expect(wrapper.emitted('ready')).toBeTruthy()
  })

  it('enters silent auto-retry on error without displaying premature error card', async () => {
    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file',
        alt: '第 1 页',
      },
    })
    const img = wrapper.find('img')
    await img.trigger('error')

    // First error: should remain in loading state (silent retry)
    expect(wrapper.attributes('data-state')).toBe('loading')
    expect(wrapper.find('.page-error').exists()).toBe(false)

    // Advance 1.2s: first retry triggered
    vi.advanceTimersByTime(1200)
    await nextTick()

    const updatedImg = wrapper.find('img')
    expect(updatedImg.attributes('src')).toContain('retry=1')
    expect(updatedImg.attributes('loading')).toBe('eager')
    expect(updatedImg.attributes('fetchpriority')).toBe('high')
  })

  it('displays error card after exhausting 3 auto-retries, and supports manual retry', async () => {
    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file',
        alt: '第 1 页',
      },
    })

    // Attempt 1 -> error -> wait 1.2s -> retry 1
    await wrapper.find('img').trigger('error')
    vi.advanceTimersByTime(1200)
    await nextTick()

    // Attempt 2 -> error -> wait 2.4s -> retry 2
    await wrapper.find('img').trigger('error')
    vi.advanceTimersByTime(2400)
    await nextTick()

    // Attempt 3 -> error -> wait 3.6s -> retry 3
    await wrapper.find('img').trigger('error')
    vi.advanceTimersByTime(3600)
    await nextTick()

    // Attempt 4 (exhausted maxAutoRetries = 3) -> finally show error card
    await wrapper.find('img').trigger('error')
    await nextTick()

    expect(wrapper.attributes('data-state')).toBe('error')
    expect(wrapper.find('.page-error').exists()).toBe(true)
    expect(wrapper.text()).toContain('图片加载失败')

    // Click retry button: resets and starts retry again
    await wrapper.find('.page-error button').trigger('click')
    await nextTick()

    expect(wrapper.attributes('data-state')).toBe('loading')
    expect(wrapper.find('.page-error').exists()).toBe(false)
  })

  it('passes intrinsic width/height and derives loading/fetchpriority solely from priority', () => {
    const activeWrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file.webp',
        alt: '第 1 页',
        priority: 'high',
        width: 800,
        height: 1200,
      },
    })
    const activeImg = activeWrapper.find('img')
    expect(activeImg.attributes('loading')).toBe('eager')
    expect(activeImg.attributes('fetchpriority')).toBe('high')
    expect(activeImg.attributes('width')).toBe('800')
    expect(activeImg.attributes('height')).toBe('1200')
    expect(activeWrapper.attributes('data-has-ratio')).toBe('true')
    expect(activeWrapper.attributes('style')).toContain('--page-ratio: 800 / 1200')
    expect(activeWrapper.attributes('style')).toContain('--page-ratio-num: 0.666667')
    expect(activeWrapper.attributes('style')).toContain('--page-w: 800px')
    expect(activeWrapper.attributes('style')).not.toContain('aspect-ratio')
    expect(activeWrapper.find('.comic-page-img-frame').attributes('style')).toContain(
      'aspect-ratio: 800 / 1200',
    )

    const nextWrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/2/file.webp',
        alt: '第 2 页',
        priority: 'default',
      },
    })
    expect(nextWrapper.attributes('data-has-ratio')).toBeUndefined()
    const nextImg = nextWrapper.find('img')
    expect(nextImg.attributes('loading')).toBe('eager')
    expect(nextImg.attributes('fetchpriority')).toBeUndefined()

    const lazyWrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/3/file.webp',
        alt: '第 3 页',
      },
    })
    const lazyImg = lazyWrapper.find('img')
    expect(lazyImg.attributes('loading')).toBe('lazy')
    expect(lazyImg.attributes('fetchpriority')).toBeUndefined()
  })

  it('waits for img.decode() before marking ready and ignores stale decode after src change', async () => {
    let resolveDecode1!: () => void
    let resolveDecode2!: () => void
    const decode1 = new Promise<void>((r) => {
      resolveDecode1 = r
    })
    const decode2 = new Promise<void>((r) => {
      resolveDecode2 = r
    })

    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file.webp',
        alt: '第 1 页',
      },
    })

    const imgEl = wrapper.find('img').element as HTMLImageElement
    const decodeSpy = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(decode1)
      .mockReturnValueOnce(decode2)
    imgEl.decode = decodeSpy

    await wrapper.find('img').trigger('load')
    // Still loading until decode() settles
    expect(wrapper.attributes('data-state')).toBe('loading')
    expect(wrapper.emitted('ready')).toBeFalsy()

    // Change src before first decode resolves
    await wrapper.setProps({ src: '/api/library/jm/123/pages/2/file.webp' } as Record<
      string,
      unknown
    >)
    resolveDecode1()
    await Promise.resolve()
    await nextTick()

    // Stale decode must NOT flip new src to ready
    expect(wrapper.attributes('data-state')).toBe('loading')
    expect(wrapper.emitted('ready')).toBeFalsy()

    // Now second image loads and decodes
    await wrapper.find('img').trigger('load')
    resolveDecode2()
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()

    expect(wrapper.attributes('data-state')).toBe('ready')
    expect(wrapper.emitted('ready')).toHaveLength(1)
  })

  it('cancels pending auto-retry immediately on load before img.decode() settles', async () => {
    let resolveDecode!: () => void
    const decodePromise = new Promise<void>((r) => {
      resolveDecode = r
    })

    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file.webp',
        alt: '第 1 页',
      },
    })
    const imgEl = wrapper.find('img').element as HTMLImageElement
    imgEl.decode = vi.fn<() => Promise<void>>(() => decodePromise)

    // Trigger error to arm 1200ms auto-retry timer
    await wrapper.find('img').trigger('error')
    // Load fires while retry timer is still armed, and decode() takes >1200ms
    await wrapper.find('img').trigger('load')
    vi.advanceTimersByTime(3000)
    await nextTick()

    // Auto-retry must have been cancelled immediately on load (no ?retry=1 churn)
    expect(wrapper.find('img').attributes('src')).toBe('/api/library/jm/123/pages/1/file.webp')

    resolveDecode()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.attributes('data-state')).toBe('ready')
  })

  it('detects synchronous cache hit on src swap via nextTick(checkReadyState)', async () => {
    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file.webp',
        alt: '第 1 页',
      },
    })
    await wrapper.find('img').trigger('load')
    expect(wrapper.attributes('data-state')).toBe('ready')

    // Simulate browser memory-cache hit where new src is immediately complete without firing load
    const imgEl = wrapper.find('img').element as HTMLImageElement
    Object.defineProperty(imgEl, 'complete', { value: true, configurable: true })
    Object.defineProperty(imgEl, 'naturalWidth', { value: 900, configurable: true })
    Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true })

    await wrapper.setProps({ src: '/api/library/jm/123/pages/2/file.webp' } as Record<
      string,
      unknown
    >)
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(wrapper.attributes('data-state')).toBe('ready')
    expect(wrapper.emitted('ready')?.at(-1)).toEqual(['900 / 1200'])
  })

  it('finalizes cached complete image synchronously without waiting for img.decode() and ignores duplicate load', async () => {
    const wrapper = mount(ComicPageImage, {
      props: {
        src: '/api/library/jm/123/pages/1/file.webp',
        alt: '第 1 页',
      },
    })
    await wrapper.find('img').trigger('load')
    expect(wrapper.attributes('data-state')).toBe('ready')
    expect(wrapper.emitted('ready')).toHaveLength(1)

    const imgEl = wrapper.find('img').element as HTMLImageElement
    const decodeSpy = vi.fn<() => Promise<void>>(() => new Promise<void>(() => {}))
    imgEl.decode = decodeSpy
    Object.defineProperty(imgEl, 'complete', { value: true, configurable: true })
    Object.defineProperty(imgEl, 'naturalWidth', { value: 800, configurable: true })
    Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true })

    await wrapper.setProps({ src: '/api/library/jm/123/pages/2/file.webp' } as Record<
      string,
      unknown
    >)
    // Tick 1: watch(src) -> nextTick(checkReadyState) runs synchronously; Tick 2: Vue flushes data-state DOM patch
    await nextTick()
    await nextTick()

    // Ready synchronously via checkReadyState fast-path even though decode() never resolves
    expect(wrapper.attributes('data-state')).toBe('ready')
    expect(decodeSpy).not.toHaveBeenCalled()
    expect(wrapper.emitted('ready')).toHaveLength(2)
    expect(wrapper.emitted('ready')?.at(-1)).toEqual(['800 / 1200'])

    // Delayed duplicate load event for the same generation must not re-run decode() or re-emit ready
    await wrapper.find('img').trigger('load')
    expect(decodeSpy).not.toHaveBeenCalled()
    expect(wrapper.emitted('ready')).toHaveLength(2)
  })

  it('delays loading card reveal by 120ms with scoped animation-name outside if() and without content-visibility throttling', () => {
    const wrapperBlock = comicPageImageSource.match(/\.page-loading-wrapper\s*\{[\s\S]*?\}/)?.[0]
    expect(wrapperBlock).toBeTruthy()
    const wrapperCss = wrapperBlock!.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(wrapperCss).toContain('opacity: 0')
    expect(wrapperCss).toContain('animation-name: page-loading-reveal')
    expect(wrapperCss).not.toMatch(/animation:\s*if\(/)
    expect(wrapperCss).toContain('animation-delay: 120ms')
    expect(wrapperCss).toContain('animation-fill-mode: forwards')
    expect(wrapperCss).toContain('prefers-reduced-motion: reduce')
    expect(wrapperCss).toContain('contain: layout style')
    expect(wrapperCss).not.toContain('content-visibility: auto')
    expect(wrapperCss).not.toContain('contain: strict')
  })
})
