import { describe, it, expect, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import ReaderFilmstrip from '@/components/reader/ReaderFilmstrip.vue'
import readerFilmstripSource from '@/components/reader/ReaderFilmstrip.vue?raw'

describe('ReaderFilmstrip - Filmstrip Scrubber Component', () => {
  const defaultProps = {
    open: true,
    source: 'jm',
    sourceId: '123456',
    orderedGroups: [
      { pages: [1, 2], index: 0 },
      { pages: [3, 4], index: 1 },
      { pages: [5, 6], index: 2 },
    ],
    currentGroupIndex: 1,
    currentPage: 3,
    total: 6,
    mode: 'horizontal' as const,
    pagesPerView: 2,
    rtlHorizontal: false,
    toLocalPage: (p: number) => p,
  }

  it('renders groups and tiles when open', () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: defaultProps,
    })

    expect(wrapper.find('.reader-filmstrip').exists()).toBe(true)
    const groups = wrapper.findAll('.filmstrip-group')
    expect(groups.length).toBe(3)

    const tiles = wrapper.findAll('.filmstrip-tile')
    expect(tiles.length).toBe(6)
  })

  it('highlights active group and active page correctly', () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: defaultProps,
    })

    // Group 1 is active
    const activeGroup = wrapper.find('.filmstrip-group.group-active')
    expect(activeGroup.exists()).toBe(true)
    expect(activeGroup.attributes('data-group-index')).toBe('1')

    // Page 3 is active
    const activeTile = wrapper.find('.filmstrip-tile[data-page-active="true"]')
    expect(activeTile.exists()).toBe(true)
    expect(activeTile.attributes('data-page')).toBe('3')
  })

  it('emits selectGroup and selectPage when a tile is clicked', async () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: defaultProps,
    })

    const tile5 = wrapper.find('.filmstrip-tile[data-page="5"]')
    await tile5.trigger('click')

    expect(wrapper.emitted('selectGroup')).toBeTruthy()
    expect(wrapper.emitted('selectGroup')?.[0]).toEqual([2])
    expect(wrapper.emitted('selectPage')).toBeTruthy()
    expect(wrapper.emitted('selectPage')?.[0]).toEqual([5])
  })

  it('clears rail drag state when pointer is released outside the rail', async () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: defaultProps,
    })

    const dispatchPointer = (target: EventTarget, type: string, props: Record<string, unknown>) => {
      target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), props))
    }
    const rail = wrapper.find('.filmstrip-rail').element as HTMLElement
    rail.hasPointerCapture = () => false
    rail.setPointerCapture = () => {}
    rail.releasePointerCapture = () => {}
    dispatchPointer(rail, 'pointerdown', {
      button: 0,
      pointerType: 'mouse',
      clientX: 100,
      pointerId: 1,
    })
    // 未超过拖拽阈值即移出轨道并在轨道外抬手：window pointerup 必须清理拖拽态
    window.dispatchEvent(new Event('pointerup'))
    dispatchPointer(rail, 'pointermove', {
      clientX: 200,
      pointerType: 'mouse',
      buttons: 1,
      pointerId: 1,
    })

    const tile5 = wrapper.find('.filmstrip-tile[data-page="5"]')
    await tile5.trigger('click')
    expect(wrapper.emitted('selectGroup')?.[0]).toEqual([2])
    expect(wrapper.emitted('selectPage')?.[0]).toEqual([5])
    wrapper.unmount()
  })

  it('supports keyboard navigation via Enter and Space keys', async () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: defaultProps,
    })

    const tile1 = wrapper.find('.filmstrip-tile[data-page="1"]')
    expect(tile1.attributes('role')).toBe('button')
    expect(tile1.attributes('tabindex')).toBe('0')

    await tile1.trigger('keydown.enter')
    expect(wrapper.emitted('selectGroup')?.[0]).toEqual([0])
    expect(wrapper.emitted('selectPage')?.[0]).toEqual([1])

    await tile1.trigger('keydown.enter', { repeat: true })
    await tile1.trigger('keydown.space', { repeat: true })
    expect(wrapper.emitted('selectGroup')).toHaveLength(1)
    expect(wrapper.emitted('selectPage')).toHaveLength(1)
  })

  it('emits close when clicking the close button or backdrop', async () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: defaultProps,
    })

    const backdrop = wrapper.find('.filmstrip-backdrop')
    expect(backdrop.exists()).toBe(true)
    await backdrop.trigger('click')
    expect(wrapper.emitted('close')).toBeTruthy()

    const closeBtn = wrapper.find('.filmstrip-close-btn')
    expect(closeBtn.classes()).toEqual(
      expect.arrayContaining(['btn', 'btn-ghost', 'btn-sm', 'btn-shape-circle', 'is-reader']),
    )
    await closeBtn.trigger('click')
    expect(wrapper.emitted('close')?.length).toBe(2)
  })

  it('reflects RTL direction in rail when rtlHorizontal is true', () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        rtlHorizontal: true,
      },
    })

    const rail = wrapper.find('.filmstrip-rail')
    expect(rail.attributes('dir')).toBe('rtl')
  })

  it('scopes groups to current chapter and shows chapter switch buttons in multi-chapter comics', async () => {
    const chapters = [
      { id: 'c1', index: 0, title: '第 1 话', page_count: 2, start: 1 },
      { id: 'c2', index: 1, title: '第 2 话', page_count: 4, start: 3 },
    ]

    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        chapters,
        currentChapterId: 'c2',
      },
    })

    // Chapter 2 spans pages 3..6 (groups index 1 and 2)
    const groups = wrapper.findAll('.filmstrip-group')
    expect(groups.length).toBe(2)

    // Title should show Chapter 2 title
    expect(wrapper.find('.filmstrip-chapter-title').text()).toBe('第 2 话')

    // Previous chapter button should exist
    const prevBtn = wrapper.find('.filmstrip-chap-btn')
    expect(prevBtn.exists()).toBe(true)
    expect(prevBtn.classes()).toEqual(
      expect.arrayContaining(['btn', 'btn-ghost', 'btn-xs', 'is-reader']),
    )
    await prevBtn.trigger('click')
    expect(wrapper.emitted('selectChapter')?.[0]).toEqual(['c1'])
  })

  it('smoothly centers target tile and locks click navigation against back-and-forth oscillation', async () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: [
          { pages: [1], index: 0 },
          { pages: [2], index: 1 },
          { pages: [3], index: 2 },
          { pages: [4], index: 3 },
          { pages: [5], index: 4 },
        ],
        currentGroupIndex: 0,
        currentPage: 1,
        total: 5,
        pagesPerView: 1,
      },
    })

    const rail = wrapper.find('.filmstrip-rail').element as HTMLElement
    const scrollToSpy = vi.fn<(options?: ScrollToOptions) => void>()
    rail.scrollTo = scrollToSpy as unknown as typeof rail.scrollTo

    const tile5 = wrapper.find('.filmstrip-tile[data-page="5"]')
    await tile5.trigger('click')

    // Clicked target should trigger scrollTo immediately
    expect(scrollToSpy).toHaveBeenCalled()

    // Subsequent transient jitter to currentGroupIndex within lock window should NOT trigger jittery centering
    scrollToSpy.mockClear()
    await wrapper.setProps({ currentGroupIndex: 2 } as Record<string, unknown>)
    expect(scrollToSpy).not.toHaveBeenCalled()
  })

  it('properly hydrates thumbnails in subsequent chapters of large multi-chapter comics (>24 groups)', () => {
    // 60 groups total: Chapter 1 has 30 groups (pages 1..30), Chapter 2 has 30 groups (pages 31..60)
    const largeGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))

    const chapters = [
      { id: 'c1', index: 0, title: '第 1 话', page_count: 30, start: 1 },
      { id: 'c2', index: 1, title: '第 2 话', page_count: 30, start: 31 },
    ]

    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: largeGroups,
        chapters,
        currentChapterId: 'c2',
        currentGroupIndex: 30, // First group of chapter 2 (global index 30)
        currentPage: 31,
        total: 60,
        pagesPerView: 1,
      },
    })

    // Chapter 2 has 30 groups, which exceeds fullHydrationThreshold (24)
    const scopedGroupElements = wrapper.findAll('.filmstrip-group')
    expect(scopedGroupElements.length).toBe(30)

    // With local index hydration, images in the active window (around local index 0) MUST be hydrated
    const hydratedImgs = wrapper.findAll('.filmstrip-tile img')
    expect(hydratedImgs.length).toBeGreaterThanOrEqual(1)
    expect(hydratedImgs.length).toBeLessThanOrEqual(25)

    // The active first group of chapter 2 (local index 0) must contain a hydrated img
    const firstGroup = scopedGroupElements[0]
    expect(firstGroup).toBeDefined()
    const firstTileImg = firstGroup!.find('img.tile-thumb')
    expect(firstTileImg.exists()).toBe(true)
    expect(firstTileImg.attributes('src')).toContain('/31')
  })

  it('hydrates group 0 accurately in RTL reversed orderedGroups (>24 groups)', () => {
    // RTL mode reverses orderedGroups: index 59 is at array slot 0, index 0 is at array slot 59
    const rtlGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    })).toReversed()

    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: rtlGroups,
        currentGroupIndex: 0,
        currentPage: 1,
        total: 60,
        pagesPerView: 1,
        rtlHorizontal: true,
      },
    })

    const group0 = wrapper.find('.filmstrip-group[data-group-index="0"]')
    expect(group0.exists()).toBe(true)
    expect(group0.find('img.tile-thumb').exists()).toBe(true)
    expect(group0.find('img.tile-thumb').attributes('src')).toContain('/pages/1/thumbnail.webp')

    // Distant group 59 should remain quiescent
    const group59 = wrapper.find('.filmstrip-group[data-group-index="59"]')
    expect(group59.find('img.tile-thumb').exists()).toBe(false)
  })

  it('hydrates distant thumbnails around dragged viewport on rail scrollend', async () => {
    const largeGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))

    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: largeGroups,
        currentGroupIndex: 0,
        currentPage: 1,
        total: 60,
        pagesPerView: 1,
      },
    })

    // Initially group 45 (page 46) is outside ±12 window and unhydrated
    expect(wrapper.find('.filmstrip-group[data-group-index="45"] img.tile-thumb').exists()).toBe(
      false,
    )

    const rail = wrapper.find('.filmstrip-rail')
    const railEl = rail.element as HTMLElement
    // Flush initial-open active-tile centering before simulating user drag scroll position
    await wrapper.vm.$nextTick()
    Object.defineProperty(railEl, 'scrollWidth', { value: 6000, configurable: true })
    Object.defineProperty(railEl, 'clientWidth', { value: 600, configurable: true })
    // Scroll to ~76% of maxScroll (5400 * 45/59 ≈ 4118)
    Object.defineProperty(railEl, 'scrollLeft', {
      value: 4118,
      writable: true,
      configurable: true,
    })

    await rail.trigger('scrollend')

    expect(wrapper.find('.filmstrip-group[data-group-index="45"] img.tile-thumb').exists()).toBe(
      true,
    )
  })

  it('hydrates the last reading group instead of page 1 when currentGroupIndex is on the End Card (LTR & RTL)', () => {
    const ltrGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))

    // LTR End Card (currentGroupIndex === orderedGroups.length === 60)
    const ltrWrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: ltrGroups,
        currentGroupIndex: 60,
        currentPage: 60,
        total: 60,
        pagesPerView: 1,
        rtlHorizontal: false,
      },
    })
    expect(ltrWrapper.find('.filmstrip-group[data-group-index="59"] img.tile-thumb').exists()).toBe(
      true,
    )
    expect(ltrWrapper.find('.filmstrip-group[data-group-index="0"] img.tile-thumb').exists()).toBe(
      false,
    )

    // RTL End Card (orderedGroups reversed: group 59 at slot 0, group 0 at slot 59)
    const rtlWrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: ltrGroups.toReversed(),
        currentGroupIndex: 60,
        currentPage: 60,
        total: 60,
        pagesPerView: 1,
        rtlHorizontal: true,
      },
    })
    expect(rtlWrapper.find('.filmstrip-group[data-group-index="59"] img.tile-thumb').exists()).toBe(
      true,
    )
    expect(rtlWrapper.find('.filmstrip-group[data-group-index="0"] img.tile-thumb').exists()).toBe(
      false,
    )
  })

  it('appends pageCacheVersion to thumbnail URLs and converges in O(log N) via binarySearchNearestIndex (LTR & RTL)', async () => {
    const groups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))

    // 1) LTR with mocked DOM geometry + pageCacheVersion
    const ltrWrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: groups,
        currentGroupIndex: 0,
        currentPage: 1,
        total: 60,
        pagesPerView: 1,
        rtlHorizontal: false,
        pageCacheVersion: '2026-12-04 16:30:00',
      },
    })

    const firstThumb = ltrWrapper.find('.filmstrip-group[data-group-index="0"] img.tile-thumb')
    expect(firstThumb.attributes('src')).toContain('v=2026-12-04+16%3A30%3A00')

    const ltrRail = ltrWrapper.find('.filmstrip-rail')
    const ltrRailEl = ltrRail.element as HTMLElement
    Object.defineProperty(ltrRailEl, 'getBoundingClientRect', {
      value: () => ({ left: 0, right: 400, width: 400, top: 0, bottom: 80, height: 80 }),
      configurable: true,
    })
    let ltrRectCalls = 0
    Array.from(ltrRailEl.children).forEach((child, idx) => {
      // Viewport center is 200; place child 42 across [180, 240]
      const left = (idx - 42) * 60 + 180
      Object.defineProperty(child, 'getBoundingClientRect', {
        value: () => {
          ltrRectCalls += 1
          return { left, right: left + 60, width: 60, top: 0, bottom: 80, height: 80 }
        },
        configurable: true,
      })
    })

    await ltrRail.trigger('scrollend')
    expect(ltrRectCalls).toBeLessThanOrEqual(8)
    expect(ltrWrapper.find('.filmstrip-group[data-group-index="42"] img.tile-thumb').exists()).toBe(
      true,
    )

    // 2) RTL with descending child coordinates (idx 0 rightmost, idx 59 leftmost)
    const rtlWrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: groups,
        currentGroupIndex: 0,
        currentPage: 1,
        total: 60,
        pagesPerView: 1,
        rtlHorizontal: true,
      },
    })
    const rtlRail = rtlWrapper.find('.filmstrip-rail')
    const rtlRailEl = rtlRail.element as HTMLElement
    Object.defineProperty(rtlRailEl, 'getBoundingClientRect', {
      value: () => ({ left: 0, right: 400, width: 400, top: 0, bottom: 80, height: 80 }),
      configurable: true,
    })
    let rtlRectCalls = 0
    Array.from(rtlRailEl.children).forEach((child, idx) => {
      // RTL: as idx increases, x decreases! Place child 38 across [170, 230] (covering center 200)
      const left = (38 - idx) * 60 + 170
      Object.defineProperty(child, 'getBoundingClientRect', {
        value: () => {
          rtlRectCalls += 1
          return { left, right: left + 60, width: 60, top: 0, bottom: 80, height: 80 }
        },
        configurable: true,
      })
    })

    await rtlRail.trigger('scrollend')
    expect(rtlRectCalls).toBeLessThanOrEqual(8)
    expect(rtlWrapper.find('.filmstrip-group[data-group-index="38"] img.tile-thumb').exists()).toBe(
      true,
    )
  })

  it('centers the active tile on initial mount when open starts as true', async () => {
    const groups = Array.from({ length: 10 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))
    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        open: true,
        orderedGroups: groups,
        currentGroupIndex: 7,
        currentPage: 8,
        total: 10,
        pagesPerView: 1,
      },
    })

    const rail = wrapper.find('.filmstrip-rail').element as HTMLElement
    const scrollToSpy = vi.fn<(options?: ScrollToOptions) => void>()
    rail.scrollTo = scrollToSpy as unknown as typeof rail.scrollTo

    await wrapper.vm.$nextTick()
    expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }))
  })

  it('omits redundant quiescent paper DOM nodes on unhydrated tiles and keeps data-hydrated state accurate', () => {
    const largeGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))
    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: largeGroups,
        currentGroupIndex: 0,
        currentPage: 1,
        total: 60,
        pagesPerView: 1,
      },
    })

    expect(wrapper.find('.tile-quiescent-paper').exists()).toBe(false)
    expect(wrapper.find('.quiescent-page-mark').exists()).toBe(false)

    // Hydrated group 0 tile marks data-hydrated="true" and renders img + badge
    const tile1 = wrapper.find('.filmstrip-tile[data-page="1"]')
    expect(tile1.attributes('data-hydrated')).toBe('true')
    expect(tile1.find('img.tile-thumb').exists()).toBe(true)
    expect(tile1.find('.tile-badge').text()).toBe('1')

    // Distant unhydrated group 50 omits img & redundant inner paper wrapper while keeping badge
    const tile51 = wrapper.find('.filmstrip-tile[data-page="51"]')
    expect(tile51.attributes('data-hydrated')).toBeUndefined()
    expect(tile51.find('img.tile-thumb').exists()).toBe(false)
    expect(tile51.find('.tile-badge').text()).toBe('51')
  })

  it('tracks per-group page counts for intrinsic sizing and keeps active/hydrated groups content-visibility: visible', () => {
    const mixedGroups = [
      { pages: [1], index: 0 }, // 1-page cover spread in 4-up mode
      ...Array.from({ length: 28 }, (_, i) => ({
        pages: [2 + i * 4, 3 + i * 4, 4 + i * 4, 5 + i * 4],
        index: i + 1,
      })),
      { pages: [114, 115, 116], index: 29 }, // 3-page tail spread
    ]

    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: mixedGroups,
        currentGroupIndex: 0,
        currentPage: 1,
        total: 116,
        pagesPerView: 4,
      },
    })

    const coverGroup = wrapper.find('.filmstrip-group[data-group-index="0"]')
    const fullGroup = wrapper.find('.filmstrip-group[data-group-index="1"]')
    const distantTailGroup = wrapper.find('.filmstrip-group[data-group-index="29"]')

    expect(coverGroup.attributes('data-group-pages')).toBe('1')
    expect(coverGroup.attributes('data-hydrated')).toBe('true')
    expect(fullGroup.attributes('data-group-pages')).toBe('4')
    expect(fullGroup.attributes('data-hydrated')).toBe('true')
    expect(distantTailGroup.attributes('data-group-pages')).toBe('3')
    expect(distantTailGroup.attributes('data-hydrated')).toBeUndefined()

    expect(readerFilmstripSource).toContain(".filmstrip-group[data-group-pages='1']")
    expect(readerFilmstripSource).toContain(".filmstrip-group[data-group-pages='2']")
    expect(readerFilmstripSource).toContain(".filmstrip-group[data-group-pages='3']")
    expect(readerFilmstripSource).toContain(".filmstrip-group[data-group-pages='4']")
    expect(readerFilmstripSource).not.toContain(".reader-filmstrip[data-pages='2']")
    expect(readerFilmstripSource).toContain(
      ".filmstrip-group:is([data-group-active='true'], [data-hydrated='true'], :hover, :focus-within)",
    )
  })

  it('cancels pending active-tile centering timer when drawer closes or unmounts', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(ReaderFilmstrip, {
        props: {
          ...defaultProps,
          orderedGroups: [
            { pages: [1], index: 0 },
            { pages: [2], index: 1 },
            { pages: [3], index: 2 },
          ],
          currentGroupIndex: 0,
          currentPage: 1,
          total: 3,
          pagesPerView: 1,
        },
      })

      await wrapper.vm.$nextTick()
      expect(vi.getTimerCount()).toBe(0)

      // Changing currentGroupIndex while open arms the 80ms centering timer
      await wrapper.setProps({ currentGroupIndex: 1, currentPage: 2 } as Record<string, unknown>)
      expect(vi.getTimerCount()).toBe(1)

      // Closing the drawer immediately cancels the pending timer
      await wrapper.setProps({ open: false } as Record<string, unknown>)
      expect(vi.getTimerCount()).toBe(0)

      // Re-opening and changing currentGroupIndex arms the timer again; unmount auto-stops it
      await wrapper.setProps({ open: true } as Record<string, unknown>)
      await wrapper.vm.$nextTick()
      await wrapper.setProps({ currentGroupIndex: 2, currentPage: 3 } as Record<string, unknown>)
      expect(vi.getTimerCount()).toBe(1)

      wrapper.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clamps hover preview anchorX monotonically inside very narrow containers (<160px)', async () => {
    const wrapper = mount(ReaderFilmstrip, {
      props: {
        ...defaultProps,
        orderedGroups: [{ pages: [1], index: 0 }],
        currentGroupIndex: 0,
        currentPage: 1,
        total: 1,
        pagesPerView: 1,
      },
      attachTo: document.body,
    })

    try {
      const container = wrapper.find('.reader-filmstrip').element as HTMLElement
      vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 100,
        bottom: 120,
        width: 100,
        height: 120,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      const tile = wrapper.find('.filmstrip-tile')
      vi.spyOn(tile.element, 'getBoundingClientRect').mockReturnValue({
        left: 10,
        top: 10,
        right: 40,
        bottom: 60,
        width: 30,
        height: 50,
        x: 10,
        y: 10,
        toJSON: () => ({}),
      })

      await tile.trigger('mouseenter')
      await wrapper.vm.$nextTick()

      const preview = wrapper.find('.reader-hover-preview')
      expect(preview.exists()).toBe(true)
      // 宽度 100px 时 edgePad 退化为 50px，anchorX 稳定居中于 50px（不因 min=80 > max=20 错位）
      expect((preview.element as HTMLElement).style.left).toBe('50px')
    } finally {
      wrapper.unmount()
    }
  })
})
