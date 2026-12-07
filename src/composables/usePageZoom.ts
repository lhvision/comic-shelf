/**
 * @file usePageZoom.ts
 * @description 阅读器画页双击放大、防脱轨边界平移与视图还原状态机。
 *
 * 领域概念（GLOSSARY.md / ADR 0038）：
 * - 画页放大（Page Zoom）：双击画页以点击坐标为中心 2.5 倍平滑放大，并允许拖拽平移浏览细节。
 * - 动静分相栅格化（Render Scale Separation）：画页放大态提升单页物理渲染像素尺寸以实现 1:1 原画清晰度，平移全程由 GPU 硬件加速接管。
 * - 还原视图（Reset Zoom）：放大状态下将画页复原至 1:1 原始排版尺标并即刻释放高分辨率图层。
 *
 * 核心契约：
 * 1. 双击/双触目标点智能对焦（基于点击位置瞬时偏置计算）；
 * 2. 动静分相栅格化（Render Scale Separation）：通过单页沙箱将渲染尺寸扩展至 2.5x，彻底消除 GPU 纹理拉伸模糊；
 * 3. 防脱轨平移约束（Edge Clamping）：平移位移严格受限于画面有效范围，杜绝拖出视口露底；
 * 4. 放大态独占手势，隔离整书切页与滚动，避免阅读微小文字时发生误触；
 * 5. 支持悬浮还原胶囊按钮、再次双击、Escape 键或切页时自动还原。
 */

import { computed, ref, shallowRef, type CSSProperties, type Ref } from 'vue'
import { tryOnScopeDispose, useEventListener } from '@vueuse/core'
import { clamp, toFiniteNumber } from '@/utils/math'

const DEFAULT_ZOOM_SCALE = 2.5
const FALLBACK_FRAME_WIDTH_PX = 400
const FALLBACK_FRAME_HEIGHT_PX = 600
const INSTANT_PAN_RESET_MS = 120
const ZOOM_TOGGLE_COOLDOWN_MS = 450
const DRAG_START_DISTANCE_PX = 6
const TAP_MAX_MOVEMENT_PX = 12
const DOUBLE_TAP_MIN_INTERVAL_MS = 40
const DOUBLE_TAP_MAX_INTERVAL_MS = 320
const DOUBLE_TAP_MAX_DISTANCE_PX = 28

export interface PageFrameDimensions {
  w: number
  h: number
}

/**
 * 放大视口在源图坐标系下的归一化可见裁剪矩形（值域均钳位在 `[0, 1]`）。
 * - `sx` / `sy`：可见区域左上角相对原图的归一化起点；
 * - `sw` / `sh`：可见区域占原图宽高的归一化比例（保证 `sx + sw <= 1`、`sy + sh <= 1`）。
 */
export interface ZoomSrcRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

/**
 * 画页放大平移落定后的视口快照（由 `usePageZoom` 在放大进入、指针拖拽结束或滚轮/键盘平移防抖落定时发布）。
 * 供画页清晰度增强（Track B1）与后续端侧 Tile 超分（Track C）统一消费，彻底避免 watch 高频拖拽坐标。
 */
export interface ZoomSettledViewport {
  /** 当前处于放大态的画页全局页码 */
  pageIndex: number
  /** 当前放大倍率（如 2.5） */
  scale: number
  /** 落定时的水平平移偏移量（CSS px） */
  panX: number
  /** 落定时的垂直平移偏移量（CSS px） */
  panY: number
  /** 归一化 `[0..1]` 源图可见裁剪矩形 */
  srcRect: ZoomSrcRect
  /** 当前可见阅读视口宽度（CSS px） */
  viewportWidth: number
  /** 当前可见阅读视口高度（CSS px） */
  viewportHeight: number
}

export interface UsePageZoomOptions {
  /** 放大倍率（默认 2.5x） */
  scale?: number
  /** 放大或还原状态变动时的回调通知（如通知外部压制跨话横幅） */
  onZoomChange?: (isZoomed: boolean) => void
}

export interface UsePageZoomReturn {
  /** 当前处于放大态的画页页号（无则为 null） */
  zoomedPage: Ref<number | null>
  /** 是否正处于放大状态 */
  isZoomed: Ref<boolean>
  /** 当前放大平移偏移量 */
  panOffset: Ref<{ x: number; y: number }>
  /** 是否正在执行指针拖拽平移 */
  isDragging: Ref<boolean>
  /** 放大倍率数值 */
  scale: number
  /** 最近一次落定的放大视口快照（退出放大时即刻清零为 null） */
  settledViewport: Readonly<Ref<ZoomSettledViewport | null>>
  /** 切换指定画页的放大/还原状态 */
  toggleZoom: (
    page: number,
    clickPos?: { clientX: number; clientY: number },
    frameEl?: HTMLElement | null,
  ) => void
  /** 还原画页至 1:1 原始比例 */
  resetZoom: () => void
  /** 获取指定画页的缩放与平移内联样式 */
  getPageZoomStyle: (page: number) => CSSProperties | undefined
  /** 微调平移放大的画页视口（用于键盘上下左右与滚轮滚动，支持瞬时无过渡平移） */
  panBy: (deltaX: number, deltaY: number, instant?: boolean) => void
  /** 最近一段时间内（默认 450ms）是否刚刚切换过缩放，用于屏蔽连带的原生 click 事件 */
  wasRecentlyToggled: (threshold?: number) => boolean
  /** 画页双击事件处理函数（PC 端） */
  onPageDblClick: (page: number, event: MouseEvent) => void
  /** 画页指针按下处理函数（启动平移或识别移动端双触） */
  onPagePointerDown: (page: number, event: PointerEvent) => void
  /** 画页指针移动处理函数（执行平移拖动） */
  onPagePointerMove: (page: number, event: PointerEvent) => void
  /** 画页指针抬起处理函数（结束平移并结算双击） */
  onPagePointerUp: (page: number, event: PointerEvent) => void
  /** 画页指针取消处理函数 */
  onPagePointerCancel: (page: number, event: PointerEvent) => void
  /** 画页指针捕获丢失兜底处理函数 */
  onPageLostPointerCapture: (page: number) => void
}

/**
 * 画页局部放大与拖拽平移组合式函数
 */
export function usePageZoom(options: UsePageZoomOptions = {}): UsePageZoomReturn {
  const scale = Math.max(1, toFiniteNumber(options.scale, DEFAULT_ZOOM_SCALE))
  const zoomedPage = ref<number | null>(null)
  const isZoomed = computed(() => zoomedPage.value !== null)

  const panOffset = ref({ x: 0, y: 0 })
  const isDragging = ref(false)
  const isInstantPanning = ref(false)
  let instantPanResetTimer: ReturnType<typeof setTimeout> | null = null
  let panSettleTimer: ReturnType<typeof setTimeout> | null = null

  // 记录放大画页的物理尺寸、最大平移边界标量与未放大中心锚点，避免 120–240Hz 拖拽热路径重复分配对象
  const currentFrameDim = ref<PageFrameDimensions>({ w: 0, h: 0 })
  let maxPanX = 0
  let maxPanY = 0
  let baseFrameCenter: { x: number; y: number } | null = null
  let cachedViewportBounds: { left: number; top: number; width: number; height: number } | null =
    null

  function updateFrameDimensions(w: number, h: number) {
    const safeW = Math.max(0, toFiniteNumber(w, 0))
    const safeH = Math.max(0, toFiniteNumber(h, 0))
    currentFrameDim.value = { w: safeW, h: safeH }
    maxPanX = Math.max(0, ((scale - 1) * safeW) / 2)
    maxPanY = Math.max(0, ((scale - 1) * safeH) / 2)
  }

  // 放大视口落定状态（只读对外暴露，避免高频坐标响应式风暴）
  const settledViewportState = shallowRef<ZoomSettledViewport | null>(null)
  const settledViewport: Readonly<Ref<ZoomSettledViewport | null>> = computed(
    () => settledViewportState.value,
  )

  function clearPanSettleTimer() {
    if (panSettleTimer) {
      clearTimeout(panSettleTimer)
      panSettleTimer = null
    }
  }

  function measureViewportBounds(frameEl: HTMLElement | null): {
    left: number
    top: number
    width: number
    height: number
  } {
    if (frameEl && typeof frameEl.closest === 'function') {
      const scrollContainer = frameEl.closest<HTMLElement>('.reader-scroll')
      if (scrollContainer && typeof scrollContainer.getBoundingClientRect === 'function') {
        const rect = scrollContainer.getBoundingClientRect()
        if (
          Number.isFinite(rect.width) &&
          rect.width > 0 &&
          Number.isFinite(rect.height) &&
          rect.height > 0
        ) {
          return {
            left: toFiniteNumber(rect.left, 0),
            top: toFiniteNumber(rect.top, 0),
            width: rect.width,
            height: rect.height,
          }
        }
      }
    }

    if (
      typeof window !== 'undefined' &&
      Number.isFinite(window.innerWidth) &&
      window.innerWidth > 0 &&
      Number.isFinite(window.innerHeight) &&
      window.innerHeight > 0
    ) {
      return {
        left: 0,
        top: 0,
        width: window.innerWidth,
        height: window.innerHeight,
      }
    }

    return {
      left: 0,
      top: 0,
      width: currentFrameDim.value.w > 0 ? currentFrameDim.value.w : FALLBACK_FRAME_WIDTH_PX,
      height: currentFrameDim.value.h > 0 ? currentFrameDim.value.h : FALLBACK_FRAME_HEIGHT_PX,
    }
  }

  function resolveViewportBounds(): { left: number; top: number; width: number; height: number } {
    if (cachedViewportBounds) return cachedViewportBounds
    cachedViewportBounds = measureViewportBounds(zoomedFrameEl)
    return cachedViewportBounds
  }

  function computeSettledViewport(page: number): ZoomSettledViewport {
    const vp = resolveViewportBounds()
    const w = currentFrameDim.value.w > 0 ? currentFrameDim.value.w : FALLBACK_FRAME_WIDTH_PX
    const h = currentFrameDim.value.h > 0 ? currentFrameDim.value.h : FALLBACK_FRAME_HEIGHT_PX
    const zoomedW = w * scale
    const zoomedH = h * scale
    const centerX = baseFrameCenter ? baseFrameCenter.x : vp.left + vp.width / 2
    const centerY = baseFrameCenter ? baseFrameCenter.y : vp.top + vp.height / 2
    const panX = toFiniteNumber(panOffset.value.x, 0)
    const panY = toFiniteNumber(panOffset.value.y, 0)

    const imgLeft = centerX + panX - zoomedW / 2
    const imgRight = imgLeft + zoomedW
    const imgTop = centerY + panY - zoomedH / 2
    const imgBottom = imgTop + zoomedH

    const visLeft = Math.max(imgLeft, vp.left)
    const visRight = Math.min(imgRight, vp.left + vp.width)
    const visTop = Math.max(imgTop, vp.top)
    const visBottom = Math.min(imgBottom, vp.top + vp.height)

    let srcRect: ZoomSrcRect = { sx: 0, sy: 0, sw: 1, sh: 1 }
    if (zoomedW > 0 && zoomedH > 0 && visRight > visLeft && visBottom > visTop) {
      const sx = clamp((visLeft - imgLeft) / zoomedW, 0, 1)
      const sy = clamp((visTop - imgTop) / zoomedH, 0, 1)
      const sw = clamp((visRight - visLeft) / zoomedW, 0, 1 - sx)
      const sh = clamp((visBottom - visTop) / zoomedH, 0, 1 - sy)
      if (sw > 0 && sh > 0) {
        srcRect = { sx, sy, sw, sh }
      }
    }

    return {
      pageIndex: page,
      scale,
      panX,
      panY,
      srcRect,
      viewportWidth: vp.width,
      viewportHeight: vp.height,
    }
  }

  function emitSettledViewport() {
    const activePage = zoomedPage.value
    if (activePage === null) return
    settledViewportState.value = computeSettledViewport(activePage)
  }

  // 高频平移热路径：直接经 rAF 向当前激活的 .page-frame 写入 CSS 变量，避免 O(N) VDOM 重渲染
  let zoomedFrameEl: HTMLElement | null = null
  let panRafId: number | null = null
  let pendingPanX = 0
  let pendingPanY = 0

  function isConnectedElement(el: HTMLElement | null): el is HTMLElement {
    if (!el) return false
    if (typeof Node !== 'undefined' && el instanceof Node) {
      return el.isConnected
    }
    return true
  }

  function resolveZoomedFrameEl(page: number, hint?: HTMLElement | null): HTMLElement | null {
    if (hint) {
      if (typeof hint.closest === 'function') {
        const frame = hint.closest<HTMLElement>('.page-frame')
        if (isConnectedElement(frame)) return frame
      }
      if (hint.style && typeof hint.style.setProperty === 'function' && isConnectedElement(hint)) {
        return hint
      }
    }
    if (typeof document !== 'undefined') {
      return document.querySelector<HTMLElement>(`#page-${page} .page-frame`)
    }
    return null
  }

  function getConnectedZoomedFrameEl(activePage: number): HTMLElement | null {
    if (zoomedFrameEl && !isConnectedElement(zoomedFrameEl)) {
      zoomedFrameEl = null
    }
    if (!zoomedFrameEl) {
      zoomedFrameEl = resolveZoomedFrameEl(activePage)
    }
    return zoomedFrameEl
  }

  function applyPanVars(el: HTMLElement | null, x: number, y: number) {
    if (!el?.style || typeof el.style.setProperty !== 'function') return
    el.style.setProperty('--pan-x', `${toFiniteNumber(x, 0)}px`)
    el.style.setProperty('--pan-y', `${toFiniteNumber(y, 0)}px`)
  }

  function clearPanVars(el: HTMLElement | null) {
    if (panRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(panRafId)
      }
      panRafId = null
    }
    if (!el?.style || typeof el.style.removeProperty !== 'function') return
    el.style.removeProperty('--pan-x')
    el.style.removeProperty('--pan-y')
  }

  function flushPendingPanVars(activePage: number) {
    if (panRafId === null) return
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(panRafId)
    }
    panRafId = null
    const target = getConnectedZoomedFrameEl(activePage)
    applyPanVars(target, pendingPanX, pendingPanY)
  }

  function parseTransformTranslation(transform: string): { x: number; y: number } | null {
    if (!transform || transform === 'none') return null
    if (typeof DOMMatrix !== 'undefined') {
      try {
        const matrix = new DOMMatrix(transform)
        if (Number.isFinite(matrix.m41) && Number.isFinite(matrix.m42)) {
          return { x: matrix.m41, y: matrix.m42 }
        }
      } catch {
        // 回退至正则解析
      }
    }
    const m2d = transform.match(/^matrix\(([^)]+)\)$/)
    if (m2d?.[1]) {
      const parts = m2d[1].split(',').map((part) => Number.parseFloat(part.trim()))
      const tx = parts[4]
      const ty = parts[5]
      if (
        parts.length === 6 &&
        typeof tx === 'number' &&
        Number.isFinite(tx) &&
        typeof ty === 'number' &&
        Number.isFinite(ty)
      ) {
        return { x: tx, y: ty }
      }
    }
    const m3d = transform.match(/^matrix3d\(([^)]+)\)$/)
    if (m3d?.[1]) {
      const parts = m3d[1].split(',').map((part) => Number.parseFloat(part.trim()))
      const tx = parts[12]
      const ty = parts[13]
      if (
        parts.length === 16 &&
        typeof tx === 'number' &&
        Number.isFinite(tx) &&
        typeof ty === 'number' &&
        Number.isFinite(ty)
      ) {
        return { x: tx, y: ty }
      }
    }
    return null
  }

  function readRenderedPan(frameEl: HTMLElement | null): { x: number; y: number } {
    if (frameEl && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const parsed = parseTransformTranslation(window.getComputedStyle(frameEl).transform)
      if (parsed) return parsed
    }
    return {
      x: toFiniteNumber(panOffset.value.x, 0),
      y: toFiniteNumber(panOffset.value.y, 0),
    }
  }

  function schedulePanVars(x: number, y: number) {
    pendingPanX = toFiniteNumber(x, 0)
    pendingPanY = toFiniteNumber(y, 0)
    if (panRafId !== null) return
    if (typeof requestAnimationFrame !== 'function') {
      const activePage = zoomedPage.value
      const target = activePage !== null ? getConnectedZoomedFrameEl(activePage) : null
      applyPanVars(target, pendingPanX, pendingPanY)
      return
    }
    panRafId = requestAnimationFrame(() => {
      panRafId = null
      const activePage = zoomedPage.value
      if (activePage === null) return
      const target = getConnectedZoomedFrameEl(activePage)
      applyPanVars(target, pendingPanX, pendingPanY)
    })
  }

  // 拖拽起始点追踪
  let dragStartClientX = 0
  let dragStartClientY = 0
  let dragStartPanX = 0
  let dragStartPanY = 0

  // 触控单次手势位移追踪（杜绝滑动误判为双击）
  let pointerDownClientX = 0
  let pointerDownClientY = 0

  // 移动端双触（Double-tap）检测状态机
  let lastTapTime = 0
  let lastTapPage = 0
  let lastTapX = 0
  let lastTapY = 0
  let lastToggleTime = 0

  /**
   * 还原画页至 1:1 状态
   */
  function resetZoom() {
    if (zoomedPage.value === null) return
    clearPanVars(zoomedFrameEl)
    clearPanSettleTimer()
    zoomedFrameEl = null
    baseFrameCenter = null
    cachedViewportBounds = null
    maxPanX = 0
    maxPanY = 0
    zoomedPage.value = null
    settledViewportState.value = null
    panOffset.value = { x: 0, y: 0 }
    isDragging.value = false
    isInstantPanning.value = false
    if (instantPanResetTimer) {
      clearTimeout(instantPanResetTimer)
      instantPanResetTimer = null
    }
    options.onZoomChange?.(false)
  }

  /**
   * 微调平移放大的画页视口（用于键盘上下左右与滚轮滚动）
   * @param instant 是否瞬时生效，滚轮高频滚动或长按方向键连击时传入 true 屏蔽 CSS 缓动延迟
   */
  function panBy(deltaX: number, deltaY: number, instant = false) {
    if (!isZoomed.value) return
    if (instant) {
      if (!isInstantPanning.value) {
        isInstantPanning.value = true
      }
      if (instantPanResetTimer) {
        clearTimeout(instantPanResetTimer)
      }
      instantPanResetTimer = setTimeout(() => {
        isInstantPanning.value = false
        instantPanResetTimer = null
      }, INSTANT_PAN_RESET_MS)
    } else if (isInstantPanning.value) {
      isInstantPanning.value = false
    }

    const safeDeltaX = toFiniteNumber(deltaX, 0)
    const safeDeltaY = toFiniteNumber(deltaY, 0)
    const nextX = clamp(toFiniteNumber(panOffset.value.x, 0) + safeDeltaX, -maxPanX, maxPanX)
    const nextY = clamp(toFiniteNumber(panOffset.value.y, 0) + safeDeltaY, -maxPanY, maxPanY)
    panOffset.value = { x: nextX, y: nextY }
    schedulePanVars(nextX, nextY)

    // 路径 (c)：滚轮与键盘平移防抖 120ms 落定后发布视口快照
    clearPanSettleTimer()
    panSettleTimer = setTimeout(() => {
      panSettleTimer = null
      if (zoomedPage.value !== null) {
        emitSettledViewport()
      }
    }, INSTANT_PAN_RESET_MS)
  }

  function wasRecentlyToggled(threshold = ZOOM_TOGGLE_COOLDOWN_MS): boolean {
    return Date.now() - lastToggleTime < threshold
  }

  /**
   * 检查事件是否发生在真实的漫画图片区域内部（过滤掉左右或上下的黑边留白）
   */
  function isEventOnImage(event: MouseEvent | PointerEvent, page: number): boolean {
    const target = event.target as HTMLElement | null
    // 1. 若 target 位于图片、图片容器或覆盖层气泡内，直判命中
    if (target?.closest('.comic-page-img, .comic-page-img-frame, .reader-bubble-overlay')) {
      return true
    }

    // 2. 几何矩形判定：以该页真实图片 DOM 边界为准
    if (typeof document !== 'undefined') {
      const imgEl =
        document.querySelector<HTMLElement>(`#page-${page} .comic-page-img-frame`) ||
        document.querySelector<HTMLElement>(`#page-${page} .comic-page-img`)
      if (imgEl) {
        const rect = imgEl.getBoundingClientRect()
        return (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        )
      }
    }

    return false
  }

  /**
   * 切换画页放大状态
   */
  function toggleZoom(
    page: number,
    clickPos?: { clientX: number; clientY: number },
    frameEl?: HTMLElement | null,
  ) {
    lastToggleTime = Date.now()

    // 若当前已在放大态，且点击的是同一页，则执行复位还原
    if (zoomedPage.value === page) {
      resetZoom()
      return
    }

    // 测量目标画页元素的尺寸，优先选择真实图片元素（排除外围黑边干扰）
    let w = FALLBACK_FRAME_WIDTH_PX
    let h = FALLBACK_FRAME_HEIGHT_PX
    let initialPanX = 0
    let initialPanY = 0
    let measuredCenter: { x: number; y: number } | null = null

    let el = frameEl
    if (typeof document !== 'undefined') {
      el =
        document.querySelector<HTMLElement>(`#page-${page} .comic-page-img-frame`) ||
        document.querySelector<HTMLElement>(`#page-${page} .comic-page-img`) ||
        frameEl ||
        document.querySelector<HTMLElement>(`#page-${page} .page-frame`) ||
        document.getElementById(`page-${page}`)
    }

    if (el) {
      const rect = el.getBoundingClientRect()
      if (
        Number.isFinite(rect.width) &&
        rect.width > 0 &&
        Number.isFinite(rect.height) &&
        rect.height > 0
      ) {
        w = rect.width
        h = rect.height
        if (Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
          measuredCenter = {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          }
        }
      }

      if (
        clickPos &&
        Number.isFinite(clickPos.clientX) &&
        Number.isFinite(clickPos.clientY) &&
        Number.isFinite(rect.left) &&
        Number.isFinite(rect.top) &&
        w > 0 &&
        h > 0
      ) {
        // 计算点击点相对图片真实区域左上角的物理坐标
        const clickX = clickPos.clientX - rect.left
        const clickY = clickPos.clientY - rect.top

        // 将点击的目标位置对焦到视口中央
        const rawPanX = (w / 2 - clickX) * scale
        const rawPanY = (h / 2 - clickY) * scale

        const boundX = Math.max(0, ((scale - 1) * w) / 2)
        const boundY = Math.max(0, ((scale - 1) * h) / 2)
        initialPanX = clamp(toFiniteNumber(rawPanX, 0), -boundX, boundX)
        initialPanY = clamp(toFiniteNumber(rawPanY, 0), -boundY, boundY)
      }
    }

    // 读写分离：在写入任何内联 CSS 变量之前批量完成视口容器测量，彻底消除 Forced Synchronous Reflow
    const nextFrameEl = resolveZoomedFrameEl(page, frameEl)
    updateFrameDimensions(w, h)
    cachedViewportBounds = measureViewportBounds(nextFrameEl)

    clearPanVars(zoomedFrameEl)
    clearPanSettleTimer()
    zoomedFrameEl = nextFrameEl
    baseFrameCenter = measuredCenter
    panOffset.value = { x: initialPanX, y: initialPanY }
    applyPanVars(zoomedFrameEl, initialPanX, initialPanY)
    isDragging.value = false
    zoomedPage.value = page
    options.onZoomChange?.(true)
    // 路径 (a)：进入放大态后立即发布首帧视口快照（直接命中上方预读视口边界）
    emitSettledViewport()
  }

  function onPageDblClick(page: number, event: MouseEvent) {
    // 屏蔽可能在 450ms 内由 pointerup 刚触发过的双击，杜绝重复切换
    if (Date.now() - lastToggleTime < ZOOM_TOGGLE_COOLDOWN_MS) return

    // 未放大时，若双击发生在黑色留空区域，直接忽略，严禁触发放大
    if (zoomedPage.value !== page && !isEventOnImage(event, page)) {
      return
    }

    toggleZoom(
      page,
      { clientX: event.clientX, clientY: event.clientY },
      event.currentTarget as HTMLElement | null,
    )
  }

  function onPagePointerDown(page: number, event: PointerEvent) {
    if (
      (event.button ?? 0) !== 0 ||
      (event.pointerType === 'touch' && (event.isPrimary ?? true) === false)
    ) {
      return
    }

    pointerDownClientX = event.clientX
    pointerDownClientY = event.clientY

    if (zoomedPage.value === page) {
      clearPanSettleTimer()
      isDragging.value = true
      dragStartClientX = event.clientX
      dragStartClientY = event.clientY
      dragStartPanX = panOffset.value.x
      dragStartPanY = panOffset.value.y

      const target = event.currentTarget as HTMLElement | null
      if (zoomedFrameEl && !isConnectedElement(zoomedFrameEl)) {
        zoomedFrameEl = null
      }
      zoomedFrameEl = resolveZoomedFrameEl(page, target) ?? zoomedFrameEl
      try {
        target?.setPointerCapture(event.pointerId)
      } catch {
        // ignore capture failure on unsupported environments
      }
      event.stopPropagation?.()
    }
  }

  function onPagePointerMove(page: number, event: PointerEvent) {
    if (zoomedPage.value === page && isDragging.value) {
      const deltaX = toFiniteNumber(event.clientX - dragStartClientX, 0)
      const deltaY = toFiniteNumber(event.clientY - dragStartClientY, 0)

      const nextX = clamp(toFiniteNumber(dragStartPanX, 0) + deltaX, -maxPanX, maxPanX)
      const nextY = clamp(toFiniteNumber(dragStartPanY, 0) + deltaY, -maxPanY, maxPanY)
      const offset = panOffset.value
      if (offset.x !== nextX) offset.x = nextX
      if (offset.y !== nextY) offset.y = nextY
      schedulePanVars(nextX, nextY)
      event.stopPropagation?.()
    }
  }

  function releaseDragCapture(target: HTMLElement | null, pointerId: number) {
    if (!target) return
    try {
      if (typeof target.hasPointerCapture === 'function' && !target.hasPointerCapture(pointerId)) {
        return
      }
      target.releasePointerCapture(pointerId)
    } catch {
      // ignore
    }
  }

  function onPagePointerUp(page: number, event: PointerEvent) {
    if (
      (event.button ?? 0) !== 0 ||
      (event.pointerType === 'touch' && (event.isPrimary ?? true) === false)
    ) {
      return
    }

    let hadDrag = false
    let wasDragging = false
    if (zoomedPage.value === page && isDragging.value) {
      wasDragging = true
      isDragging.value = false
      const dragDist = Math.hypot(
        event.clientX - dragStartClientX,
        event.clientY - dragStartClientY,
      )
      hadDrag = dragDist > DRAG_START_DISTANCE_PX
      releaseDragCapture(event.currentTarget as HTMLElement | null, event.pointerId)
      event.stopPropagation?.()
    } else {
      // 未放大状态下：若单次触控过程位移超过 12px（即发生了滑动或滚动手势），则不作为有效点击/双触候选
      const downDist = Math.hypot(
        event.clientX - pointerDownClientX,
        event.clientY - pointerDownClientY,
      )
      hadDrag = downDist > TAP_MAX_MOVEMENT_PX
    }

    // 若刚刚发生了明显拖拽平移或滑动手势，不记录为 tap 候选，杜绝拖拽后误判双触
    if (hadDrag) {
      lastTapTime = 0
      // 路径 (b)：指针拖拽抬起结束，立即发布落定视口
      if (wasDragging && zoomedPage.value === page) {
        emitSettledViewport()
      }
      return
    }

    // 移动端双触（Double-tap）启发式检测
    const now = Date.now()
    const timeDiff = now - lastTapTime
    const dist = Math.hypot(event.clientX - lastTapX, event.clientY - lastTapY)

    if (
      page === lastTapPage &&
      timeDiff > DOUBLE_TAP_MIN_INTERVAL_MS &&
      timeDiff < DOUBLE_TAP_MAX_INTERVAL_MS &&
      dist < DOUBLE_TAP_MAX_DISTANCE_PX
    ) {
      lastTapTime = 0
      // 未放大时，若双触发生在黑色留空区域，直接忽略，严禁触发放大
      if (zoomedPage.value !== page && !isEventOnImage(event, page)) {
        return
      }

      toggleZoom(
        page,
        { clientX: event.clientX, clientY: event.clientY },
        event.currentTarget as HTMLElement | null,
      )
      return
    }

    // 极小幅度拖拽（<= 6px 但确实发生了位移且未触发双击还原）同样需要同步落定视口
    if (
      wasDragging &&
      zoomedPage.value === page &&
      (panOffset.value.x !== dragStartPanX || panOffset.value.y !== dragStartPanY)
    ) {
      emitSettledViewport()
    }

    // 仅在点击发生在图像区域内部或当前已处于放大态时，才记录为双触候选 tap（放大态允许双击黑边自愈还原）
    if (isEventOnImage(event, page) || zoomedPage.value === page) {
      lastTapTime = now
      lastTapPage = page
      lastTapX = event.clientX
      lastTapY = event.clientY
    } else {
      lastTapTime = 0
    }
  }

  function onPagePointerCancel(page: number, event: PointerEvent) {
    lastTapTime = 0
    if (zoomedPage.value === page && isDragging.value) {
      isDragging.value = false
      releaseDragCapture(event.currentTarget as HTMLElement | null, event.pointerId)
      // 路径 (b)：拖拽被系统手势取消时结算当前落定视口
      emitSettledViewport()
    }
  }

  /**
   * 指针捕获意外丢失（元素重排卸载、切窗失焦或系统接管）时的兜底清理，防止 isDragging 卡死。
   */
  function onPageLostPointerCapture(page: number) {
    if (zoomedPage.value === page && isDragging.value) {
      isDragging.value = false
      // 路径 (b)：捕获意外丢失结束拖拽时结算当前落定视口
      emitSettledViewport()
    }
  }

  function getPageZoomStyle(page: number): CSSProperties | undefined {
    if (zoomedPage.value === page) {
      const w = currentFrameDim.value.w > 0 ? currentFrameDim.value.w : FALLBACK_FRAME_WIDTH_PX
      const h = currentFrameDim.value.h > 0 ? currentFrameDim.value.h : FALLBACK_FRAME_HEIGHT_PX
      return {
        // 位移由 rAF 直接写入当前 .page-frame 的 --pan-x / --pan-y CSS 变量，避免拖动时触发全卷 VDOM 重渲染
        transform: 'translate3d(var(--pan-x, 0px), var(--pan-y, 0px), 0)',
        transition:
          isDragging.value || isInstantPanning.value
            ? 'none'
            : 'transform var(--duration-2) var(--ease-out)',
        zIndex: 20,
        touchAction: 'none',
        cursor: isDragging.value ? 'grabbing' : 'grab',
        '--zoom-scale': `${scale}`,
        '--zoomed-width': `${w * scale}px`,
        '--zoomed-height': `${h * scale}px`,
        minHeight: `${h}px`,
      }
    }
    if (isZoomed.value) {
      return {
        opacity: 0.35,
        pointerEvents: 'none',
        transition: 'opacity var(--duration-2) var(--ease-out)',
      }
    }
    return undefined
  }

  function onResize() {
    if (isZoomed.value) {
      resetZoom()
    }
  }

  function onVisualViewportResize() {
    if (!isZoomed.value) return
    // 移动端地址栏收起/展开会触发 visualViewport.resize 而未必触发 window.resize，失效视口缓存并同步重算基准中心与裁剪矩形
    cachedViewportBounds = null
    const activePage = zoomedPage.value
    if (activePage !== null) {
      // 同步冲刷待落盘的 rAF 位移帧，避免 rect 与渲染 transform 错帧
      flushPendingPanVars(activePage)
      const frameEl = getConnectedZoomedFrameEl(activePage)
      const targetEl =
        (typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>(`#page-${activePage} .comic-page-img-frame`) ||
            document.querySelector<HTMLElement>(`#page-${activePage} .comic-page-img`)
          : null) ?? frameEl
      if (targetEl && typeof targetEl.getBoundingClientRect === 'function') {
        const rect = targetEl.getBoundingClientRect()
        if (
          Number.isFinite(rect.left) &&
          Number.isFinite(rect.top) &&
          Number.isFinite(rect.width) &&
          rect.width > 0 &&
          Number.isFinite(rect.height) &&
          rect.height > 0
        ) {
          // 读取 .page-frame 当前实际渲染的 transform 位移，规避 CSS transition 补间中 panOffset 目标值超前引发基准中心漂移
          const renderedPan = readRenderedPan(frameEl)
          baseFrameCenter = {
            x: rect.left + rect.width / 2 - renderedPan.x,
            y: rect.top + rect.height / 2 - renderedPan.y,
          }
        } else {
          baseFrameCenter = null
        }
      } else {
        baseFrameCenter = null
      }
    }
    emitSettledViewport()
  }

  tryOnScopeDispose(() => {
    clearPanVars(zoomedFrameEl)
    clearPanSettleTimer()
    zoomedFrameEl = null
    baseFrameCenter = null
    cachedViewportBounds = null
    if (instantPanResetTimer) {
      clearTimeout(instantPanResetTimer)
      instantPanResetTimer = null
    }
  })

  useEventListener(typeof window !== 'undefined' ? window : null, 'resize', onResize)
  useEventListener(
    typeof window !== 'undefined' ? (window.visualViewport ?? null) : null,
    'resize',
    onVisualViewportResize,
  )

  return {
    zoomedPage,
    isZoomed,
    panOffset,
    isDragging,
    scale,
    settledViewport,
    toggleZoom,
    resetZoom,
    getPageZoomStyle,
    panBy,
    wasRecentlyToggled,
    onPageDblClick,
    onPagePointerDown,
    onPagePointerMove,
    onPagePointerUp,
    onPagePointerCancel,
    onPageLostPointerCapture,
  }
}
