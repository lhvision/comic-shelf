/**
 * @file useFramePlayback.ts
 * @description 阅读器逐帧播放（Frame Playback）引擎与按本帧率偏好状态机（ADR 0048）。
 *
 * 核心职责：
 * 1. 按本隔离的 FPS 偏好（`useFramePlaybackPrefs`）：独立有界 LRU 字典（上限 100 本），
 *    遵循用户命名空间与单本沙箱隔离契约，不污染排版单本覆盖与后端 `album.json`；
 * 2. 固定时间步长帧调度（`useRafFn`）：按 `1000 / fps` 累加器精确推进，避免 `setInterval` 漂移；
 * 3. 有界预解码滑动窗口：非响应式 `Map` 存放 `ImageBitmap` / `HTMLImageElement`（规避 Proxy 开销），
 *    滑出窗口即刻调用 `.close()` 回收显存并中止过期请求，防止 900+ 页作品 OOM；
 * 4. 缓冲保帧与远端未存档限流：遇未就绪帧保持上帧定格并置缓冲态（不闪白、不丢帧）；
 *    依据 `PageRecord.cached` 对未存档远端画页自动收敛并发，防图源风控；
 * 5. 系统级生命周期协同：`useDocumentVisibility` 切后台自动暂停、`useWakeLock` 播放防息屏、
 *    `tryOnScopeDispose` 兜底释放全部位图与网络请求。
 */

import { computed, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import {
  createGlobalState,
  tryOnScopeDispose,
  useDevicePixelRatio,
  useDocumentVisibility,
  useEventListener,
  useMediaQuery,
  useRafFn,
  useWakeLock,
} from '@vueuse/core'
import { pageFileUrl } from '@/api/client'
import { onAuthSuccess, onSessionReset } from '@/api/core/http'
import { normalizeStorageUserKey, useAuth } from '@/composables/useAuth'
import { useNamespacedStorage } from '@/composables/useNamespacedStorage'
import type { PageRecord } from '@/types'

/** 预设帧率档位（fps） */
export const FRAME_PLAYBACK_FPS_PRESETS = [4, 8, 12, 15, 24, 30] as const
/** 默认帧率（fps） */
export const DEFAULT_FRAME_PLAYBACK_FPS = 12
/** 允许的最低自定义帧率（fps） */
export const MIN_FRAME_PLAYBACK_FPS = 1
/** 允许的最高自定义帧率（fps） */
export const MAX_FRAME_PLAYBACK_FPS = 60
/** 按本隔离的帧率偏好 localStorage 键名 */
export const FRAME_PLAYBACK_FPS_STORAGE_KEY = 'comic-shelf:frame-playback-fps:v1'
/** 按本帧率偏好有界 LRU 缓存上限 */
export const MAX_FRAME_PLAYBACK_PREF_ENTRIES = 100

const FORWARD_BUFFER_FRAMES = 20
const BACKWARD_BUFFER_FRAMES = 4
const WARMUP_FRAMES = 6
const MAX_CONCURRENT_CACHED_LOADS = 5
const MAX_CONCURRENT_UNCACHED_LOADS = 2
const MAX_RAF_DELTA_MS = 250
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
  /** 显式释放底层位图显存（`ImageBitmap.close`） */
  readonly close?: () => void
}

/** 单帧加载解码器签名（便于测试注入桩实现） */
export type FrameLoader = (url: string, signal: AbortSignal) => Promise<DecodedFrame>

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
 * 归一化帧率数值：仅信任有限数值并四舍五入钳位至 `1..60`，其余回落默认 `12 fps`。
 *
 * @param value 外部或存储中的原始值
 * @returns 合法整数帧率
 */
export function clampFramePlaybackFps(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_FRAME_PLAYBACK_FPS
  }
  return Math.min(MAX_FRAME_PLAYBACK_FPS, Math.max(MIN_FRAME_PLAYBACK_FPS, Math.round(value)))
}

/**
 * 按方向在预设帧率档位间步进（供键盘 `↑` / `↓` 快捷调速使用）。
 *
 * @param currentFps 当前帧率
 * @param direction `1` 升档，`-1` 降档
 * @returns 目标预设帧率
 */
export function stepFramePlaybackFpsPreset(currentFps: number, direction: 1 | -1): number {
  const safeFps = clampFramePlaybackFps(currentFps)
  if (direction > 0) {
    const higher = FRAME_PLAYBACK_FPS_PRESETS.find((preset) => preset > safeFps)
    return higher ?? FRAME_PLAYBACK_FPS_PRESETS[FRAME_PLAYBACK_FPS_PRESETS.length - 1] ?? 30
  }
  for (let idx = FRAME_PLAYBACK_FPS_PRESETS.length - 1; idx >= 0; idx -= 1) {
    const preset = FRAME_PLAYBACK_FPS_PRESETS[idx]
    if (preset !== undefined && preset < safeFps) {
      return preset
    }
  }
  return FRAME_PLAYBACK_FPS_PRESETS[0] ?? 4
}

function makeFramePlaybackComicKey(source: string, sourceId: string): string | null {
  const trimmedSource = source.trim()
  const trimmedId = sourceId.trim()
  return trimmedSource && trimmedId ? `${trimmedSource}:${trimmedId}` : null
}

/**
 * 按归一化后的用户身份生成按本帧率偏好的 localStorage 键名。
 * 未认证或单本直达沙箱（`direct:`）返回 `null`，禁止落盘作品标识或跨租户读写。
 */
export function getFramePlaybackFpsStorageKey(
  userId?: string | null,
  role?: 'admin' | 'guest' | 'unauthorized',
  isAuthRequired = true,
): string | null {
  if (role === 'unauthorized') return null
  const normalized = normalizeStorageUserKey(userId)
  if (normalized.startsWith('direct:')) return null
  if (!isAuthRequired) return FRAME_PLAYBACK_FPS_STORAGE_KEY
  if (normalized === 'default') {
    return role === 'guest'
      ? `${FRAME_PLAYBACK_FPS_STORAGE_KEY}:guest:anon`
      : FRAME_PLAYBACK_FPS_STORAGE_KEY
  }
  return `${FRAME_PLAYBACK_FPS_STORAGE_KEY}:${normalized}`
}

function parseFpsMap(raw: string | null): Record<string, number> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const cleaned: Record<string, number> = {}
    for (const [entryKey, entryValue] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof entryValue === 'number' && Number.isFinite(entryValue)) {
        cleaned[entryKey] = clampFramePlaybackFps(entryValue)
      }
    }
    return cleaned
  } catch (error) {
    console.error('USE_STORAGE_FRAME_FPS_ERROR:', error)
    return {}
  }
}

function logFpsStorageError(error: unknown): void {
  console.error('USE_STORAGE_FRAME_FPS_ERROR:', error)
}

/**
 * 全局单例的按本逐帧播放 FPS 偏好存储（VueUse `createGlobalState`）。
 * 与排版设置（`OVERRIDES_KEY`）及后端 `album.json` 彻底隔离。
 */
export const useFramePlaybackPrefs = createGlobalState(() => {
  const { userId, role, authenticated, authRequired, isDirectPass } = useAuth()
  const storageKey = computed<string | null>(() => {
    if (!authenticated.value || role.value === 'unauthorized' || isDirectPass.value) return null
    return getFramePlaybackFpsStorageKey(userId.value, role.value, authRequired.value)
  })

  const {
    data: fpsMap,
    reload: reloadPrefs,
    clearMemory,
  } = useNamespacedStorage<Record<string, number>>({
    key: storageKey,
    defaultValue: () => ({}),
    parse: parseFpsMap,
    onError: logFpsStorageError,
  })

  onSessionReset(() => {
    clearMemory()
  })

  onAuthSuccess(() => {
    reloadPrefs()
  })

  function getComicFps(comicKey: string | null): number {
    if (!comicKey) return DEFAULT_FRAME_PLAYBACK_FPS
    const map = fpsMap.value
    return Object.hasOwn(map, comicKey)
      ? clampFramePlaybackFps(map[comicKey])
      : DEFAULT_FRAME_PLAYBACK_FPS
  }

  function setComicFps(comicKey: string | null, nextFps: number): number {
    const clamped = clampFramePlaybackFps(nextFps)
    if (!comicKey) return clamped
    const current = { ...fpsMap.value }
    delete current[comicKey]
    current[comicKey] = clamped
    const keys = Object.keys(current)
    if (keys.length > MAX_FRAME_PLAYBACK_PREF_ENTRIES) {
      for (let idx = 0; idx < keys.length - MAX_FRAME_PLAYBACK_PREF_ENTRIES; idx += 1) {
        const evictKey = keys[idx]
        if (evictKey) {
          delete current[evictKey]
        }
      }
    }
    fpsMap.value = current
    return clamped
  }

  return {
    getComicFps,
    setComicFps,
  }
})

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function loadHtmlImage(url: string, signal: AbortSignal): Promise<DecodedFrame> {
  return new Promise<DecodedFrame>((resolve, reject) => {
    if (signal.aborted) {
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
        reject(new DOMException('Aborted', 'AbortError'))
        return
      }
      resolve({
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
      })
    }

    image.onerror = () => {
      cleanup()
      reject(new Error(`Failed to load frame image: ${url}`))
    }

    image.src = url
  })
}

async function defaultFrameLoader(url: string, signal: AbortSignal): Promise<DecodedFrame> {
  if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
    const response = await fetch(url, { signal, credentials: 'same-origin' })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} loading frame`)
    }
    const blob = await response.blob()
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    try {
      const bitmap = await createImageBitmap(blob)
      if (signal.aborted) {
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
      if (isAbortError(error) || signal.aborted) {
        throw error
      }
      // 回退至 HTMLImageElement 解码路径
    }
  }
  return loadHtmlImage(url, signal)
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
    frameLoader = defaultFrameLoader,
    maxCachedPixels,
  } = options

  const { getComicFps, setComicFps } = useFramePlaybackPrefs()
  const documentVisibility = useDocumentVisibility()
  const wakeLock = useWakeLock()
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
  const activeFrame = shallowRef<DecodedFrame | null>(null)

  /** 是否包含尚未服务端存档的远端画页（用于控制条温和提示与并发限流） */
  const hasUncachedRemotePages = computed(() => {
    if (toValue(source) === 'local') return false
    const records = toValue(pageRecords)
    if (!records || records.size === 0) return false
    return scopedPages.value.some((page) => records.get(page)?.cached === false)
  })

  // 非响应式解码缓存与并发请求表，避免 Vue Proxy 包装 ImageBitmap 或高频触发表更新
  const frameCache = new Map<number, DecodedFrame>()
  const inflightMap = new Map<number, { controller: AbortController; uncached: boolean }>()
  const failedIndices = new Set<number>()

  let activeFrameIndex: number | null = null
  let accumulatorMs = 0
  let warmingUp = false
  let scrubbing = false
  let disposed = false
  let sessionReset = false
  let bufferEpoch = 0
  let lastCommittedPage: number | null = null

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

  function getNextIndex(fromIndex: number): number | null {
    const count = totalFrames.value
    if (count <= 1) return null
    if (fromIndex + 1 < count) return fromIndex + 1
    return loop.value ? 0 : null
  }

  function computeWindowOrder(centerIndex: number): number[] {
    const count = totalFrames.value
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
    const count = totalFrames.value
    if (count === 0) return false
    // 若已达显存像素预算上限且当前帧及下一帧已就绪（如超高分条漫），立即放行防预热死锁
    if (getTotalCachedPixels() >= pixelBudget.value) {
      const next = getNextIndex(currentIndex.value)
      const hasCurrent = frameCache.has(currentIndex.value) || failedIndices.has(currentIndex.value)
      const hasNext = next === null || frameCache.has(next) || failedIndices.has(next)
      if (hasCurrent && hasNext) {
        return true
      }
    }
    const targetWarmup = loop.value
      ? Math.min(WARMUP_FRAMES, count)
      : Math.min(WARMUP_FRAMES, count - currentIndex.value)
    let checkIndex = currentIndex.value
    for (let step = 0; step < targetWarmup; step += 1) {
      if (failedIndices.has(checkIndex)) {
        // 遇到坏帧不死等预热，让主循环按正常节奏推进或展示重试提示
        return step > 0 || frameCache.has(currentIndex.value)
      }
      if (!frameCache.has(checkIndex)) {
        return false
      }
      const next = getNextIndex(checkIndex)
      if (next === null) break
      checkIndex = next
    }
    return true
  }

  function displayFrameIfCached(index: number): boolean {
    const cached = frameCache.get(index)
    if (!cached) return false
    activeFrame.value = cached
    activeFrameIndex = index
    currentFrameError.value = false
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
    if (disposed || sessionReset || totalFrames.value === 0) return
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
      const epochAtStart = bufferEpoch
      inflightMap.set(targetIndex, { controller, uncached })
      reservedPixels += estimatedPixels
      if (uncached) inflightUncached += 1

      void frameLoader(url, controller.signal)
        .then((decoded) => {
          inflightMap.delete(targetIndex)
          if (
            disposed ||
            sessionReset ||
            epochAtStart !== bufferEpoch ||
            controller.signal.aborted
          ) {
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
            activeFrame.value = decoded
            activeFrameIndex = targetIndex
            currentFrameError.value = false
            if (!playing.value || !warmingUp) {
              buffering.value = false
            }
          }

          trimCacheToPixelBudget(scrubbing ? [currentIndex.value] : currentOrder)

          if (playing.value && warmingUp && isWarmupReady()) {
            warmingUp = false
            buffering.value = false
            accumulatorMs = 0
          }

          scheduleLoads()
        })
        .catch((error: unknown) => {
          inflightMap.delete(targetIndex)
          if (
            disposed ||
            epochAtStart !== bufferEpoch ||
            controller.signal.aborted ||
            isAbortError(error)
          ) {
            return
          }
          failedIndices.add(targetIndex)
          if (targetIndex === currentIndex.value) {
            currentFrameError.value = true
            buffering.value = false
            if (playing.value) {
              pause()
            }
          }
          scheduleLoads()
        })
    }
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

      const nextFrame = frameCache.get(nextIndex)
      if (nextFrame) {
        currentIndex.value = nextIndex
        activeFrame.value = nextFrame
        activeFrameIndex = nextIndex
        currentFrameError.value = false
        buffering.value = false
        accumulatorMs = Math.min(accumulatorMs - frameDurationMs, frameDurationMs)
        scheduleLoads()
        return
      }

      if (failedIndices.has(nextIndex)) {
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
    failedIndices.delete(currentIndex.value)
    currentFrameError.value = false
    playing.value = true
    accumulatorMs = 0
    warmingUp = !isWarmupReady()
    buffering.value = warmingUp || !frameCache.has(currentIndex.value)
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
    if (frameCache.has(currentIndex.value)) {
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
    failedIndices.delete(clamped)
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
    failedIndices.delete(currentIndex.value)
    currentFrameError.value = false
    buffering.value = true
    scheduleLoads()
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

  watch(
    () => [toValue(source), toValue(sourceId), scopedPages.value] as const,
    () => {
      pause(false)
      clearAllBuffers()
      lastCommittedPage = null
      fps.value = getComicFps(comicKey.value)
      currentIndex.value = resolveIndexForPage(toValue(initialPage))
      buffering.value = totalFrames.value > 0
      currentFrameError.value = false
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
