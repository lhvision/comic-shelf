import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { effectScope, ref, reactive, computed, type Ref } from 'vue'
import {
  useReaderNavigation,
  type UseReaderNavigationOptions,
} from '@/composables/useReaderNavigation'
import { DEFAULT_SETTINGS, type ReaderSettings } from '@/composables/useReaderSettings'
import type { Router } from 'vue-router'
import { clamp } from '@/utils/math'
import type { Chapter } from '@/types'

describe('useReaderNavigation - Discrete Wheel Stepping & Dual-Axis Discrimination', () => {
  let settings: ReaderSettings
  let scrollEl: Ref<HTMLElement | null>
  let currentPage: Ref<number>
  let currentGroupIndex: Ref<number>
  let showChromeTemporarily: () => void
  let resetAutoTurnCountdown: () => void
  let mockScrollTo: (_options?: ScrollToOptions | number, _y?: number) => void
  let mockContainer: HTMLElement

  beforeEach(() => {
    vi.useFakeTimers()
    settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'horizontal',
      pagesPerView: 2,
      direction: 'ltr',
    })

    currentPage = ref<number>(1)
    currentGroupIndex = ref<number>(0)
    showChromeTemporarily = vi.fn<() => void>()
    resetAutoTurnCountdown = vi.fn<() => void>()

    mockScrollTo = vi.fn<(_options?: ScrollToOptions | number, _y?: number) => void>()
    mockContainer = document.createElement('main')
    mockContainer.scrollTo = mockScrollTo as unknown as typeof mockContainer.scrollTo

    // Create 3 mock spread sections with data-group-index
    for (let i = 0; i < 3; i += 1) {
      const spread = document.createElement('section')
      spread.dataset.groupIndex = String(i)
      Object.defineProperty(spread, 'offsetLeft', { value: i * 800, configurable: true })
      mockContainer.appendChild(spread)
    }

    scrollEl = ref<HTMLElement | null>(mockContainer)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function createNavigation(overrides?: Partial<UseReaderNavigationOptions>) {
    const pageGroups = computed(() => [
      [1, 2],
      [3, 4],
      [5, 6],
    ])
    const lastGroupIndex = computed(() => 2)
    const mockRouter = {
      replace: vi.fn<(_url: string) => Promise<void>>(),
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    return useReaderNavigation({
      scrollEl,
      settings,
      currentPage,
      currentGroupIndex,
      pageGroups,
      lastGroupIndex,
      clampToScope: (p: number) => clamp(p, 1, 6),
      groupIndexForPage: (p: number) => Math.floor((p - 1) / 2),
      groupFirstPage: (g: number) => g * 2 + 1,
      showChromeTemporarily,
      resetAutoTurnCountdown,
      source: computed(() => 'jm'),
      sourceId: computed(() => 'test-comic'),
      nextChapter: computed(() => null),
      prevChapter: computed(() => null),
      scopeId: ref(null),
      router: mockRouter,
      ...overrides,
    })
  }

  function chapterReplace(page: number, chapter: string) {
    return {
      name: 'reader',
      params: { source: 'jm', sourceId: 'test-comic', page },
      query: { chapter },
    }
  }

  it('ignores onWheel when reader is not in horizontal mode', () => {
    settings.mode = 'vertical-continuous'
    const nav = createNavigation()

    const preventDefault = vi.fn<() => void>()
    const event = new WheelEvent('wheel', {
      deltaY: 100,
      deltaX: 0,
      cancelable: true,
    })
    Object.defineProperty(event, 'preventDefault', { value: preventDefault })

    nav.onWheel(event)

    expect(preventDefault).not.toHaveBeenCalled()
    expect(currentGroupIndex.value).toBe(0)
    expect(mockScrollTo).not.toHaveBeenCalled()
  })

  it('passes through horizontal gestures (|deltaX| > |deltaY|) for native trackpad smooth scrolling', () => {
    const nav = createNavigation()

    const preventDefault = vi.fn<() => void>()
    const event = new WheelEvent('wheel', {
      deltaX: 50,
      deltaY: 10,
      cancelable: true,
    })
    Object.defineProperty(event, 'preventDefault', { value: preventDefault })

    nav.onWheel(event)

    expect(preventDefault).not.toHaveBeenCalled()
    expect(currentGroupIndex.value).toBe(0)
    expect(mockScrollTo).not.toHaveBeenCalled()
  })

  it('intercepts vertical wheel (|deltaY| >= 40) and steps to next group with smooth scrollTo', () => {
    const nav = createNavigation()

    const preventDefault = vi.fn<() => void>()
    const event = new WheelEvent('wheel', {
      deltaX: 0,
      deltaY: 100,
      cancelable: true,
    })
    Object.defineProperty(event, 'preventDefault', { value: preventDefault })

    nav.onWheel(event)

    expect(preventDefault).toHaveBeenCalled()
    expect(currentGroupIndex.value).toBe(1)
    expect(currentPage.value).toBe(3) // group 1 starts at page 3
    expect(mockScrollTo).toHaveBeenCalledWith({ left: 800, top: 0, behavior: 'smooth' })
    expect(showChromeTemporarily).toHaveBeenCalled()
    expect(resetAutoTurnCountdown).toHaveBeenCalled()
  })

  it('intercepts negative vertical wheel and steps to previous group', () => {
    currentGroupIndex.value = 1
    currentPage.value = 3
    const nav = createNavigation()

    const preventDefault = vi.fn<() => void>()
    const event = new WheelEvent('wheel', {
      deltaX: 0,
      deltaY: -100,
      cancelable: true,
    })
    Object.defineProperty(event, 'preventDefault', { value: preventDefault })

    nav.onWheel(event)

    expect(preventDefault).toHaveBeenCalled()
    expect(currentGroupIndex.value).toBe(0)
    expect(currentPage.value).toBe(1)
    expect(mockScrollTo).toHaveBeenCalledWith({ left: 0, top: 0, behavior: 'smooth' })
  })

  it('throttles rapid consecutive wheel spins within cooldown period', () => {
    const nav = createNavigation()

    const event1 = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
    const event2 = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
    const preventDefault = vi.fn<() => void>()
    Object.defineProperty(event1, 'preventDefault', { value: preventDefault })
    Object.defineProperty(event2, 'preventDefault', { value: preventDefault })

    nav.onWheel(event1)
    expect(currentGroupIndex.value).toBe(1)

    // Rapid second spin during 220ms cooldown
    nav.onWheel(event2)
    expect(currentGroupIndex.value).toBe(1) // Still at 1, prevented runaway flips

    // Fast-forward beyond 220ms
    vi.advanceTimersByTime(230)

    const event3 = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
    Object.defineProperty(event3, 'preventDefault', { value: preventDefault })
    nav.onWheel(event3)
    expect(currentGroupIndex.value).toBe(2)
  })

  it('accumulates sub-threshold wheel deltas before triggering step', () => {
    const nav = createNavigation()

    const preventDefault = vi.fn<() => void>()
    const makeEvent = (dy: number) => {
      const ev = new WheelEvent('wheel', { deltaY: dy, cancelable: true })
      Object.defineProperty(ev, 'preventDefault', { value: preventDefault })
      return ev
    }

    // Two small 15px micro-scrolls (total 30 < 40)
    nav.onWheel(makeEvent(15))
    nav.onWheel(makeEvent(15))
    expect(currentGroupIndex.value).toBe(0)

    // Third micro-scroll puts total at 45 >= 40
    nav.onWheel(makeEvent(15))
    expect(currentGroupIndex.value).toBe(1)
  })

  it('clears accumulated sub-threshold delta after 150ms inactivity', () => {
    const nav = createNavigation()

    const preventDefault = vi.fn<() => void>()
    const makeEvent = (dy: number) => {
      const ev = new WheelEvent('wheel', { deltaY: dy, cancelable: true })
      Object.defineProperty(ev, 'preventDefault', { value: preventDefault })
      return ev
    }

    nav.onWheel(makeEvent(20))
    expect(currentGroupIndex.value).toBe(0)

    // Inactivity timeout
    vi.advanceTimersByTime(160)

    // Another 20 should not trigger because previous 20 was cleared
    nav.onWheel(makeEvent(20))
    expect(currentGroupIndex.value).toBe(0)
  })

  it('steps smoothly in RTL mode when rolling wheel down (nextGroup)', () => {
    settings.direction = 'rtl'
    // In RTL, group 0 is on the right (1600px), group 1 is at 800px, group 2 is at 0px
    mockContainer.innerHTML = ''
    for (let i = 0; i < 3; i += 1) {
      const spread = document.createElement('section')
      spread.dataset.groupIndex = String(i)
      Object.defineProperty(spread, 'offsetLeft', { value: (2 - i) * 800, configurable: true })
      mockContainer.appendChild(spread)
    }

    const nav = createNavigation()
    const preventDefault = vi.fn<() => void>()
    const event = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
    Object.defineProperty(event, 'preventDefault', { value: preventDefault })

    nav.onWheel(event)

    expect(preventDefault).toHaveBeenCalled()
    expect(currentGroupIndex.value).toBe(1)
    expect(mockScrollTo).toHaveBeenCalledWith({ left: 800, top: 0, behavior: 'smooth' })
  })

  it('bypasses wheel interception when Ctrl or Meta key is pressed (browser zoom)', () => {
    const nav = createNavigation()
    const preventDefault = vi.fn<() => void>()

    const ctrlEvent = new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, cancelable: true })
    Object.defineProperty(ctrlEvent, 'preventDefault', { value: preventDefault })
    nav.onWheel(ctrlEvent)

    const metaEvent = new WheelEvent('wheel', { deltaY: 100, metaKey: true, cancelable: true })
    Object.defineProperty(metaEvent, 'preventDefault', { value: preventDefault })
    nav.onWheel(metaEvent)

    expect(preventDefault).not.toHaveBeenCalled()
    expect(currentGroupIndex.value).toBe(0)
  })

  it('clamps to lastGroupIndex and final page when scrolled near bottom in vertical-continuous mode', () => {
    settings.mode = 'vertical-continuous'
    const nav = createNavigation()

    // Mock container layout: clientHeight=800, scrollHeight=2400 (max=1600)
    Object.defineProperty(mockContainer, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 2400, configurable: true })
    Object.defineProperty(mockContainer, 'scrollTop', { value: 1590, configurable: true }) // max - 10

    // Mock spreads with vertical offsetTop and offsetHeight
    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', { value: idx * 800, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: 800, configurable: true })
    })

    nav.onScroll()
    // Trigger requestAnimationFrame
    vi.runAllTimers()

    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(5) // groupFirstPage(2) is 2*2+1 = 5
  })

  it('detects spread via readLine (40% viewport) in vertical-continuous mode', () => {
    settings.mode = 'vertical-continuous'
    const nav = createNavigation()

    Object.defineProperty(mockContainer, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollTop', { value: 650, configurable: true })
    // readLine = 650 + 1000 * 0.4 = 1050

    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', { value: idx * 900, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: 900, configurable: true })
    })
    // Group 0: 0..900, Group 1: 900..1800 (contains 1050!), Group 2: 1800..2700

    nav.onScroll()
    vi.runAllTimers()

    expect(currentGroupIndex.value).toBe(1)
    expect(currentPage.value).toBe(3)
  })

  it('accurately detects short spreads (height < 0.4 * clientHeight) without premature advancing', () => {
    settings.mode = 'vertical-continuous'
    const nav = createNavigation()

    // Mobile viewport: clientHeight=844, short spreads (e.g. 16:9 frames): height=220
    Object.defineProperty(mockContainer, 'clientHeight', { value: 844, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 5000, configurable: true })

    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', { value: idx * 220, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: 220, configurable: true })
    })

    // 1. Scrolled directly to Group 1's top (scrollTop = 220)
    // In old buggy code, readLine = 220 + 844 * 0.4 = 557.6, which fell into Group 2 (440..660), incorrectly advancing to Group 2!
    // With adaptive threshold = Math.min(337.6, 110) = 110, readLine = 220 + 110 = 330, staying accurately inside Group 1 (220..440)!
    currentGroupIndex.value = 1
    currentPage.value = 3
    Object.defineProperty(mockContainer, 'scrollTop', { value: 220, configurable: true })

    nav.onScroll()
    vi.runAllTimers()

    expect(currentGroupIndex.value).toBe(1)
    expect(currentPage.value).toBe(3)

    // 2. User scrolls down past Group 1's midpoint (> 220 + 110 = 330)
    Object.defineProperty(mockContainer, 'scrollTop', { value: 340, configurable: true })

    nav.onScroll()
    vi.runAllTimers()

    // Now it should smoothly transition to Group 2
    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(5)
  })

  it('does not invoke resetAutoTurnCountdown on scroll in vertical-continuous mode', () => {
    settings.mode = 'vertical-continuous'
    const nav = createNavigation()

    nav.onScroll()
    vi.runAllTimers()

    expect(resetAutoTurnCountdown).not.toHaveBeenCalled()
  })

  it('invokes resetAutoTurnCountdown on scroll in paged mode', () => {
    settings.mode = 'vertical-paged'
    const nav = createNavigation()

    nav.onScroll()
    vi.runAllTimers()

    expect(resetAutoTurnCountdown).toHaveBeenCalled()
  })

  it('efficiently resolves group index on large scale (100+ groups) without full scanning', () => {
    settings.mode = 'vertical-continuous'
    mockContainer.innerHTML = ''
    const totalGroups = 120
    const groupHeight = 800

    for (let i = 0; i < totalGroups; i += 1) {
      const spread = document.createElement('section')
      spread.dataset.groupIndex = String(i)
      Object.defineProperty(spread, 'offsetTop', { value: i * groupHeight, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: groupHeight, configurable: true })
      mockContainer.appendChild(spread)
    }

    Object.defineProperty(mockContainer, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', {
      value: totalGroups * groupHeight,
      configurable: true,
    })
    // Jump to group 75: scrollTop such that readLine is within group 75 (75 * 800 = 60000)
    // readLine = position + 1000 * 0.4 = position + 400. Let position = 60200 -> readLine = 60600 (in [60000, 60800])
    Object.defineProperty(mockContainer, 'scrollTop', { value: 60200, configurable: true })

    const pageGroups = computed(() => Array.from({ length: totalGroups }, (_, i) => [i + 1]))
    const lastGroupIndex = computed(() => totalGroups - 1)

    const nav = useReaderNavigation({
      scrollEl,
      settings,
      currentPage,
      currentGroupIndex,
      pageGroups,
      lastGroupIndex,
      clampToScope: (p: number) => p,
      groupIndexForPage: (p: number) => p - 1,
      groupFirstPage: (g: number) => g + 1,
      showChromeTemporarily,
      resetAutoTurnCountdown,
      source: computed(() => 'jm'),
      sourceId: computed(() => 'test-large'),
      nextChapter: computed(() => null),
      prevChapter: computed(() => null),
      scopeId: ref(null),
      router: {
        replace: vi.fn<(_url: string) => Promise<void>>(),
        push: vi.fn<(_url: string) => Promise<void>>(),
      } as unknown as Router,
    })

    nav.onScroll()
    vi.runAllTimers()

    expect(currentGroupIndex.value).toBe(75)
    expect(currentPage.value).toBe(76)
  })

  it('accurately resolves group index when jumping 2 groups in flip mode', () => {
    settings.mode = 'horizontal'
    const nav = createNavigation()

    // Container width 800. Group 0 at 0, Group 1 at 800, Group 2 at 1600.
    // User rapidly scrolls to group 2 (position 1600).
    mockContainer.scrollLeft = 1600
    nav.onScroll()
    vi.runAllTimers()

    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(5)
  })

  it('pre-warms the first pages of nextChapter when reaching chapter end', () => {
    const createdImages: string[] = []
    const OriginalImage = globalThis.Image
    class MockImage {
      set src(val: string) {
        createdImages.push(val)
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image

    try {
      const nextChapterRef = computed(() => ({
        id: 'ch2',
        index: 2,
        title: '第 2 话',
        page_count: 10,
        start: 7,
      }))
      const nav = createNavigation({ nextChapter: nextChapterRef })

      // Preload around group 2 (pages 5-6, the last group in a 6-page chapter)
      void nav.preloadAround(5)
      vi.runAllTimers()

      // Should have preloaded pages including nextChapter's start pages (7, 8)
      expect(createdImages.some((url) => url.includes('/pages/7/file'))).toBe(true)
      expect(createdImages.some((url) => url.includes('/pages/8/file'))).toBe(true)
    } finally {
      globalThis.Image = OriginalImage
    }
  })

  it('silences scroll listener during programmatic jump to prevent page number jitter', () => {
    settings.mode = 'vertical-continuous'
    const nav = createNavigation()

    Object.defineProperty(mockContainer, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollTop', { value: 100, configurable: true })

    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', { value: idx * 900, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: 900, configurable: true })
    })

    // Programmatically jump to group 2 (pages 5, 6)
    nav.goToGroup(2)
    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(5)

    // Intermediate scroll event fires while scrolling past group 0
    Object.defineProperty(mockContainer, 'scrollTop', { value: 100, configurable: true })
    nav.onScroll()
    // Trigger rAF without letting the 320ms timer expire
    vi.advanceTimersByTime(16)

    // Current page MUST NOT be hijacked by intermediate position
    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(5)

    // After programmatic silence timer expires (duration is 400ms for smooth scroll)
    vi.advanceTimersByTime(420)

    // Normal passive scroll event can now update
    nav.onScroll()
    vi.advanceTimersByTime(16)
    expect(currentGroupIndex.value).toBe(0)
    expect(currentPage.value).toBe(1)
  })

  it('downgrades long-distance smooth scroll (>5 groups) to instant behavior', () => {
    const spread10 = document.createElement('section')
    spread10.dataset.groupIndex = '10'
    Object.defineProperty(spread10, 'offsetLeft', { value: 8000, configurable: true })
    mockContainer.appendChild(spread10)

    const nav = createNavigation()
    nav.scrollToGroup(10, 'smooth')

    expect(mockScrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        left: 8000,
        behavior: 'instant',
      }),
    )
  })

  it('prevents concurrent chapter transitions with isSwitchingChapter mutex and uses instant scroll', () => {
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 10,
      start: 7,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({
      nextChapter,
      router: mockRouter,
    })

    expect(nav.isSwitchingChapter.value).toBe(false)

    // Rapid consecutive calls (simulate user spam clicking "next chapter")
    nav.goNextChapter()
    nav.goNextChapter()
    nav.goNextChapter()

    expect(nav.isSwitchingChapter.value).toBe(true)
    // Router replace called exactly ONCE despite 3 rapid calls
    expect(mockReplace).toHaveBeenCalledTimes(1)
    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(7, 'ch2'))

    // And verify scroll behavior is instant (not smooth)
    expect(mockScrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        behavior: 'instant',
      }),
    )

    // Advance timer past 280ms release threshold
    vi.advanceTimersByTime(280)
    expect(nav.isSwitchingChapter.value).toBe(false)
  })

  it('prevents concurrent goPrevChapter transitions and scrolls to chapter end page with instant behavior', () => {
    const prevChapter = computed<Chapter | null>(() => ({
      id: 'ch1',
      index: 1,
      title: 'Chapter 1',
      page_count: 10,
      start: 1,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({
      prevChapter,
      router: mockRouter,
    })

    expect(nav.isSwitchingChapter.value).toBe(false)

    // Rapid consecutive calls
    nav.goPrevChapter()
    nav.goPrevChapter()

    expect(nav.isSwitchingChapter.value).toBe(true)
    // 1 + 10 - 1 = 10 (chapter final page)
    expect(mockReplace).toHaveBeenCalledTimes(1)
    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(10, 'ch1'))

    expect(mockScrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        behavior: 'instant',
      }),
    )

    vi.advanceTimersByTime(280)
    expect(nav.isSwitchingChapter.value).toBe(false)
  })

  it('silences scroll listener when isSwitchingChapter is active', () => {
    settings.mode = 'vertical-continuous'
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 10,
      start: 1,
    }))
    const mockRouter = {
      replace: vi.fn<(_url: string) => Promise<void>>(),
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({
      nextChapter,
      router: mockRouter,
    })

    Object.defineProperty(mockContainer, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollTop', { value: 0, configurable: true })

    // Trigger chapter switch to group 0
    nav.goNextChapter()
    expect(nav.isSwitchingChapter.value).toBe(true)
    expect(currentGroupIndex.value).toBe(0)

    // Fire scroll event while switching (simulating container at bottom)
    Object.defineProperty(mockContainer, 'scrollTop', { value: 2980, configurable: true })
    nav.onScroll()
    vi.advanceTimersByTime(16)

    // Because isSwitchingChapter is true, scroll handler MUST NOT hijack currentGroupIndex to bottom group 2
    expect(currentGroupIndex.value).toBe(0)

    // After mutex and programmatic duration release (480ms)
    vi.advanceTimersByTime(500)
    expect(nav.isSwitchingChapter.value).toBe(false)

    // Now regular scrolling operates normally and updates group index
    nav.onScroll()
    vi.advanceTimersByTime(16)
    expect(currentGroupIndex.value).toBe(2)
  })

  it('does not attach scrollend listener on instant scrollToGroup to prevent premature unlocking', () => {
    const addEventListenerSpy = vi.spyOn(mockContainer, 'addEventListener')
    const nav = createNavigation()

    nav.scrollToGroup(0, 'instant')

    const scrollendCalls = addEventListenerSpy.mock.calls.filter(([event]) => event === 'scrollend')
    expect(scrollendCalls.length).toBe(0)
  })

  it('auto-advances and retreats across chapters at boundaries in paged mode and auto-turn', () => {
    settings.mode = 'vertical-paged'
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 5,
      start: 7,
    }))
    const prevChapter = computed<Chapter | null>(() => ({
      id: 'ch0',
      index: 0,
      title: 'Chapter 0',
      page_count: 4,
      start: 1,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({ nextChapter, prevChapter, router: mockRouter })

    // At last group -> nextGroup goes to ch2
    currentGroupIndex.value = 2
    nav.nextGroup()
    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(7, 'ch2'))

    vi.advanceTimersByTime(360)

    // At first group -> prevGroup goes to ch0
    currentGroupIndex.value = 0
    nav.prevGroup()
    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(4, 'ch0'))

    vi.advanceTimersByTime(360)

    // At last group -> advanceAutoTurn goes to ch2
    currentGroupIndex.value = 2
    nav.advanceAutoTurn()
    expect(mockReplace).toHaveBeenCalledTimes(3)
    expect(mockReplace).toHaveBeenLastCalledWith(chapterReplace(7, 'ch2'))
  })

  it('triggers goNextChapter / goPrevChapter on vertical-continuous overscroll wheel after settle window', () => {
    settings.mode = 'vertical-continuous'
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 6,
      start: 7,
    }))
    const prevChapter = computed<Chapter | null>(() => ({
      id: 'ch0',
      index: 0,
      title: 'Chapter 0',
      page_count: 6,
      start: 1,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({ nextChapter, prevChapter, router: mockRouter })

    Object.defineProperty(mockContainer, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 2400, configurable: true })

    // Scroll to bottom -> settle window (<220ms) ignores inertial ticks
    Object.defineProperty(mockContainer, 'scrollTop', { value: 1600, configurable: true })
    nav.onScroll()
    vi.advanceTimersByTime(16)

    const earlyWheel = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
    nav.onWheel(earlyWheel)
    expect(mockReplace).not.toHaveBeenCalled()

    // After settle window (220ms), rolling wheel down switches to next chapter
    vi.advanceTimersByTime(250)
    const nextWheel = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
    nav.onWheel(nextWheel)
    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(7, 'ch2'))

    // Immediately rolling up inside cooldown does NOT bounce back
    Object.defineProperty(mockContainer, 'scrollTop', { value: 0, configurable: true })
    nav.onWheel(new WheelEvent('wheel', { deltaY: -120, cancelable: true }))
    expect(mockReplace).toHaveBeenCalledTimes(1)

    // After cooldown & settle window, rolling wheel up at top goes to prev chapter
    vi.advanceTimersByTime(400)
    nav.onScroll()
    vi.advanceTimersByTime(250)
    nav.onWheel(new WheelEvent('wheel', { deltaY: -100, cancelable: true }))
    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(6, 'ch0'))

    // Single-screen short chapter does NOT immediately auto-skip right when cooldown ends (needs extra settle window)
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollTop', { value: 0, configurable: true })
    vi.advanceTimersByTime(360)
    nav.onWheel(new WheelEvent('wheel', { deltaY: 100, cancelable: true }))
    expect(mockReplace).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(230)
    nav.onWheel(new WheelEvent('wheel', { deltaY: 100, cancelable: true }))
    expect(mockReplace).toHaveBeenCalledTimes(3)
  })

  it('freezes scroll momentum across two frames on touch overscroll chapter switch and protects programmatic lock', () => {
    settings.mode = 'vertical-continuous'
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 6,
      start: 7,
    }))
    const prevChapter = computed<Chapter | null>(() => ({
      id: 'ch0',
      index: 0,
      title: 'Chapter 0',
      page_count: 6,
      start: 1,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({ nextChapter, prevChapter, router: mockRouter })

    Object.defineProperty(mockContainer, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 2400, configurable: true })
    mockContainer.scrollTop = 1600

    // Reach bottom and settle past 220ms
    nav.onScroll()
    vi.advanceTimersByTime(260)

    // Touch start at bottom, swipe up >= 48px
    nav.onViewportTouchStart({ touches: [{ clientY: 500 }] } as unknown as TouchEvent)
    nav.onViewportTouchEnd({ changedTouches: [{ clientY: 420 }] } as unknown as TouchEvent)

    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(7, 'ch2'))
    expect(nav.isSwitchingChapter.value).toBe(true)
    expect(nav.isChapterSettling.value).toBe(true)
    expect(nav.isProgrammaticScrolling.value).toBe(true)
    // Momentum freeze applied immediately
    expect(mockContainer.style.overflow).toBe('hidden')
    expect(mockContainer.style.scrollSnapType).toBe('none')

    // After 1st rAF, freeze remains active; after 2nd rAF, overflow & scrollSnapType are restored and scrollTo re-snaps
    vi.mocked(mockScrollTo).mockClear()
    vi.advanceTimersByTime(40)
    expect(mockContainer.style.overflow).toBe('')
    expect(mockContainer.style.scrollSnapType).toBe('')
    expect(mockScrollTo).toHaveBeenCalledWith({ left: 0, top: 0, behavior: 'instant' })

    // Even after isSwitchingChapter (280ms) ends, residual unlock during isChapterSettling (480ms) must NOT unlock early
    vi.advanceTimersByTime(300)
    expect(nav.isSwitchingChapter.value).toBe(false)
    expect(nav.isChapterSettling.value).toBe(true)
    nav.unlockProgrammaticScroll()
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    // Shorter lock calls must NOT shorten an active longer lock
    nav.lockProgrammaticScroll(50)
    vi.advanceTimersByTime(60)
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    // After 480ms settling window, programmatic scroll unlocks normally
    vi.advanceTimersByTime(150)
    expect(nav.isChapterSettling.value).toBe(false)
    expect(nav.isProgrammaticScrolling.value).toBe(false)
  })

  it('prevents top overscroll goPrevChapter from being hijacked back to page 1 during settle window', () => {
    settings.mode = 'vertical-continuous'
    const prevChapter = computed<Chapter | null>(() => ({
      id: 'ch0',
      index: 0,
      title: 'Chapter 0',
      page_count: 6,
      start: 1,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({ prevChapter, router: mockRouter })

    Object.defineProperty(mockContainer, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 2400, configurable: true })
    mockContainer.scrollTop = 0

    nav.onScroll()
    vi.advanceTimersByTime(260)

    // Swipe down at top -> goPrevChapter (targets page 6 -> groupIndex 2)
    nav.onViewportTouchStart({ touches: [{ clientY: 200 }] } as unknown as TouchEvent)
    nav.onViewportTouchEnd({ changedTouches: [{ clientY: 300 }] } as unknown as TouchEvent)

    expect(mockReplace).toHaveBeenCalledWith(chapterReplace(6, 'ch0'))
    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(6)

    // Simulate residual iOS bounce scroll event reporting scrollTop = 0 at 320ms (after 280ms mutex)
    vi.advanceTimersByTime(320)
    mockContainer.scrollTop = 0
    nav.onScroll()
    vi.advanceTimersByTime(16)

    // Must NOT hijack currentGroupIndex back to 0 during 480ms settle window
    expect(currentGroupIndex.value).toBe(2)
    expect(currentPage.value).toBe(6)
  })

  it('restores prior inline overflow and scrollSnapType after momentum freeze cleanup', () => {
    settings.mode = 'vertical-continuous'
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 6,
      start: 7,
    }))
    mockContainer.style.overflow = 'auto'
    mockContainer.style.scrollSnapType = 'y mandatory'

    const nav = createNavigation({ nextChapter })
    nav.goNextChapter()

    expect(mockContainer.style.overflow).toBe('hidden')
    expect(mockContainer.style.scrollSnapType).toBe('none')

    vi.advanceTimersByTime(40)
    expect(mockContainer.style.overflow).toBe('auto')
    expect(mockContainer.style.scrollSnapType).toBe('y mandatory')
  })

  it('ignores onViewportTouchStart within boundary cooldown right after chapter switch', () => {
    settings.mode = 'vertical-continuous'
    const nextChapter = computed<Chapter | null>(() => ({
      id: 'ch2',
      index: 2,
      title: 'Chapter 2',
      page_count: 6,
      start: 7,
    }))
    const prevChapter = computed<Chapter | null>(() => ({
      id: 'ch0',
      index: 0,
      title: 'Chapter 0',
      page_count: 6,
      start: 1,
    }))
    const mockReplace = vi.fn<(_url: string) => Promise<void>>()
    const mockRouter = {
      replace: mockReplace,
      push: vi.fn<(_url: string) => Promise<void>>(),
    } as unknown as Router

    const nav = createNavigation({ nextChapter, prevChapter, router: mockRouter })

    Object.defineProperty(mockContainer, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 2400, configurable: true })
    mockContainer.scrollTop = 1600

    nav.goNextChapter()
    expect(mockReplace).toHaveBeenCalledTimes(1)

    // Wait past 280ms mutex, but still inside 350ms boundaryCooldownUntil
    vi.advanceTimersByTime(300)
    expect(nav.isSwitchingChapter.value).toBe(false)

    // Touch start inside cooldown must be ignored and must not arm overscroll
    mockContainer.scrollTop = 0
    nav.onViewportTouchStart({ touches: [{ clientY: 200 }] } as unknown as TouchEvent)
    vi.advanceTimersByTime(100)
    nav.onViewportTouchEnd({ changedTouches: [{ clientY: 320 }] } as unknown as TouchEvent)
    expect(mockReplace).toHaveBeenCalledTimes(1)
  })

  it('uses instant behavior when advanceAutoTurn runs under reduced motion', () => {
    const nav = createNavigation()
    nav.advanceAutoTurn(true)
    expect(mockScrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        behavior: 'instant',
      }),
    )
  })

  it('resolves contiguous LTR/RTL spreads in O(1) via el.children without querySelector and caches fallback lookups', () => {
    settings.mode = 'vertical-continuous'
    Object.defineProperty(mockContainer, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', { value: 3000, configurable: true })
    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', { value: idx * 900, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: 900, configurable: true })
    })

    const querySpy = vi.spyOn(mockContainer, 'querySelector')
    const nav = createNavigation()

    Object.defineProperty(mockContainer, 'scrollTop', { value: 100, configurable: true })
    nav.onScroll()
    vi.advanceTimersByTime(16)
    // Direct el.children[groupIndex] probe succeeds in O(1) with 0 querySelector calls
    expect(querySpy).not.toHaveBeenCalled()

    // Subsequent scroll frames on the same spread also hit O(1) cache with 0 querySelector calls
    Object.defineProperty(mockContainer, 'scrollTop', { value: 120, configurable: true })
    nav.onScroll()
    vi.advanceTimersByTime(16)
    expect(querySpy).not.toHaveBeenCalled()

    // Non-contiguous spread falls back to querySelector once, then stays cached in O(1)
    const distantSpread = document.createElement('section')
    distantSpread.dataset.groupIndex = '9'
    Object.defineProperty(distantSpread, 'offsetTop', { value: 8100, configurable: true })
    mockContainer.appendChild(distantSpread)
    nav.scrollToGroup(9, 'instant')
    expect(querySpy).toHaveBeenCalledTimes(1)
    nav.scrollToGroup(9, 'instant')
    expect(querySpy).toHaveBeenCalledTimes(1)

    // RTL reversed children ([EndCard(3), spread(2), spread(1), spread(0)]) also hit O(1) mirrored probe
    settings.mode = 'horizontal'
    settings.direction = 'rtl'
    mockContainer.innerHTML = ''
    const rtlEndCard = document.createElement('section')
    rtlEndCard.dataset.groupIndex = '3'
    mockContainer.appendChild(rtlEndCard)
    for (let i = 2; i >= 0; i -= 1) {
      const spread = document.createElement('section')
      spread.dataset.groupIndex = String(i)
      Object.defineProperty(spread, 'offsetLeft', { value: (2 - i) * 800, configurable: true })
      mockContainer.appendChild(spread)
    }
    querySpy.mockClear()
    const rtlNav = createNavigation()
    rtlNav.scrollToGroup(0, 'instant')
    rtlNav.scrollToGroup(2, 'instant')
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('batches layout reads before el.scrollTo on instant scrollToGroup to avoid write-then-read ForcedReflow', () => {
    settings.mode = 'vertical-continuous'
    const ops: string[] = []
    Object.defineProperty(mockContainer, 'clientHeight', {
      get() {
        ops.push('read:clientHeight')
        return 800
      },
      configurable: true,
    })
    Object.defineProperty(mockContainer, 'scrollHeight', {
      get() {
        ops.push('read:scrollHeight')
        return 2400
      },
      configurable: true,
    })
    Object.defineProperty(mockContainer, 'scrollTop', {
      get() {
        ops.push('read:scrollTop')
        return 0
      },
      configurable: true,
    })
    mockContainer.scrollTo = ((options?: ScrollToOptions | number, y?: number) => {
      ops.push('write:scrollTo')
      mockScrollTo(options, y)
    }) as typeof mockContainer.scrollTo

    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', {
        get() {
          ops.push(`read:offsetTop:${idx}`)
          return idx * 800
        },
        configurable: true,
      })
    })

    const nav = createNavigation()
    nav.scrollToGroup(1, 'instant')

    const writeIndex = ops.indexOf('write:scrollTo')
    expect(writeIndex).toBeGreaterThan(-1)
    // Strictly ZERO DOM geometry reads after el.scrollTo write
    expect(ops.slice(writeIndex + 1)).toEqual([])
    // progressValue is synchronously computed from pre-read targetPos (800) / max (1600) = 0.5
    expect(nav.progressValue.value).toBeCloseTo(0.5)

    // Jumping back to group 0 (top) in multi-group vertical mode performs ZERO layout reads
    ops.length = 0
    nav.scrollToGroup(0, 'instant')
    expect(ops).toEqual(['write:scrollTo'])
    expect(nav.progressValue.value).toBe(0)
  })

  it('skips 60Hz progressValue writes during scroll and defers scrollend sync to clean rAF without unlocking programmatic lock', () => {
    settings.mode = 'vertical-continuous'
    let scrollHeightReads = 0
    Object.defineProperty(mockContainer, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(mockContainer, 'scrollHeight', {
      get() {
        scrollHeightReads += 1
        return 3000
      },
      configurable: true,
    })
    const spreads = mockContainer.querySelectorAll('section')
    spreads.forEach((spread, idx) => {
      Object.defineProperty(spread, 'offsetTop', { value: idx * 900, configurable: true })
      Object.defineProperty(spread, 'offsetHeight', { value: 900, configurable: true })
    })

    const nav = createNavigation()
    expect(nav.progressValue.value).toBe(0)

    // Intra-group scroll should NOT churn progressValue (visual bar is CSS scroll-timeline driven)
    Object.defineProperty(mockContainer, 'scrollTop', { value: 200, configurable: true })
    nav.onScroll()
    vi.advanceTimersByTime(16)
    expect(nav.progressValue.value).toBe(0)

    // Lock programmatic scroll and fire onScrollEnd: must defer layout read to clean rAF (0 sync reads) and NOT release lock
    nav.lockProgrammaticScroll(480)
    scrollHeightReads = 0
    nav.onScrollEnd()
    expect(scrollHeightReads).toBe(0)
    vi.advanceTimersByTime(16)
    expect(scrollHeightReads).toBe(1)
    expect(nav.progressValue.value).toBeCloseTo(0.1)
    expect(nav.isProgrammaticScrolling.value).toBe(true)
  })

  it('enforces low priority, bounded LRU cap, and max-2 concurrent img.decode() in preloadAround', async () => {
    const OriginalImage = globalThis.Image
    const instances: Array<{ src: string; fetchPriority?: string; decoding?: string }> = []
    let activeDecodes = 0
    let peakDecodes = 0
    const pendingResolvers: Array<() => void> = []

    class DecodeMockImage {
      decoding = ''
      fetchPriority = ''
      complete = false
      naturalWidth = 0
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      set src(val: string) {
        this._src = val
        if (!val) return
        instances.push({ src: val, fetchPriority: this.fetchPriority, decoding: this.decoding })
        this.complete = true
        this.naturalWidth = 800
        this.onload?.()
      }
      get src() {
        return this._src
      }
      decode() {
        activeDecodes += 1
        peakDecodes = Math.max(peakDecodes, activeDecodes)
        return new Promise<void>((resolve) => {
          pendingResolvers.push(() => {
            activeDecodes -= 1
            resolve()
          })
        })
      }
    }

    globalThis.Image = DecodeMockImage as unknown as typeof Image

    try {
      const pageGroups = computed(() =>
        Array.from({ length: 12 }, (_, idx) => [idx * 2 + 1, idx * 2 + 2]),
      )
      const pageRecords = ref(
        new Map<number, { index: number; file: string; ext: string; cached: boolean }>(),
      )
      const nav = createNavigation({
        pageGroups,
        lastGroupIndex: computed(() => 11),
        groupIndexForPage: (p: number) => Math.floor((p - 1) / 2),
        pageRecords: computed(() => pageRecords.value),
      })

      // Preload around group 1 -> enqueues forward group [5, 6] BEFORE backward group [1, 2]
      void nav.preloadAround(3)
      vi.advanceTimersByTime(200)

      expect(instances).toHaveLength(4)
      expect(instances[0]?.src).toContain('/pages/5/file')
      expect(instances[1]?.src).toContain('/pages/6/file')
      expect(instances[2]?.src).toContain('/pages/1/file')
      expect(instances[3]?.src).toContain('/pages/2/file')
      expect(instances.every((i) => i.fetchPriority === 'low')).toBe(true)
      expect(instances.every((i) => i.decoding === 'async')).toBe(true)
      // Concurrency strictly capped at 2
      expect(peakDecodes).toBe(2)
      expect(activeDecodes).toBe(2)

      // Resolving first 2 starts next 2
      pendingResolvers.shift()?.()
      pendingResolvers.shift()?.()
      await Promise.resolve()
      await Promise.resolve()
      expect(peakDecodes).toBe(2)
      expect(activeDecodes).toBe(2)

      // Once pageRecords arrives with .webp ext, URL-keyed pool preloads the exact .webp URL instead of sticking on bare /file
      pageRecords.value = new Map([
        [5, { index: 5, file: '00005.webp', ext: '.webp', cached: true }],
      ])
      void nav.preloadAround(3)
      vi.advanceTimersByTime(200)
      expect(instances.some((i) => i.src.endsWith('/pages/5/file.webp'))).toBe(true)
    } finally {
      globalThis.Image = OriginalImage
    }
  })

  it('removes stale scrollend listener from a 0px smooth scroll before a later instant jump (PITFALLS #158)', () => {
    const nav = createNavigation()

    // Smooth scroll with 0px delta: registers { once: true } scrollend, which never fires
    nav.scrollToGroup(0, 'smooth')
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    // Later non-chapter instant jump (isSwitchingChapter & isChapterSettling are both false)
    nav.scrollToGroup(2, 'instant')
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    // Browser fires scrollend for the instant jump -> must NOT prematurely unlock!
    mockContainer.dispatchEvent(new Event('scrollend'))
    expect(nav.isProgrammaticScrolling.value).toBe(true)
  })

  it('reports progressValue = 1 for zero-scroll 1-page chapters in both RTL and LTR', () => {
    settings.mode = 'horizontal'
    settings.direction = 'rtl'
    Object.defineProperty(mockContainer, 'scrollWidth', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'clientWidth', { value: 800, configurable: true })
    Object.defineProperty(mockContainer, 'scrollLeft', { value: 0, configurable: true })

    const nav = createNavigation()
    nav.onScrollEnd()
    vi.advanceTimersByTime(16)
    expect(nav.progressValue.value).toBe(1)

    settings.direction = 'ltr'
    nav.onScrollEnd()
    vi.advanceTimersByTime(16)
    expect(nav.progressValue.value).toBe(1)

    // Multi-page RTL still inverts properly when max > 0
    settings.direction = 'rtl'
    Object.defineProperty(mockContainer, 'scrollWidth', { value: 1600, configurable: true })
    Object.defineProperty(mockContainer, 'scrollLeft', { value: 800, configurable: true })
    nav.onScrollEnd()
    vi.advanceTimersByTime(16)
    expect(nav.progressValue.value).toBe(0)
    Object.defineProperty(mockContainer, 'scrollLeft', { value: 0, configurable: true })
    nav.onScrollEnd()
    vi.advanceTimersByTime(16)
    expect(nav.progressValue.value).toBe(1)
  })

  it('decouples slow network fetches from decode slots, preserves predecodePool across scopeId chapter switches, and clears on sourceId change / LRU eviction', async () => {
    const OriginalImage = globalThis.Image
    const images: Array<{
      initialSrc: string
      src: string
      complete: boolean
      naturalWidth: number
      onload: (() => void) | null
      onerror: (() => void) | null
      decodeCalls: number
      resolveDecode?: () => void
    }> = []

    class ControlledMockImage {
      decoding = ''
      fetchPriority = ''
      complete = false
      naturalWidth = 0
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      decodeCalls = 0
      initialSrc = ''
      resolveDecode?: () => void
      private _src = ''
      set src(val: string) {
        if (!this.initialSrc && val) this.initialSrc = val
        this._src = val
      }
      get src() {
        return this._src
      }
      constructor() {
        images.push(this)
      }
      decode() {
        this.decodeCalls += 1
        return new Promise<void>((resolve) => {
          this.resolveDecode = resolve
        })
      }
    }

    globalThis.Image = ControlledMockImage as unknown as typeof Image

    try {
      const sourceId = ref('comic-a')
      const scopeId = ref<string | null>('ch1')
      const pageGroups = computed(() =>
        Array.from({ length: 12 }, (_, idx) => [idx * 2 + 1, idx * 2 + 2]),
      )
      const nav = createNavigation({
        sourceId: computed(() => sourceId.value),
        scopeId,
        pageGroups,
        lastGroupIndex: computed(() => 11),
        groupIndexForPage: (p: number) => Math.floor((p - 1) / 2),
      })

      // Enqueue group 2 ([5, 6]) and group 0 ([1, 2])
      void nav.preloadAround(3)
      vi.advanceTimersByTime(200)
      expect(images).toHaveLength(4)

      // Slow uncached fetches for pages 5 & 6 haven't loaded yet -> 0 decode slots occupied
      expect(images.every((img) => img.decodeCalls === 0)).toBe(true)

      // Faster cached pages 1 & 2 finish loading first -> immediately acquire both decode slots!
      images[2]!.onload?.()
      images[3]!.onload?.()
      expect(images[2]!.decodeCalls).toBe(1)
      expect(images[3]!.decodeCalls).toBe(1)
      expect(images[0]!.decodeCalls).toBe(0)

      // Switch chapters within the same comic (scopeId changes) -> preserves warm predecodePool!
      scopeId.value = 'ch2'
      expect(images.every((img) => img.src !== '')).toBe(true)

      // Switch to a different comic (sourceId changes) -> immediately clears pool, nulls handlers, resets src = ''
      sourceId.value = 'comic-b'
      expect(images.every((img) => img.src === '')).toBe(true)
      expect(images.every((img) => img.onload === null && img.onerror === null)).toBe(true)

      // Resolve stale decode from comic-a -> must not corrupt comic-b's fresh decode pool
      images[2]!.resolveDecode?.()
      await Promise.resolve()

      // LRU eviction (>8 entries on desktop): enqueue 3 groups of 4 unique pages = 12 total
      images.length = 0
      void nav.preloadAround(3) // pages 5, 6, 1, 2 (4)
      vi.advanceTimersByTime(200)
      void nav.preloadAround(9) // pages 11, 12, 7, 8 (8)
      vi.advanceTimersByTime(200)
      void nav.preloadAround(15) // pages 17, 18, 13, 14 -> evicts oldest 4 (5, 6, 1, 2)
      vi.advanceTimersByTime(200)

      expect(images).toHaveLength(12)
      for (const evicted of images.slice(0, 4)) {
        expect(evicted.src).toBe('')
        expect(evicted.onload).toBeNull()
        expect(evicted.onerror).toBeNull()
      }
      for (const kept of images.slice(4)) {
        expect(kept.src).not.toBe('')
      }
    } finally {
      globalThis.Image = OriginalImage
    }
  })

  it('cancels an armed debounced preloadAround timer synchronously when sourceId, scopeId, or pageCacheVersion changes', () => {
    const OriginalImage = globalThis.Image
    const requestedUrls: string[] = []

    class TrackingMockImage {
      decoding = ''
      fetchPriority = ''
      complete = false
      naturalWidth = 0
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      set src(val: string) {
        this._src = val
        if (val) requestedUrls.push(val)
      }
      get src() {
        return this._src
      }
    }

    globalThis.Image = TrackingMockImage as unknown as typeof Image

    try {
      const sourceId = ref('comic-a')
      const scopeId = ref<string | null>('ch1')
      const pageCacheVersion = ref<string | undefined>('v1')
      const pageGroups = computed(() => [
        [1, 2],
        [3, 4],
        [5, 6],
      ])
      const nav = createNavigation({
        sourceId: computed(() => sourceId.value),
        scopeId,
        pageCacheVersion: computed(() => pageCacheVersion.value),
        pageGroups,
        lastGroupIndex: computed(() => 2),
        groupIndexForPage: (p: number) => Math.floor((p - 1) / 2),
      })

      // Arm 150ms debounced preload on comic-a, then switch to uncached comic-b before debounce fires
      void nav.preloadAround(3)
      sourceId.value = 'comic-b'
      vi.advanceTimersByTime(200)
      expect(requestedUrls).toEqual([])

      // Same cancellation applies on scopeId and pageCacheVersion changes
      void nav.preloadAround(3)
      scopeId.value = 'ch2'
      vi.advanceTimersByTime(200)
      expect(requestedUrls).toEqual([])

      void nav.preloadAround(3)
      pageCacheVersion.value = 'v2'
      vi.advanceTimersByTime(200)
      expect(requestedUrls).toEqual([])

      // Subsequent preload on the active comic still works normally
      void nav.preloadAround(3)
      vi.advanceTimersByTime(200)
      expect(requestedUrls.length).toBeGreaterThan(0)
      expect(requestedUrls.every((url) => url.includes('/comic-b/'))).toBe(true)
    } finally {
      globalThis.Image = OriginalImage
    }
  })

  it('keeps forward predecode pages at MRU end so constrained pool evicts backward pages first', () => {
    const OriginalImage = globalThis.Image
    const OriginalDpr = window.devicePixelRatio
    const byInitialPage = new Map<number, { src: string }>()

    class LruMockImage {
      decoding = ''
      fetchPriority = ''
      complete = false
      naturalWidth = 0
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      set src(val: string) {
        this._src = val
        const m = val.match(/\/pages\/(\d+)\//)
        if (m) byInitialPage.set(Number(m[1]), this)
      }
      get src() {
        return this._src
      }
    }

    globalThis.Image = LruMockImage as unknown as typeof Image
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true })

    try {
      // Constrained pool limit = 4 (DPR >= 2.5): 3 spreads of 2 pages + 1 tail page [7]
      const pageGroups = computed(() => [[1, 2], [3, 4], [5, 6], [7]])
      const nav = createNavigation({
        pageGroups,
        lastGroupIndex: computed(() => 3),
        groupIndexForPage: (p: number) => Math.floor((p - 1) / 2),
      })

      // At group 1 ([3, 4]): candidates are forward [5, 6] then backward [1, 2] -> fills 4 slots
      void nav.preloadAround(3)
      vi.advanceTimersByTime(200)
      expect([1, 2, 5, 6].every((p) => byInitialPage.get(p)?.src !== '')).toBe(true)

      // Advance to group 2 ([5, 6]): 3 new pages ([7, 3, 4]) enter the 4-slot pool ->
      // backward pages 1 & 2 MUST be evicted first while forward page 5 survives at MRU end
      void nav.preloadAround(5)
      vi.advanceTimersByTime(200)
      expect(byInitialPage.get(1)?.src).toBe('')
      expect(byInitialPage.get(2)?.src).toBe('')
      expect(byInitialPage.get(5)?.src).not.toBe('')
      expect(byInitialPage.get(7)?.src).not.toBe('')
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: OriginalDpr, configurable: true })
      globalThis.Image = OriginalImage
    }
  })

  it('detaches scrollend listener via AbortSignal even if scrollEl changes before scrollend fires', () => {
    const scope = effectScope()
    let nav!: ReturnType<typeof useReaderNavigation>
    scope.run(() => {
      nav = createNavigation()
    })

    const oldEl = mockContainer
    nav.scrollToGroup(1, 'smooth')
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    // Replace scrollEl before oldEl dispatches scrollend, then re-lock on new element
    const newEl = document.createElement('main')
    newEl.scrollTo = mockScrollTo as unknown as typeof newEl.scrollTo
    scrollEl.value = newEl
    nav.lockProgrammaticScroll(400)
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    // Late scrollend from oldEl must NOT unlock the new programmatic scroll lock
    oldEl.dispatchEvent(new Event('scrollend'))
    expect(nav.isProgrammaticScrolling.value).toBe(true)

    scope.stop()
  })
})
