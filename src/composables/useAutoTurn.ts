/**
 * @file useAutoTurn.ts
 * @description 阅读器自动切换状态机（离散翻页排版模式专享）。
 *
 * 核心职责：
 * 1. 离散翻页模式（竖向翻页 / 横向翻页）：按固定秒数（`autoTurnInterval`）倒计时推进分屏；
 * 2. 竖向连续长卷（条漫）：天生由读者指尖/滚轮 1:1 掌控阅读节奏，设计上彻底豁免自动化以杜绝动晕症与失控感；
 * 3. 100% 画面静止保障：倒计时期间视口绝对静止，仅在切页瞬间推进；
 * 4. 交互自愈重置：读者手动操作（触控/滚轮/按键）时无感重置倒计时，重续阅读心流；
 * 5. 页面可见性与设置面板联动：退火切后台、打开设置面板/胶片轨或悬浮窗抽屉时即刻挂起；
 * 6. 桌面悬浮阅览窗续播：在离散翻页模式下延续主窗自动切换节奏，按单页粒度推进直至全书最终页。
 */

import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { tryOnScopeDispose, useCountdown, useDocumentVisibility } from '@vueuse/core'
import type { ReaderSettings } from '@/composables/useReaderSettings'

export interface UseAutoTurnOptions {
  /** 阅读器设置对象（模式、翻页秒数等） */
  settings: MaybeRefOrGetter<ReaderSettings>
  /** 当前分屏分组索引（只读输入） */
  currentGroupIndex: MaybeRefOrGetter<number>
  /** 最后一组分屏索引（只读输入） */
  lastGroupIndex: MaybeRefOrGetter<number>
  /** 是否存在下一话（存在时自动翻页会在本话末自动切入下一话） */
  hasNextChapter?: MaybeRefOrGetter<boolean>
  /** 设置面板是否处于打开态 */
  settingsOpen: MaybeRefOrGetter<boolean>
  /** 胶片预览轨是否处于展开态 */
  filmstripOpen?: MaybeRefOrGetter<boolean>
  /** 桌面悬浮阅览窗是否处于打开态 */
  pipOpen?: MaybeRefOrGetter<boolean>
  /** 桌面悬浮阅览窗内部阻塞态（打开选话/换书面板或停留在完读页时暂停倒计时） */
  pipBlocked?: MaybeRefOrGetter<boolean>
  /** 逐帧播放舞台是否处于打开态（打开时与自动切换互斥并挂起倒计时） */
  framePlaybackOpen?: MaybeRefOrGetter<boolean>
  /** 桌面悬浮阅览窗是否仍有下一页/下一话可推进（单页粒度，覆盖主窗多页分组边界） */
  canAdvanceInPip?: MaybeRefOrGetter<boolean>
  /** 自动翻页推进回调 */
  onAdvance: () => void
  /** 顶栏唤醒隐藏调度回调 */
  onScheduleChromeHide?: () => void
}

/**
 * 阅读器自动切换组合式函数
 * @param options 配置依赖
 */
export function useAutoTurn(options: UseAutoTurnOptions) {
  const {
    settings,
    currentGroupIndex,
    lastGroupIndex,
    hasNextChapter,
    settingsOpen,
    filmstripOpen,
    pipOpen,
    pipBlocked,
    framePlaybackOpen,
    canAdvanceInPip,
    onAdvance,
    onScheduleChromeHide,
  } = options

  const currentSettings = computed(() => toValue(settings))
  const isSettingsOpen = () => Boolean(toValue(settingsOpen))
  const isFilmstripOpen = () => Boolean(toValue(filmstripOpen))
  const isPipOpen = () => Boolean(toValue(pipOpen))
  const isPipBlocked = () => Boolean(toValue(pipBlocked))
  const isFramePlaybackOpen = () => Boolean(toValue(framePlaybackOpen))
  const autoTurnPaused = ref(false)
  const documentVisibility = useDocumentVisibility()

  const isAutoTurnActive = computed(
    () => currentSettings.value.autoTurn && currentSettings.value.mode !== 'vertical-continuous',
  )

  function hasRemainingAdvance() {
    if (isPipOpen() && canAdvanceInPip) {
      return Boolean(toValue(canAdvanceInPip))
    }
    return toValue(currentGroupIndex) < toValue(lastGroupIndex) || Boolean(toValue(hasNextChapter))
  }

  function canAutoTurnRun() {
    return (
      currentSettings.value.autoTurn &&
      currentSettings.value.mode !== 'vertical-continuous' &&
      !autoTurnPaused.value &&
      !isSettingsOpen() &&
      !isFilmstripOpen() &&
      !isFramePlaybackOpen() &&
      !(isPipOpen() && isPipBlocked()) &&
      (documentVisibility.value === 'visible' || isPipOpen()) &&
      hasRemainingAdvance()
    )
  }

  const {
    remaining: autoTurnRemaining,
    start: startCountdown,
    stop: stopAutoTurnCountdown,
    pause: pauseCountdown,
  } = useCountdown(() => currentSettings.value.autoTurnInterval, {
    onComplete: () => {
      if (!canAutoTurnRun()) {
        stopAutoTurnCountdown()
        return
      }
      onAdvance()
      startAutoTurnCountdown()
    },
  })

  function startAutoTurnCountdown() {
    // 先停表并复位剩余秒数，确保下方 !canAutoTurnRun() 早返回分支亦能暂停旧计时器与重置展示值
    stopAutoTurnCountdown()
    if (!canAutoTurnRun()) return
    startCountdown()
  }

  function resetAutoTurnCountdown() {
    if (!currentSettings.value.autoTurn || currentSettings.value.mode === 'vertical-continuous') {
      stopAutoTurnCountdown()
      return
    }
    if (autoTurnPaused.value) return
    startAutoTurnCountdown()
  }

  function toggleAutoTurnPause() {
    if (
      !currentSettings.value.autoTurn ||
      currentSettings.value.mode === 'vertical-continuous' ||
      isSettingsOpen() ||
      isFilmstripOpen() ||
      isFramePlaybackOpen() ||
      (isPipOpen() && isPipBlocked()) ||
      !hasRemainingAdvance()
    ) {
      return
    }

    autoTurnPaused.value = !autoTurnPaused.value
    if (autoTurnPaused.value) {
      pauseCountdown()
    } else {
      resetAutoTurnCountdown()
    }
  }

  watch(
    () =>
      [
        currentSettings.value.autoTurn,
        currentSettings.value.mode,
        currentSettings.value.autoTurnInterval,
      ] as const,
    ([autoTurn, mode]) => {
      // 关闭自动翻页或切入竖向连续模式时复位暂停态，避免重新开启后仍停留在暂停
      if (!autoTurn || mode === 'vertical-continuous') {
        autoTurnPaused.value = false
      }
      resetAutoTurnCountdown()
    },
  )

  watch(
    () => isSettingsOpen(),
    (open) => {
      if (open) {
        pauseCountdown()
      } else {
        if (!isPipOpen()) {
          onScheduleChromeHide?.()
        }
        resetAutoTurnCountdown()
      }
    },
  )

  for (const overlayOpen of [filmstripOpen, pipBlocked, framePlaybackOpen]) {
    if (overlayOpen === undefined) continue
    watch(
      () => Boolean(toValue(overlayOpen)),
      (open) => {
        if (open) {
          pauseCountdown()
        } else {
          if (!isPipOpen()) {
            onScheduleChromeHide?.()
          }
          resetAutoTurnCountdown()
        }
      },
    )
  }

  if (pipOpen !== undefined) {
    watch(
      () => isPipOpen(),
      (open) => {
        if (!open) {
          onScheduleChromeHide?.()
        }
        resetAutoTurnCountdown()
      },
    )
  }

  watch(documentVisibility, (state) => {
    if (state === 'hidden' && !isPipOpen()) {
      pauseCountdown()
    } else if (state === 'visible') {
      resetAutoTurnCountdown()
    }
  })

  tryOnScopeDispose(stopAutoTurnCountdown)

  return {
    isAutoTurnActive,
    autoTurnRemaining,
    autoTurnPaused,
    canAutoTurnRun,
    startAutoTurnCountdown,
    stopAutoTurnCountdown,
    resetAutoTurnCountdown,
    toggleAutoTurnPause,
  }
}
