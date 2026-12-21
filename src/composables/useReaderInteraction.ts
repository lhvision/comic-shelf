/**
 * @file useReaderInteraction.ts
 * @description 阅读器用户交互状态机调度（聚合键盘快捷键、滚轮映射、自动翻页步进与排版自适应）。
 *
 * 遵循 docs/agents/frontend.md 规范：
 * - 纯领域编排组合式函数；
 * - 接收子状态机契约对象，大幅压缩视图层样板解构。
 */

import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { tryOnScopeDispose, useTimeoutFn } from '@vueuse/core'
import { onSessionReset } from '@/api/core/http'
import { useReaderKeyboard } from '@/composables/useReaderKeyboard'
import { useReaderSync } from '@/composables/useReaderSync'
import { usePageZoom } from '@/composables/usePageZoom'
import { makeClarityComicKey, useZoomClarity } from '@/composables/useZoomClarity'
import {
  cancelIdleZoomRuntimeCleanup,
  ensureZoomRuntimeHardTeardownHooks,
  scheduleIdleZoomRuntimeCleanup,
} from '@/utils/rcasLifecycle'
import { useReaderPip } from '@/composables/useReaderPip'
import { scheduleBackgroundTask } from '@/composables/useIdlePrefetch'
import { useLazyWebMCP } from '@/composables/useLazyWebMCP'
import { MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useToast } from '@/composables/useToast'
import { isFiniteNumber } from '@/utils/is'
import type { useReaderSettings } from '@/composables/useReaderSettings'
import type { useReaderPaging } from '@/composables/useReaderPaging'
import type { useReaderChrome } from '@/composables/useReaderChrome'
import type { useAutoTurn } from '@/composables/useAutoTurn'
import type { useReaderNavigation } from '@/composables/useReaderNavigation'
import type { useReaderData } from '@/composables/useReaderData'
import type { useReaderBubble } from '@/composables/useReaderBubble'

export interface UseReaderInteractionOptions {
  userInteracted: Ref<boolean>
  currentPage: Ref<number>
  currentGroupIndex: Ref<number>
  settingsOpen: Ref<boolean>
  filmstripOpen?: Ref<boolean>
  toggleFilmstrip?: () => void
  pipOpen?: Ref<boolean>
  pipBlocked?: Ref<boolean>
  framePlaybackOpen?: Ref<boolean>
  reducedMotion: Ref<boolean>
  route: RouteLocationNormalizedLoaded
  router?: Router
  settings: ReturnType<typeof useReaderSettings>
  bubble: ReturnType<typeof useReaderBubble>
  data: ReturnType<typeof useReaderData>
  paging: ReturnType<typeof useReaderPaging>
  chrome: ReturnType<typeof useReaderChrome>
  navigation: ReturnType<typeof useReaderNavigation>
  autoTurn: ReturnType<typeof useAutoTurn>
}

const KEY_RELEASE_SCROLL_LOCK_MS = 380
const TARGET_ANCHOR_EXPIRY_MS = 4000
const SINGLE_CLICK_DEBOUNCE_MS = 220

export function useReaderInteraction(options: UseReaderInteractionOptions) {
  const {
    userInteracted,
    currentPage,
    currentGroupIndex,
    settingsOpen,
    filmstripOpen,
    toggleFilmstrip,
    framePlaybackOpen,
    reducedMotion,
    route,
    settings: { settings, clearActiveComic, applyComicPreferences },
    bubble: { targetBubble, targetPage, dismissBubble },
    data: { detail, loading, aligningResume, source, sourceId, scopeId, backToDetail, lastRead },
    paging: {
      scopedPages,
      total,
      clampToScope,
      groupIndexForPage,
      prevChapter,
      nextChapter,
      atFinalPage,
    },
    chrome: { toggleChrome, showChromeTemporarily, scheduleChromeHide },
    navigation: {
      scrollToGroup,
      recalibrateTargetOffset,
      goToPage: navGoToPage,
      prevGroup: navPrevGroup,
      nextGroup: navNextGroup,
      advanceAutoTurn: navAdvanceAutoTurn,
      onScroll,
      onWheel,
      onViewportTouchStart,
      onViewportTouchEnd,
      preloadAround,
      goNextChapter: navGoNextChapter,
      goPrevChapter: navGoPrevChapter,
      lockProgrammaticScroll,
      unlockProgrammaticScroll,
      isSwitchingChapter,
    },
    autoTurn: { resetAutoTurnCountdown },
  } = options

  const pageZoom = usePageZoom({
    onZoomChange: (zoomed) => {
      if (zoomed) {
        scheduleChromeHide()
        resetAutoTurnCountdown()
      }
    },
  })
  const {
    isZoomed,
    zoomedPage,
    settledViewport,
    resetZoom,
    getPageZoomStyle,
    wasRecentlyToggled,
    onPageDblClick,
    onPagePointerDown,
    onPagePointerMove,
    onPagePointerUp,
    onPagePointerCancel,
    onPageLostPointerCapture,
  } = pageZoom

  const {
    clarityLevel,
    setClarityLevel,
    setActiveComic: setClarityComic,
    refreshAiUpscaleCapability,
  } = useZoomClarity()

  // 重进阅读器时取消退出宽限期销毁定时，复用温热 GPU/Worker，并确保全局切后台/登出硬回收守卫已挂载
  cancelIdleZoomRuntimeCleanup()
  ensureZoomRuntimeHardTeardownHooks()

  // 延迟探测 WebGPU shader-f16 能力至空闲或首次放大/打开设置，避免首屏挂载即发起 GPU Adapter IPC 争抢首张画页 LCP
  let capabilityProbed = false
  let cancelCapabilityProbeTask: (() => void) | null = null

  function cancelDeferredCapabilityProbe() {
    cancelCapabilityProbeTask?.()
    cancelCapabilityProbeTask = null
  }

  function triggerCapabilityProbe() {
    if (capabilityProbed) return
    capabilityProbed = true
    cancelDeferredCapabilityProbe()
    void refreshAiUpscaleCapability()
  }

  watch([isZoomed, settingsOpen], ([zoomed, open]) => {
    if (zoomed || open) {
      triggerCapabilityProbe()
    }
  })

  cancelCapabilityProbeTask = scheduleBackgroundTask(() => triggerCapabilityProbe(), {
    delay: 1500,
    timeout: 1500,
  })

  // 同步当前作品至清晰度偏好状态机；纳入 detail 存在性确保瞬态 401 静默续登重载后重新绑定 activeComicKey
  watch(
    [source, sourceId, () => Boolean(detail.value)],
    ([s, sid, hasDetail]) => {
      setClarityComic(hasDetail ? makeClarityComicKey(s, sid) : null)
    },
    { immediate: true },
  )

  const pipEndOpen = ref(false)
  const pipDrawerOpen = ref(false)

  if (options.pipBlocked) {
    watch(
      [pipDrawerOpen, pipEndOpen],
      ([drawer, end]) => {
        options.pipBlocked!.value = drawer || end
      },
      { immediate: true },
    )
  }

  const {
    isPipSupported,
    isPipOpen,
    pipMountTarget,
    closePip,
    togglePip: rawTogglePip,
  } = useReaderPip({
    open: options.pipOpen,
    title: computed(() => detail.value?.meta.title),
    isZoomed,
    onResetZoom: resetZoom,
    onOpen: () => {
      if (filmstripOpen) {
        filmstripOpen.value = false
      }
    },
    onClose: () => {
      pipEndOpen.value = false
      pipDrawerOpen.value = false
      void nextTick().then(() => {
        scrollToGroup(currentGroupIndex.value, 'instant')
      })
    },
  })

  function togglePip() {
    if (framePlaybackOpen?.value) {
      framePlaybackOpen.value = false
    }
    void rawTogglePip(detail.value?.meta.title)
  }

  function onPipDrawerChange(open: boolean) {
    pipDrawerOpen.value = open
  }

  function syncPipPage(page: number) {
    const clamped = clampToScope(page)
    if (clamped === currentPage.value) return
    currentPage.value = clamped
    currentGroupIndex.value = groupIndexForPage(clamped)
    onUserInteract()
  }

  function openPipEnd() {
    pipEndOpen.value = true
  }

  watch(
    () => `${source.value}/${sourceId.value}`,
    () => {
      resetZoom()
      pipEndOpen.value = false
      pipDrawerOpen.value = false
      if (framePlaybackOpen) {
        framePlaybackOpen.value = false
      }
    },
  )

  const canPipPrev = computed(() => {
    if (pipEndOpen.value) return true
    const pages = scopedPages.value
    return pages.length > 0 && (currentPage.value > pages[0]! || Boolean(prevChapter.value))
  })

  const canPipNext = computed(() => {
    if (pipEndOpen.value) return false
    return scopedPages.value.length > 0
  })

  function pipPrevPage() {
    if (pipEndOpen.value) {
      pipEndOpen.value = false
      return
    }
    const pages = scopedPages.value
    if (pages.length === 0) return
    if (currentPage.value > pages[0]!) {
      goToPage(currentPage.value - 1, 'instant')
      return
    }
    if (prevChapter.value) {
      goPrevChapter()
    }
  }

  function pipNextPage() {
    if (pipEndOpen.value) return
    const pages = scopedPages.value
    if (pages.length === 0) return
    if (currentPage.value < pages[pages.length - 1]!) {
      goToPage(currentPage.value + 1, 'instant')
      return
    }
    if (nextChapter.value) {
      goNextChapter()
      return
    }
    pipEndOpen.value = true
  }

  function pipRestartComic() {
    pipEndOpen.value = false
    const chapters = detail.value?.meta.chapters ?? []
    if (chapters.length > 1 && chapters[0]) {
      onSelectChapter(chapters[0].id)
      return
    }
    goToPage(1, 'instant')
  }

  /**
   * 记录初次载入或显式跳转的目标锚点页码与分组。
   * 仅用于在用户未交互前，若视口上方离屏图片异步解码撑高时精准微调，绝不跟随滚动探测漂移。
   */
  const targetAnchorPage = ref<number | null>(null)
  const targetAnchorGroupIndex = ref<number | null>(null)
  const { start: startAnchorExpiry } = useTimeoutFn(
    () => {
      targetAnchorPage.value = null
      targetAnchorGroupIndex.value = null
    },
    TARGET_ANCHOR_EXPIRY_MS,
    { immediate: false },
  )

  async function initReaderView(initialPageOverride?: number) {
    userInteracted.value = false
    const initial =
      initialPageOverride && initialPageOverride > 0
        ? initialPageOverride
        : targetPage.value && targetPage.value > 0
          ? targetPage.value
          : lastRead.value || scopedPages.value[0] || 1
    currentPage.value = clampToScope(initial)
    currentGroupIndex.value = groupIndexForPage(currentPage.value)
    targetAnchorPage.value = currentPage.value
    targetAnchorGroupIndex.value = currentGroupIndex.value
    startAnchorExpiry()

    await nextTick()
    scrollToGroup(currentGroupIndex.value, 'instant')
    scheduleChromeHide()
    void preloadAround(currentPage.value)
    resetAutoTurnCountdown()
  }

  function advanceAutoTurn() {
    if (isZoomed.value) {
      resetAutoTurnCountdown()
      return
    }
    if (isPipOpen.value) {
      if (!atFinalPage.value) {
        pipNextPage()
      }
      return
    }
    navAdvanceAutoTurn(reducedMotion.value)
  }

  function onPageReady(page: number) {
    // 仅在用户未曾交互、处于连续模式、锚点未过期、且就绪页码严格位于当前视口锚点上方时执行微调
    // 下方画页无论如何加载排版，绝对不会改变上方锚点的 offsetTop，杜绝正反馈自激翻页
    if (
      !userInteracted.value &&
      settings.mode === 'vertical-continuous' &&
      targetAnchorGroupIndex.value !== null &&
      targetAnchorPage.value !== null &&
      page < targetAnchorPage.value &&
      targetAnchorGroupIndex.value === currentGroupIndex.value
    ) {
      recalibrateTargetOffset(targetAnchorGroupIndex.value)
    }
  }

  function onViewportWheel(event: WheelEvent) {
    if (isZoomed.value) {
      event.preventDefault()
      pageZoom.panBy(0, -event.deltaY, true)
      return
    }
    onUserInteract()
    onWheel(event)
  }

  function onUserInteract() {
    if (isSwitchingChapter.value) {
      return
    }
    userInteracted.value = true
    targetAnchorGroupIndex.value = null
    targetAnchorPage.value = null
    resetAutoTurnCountdown()
    unlockProgrammaticScroll()
  }

  function prevGroup(behavior: ScrollBehavior = 'smooth') {
    if (isZoomed.value) resetZoom()
    onUserInteract()
    navPrevGroup(behavior)
  }

  function nextGroup(behavior: ScrollBehavior = 'smooth') {
    if (isZoomed.value) resetZoom()
    onUserInteract()
    navNextGroup(behavior)
  }

  function goToPage(page: number, behavior: ScrollBehavior = 'smooth') {
    if (isZoomed.value) resetZoom()
    onUserInteract()
    navGoToPage(page, behavior)
  }

  function goNextChapter() {
    if (isSwitchingChapter.value || !nextChapter.value) return
    if (isZoomed.value) resetZoom()
    navGoNextChapter()
  }

  function goPrevChapter() {
    if (isSwitchingChapter.value || !prevChapter.value) return
    if (isZoomed.value) resetZoom()
    navGoPrevChapter()
  }

  function onContainerScroll() {
    if (isZoomed.value) return
    onScroll()
  }

  function onContainerScrollEnd() {
    if (isZoomed.value) return
    options.navigation.onScrollEnd?.()
  }

  const { toast } = useToast()
  const settingsEverOpened = ref(false)

  watch(settingsOpen, (open) => {
    if (open) settingsEverOpened.value = true
  })

  function onSettingsPanelError() {
    settingsOpen.value = false
    settingsEverOpened.value = false
    toast(MODAL_LOAD_ERROR_MESSAGE, 'error')
  }

  let framePlayerReturnFocusEl: HTMLElement | null = null

  function isElementInert(element: HTMLElement): boolean {
    let cursor: HTMLElement | null = element
    while (cursor) {
      if (cursor.inert === true) return true
      const inertAttr = cursor.getAttribute('inert')
      if (inertAttr !== null && inertAttr !== 'false') return true
      cursor = cursor.parentElement
    }
    return false
  }

  function restoreFramePlayerFocus() {
    const target = framePlayerReturnFocusEl
    framePlayerReturnFocusEl = null
    if (target && target.isConnected && !isElementInert(target)) {
      target.focus({ preventScroll: true })
    }
  }

  function openFramePlayer() {
    if (!framePlaybackOpen || scopedPages.value.length <= 1) return
    // 在 ReaderTopBar 因 framePlaybackOpen 挂上 inert 之前同步记录触发焦点，供退出后精准归还
    framePlayerReturnFocusEl =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    if (isZoomed.value) resetZoom()
    if (settingsOpen.value) settingsOpen.value = false
    if (filmstripOpen?.value) filmstripOpen.value = false
    if (isPipOpen.value) closePip()
    framePlaybackOpen.value = true
  }

  function onFramePlayerCommitPage(page: number) {
    const clamped = clampToScope(page)
    if (clamped === currentPage.value) return
    currentPage.value = clamped
    currentGroupIndex.value = groupIndexForPage(clamped)
  }

  function closeFramePlayer(finalPage?: number) {
    if (typeof finalPage === 'number' && Number.isFinite(finalPage)) {
      onFramePlayerCommitPage(finalPage)
    }
    showChromeTemporarily()
    if (framePlaybackOpen) {
      framePlaybackOpen.value = false
    }
    void nextTick().then(() => {
      scrollToGroup(currentGroupIndex.value, 'instant')
      resetAutoTurnCountdown()
      restoreFramePlayerFocus()
    })
  }

  function onFramePlayerError() {
    if (framePlaybackOpen) {
      framePlaybackOpen.value = false
    }
    void nextTick().then(() => {
      restoreFramePlayerFocus()
    })
    toast('逐帧播放模块加载失败，请检查网络或刷新后重试', 'error')
  }

  const { start: startClickDebounce, stop: stopClickDebounce } = useTimeoutFn(
    () => {
      if (!isZoomed.value && !wasRecentlyToggled()) {
        toggleChrome()
      }
    },
    SINGLE_CLICK_DEBOUNCE_MS,
    { immediate: false },
  )

  const stopFrameSessionReset = onSessionReset(() => {
    framePlayerReturnFocusEl = null
    if (framePlaybackOpen?.value) {
      framePlaybackOpen.value = false
    }
  })

  tryOnScopeDispose(() => {
    stopFrameSessionReset()
    cancelDeferredCapabilityProbe()
    setClarityComic(null)
    scheduleIdleZoomRuntimeCleanup()
  })

  function onReaderClick(event: MouseEvent) {
    if (event.button !== 0) {
      return
    }
    const target = event.target as HTMLElement | null
    if (target?.closest('button, a, input, select, textarea, [role="button"]')) {
      return
    }
    if (window.getSelection()?.toString()) {
      return
    }
    if (filmstripOpen?.value) {
      filmstripOpen.value = false
      return
    }

    // 若本次点击是双击手势伴随产生的残余原生 click，直接静默阻断，杜绝切换
    if (wasRecentlyToggled()) {
      stopClickDebounce()
      return
    }

    // 延迟 220ms 判定单击，避免双击时的第一次点击让顶栏闪烁
    startClickDebounce()
  }

  function onSelectChapter(id: string) {
    if (isSwitchingChapter.value) return
    const c = detail.value?.meta.chapters?.find((item) => item.id === id)
    if (c) {
      if (isZoomed.value) resetZoom()
      options.navigation.setScope(c.id, c.start)
    }
  }

  const { deactivateSession } = useReaderSync({
    source,
    sourceId,
    detail,
    currentPage,
    lastRead,
    clearActiveComic,
    applyComicPreferences,
    preloadAround,
    suspendSync: aligningResume,
  })

  const { toggleFullscreen } = useReaderKeyboard({
    settingsOpen,
    filmstripOpen,
    toggleFilmstrip,
    pipOpen: isPipOpen,
    onClosePip: closePip,
    framePlaybackOpen,
    settings,
    total,
    goToPage,
    prevGroup,
    nextGroup,
    goNextChapter,
    goPrevChapter,
    backToDetail,
    isSwitchingChapter,
    isZoomed,
    onPanZoom: pageZoom.panBy,
    onResetZoom: pageZoom.resetZoom,
    onUserInteract,
    onKeyRelease: () => lockProgrammaticScroll(KEY_RELEASE_SCROLL_LOCK_MS),
  })

  watch(
    () => [route.params.page, route.query.page],
    () => {
      if (loading.value || isSwitchingChapter.value) return
      const page = targetPage.value ?? lastRead.value ?? scopedPages.value[0] ?? 1
      const pages = scopedPages.value
      if (!isFiniteNumber(page) || pages.length === 0) return
      if (page < pages[0]! || page > pages[pages.length - 1]!) return
      if (page === currentPage.value) return
      goToPage(page, 'smooth')
    },
  )

  watch(
    () => `${settings.mode}|${settings.pagesPerView}|${settings.direction}`,
    async () => {
      if (isZoomed.value) resetZoom()
      currentGroupIndex.value = groupIndexForPage(currentPage.value)
      await nextTick()
      scrollToGroup(currentGroupIndex.value, 'instant')
      showChromeTemporarily()
      resetAutoTurnCountdown()
    },
  )

  watch(
    () => scopeId.value,
    async () => {
      pipEndOpen.value = false
      if (framePlaybackOpen?.value) {
        framePlaybackOpen.value = false
      }
      if (!detail.value) return
      const handledBySetScope = isSwitchingChapter.value
      if (isZoomed.value) resetZoom()
      const clamped = clampToScope(currentPage.value)
      if (clamped !== currentPage.value) currentPage.value = clamped
      currentGroupIndex.value = groupIndexForPage(currentPage.value)
      userInteracted.value = false
      targetAnchorPage.value = currentPage.value
      targetAnchorGroupIndex.value = currentGroupIndex.value
      startAnchorExpiry()
      await nextTick()
      if (!handledBySetScope) {
        scrollToGroup(currentGroupIndex.value, 'instant')
      }
      showChromeTemporarily()
      resetAutoTurnCountdown()
    },
  )

  watch(currentPage, (page) => {
    if (targetBubble.value && targetBubble.value.page !== page) {
      dismissBubble()
    }
  })

  // 复用统一按需 WebMCP 加载器（等待鉴权就绪并响应身份切换，常规浏览器零主包开销）
  useLazyWebMCP(
    () => import('@/composables/useReaderWebMCP'),
    ({ useReaderWebMCP }) => {
      useReaderWebMCP({
        currentPage,
        pageCount: total,
        settings,
        goToPage,
        prevGroup,
        nextGroup,
        goNextChapter,
        goPrevChapter,
        title: computed(() => detail.value?.meta.title ?? ''),
        isFavorite: computed(() => Boolean(detail.value?.meta.favorite)),
        router: options.router,
        route,
      })
    },
  )

  return {
    settingsEverOpened,
    onSettingsPanelError,
    initReaderView,
    advanceAutoTurn,
    onPageReady,
    onViewportWheel,
    onViewportTouchStart,
    onViewportTouchEnd,
    onUserInteract,
    onContainerScroll,
    onContainerScrollEnd,
    onReaderClick,
    onSelectChapter,
    toggleFullscreen,
    prevGroup,
    nextGroup,
    goToPage,
    goNextChapter,
    goPrevChapter,
    isZoomed,
    zoomedPage,
    settledViewport,
    clarityLevel,
    setClarityLevel,
    resetZoom,
    getPageZoomStyle,
    onPageDblClick,
    onPagePointerDown,
    onPagePointerMove,
    onPagePointerUp,
    onPagePointerCancel,
    onPageLostPointerCapture,
    isPipSupported,
    isPipOpen,
    pipMountTarget,
    pipEndOpen,
    togglePip,
    closePip,
    canPipPrev,
    canPipNext,
    pipPrevPage,
    pipNextPage,
    pipRestartComic,
    onPipDrawerChange,
    syncPipPage,
    openPipEnd,
    openFramePlayer,
    closeFramePlayer,
    onFramePlayerCommitPage,
    onFramePlayerError,
    deactivateSession,
  }
}
