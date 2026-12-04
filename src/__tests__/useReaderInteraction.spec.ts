import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { computed, defineComponent, nextTick, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { useReaderInteraction } from '@/composables/useReaderInteraction'
import { DEFAULT_SETTINGS, type ReaderSettings } from '@/composables/useReaderSettings'
import { CLARITY_STORAGE_KEY, useZoomClarity } from '@/composables/useZoomClarity'
import { destroySharedTileUpscaler, getSharedTileUpscaler } from '@/composables/useTileUpscaler'
import { destroySharedRcasRuntime, getSharedRcasRuntime } from '@/utils/rcasShaders'
import type { Chapter, ComicDetail } from '@/types'

function mockNoop() {
  return vi.fn<() => void>()
}

describe('useReaderInteraction - Chapter Scope Re-anchoring & Guards', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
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
            toggleChrome: mockNoop(),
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
      userInteracted,
      currentPage,
      currentGroupIndex,
      scopeId,
      source,
      sourceId,
      isSwitchingChapter,
      scrollToGroup,
      recalibrateTargetOffset,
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

  it('syncs unified 4-tier useZoomClarity active comic and destroys shared GPU & SR Worker singletons on unmount', async () => {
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

      // Unmounting reader clears active comic context AND tears down shared SR Worker & GPU runtime
      ctx.wrapper.unmount()
      expect(clarity.activeComicKey.value).toBeNull()
      expect(destroyUpscalerSpy).toHaveBeenCalledTimes(1)
      expect(destroyRcasSpy).toHaveBeenCalledTimes(1)
      expect(getSharedTileUpscaler()).not.toBe(upscaler)
      expect(getSharedRcasRuntime()).not.toBe(rcasRuntime)
    } finally {
      destroySharedTileUpscaler()
      destroySharedRcasRuntime()
      clarity.setAiUpscaleSupported(false)
      localStorage.removeItem(CLARITY_STORAGE_KEY)
    }
  })
})
