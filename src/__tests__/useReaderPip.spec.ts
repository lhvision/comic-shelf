import { effectScope, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { useReaderPip } from '@/composables/useReaderPip'
import ReaderPipWindow from '@/components/reader/ReaderPipWindow.vue'
import readerViewSource from '@/views/ReaderView.vue?raw'
import type { LibrarySummary } from '@/types'

interface MockPipWindow extends Window {
  __closeSpy: ReturnType<typeof vi.fn<() => void>>
  __dispatchPageHide?: () => void
}

function createMockPipWindow(): MockPipWindow {
  const doc = document.implementation.createHTMLDocument('pip')
  let pageHideListener: (() => void) | null = null
  const closeSpy = vi.fn<() => void>(() => {
    ;(mockWin as { closed: boolean }).closed = true
  })
  const mockWin = {
    document: doc,
    closed: false,
    focus: vi.fn<() => void>(),
    close: closeSpy,
    __closeSpy: closeSpy,
    addEventListener: vi.fn<(type: string, listener: EventListenerOrEventListenerObject) => void>(
      (type, listener) => {
        if (type === 'pagehide' && typeof listener === 'function') {
          pageHideListener = () => listener(new Event('pagehide'))
        }
      },
    ),
    removeEventListener: vi.fn<(type: string) => void>((type) => {
      if (type === 'pagehide') {
        pageHideListener = null
      }
    }),
    __dispatchPageHide: () => {
      pageHideListener?.()
    },
  } as unknown as MockPipWindow
  return mockWin
}

describe('useReaderPip', () => {
  let scope: EffectScope
  const originalIsSecureContext = window.isSecureContext
  const originalPip = window.documentPictureInPicture

  beforeEach(() => {
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: originalIsSecureContext,
    })
    if (originalPip === undefined) {
      delete (window as { documentPictureInPicture?: DocumentPictureInPicture })
        .documentPictureInPicture
    } else {
      Object.defineProperty(window, 'documentPictureInPicture', {
        configurable: true,
        value: originalPip,
      })
    }
  })

  it('reports unsupported when documentPictureInPicture or secure context is missing', () => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
    scope.run(() => {
      const { isPipSupported } = useReaderPip()
      expect(isPipSupported.value).toBe(false)
    })
  })

  it('opens, handles external pagehide, and closes cleanly on scope dispose', async () => {
    const mockWin = createMockPipWindow()
    const requestWindow = vi.fn<() => Promise<Window>>().mockResolvedValue(mockWin)
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: { window: null, requestWindow },
    })

    const isZoomed = ref(true)
    const onResetZoom = vi.fn<() => void>()
    const openStatesAtClose: boolean[] = []
    let pipOpenRef: ReturnType<typeof useReaderPip>['isPipOpen'] | null = null
    const onClose = vi.fn<() => void>(() => {
      openStatesAtClose.push(pipOpenRef?.value ?? true)
    })

    await scope.run(async () => {
      const { isPipSupported, isPipOpen, pipMountTarget, openPip, closePip } = useReaderPip({
        isZoomed,
        onResetZoom,
        onClose,
      })
      pipOpenRef = isPipOpen

      expect(isPipSupported.value).toBe(true)
      const opened = await openPip('测试漫画')
      expect(opened).toBe(true)
      expect(onResetZoom).toHaveBeenCalledTimes(1)
      expect(isPipOpen.value).toBe(true)
      expect(pipMountTarget.value).toBeTruthy()
      expect(mockWin.document.title).toContain('测试漫画')

      // External close via browser PiP close control
      mockWin.__dispatchPageHide?.()
      expect(isPipOpen.value).toBe(false)
      expect(pipMountTarget.value).toBeNull()
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(openStatesAtClose).toEqual([false])

      // Re-open and close programmatically
      const mockWin2 = createMockPipWindow()
      requestWindow.mockResolvedValueOnce(mockWin2)
      await openPip('测试漫画')
      expect(isPipOpen.value).toBe(true)
      closePip()
      expect(mockWin2.__closeSpy).toHaveBeenCalledTimes(1)
      expect(isPipOpen.value).toBe(false)
      expect(onClose).toHaveBeenCalledTimes(2)
      expect(openStatesAtClose).toEqual([false, false])
    })
  })

  it('closes active PiP window when scope disposes (route leave)', async () => {
    const mockWin = createMockPipWindow()
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: {
        window: null,
        requestWindow: vi.fn<() => Promise<Window>>().mockResolvedValue(mockWin),
      },
    })

    await scope.run(async () => {
      const { openPip, isPipOpen } = useReaderPip()
      await openPip('离场清理')
      expect(isPipOpen.value).toBe(true)
    })

    scope.stop()
    expect(mockWin.__closeSpy).toHaveBeenCalledTimes(1)
  })

  it('deduplicates concurrent openPip calls while requestWindow is pending', async () => {
    const mockWin = createMockPipWindow()
    let resolveReq: ((win: Window) => void) | null = null
    const requestWindow = vi.fn<() => Promise<Window>>(
      () =>
        new Promise<Window>((resolve) => {
          resolveReq = resolve
        }),
    )
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: { window: null, requestWindow },
    })

    await scope.run(async () => {
      const { openPip, isPipOpen } = useReaderPip()
      const first = openPip('防抖连击')
      const second = openPip('防抖连击')
      expect(requestWindow).toHaveBeenCalledTimes(1)
      resolveReq?.(mockWin)
      const [r1, r2] = await Promise.all([first, second])
      expect(r1).toBe(true)
      expect(r2).toBe(true)
      expect(isPipOpen.value).toBe(true)
    })
  })

  it('closes late-resolved PiP window if scope disposes while requestWindow is pending, and syncs reactive title', async () => {
    const mockWin = createMockPipWindow()
    const { promise: pendingWindowPromise, resolve: resolveReq } = Promise.withResolvers<Window>()
    const requestWindow = vi.fn<() => Promise<Window>>().mockReturnValueOnce(pendingWindowPromise)
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: { window: null, requestWindow },
    })

    // Case 1: scope disposes before requestWindow resolves
    let pendingOpen: Promise<boolean> | null = null
    let disposedPipOpen: ReturnType<typeof ref<boolean>> | null = null
    scope.run(() => {
      const { openPip, isPipOpen } = useReaderPip()
      disposedPipOpen = isPipOpen
      pendingOpen = openPip('竞态离场')
    })
    scope.stop()
    resolveReq(mockWin)
    expect(await pendingOpen!).toBe(false)
    expect(mockWin.__closeSpy).toHaveBeenCalledTimes(1)
    expect(disposedPipOpen!.value).toBe(false)

    // Case 2: reactive title updates pipWindow.document.title when switching comics
    const scope2 = effectScope()
    const mockWin2 = createMockPipWindow()
    requestWindow.mockResolvedValueOnce(mockWin2)
    const reactiveTitle = ref<string | undefined>('第一本漫画')
    await scope2.run(async () => {
      const { openPip } = useReaderPip({ title: reactiveTitle })
      await openPip()
      expect(mockWin2.document.title).toContain('第一本漫画')
      reactiveTitle.value = '第二本漫画'
    })
    await Promise.resolve()
    expect(mockWin2.document.title).toContain('第二本漫画')
    scope2.stop()
  })

  it('synchronously copies document.styleSheets via DocumentFragment with protocol safety, link attributes, and lossless style textContent', async () => {
    const mockWin = createMockPipWindow()
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: {
        window: null,
        requestWindow: vi.fn<() => Promise<Window>>().mockResolvedValue(mockWin),
      },
    })

    const validLink = document.createElement('link')
    validLink.rel = 'stylesheet'
    validLink.setAttribute('media', 'screen')
    validLink.setAttribute('crossorigin', '')
    validLink.setAttribute('integrity', 'sha384-test')
    validLink.setAttribute('referrerpolicy', 'no-referrer')

    const disabledLink = document.createElement('link')
    disabledLink.rel = 'stylesheet'

    const unsafeLink = document.createElement('link')
    unsafeLink.rel = 'stylesheet'

    const inlineStyle = document.createElement('style')
    inlineStyle.textContent = '@starting-style { .pip-reader { opacity: 0; } }'

    const mockSheets = [
      {
        disabled: false,
        href: 'https://example.com/assets/index-test.css',
        ownerNode: validLink,
        media: { mediaText: 'screen' },
        cssRules: [],
      },
      {
        disabled: true,
        href: 'https://example.com/assets/disabled.css',
        ownerNode: disabledLink,
        media: { mediaText: '' },
        cssRules: [],
      },
      {
        disabled: false,
        href: 'javascript:alert(1)',
        ownerNode: unsafeLink,
        media: { mediaText: '' },
        cssRules: [],
      },
      {
        disabled: false,
        href: null,
        ownerNode: inlineStyle,
        media: { mediaText: '' },
        cssRules: [],
      },
      {
        disabled: false,
        href: null,
        ownerNode: null,
        media: { mediaText: 'all' },
        cssRules: [{ cssText: '.cssom-fallback { display: grid; }' }],
      },
    ] as unknown as StyleSheetList

    const sheetsSpy = vi.spyOn(document, 'styleSheets', 'get').mockReturnValue(mockSheets)
    const appendSpy = vi.spyOn(mockWin.document.head, 'appendChild')

    try {
      await scope.run(async () => {
        const { openPip } = useReaderPip()
        expect(await openPip('同步样式迁移')).toBe(true)

        // Batched via a single DocumentFragment append
        expect(appendSpy).toHaveBeenCalledTimes(1)

        const targetLinks = Array.from(mockWin.document.head.querySelectorAll('link'))
        expect(targetLinks).toHaveLength(1)
        expect(targetLinks[0]?.getAttribute('href')).toBe(
          'https://example.com/assets/index-test.css',
        )
        expect(targetLinks[0]?.getAttribute('media')).toBe('screen')
        expect(targetLinks[0]?.getAttribute('crossorigin')).toBe('')
        expect(targetLinks[0]?.getAttribute('integrity')).toBe('sha384-test')
        expect(targetLinks[0]?.getAttribute('referrerpolicy')).toBe('no-referrer')

        const targetStyles = Array.from(mockWin.document.head.querySelectorAll('style'))
        expect(targetStyles).toHaveLength(3)
        expect(targetStyles[0]?.textContent).toBe('@starting-style { .pip-reader { opacity: 0; } }')
        expect(targetStyles[1]?.textContent).toBe('.cssom-fallback { display: grid; }')
        expect(targetStyles[1]?.getAttribute('media')).toBe('all')
        // Base style stays last so html/body darkroom overrides remain intact
        expect(targetStyles[2]?.textContent).toContain('--reader-bg')
      })
    } finally {
      sheetsSpy.mockRestore()
    }
  })
})

describe('ReaderPipWindow', () => {
  it('teleports reader stage into mountTarget and emits prev/next/close respecting RTL', async () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        title: '测试单本',
        chapterLabel: '第 1 話',
        pageSrc: '/api/library/jm/1/pages/5/file',
        currentLocalPage: 5,
        total: 20,
        canPrev: true,
        canNext: true,
        rtlHorizontal: true,
      },
    })

    const img = mountTarget.querySelector('img')
    expect(img?.getAttribute('src')).toBe('/api/library/jm/1/pages/5/file')
    expect(mountTarget.querySelector('.pip-reader-counter')?.textContent).toBe('5 / 20')

    // Footer buttons point outward in RTL mode: left button = arrow-left (下一页), right button = arrow-right (上一页)
    const footerButtons = mountTarget.querySelectorAll('footer button')
    expect(footerButtons[0]?.querySelector('.app-icon--arrow-left')).toBeTruthy()
    expect(footerButtons[1]?.querySelector('.app-icon--arrow-right')).toBeTruthy()

    // In RTL mode, left tap zone advances to next page, right tap zone goes to prev page
    ;(mountTarget.querySelector('.pip-tap-zone.is-left') as HTMLButtonElement).click()
    ;(mountTarget.querySelector('.pip-tap-zone.is-right') as HTMLButtonElement).click()
    expect(wrapper.emitted('next')?.length).toBe(1)
    expect(wrapper.emitted('prev')?.length).toBe(1)

    // Modifier keys are bypassed so browser shortcuts (e.g. Alt+ArrowLeft) are not hijacked
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true }))
    expect(wrapper.emitted('next')?.length).toBe(1)

    // Paged keyboard dispatch respects RTL for ArrowLeft/ArrowRight and handles vertical/page keys
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }))
    expect(wrapper.emitted('next')?.length).toBe(5)
    expect(wrapper.emitted('prev')?.length).toBe(4)

    const closeBtn = mountTarget.querySelector(
      'header button[title="还原到主阅读器窗口"]',
    ) as HTMLButtonElement
    closeBtn.click()
    expect(wrapper.emitted('close')?.length).toBe(1)

    wrapper.unmount()
  })

  it('supports chapter switching, quick book switching with status sorting, end-card recommendations, and direct-pass isolation', async () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host-2')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const sampleBooks: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: 'current-1',
        display_id: 'JM1',
        title: '当前正在看的作品',
        page_count: 10,
        authors: ['作者A'],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        views: '',
        likes: '',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-11-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 10,
        cover_count: 1,
        last_page: 5,
      },
      {
        source: 'jm',
        source_id: 'done-2',
        display_id: 'JM2',
        title: '已读完的漫画',
        page_count: 20,
        authors: ['作者B'],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        views: '',
        likes: '',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-11-05T00:00:00Z',
        cover_paths: [],
        cached_pages: 20,
        cover_count: 1,
        last_page: 20,
      },
      {
        source: 'jm',
        source_id: 'reading-3',
        display_id: 'JM3',
        title: '在读中的漫画',
        page_count: 30,
        authors: ['作者C'],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        views: '',
        likes: '',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-11-03T00:00:00Z',
        cover_paths: [],
        cached_pages: 30,
        cover_count: 1,
        last_page: 12,
      },
    ]

    const chapters = [
      { id: 'c1', index: 1, title: '序章', start: 1, page_count: 5 },
      { id: 'c2', index: 2, title: '正篇', start: 6, page_count: 5 },
    ]

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        endOpen: false,
        atFinalPage: true,
        title: '当前正在看的作品',
        chapterLabel: '第 1 話 · 序章',
        chapters,
        currentChapterId: 'c1',
        currentSource: 'jm',
        currentSourceId: 'current-1',
        pageSrc: '/api/library/jm/current-1/pages/5/file',
        currentLocalPage: 5,
        total: 5,
        canPrev: true,
        canNext: true,
        rtlHorizontal: false,
        recommendations: [sampleBooks[2]!],
        libraryItems: sampleBooks,
        isDirectPass: false,
      },
    })

    // Open chapters drawer & pick chapter 2
    const chapterTrigger = mountTarget.querySelector(
      'button[title="选择本话章节"]',
    ) as HTMLButtonElement
    chapterTrigger.click()
    await wrapper.vm.$nextTick()
    const chapterItems = mountTarget.querySelectorAll('.pip-chapter-item')
    expect(chapterItems.length).toBe(2)
    const tablist = mountTarget.querySelector('.pip-switcher-tab-group')
    expect(tablist?.getAttribute('role')).toBe('tablist')
    expect(tablist?.getAttribute('aria-label')).toBeTruthy()
    const chapterTabs = Array.from(mountTarget.querySelectorAll('.pip-tab-btn'))
    expect(chapterTabs.map((t) => t.getAttribute('role'))).toEqual(['tab', 'tab'])
    expect(chapterTabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    ;(chapterItems[1] as HTMLButtonElement).click()
    expect(wrapper.emitted('selectChapter')?.[0]).toEqual(['c2'])

    // Open books drawer: current comic excluded, in-progress comes before completed
    const booksTrigger = mountTarget.querySelector(
      'button[title="快捷切换书库作品"]',
    ) as HTMLButtonElement
    booksTrigger.click()
    await wrapper.vm.$nextTick()
    const bookTitles = Array.from(mountTarget.querySelectorAll('.pip-book-title')).map(
      (el) => el.textContent,
    )
    expect(bookTitles).toEqual(['在读中的漫画', '已读完的漫画'])

    // Clicking the already-active 快捷换书 tab inside panel keeps drawer open
    const bookTabs = Array.from(mountTarget.querySelectorAll('.pip-tab-btn'))
    expect(bookTabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true'])
    const activeBooksTab = bookTabs.find((b) =>
      b.textContent?.includes('快捷换书'),
    ) as HTMLButtonElement
    activeBooksTab.click()
    await wrapper.vm.$nextTick()
    expect(mountTarget.querySelector('.pip-switcher-panel')).toBeTruthy()

    // Escape closes drawer first without closing PiP
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(mountTarget.querySelector('.pip-switcher-panel')).toBeNull()
    expect(wrapper.emitted('close')).toBeFalsy()

    // Entering endOpen triggers completed and shows recommendations + restart
    await wrapper.setProps({ endOpen: true } as Record<string, unknown>)
    expect(wrapper.emitted('completed')?.length).toBe(1)
    expect(mountTarget.querySelector('.pip-end-view')).toBeTruthy()
    expect(mountTarget.querySelector('.pip-rec-list .pip-book-title')?.textContent).toBe(
      '在读中的漫画',
    )
    const restartBtn = Array.from(mountTarget.querySelectorAll('.pip-end-actions button')).find(
      (b) => b.textContent?.includes('再看一遍'),
    ) as HTMLButtonElement
    restartBtn.click()
    expect(wrapper.emitted('restart')?.length).toBe(1)

    // Direct Pass hides switcher and recommendations while keeping chapters
    await wrapper.setProps({ isDirectPass: true } as Record<string, unknown>)
    expect(mountTarget.querySelector('button[title="快捷切换书库作品"]')).toBeNull()
    expect(mountTarget.querySelector('button[title="选择本话章节"]')).toBeTruthy()
    expect(mountTarget.querySelector('.pip-rec-list')).toBeNull()

    wrapper.unmount()
  })

  it('shows auto-turn countdown pill in footer, emits drawerChange, and renders continuous webtoon strip mode', async () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host-3')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        title: '长条与自动切换测试',
        chapterLabel: '第 1 話',
        chapters: [
          { id: 'c1', index: 1, title: '第一话', start: 1, page_count: 3 },
          { id: 'c2', index: 2, title: '第二话', start: 4, page_count: 2 },
        ],
        currentChapterId: 'c1',
        currentSource: 'jm',
        currentSourceId: 'comic-99',
        pageSrc: '/api/library/jm/comic-99/pages/1/file',
        currentPage: 1,
        currentLocalPage: 1,
        total: 3,
        scopedPages: [1, 2, 3],
        canPrev: false,
        canNext: true,
        rtlHorizontal: false,
        readerMode: 'horizontal',
        fit: 'height',
        seamless: false,
        autoTurnActive: true,
        autoTurnPaused: false,
        autoTurnRemaining: 8,
        nextChapter: { id: 'c2', index: 2, title: '第二话', start: 4, page_count: 2 },
      },
    })

    const autoTurnPill = mountTarget.querySelector(
      '.pip-auto-turn-pill',
    ) as HTMLButtonElement | null
    expect(autoTurnPill).toBeTruthy()
    expect(autoTurnPill?.textContent?.trim()).toBe('8s')
    autoTurnPill?.click()
    expect(wrapper.emitted('toggleAutoTurnPause')?.length).toBe(1)

    // Opening chapter drawer emits drawerChange(true) and marks pill paused
    const chapterBtn = mountTarget.querySelector(
      'button[title="选择本话章节"]',
    ) as HTMLButtonElement
    chapterBtn.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('drawerChange')?.at(-1)).toEqual([true])
    expect(mountTarget.querySelector('.pip-auto-turn-pill')?.getAttribute('data-paused')).toBe(
      'true',
    )

    // Closing drawer emits drawerChange(false)
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('drawerChange')?.at(-1)).toEqual([false])

    // Switching to vertical-continuous + seamless switches to continuous strip mode without tap zones or auto-turn pill
    await wrapper.setProps({
      readerMode: 'vertical-continuous',
      fit: 'width',
      seamless: true,
      autoTurnActive: false,
    } as Record<string, unknown>)

    const continuous = mountTarget.querySelector('.pip-continuous-scroll')
    expect(continuous).toBeTruthy()
    expect(continuous?.getAttribute('data-seamless')).toBe('true')
    expect(mountTarget.querySelectorAll('.pip-continuous-page').length).toBe(3)
    expect(mountTarget.querySelector('.pip-tap-zone')).toBeNull()
    expect(mountTarget.querySelector('.pip-auto-turn-pill')).toBeNull()

    const nextChapterBtn = Array.from(
      mountTarget.querySelectorAll('.pip-continuous-end button'),
    ).find((btn) => btn.textContent?.includes('进入下一话')) as HTMLButtonElement | undefined
    expect(nextChapterBtn).toBeTruthy()
    nextChapterBtn?.click()
    expect(wrapper.emitted('selectChapter')?.at(-1)).toEqual(['c2'])

    // Without nextChapter, continuous end card emits openEnd
    await wrapper.setProps({ nextChapter: null } as Record<string, unknown>)
    const openEndBtn = Array.from(mountTarget.querySelectorAll('.pip-continuous-end button')).find(
      (btn) => btn.textContent?.includes('查看接卷推荐'),
    ) as HTMLButtonElement | undefined
    expect(openEndBtn).toBeTruthy()
    openEndBtn?.click()
    expect(wrapper.emitted('openEnd')?.length).toBe(1)

    wrapper.unmount()
  })

  it('computes directional transition names for horizontal LTR/RTL, vertical-paged, and reset transitions', async () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host-4')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        title: '动画方向测试',
        currentSource: 'jm',
        currentSourceId: 'comic-1',
        currentChapterId: 'c1',
        pageSrc: '/api/library/jm/comic-1/pages/1/file',
        currentPage: 1,
        currentLocalPage: 1,
        total: 5,
        canPrev: false,
        canNext: true,
        rtlHorizontal: false,
        readerMode: 'horizontal',
        reducedMotion: false,
      },
    })

    const getTransitionName = () =>
      mountTarget.querySelector('transition-stub')?.getAttribute('name')

    expect(getTransitionName()).toBe('pip-slide-none')

    // Horizontal LTR: forward -> left, backward -> right
    await wrapper.setProps({ currentPage: 2, currentLocalPage: 2 } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-left')
    await wrapper.setProps({ currentPage: 1, currentLocalPage: 1 } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-right')

    // Horizontal RTL: forward -> right, backward -> left
    await wrapper.setProps({
      rtlHorizontal: true,
      currentPage: 2,
      currentLocalPage: 2,
    } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-right')
    await wrapper.setProps({ currentPage: 1, currentLocalPage: 1 } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-left')

    // Vertical paged: forward -> up, backward -> down
    await wrapper.setProps({
      readerMode: 'vertical-paged',
      rtlHorizontal: false,
      currentPage: 2,
      currentLocalPage: 2,
    } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-up')
    await wrapper.setProps({ currentPage: 1, currentLocalPage: 1 } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-down')

    // Chapter switch resets transition to none
    await wrapper.setProps({
      currentChapterId: 'c2',
      currentPage: 6,
      currentLocalPage: 1,
    } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-none')

    // Reduced motion always uses pip-slide-none
    await wrapper.setProps({
      reducedMotion: true,
      currentPage: 7,
      currentLocalPage: 2,
    } as Record<string, unknown>)
    expect(getTransitionName()).toBe('pip-slide-none')

    wrapper.unmount()
  })

  it('scrolls continuous strip natively on keyboard navigation and syncs scrollTop with currentPage', async () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host-5')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        title: '条漫键盘与滚动同步',
        currentSource: 'jm',
        currentSourceId: 'comic-2',
        pageSrc: '/api/library/jm/comic-2/pages/1/file',
        currentPage: 1,
        currentLocalPage: 1,
        total: 3,
        scopedPages: [1, 2, 3],
        canPrev: false,
        canNext: true,
        rtlHorizontal: false,
        readerMode: 'vertical-continuous',
        fit: 'width',
        seamless: true,
      },
    })

    const scroller = mountTarget.querySelector('.pip-continuous-scroll') as HTMLElement
    expect(scroller).toBeTruthy()

    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1500 })
    const scrollBySpy = vi.fn<(options?: ScrollToOptions) => void>()
    const scrollToSpy = vi.fn<(options?: ScrollToOptions) => void>()
    Object.defineProperty(scroller, 'scrollBy', { configurable: true, value: scrollBySpy })
    Object.defineProperty(scroller, 'scrollTo', { configurable: true, value: scrollToSpy })

    const pageNodes = Array.from(
      mountTarget.querySelectorAll('.pip-continuous-page'),
    ) as HTMLElement[]
    pageNodes.forEach((node, idx) => {
      Object.defineProperty(node, 'offsetTop', { configurable: true, value: idx * 500 })
      Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 500 })
    })

    // Left/Right arrows are ignored in continuous strip mode; Down/Up/Space/Shift+Space/PageUp scroll instead of prev/next
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true }))
    targetDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }))

    expect(wrapper.emitted('prev')).toBeFalsy()
    expect(wrapper.emitted('next')).toBeFalsy()
    expect(scrollBySpy).toHaveBeenCalledTimes(5)
    expect(scrollBySpy).toHaveBeenNthCalledWith(1, { top: 72, left: 0, behavior: 'smooth' })
    expect(scrollBySpy).toHaveBeenNthCalledWith(2, { top: -72, left: 0, behavior: 'smooth' })
    expect(scrollBySpy).toHaveBeenNthCalledWith(3, { top: 425, left: 0, behavior: 'smooth' })
    expect(scrollBySpy).toHaveBeenNthCalledWith(4, { top: -425, left: 0, behavior: 'smooth' })
    expect(scrollBySpy).toHaveBeenNthCalledWith(5, { top: -425, left: 0, behavior: 'smooth' })

    // Scrolling continuous container emits syncPage for page 2
    scroller.scrollTop = 550
    scroller.dispatchEvent(new Event('scroll'))
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(wrapper.emitted('syncPage')?.at(-1)).toEqual([2])

    // External currentPage update scrolls container to page 3 offsetTop
    await wrapper.setProps({ currentPage: 3, currentLocalPage: 3 } as Record<string, unknown>)
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 1000, left: 0, behavior: 'smooth' })

    wrapper.unmount()
  })

  it('scopes fetchpriority="high" to the active PiP continuous page and lazy-loads distant pages', () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host-6')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        title: 'PiP 优先级测试',
        currentSource: 'jm',
        currentSourceId: 'comic-3',
        pageSrc: '/api/library/jm/comic-3/pages/2/file',
        currentPage: 2,
        currentLocalPage: 2,
        total: 4,
        scopedPages: [1, 2, 3, 4],
        canPrev: true,
        canNext: true,
        rtlHorizontal: false,
        readerMode: 'vertical-continuous',
        fit: 'width',
        seamless: true,
      },
    })

    const imgFor = (page: number) =>
      mountTarget.querySelector(`[data-pip-page="${page}"] img.comic-page-img`)

    // Active page (page 2): eager + high
    expect(imgFor(2)?.getAttribute('loading')).toBe('eager')
    expect(imgFor(2)?.getAttribute('fetchpriority')).toBe('high')

    // Next page (page 3): eager + browser default priority
    expect(imgFor(3)?.getAttribute('loading')).toBe('eager')
    expect(imgFor(3)?.getAttribute('fetchpriority')).toBeNull()

    // Previous/distant pages (page 1 & page 4): lazy
    expect(imgFor(1)?.getAttribute('loading')).toBe('lazy')
    expect(imgFor(4)?.getAttribute('loading')).toBe('lazy')

    wrapper.unmount()
  })

  it('keeps ReaderViewport mounted via v-show and inert while Document PiP is active', () => {
    expect(readerViewSource).toContain('<section v-if="pipOpen" class="reader-pip-placeholder"')
    expect(readerViewSource).toMatch(/<ReaderViewport[\s\S]*?v-show="!pipOpen"/)
    expect(readerViewSource).toMatch(/<ReaderViewport[\s\S]*?:inert="pipOpen"/)
    expect(readerViewSource).not.toContain('<section v-else-if="pipOpen"')
  })

  it('constrains switcher panel lists and items against horizontal overflow on long titles', async () => {
    const targetDoc = document.implementation.createHTMLDocument('pip-host-overflow')
    const mountTarget = targetDoc.createElement('div')
    targetDoc.body.appendChild(mountTarget)

    const longTitle =
      '[禁漫漢化組](C104)[紺色果実(紺菓)]制服をよごさないで(ブルーアーカイブ) [中国翻訳] 超长标题溢出回归测试'
    const libraryItems: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: 'other-1',
        display_id: 'JM999',
        title: longTitle,
        page_count: 32,
        authors: ['超长作者名测试'],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        views: '',
        likes: '',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-11-05T00:00:00Z',
        cover_paths: [],
        cached_pages: 32,
        cover_count: 1,
        last_page: 23,
      },
    ]

    const wrapper = mount(ReaderPipWindow, {
      props: {
        open: true,
        mountTarget,
        title: longTitle,
        chapterLabel: `第 1 話 · ${longTitle}`,
        chapters: [
          { id: 'c1', index: 1, title: longTitle, start: 1, page_count: 32 },
          { id: 'c2', index: 2, title: '软澜汉化组', start: 33, page_count: 32 },
        ],
        currentChapterId: 'c1',
        currentSource: 'jm',
        currentSourceId: 'current-1',
        pageSrc: '/api/library/jm/current-1/pages/1/file',
        currentLocalPage: 1,
        total: 32,
        canPrev: false,
        canNext: true,
        rtlHorizontal: false,
        libraryItems,
      },
    })

    // Chapters tab: explicit single-column minmax(0,1fr) tracks, min-w-0, and overflow-x-hidden
    ;(mountTarget.querySelector('button[title="选择本话章节"]') as HTMLButtonElement).click()
    await wrapper.vm.$nextTick()

    const panel = mountTarget.querySelector('.pip-switcher-panel') as HTMLElement
    expect(panel.classList.contains('grid-cols-1')).toBe(true)
    expect(panel.classList.contains('min-w-0')).toBe(true)

    const chapterItem = mountTarget.querySelector('.pip-chapter-item') as HTMLButtonElement
    const chapterList = chapterItem.parentElement as HTMLElement
    expect(chapterList.classList.contains('grid-cols-1')).toBe(true)
    expect(chapterList.classList.contains('min-w-0')).toBe(true)
    expect(chapterList.classList.contains('overflow-x-hidden')).toBe(true)
    expect(chapterList.classList.contains('overflow-y-auto')).toBe(true)
    expect(chapterItem.classList.contains('w-full')).toBe(true)
    expect(chapterItem.classList.contains('min-w-0')).toBe(true)
    const chapterName = chapterItem.querySelector('span') as HTMLElement
    expect(chapterName.classList.contains('min-w-0')).toBe(true)
    expect(chapterName.classList.contains('truncate')).toBe(true)

    // Books tab: matching horizontal overflow containment on list and book cards
    const booksTab = Array.from(mountTarget.querySelectorAll('.pip-tab-btn')).find((b) =>
      b.textContent?.includes('快捷换书'),
    ) as HTMLButtonElement
    booksTab.click()
    await wrapper.vm.$nextTick()

    const bookItem = mountTarget.querySelector('.pip-book-item') as HTMLButtonElement
    const bookList = bookItem.parentElement as HTMLElement
    const booksBody = bookList.parentElement as HTMLElement
    expect(booksBody.classList.contains('grid-cols-1')).toBe(true)
    expect(booksBody.classList.contains('min-w-0')).toBe(true)
    expect(bookList.classList.contains('grid-cols-1')).toBe(true)
    expect(bookList.classList.contains('min-w-0')).toBe(true)
    expect(bookList.classList.contains('overflow-x-hidden')).toBe(true)
    expect(bookList.classList.contains('overflow-y-auto')).toBe(true)
    expect(bookItem.classList.contains('w-full')).toBe(true)
    expect(bookItem.classList.contains('min-w-0')).toBe(true)
    const bookTitle = bookItem.querySelector('.pip-book-title') as HTMLElement
    expect(bookTitle.classList.contains('truncate')).toBe(true)
    expect(bookTitle.parentElement?.classList.contains('min-w-0')).toBe(true)
    expect(bookTitle.parentElement?.classList.contains('grid-cols-1')).toBe(true)

    wrapper.unmount()
  })
})
