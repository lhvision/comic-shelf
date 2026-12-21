/**
 * @file useFrameBitmapPool.ts
 * @description 阅读器逐帧播放的有界位图预解码缓冲池与帧加载器（ADR 0048）。
 *
 * 核心职责：
 * 1. 默认帧加载管线（`defaultFrameLoader`）：复用 `http.ts` 鉴权与超时基础设施，
 *    遇 HTTP 401 同步触发 `notifyUnauthorized()` 联动全局会话清场；
 *    `createImageBitmap` 异常时经 `URL.createObjectURL(blob)` 回退至 `HTMLImageElement`，避免二次网络拉取；
 * 2. 有界滑动窗口与显存像素预算（桌面 48M / 移动与高 DPR 24M 像素）：
 *    非响应式 `Map` 规避 Vue Proxy 包装，滑出或超预算即刻 `.close()` 回收显存；
 * 3. 并发与竞态守卫：未存档远端画页并发上限 ≤ 2，按请求条目身份比对删除 `inflightMap` 防止竞态误删；
 * 4. 预算感知预热判定（`isWarmupReady`）：当非必需预热帧因像素预算无法载入时立即放行，杜绝 4K/高清页预热死锁。
 */

import { computed, shallowRef, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import { useDevicePixelRatio, useMediaQuery } from '@vueuse/core'
import { pageFileUrl } from '@/api/client'
import { combineSignals, getStoredToken, notifyUnauthorized } from '@/api/core/http'
import type { PageRecord } from '@/types'

const CURATOR_SESSION_TOKEN_PREFIX = 'cs_curator_'
const FRAME_FETCH_TIMEOUT_MS = 20_000
const FORWARD_BUFFER_FRAMES = 20
const BACKWARD_BUFFER_FRAMES = 4
const LOW_FPS_WARMUP_THRESHOLD = 4
const WARMUP_FRAMES_LOW_FPS = 2
const WARMUP_FRAMES_HIGH_FPS = 6
const MAX_CONCURRENT_CACHED_LOADS = 5
const MAX_CONCURRENT_UNCACHED_LOADS = 2
const HIGH_DPR_THRESHOLD = 2.5
/** 桌面端预解码位图总像素预算（~192 MB RGBA，防 2000×12000 超长条漫 OOM） */
const MAX_CACHED_PIXELS_DESKTOP = 48_000_000
/** 移动端/高 DPR 预解码位图总像素预算（~96 MB RGBA） */
const MAX_CACHED_PIXELS_COMPACT = 24_000_000

/** 已解码可绘制到 Canvas 的单帧图像句柄 */
export interface DecodedFrame {
  /** 可直接传入 `CanvasRenderingContext2D.drawImage` 的图像源 */
  readonly source: CanvasImageSource
  /** 自然像素宽度 */
  readonly width: number
  /** 自然像素高度 */
  readonly height: number
  /** 显式释放底层位图显存或临时对象 URL */
  readonly close?: () => void
}

/** 单帧加载解码器签名（便于测试注入桩实现） */
export type FrameLoader = (url: string, signal: AbortSignal) => Promise<DecodedFrame>

/** `useFrameBitmapPool` 入参契约 */
export interface UseFrameBitmapPoolOptions {
  source: MaybeRefOrGetter<string>
  sourceId: MaybeRefOrGetter<string>
  scopedPages: Ref<readonly number[]>
  pageRecords?: MaybeRefOrGetter<Map<number, PageRecord> | undefined>
  pageCacheVersion?: MaybeRefOrGetter<string | undefined>
  currentIndex: Ref<number>
  loop: Ref<boolean>
  fps: Ref<number>
  maxCachedPixels?: MaybeRefOrGetter<number | undefined>
  frameLoader?: FrameLoader
  isScrubbing: () => boolean
  isInactive: () => boolean
  onFrameDecoded: (index: number) => void
  onFrameError: (index: number) => void
}

interface InflightEntry {
  controller: AbortController
  uncached: boolean
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function loadHtmlImage(
  url: string,
  signal: AbortSignal,
  onClose?: () => void,
): Promise<DecodedFrame> {
  return new Promise<DecodedFrame>((resolve, reject) => {
    if (signal.aborted) {
      onClose?.()
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const image = new Image()
    image.decoding = 'async'

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
      image.onload = null
      image.onerror = null
    }
    const onAbort = () => {
      cleanup()
      image.src = ''
      onClose?.()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })

    image.onload = async () => {
      try {
        if (typeof image.decode === 'function') {
          await image.decode()
        }
      } catch {
        /* 容错：部分浏览器在缓存命中时 decode() 可能 reject，已加载图片仍可绘制 */
      }
      cleanup()
      if (signal.aborted) {
        onClose?.()
        reject(new DOMException('Aborted', 'AbortError'))
        return
      }
      resolve({
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        close: () => {
          image.src = ''
          onClose?.()
        },
      })
    }

    image.onerror = () => {
      cleanup()
      onClose?.()
      reject(new Error(`Failed to load frame image: ${url}`))
    }

    image.src = url
  })
}

/**
 * 默认画帧加载与解码器：优先 `fetch + createImageBitmap`，遇 401 同步触发全局未授权清理，
 * 解码异常时复用已下载 `Blob` 经 `ObjectURL` 回退至 `HTMLImageElement` 避免二次网络拉取。
 *
 * @param url 画页原图 URL
 * @param signal 外部取消信号
 * @returns 可绘制的解码帧句柄
 */
export async function defaultFrameLoader(url: string, signal: AbortSignal): Promise<DecodedFrame> {
  const { signal: effectiveSignal, cleanup } = combineSignals(FRAME_FETCH_TIMEOUT_MS, signal)
  try {
    if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
      const headers = new Headers()
      const token = getStoredToken()
      if (token && !token.startsWith(CURATOR_SESSION_TOKEN_PREFIX)) {
        headers.set('Authorization', `Bearer ${token}`)
      }
      const response = await fetch(url, {
        signal: effectiveSignal,
        credentials: 'same-origin',
        headers,
      })
      if (!response.ok) {
        if (response.status === 401) {
          notifyUnauthorized()
        }
        throw new Error(`HTTP ${response.status} loading frame`)
      }
      const blob = await response.blob()
      if (effectiveSignal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      try {
        const bitmap = await createImageBitmap(blob)
        if (effectiveSignal.aborted) {
          bitmap.close()
          throw new DOMException('Aborted', 'AbortError')
        }
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: () => bitmap.close(),
        }
      } catch (error) {
        if (isAbortError(error) || effectiveSignal.aborted) {
          throw error
        }
        // 回退至 HTMLImageElement 解码路径：优先复用已下载 Blob，避免重复请求网络
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          const objectUrl = URL.createObjectURL(blob)
          let revoked = false
          const revokeOnce = () => {
            if (revoked) return
            revoked = true
            URL.revokeObjectURL(objectUrl)
          }
          return await loadHtmlImage(objectUrl, effectiveSignal, revokeOnce)
        }
      }
    }
    return await loadHtmlImage(url, effectiveSignal)
  } finally {
    cleanup()
  }
}

/**
 * 逐帧播放有界位图预解码缓冲池组合式函数。
 *
 * @param options 作品画页作用域、窗口状态与解码回调
 * @returns 当前活跃帧引用、缓存查询、预热判定、调度与清场方法
 */
export function useFrameBitmapPool(options: UseFrameBitmapPoolOptions) {
  const {
    source,
    sourceId,
    scopedPages,
    pageRecords,
    pageCacheVersion,
    currentIndex,
    loop,
    fps,
    maxCachedPixels,
    frameLoader = defaultFrameLoader,
    isScrubbing,
    isInactive,
    onFrameDecoded,
    onFrameError,
  } = options

  const { pixelRatio } = useDevicePixelRatio()
  const isCompactViewport = useMediaQuery('(max-width: 680px)')

  const pixelBudget = computed(() => {
    const override = toValue(maxCachedPixels)
    if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
      return Math.floor(override)
    }
    return isCompactViewport.value || pixelRatio.value >= HIGH_DPR_THRESHOLD
      ? MAX_CACHED_PIXELS_COMPACT
      : MAX_CACHED_PIXELS_DESKTOP
  })

  const activeFrame = shallowRef<DecodedFrame | null>(null)

  // 非响应式解码缓存与并发请求表，避免 Vue Proxy 包装 ImageBitmap 或高频触发表更新
  const frameCache = new Map<number, DecodedFrame>()
  const inflightMap = new Map<number, InflightEntry>()
  const failedIndices = new Set<number>()

  let activeFrameIndex: number | null = null
  let bufferEpoch = 0

  function getNextIndex(fromIndex: number): number | null {
    const count = scopedPages.value.length
    if (count <= 1) return null
    if (fromIndex + 1 < count) return fromIndex + 1
    return loop.value ? 0 : null
  }

  function isUncachedRemoteIndex(index: number): boolean {
    if (toValue(source) === 'local') return false
    const page = scopedPages.value[index]
    if (page === undefined) return false
    return toValue(pageRecords)?.get(page)?.cached === false
  }

  function buildFrameUrl(index: number): string | null {
    const page = scopedPages.value[index]
    if (page === undefined) return null
    const rec = toValue(pageRecords)?.get(page)
    return pageFileUrl(toValue(source), toValue(sourceId), page, {
      ext: rec?.ext,
      v: toValue(pageCacheVersion),
    })
  }

  function getFramePixels(frame: DecodedFrame): number {
    return Math.max(1, frame.width) * Math.max(1, frame.height)
  }

  function getTotalCachedPixels(): number {
    let totalPixels = 0
    for (const frame of frameCache.values()) {
      totalPixels += getFramePixels(frame)
    }
    return totalPixels
  }

  function estimateFramePixels(index: number): number {
    const cached = frameCache.get(index)
    if (cached) return getFramePixels(cached)
    const page = scopedPages.value[index]
    const rec = page !== undefined ? toValue(pageRecords)?.get(page) : undefined
    if (rec?.w && rec?.h && rec.w > 0 && rec.h > 0) {
      return rec.w * rec.h
    }
    if (activeFrame.value && activeFrame.value.width > 0 && activeFrame.value.height > 0) {
      return getFramePixels(activeFrame.value)
    }
    return 1280 * 720
  }

  function getEssentialIndices(): Set<number> {
    const essential = new Set<number>([currentIndex.value])
    const next = getNextIndex(currentIndex.value)
    if (next !== null) essential.add(next)
    return essential
  }

  function trimCacheToPixelBudget(windowOrder: readonly number[]): void {
    const budget = pixelBudget.value
    let totalPixels = getTotalCachedPixels()
    if (totalPixels <= budget) return

    const essential = getEssentialIndices()
    // 按窗口距离从远到近优先回收，始终保留当前帧、下一待播帧与当前屏幕正显示的帧
    const orderPriority = new Map<number, number>()
    windowOrder.forEach((idx, rank) => orderPriority.set(idx, rank))
    const evictCandidates = Array.from(frameCache.keys())
      .filter((idx) => !essential.has(idx) && idx !== activeFrameIndex)
      .sort((left, right) => (orderPriority.get(right) ?? 999) - (orderPriority.get(left) ?? 999))

    for (const evictIndex of evictCandidates) {
      if (totalPixels <= budget) break
      const frame = frameCache.get(evictIndex)
      if (!frame) continue
      totalPixels -= getFramePixels(frame)
      frame.close?.()
      frameCache.delete(evictIndex)
    }
  }

  function computeWindowOrder(centerIndex: number): number[] {
    const count = scopedPages.value.length
    if (count === 0) return []
    const ordered: number[] = []
    const seen = new Set<number>()
    const pushIndex = (candidate: number) => {
      if (candidate < 0 || candidate >= count || seen.has(candidate)) return
      seen.add(candidate)
      ordered.push(candidate)
    }

    pushIndex(centerIndex)

    const maxForward = Math.min(FORWARD_BUFFER_FRAMES, count - 1)
    for (let step = 1; step <= maxForward; step += 1) {
      const next = centerIndex + step
      if (next < count) {
        pushIndex(next)
      } else if (loop.value) {
        pushIndex(next % count)
      } else {
        break
      }
    }

    const maxBackward = Math.min(BACKWARD_BUFFER_FRAMES, count - 1)
    for (let step = 1; step <= maxBackward; step += 1) {
      const prev = centerIndex - step
      if (prev >= 0) {
        pushIndex(prev)
      } else if (loop.value) {
        pushIndex(((prev % count) + count) % count)
      } else {
        break
      }
    }

    return ordered
  }

  function isWarmupReady(): boolean {
    const count = scopedPages.value.length
    if (count === 0) return false
    const essential = getEssentialIndices()
    const warmupFrames =
      fps.value <= LOW_FPS_WARMUP_THRESHOLD ? WARMUP_FRAMES_LOW_FPS : WARMUP_FRAMES_HIGH_FPS
    const targetWarmup = loop.value
      ? Math.min(warmupFrames, count)
      : Math.min(warmupFrames, count - currentIndex.value)
    let checkIndex = currentIndex.value
    for (let step = 0; step < targetWarmup; step += 1) {
      if (failedIndices.has(checkIndex)) {
        // 遇到坏帧不死等预热，让主循环按正常节奏推进或展示重试提示
        return step > 0 || frameCache.has(currentIndex.value)
      }
      if (!frameCache.has(checkIndex)) {
        // 非必需预热帧若加上估算像素已超出显存预算上限，scheduleLoads 不会再载入它，直接放行防死锁
        if (
          !essential.has(checkIndex) &&
          getTotalCachedPixels() + estimateFramePixels(checkIndex) > pixelBudget.value
        ) {
          return true
        }
        return false
      }
      const next = getNextIndex(checkIndex)
      if (next === null) break
      checkIndex = next
    }
    return true
  }

  function setActiveFrame(index: number, frame: DecodedFrame): void {
    activeFrame.value = frame
    activeFrameIndex = index
  }

  function displayFrameIfCached(index: number): boolean {
    const cached = frameCache.get(index)
    if (!cached) return false
    setActiveFrame(index, cached)
    return true
  }

  function evictOutsideWindow(keepSet: Set<number>): void {
    for (const [cachedIndex, frame] of frameCache.entries()) {
      if (!keepSet.has(cachedIndex) && cachedIndex !== activeFrameIndex) {
        frame.close?.()
        frameCache.delete(cachedIndex)
      }
    }
    for (const [inflightIndex, entry] of inflightMap.entries()) {
      if (!keepSet.has(inflightIndex)) {
        entry.controller.abort()
        inflightMap.delete(inflightIndex)
      }
    }
  }

  function scheduleLoads(): void {
    if (isInactive() || scopedPages.value.length === 0) return
    const scrubbing = isScrubbing()
    const windowOrder = scrubbing ? [currentIndex.value] : computeWindowOrder(currentIndex.value)
    const keepSet = new Set(windowOrder)
    if (scrubbing) {
      // 拖拽中仅中止过期在途请求、保留已有缓存以便来回拖动即时命中
      for (const [inflightIndex, entry] of inflightMap.entries()) {
        if (!keepSet.has(inflightIndex)) {
          entry.controller.abort()
          inflightMap.delete(inflightIndex)
        }
      }
    } else {
      evictOutsideWindow(keepSet)
      trimCacheToPixelBudget(windowOrder)
    }

    const essential = getEssentialIndices()
    let reservedPixels = getTotalCachedPixels()
    for (const inflightIndex of inflightMap.keys()) {
      reservedPixels += estimateFramePixels(inflightIndex)
    }

    let inflightUncached = 0
    for (const entry of inflightMap.values()) {
      if (entry.uncached) inflightUncached += 1
    }

    for (const targetIndex of windowOrder) {
      if (inflightMap.size >= MAX_CONCURRENT_CACHED_LOADS) break
      if (
        frameCache.has(targetIndex) ||
        inflightMap.has(targetIndex) ||
        failedIndices.has(targetIndex)
      ) {
        continue
      }
      const estimatedPixels = estimateFramePixels(targetIndex)
      if (!essential.has(targetIndex) && reservedPixels + estimatedPixels > pixelBudget.value) {
        continue
      }
      const uncached = isUncachedRemoteIndex(targetIndex)
      if (uncached && inflightUncached >= MAX_CONCURRENT_UNCACHED_LOADS) {
        continue
      }
      const url = buildFrameUrl(targetIndex)
      if (!url) continue

      const controller = new AbortController()
      const entry: InflightEntry = { controller, uncached }
      const epochAtStart = bufferEpoch
      inflightMap.set(targetIndex, entry)
      reservedPixels += estimatedPixels
      if (uncached) inflightUncached += 1

      void frameLoader(url, controller.signal)
        .then((decoded) => {
          if (inflightMap.get(targetIndex) === entry) {
            inflightMap.delete(targetIndex)
          }
          if (isInactive() || epochAtStart !== bufferEpoch || controller.signal.aborted) {
            decoded.close?.()
            return
          }
          const currentOrder = computeWindowOrder(currentIndex.value)
          const currentWindow = new Set(currentOrder)
          if (!currentWindow.has(targetIndex) && targetIndex !== currentIndex.value) {
            decoded.close?.()
            return
          }
          const existing = frameCache.get(targetIndex)
          if (existing && existing !== decoded) {
            existing.close?.()
          }
          frameCache.set(targetIndex, decoded)
          if (targetIndex === currentIndex.value) {
            setActiveFrame(targetIndex, decoded)
          }

          trimCacheToPixelBudget(isScrubbing() ? [currentIndex.value] : currentOrder)
          onFrameDecoded(targetIndex)
          scheduleLoads()
        })
        .catch((error: unknown) => {
          if (inflightMap.get(targetIndex) === entry) {
            inflightMap.delete(targetIndex)
          }
          if (
            isInactive() ||
            epochAtStart !== bufferEpoch ||
            controller.signal.aborted ||
            isAbortError(error)
          ) {
            return
          }
          failedIndices.add(targetIndex)
          onFrameError(targetIndex)
          scheduleLoads()
        })
    }
  }

  function clearAllBuffers(): void {
    bufferEpoch += 1
    for (const entry of inflightMap.values()) {
      entry.controller.abort()
    }
    inflightMap.clear()
    for (const frame of frameCache.values()) {
      frame.close?.()
    }
    frameCache.clear()
    failedIndices.clear()
    activeFrame.value = null
    activeFrameIndex = null
  }

  return {
    activeFrame,
    getNextIndex,
    hasCachedFrame: (index: number) => frameCache.has(index),
    getCachedFrame: (index: number) => frameCache.get(index),
    hasFailedFrame: (index: number) => failedIndices.has(index),
    clearFailedFrame: (index: number) => {
      failedIndices.delete(index)
    },
    setActiveFrame,
    displayFrameIfCached,
    isWarmupReady,
    scheduleLoads,
    clearAllBuffers,
  }
}
