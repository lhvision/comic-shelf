/**
 * @file useReaderNavigation.ts
 * @description 阅读器多屏滚动定位、进度计算与跨章节导航组合式函数。
 *
 * 核心职责：
 * 1. 物理视口滚动（`scrollToGroup`）：支持横向与竖向、smooth/instant 平滑过渡；
 * 2. 交互式切页跳转（`goToGroup` / `goToPage` / `prevGroup` / `nextGroup`）；
 * 3. 滚动进度换算（`onScroll`）：支持 LTR 与 RTL 反向进度，以及最邻近 Spread 自动吸附探测；
 * 4. 横向滚轮分屏步进（`onWheel`）：拦截纵向滚轮转为离散分屏平滑步进，放行触控板水平原生滑动；
 * 5. 前后环视预热（`preloadAround`）：在后台预加载当前页邻近的前后屏图片；
 * 6. 跨章节边界切入（`goNextChapter` / `goPrevChapter`）：自动维护 `?chapter=` 作用域与 URL 替换。
 */

import {
  getCurrentScope,
  nextTick,
  onScopeDispose,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { Router } from 'vue-router'
import {
  useDebounceFn,
  useDevicePixelRatio,
  useMediaQuery,
  useNetwork,
  useTimeoutFn,
} from '@vueuse/core'
import { pageFileUrl } from '@/api/client'
import { binarySearchNearestIndex, clamp } from '@/utils/math'
import {
  isAtScrollBottom,
  isAtScrollTop,
  SCROLL_END_TOLERANCE_PX,
  SCROLL_START_TOLERANCE_PX,
  useReaderBoundaryOverscroll,
} from '@/composables/useReaderBoundaryOverscroll'
import type { Chapter, PageRecord } from '@/types'
import type { ReaderSettings } from '@/composables/useReaderSettings'

/**
 * `useReaderNavigation` 初始化依赖项
 */
export interface UseReaderNavigationOptions {
  /** 阅读器主体滚动容器 DOM Ref */
  scrollEl: Ref<HTMLElement | null>
  /** 阅读器设置（排版模式、翻页方向等） */
  settings: ReaderSettings
  /** 当前展示的全局/本地页码 Ref */
  currentPage: Ref<number>
  /** 当前展示的分屏分组索引 Ref（0-based） */
  currentGroupIndex: Ref<number>
  /** 分屏页码分组列表（如 [[1,2], [3,4]]） */
  pageGroups: ComputedRef<number[][]>
  /** 最后一组分屏索引 */
  lastGroupIndex: ComputedRef<number>
  /** 限制页码在当前章节范围内的钳制函数 */
  clampToScope: (page: number) => number
  /** 给定页码查询对应分组索引的计算函数 */
  groupIndexForPage: (page: number) => number
  /** 给定分组索引查询首页页码的计算函数 */
  groupFirstPage: (groupIndex: number) => number
  /** 唤醒阅读器悬浮顶栏与 HUD 的回调 */
  showChromeTemporarily: () => void
  /** 重置自动翻页倒计时的回调 */
  resetAutoTurnCountdown: () => void
  /** 漫画数据源 Provider 名称（如 'jm' / 'local'） */
  source: ComputedRef<string>
  /** 漫画唯一 ID */
  sourceId: ComputedRef<string>
  /** 下一话元数据（无下一话则为 null） */
  nextChapter: ComputedRef<Chapter | null>
  /** 上一话元数据（无上一话则为 null） */
  prevChapter: ComputedRef<Chapter | null>
  /** 当前锁定的章节 ID（无则为整本全局） */
  scopeId: Ref<string | null>
  /** 路由实例 */
  router: Router
  /** 按全局页号索引的画页元数据（用于对齐带扩展名的 pageFileUrl，避免预取与主图双缓存键） */
  pageRecords?: ComputedRef<Map<number, PageRecord>>
  /** 自定义重装页缓存穿透版本（附带至 ?v=） */
  pageCacheVersion?: ComputedRef<string | undefined>
}

const CHAPTER_SWITCH_MUTEX_MS = 280
const CHAPTER_SETTLE_LOCK_MS = 480
const PROGRAMMATIC_SCROLL_DEFAULT_MS = 320
const PROGRAMMATIC_SCROLL_SMOOTH_MS = 400
const MOMENTUM_FREEZE_FALLBACK_MS = 120
export const CONTINUOUS_READING_LINE_RATIO = 0.4
const RTL_SCROLL_EDGE_TOLERANCE_PX = 24
const PILL_HIDE_DELAY_MS = 1500
const MAX_SMOOTH_JUMP_GROUPS = 5
const WHEEL_LINE_STEP_PX = 16
const WHEEL_PAGE_STEP_PX = 100
const WHEEL_ACCUMULATION_WINDOW_MS = 150
const ADJACENT_PAGE_PREFETCH_DEBOUNCE_MS = 150
const CHAPTER_LANDING_TOLERANCE_PX = 8
const HIGH_PREDECODE_DPR = 2.5
const MAX_PREDECODE_DESKTOP = 8
const MAX_PREDECODE_CONSTRAINED = 4
const MAX_CONCURRENT_DECODES = 2

/**
 * 判定连续模式下画页容器是否与当前自适应阅读线相交。
 * 当画页高度充足时保持 40% 视口阅读线；矮画幅/拆帧画卷取画页自身高度中线（50%），杜绝穿透反向跳跃。
 */
function isSpreadIntersecting(
  spread: HTMLElement,
  position: number,
  viewportHeight: number,
): { intersects: boolean; readLine: number; top: number; height: number } {
  const top = spread.offsetTop
  const height = spread.offsetHeight
  const bottom = top + height
  const threshold = Math.min(viewportHeight * CONTINUOUS_READING_LINE_RATIO, height * 0.5)
  const readLine = position + threshold
  return {
    intersects: readLine >= top && readLine <= bottom,
    readLine,
    top,
    height,
  }
}

/**
 * 局部邻域探测 + 二分查找收敛：定位当前视口最临近的分屏分组索引。
 * 彻底消除 querySelectorAll 全表扫描与 900+ 节点 offsetTop 强制同步重排 (PITFALLS #86)。
 */
function resolveNearestGroupIndex(
  el: HTMLElement,
  getSpread: (container: HTMLElement, idx: number) => HTMLElement | null,
  position: number,
  max: number,
  viewportSize: number,
  horizontal: boolean,
  currentIdx: number,
  lastIdx: number,
  isContinuous: boolean,
  rtl = false,
): number {
  if (isContinuous) {
    // 1. 局部邻域极速探测（针对平滑连续滚动，99% 命中当前页或前后 2 页，仅需 1~3 次 O(1) Map 命中）
    const probeCandidates = [
      currentIdx,
      currentIdx + 1,
      currentIdx - 1,
      currentIdx + 2,
      currentIdx - 2,
    ]
    for (const idx of probeCandidates) {
      if (idx < 0 || idx > lastIdx) continue
      const spread = getSpread(el, idx)
      if (!spread) continue
      if (isSpreadIntersecting(spread, position, viewportSize).intersects) {
        return idx
      }
    }

    // 2. 大跨度跳转（拖拽滚动条滑块）：先以滚动百分比插值估算基准
    if (max > 0) {
      const ratio = rtl ? 1 - position / max : position / max
      const estimated = clamp(Math.round(ratio * lastIdx), 0, lastIdx)
      const estimatedCandidates = [
        estimated,
        estimated - 1,
        estimated + 1,
        estimated - 2,
        estimated + 2,
      ]
      for (const idx of estimatedCandidates) {
        if (idx < 0 || idx > lastIdx) continue
        const spread = getSpread(el, idx)
        if (!spread) continue
        if (isSpreadIntersecting(spread, position, viewportSize).intersects) {
          return idx
        }
      }
    }

    // 3. 二分查找终极收敛（千页规模下最多仅探测 log2(N) ≈ 10 次，绝无全量 O(N) 重排）
    return binarySearchNearestIndex(lastIdx + 1, currentIdx, (mid) => {
      const spread = getSpread(el, mid)
      if (!spread) return null
      const { intersects, readLine, top, height } = isSpreadIntersecting(
        spread,
        position,
        viewportSize,
      )
      return { intersects, start: top, size: height, target: readLine }
    })
  }

  // 翻页模式（竖向翻页 / 横向翻页）：最临近单屏吸附
  const probeCandidates = [
    currentIdx,
    currentIdx + 1,
    currentIdx - 1,
    currentIdx + 2,
    currentIdx - 2,
  ]
  let bestDist = Number.POSITIVE_INFINITY
  let bestIdx = currentIdx

  for (const idx of probeCandidates) {
    if (idx < 0 || idx > lastIdx) continue
    const spread = getSpread(el, idx)
    if (!spread) continue
    const spreadPos = horizontal ? spread.offsetLeft : spread.offsetTop
    const dist = Math.abs(spreadPos - position)
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = idx
    }
  }

  // 大跨度跳转（拖动滚动条或大幅滑跃）兜底：偏移越出半屏时根据位置估算
  if (bestDist > viewportSize * 0.5 && max > 0) {
    const ratio = rtl ? 1 - position / max : position / max
    const estimated = clamp(Math.round(ratio * lastIdx), 0, lastIdx)
    const estimatedCandidates = [estimated, estimated - 1, estimated + 1]
    for (const idx of estimatedCandidates) {
      if (idx < 0 || idx > lastIdx) continue
      const spread = getSpread(el, idx)
      if (!spread) continue
      const spreadPos = horizontal ? spread.offsetLeft : spread.offsetTop
      const dist = Math.abs(spreadPos - position)
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = idx
      }
    }
  }

  return bestIdx
}

/**
 * 阅读器导航与视口定位 Hook
 * @param options 配置依赖
 */
export function useReaderNavigation(options: UseReaderNavigationOptions) {
  const {
    scrollEl,
    settings,
    currentPage,
    currentGroupIndex,
    pageGroups,
    lastGroupIndex,
    clampToScope,
    groupIndexForPage,
    groupFirstPage,
    showChromeTemporarily,
    resetAutoTurnCountdown,
    source,
    sourceId,
    nextChapter,
    prevChapter,
    scopeId,
    router,
    pageRecords,
    pageCacheVersion,
  } = options

  /** O(1) 分屏节点缓存（消除滚动热路径每帧 querySelector DOM 扫描，并在节点失效时自愈） */
  const spreadElCache = new Map<number, HTMLElement>()

  function getSpreadElement(el: HTMLElement, groupIndex: number): HTMLElement | null {
    const expected = String(groupIndex)
    const cached = spreadElCache.get(groupIndex)
    if (cached && cached.dataset.groupIndex === expected && el.contains(cached)) {
      return cached
    }
    const children = el.children
    // O(1) 直接索引探测：覆盖常规 LTR 正序与横向 RTL 倒序（含首尾 EndCard 偏移），缓存未命中时避免 O(N) querySelector 扫描
    const direct = children[groupIndex] as HTMLElement | undefined
    if (direct?.dataset?.groupIndex === expected) {
      spreadElCache.set(groupIndex, direct)
      return direct
    }
    const mirroredIndex = children.length - 1 - groupIndex
    if (mirroredIndex >= 0 && mirroredIndex !== groupIndex) {
      const mirrored = children[mirroredIndex] as HTMLElement | undefined
      if (mirrored?.dataset?.groupIndex === expected) {
        spreadElCache.set(groupIndex, mirrored)
        return mirrored
      }
    }
    const found = el.querySelector<HTMLElement>(`[data-group-index="${groupIndex}"]`)
    if (found) {
      spreadElCache.set(groupIndex, found)
    } else {
      spreadElCache.delete(groupIndex)
    }
    return found
  }

  watch(
    [
      scrollEl,
      scopeId,
      source,
      sourceId,
      pageGroups,
      () => settings.mode,
      () => settings.direction,
    ],
    () => {
      spreadElCache.clear()
    },
  )

  /** 归一化滚动进度（0.0 ~ 1.0），在 RTL 模式下自动取反以贴合阅读习惯 */
  const progressValue = ref(0)

  function syncProgressValue(
    el: HTMLElement | null = scrollEl.value,
    preReadPos?: number,
    preReadMax?: number,
  ) {
    if (!el) return
    const horizontal = settings.mode === 'horizontal'
    const rtl = horizontal && settings.direction === 'rtl'
    const position = preReadPos ?? (horizontal ? el.scrollLeft : el.scrollTop)
    const max =
      preReadMax ??
      (horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight)
    if (max <= 0) {
      progressValue.value = 1
      return
    }
    const rawProgress = clamp(position / max, 0, 1)
    progressValue.value = rtl ? 1 - rawProgress : rawProgress
  }

  /** 条漫无缝模式下右下角浮动页标活跃状态（滚动时感应唤醒，静止 1.5 秒后淡出） */
  const pillActive = ref(false)
  const { start: startPillHide, stop: stopPillHide } = useTimeoutFn(
    () => {
      pillActive.value = false
    },
    PILL_HIDE_DELAY_MS,
    { immediate: false },
  )

  function triggerPill() {
    pillActive.value = true
    stopPillHide()
    startPillHide()
  }

  /**
   * 标记是否正处于跨章节切换过渡中（防抖互斥锁）。
   * 在此期间拦截连击、长按快捷键以及重入调用，彻底根除高频切话并发竞态。
   */
  const isSwitchingChapter = ref(false)
  const { start: startSwitchRelease, stop: stopSwitchRelease } = useTimeoutFn(
    () => {
      isSwitchingChapter.value = false
    },
    CHAPTER_SWITCH_MUTEX_MS,
    { immediate: false },
  )

  /**
   * 标记是否处于切话落地稳定窗口（与 CHAPTER_SETTLE_LOCK_MS 程序化锁定对齐），
   * 在此期间阻止残留触控/滚轮交互提前解除滚动静默锁。
   */
  const isChapterSettling = ref(false)
  const { start: startChapterSettle, stop: stopChapterSettle } = useTimeoutFn(
    () => {
      isChapterSettling.value = false
    },
    CHAPTER_SETTLE_LOCK_MS,
    { immediate: false },
  )

  /**
   * 标记是否处于程序化跳转（如点击翻页、外部直达、滑块跳转）的滑行期。
   * 在此期间阻止 handleScroll 被动探测中间态并反向抢占当前页码，根除页码跳动抖动死锁。
   */
  const isProgrammaticScrolling = ref(false)
  const programmaticDuration = ref(PROGRAMMATIC_SCROLL_DEFAULT_MS)
  let programmaticUnlockAt = 0
  let scrollEndAbortController: AbortController | null = null

  function clearScrollEndListener() {
    if (scrollEndAbortController) {
      scrollEndAbortController.abort()
      scrollEndAbortController = null
    }
  }

  const { start: startProgrammaticUnlock, stop: stopProgrammaticUnlock } = useTimeoutFn(
    () => {
      clearScrollEndListener()
      isProgrammaticScrolling.value = false
      programmaticUnlockAt = 0
    },
    programmaticDuration,
    { immediate: false },
  )

  function lockProgrammaticScroll(durationMs = PROGRAMMATIC_SCROLL_DEFAULT_MS) {
    clearScrollEndListener()
    const now = performance.now()
    const nextUnlockAt = now + durationMs
    if (isProgrammaticScrolling.value && nextUnlockAt <= programmaticUnlockAt) {
      return
    }
    programmaticUnlockAt = nextUnlockAt
    isProgrammaticScrolling.value = true
    stopProgrammaticUnlock()
    programmaticDuration.value = durationMs
    startProgrammaticUnlock()
  }

  function unlockProgrammaticScroll() {
    clearScrollEndListener()
    if (isSwitchingChapter.value || isChapterSettling.value) return
    isProgrammaticScrolling.value = false
    programmaticUnlockAt = 0
    stopProgrammaticUnlock()
  }

  function scrollContainerToGroup(
    el: HTMLElement,
    groupIndex: number,
    behavior: ScrollBehavior,
  ): boolean {
    const target = getSpreadElement(el, groupIndex)
    if (!target) {
      if (groupIndex === 0) {
        el.scrollTo({ left: 0, top: 0, behavior })
      }
      return false
    }
    if (settings.mode === 'horizontal') {
      el.scrollTo({ left: target.offsetLeft, top: 0, behavior })
    } else {
      el.scrollTo({ left: 0, top: groupIndex === 0 ? 0 : target.offsetTop, behavior })
    }
    return true
  }

  /**
   * 将阅读器滚动视口物理定位到指定的分屏容器
   * @param groupIndex 目标分屏索引
   * @param behavior 滚动动画行为（'smooth' | 'auto' | 'instant'）
   * @param fromGroupIndex 起始分屏索引（可选，用于在状态更新前精确判定跨度）
   */
  function scrollToGroup(
    groupIndex: number,
    behavior: ScrollBehavior = 'smooth',
    fromGroupIndex?: number,
  ) {
    const el = scrollEl.value
    if (!el) return
    const target = getSpreadElement(el, groupIndex)

    // 跨度判定：当跳转跨度超过 5 个分屏分组时（如外部直达、Home/End、跳章），退化为瞬时跳转，
    // 避免几十万像素漫长平滑滚动导致浏览器合成器压力以及中途 320ms 静音锁提前超时
    const baseIndex = fromGroupIndex ?? currentGroupIndex.value
    const groupDiff = Math.abs(groupIndex - baseIndex)
    const effectiveBehavior: ScrollBehavior =
      groupDiff > MAX_SMOOTH_JUMP_GROUPS && behavior === 'smooth' ? 'instant' : behavior

    if (!target) {
      lockProgrammaticScroll(CHAPTER_SETTLE_LOCK_MS)
      scrollContainerToGroup(el, groupIndex, effectiveBehavior)
      return
    }

    lockProgrammaticScroll(
      effectiveBehavior === 'instant' || effectiveBehavior === 'auto'
        ? CHAPTER_SETTLE_LOCK_MS
        : PROGRAMMATIC_SCROLL_SMOOTH_MS,
    )

    // 仅在 smooth 动画时监听 scrollend（Chrome 114+ / Safari 26.2+ 原生支持），
    // 通过 AbortSignal 绑定生命周期，即使容器节点变更或卸载也不泄漏监听器；
    // instant/auto 会瞬发并提前泄露解除锁，导致注水视窗漂移
    if (effectiveBehavior === 'smooth') {
      clearScrollEndListener()
      scrollEndAbortController = new AbortController()
      el.addEventListener('scrollend', unlockProgrammaticScroll, {
        once: true,
        signal: scrollEndAbortController.signal,
      })
    }

    // Read→Write 合批：在 el.scrollTo 写入前统一读取目标偏移与最大可滚动距离，消除瞬时跳转后的写后读 ForcedReflow；
    // 纵向回到首页（groupIndex === 0 且非单屏）时跳过 scrollHeight 读取，避免在刚注水的脏布局上触发同步重排
    const horizontal = settings.mode === 'horizontal'
    const targetPos = horizontal ? target.offsetLeft : groupIndex === 0 ? 0 : target.offsetTop
    const skipInstantMaxRead =
      effectiveBehavior === 'instant' && !horizontal && groupIndex === 0 && lastGroupIndex.value > 0
    const preReadMax =
      effectiveBehavior === 'instant' && !skipInstantMaxRead
        ? horizontal
          ? el.scrollWidth - el.clientWidth
          : el.scrollHeight - el.clientHeight
        : 0

    if (horizontal) {
      el.scrollTo({ left: targetPos, top: 0, behavior: effectiveBehavior })
    } else {
      el.scrollTo({ left: 0, top: targetPos, behavior: effectiveBehavior })
    }
    if (effectiveBehavior === 'instant') {
      if (skipInstantMaxRead) {
        progressValue.value = 0
      } else {
        syncProgressValue(el, targetPos, preReadMax)
      }
    }
  }

  /**
   * 业务级翻到指定分组（更新响应式状态 + 触发物理滚动 + 重置计时器）
   * @param groupIndex 目标分屏索引
   * @param behavior 滚动行为
   */
  function goToGroup(groupIndex: number, behavior: ScrollBehavior = 'smooth') {
    const clamped = clamp(groupIndex, 0, Math.max(0, lastGroupIndex.value))
    const oldGroup = currentGroupIndex.value
    currentGroupIndex.value = clamped
    currentPage.value = groupFirstPage(clamped)
    scrollToGroup(clamped, behavior, oldGroup)
    if (behavior === 'instant' || behavior === 'auto') {
      void nextTick(() => {
        recalibrateTargetOffset(clamped)
      })
    }
    // 离散翻页（点击/键盘/滚轮翻页）零延迟立即启动邻域预解码，消除 150ms 起步空白
    preloadAround.cancel?.()
    runPreloadAround(currentPage.value)
    showChromeTemporarily()
    resetAutoTurnCountdown()
  }

  /**
   * 业务级翻到指定页码（钳制作用域 + 查找对应分组 + 滚动）
   * @param page 目标全局页码
   * @param behavior 滚动行为
   */
  function goToPage(page: number, behavior: ScrollBehavior = 'smooth') {
    const clampedPage = clampToScope(page)
    const groupIndex = groupIndexForPage(clampedPage)
    const oldGroup = currentGroupIndex.value
    currentPage.value = clampedPage
    currentGroupIndex.value = groupIndex
    scrollToGroup(groupIndex, behavior, oldGroup)
    if (behavior === 'instant' || behavior === 'auto') {
      void nextTick(() => {
        recalibrateTargetOffset(groupIndex)
      })
    }
    showChromeTemporarily()
    resetAutoTurnCountdown()
  }

  /** 翻到上一屏（在离散翻页首屏或连续模式贴顶时自动跨回上一话） */
  function prevGroup(behavior: ScrollBehavior = 'smooth') {
    if (currentGroupIndex.value <= 0) {
      if (prevChapter.value) {
        const el = scrollEl.value
        if (settings.mode !== 'vertical-continuous' || !el || isAtScrollTop(el)) {
          goPrevChapter()
          return
        }
      }
      goToGroup(0, behavior)
      return
    }
    goToGroup(currentGroupIndex.value - 1, behavior)
  }

  /** 翻到下一屏（在离散翻页末屏或连续模式贴底时自动切入下一话） */
  function nextGroup(behavior: ScrollBehavior = 'smooth') {
    if (currentGroupIndex.value >= lastGroupIndex.value) {
      if (nextChapter.value) {
        const el = scrollEl.value
        if (settings.mode !== 'vertical-continuous' || !el || isAtScrollBottom(el)) {
          goNextChapter()
          return
        }
        el.scrollTo({ left: 0, top: el.scrollHeight, behavior })
      }
      return
    }
    goToGroup(currentGroupIndex.value + 1, behavior)
  }

  let scrollRafId: number | null = null
  let scrollEndRafId: number | null = null
  let wheelCooldown = false
  let wheelCooldownTimer: ReturnType<typeof setTimeout> | null = null
  let accumulatedWheelDelta = 0
  let wheelResetTimer: ReturnType<typeof setTimeout> | null = null
  let recalibrateRafId: number | null = null

  const WHEEL_THRESHOLD = 40
  const WHEEL_COOLDOWN_MS = 220

  const {
    resetOverscroll,
    resetBoundaryTrackers,
    recordScrollEdges,
    handleVerticalWheel,
    onViewportTouchStart,
    onViewportTouchEnd,
  } = useReaderBoundaryOverscroll({
    scrollEl,
    settings,
    nextChapter,
    prevChapter,
    isSwitchingChapter,
    goNextChapter,
    goPrevChapter,
  })

  let momentumFreezeRafId: number | null = null
  let momentumFreezeTimer: ReturnType<typeof setTimeout> | null = null
  let frozenEl: HTMLElement | null = null
  let prevOverflow = ''
  let prevScrollSnapType = ''

  function cleanupMomentumFreeze() {
    if (momentumFreezeRafId !== null) {
      cancelAnimationFrame(momentumFreezeRafId)
      momentumFreezeRafId = null
    }
    if (momentumFreezeTimer !== null) {
      clearTimeout(momentumFreezeTimer)
      momentumFreezeTimer = null
    }
    if (frozenEl) {
      frozenEl.style.overflow = prevOverflow
      frozenEl.style.scrollSnapType = prevScrollSnapType
      frozenEl = null
      prevOverflow = ''
      prevScrollSnapType = ''
    }
  }

  function applyInstantResnap() {
    cleanupMomentumFreeze()
    const el = scrollEl.value
    if (el) {
      scrollContainerToGroup(el, currentGroupIndex.value, 'instant')
    }
  }

  /**
   * 切话时短暂冻结容器滚动能力两帧（并设 120ms 超时兜底防止后台标签页 rAF 挂起锁死），
   * 强制 iOS WebKit 中止原生惯性滑行与橡皮筋回弹动画，待新章节 DOM 挂载后恢复滚动并精准落位。
   */
  function cancelScrollMomentumAndResnap() {
    const el = scrollEl.value
    if (!el) return
    cleanupMomentumFreeze()
    frozenEl = el
    prevOverflow = el.style.overflow
    prevScrollSnapType = el.style.scrollSnapType
    el.style.overflow = 'hidden'
    el.style.scrollSnapType = 'none'

    momentumFreezeTimer = setTimeout(applyInstantResnap, MOMENTUM_FREEZE_FALLBACK_MS)

    momentumFreezeRafId = requestAnimationFrame(() => {
      momentumFreezeRafId = requestAnimationFrame(() => {
        momentumFreezeRafId = null
        applyInstantResnap()
      })
    })
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      clearScrollEndListener()
      stopSwitchRelease()
      stopChapterSettle()
      cleanupMomentumFreeze()
      resetOverscroll()
      spreadElCache.clear()
      clearPredecodePool()
      if (scrollRafId !== null) {
        cancelAnimationFrame(scrollRafId)
        scrollRafId = null
      }
      if (scrollEndRafId !== null) {
        cancelAnimationFrame(scrollEndRafId)
        scrollEndRafId = null
      }
      if (recalibrateRafId !== null) {
        cancelAnimationFrame(recalibrateRafId)
        recalibrateRafId = null
      }
      if (wheelCooldownTimer !== null) {
        clearTimeout(wheelCooldownTimer)
        wheelCooldownTimer = null
      }
      if (wheelResetTimer !== null) {
        clearTimeout(wheelResetTimer)
        wheelResetTimer = null
      }
      preloadAround.cancel?.()
      stopPillHide()
    })
  }

  /** 监听容器滚动事件（rAF 节流计算进度、探测最临近屏以更新当前页码） */
  function onScroll() {
    if (scrollEndRafId !== null) {
      cancelAnimationFrame(scrollEndRafId)
      scrollEndRafId = null
    }
    if (scrollRafId !== null) return
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null
      handleScroll()
    })
  }

  /**
   * 监听容器滚动静止事件（scrollend）：将 ARIA 进度同步推迟至下一干净 rAF 帧读取，
   * 避免在 Vue 注水 DOM 更新刚脏化布局后同步读取 scrollHeight 引发 ForcedReflow；同时触发邻域异步预解码。
   * 严禁在此解除 isProgrammaticScrolling / isChapterSettling 锁（PITFALLS #158）。
   */
  function onScrollEnd() {
    if (scrollEndRafId !== null) {
      cancelAnimationFrame(scrollEndRafId)
    }
    scrollEndRafId = requestAnimationFrame(() => {
      scrollEndRafId = null
      syncProgressValue()
    })
    if (!isSwitchingChapter.value && !isChapterSettling.value) {
      void preloadAround(currentPage.value)
    }
  }

  function handleScroll() {
    const el = scrollEl.value
    if (!el) return

    const horizontal = settings.mode === 'horizontal'
    const rtl = horizontal && settings.direction === 'rtl'
    const position = horizontal ? el.scrollLeft : el.scrollTop
    const viewportSize = horizontal ? el.clientWidth : el.clientHeight
    const scrollExtent = horizontal ? el.scrollWidth : el.scrollHeight
    const max = scrollExtent - viewportSize

    if (!horizontal) {
      recordScrollEdges(el, position, scrollExtent, viewportSize)
    }

    // 处于程序化跳转平滑滑行期或跨话切换过渡期：禁止被动探测反向抢占当前页码
    if (isProgrammaticScrolling.value || isSwitchingChapter.value) {
      return
    }

    let nearest = currentGroupIndex.value
    const lastIdx = Math.max(0, lastGroupIndex.value)

    // 1. 绝对边界钳制：若已抵达物理底端/顶端安全区，确定性夹紧至首末分屏
    let isAtBoundary = false
    if (rtl) {
      if (position <= RTL_SCROLL_EDGE_TOLERANCE_PX) {
        nearest = lastIdx
        isAtBoundary = true
      } else if (max > 0 && position >= max - RTL_SCROLL_EDGE_TOLERANCE_PX) {
        nearest = 0
        isAtBoundary = true
      }
    } else {
      if (max > 0 && position >= max - SCROLL_END_TOLERANCE_PX) {
        nearest = lastIdx
        isAtBoundary = true
      } else if (position <= SCROLL_START_TOLERANCE_PX) {
        nearest = 0
        isAtBoundary = true
      }
    }

    // 2. 非极端边界时：局部邻域探测 + 二分查找收敛（彻底消灭 900+ 节点每帧 O(N) 重排循环，PITFALLS #86）
    if (!isAtBoundary && lastIdx > 0) {
      nearest = resolveNearestGroupIndex(
        el,
        getSpreadElement,
        position,
        max,
        viewportSize,
        horizontal,
        currentGroupIndex.value,
        lastIdx,
        settings.mode === 'vertical-continuous',
        rtl,
      )
    }

    if (Number.isFinite(nearest) && nearest !== currentGroupIndex.value) {
      currentGroupIndex.value = nearest
      currentPage.value = groupFirstPage(nearest)
      // 视觉进度条由原生 CSS scroll-timeline（Chrome 115+ / Safari 26+）在合成线程驱动；
      // JS 仅在切屏与 scrollend 时同步 ARIA progressValue，消除 60Hz 响应式写入
      syncProgressValue(el, position, max)
    }

    if (!settings.autoTurn && settings.mode !== 'vertical-continuous') {
      showChromeTemporarily()
    }
    if (settings.mode === 'vertical-continuous' && settings.seamless) {
      triggerPill()
    }
    if (settings.mode !== 'vertical-continuous') {
      resetAutoTurnCountdown()
    }
  }

  /**
   * 纵向排版触底/贴顶继续滚动自动换话，以及横向排版滚轮离散分屏步进。
   * 对触控板水平滑动及页面缩放手势放行原生行为。
   *
   * @param event 滚轮事件对象
   */
  function onWheel(event: WheelEvent) {
    if (isSwitchingChapter.value) return
    unlockProgrammaticScroll()
    const el = scrollEl.value
    if (!el) return

    // 触控板水平手势或倾斜滚轮放行原生滚动
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return

    // 放行浏览器原生页面缩放手势（Ctrl/Cmd + 滚轮 或 触控板双指捏合）
    if (event.ctrlKey || event.metaKey) return

    const factor =
      event.deltaMode === 1 ? WHEEL_LINE_STEP_PX : event.deltaMode === 2 ? WHEEL_PAGE_STEP_PX : 1
    const normalizedDeltaY = event.deltaY * factor

    if (settings.mode !== 'horizontal') {
      handleVerticalWheel(event, el, normalizedDeltaY)
      return
    }

    event.preventDefault()

    if (wheelResetTimer !== null) {
      clearTimeout(wheelResetTimer)
      wheelResetTimer = null
    }

    if (wheelCooldown) return

    accumulatedWheelDelta += normalizedDeltaY

    if (Math.abs(accumulatedWheelDelta) >= WHEEL_THRESHOLD) {
      const isDown = accumulatedWheelDelta > 0
      accumulatedWheelDelta = 0
      wheelCooldown = true

      if (isDown) {
        nextGroup()
      } else {
        prevGroup()
      }

      wheelCooldownTimer = setTimeout(() => {
        wheelCooldown = false
        wheelCooldownTimer = null
      }, WHEEL_COOLDOWN_MS)
    } else {
      wheelResetTimer = setTimeout(() => {
        accumulatedWheelDelta = 0
        wheelResetTimer = null
      }, WHEEL_ACCUMULATION_WINDOW_MS)
    }
  }

  const { pixelRatio } = useDevicePixelRatio()
  const { effectiveType, saveData } = useNetwork()
  const isCompactViewport = useMediaQuery('(max-width: 680px)')

  /**
   * 有界 LRU 异步预解码池：
   * - 桌面端上限 8 张，移动端/高 DPR 设备上限 4 张，按最久未用淘汰释放解码位图内存；
   * - 以 `fetchPriority = 'low'` 发起预热，严禁抢占当前视口 LCP 带宽；
   * - 最大并发 2 个 `img.decode()`，漫画切换或作用域销毁时立即清空队列并递增代次。
   */
  const predecodePool = new Map<string, HTMLImageElement>()
  const decodeQueue: Array<{ url: string; image: HTMLImageElement; gen: number }> = []
  let activeDecodes = 0
  let predecodeGeneration = 0

  function getPredecodePoolLimit(): number {
    return isCompactViewport.value || pixelRatio.value >= HIGH_PREDECODE_DPR
      ? MAX_PREDECODE_CONSTRAINED
      : MAX_PREDECODE_DESKTOP
  }

  function releasePredecodeImage(image: HTMLImageElement) {
    image.onload = null
    image.onerror = null
    image.src = ''
  }

  function trimPredecodePool() {
    const limit = getPredecodePoolLimit()
    while (predecodePool.size > limit) {
      const oldest = predecodePool.entries().next().value
      if (!oldest) break
      const [oldestUrl, oldestImage] = oldest
      predecodePool.delete(oldestUrl)
      releasePredecodeImage(oldestImage)
    }
  }

  function clearPredecodePool() {
    predecodeGeneration += 1
    decodeQueue.length = 0
    activeDecodes = 0
    for (const image of predecodePool.values()) {
      releasePredecodeImage(image)
    }
    predecodePool.clear()
  }

  function pumpDecodeQueue() {
    while (activeDecodes < MAX_CONCURRENT_DECODES && decodeQueue.length > 0) {
      const item = decodeQueue.shift()!
      if (item.gen !== predecodeGeneration || predecodePool.get(item.url) !== item.image) {
        continue
      }
      activeDecodes += 1
      const { gen } = item
      let decodePromise: Promise<void>
      try {
        decodePromise = Promise.resolve(item.image.decode())
      } catch {
        decodePromise = Promise.reject(new Error('predecode failed'))
      }
      void decodePromise
        .catch(() => {})
        .finally(() => {
          if (gen === predecodeGeneration) {
            activeDecodes = Math.max(0, activeDecodes - 1)
            pumpDecodeQueue()
          }
        })
    }
  }

  function resolvePredecodeUrl(targetPage: number): string {
    const rec = pageRecords?.value.get(targetPage)
    return pageFileUrl(source.value, sourceId.value, targetPage, {
      ext: rec?.ext,
      v: pageCacheVersion?.value,
    })
  }

  function enqueuePredecode(targetPage: number) {
    const url = resolvePredecodeUrl(targetPage)
    const existing = predecodePool.get(url)
    if (existing) {
      // 命中 LRU：刷新至末尾
      predecodePool.delete(url)
      predecodePool.set(url, existing)
      return
    }
    const gen = predecodeGeneration
    const image = new Image()
    image.decoding = 'async'
    image.fetchPriority = 'low'

    let decodeQueued = false
    const queueDecode = () => {
      if (decodeQueued) return
      decodeQueued = true
      image.onload = null
      image.onerror = null
      if (gen !== predecodeGeneration || predecodePool.get(url) !== image) {
        return
      }
      decodeQueue.push({ url, image, gen })
      pumpDecodeQueue()
    }

    // 下载与解码解耦：慢速未缓存网络下载期间不占用 MAX_CONCURRENT_DECODES 解码槽，待 load/complete 就绪后再排队解码
    image.onload = queueDecode
    image.onerror = () => {
      image.onload = null
      image.onerror = null
      if (gen === predecodeGeneration && predecodePool.get(url) === image) {
        predecodePool.delete(url)
      }
    }

    predecodePool.set(url, image)
    trimPredecodePool()
    if (predecodePool.get(url) !== image) {
      return
    }

    image.src = url
    if (image.complete && image.naturalWidth > 0) {
      queueDecode()
    }
  }

  function runPreloadAround(page: number) {
    if (typeof Image === 'undefined') return
    const groupIndex = groupIndexForPage(page)
    const lastIdx = pageGroups.value.length - 1
    const prioritizedPages: number[] = []
    const currentGroup = pageGroups.value[groupIndex] ?? []
    const isSinglePageView = currentGroup.length <= 1
    const isReducedData =
      saveData.value || effectiveType.value === '2g' || effectiveType.value === '3g'

    // 1. 前向下一屏优先抢占首个 decode 槽位并留在移动端 LRU=4 窗口内；
    // 单页桌面宽带下再向前多预热 +2 屏，实现连翻零解码等待
    if (groupIndex + 1 <= lastIdx) {
      prioritizedPages.push(...(pageGroups.value[groupIndex + 1] ?? []))
    }
    if (isSinglePageView && !isReducedData && groupIndex + 2 <= lastIdx) {
      prioritizedPages.push(...(pageGroups.value[groupIndex + 2] ?? []))
    }

    // 2. 抵达当前话倒数 2 屏以内且存在下一话时，静默预热下一话首屏画页
    if (nextChapter.value && lastIdx >= 0 && groupIndex >= lastIdx - 1) {
      const nextStart = nextChapter.value.start
      const nextCount = nextChapter.value.page_count
      const warmupPages = [nextStart, nextStart + 1].filter((p) => p < nextStart + nextCount)
      prioritizedPages.push(...warmupPages)
    }

    // 3. 后向上一屏次之，且单轮不超过 LRU 容量上限，避免把刚入队的前向页挤出
    if (groupIndex - 1 >= 0) {
      prioritizedPages.push(...(pageGroups.value[groupIndex - 1] ?? []))
    }

    const candidates = [...new Set(prioritizedPages)].slice(0, getPredecodePoolLimit())
    for (const targetPage of candidates) {
      enqueuePredecode(targetPage)
    }
    // 按优先级逆序刷新 LRU 位序：前向画页既最先抢占 decodeQueue 槽位，又处于 Map 末尾最后被淘汰
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const url = resolvePredecodeUrl(candidates[i]!)
      const img = predecodePool.get(url)
      if (img) {
        predecodePool.delete(url)
        predecodePool.set(url, img)
      }
    }
  }

  /** 预加载并后台预解码当前页前后相邻分组的图片资源（连续滚动防抖 150ms，有界 LRU + 并发 ≤2，前向优先） */
  const preloadAround = useDebounceFn((page: number) => {
    runPreloadAround(page)
  }, ADJACENT_PAGE_PREFETCH_DEBOUNCE_MS)

  watch(
    [source, sourceId, () => pageCacheVersion?.value],
    () => {
      preloadAround.cancel?.()
      clearPredecodePool()
    },
    { flush: 'sync' },
  )

  // 切话时仅取消上一话尚未触发的防抖预加载定时器，保留刚预热解码的下一话画页位图池
  if (scopeId) {
    watch(
      scopeId,
      () => {
        preloadAround.cancel?.()
      },
      { flush: 'sync' },
    )
  }

  /** 切换章节作用域、对齐当前页码并替换当前路由 URL 查询参数 */
  function setScope(id: string, page: number) {
    resetBoundaryTrackers()
    isSwitchingChapter.value = true
    startSwitchRelease()
    isChapterSettling.value = true
    startChapterSettle()
    lockProgrammaticScroll(CHAPTER_SETTLE_LOCK_MS)
    scopeId.value = id
    goToPage(page, 'instant')
    cancelScrollMomentumAndResnap()
    const target = `/comic/${source.value}/${sourceId.value}/read/${page}?chapter=${encodeURIComponent(id)}`
    void router.replace(target)
  }

  /** 跳转至下一话首页 */
  function goNextChapter() {
    if (isSwitchingChapter.value) return
    const c = nextChapter.value
    if (!c) return
    setScope(c.id, c.start)
  }

  /** 跳转至上一话末页 */
  function goPrevChapter() {
    if (isSwitchingChapter.value) return
    const c = prevChapter.value
    if (!c) return
    const targetPage = c.start + c.page_count - 1
    setScope(c.id, targetPage)
  }

  /**
   * 纵向连续模式下在图片异步加载撑高后，微调视口位置以消除排版位移。
   * 采用 requestAnimationFrame 合批，杜绝多张图片在同一帧并发完成时引发的强制同步重排（Forced Reflow）。
   * @param groupIndex 目标分屏索引
   */
  function recalibrateTargetOffset(groupIndex: number) {
    const el = scrollEl.value
    if (!el || settings.mode !== 'vertical-continuous') return
    if (groupIndex !== currentGroupIndex.value) return

    if (recalibrateRafId !== null) {
      cancelAnimationFrame(recalibrateRafId)
      recalibrateRafId = null
    }

    recalibrateRafId = requestAnimationFrame(() => {
      recalibrateRafId = null
      const currentEl = scrollEl.value
      if (!currentEl || settings.mode !== 'vertical-continuous') return
      if (groupIndex !== currentGroupIndex.value) return
      const target = getSpreadElement(currentEl, groupIndex)
      if (!target) return
      const targetTop = groupIndex === 0 ? 0 : target.offsetTop
      if (Math.abs(currentEl.scrollTop - targetTop) > CHAPTER_LANDING_TOLERANCE_PX) {
        lockProgrammaticScroll(PROGRAMMATIC_SCROLL_DEFAULT_MS)
        scrollContainerToGroup(currentEl, groupIndex, 'instant')
      }
    })
  }

  /**
   * 离散翻页模式自动切换推进逻辑：推进至下一分屏分组（末屏且有下一话时自动切入下一话）
   */
  function advanceAutoTurn(reduced = false) {
    if (settings.mode === 'vertical-continuous') return
    if (currentGroupIndex.value >= lastGroupIndex.value) {
      if (nextChapter.value) {
        goNextChapter()
      }
      return
    }
    const nextIndex = Math.min(currentGroupIndex.value + 1, lastGroupIndex.value)
    currentGroupIndex.value = nextIndex
    currentPage.value = groupFirstPage(nextIndex)
    const behavior: ScrollBehavior = reduced ? 'instant' : 'smooth'
    scrollToGroup(nextIndex, behavior)
  }

  return {
    progressValue,
    pillActive,
    isSwitchingChapter,
    isChapterSettling,
    scrollToGroup,
    recalibrateTargetOffset,
    goToGroup,
    goToPage,
    prevGroup,
    nextGroup,
    advanceAutoTurn,
    onScroll,
    onScrollEnd,
    onWheel,
    onViewportTouchStart,
    onViewportTouchEnd,
    preloadAround,
    setScope,
    goNextChapter,
    goPrevChapter,
    lockProgrammaticScroll,
    unlockProgrammaticScroll,
    isProgrammaticScrolling,
  }
}
