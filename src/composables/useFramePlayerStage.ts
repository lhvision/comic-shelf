/**
 * @file useFramePlayerStage.ts
 * @description 逐帧播放舞台 UI 交互控制器（`ReaderFramePlayer.vue` 下沉状态机，ADR 0048）。
 *
 * 核心职责：
 * 1. `<canvas>` 视口与 DPR 自适应等比绘制；
 * 2. 顶部/底部控条延时隐藏、鼠标节流唤醒与键盘聚焦保活；
 * 3. FPS 面板展开态与自定义 `1–60 fps` 表单提交/取消状态机；
 * 4. 独立键盘热键路由与对话框内 `Tab` / `Shift+Tab` 焦点闭环（无布局重排，自动唤醒隐藏控条后 `nextTick` 聚焦）。
 */

import { computed, nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import {
  useDevicePixelRatio,
  useElementSize,
  useEventListener,
  useThrottleFn,
  useTimeoutFn,
} from '@vueuse/core'
import {
  MAX_FRAME_PLAYBACK_FPS,
  MIN_FRAME_PLAYBACK_FPS,
  type DecodedFrame,
} from '@/composables/useFramePlayback'

const CHROME_AUTO_HIDE_MS = 1600
const POINTER_REVEAL_THROTTLE_MS = 180
const MAX_CANVAS_DPR = 3
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'

/** `useFramePlayerStage` 入参契约 */
export interface UseFramePlayerStageOptions {
  dialogRef: Ref<HTMLElement | null>
  stageRef: Ref<HTMLElement | null>
  canvasRef: Ref<HTMLCanvasElement | null>
  customFpsInputRef: Ref<HTMLInputElement | null>
  activeFrame: Ref<DecodedFrame | null>
  playing: Ref<boolean>
  buffering: Ref<boolean>
  currentFrameError: Ref<boolean>
  fps: Ref<number>
  initialReducedMotion: boolean
  onPlay: () => void
  onPause: (commit?: boolean) => void
  onTogglePlay: () => void
  onStepFrame: (delta: 1 | -1) => void
  onSetFps: (fps: number) => void
  onStepFpsPreset: (direction: 1 | -1) => void
  onToggleLoop: () => void
  onScrubToIndex: (index: number) => void
  onClose: () => void
}

/**
 * 逐帧播放舞台 UI 交互控制器组合式函数。
 *
 * @param options DOM 引用、播放引擎响应式状态与动作回调
 * @returns 控条显隐、自定义 FPS 表单、热键/手势处理与绘制句柄
 */
export function useFramePlayerStage(options: UseFramePlayerStageOptions) {
  const {
    dialogRef,
    stageRef,
    canvasRef,
    customFpsInputRef,
    activeFrame,
    playing,
    buffering,
    currentFrameError,
    fps,
    initialReducedMotion,
    onPlay,
    onPause,
    onTogglePlay,
    onStepFrame,
    onSetFps,
    onStepFpsPreset,
    onToggleLoop,
    onScrubToIndex,
    onClose,
  } = options

  const { width: stageWidth, height: stageHeight } = useElementSize(stageRef)
  const { pixelRatio } = useDevicePixelRatio()

  const chromeRevealed = ref(true)
  const controlsHovered = ref(false)
  const controlsFocused = ref(false)
  const fpsPanelOpen = ref(false)
  const customFpsText = ref(String(fps.value))
  const reducedMotionHintVisible = ref(initialReducedMotion)

  let editingOriginFps = fps.value
  let cancelPendingBlurCommit = false
  let pausedByFpsEdit = false

  const chromeVisible = computed(
    () =>
      chromeRevealed.value ||
      !playing.value ||
      buffering.value ||
      currentFrameError.value ||
      controlsHovered.value ||
      controlsFocused.value,
  )

  /** 播放态未悬停/未聚焦/未展开设置时的轻磨砂半透明态，减少顶底栏对画面的遮挡 */
  const chromeTranslucent = computed(
    () =>
      playing.value &&
      !buffering.value &&
      !currentFrameError.value &&
      !controlsHovered.value &&
      !controlsFocused.value,
  )

  const { start: scheduleChromeHide, stop: cancelChromeHide } = useTimeoutFn(
    () => {
      if (playing.value && !controlsHovered.value && !controlsFocused.value) {
        fpsPanelOpen.value = false
        chromeRevealed.value = false
      }
    },
    CHROME_AUTO_HIDE_MS,
    { immediate: false },
  )

  function revealChromeTemporarily() {
    chromeRevealed.value = true
    cancelChromeHide()
    if (playing.value) {
      scheduleChromeHide()
    }
  }

  const revealChromeOnMouseMove = useThrottleFn(revealChromeTemporarily, POINTER_REVEAL_THROTTLE_MS)

  function onStagePointerMove(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return
    void revealChromeOnMouseMove()
  }

  function handleStageClick() {
    if (fpsPanelOpen.value) {
      fpsPanelOpen.value = false
      controlsFocused.value = false
      if (playing.value) {
        scheduleChromeHide()
      }
      return
    }
    if (!playing.value) {
      chromeRevealed.value = true
      return
    }
    chromeRevealed.value = !chromeRevealed.value
    if (chromeRevealed.value) {
      scheduleChromeHide()
    } else {
      controlsFocused.value = false
      if (document.activeElement !== dialogRef.value) {
        dialogRef.value?.focus({ preventScroll: true })
      }
      cancelChromeHide()
    }
  }

  function isKeyboardFocus(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    if (target === customFpsInputRef.value) return true
    try {
      return target.matches(':focus-visible')
    } catch {
      return false
    }
  }

  function onControlsFocusIn(event: FocusEvent) {
    // 仅键盘聚焦或文本输入框聚焦时锁住控条，避免鼠标/触控点击按钮后残留焦点导致永远不透明、不隐藏
    if (isKeyboardFocus(event.target)) {
      controlsFocused.value = true
      cancelChromeHide()
      return
    }
    controlsFocused.value = false
    if (playing.value) {
      scheduleChromeHide()
    }
  }

  function onControlsFocusOut(event: FocusEvent) {
    const container = event.currentTarget as HTMLElement | null
    const nextFocus = event.relatedTarget as Node | null
    if (container && nextFocus && container.contains(nextFocus)) return
    controlsFocused.value = false
    if (playing.value) {
      scheduleChromeHide()
    }
  }

  watch(
    playing,
    (isPlaying) => {
      if (isPlaying) {
        reducedMotionHintVisible.value = false
        scheduleChromeHide()
      } else {
        cancelChromeHide()
        chromeRevealed.value = true
      }
    },
    { immediate: true },
  )

  watch(fps, (value) => {
    customFpsText.value = String(value)
  })

  function drawActiveFrame() {
    const canvas = canvasRef.value
    if (!canvas) return
    const cssWidth = Math.max(1, Math.floor(stageWidth.value || canvas.clientWidth || 0))
    const cssHeight = Math.max(1, Math.floor(stageHeight.value || canvas.clientHeight || 0))
    if (cssWidth <= 1 || cssHeight <= 1) return

    const dpr = Math.min(Math.max(pixelRatio.value || 1, 1), MAX_CANVAS_DPR)
    const backingWidth = Math.max(1, Math.round(cssWidth * dpr))
    const backingHeight = Math.max(1, Math.round(cssHeight * dpr))
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth
      canvas.height = backingHeight
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, backingWidth, backingHeight)

    const frame = activeFrame.value
    if (!frame || frame.width <= 0 || frame.height <= 0) return

    const scale = Math.min(backingWidth / frame.width, backingHeight / frame.height)
    const drawWidth = Math.round(frame.width * scale)
    const drawHeight = Math.round(frame.height * scale)
    const drawX = Math.floor((backingWidth - drawWidth) / 2)
    const drawY = Math.floor((backingHeight - drawHeight) / 2)

    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    try {
      ctx.drawImage(frame.source, drawX, drawY, drawWidth, drawHeight)
    } catch {
      // 兜底：若底层 ImageBitmap 在极端竞态下已被提前回收，静默清屏避免抛出未捕获异常
      ctx.clearRect(0, 0, backingWidth, backingHeight)
    }
  }

  watch([activeFrame, stageWidth, stageHeight, pixelRatio], drawActiveFrame, { flush: 'post' })

  function toggleFpsPanel() {
    fpsPanelOpen.value = !fpsPanelOpen.value
    if (fpsPanelOpen.value) {
      customFpsText.value = String(fps.value)
    }
    if (playing.value) {
      scheduleChromeHide()
    }
  }

  function selectFpsPreset(preset: number) {
    onSetFps(preset)
    customFpsText.value = String(preset)
    fpsPanelOpen.value = false
    controlsFocused.value = false
    revealChromeTemporarily()
  }

  function onCustomFpsFocus() {
    editingOriginFps = fps.value
    cancelPendingBlurCommit = false
    customFpsText.value = String(fps.value)
    if (playing.value) {
      pausedByFpsEdit = true
      onPause(false)
    } else {
      pausedByFpsEdit = false
    }
  }

  function onCustomFpsInput(event: Event) {
    const target = event.target as HTMLInputElement
    customFpsText.value = target.value
  }

  function commitCustomFps(blurAfter = false) {
    if (cancelPendingBlurCommit) {
      cancelPendingBlurCommit = false
      return
    }
    const trimmed = customFpsText.value.trim()
    const parsed = trimmed === '' ? Number.NaN : Number.parseInt(trimmed, 10)
    if (Number.isNaN(parsed)) {
      customFpsText.value = String(editingOriginFps)
    } else {
      const clamped = Math.min(MAX_FRAME_PLAYBACK_FPS, Math.max(MIN_FRAME_PLAYBACK_FPS, parsed))
      onSetFps(clamped)
      editingOriginFps = clamped
      customFpsText.value = String(clamped)
    }
    if (pausedByFpsEdit) {
      pausedByFpsEdit = false
      onPlay()
    }
    if (blurAfter) {
      customFpsInputRef.value?.blur()
    }
  }

  function cancelCustomFps() {
    cancelPendingBlurCommit = true
    customFpsText.value = String(editingOriginFps)
    if (pausedByFpsEdit) {
      pausedByFpsEdit = false
      onPlay()
    }
    customFpsInputRef.value?.blur()
  }

  function onScrubInput(event: Event) {
    const target = event.target as HTMLInputElement
    const nextIndex = Number.parseInt(target.value, 10)
    if (Number.isNaN(nextIndex)) return
    reducedMotionHintVisible.value = false
    onScrubToIndex(nextIndex)
  }

  function handleStepFrame(delta: 1 | -1) {
    reducedMotionHintVisible.value = false
    onStepFrame(delta)
  }

  function handleTogglePlay() {
    reducedMotionHintVisible.value = false
    onTogglePlay()
  }

  function cancelFpsEditAutoResume() {
    pausedByFpsEdit = false
  }

  function isElementInertOrHidden(element: HTMLElement): boolean {
    let cursor: HTMLElement | null = element
    while (cursor) {
      if (cursor.hidden) return true
      if (cursor.inert === true) return true
      const inertAttr = cursor.getAttribute('inert')
      if (inertAttr !== null && inertAttr !== 'false') return true
      cursor = cursor.parentElement
    }
    return false
  }

  function getFocusableControls(): HTMLElement[] {
    const root = dialogRef.value
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (element) => !isElementInertOrHidden(element),
    )
  }

  function trapDialogTab(event: KeyboardEvent) {
    const root = dialogRef.value
    if (!root) return
    const candidates = getFocusableControls()
    if (candidates.length === 0) {
      event.preventDefault()
      root.focus({ preventScroll: true })
      return
    }
    const first = candidates[0]!
    const last = candidates[candidates.length - 1]!
    const active = document.activeElement as HTMLElement | null

    if (event.shiftKey) {
      if (!active || active === root || active === first || !root.contains(active)) {
        event.preventDefault()
        last.focus({ preventScroll: true })
      }
    } else if (!active || active === last || !root.contains(active)) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return

    if (event.key === 'Tab') {
      if (!chromeVisible.value) {
        // 控条处于隐藏态时顶底栏尚挂有 [inert]，需先唤醒并等 DOM 移除 inert 后再落焦
        event.preventDefault()
        const reverse = event.shiftKey
        revealChromeTemporarily()
        void nextTick(() => {
          const candidates = getFocusableControls()
          const target = reverse ? candidates[candidates.length - 1] : candidates[0]
          ;(target ?? dialogRef.value)?.focus({ preventScroll: true })
        })
        return
      }
      trapDialogTab(event)
      return
    }

    const isTextInput =
      (event.target instanceof HTMLInputElement && event.target.type !== 'range') ||
      event.target instanceof HTMLTextAreaElement ||
      event.target instanceof HTMLSelectElement

    if (isTextInput) {
      if (event.target === customFpsInputRef.value) {
        if (event.key === 'Escape') {
          event.preventDefault()
          cancelCustomFps()
        } else if (event.key === 'Enter') {
          event.preventDefault()
          commitCustomFps(true)
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
      return
    }

    // 焦点停留在进度条滑块上时保留原生方向键微调，但放行 Space / L / Esc 等播控热键
    if (
      event.target instanceof HTMLInputElement &&
      event.target.type === 'range' &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown')
    ) {
      return
    }

    switch (event.key) {
      case 'Escape':
        event.preventDefault()
        if (fpsPanelOpen.value) {
          fpsPanelOpen.value = false
        } else {
          onClose()
        }
        break
      case ' ':
        event.preventDefault()
        handleTogglePlay()
        revealChromeTemporarily()
        break
      case 'ArrowLeft':
        event.preventDefault()
        handleStepFrame(-1)
        revealChromeTemporarily()
        break
      case 'ArrowRight':
        event.preventDefault()
        handleStepFrame(1)
        revealChromeTemporarily()
        break
      case 'ArrowUp':
        event.preventDefault()
        onStepFpsPreset(1)
        revealChromeTemporarily()
        break
      case 'ArrowDown':
        event.preventDefault()
        onStepFpsPreset(-1)
        revealChromeTemporarily()
        break
      case 'l':
      case 'L':
        event.preventDefault()
        onToggleLoop()
        revealChromeTemporarily()
        break
      default:
        break
    }
  }

  useEventListener(typeof window !== 'undefined' ? window : null, 'keydown', onKeydown)

  onMounted(() => {
    drawActiveFrame()
    void nextTick(() => {
      dialogRef.value?.focus({ preventScroll: true })
    })
  })

  onUnmounted(() => {
    cancelChromeHide()
  })

  return {
    controlsHovered,
    chromeVisible,
    chromeTranslucent,
    fpsPanelOpen,
    customFpsText,
    reducedMotionHintVisible,
    onStagePointerMove,
    handleStageClick,
    onControlsFocusIn,
    onControlsFocusOut,
    toggleFpsPanel,
    selectFpsPreset,
    onCustomFpsFocus,
    onCustomFpsInput,
    commitCustomFps,
    onScrubInput,
    handleStepFrame,
    handleTogglePlay,
    cancelFpsEditAutoResume,
  }
}
