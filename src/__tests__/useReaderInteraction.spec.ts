import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { computed, defineComponent, nextTick, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { notifyAuthSuccess, notifySessionReset } from '@/api/core/http'
import { useAuth } from '@/composables/useAuth'
import { useReaderInteraction } from '@/composables/useReaderInteraction'
import { DEFAULT_SETTINGS, type ReaderSettings } from '@/composables/useReaderSettings'
import { CLARITY_STORAGE_KEY, useZoomClarity } from '@/composables/useZoomClarity'
import { destroySharedTileUpscaler, getSharedTileUpscaler } from '@/composables/useTileUpscaler'
import {
  ZOOM_RUNTIME_IDLE_CLEANUP_COARSE_MS,
  ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS,
  destroyRegisteredZoomRuntimes,
} from '@/utils/rcasLifecycle'
import { destroySharedRcasRuntime, getSharedRcasRuntime } from '@/utils/rcasRuntime'
import type { Chapter, ComicDetail } from '@/types'

function mockNoop() {
  return vi.fn<() => void>()
}

describe('useReaderInteraction - Chapter Scope Re-anchoring & Guards', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function setupInteraction(overrides?: {
    prevChapter?: Chapter | null
    nextChapter?: Chapter | null
  }) {
    const userInteracted = ref(false)
    const currentPage = ref(1)
    const currentGroupIndex = ref(0)
    const scopeId = ref<string | null>('ch1')
    const source = ref('jm')
    const sourceId = ref('123')
    const isSwitchingChapter = ref(false)
    const settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'vertical-continuous',
      pagesPerView: 1,
    })

    const chapters: Chapter[] = [
      { id: 'ch0', index: 0, title: 'Chapter 0', page_count: 3, start: 1 },
      { id: 'ch1', index: 1, title: 'Chapter 1', page_count: 3, start: 4 },
    ]
    const detail = ref<ComicDetail | null>({
      meta: {
        source: 'jm',
        source_id: '123',
        title: 'Test Comic',
        page_count: 6,
        chapters,
        favorite: false,
      } as unknown as ComicDetail['meta'],
      cached_pages: 6,
      cache_complete: true,
      cover_paths: [],
    })

    const scrollToGroup = vi.fn<(groupIndex: number, behavior?: ScrollBehavior) => void>()
    const recalibrateTargetOffset = vi.fn<(groupIndex: number) => void>()
    const goToPage = vi.fn<(page: number, behavior?: ScrollBehavior) => void>()
    const toggleChrome = mockNoop()
    const unlockProgrammaticScroll = mockNoop()
    const lockProgrammaticScroll = vi.fn<(durationMs?: number) => void>()
    const navGoNextChapter = vi.fn<() => void>(() => {
      isSwitchingChapter.value = true
      scopeId.value = 'ch1'
      currentPage.value = 4
      currentGroupIndex.value = 0
    })
    const navGoPrevChapter = vi.fn<() => void>(() => {
      isSwitchingChapter.value = true
      scopeId.value = 'ch0'
      currentPage.value = 3
      currentGroupIndex.value = 2
    })
    const setScope = vi.fn<(id: string, page: number) => void>((id: string, page: number) => {
      isSwitchingChapter.value = true
      scopeId.value = id
      currentPage.value = page
      currentGroupIndex.value = 0
    })

    const prevChapterRef = computed(() =>
      overrides?.prevChapter !== undefined
        ? overrides.prevChapter
        : scopeId.value === 'ch1'
          ? chapters[0]!
          : null,
    )
    const nextChapterRef = computed(() =>
      overrides?.nextChapter !== undefined
        ? overrides.nextChapter
        : scopeId.value === 'ch0'
          ? chapters[1]!
          : null,
    )

    let interaction!: ReturnType<typeof useReaderInteraction>
    const Host = defineComponent({
      setup() {
        interaction = useReaderInteraction({
          userInteracted,
          currentPage,
          currentGroupIndex,
          settingsOpen: ref(false),
          reducedMotion: ref(false),
          route: { params: {}, query: {} } as unknown as RouteLocationNormalizedLoaded,
          router: {
            replace: vi.fn<(_url: string) => Promise<void>>(),
            push: vi.fn<(_url: string) => Promise<void>>(),
          } as unknown as Router,
          settings: {
            settings,
            clearActiveComic: mockNoop(),
            applyComicPreferences: mockNoop(),
          } as unknown as Parameters<typeof useReaderInteraction>[0]['settings'],
          bubble: {
            targetBubble: ref(null),
            targetPage: ref(null),
            dismissBubble: mockNoop(),
          } as unknown as Parameters<typeof useReaderInteraction>[0]['bubble'],
          data: {
            detail,
            loading: ref(false),
            source: computed(() => source.value),
            sourceId: computed(() => sourceId.value),
            scopeId,
            backToDetail: mockNoop(),
            lastRead: ref(1),
          } as unknown as Parameters<typeof useReaderInteraction>[0]['data'],
          paging: {
            scopedPages: computed(() => (scopeId.value === 'ch0' ? [1, 2, 3] : [4, 5, 6])),
            total: computed(() => 3),
            clampToScope: (p: number) => p,
            groupIndexForPage: (p: number) => (scopeId.value === 'ch0' ? p - 1 : p - 4),
            prevChapter: prevChapterRef,
            nextChapter: nextChapterRef,
            atFinalPage: computed(() => false),
          } as unknown as Parameters<typeof useReaderInteraction>[0]['paging'],
          chrome: {
            toggleChrome,
            showChromeTemporarily: mockNoop(),
            scheduleChromeHide: mockNoop(),
          } as unknown as Parameters<typeof useReaderInteraction>[0]['chrome'],
          navigation: {
            scrollToGroup,
            recalibrateTargetOffset,
            goToPage,
            prevGroup: mockNoop(),
            nextGroup: mockNoop(),
            advanceAutoTurn: mockNoop(),
            onScroll: mockNoop(),
            onWheel: mockNoop(),
            onViewportTouchStart: mockNoop(),
            onViewportTouchEnd: mockNoop(),
            preloadAround: mockNoop(),
            goNextChapter: navGoNextChapter,
            goPrevChapter: navGoPrevChapter,
            lockProgrammaticScroll,
            unlockProgrammaticScroll,
            setScope,
            isSwitchingChapter,
          } as unknown as Parameters<typeof useReaderInteraction>[0]['navigation'],
          autoTurn: {
            resetAutoTurnCountdown: mockNoop(),
          } as unknown as Parameters<typeof useReaderInteraction>[0]['autoTurn'],
        })
        return {}
      },
      template: '<div />',
    })

    const wrapper = mount(Host)

    return {
      wrapper,
      interaction,
      detail,
      userInteracted,
      currentPage,
      currentGroupIndex,
      scopeId,
      source,
      sourceId,
      isSwitchingChapter,
      scrollToGroup,
      recalibrateTargetOffset,
      toggleChrome,
      unlockProgrammaticScroll,
      navGoNextChapter,
      navGoPrevChapter,
      setScope,
    }
  }

  it('ignores onUserInteract during isSwitchingChapter and allows unlocking afterward', () => {
    const ctx = setupInteraction()
    ctx.isSwitchingChapter.value = true

    ctx.interaction.onUserInteract()
    expect(ctx.userInteracted.value).toBe(false)
    expect(ctx.unlockProgrammaticScroll).not.toHaveBeenCalled()

    ctx.isSwitchingChapter.value = false
    ctx.interaction.onUserInteract()
    expect(ctx.userInteracted.value).toBe(true)
    expect(ctx.unlockProgrammaticScroll).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })

  it('does not mark userInteracted when goNextChapter or goPrevChapter has no target chapter', () => {
    const ctx = setupInteraction({ nextChapter: null })

    ctx.interaction.goNextChapter()
    expect(ctx.userInteracted.value).toBe(false)
    expect(ctx.unlockProgrammaticScroll).not.toHaveBeenCalled()
    expect(ctx.navGoNextChapter).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })

  it('re-anchors targetAnchorPage on scopeId change so above-viewport images recalibrate after goPrevChapter', async () => {
    const ctx = setupInteraction()
    ctx.userInteracted.value = true

    ctx.interaction.goPrevChapter()
    expect(ctx.navGoPrevChapter).toHaveBeenCalledTimes(1)

    await nextTick()
    await nextTick()

    // watch(scopeId) must reset userInteracted and skip duplicate scrollToGroup when handled by setScope
    expect(ctx.userInteracted.value).toBe(false)
    expect(ctx.scrollToGroup).not.toHaveBeenCalled()

    // Loading page 1 (above target anchor page 3) must trigger recalibrateTargetOffset for groupIndex 2
    ctx.interaction.onPageReady(1)
    expect(ctx.recalibrateTargetOffset).toHaveBeenCalledWith(2)
    ctx.wrapper.unmount()
  })

  it('calls scrollToGroup when scopeId changes externally without setScope', async () => {
    const ctx = setupInteraction()
    ctx.currentPage.value = 1
    ctx.scopeId.value = 'ch0'

    await nextTick()
    await nextTick()

    expect(ctx.scrollToGroup).toHaveBeenCalledWith(0, 'instant')
    ctx.wrapper.unmount()
  })

  it('resets active page zoom and clears inline pan CSS vars when switching comics (source/sourceId)', async () => {
    const ctx = setupInteraction()

    const pageEl = document.createElement('article')
    pageEl.id = 'page-1'
    const frameEl = document.createElement('div')
    frameEl.className = 'page-frame'
    const imgEl = document.createElement('img')
    imgEl.className = 'comic-page-img'
    frameEl.appendChild(imgEl)
    pageEl.appendChild(frameEl)
    document.body.appendChild(pageEl)

    try {
      ctx.interaction.onPageDblClick(1, {
        clientX: 100,
        clientY: 100,
        target: imgEl,
        currentTarget: frameEl,
      } as unknown as MouseEvent)

      expect(ctx.interaction.isZoomed.value).toBe(true)
      expect(ctx.interaction.zoomedPage.value).toBe(1)
      expect(frameEl.style.getPropertyValue('--pan-x')).toBe('250px')

      ctx.sourceId.value = '456'
      await nextTick()

      expect(ctx.interaction.isZoomed.value).toBe(false)
      expect(ctx.interaction.zoomedPage.value).toBeNull()
      expect(frameEl.style.getPropertyValue('--pan-x')).toBe('')
      expect(frameEl.style.getPropertyValue('--pan-y')).toBe('')
    } finally {
      pageEl.remove()
      ctx.wrapper.unmount()
    }
  })

  it('syncs unified 4-tier useZoomClarity active comic, keeps shared GPU & SR runtimes warm during grace period on unmount, cancels teardown on remount, and destroys after deadline', async () => {
    localStorage.removeItem(CLARITY_STORAGE_KEY)
    const clarity = useZoomClarity()
    clarity.setActiveComic(null)
    clarity.setAiUpscaleSupported(true)

    const upscaler = getSharedTileUpscaler()
    const rcasRuntime = getSharedRcasRuntime()
    const destroyUpscalerSpy = vi.spyOn(upscaler, 'destroy')
    const destroyRcasSpy = vi.spyOn(rcasRuntime, 'destroy')

    const ctx = setupInteraction()

    try {
      expect(clarity.activeComicKey.value).toBe('jm:123')
      expect(ctx.interaction.clarityLevel.value).toBe('off')

      ctx.interaction.setClarityLevel('ai')
      expect(ctx.interaction.clarityLevel.value).toBe('ai')
      expect(clarity.clarityLevel.value).toBe('ai')

      // Switching to another comic isolates clarity preference immediately
      ctx.sourceId.value = '456'
      await nextTick()
      expect(clarity.activeComicKey.value).toBe('jm:456')
      expect(ctx.interaction.clarityLevel.value).toBe('off')

      // Returning to comic 123 restores its persisted 'ai' preference
      ctx.sourceId.value = '123'
      await nextTick()
      expect(ctx.interaction.clarityLevel.value).toBe('ai')

      // Unmounting reader clears active comic context immediately, while keeping GPU & SR Worker warm during grace window
      ctx.wrapper.unmount()
      expect(clarity.activeComicKey.value).toBeNull()
      expect(destroyUpscalerSpy).not.toHaveBeenCalled()
      expect(destroyRcasSpy).not.toHaveBeenCalled()
      expect(getSharedTileUpscaler()).toBe(upscaler)
      expect(getSharedRcasRuntime()).toBe(rcasRuntime)

      // Re-entering reader before 60s desktop grace deadline cancels teardown and reuses the warm singletons
      vi.advanceTimersByTime(ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS - 10_000)
      const ctx2 = setupInteraction()
      vi.advanceTimersByTime(ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS)
      expect(destroyUpscalerSpy).not.toHaveBeenCalled()
      expect(destroyRcasSpy).not.toHaveBeenCalled()
      expect(getSharedTileUpscaler()).toBe(upscaler)
      expect(getSharedRcasRuntime()).toBe(rcasRuntime)

      // Unmounting again and advancing past the 60s desktop grace window destroys both shared singletons
      ctx2.wrapper.unmount()
      vi.advanceTimersByTime(ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS - 100)
      expect(destroyUpscalerSpy).not.toHaveBeenCalled()
      expect(destroyRcasSpy).not.toHaveBeenCalled()

      vi.advanceTimersByTime(100)
      expect(destroyUpscalerSpy).toHaveBeenCalledTimes(1)
      expect(destroyRcasSpy).toHaveBeenCalledTimes(1)
      expect(getSharedTileUpscaler()).not.toBe(upscaler)
      expect(getSharedRcasRuntime()).not.toBe(rcasRuntime)
    } finally {
      destroyRegisteredZoomRuntimes()
      destroySharedTileUpscaler()
      destroySharedRcasRuntime()
      clarity.setAiUpscaleSupported(false)
      localStorage.removeItem(CLARITY_STORAGE_KEY)
    }
  })

  it('uses 30s grace window on coarse-pointer devices and immediately hard-destroys runtimes on session reset, hidden visibility, and pagehide', () => {
    const origVisDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    const origMatchMediaDesc = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    try {
      // 1. Coarse pointer device tears down after 30s grace period
      Object.defineProperty(window, 'matchMedia', {
        value: vi.fn<(query: string) => MediaQueryList>(
          (query: string) =>
            ({
              matches: query === '(pointer: coarse)',
              media: query,
              onchange: null,
              addListener: mockNoop(),
              removeListener: mockNoop(),
              addEventListener: mockNoop(),
              removeEventListener: mockNoop(),
              dispatchEvent: vi.fn<() => boolean>(() => false),
            }) as unknown as MediaQueryList,
        ),
        configurable: true,
        writable: true,
      })
      const upscaler1 = getSharedTileUpscaler()
      const rcas1 = getSharedRcasRuntime()
      const ctx1 = setupInteraction()
      ctx1.wrapper.unmount()

      vi.advanceTimersByTime(ZOOM_RUNTIME_IDLE_CLEANUP_COARSE_MS - 100)
      expect(getSharedTileUpscaler()).toBe(upscaler1)
      expect(getSharedRcasRuntime()).toBe(rcas1)
      vi.advanceTimersByTime(100)
      expect(getSharedTileUpscaler()).not.toBe(upscaler1)
      expect(getSharedRcasRuntime()).not.toBe(rcas1)

      // 2. notifySessionReset() immediately hard-destroys within grace window
      const upscaler2 = getSharedTileUpscaler()
      const rcas2 = getSharedRcasRuntime()
      const ctx2 = setupInteraction()
      ctx2.wrapper.unmount()
      notifySessionReset()
      expect(getSharedTileUpscaler()).not.toBe(upscaler2)
      expect(getSharedRcasRuntime()).not.toBe(rcas2)

      // 3. document visibilitychange -> hidden immediately hard-destroys within grace window
      const upscaler3 = getSharedTileUpscaler()
      const rcas3 = getSharedRcasRuntime()
      const ctx3 = setupInteraction()
      ctx3.wrapper.unmount()
      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        configurable: true,
      })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(getSharedTileUpscaler()).not.toBe(upscaler3)
      expect(getSharedRcasRuntime()).not.toBe(rcas3)

      // 4. window pagehide immediately hard-destroys within grace window
      const upscaler4 = getSharedTileUpscaler()
      const rcas4 = getSharedRcasRuntime()
      const ctx4 = setupInteraction()
      ctx4.wrapper.unmount()
      window.dispatchEvent(new Event('pagehide'))
      expect(getSharedTileUpscaler()).not.toBe(upscaler4)
      expect(getSharedRcasRuntime()).not.toBe(rcas4)
    } finally {
      if (origMatchMediaDesc) {
        Object.defineProperty(window, 'matchMedia', origMatchMediaDesc)
      } else {
        delete (window as { matchMedia?: unknown }).matchMedia
      }
      if (origVisDesc) {
        Object.defineProperty(document, 'visibilityState', origVisDesc)
      } else {
        delete (document as { visibilityState?: unknown }).visibilityState
      }
      destroyRegisteredZoomRuntimes()
      destroySharedTileUpscaler()
      destroySharedRcasRuntime()
    }
  })

  it('re-binds activeComicKey in useZoomClarity after transient 401 silent re-auth reloads detail', async () => {
    const { authRequired, authenticated, role, userId } = useAuth()
    const clarity = useZoomClarity()
    try {
      localStorage.clear()
      authRequired.value = true
      authenticated.value = true
      role.value = 'admin'
      userId.value = 'curator'

      const ctx = setupInteraction()
      const savedDetail = ctx.detail.value
      expect(clarity.activeComicKey.value).toBe('jm:123')

      clarity.setClarityLevel('sharp')
      expect(clarity.clarityLevel.value).toBe('sharp')

      // Simulate transient 401: session reset clears detail + activeComicKey + in-memory clarityMap
      ctx.detail.value = null
      notifySessionReset()
      await nextTick()
      expect(clarity.activeComicKey.value).toBeNull()
      expect(clarity.clarityLevel.value).toBe('off')

      // Silent same-identity re-auth succeeds and useReaderData reloads detail without remounting ReaderView
      notifyAuthSuccess()
      ctx.detail.value = savedDetail
      await nextTick()

      expect(clarity.activeComicKey.value).toBe('jm:123')
      expect(clarity.clarityLevel.value).toBe('sharp')

      // Subsequent clarity updates persist to curator's namespaced key cleanly
      clarity.setClarityLevel('soft')
      expect(JSON.parse(localStorage.getItem(`${CLARITY_STORAGE_KEY}:curator`) || '{}')).toEqual({
        'jm:123': 'soft',
      })

      ctx.wrapper.unmount()
    } finally {
      localStorage.clear()
      authRequired.value = false
      authenticated.value = true
      role.value = 'admin'
      userId.value = ''
      notifySessionReset()
    }
  })

  it('debounces single-click chrome toggle, cancels on recent zoom toggle, and cleans up on unmount', () => {
    const ctx = setupInteraction()
    const clickEvent = { button: 0, target: document.createElement('div') } as unknown as MouseEvent

    // Single click waits 220ms before toggling chrome
    ctx.interaction.onReaderClick(clickEvent)
    vi.advanceTimersByTime(200)
    expect(ctx.toggleChrome).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30)
    expect(ctx.toggleChrome).toHaveBeenCalledTimes(1)

    // Click followed by zoom toggle cancels pending chrome toggle
    ctx.interaction.onReaderClick(clickEvent)
    vi.advanceTimersByTime(100)
    const imgTarget = document.createElement('img')
    imgTarget.className = 'comic-page-img'
    ctx.interaction.onPageDblClick(1, {
      clientX: 100,
      clientY: 100,
      target: imgTarget,
      currentTarget: imgTarget,
    } as unknown as MouseEvent)
    // Residual click right after double-click zoom is suppressed and cancels pending timer
    ctx.interaction.onReaderClick(clickEvent)
    vi.advanceTimersByTime(300)
    expect(ctx.toggleChrome).toHaveBeenCalledTimes(1)

    // Exit zoom and wait out zoom cooldown, then verify unmount cancels pending debounce timer
    ctx.interaction.resetZoom()
    vi.advanceTimersByTime(500)
    ctx.interaction.onReaderClick(clickEvent)
    ctx.wrapper.unmount()
    vi.advanceTimersByTime(300)
    expect(ctx.toggleChrome).toHaveBeenCalledTimes(1)
  })
})
