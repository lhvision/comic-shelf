/**
 * @file useFramePlaybackPrefs.ts
 * @description 阅读器逐帧播放按本帧率偏好存储与纯函数工具（ADR 0048）。
 *
 * 核心职责：
 * 1. 帧率钳位（`1–60 fps`）与预设档位步进；
 * 2. 按归一化用户身份隔离 `localStorage` 键名（未认证与 `direct:` 单本沙箱禁止落盘）；
 * 3. 全局单例有界 LRU（上限 100 本）按本记忆帧率，与排版覆盖及后端 `album.json` 彻底隔离。
 */

import { computed } from 'vue'
import { createGlobalState } from '@vueuse/core'
import { onAuthSuccess, onSessionReset } from '@/api/core/http'
import { normalizeStorageUserKey, useAuth } from '@/composables/useAuth'
import { useNamespacedStorage } from '@/composables/useNamespacedStorage'

/** 预设帧率档位（fps） */
export const FRAME_PLAYBACK_FPS_PRESETS = [0.5, 1, 1.5, 2, 3, 4] as const
/** 默认帧率（fps） */
export const DEFAULT_FRAME_PLAYBACK_FPS = 1
/** 允许的最低自定义帧率（fps） */
export const MIN_FRAME_PLAYBACK_FPS = 0.5
/** 允许的最高自定义帧率（fps） */
export const MAX_FRAME_PLAYBACK_FPS = 8
/** 按本隔离的帧率偏好 localStorage 键名 */
export const FRAME_PLAYBACK_FPS_STORAGE_KEY = 'comic-shelf:frame-playback-fps:v1'
/** 按本帧率偏好有界 LRU 缓存上限 */
export const MAX_FRAME_PLAYBACK_PREF_ENTRIES = 100

/**
 * 归一化帧率数值：仅信任有限数值，保留 1 位小数并钳位至 `0.5..8`，其余回落默认 `1 fps`。
 *
 * @param value 外部或存储中的原始值
 * @returns 合法帧率（最多 1 位小数）
 */
export function clampFramePlaybackFps(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_FRAME_PLAYBACK_FPS
  }
  const rounded = Math.round(value * 10) / 10
  return Math.min(MAX_FRAME_PLAYBACK_FPS, Math.max(MIN_FRAME_PLAYBACK_FPS, rounded))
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
    const maxPreset = FRAME_PLAYBACK_FPS_PRESETS[FRAME_PLAYBACK_FPS_PRESETS.length - 1] ?? 4
    return higher ?? Math.max(safeFps, maxPreset)
  }
  for (let idx = FRAME_PLAYBACK_FPS_PRESETS.length - 1; idx >= 0; idx -= 1) {
    const preset = FRAME_PLAYBACK_FPS_PRESETS[idx]
    if (preset !== undefined && preset < safeFps) {
      return preset
    }
  }
  return FRAME_PLAYBACK_FPS_PRESETS[0] ?? 0.5
}

/**
 * 拼装按本帧率偏好的稳定作品键（`source:sourceId`）。
 *
 * @param source 图源标识
 * @param sourceId 作品编号
 * @returns 作品键；任一字段为空时返回 `null`
 */
export function makeFramePlaybackComicKey(source: string, sourceId: string): string | null {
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
