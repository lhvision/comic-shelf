/**
 * @file useFramePlayback.ts
 * @description 阅读器逐帧播放（Frame Playback）调度引擎（ADR 0048）。
 *
 * 核心职责：
 * 1. 固定时间步长帧调度（`useRafFn`）：按 `1000 / fps` 累加器精确推进，避免 `setInterval` 漂移；
 * 2. 组合 `useFramePlaybackPrefs`（按本 FPS LRU）与 `useFrameBitmapPool`（有界滑动窗口与显存像素预算）；
 * 3. 缓冲保帧与拖拽防风暴：遇未就绪帧保持上帧定格并置缓冲态，拖拽期间仅加载目标帧；
 * 4. 系统级生命周期协同：`useDocumentVisibility` 切后台自动暂停、`useWakeLock` 播放防息屏、
 *    `onSessionReset` 同步清场、`tryOnScopeDispose` 兜底释放全部位图与网络请求。
 */

import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import {
  tryOnScopeDispose,
  useDocumentVisibility,
  useEventListener,
  useRafFn,
  useWakeLock,
} from '@vueuse/core'
import { onSessionReset } from '@/api/core/http'
import { useFrameBitmapPool, type FrameLoader } from '@/composables/useFrameBitmapPool'
import {
  makeFramePlaybackComicKey,
  stepFramePlaybackFpsPreset,
  useFramePlaybackPrefs,
} from '@/composables/useFramePlaybackPrefs'
import type { PageRecord } from '@/types'

export {
  clampFramePlaybackFps,
  DEFAULT_FRAME_PLAYBACK_FPS,
  FRAME_PLAYBACK_FPS_PRESETS,
  FRAME_PLAYBACK_FPS_STORAGE_KEY,
  getFramePlaybackFpsStorageKey,
  MAX_FRAME_PLAYBACK_FPS,
  MIN_FRAME_PLAYBACK_FPS,
  stepFramePlaybackFpsPreset,
} from '@/composables/useFramePlaybackPrefs'
export {
  defaultFrameLoader,
  type DecodedFrame,
  type FrameLoader,
} from '@/composables/useFrameBitmapPool'

const MAX_RAF_DELTA_MS = 250

/** `useFramePlayback` 入参契约 */
export interface UseFramePlaybackOptions {
  /** 漫画来源标识（如 `'local'` / `'jm'`） */
  source: MaybeRefOrGetter<string>
  /** 漫画唯一编号 */
  sourceId: MaybeRefOrGetter<string>
  /** 当前作用域内的全局页码序列 */
  pages: MaybeRefOrGetter<readonly number[]>
  /** 唤起播帧时的起始全局页码 */
  initialPage: MaybeRefOrGetter<number>
  /** 按全局页码索引的画页元数据（含 `ext` / `cached`） */
  pageRecords?: MaybeRefOrGetter<Map<number, PageRecord> | undefined>
  /** 重装缓存穿透版本参数 */
  pageCacheVersion?: MaybeRefOrGetter<string | undefined>
  /** 系统减弱动效偏好（为 `true` 时打开舞台保持暂停，等待显式起播） */
  reducedMotion?: MaybeRefOrGetter<boolean>
  /** 暂停、拖拽寻帧或退出时向主阅读器回写当前全局页码的回调 */
  onCommitPage?: (page: number) => void
  /** 可选自定义帧加载器（缺省使用 `fetch` + `createImageBitmap` / `HTMLImageElement` 回退） */
  frameLoader?: FrameLoader
  /** 可选覆盖预解码显存像素预算上限（供测试或受限环境显式约束） */
  maxCachedPixels?: MaybeRefOrGetter<number | undefined>
}

/**
 * 阅读器逐帧播放引擎组合式函数。
 *
 * @param options 作品画页作用域、初始页、元数据与回写回调
 * @returns 播放态、当前帧句柄、FPS/循环控制与寻帧/步进方法
 */
export function useFramePlayback(options: UseFramePlaybackOptions) {
  const {
    source,
    sourceId,
    pages,
    initialPage,
    pageRecords,
    pageCacheVersion,
    reducedMotion,
    onCommitPage,
    frameLoader,
    maxCachedPixels,
  } = options

  const { getComicFps, setComicFps } = useFramePlaybackPrefs()
  const documentVisibility = useDocumentVisibility()
  const wakeLock = useWakeLock()

  const scopedPages = computed(() => toValue(pages))
  const totalFrames = computed(() => scopedPages.value.length)
  const comicKey = computed(() => makeFramePlaybackComicKey(toValue(source), toValue(sourceId)))

  function resolveIndexForPage(targetPage: number): number {
    const list = scopedPages.value
    if (list.length === 0) return 0
    const exactIndex = list.indexOf(targetPage)
    if (exactIndex >= 0) return exactIndex
    return 0
  }

  const currentIndex = ref(resolveIndexForPage(toValue(initialPage)))
  const currentPage = computed(
    () => scopedPages.value[currentIndex.value] ?? scopedPages.value[0] ?? 1,
  )
  const fps = ref(getComicFps(comicKey.value))
  const loop = ref(false)
  const playing = ref(false)
  const buffering = ref(true)
  const currentFrameError = ref(false)

  /** 是否包含尚未服务端存档的远端画页（用于控制条温和提示与并发限流） */
  const hasUncachedRemotePages = computed(() => {
    if (toValue(source) === 'local') return false
    const records = toValue(pageRecords)
    if (!records || records.size === 0) return false
    return scopedPages.value.some((page) => records.get(page)?.cached === false)
  })

  let accumulatorMs = 0
  let warmingUp = false
  let scrubbing = false
  let disposed = false
  let sessionReset = false
  let lastCommittedPage: number | null = null

  function releaseWakeLockSafe(): void {
    if (!wakeLock.isSupported.value || !wakeLock.isActive.value) return
    void wakeLock.release().catch(() => {})
  }

  function requestWakeLockSafe(): void {
    if (!wakeLock.isSupported.value || documentVisibility.value !== 'visible') return
    void wakeLock.request('screen').catch(() => {})
  }

  function commitCurrentPage(): void {
    if (sessionReset || totalFrames.value === 0) return
    const page = currentPage.value
    if (lastCommittedPage === page) return
    lastCommittedPage = page
    onCommitPage?.(page)
  }

  const {
    activeFrame,
    getNextIndex,
    hasCachedFrame,
    getCachedFrame,
    hasFailedFrame,
    clearFailedFrame,
    setActiveFrame,
    displayFrameIfCached: poolDisplayFrameIfCached,
    isWarmupReady,
    scheduleLoads,
    clearAllBuffers,
  } = useFrameBitmapPool({
    source,
    sourceId,
    scopedPages,
    pageRecords,
    pageCacheVersion,
    currentIndex,
    loop,
    fps,
    maxCachedPixels,
    frameLoader,
    isScrubbing: () => scrubbing,
    isInactive: () => disposed || sessionReset,
    onFrameDecoded: (decodedIndex) => {
      if (decodedIndex === currentIndex.value) {
        currentFrameError.value = false
        if (!playing.value || !warmingUp) {
          buffering.value = false
        }
      }
      if (playing.value && warmingUp && isWarmupReady()) {
        warmingUp = false
        buffering.value = false
        accumulatorMs = 0
      }
    },
    onFrameError: (failedIndex) => {
      if (failedIndex === currentIndex.value) {
        currentFrameError.value = true
        buffering.value = false
        if (playing.value) {
          pause()
        }
        return
      }
      if (playing.value && warmingUp && isWarmupReady()) {
        warmingUp = false
        buffering.value = false
        accumulatorMs = 0
      }
    },
  })

  function displayFrameIfCached(index: number): boolean {
    if (!poolDisplayFrameIfCached(index)) return false
    currentFrameError.value = false
    return true
  }

  const { pause: pauseRaf, resume: resumeRaf } = useRafFn(
    ({ delta }) => {
      if (!playing.value || totalFrames.value <= 1) {
        pauseRaf()
        return
      }

      if (warmingUp) {
        if (isWarmupReady()) {
          warmingUp = false
          buffering.value = false
          accumulatorMs = 0
        } else {
          buffering.value = true
          return
        }
      }

      const clampedDelta = Math.min(Math.max(delta, 0), MAX_RAF_DELTA_MS)
      accumulatorMs += clampedDelta
      const frameDurationMs = 1000 / fps.value
      if (accumulatorMs < frameDurationMs) {
        return
      }

      const nextIndex = getNextIndex(currentIndex.value)
      if (nextIndex === null) {
        playing.value = false
        buffering.value = false
        accumulatorMs = 0
        pauseRaf()
        releaseWakeLockSafe()
        commitCurrentPage()
        return
      }

      const nextFrame = getCachedFrame(nextIndex)
      if (nextFrame) {
        currentIndex.value = nextIndex
        setActiveFrame(nextIndex, nextFrame)
        currentFrameError.value = false
        buffering.value = false
        accumulatorMs = Math.min(accumulatorMs - frameDurationMs, frameDurationMs)
        scheduleLoads()
        return
      }

      if (hasFailedFrame(nextIndex)) {
        currentIndex.value = nextIndex
        currentFrameError.value = true
        playing.value = false
        buffering.value = false
        accumulatorMs = 0
        pauseRaf()
        releaseWakeLockSafe()
        commitCurrentPage()
        return
      }

      // 下一帧尚未解码完成：保留上一帧画面定格，置缓冲态，待就绪后即刻推进（不闪白、不丢帧）
      buffering.value = true
      accumulatorMs = frameDurationMs
      scheduleLoads()
    },
    { immediate: false },
  )

  function play(): void {
    if (sessionReset || totalFrames.value <= 1) return
    scrubbing = false
    if (!loop.value && currentIndex.value >= totalFrames.value - 1) {
      currentIndex.value = 0
      displayFrameIfCached(0)
    }
    clearFailedFrame(currentIndex.value)
    currentFrameError.value = false
    playing.value = true
    accumulatorMs = 0
    warmingUp = !isWarmupReady()
    buffering.value = warmingUp || !hasCachedFrame(currentIndex.value)
    scheduleLoads()
    resumeRaf()
    requestWakeLockSafe()
  }

  function pause(commit = true): void {
    const wasPlaying = playing.value
    playing.value = false
    warmingUp = false
    accumulatorMs = 0
    pauseRaf()
    releaseWakeLockSafe()
    if (hasCachedFrame(currentIndex.value)) {
      buffering.value = false
    }
    if (commit && wasPlaying) {
      commitCurrentPage()
    }
  }

  function togglePlay(): void {
    if (playing.value) {
      pause(true)
    } else {
      play()
    }
  }

  function moveToIndex(targetIndex: number, isScrubbing: boolean): void {
    const count = totalFrames.value
    if (count === 0) return
    const clamped = Math.min(count - 1, Math.max(0, Math.round(targetIndex)))
    scrubbing = isScrubbing
    currentIndex.value = clamped
    accumulatorMs = 0
    warmingUp = false
    clearFailedFrame(clamped)
    currentFrameError.value = false
    buffering.value = !displayFrameIfCached(clamped)
    scheduleLoads()
  }

  function seekToIndex(targetIndex: number, commit = true): void {
    if (totalFrames.value === 0) return
    moveToIndex(targetIndex, false)
    if (commit) {
      commitCurrentPage()
    }
  }

  function scrubToIndex(targetIndex: number): void {
    if (totalFrames.value === 0) return
    if (playing.value) {
      pause(false)
    }
    moveToIndex(targetIndex, true)
  }

  function endScrub(): void {
    if (!scrubbing) {
      commitCurrentPage()
      return
    }
    scrubbing = false
    commitCurrentPage()
    scheduleLoads()
  }

  function stepFrame(delta: 1 | -1): void {
    const count = totalFrames.value
    if (count === 0) return
    if (playing.value) {
      pause(false)
    }
    let next = currentIndex.value + delta
    if (next < 0) {
      next = loop.value ? count - 1 : 0
    } else if (next >= count) {
      next = loop.value ? 0 : count - 1
    }
    seekToIndex(next, true)
  }

  function setFps(nextFps: number): void {
    const clamped = setComicFps(comicKey.value, nextFps)
    fps.value = clamped
    accumulatorMs = 0
  }

  function stepFpsPreset(direction: 1 | -1): void {
    setFps(stepFramePlaybackFpsPreset(fps.value, direction))
  }

  function toggleLoop(): void {
    loop.value = !loop.value
    scheduleLoads()
  }

  function retryCurrentFrame(): void {
    clearFailedFrame(currentIndex.value)
    currentFrameError.value = false
    buffering.value = true
    scheduleLoads()
  }

  watch(documentVisibility, (state) => {
    if (state === 'hidden' && playing.value) {
      pause(true)
    }
  })

  if (typeof window !== 'undefined') {
    useEventListener(window, 'pagehide', () => {
      if (playing.value) {
        pause(true)
      } else {
        commitCurrentPage()
      }
    })
  }

  const stopSessionReset = onSessionReset(() => {
    sessionReset = true
    scrubbing = false
    playing.value = false
    warmingUp = false
    buffering.value = false
    accumulatorMs = 0
    pauseRaf()
    releaseWakeLockSafe()
    clearAllBuffers()
  })

  // 结构化作用域签名：忽略无关 detail 刷新生成的新数组引用，仅在换书/换话/页序列变更/换版时清缓存
  const scopeRangeSignature = computed(() => {
    const list = scopedPages.value
    const first = list[0] ?? 0
    const last = list[list.length - 1] ?? 0
    return `${toValue(source)}|${toValue(sourceId)}|${list.length}|${first}|${last}`
  })

  watch(
    () => [scopeRangeSignature.value, toValue(pageCacheVersion) ?? ''] as const,
    ([nextRange], [prevRange]) => {
      const sameRange = prevRange === nextRange
      const preservedPage = currentPage.value
      const wasPlaying = playing.value
      pause(false)
      clearAllBuffers()
      lastCommittedPage = null
      fps.value = getComicFps(comicKey.value)
      // 仅在同一页序列换缓存版本（如重装页）时保留当前帧与播放态，换书/换话一律对齐 initialPage
      const preferredPage = sameRange ? preservedPage : toValue(initialPage)
      currentIndex.value = resolveIndexForPage(preferredPage)
      buffering.value = totalFrames.value > 0
      currentFrameError.value = false
      if (sameRange && wasPlaying && totalFrames.value > 1) {
        play()
        return
      }
      scheduleLoads()
    },
  )

  // 初始化启动：常规模式预热后自动起播；减弱动效模式下停驻当前帧等待显式点击
  if (totalFrames.value > 0) {
    if (!toValue(reducedMotion) && totalFrames.value > 1) {
      play()
    } else {
      buffering.value = true
      scheduleLoads()
    }
  }

  tryOnScopeDispose(() => {
    stopSessionReset()
    if (!sessionReset && (playing.value || scrubbing)) {
      commitCurrentPage()
    }
    disposed = true
    pauseRaf()
    releaseWakeLockSafe()
    clearAllBuffers()
  })

  return {
    currentIndex,
    currentPage,
    totalFrames,
    fps,
    loop,
    playing,
    buffering,
    currentFrameError,
    activeFrame,
    hasUncachedRemotePages,
    play,
    pause,
    togglePlay,
    seekToIndex,
    scrubToIndex,
    endScrub,
    stepFrame,
    setFps,
    stepFpsPreset,
    toggleLoop,
    retryCurrentFrame,
  }
}
