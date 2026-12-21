import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ReaderFramePlayer from '@/components/reader/ReaderFramePlayer.vue'
import type { DecodedFrame, FrameLoader } from '@/composables/useFramePlayback'
import type { PageRecord } from '@/types'
import { createTestPinia, flushAsync } from './testUtils'

function makeMockFrame(id: number): DecodedFrame {
  return {
    source: { id } as unknown as CanvasImageSource,
    width: 1920,
    height: 1080,
  }
}

describe('ReaderFramePlayer.vue', () => {
  beforeEach(() => {
    localStorage.clear()
    createTestPinia()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn<() => void>(),
      clearRect: vi.fn<() => void>(),
      drawImage: vi.fn<() => void>(),
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    } as unknown as CanvasRenderingContext2D)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders dialog controls, enforces MWG play/pause aria rules, and handles keyboard shortcuts', async () => {
    const loader: FrameLoader = async (url) => makeMockFrame(url.length)
    const wrapper = mount(ReaderFramePlayer, {
      props: {
        source: 'local',
        sourceId: 'tiya-frames',
        title: '缇雅拆帧',
        chapter: '第 1 話',
        pages: [1, 2, 3, 4],
        initialPage: 1,
        toLocalPage: (page: number) => page,
        reducedMotion: true,
        frameLoader: loader,
      },
    })

    await flushAsync()
    expect(wrapper.attributes('role')).toBe('dialog')
    expect(wrapper.text()).toContain('缇雅拆帧')
    expect(wrapper.text()).toContain('1 / 4')
    expect(wrapper.text()).toContain('已按减弱动效暂停')

    // MWG motion a11y: play/pause button changes label and MUST NOT set aria-pressed
    const playButton = wrapper.find('.frame-play-btn')
    expect(playButton.attributes('aria-label')).toBe('播放')
    expect(playButton.attributes('aria-pressed')).toBeUndefined()

    // Loop button uses fixed label + aria-pressed
    const loopButton = wrapper.find('.frame-loop-btn')
    expect(loopButton.attributes('aria-pressed')).toBe('false')

    // Space toggles playback
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', cancelable: true }))
    await nextTick()
    expect(playButton.attributes('aria-label')).toBe('暂停')

    // ArrowRight pauses and advances 1 frame
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
    await nextTick()
    expect(playButton.attributes('aria-label')).toBe('播放')
    expect(wrapper.text()).toContain('2 / 4')
    expect(wrapper.emitted('commitPage')?.at(-1)).toEqual([2])

    // L toggles loop
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', cancelable: true }))
    await nextTick()
    expect(loopButton.attributes('aria-pressed')).toBe('true')

    // ArrowUp increases FPS from default 12 -> 15 and updates the FPS trigger button
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }))
    await nextTick()
    expect(wrapper.find('.frame-fps-trigger').text()).toContain('15 fps')

    // Escape closes expanded FPS panel first, then closes dialog on second Escape
    await wrapper.find('.frame-fps-trigger').trigger('click')
    expect(wrapper.find('#frame-fps-panel').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await nextTick()
    expect(wrapper.find('#frame-fps-panel').exists()).toBe(false)
    expect(wrapper.emitted('close')).toBeUndefined()

    // Escape closes and emits current page
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await nextTick()
    expect(wrapper.emitted('close')).toEqual([[2]])

    wrapper.unmount()
  })

  it('supports progressive FPS panel, safe custom FPS commit/cancel, and uncached remote hint', async () => {
    const loader: FrameLoader = async (url) => makeMockFrame(url.length)
    const pageRecords = new Map<number, PageRecord>([
      [1, { index: 1, file: '1.jpg', ext: '.jpg', cached: true }],
      [2, { index: 2, file: '2.jpg', ext: '.jpg', cached: false }],
    ])

    const wrapper = mount(ReaderFramePlayer, {
      attachTo: document.body,
      props: {
        source: 'jm',
        sourceId: '88888',
        title: '远端拆帧合集',
        pages: [1, 2],
        initialPage: 1,
        toLocalPage: (page: number) => page,
        pageRecords,
        reducedMotion: true,
        frameLoader: loader,
      },
    })

    await flushAsync()
    expect(wrapper.find('.frame-player-uncached-hint').exists()).toBe(true)

    await wrapper.find('.frame-fps-trigger').trigger('click')
    const input = wrapper.find('.frame-fps-input')
    expect(input.exists()).toBe(true)

    // Empty submit rolls back to origin FPS (12) instead of silently writing 1 fps
    await input.trigger('focus')
    await input.setValue('')
    await input.trigger('blur')
    expect((input.element as HTMLInputElement).value).toBe('12')
    expect(wrapper.find('.frame-fps-trigger').text()).toContain('12 fps')

    // Escape cancels edit without changing FPS
    await input.trigger('focus')
    await input.setValue('45')
    input.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect((input.element as HTMLInputElement).value).toBe('12')
    expect(wrapper.find('.frame-fps-trigger').text()).toContain('12 fps')

    // Out-of-range value clamps to 60 on Enter and blurs input
    await input.trigger('focus')
    await input.setValue('99')
    input.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect((input.element as HTMLInputElement).value).toBe('60')
    expect(wrapper.find('.frame-fps-trigger').text()).toContain('60 fps')
    expect(document.activeElement).not.toBe(input.element)

    wrapper.unmount()
  })

  it('shows replay state at last frame and recovery UI with skip action on frame load error', async () => {
    let attempts = 0
    const loader: FrameLoader = async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('network boom')
      }
      return makeMockFrame(1)
    }

    const wrapper = mount(ReaderFramePlayer, {
      props: {
        source: 'local',
        sourceId: 'retry-clip',
        pages: [1, 2],
        title: '重试测试',
        initialPage: 1,
        toLocalPage: (page: number) => page,
        reducedMotion: true,
        frameLoader: loader,
      },
    })

    await flushAsync()
    expect(wrapper.find('.frame-player-error').exists()).toBe(true)
    expect(wrapper.find('.frame-player-error').text()).toContain('跳过此帧')

    await wrapper.find('.frame-player-error button').trigger('click')
    await flushAsync()
    expect(wrapper.find('.frame-player-error').exists()).toBe(false)

    // Stepping to last frame shows Replay label
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
    await nextTick()
    expect(wrapper.find('.frame-play-btn').attributes('aria-label')).toBe('重播')
    expect(wrapper.text()).toContain('末帧')

    wrapper.unmount()
  })
})
