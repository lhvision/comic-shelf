/**
 * @file srResultCache.ts
 * @description 端侧 AI 画页高清修复（ADR 0042 Track C）内存级有界压缩 Blob LRU 缓存。
 *
 * 核心契约：
 * 1. **零空闲显存驻留**：仅缓存 Worker 异步编码后的轻量压缩 `Blob`（WebP / JPEG），绝不常驻 40–56 MB
 *    未压缩 `ImageBitmap` 或 `GPUTexture`，空闲态 VRAM 占用恒为 0；
 * 2. **双维度有界淘汰**：同时受字节数与条目数双上限约束（桌面 24 MiB / 16 页；粗指针移动端 10 MiB / 6 页），
 *    命中即刷新 LRU 尾序，超限按最久未用驱逐；
 * 3. **内容与版本自失效**：缓存键绑定会话身份、归一化画页 URL（保留 `?v=` 缓存穿透版本，剥离瞬态 `?retry=`）、
 *    原图自然宽高、裁剪模式/覆盖区与自托管 `.onnx` 哈希 URL；
 * 4. **严格鉴权隔离**：注册全局 `onSessionReset()` 回调，登出、401 或跨角色身份切换时同步清空全部缓存，
 *    未认证态（`unauthorized`）一律跳过读写。
 */

import srModelUrl from '@/assets/models/2x_ModernSpanimationV1.onnx?url'
import { onSessionReset } from '@/api/core/http'
import { round } from '@/utils/math'
import { isCoarsePointerDevice } from '@/utils/rcasLifecycle'
import type { NormalizedUvRect } from '@/utils/canvasBackingGuard'
import { isSrcRectCovered, type SrSourceCropMode } from '@/utils/tileSrMath'

/** 当前构建绑定的自托管 2× 超分模型 URL（含生产内容哈希，用于自动隔离模型版本升级） */
export const SR_MODEL_URL = srModelUrl

/** 桌面端内存压缩超分结果 LRU 字节上限（24 MiB） */
export const SR_RESULT_CACHE_DESKTOP_MAX_BYTES = 24 * 1024 * 1024

/** 桌面端内存压缩超分结果 LRU 条目上限 */
export const SR_RESULT_CACHE_DESKTOP_MAX_ENTRIES = 16

/** 移动端粗指针设备内存压缩超分结果 LRU 字节上限（10 MiB） */
export const SR_RESULT_CACHE_COARSE_MAX_BYTES = 10 * 1024 * 1024

/** 移动端粗指针设备内存压缩超分结果 LRU 条目上限 */
export const SR_RESULT_CACHE_COARSE_MAX_ENTRIES = 6

/** 单条内存缓存的 2× 压缩超分结果 */
export interface SrCachedResultEntry {
  /** 唯一缓存键（会话身份 + 画页身份 + 模式 + 覆盖区 + 模型 URL） */
  readonly key: string
  /** 归属会话身份指纹（来自 `normalizeSessionIdentity`） */
  readonly sessionIdentity: string
  /** 归一化画页标识（`normalizedUrl|naturalWxnaturalH`） */
  readonly imageIdentity: string
  /** 超分裁剪模式（整页或过扫描视口裁剪） */
  readonly mode: SrSourceCropMode
  /** 该 2× 结果在原图 `[0..1]` 坐标系中的覆盖矩形 */
  readonly coverageNorm: NormalizedUvRect
  /** 生成该结果时所用的模型 URL */
  readonly modelUrl: string
  /** Worker 异步编码后的压缩图像 `Blob` */
  readonly blob: Blob
  /** `blob.size` 字节数 */
  readonly byteSize: number
}

/** 写入缓存条目入参 */
export interface PutSrCachedResultInput {
  readonly key: string
  readonly sessionIdentity: string
  readonly imageIdentity: string
  readonly mode: SrSourceCropMode
  readonly coverageNorm: NormalizedUvRect
  readonly modelUrl?: string
  readonly blob: Blob
}

/** 覆盖区缓存检索入参 */
export interface FindCoveringSrCachedResultParams {
  readonly sessionIdentity: string
  readonly imageIdentity: string
  readonly srcRect: NormalizedUvRect
  readonly modelUrl?: string
}

/** 内存缓存键构造入参 */
export interface BuildSrResultCacheKeyParams {
  readonly sessionIdentity: string
  readonly imageIdentity: string
  readonly mode: SrSourceCropMode
  readonly coverageNorm: NormalizedUvRect
  readonly modelUrl?: string
}

const cacheEntries = new Map<string, SrCachedResultEntry>()
let totalCachedBytes = 0

function isValidSessionIdentity(sessionIdentity: string): boolean {
  const trimmed = sessionIdentity.trim()
  return Boolean(trimmed) && trimmed !== 'unauthorized'
}

function getCacheBudget(): { maxBytes: number; maxEntries: number } {
  if (isCoarsePointerDevice()) {
    return {
      maxBytes: SR_RESULT_CACHE_COARSE_MAX_BYTES,
      maxEntries: SR_RESULT_CACHE_COARSE_MAX_ENTRIES,
    }
  }
  return {
    maxBytes: SR_RESULT_CACHE_DESKTOP_MAX_BYTES,
    maxEntries: SR_RESULT_CACHE_DESKTOP_MAX_ENTRIES,
  }
}

/**
 * 归一化画页源图 URL：剥离瞬态重试查询参数 `?retry=`，保留 `?v=` 重装/分组版本参数。
 */
export function normalizeSrImageUrl(rawUrl: string): string {
  if (!rawUrl) return ''
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
    return rawUrl
  }
  const parsed = URL.parse(rawUrl, 'http://localhost')
  if (!parsed) return rawUrl
  parsed.searchParams.delete('retry')
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return parsed.toString()
  }
  return `${parsed.pathname}${parsed.search}`
}

/**
 * 构造画页稳定身份标识（归一化 URL + 原图自然像素宽高）。
 */
export function buildSrImageIdentity(
  img: Pick<HTMLImageElement, 'currentSrc' | 'src' | 'naturalWidth' | 'naturalHeight'>,
): string {
  const normalizedUrl = normalizeSrImageUrl(img.currentSrc || img.src)
  return `${normalizedUrl}|${img.naturalWidth}x${img.naturalHeight}`
}

/**
 * 构造包含会话身份、画页标识、裁剪覆盖区与模型 URL 的复合缓存键。
 */
export function buildSrResultCacheKey(params: BuildSrResultCacheKeyParams): string {
  const { sessionIdentity, imageIdentity, mode, coverageNorm, modelUrl = SR_MODEL_URL } = params
  return `${sessionIdentity}|${imageIdentity}|${mode}|${round(coverageNorm.sx, 6)},${round(coverageNorm.sy, 6)},${round(coverageNorm.sw, 6)},${round(coverageNorm.sh, 6)}|${modelUrl}`
}

/**
 * 写入一条压缩 2× 超分结果至有界内存 LRU 缓存。
 * 若会话未认证、`blob` 为空或单条体积超出当前设备总预算，则静默跳过并返回 `false`。
 */
export function putSrCachedResult(input: PutSrCachedResultInput): boolean {
  const { key, sessionIdentity, imageIdentity, mode, coverageNorm, blob } = input
  if (!key || !imageIdentity || !isValidSessionIdentity(sessionIdentity)) {
    return false
  }
  const byteSize = typeof blob?.size === 'number' && Number.isFinite(blob.size) ? blob.size : 0
  if (byteSize <= 0) {
    return false
  }

  const { maxBytes, maxEntries } = getCacheBudget()
  if (byteSize > maxBytes) {
    return false
  }

  const existing = cacheEntries.get(key)
  if (existing) {
    totalCachedBytes = Math.max(0, totalCachedBytes - existing.byteSize)
    cacheEntries.delete(key)
  }

  const entry: SrCachedResultEntry = {
    key,
    sessionIdentity,
    imageIdentity,
    mode,
    coverageNorm: { ...coverageNorm },
    modelUrl: input.modelUrl ?? SR_MODEL_URL,
    blob,
    byteSize,
  }
  cacheEntries.set(key, entry)
  totalCachedBytes += byteSize

  while (cacheEntries.size > maxEntries || totalCachedBytes > maxBytes) {
    const oldestKey = cacheEntries.keys().next().value
    if (oldestKey === undefined) break
    const oldest = cacheEntries.get(oldestKey)
    cacheEntries.delete(oldestKey)
    if (oldest) {
      totalCachedBytes = Math.max(0, totalCachedBytes - oldest.byteSize)
    }
  }

  return true
}

/**
 * 按会话身份、画页标识与模型 URL 查找可完整覆盖目标 `srcRect` 的缓存条目（优先返回整页命中），
 * 命中时自动刷新 LRU 活跃序。
 */
export function findCoveringSrCachedResult(
  params: FindCoveringSrCachedResultParams,
): SrCachedResultEntry | null {
  const { sessionIdentity, imageIdentity, srcRect, modelUrl = SR_MODEL_URL } = params
  if (!imageIdentity || !isValidSessionIdentity(sessionIdentity) || cacheEntries.size === 0) {
    return null
  }

  let matched: SrCachedResultEntry | null = null
  for (const entry of cacheEntries.values()) {
    if (
      entry.sessionIdentity !== sessionIdentity ||
      entry.imageIdentity !== imageIdentity ||
      entry.modelUrl !== modelUrl
    ) {
      continue
    }
    if (!isSrcRectCovered(srcRect, entry.coverageNorm)) {
      continue
    }
    if (entry.mode === 'full-page') {
      matched = entry
      break
    }
    matched = entry
  }

  if (!matched) {
    return null
  }

  cacheEntries.delete(matched.key)
  cacheEntries.set(matched.key, matched)
  return matched
}

/**
 * 同步清空全部内存压缩超分结果缓存（登出、401、身份切换或单测隔离时调用）。
 */
export function clearSrResultCache(): void {
  cacheEntries.clear()
  totalCachedBytes = 0
}

/**
 * 读取当前内存压缩超分缓存的条目数与字节占用统计（供监控与单测校验）。
 */
export function getSrResultCacheStats(): { entries: number; totalBytes: number } {
  return {
    entries: cacheEntries.size,
    totalBytes: totalCachedBytes,
  }
}

// 注册全局会话重置监听：登出、401 或跨角色切换时立即同步清空内存中的画页缓存
onSessionReset(() => {
  clearSrResultCache()
})
