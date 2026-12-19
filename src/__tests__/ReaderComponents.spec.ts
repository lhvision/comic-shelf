import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import ReaderViewport from '@/components/reader/ReaderViewport.vue'
import readerViewportSource from '@/components/reader/ReaderViewport.vue?raw'
import ReaderSpread from '@/components/reader/ReaderSpread.vue'
import readerSpreadSource from '@/components/reader/ReaderSpread.vue?raw'
import ReaderChapterBanners from '@/components/reader/ReaderChapterBanners.vue'
import ReaderEndCard from '@/components/reader/ReaderEndCard.vue'
import ReaderSettingsPanel from '@/components/reader/ReaderSettingsPanel.vue'
import {
  DEFAULT_SETTINGS,
  OVERRIDES_KEY,
  SETTINGS_KEY,
  useReaderSettings,
} from '@/composables/useReaderSettings'
import { CLARITY_STORAGE_KEY, useZoomClarity } from '@/composables/useZoomClarity'
import type { Chapter, LibrarySummary, PageRecord } from '@/types'

describe('ReaderViewport', () => {
  const defaultProps = {
    settings: { ...DEFAULT_SETTINGS },
    source: 'jm',
    sourceId: '123456',
    orderedGroups: [
      { pages: [1, 2], index: 0 },
      { pages: [3, 4], index: 1 },
    ],
    showEndCard: true,
    rtlHorizontal: false,
    loadingVariant: '/loading-1.avif',
    toLocalPage: (page: number) => page,
  }

  it('renders spreads and pages based on orderedGroups', () => {
    const wrapper = mount(ReaderViewport, {
      props: defaultProps,
    })

    const spreads = wrapper.findAll('.reader-spread')
    expect(spreads.length).toBe(2)

    const pages = wrapper.findAll('.reader-page')
    expect(pages.length).toBe(4)
    expect(pages[0]?.attributes('data-page')).toBe('1')
    expect(pages[1]?.attributes('data-page')).toBe('2')
    expect(pages[2]?.attributes('data-page')).toBe('3')
    expect(pages[3]?.attributes('data-page')).toBe('4')

    const footers = wrapper.findAll('.page-footer')
    expect(footers[0]?.text()).toBe('001')
    expect(footers[1]?.text()).toBe('002')
  })

  it('emits scroll, wheel, mousemove, and readerClick events', async () => {
    const wrapper = mount(ReaderViewport, {
      props: defaultProps,
    })

    const main = wrapper.find('.reader-scroll')
    await main.trigger('scroll')
    expect(wrapper.emitted('scroll')).toBeTruthy()

    await main.trigger('wheel')
    expect(wrapper.emitted('wheel')).toBeTruthy()

    await main.trigger('touchstart')
    expect(wrapper.emitted('userInteract')).toBeTruthy()

    await main.trigger('mousemove')
    expect(wrapper.emitted('mousemove')).toBeTruthy()

    await main.trigger('click')
    expect(wrapper.emitted('readerClick')).toBeTruthy()
  })

  it('dynamically switches wheel listener passive option on zoom/mode change and cleans up on unmount', async () => {
    const addSpy = vi.spyOn(EventTarget.prototype, 'addEventListener')
    const removeSpy = vi.spyOn(EventTarget.prototype, 'removeEventListener')
    try {
      const wrapper = mount(ReaderViewport, {
        props: {
          ...defaultProps,
          settings: { ...DEFAULT_SETTINGS, mode: 'vertical-continuous' },
          isZoomed: false,
        },
      })
      await flushPromises()

      const wheelAdds = () => addSpy.mock.calls.filter(([type]) => type === 'wheel')
      const wheelRemoves = () => removeSpy.mock.calls.filter(([type]) => type === 'wheel')

      expect(wheelAdds()).toHaveLength(1)
      expect(wheelAdds()[0]?.[2]).toEqual({ passive: true })

      // Entering zoom rebinds wheel as non-passive so preventDefault works
      await wrapper.setProps({ isZoomed: true } as Record<string, unknown>)
      expect(wheelRemoves()).toHaveLength(1)
      expect(wheelAdds()).toHaveLength(2)
      expect(wheelAdds()[1]?.[2]).toEqual({ passive: false })

      // Exiting zoom in horizontal mode keeps wheel non-passive
      await wrapper.setProps({
        isZoomed: false,
        settings: { ...DEFAULT_SETTINGS, mode: 'horizontal' },
      } as Record<string, unknown>)
      expect(wheelAdds().at(-1)?.[2]).toEqual({ passive: false })

      // Switching back to vertical non-zoomed restores passive: true
      await wrapper.setProps({
        isZoomed: false,
        settings: { ...DEFAULT_SETTINGS, mode: 'vertical-continuous' },
      } as Record<string, unknown>)
      expect(wheelAdds().at(-1)?.[2]).toEqual({ passive: true })

      const removesBeforeUnmount = wheelRemoves().length
      wrapper.unmount()
      expect(wheelRemoves().length).toBe(removesBeforeUnmount + 1)
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })

  it('renders ReaderEndCard at the end in non-RTL mode', () => {
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        showEndCard: true,
        rtlHorizontal: false,
      },
    })

    const endCards = wrapper.findAllComponents({ name: 'ReaderEndCard' })
    expect(endCards.length).toBe(1)
    expect(wrapper.find('.reader-end-rtl').exists()).toBe(false)
  })

  it('renders ReaderEndCard with data-group-index matching orderedGroups.length', () => {
    const wrapper = mount(ReaderViewport, {
      props: defaultProps,
    })

    const endCard = wrapper.findComponent(ReaderEndCard)
    expect(endCard.exists()).toBe(true)
    expect(endCard.attributes('data-group-index')).toBe('2')
  })

  it('renders ReaderEndCard at the start in RTL horizontal mode with data-group-index', () => {
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        showEndCard: true,
        rtlHorizontal: true,
      },
    })

    const endCardRtl = wrapper.find('.reader-end-rtl')
    expect(endCardRtl.exists()).toBe(true)
    expect(endCardRtl.attributes('data-group-index')).toBe('2')
  })

  it('renders in-flow chapter transition card in vertical-continuous mode when nextChapter exists', async () => {
    const nextCh: Chapter = { id: 'c2', index: 2, title: '第 2 话', page_count: 20, start: 21 }
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        settings: {
          ...defaultProps.settings,
          mode: 'vertical-continuous',
        },
        nextChapter: nextCh,
        chapterShortLabel: (c: Chapter) => c.title || `第 ${c.index} 话`,
      },
    })

    const inFlowEnd = wrapper.find('.reader-webtoon-chapter-end')
    expect(inFlowEnd.exists()).toBe(true)
    expect(inFlowEnd.text()).toContain('本话完')
    expect(inFlowEnd.text()).toContain('下一话：第 2 话')

    const nextBtn = inFlowEnd.find('button')
    await nextBtn.trigger('click')
    expect(wrapper.emitted('nextChapter')).toBeTruthy()
  })

  it('hydrates near groups and renders quiescent paper for distant groups in large comics (>45 groups)', () => {
    const largeGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))

    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        orderedGroups: largeGroups,
        currentGroupIndex: 10,
      },
    })

    // Group 10 is hydrated (index 10 is near currentGroupIndex 10)
    const page10 = wrapper.find('#page-11')
    expect(page10.findComponent({ name: 'ComicPageImage' }).exists()).toBe(true)
    expect(page10.find('.quiescent-paper').exists()).toBe(false)

    // Group 55 is distant (55 > 10 + 15), should render quiescent paper instead of ComicPageImage
    const page56 = wrapper.find('#page-56')
    expect(page56.findComponent({ name: 'ComicPageImage' }).exists()).toBe(false)
    const quiescentPaper = page56.find('.quiescent-paper')
    expect(quiescentPaper.exists()).toBe(true)
    expect(quiescentPaper.text()).toBe('056')
  })

  it('always hydrates group containing targetBubble regardless of distance', () => {
    const largeGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))

    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        orderedGroups: largeGroups,
        currentGroupIndex: 0,
        targetBubble: { page: 55, box: [100, 100, 200, 200] },
      },
    })

    // Group 54 (page 55) is distant from currentGroupIndex 0, but has targetBubble so it must be hydrated
    const page55 = wrapper.find('#page-55')
    expect(page55.findComponent({ name: 'ComicPageImage' }).exists()).toBe(true)
    expect(page55.find('.quiescent-paper').exists()).toBe(false)
  })

  it('disables webtoon-next-btn when isSwitchingChapter is true', () => {
    const nextChapter: Chapter = {
      id: 'ch-2',
      index: 2,
      title: '第 2 话',
      page_count: 20,
      start: 21,
    }

    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        settings: {
          ...DEFAULT_SETTINGS,
          mode: 'vertical-continuous',
        },
        nextChapter,
        isSwitchingChapter: true,
      },
    })

    const nextBtn = wrapper.find('.webtoon-next-btn')
    expect(nextBtn.exists()).toBe(true)
    expect(nextBtn.attributes('disabled')).toBeDefined()
  })

  it('assigns fetchpriority="high" only to active viewport group, eager default to next group, and lazy to rest', () => {
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        orderedGroups: [
          { pages: [1, 2], index: 0 },
          { pages: [3, 4], index: 1 },
          { pages: [5, 6], index: 2 },
        ],
        currentGroupIndex: 0,
      },
    })

    const imgFor = (page: number) => wrapper.find(`#page-${page} img.comic-page-img`)

    // Active group (index 0): pages 1 & 2 get eager + high
    expect(imgFor(1).attributes('loading')).toBe('eager')
    expect(imgFor(1).attributes('fetchpriority')).toBe('high')
    expect(imgFor(2).attributes('loading')).toBe('eager')
    expect(imgFor(2).attributes('fetchpriority')).toBe('high')

    // Next group (index 1): eager with browser default priority
    expect(imgFor(3).attributes('loading')).toBe('eager')
    expect(imgFor(3).attributes('fetchpriority')).toBeUndefined()

    // Group index 2+: lazy
    expect(imgFor(5).attributes('loading')).toBe('lazy')
    expect(imgFor(5).attributes('fetchpriority')).toBeUndefined()

    // Explicit hydration state class replaces :has() selector
    expect(wrapper.find('#page-1').classes()).toContain('is-hydrated')
  })

  it('passes pageRecords ext/w/h and cache version and releases frame aspect-ratio once page is ready', async () => {
    const pageRecords = new Map<number, PageRecord>([
      [1, { index: 1, file: '00001.webp', ext: '.webp', cached: true, w: 800, h: 1200 }],
      [2, { index: 2, file: '00002.avif', ext: 'avif', cached: true, w: 800, h: 3200 }],
    ])

    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        orderedGroups: [
          { pages: [1], index: 0 },
          { pages: [2], index: 1 },
        ],
        currentGroupIndex: 0,
        pageRecords,
        pageCacheVersion: '2026-12-04',
      },
    })

    const img1 = wrapper.find('#page-1 img.comic-page-img')
    const img2 = wrapper.find('#page-2 img.comic-page-img')
    expect(img1.attributes('src')).toBe('/api/library/jm/123456/pages/1/file.webp?v=2026-12-04')
    expect(img2.attributes('src')).toBe('/api/library/jm/123456/pages/2/file.avif?v=2026-12-04')
    expect(img2.attributes('width')).toBe('800')
    expect(img2.attributes('height')).toBe('3200')

    // Frame passes --quiescent-ratio, numeric --quiescent-ratio-num & natural --quiescent-w without locking inline aspect-ratio
    const frame2El = wrapper.find('#page-2 .page-frame').element as HTMLElement
    expect(frame2El.style.getPropertyValue('--quiescent-ratio')).toBe('800 / 3200')
    expect(frame2El.style.getPropertyValue('--quiescent-ratio-num')).toBe('0.25')
    expect(frame2El.style.getPropertyValue('--quiescent-w')).toBe('800px')
    expect(frame2El.style.aspectRatio).toBe('')

    // Fit-height & paged modes size .comic-page-img-frame deterministically at T=0 via --page-w & ratio-num
    expect(readerViewportSource).toContain(
      'calc(var(--_fit-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num)))',
    )
    expect(readerViewportSource).toContain(
      'calc(var(--_paged-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num)))',
    )

    // Once page 1 & page 2 load, frame still does NOT lock aspect-ratio inline
    await img1.trigger('load')
    await img2.trigger('load')
    expect(frame2El.style.aspectRatio).toBe('')
  })

  it('clears spread contain isolation when zoom-locked so zoomed pages in vertical-continuous escape sibling stacking contexts', () => {
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        settings: {
          ...DEFAULT_SETTINGS,
          mode: 'vertical-continuous',
        },
        isZoomed: true,
        zoomedPage: 1,
      },
    })

    const scrollEl = wrapper.find('.reader-scroll')
    expect(scrollEl.attributes('data-mode')).toBe('vertical-continuous')
    expect(scrollEl.classes()).toContain('is-zoom-locked')
    expect(wrapper.find('#page-1 .page-frame').attributes('data-zoomed')).toBe('true')

    const zoomSpreadRule = readerViewportSource.match(
      /\.reader-scroll\.is-zoom-locked\s+\.reader-spread:has\(\.page-frame\[data-zoomed='true'\]\)\s*\{([^}]*)\}/,
    )
    expect(zoomSpreadRule).not.toBeNull()
    expect(zoomSpreadRule?.[1]).toContain('content-visibility: visible !important;')
    expect(zoomSpreadRule?.[1]).toContain('contain: none !important;')
    expect(zoomSpreadRule?.[1]).toContain('overflow: visible !important;')
  })

  it('keeps normal and clarity-off pages as pure native img and mounts ZoomClarityCanvas only on zoomed page when enabled', async () => {
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        isZoomed: false,
        zoomedPage: null,
        clarityLevel: 'soft',
      },
    })

    await flushPromises()
    // Unzoomed pages never mount canvas even when clarityLevel is enabled
    expect(wrapper.findAll('canvas').length).toBe(0)

    // Zoomed page with clarityLevel === 'off' stays pure native <img>
    await wrapper.setProps({
      isZoomed: true,
      zoomedPage: 1,
      clarityLevel: 'off',
    } as Record<string, unknown>)
    await flushPromises()
    expect(wrapper.findAll('canvas').length).toBe(0)

    // Zoomed page with clarityLevel === 'soft' lazy-mounts a single ZoomClarityCanvas inside the zoomed page only
    await wrapper.setProps({
      isZoomed: true,
      zoomedPage: 1,
      clarityLevel: 'soft',
      settledViewport: {
        pageIndex: 1,
        scale: 2.5,
        panX: 0,
        panY: 0,
        srcRect: { sx: 0.2, sy: 0.2, sw: 0.4, sh: 0.4 },
        viewportWidth: 800,
        viewportHeight: 1000,
      },
    } as Record<string, unknown>)
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(
      wrapper.find('#page-1 .page-frame[data-zoomed="true"] canvas.zoom-clarity-canvas').exists(),
    ).toBe(true)
    expect(wrapper.find('#page-2 canvas').exists()).toBe(false)
    expect(wrapper.findAll('canvas').length).toBe(1)

    // Turning clarity off or exiting zoom unmounts the canvas immediately
    await wrapper.setProps({ clarityLevel: 'off' } as Record<string, unknown>)
    await flushPromises()
    expect(wrapper.findAll('canvas').length).toBe(0)

    await wrapper.setProps({
      clarityLevel: 'sharp',
      isZoomed: true,
      zoomedPage: 2,
    } as Record<string, unknown>)
    await flushPromises()
    expect(
      wrapper.find('#page-2 .page-frame[data-zoomed="true"] canvas.zoom-clarity-canvas').exists(),
    ).toBe(true)
    expect(wrapper.find('#page-1 canvas').exists()).toBe(false)

    await wrapper.setProps({ isZoomed: false, zoomedPage: null } as Record<string, unknown>)
    await flushPromises()
    expect(wrapper.findAll('canvas').length).toBe(0)
    wrapper.unmount()
  })

  it('mounts ZoomClarityCanvas on zoomed page when clarityLevel is ai while keeping unzoomed pages pure img', async () => {
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        isZoomed: false,
        zoomedPage: null,
        clarityLevel: 'ai',
      },
    })

    await flushPromises()
    // Unzoomed pages remain 100% pure native <img> even when clarityLevel is 'ai'
    expect(wrapper.findAll('canvas').length).toBe(0)

    await wrapper.setProps({
      isZoomed: true,
      zoomedPage: 1,
      clarityLevel: 'ai',
    } as Record<string, unknown>)
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(
      wrapper.find('#page-1 .page-frame[data-zoomed="true"] canvas.zoom-clarity-canvas').exists(),
    ).toBe(true)
    expect(wrapper.find('#page-2 canvas').exists()).toBe(false)
    expect(wrapper.findAll('canvas').length).toBe(1)

    await wrapper.setProps({ clarityLevel: 'off' } as Record<string, unknown>)
    await flushPromises()
    expect(wrapper.findAll('canvas').length).toBe(0)
    wrapper.unmount()
  })

  it('uses static [data-pages] rules instead of style v-bind and reserves exact 29px footer space on unhydrated continuous pages', () => {
    // Regression guard: zero style v-bind() eliminates useCssVars MutationObserver / full-DOM querySelectorAll storms
    expect(readerViewportSource).not.toMatch(/v-bind\s*\(/)
    expect(readerViewportSource).toContain('--pages-per-view: 1;')
    expect(readerViewportSource).toContain(".reader-scroll[data-pages='2']")
    expect(readerViewportSource).toContain(".reader-scroll[data-pages='4']")

    // Exact hydration height parity: fixed --page-footer-h (21px) + --space-2 (8px) = 29px matched on unhydrated pages
    expect(readerViewportSource).toContain('--page-footer-h: 1.3125rem;')
    expect(readerViewportSource).toContain(
      'padding-bottom: calc(var(--space-2) + var(--page-footer-h));',
    )
    expect(readerSpreadSource).toContain('height: var(--page-footer-h);')
    expect(readerSpreadSource).toContain('line-height: var(--page-footer-h);')
  })

  it('maintains 0px fit="height" hydration parity across quiescent, loading, error, and ready frames and scopes zoom animation outside if()', () => {
    const quiescentRule = readerViewportSource.match(
      /\.reader-scroll\[data-mode='vertical-continuous'\]\s*:deep\(\.page-frame\[data-fit='height'\]\s+\.quiescent-paper\)\s*\{([^}]*)\}/,
    )
    expect(quiescentRule).not.toBeNull()
    expect(quiescentRule?.[1]).toContain('var(--quiescent-w, 100%)')
    expect(quiescentRule?.[1]).toContain(
      'calc(var(--_fit-max-h) * var(--quiescent-ratio-num, 0.72))',
    )

    const loadingErrorRule = readerViewportSource.match(
      /\.reader-scroll\[data-mode='vertical-continuous'\]\s*:deep\(\.page-frame\[data-fit='height'\]\s+\.comic-page-image\[data-state='loading'\]\),\s*\.reader-scroll\[data-mode='vertical-continuous'\]\s*:deep\(\.page-frame\[data-fit='height'\]\s+\.comic-page-image\[data-state='error'\]\)\s*\{([^}]*)\}/,
    )
    expect(loadingErrorRule).not.toBeNull()
    expect(loadingErrorRule?.[1]).toContain('var(--page-w, var(--quiescent-w, 100%))')
    expect(loadingErrorRule?.[1]).toContain(
      'calc(var(--_fit-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num, 0.72)))',
    )

    const pagedFrameRule = readerViewportSource.match(
      /\.reader-scroll:is\(\[data-mode='vertical-paged'\],\s*\[data-mode='horizontal'\]\)\s*:deep\(\.page-frame\s+\.comic-page-img-frame\)\s*\{([^}]*)\}/,
    )
    expect(pagedFrameRule).not.toBeNull()
    expect(pagedFrameRule?.[1]).toContain('var(--page-w, var(--quiescent-w, 100%))')

    const spreadStyle = readerSpreadSource.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
    const spreadCss = spreadStyle.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(spreadCss).not.toMatch(/animation:\s*if\(/)
    expect(spreadCss).toContain('@media (prefers-reduced-motion: no-preference)')
    expect(spreadCss).toContain('animation-name: zoom-supersampled-enter;')
  })

  it('isolates spreads via ReaderSpread so unchanged spreads keep identical props across scroll ticks and forwards page events', async () => {
    const largeGroups = Array.from({ length: 60 }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))
    const wrapper = mount(ReaderViewport, {
      props: {
        ...defaultProps,
        orderedGroups: largeGroups,
        currentGroupIndex: 0,
      },
    })

    const spreadWrappers = wrapper.findAllComponents(ReaderSpread)
    const spreadPropsAt = (idx: number) =>
      spreadWrappers[idx]?.props() as Record<string, unknown> | undefined
    expect(spreadWrappers).toHaveLength(60)
    expect(spreadPropsAt(0)?.priorityMode).toBe('active')
    expect(spreadPropsAt(1)?.priorityMode).toBe('next')
    expect(spreadPropsAt(2)?.priorityMode).toBeUndefined()

    // Track re-render updates on an unchanged distant spread (index 40) when scrolling 0 -> 1
    let spread40Updates = 0
    const spread40Instance = spreadWrappers[40]?.vm.$
    if (spread40Instance) {
      const origUpdate = spread40Instance.update
      spread40Instance.update = (() => {
        spread40Updates += 1
        return origUpdate()
      }) as typeof spread40Instance.update
    }

    await wrapper.setProps({ currentGroupIndex: 1 } as Record<string, unknown>)
    expect(spreadPropsAt(0)?.priorityMode).toBeUndefined()
    expect(spreadPropsAt(1)?.priorityMode).toBe('active')
    expect(spreadPropsAt(2)?.priorityMode).toBe('next')
    expect(spread40Updates).toBe(0)

    // Verify page-frame interaction events still bubble through ReaderSpread -> ReaderViewport
    await wrapper.find('#page-1 .page-frame').trigger('dblclick')
    expect(wrapper.emitted('pageDblClick')?.[0]?.[0]).toBe(1)
  })
})

describe('ReaderSettingsPanel - per-comic Page Clarity Enhancement', () => {
  beforeEach(() => {
    localStorage.removeItem(SETTINGS_KEY)
    localStorage.removeItem(OVERRIDES_KEY)
    localStorage.removeItem(CLARITY_STORAGE_KEY)
    const { clearActiveComic, reset } = useReaderSettings()
    clearActiveComic()
    reset()
    const { setActiveComic, clearClarity, setAiUpscaleSupported, setAiUpscaleStatus } =
      useZoomClarity()
    setActiveComic('jm:999001')
    clearClarity('jm:999001')
    setAiUpscaleSupported(false)
    setAiUpscaleStatus('idle')
  })

  it('toggles per-comic clarity in comic scope without detaching layout inheritance and hides it in global tab', async () => {
    const { applyComicPreferences, hasActiveOverride, isInheritingGlobal, clearActiveComic } =
      useReaderSettings()
    const { clarityLevel, setActiveComic, setClarityLevel } = useZoomClarity()

    applyComicPreferences('jm', '999001', ['同人'])
    setActiveComic('jm:999001')

    const wrapper = mount(ReaderSettingsPanel, {
      props: { open: true },
      global: { stubs: { Teleport: true } },
    })

    // Status pill badges render leaf span inside .reader-pill-badge for vertical trim centering
    const scopeBadge = wrapper.find('.scope-status-tag.reader-pill-badge > span')
    expect(scopeBadge.exists()).toBe(true)
    const clarityBadge = wrapper.find('.clarity-setting-group .reader-pill-badge > span')
    expect(clarityBadge.exists()).toBe(true)
    expect(clarityBadge.text()).toContain('仅本作独立 · 不脱离全局排版')
    const pillTexts = wrapper.findAll('.reader-pill-badge > span').map((s) => s.text())
    expect(pillTexts.some((t) => t.includes('翻页已锁定整页入目'))).toBe(true)

    const clarityGroup = wrapper.find('.clarity-setting-group')
    expect(clarityGroup.exists()).toBe(true)
    expect(clarityGroup.text()).toContain('画页清晰度增强')
    expect(wrapper.find('.ai-upscale-setting-group').exists()).toBe(false)

    const buttons = clarityGroup.findAll('[role="group"] button')
    expect(buttons.map((b) => b.text())).toEqual(['关', '柔和', '清晰'])
    expect(buttons[0]!.attributes('aria-pressed')).toBe('true')
    expect(clarityGroup.find('.app-icon--upscale').exists()).toBe(false)

    // Selecting '柔和' updates useZoomClarity but leaves layout inheritance 100% untouched
    await buttons[1]!.trigger('click')
    expect(clarityLevel.value).toBe('soft')
    expect(buttons[1]!.attributes('aria-pressed')).toBe('true')
    expect(hasActiveOverride.value).toBe(false)
    expect(isInheritingGlobal.value).toBe(true)
    expect(JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}')).toEqual({})

    // Selecting '清晰' works and stays linked
    await buttons[2]!.trigger('click')
    expect(clarityLevel.value).toBe('sharp')
    expect(buttons[2]!.attributes('aria-pressed')).toBe('true')
    expect(hasActiveOverride.value).toBe(false)

    // Saved 'ai' on unsupported hardware highlights fallback '柔和' cleanly without leaking AI copy
    setClarityLevel('ai')
    await wrapper.vm.$nextTick()
    expect(buttons[1]!.attributes('aria-pressed')).toBe('true')
    expect(clarityGroup.find('.clarity-setting-desc').text()).toContain('柔和增强')
    expect(clarityGroup.find('.clarity-setting-desc').text()).not.toContain('AI')

    // Switching to global scope tab hides per-comic clarity
    const scopeTabs = wrapper.findAll('[role="tab"]')
    await scopeTabs[1]!.trigger('click')
    expect(wrapper.find('.clarity-setting-group').exists()).toBe(false)

    wrapper.unmount()
    clearActiveComic()
    setActiveComic(null)
  })

  it('unifies 4th 高清修复 option inside single clarity segmented group when aiUpscaleSupported is true and reflects runtime states truthfully', async () => {
    const { applyComicPreferences, hasActiveOverride, isInheritingGlobal, clearActiveComic } =
      useReaderSettings()
    const { clarityLevel, setActiveComic, setAiUpscaleSupported, setAiUpscaleStatus } =
      useZoomClarity()

    applyComicPreferences('jm', '999001', ['同人'])
    setActiveComic('jm:999001')
    setAiUpscaleSupported(false)

    const wrapper = mount(ReaderSettingsPanel, {
      props: { open: true },
      global: { stubs: { Teleport: true } },
    })

    // Only 3 options when unsupported, and no legacy second AI switch section
    expect(wrapper.find('.ai-upscale-setting-group').exists()).toBe(false)
    expect(wrapper.findAll('.clarity-setting-group [role="group"] button')).toHaveLength(3)

    // Becomes a unified 4-option segmented control once capability probe succeeds
    setAiUpscaleSupported(true)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.ai-upscale-setting-group').exists()).toBe(false)
    const clarityGroup = wrapper.find('.clarity-setting-group')
    const buttons = clarityGroup.findAll('[role="group"] button')
    expect(buttons).toHaveLength(4)
    expect(buttons.map((b) => b.text())).toEqual(['关', '柔和', '清晰', '高清修复'])

    const aiBtn = buttons[3]!
    expect(aiBtn.attributes('data-level')).toBe('ai')
    expect(aiBtn.attributes('aria-label')).toBe('画页高清修复')
    expect(aiBtn.attributes('aria-pressed')).toBe('false')
    expect(aiBtn.find('.app-icon--upscale').exists()).toBe(true)

    await aiBtn.trigger('click')
    expect(clarityLevel.value).toBe('ai')
    expect(aiBtn.attributes('aria-pressed')).toBe('true')
    // Must not detach per-comic layout inheritance
    expect(hasActiveOverride.value).toBe(false)
    expect(isInheritingGlobal.value).toBe(true)
    expect(JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}')).toEqual({})

    // Dynamic description below segmented control exposes polite live region and explains local offline 2× rebuild, full-page instant pan, fallback & library immutability
    const desc = clarityGroup.find('.clarity-setting-desc')
    expect(desc.exists()).toBe(true)
    expect(desc.attributes('aria-live')).toBe('polite')
    expect(desc.text()).toContain('画页高清修复')
    expect(desc.text()).toContain('本机离线 2× 细节重建')
    expect(desc.text()).toContain('不联网')
    expect(desc.text()).toContain('整页重建')
    expect(desc.text()).toContain('平移')
    expect(desc.text()).toContain('静默回退')
    expect(desc.text()).toContain('书库数据')

    // Runtime states surface truthful copy in panel (crucial on touch devices without hover tooltips)
    setAiUpscaleStatus('downloading')
    await wrapper.vm.$nextTick()
    expect(desc.text()).toContain('载入修复模型')

    setAiUpscaleStatus('processing')
    await wrapper.vm.$nextTick()
    expect(desc.text()).toContain('正在本机离线重建')

    setAiUpscaleStatus('fallback')
    await wrapper.vm.$nextTick()
    expect(desc.text()).toContain('当前已静默回退至柔和增强')
    setAiUpscaleStatus('idle')

    // Switching to global default tab hides per-comic clarity
    const scopeTabs = wrapper.findAll('[role="tab"]')
    await scopeTabs[1]!.trigger('click')
    expect(wrapper.find('.clarity-setting-group').exists()).toBe(false)

    wrapper.unmount()
    clearActiveComic()
    setActiveComic(null)
    setAiUpscaleSupported(false)
  })
})

describe('ReaderChapterBanners', () => {
  const prevChapter: Chapter = {
    id: 'ch-1',
    index: 1,
    title: '第 1 话：起点',
    page_count: 20,
    start: 1,
  }

  const nextChapter: Chapter = {
    id: 'ch-2',
    index: 2,
    title: '第 2 话：进发',
    page_count: 25,
    start: 21,
  }

  const chapterShortLabel = vi.fn<(chapter: Chapter) => string>(
    (c: Chapter) => c.title || `第 ${c.index} 話`,
  )

  it('renders prev banner with arrow-left icon when at chapter start and prevChapter exists', async () => {
    const wrapper = mount(ReaderChapterBanners, {
      props: {
        prevChapter,
        nextChapter: null,
        atChapterStart: true,
        atChapterEnd: false,
        chapterShortLabel,
        mode: 'vertical-continuous',
      },
    })

    const prevBtn = wrapper.find('.reader-chapter-prev')
    expect(prevBtn.exists()).toBe(true)
    expect(prevBtn.text()).toContain('上一话：第 1 话：起点')
    expect(prevBtn.text()).toContain('本话首')
    expect(wrapper.find('.app-icon--arrow-left').exists()).toBe(true)

    expect(wrapper.find('.reader-chapter-next').exists()).toBe(false)

    await prevBtn.trigger('click')
    expect(wrapper.emitted('prevChapter')).toBeTruthy()
  })

  it('renders next banner with arrow-right icon when at chapter end and nextChapter exists in paged mode', async () => {
    const wrapper = mount(ReaderChapterBanners, {
      props: {
        prevChapter: null,
        nextChapter,
        atChapterStart: false,
        atChapterEnd: true,
        chapterShortLabel,
        mode: 'vertical-paged',
      },
    })

    const nextBtn = wrapper.find('.reader-chapter-next')
    expect(nextBtn.exists()).toBe(true)
    expect(nextBtn.text()).toContain('本话完')
    expect(nextBtn.text()).toContain('下一话：第 2 话：进发')
    expect(wrapper.find('.app-icon--arrow-right').exists()).toBe(true)

    expect(wrapper.find('.reader-chapter-prev').exists()).toBe(false)

    await nextBtn.trigger('click')
    expect(wrapper.emitted('nextChapter')).toBeTruthy()
  })

  it('suppresses floating next banner in vertical-continuous mode (handled by in-flow card)', async () => {
    const wrapper = mount(ReaderChapterBanners, {
      props: {
        prevChapter: null,
        nextChapter,
        atChapterStart: false,
        atChapterEnd: true,
        chapterShortLabel,
        mode: 'vertical-continuous',
      },
    })

    expect(wrapper.find('.reader-chapter-next').exists()).toBe(false)
  })

  it('disables banner buttons when disabled prop is true', () => {
    const wrapper = mount(ReaderChapterBanners, {
      props: {
        prevChapter,
        nextChapter: null,
        atChapterStart: true,
        atChapterEnd: false,
        chapterShortLabel,
        mode: 'vertical-paged',
        disabled: true,
      },
    })

    const prevBtn = wrapper.find('.reader-chapter-prev')
    expect(prevBtn.exists()).toBe(true)
    expect(prevBtn.attributes('disabled')).toBeDefined()
  })
})

describe('ReaderEndCard', () => {
  const dummyRecs: LibrarySummary[] = [
    {
      source: 'jm',
      source_id: '101',
      display_id: '101',
      title: 'Recommend A',
      authors: ['Author 1'],
      works: [],
      actors: [],
      tags: [],
      favorite: false,
      page_count: 30,
      views: '10',
      likes: '1',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      cover_paths: ['/cover1.webp'],
      cached_pages: 0,
      cover_count: 1,
      last_page: 0, // unread
    },
    {
      source: 'jm',
      source_id: '102',
      display_id: '102',
      title: 'Recommend B',
      authors: ['Author 2'],
      works: [],
      actors: [],
      tags: [],
      favorite: false,
      page_count: 20,
      views: '20',
      likes: '2',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      cover_paths: ['/cover2.webp'],
      cached_pages: 5,
      cover_count: 1,
      last_page: 10, // in-progress
    },
  ]

  it('renders end title, recommendations and emits events correctly', async () => {
    const wrapper = mount(ReaderEndCard, {
      props: {
        recommendations: dummyRecs,
      },
    })

    // Defends against premature auto-completion bug: does NOT emit completed on mere mount
    expect(wrapper.emitted('completed')).toBeFalsy()

    // Title and seal
    expect(wrapper.text()).toContain('本子翻完了')
    expect(wrapper.text()).toContain('接卷阅览')

    // Recommendations count
    const cards = wrapper.findAll('.rec-card')
    expect(cards.length).toBe(2)
    expect(wrapper.text()).toContain('Recommend A')
    expect(wrapper.text()).toContain('Recommend B')

    // Status badges
    expect(wrapper.text()).toContain('未读')
    expect(wrapper.text()).toContain('在读 10P')

    // Click on recommendation card main triggers select
    const firstCardMain = wrapper.find('.rec-card-main')
    await firstCardMain.trigger('click')
    expect(wrapper.emitted('select')).toBeTruthy()
    expect(wrapper.emitted('select')![0]).toEqual(['jm', '101'])

    // Click on detail button triggers detail
    const firstDetailBtn = wrapper.find('.rec-detail-btn')
    await firstDetailBtn.trigger('click')
    expect(wrapper.emitted('detail')).toBeTruthy()
    expect(wrapper.emitted('detail')![0]).toEqual(['jm', '101'])

    // Click back to detail
    const backBtn = wrapper.find('.reader-end-actions .btn-primary')
    await backBtn.trigger('click')
    expect(wrapper.emitted('back')).toBeTruthy()

    // Click back to shelf
    const homeBtn = wrapper.find('.reader-end-actions .btn-ghost')
    await homeBtn.trigger('click')
    expect(wrapper.emitted('home')).toBeTruthy()
  })

  it('ignores repeated keydown on recommendation card main', async () => {
    const wrapper = mount(ReaderEndCard, {
      props: {
        recommendations: dummyRecs,
      },
    })

    const firstCardMain = wrapper.find('.rec-card-main')
    await firstCardMain.trigger('keydown.enter')
    expect(wrapper.emitted('select')).toHaveLength(1)

    await firstCardMain.trigger('keydown.enter', { repeat: true })
    await firstCardMain.trigger('keydown.space', { repeat: true })
    expect(wrapper.emitted('select')).toHaveLength(1)

    await firstCardMain.trigger('keydown.space')
    expect(wrapper.emitted('select')).toHaveLength(2)
    expect(wrapper.emitted('select')![1]).toEqual(['jm', '101'])
  })

  it('renders data-group-index when groupIndex prop is provided', () => {
    const wrapper = mount(ReaderEndCard, {
      props: {
        recommendations: [],
        groupIndex: 5,
      },
    })
    expect(wrapper.attributes('data-group-index')).toBe('5')
  })

  it('renders poetic empty note when recommendations are empty', () => {
    const wrapper = mount(ReaderEndCard, {
      props: {
        recommendations: [],
      },
    })
    expect(wrapper.text()).toContain('当前藏书均已翻阅完毕')
    expect(wrapper.find('.recommend-section').exists()).toBe(false)
  })
})
