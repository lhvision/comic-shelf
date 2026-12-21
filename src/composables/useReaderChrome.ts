import { ref, watch, type Ref } from 'vue'
import { useThrottleFn, useTimeoutFn } from '@vueuse/core'

const CHROME_MOUSE_REVEAL_THROTTLE_MS = 180

export interface UseReaderChromeOptions {
  settingsOpen: Ref<boolean>
  filmstripOpen?: Ref<boolean>
  pipOpen?: Ref<boolean>
  framePlaybackOpen?: Ref<boolean>
  hideDelay?: number
}

/**
 * 阅读器顶栏/HUD 延时隐藏与交互唤醒控制：
 * 负责自动排程隐藏、临时唤醒和手动显隐切换。
 */
export function useReaderChrome(options: UseReaderChromeOptions) {
  const { settingsOpen, filmstripOpen, pipOpen, framePlaybackOpen, hideDelay = 2600 } = options
  const chromeVisible = ref(true)

  const { start: startChromeHide, stop: stopChromeHide } = useTimeoutFn(
    () => {
      if (
        !settingsOpen.value &&
        !filmstripOpen?.value &&
        !pipOpen?.value &&
        !framePlaybackOpen?.value
      ) {
        chromeVisible.value = false
      }
    },
    hideDelay,
    { immediate: false },
  )

  if (filmstripOpen) {
    watch(filmstripOpen, (open) => {
      if (open) {
        stopChromeHide()
      } else {
        scheduleChromeHide()
      }
    })
  }

  if (pipOpen) {
    watch(pipOpen, (open) => {
      if (open) {
        chromeVisible.value = true
        stopChromeHide()
      } else {
        scheduleChromeHide()
      }
    })
  }

  if (framePlaybackOpen) {
    watch(framePlaybackOpen, (open) => {
      if (open) {
        chromeVisible.value = true
        stopChromeHide()
      } else {
        chromeVisible.value = true
        scheduleChromeHide()
      }
    })
  }

  function showChromeTemporarily() {
    chromeVisible.value = true
    stopChromeHide()
    startChromeHide()
  }

  /** 鼠标移动高频唤醒节流门面（180ms），避免每像素移动反复清除/重建延时隐藏定时器 */
  const showChromeOnMouseMove = useThrottleFn(() => {
    showChromeTemporarily()
  }, CHROME_MOUSE_REVEAL_THROTTLE_MS)

  function scheduleChromeHide() {
    stopChromeHide()
    startChromeHide()
  }

  function toggleChrome() {
    chromeVisible.value = !chromeVisible.value
    if (chromeVisible.value) {
      startChromeHide()
    } else {
      stopChromeHide()
    }
  }

  return {
    chromeVisible,
    showChromeTemporarily,
    showChromeOnMouseMove,
    scheduleChromeHide,
    toggleChrome,
  }
}
