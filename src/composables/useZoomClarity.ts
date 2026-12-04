/**
 * @file useZoomClarity.ts
 * @description 阅读器按本隔离的「画页清晰度增强」偏好状态机（ADR 0042 Track B1）。
 *
 * 领域契约（GLOSSARY.md / ADR 0042）：
 * 1. 全局默认关闭（`'off'`），仅对低清或重压缩发软作品按本显式开启，绝不拖累原生高清本；
 * 2. 独立持久化于 `CLARITY_STORAGE_KEY` 有界 LRU 字典（上限 100 本），与 `useReaderSettings.ts` 的
 *    排版单本覆盖（`OVERRIDES_KEY`）彻底物理隔离——切换清晰度档位绝不触发排版 7 字段从全局基线分叉；
 * 3. 提供「关 / 柔和 / 清晰」三档切换与单本低清宽度阈值（`<= 900px`）判定工具。
 */

import { computed, ref } from 'vue'
import { createGlobalState, useLocalStorage } from '@vueuse/core'

/** 画页清晰度增强三档级别：关 / 柔和（默认开启档）/ 清晰 */
export type ClarityLevel = 'off' | 'soft' | 'sharp'

/** 非关闭态清晰度档位（仅非默认档落盘，节省存储槽位） */
export type ActiveClarityLevel = Exclude<ClarityLevel, 'off'>

/** 按本隔离清晰度偏好的独立 localStorage key（严禁混入 `OVERRIDES_KEY`） */
export const CLARITY_STORAGE_KEY = 'comic-shelf:reader-clarity:v1'

/** 按本清晰度偏好最大有界 LRU 缓存条目 */
export const MAX_CLARITY_ENTRIES = 100

/** 触发低清画页非侵入式轻提示的自然宽度阈值（单位：px） */
export const LOW_RES_WIDTH_THRESHOLD = 900

/** 画页清晰度三档静态选项（与 `GLOSSARY.md` / ADR 0042 文案对齐） */
export const CLARITY_OPTIONS: ReadonlyArray<{ value: ClarityLevel; label: string }> = [
  { value: 'off', label: '关' },
  { value: 'soft', label: '柔和' },
  { value: 'sharp', label: '清晰' },
]

const CLARITY_CYCLE_ORDER: readonly ClarityLevel[] = ['off', 'soft', 'sharp']

/**
 * 归一化清晰度取值：仅信任合法枚举，非法/脏数据安全回落至 `'off'`。
 */
export function normalizeClarityLevel(value: unknown): ClarityLevel {
  if (value === 'soft' || value === 'sharp') {
    return value
  }
  return 'off'
}

/**
 * 判定指定画页自然像素宽度是否命中低清阈值（`0 < w <= 900`）。
 */
export function isLowResPageWidth(width?: number | null): boolean {
  return (
    typeof width === 'number' &&
    Number.isFinite(width) &&
    width > 0 &&
    width <= LOW_RES_WIDTH_THRESHOLD
  )
}

/**
 * 构造统一的单本清晰度键（与 `useReaderSettings.ts` 的 `source:sourceId` 约定对齐）。
 */
export function makeClarityComicKey(source: string, sourceId: string): string | null {
  const s = source.trim()
  const sid = sourceId.trim()
  return s && sid ? `${s}:${sid}` : null
}

/**
 * 全局单例的画页清晰度增强偏好状态机（VueUse `createGlobalState`）。
 *
 * - `activeComicKey`：当前活跃阅读的作品标识（如 `jm:12345`，无则为 `null`）
 * - `clarityLevel`：当前活跃作品的清晰度档位（默认 `'off'`）
 * - `isClarityEnabled`：当前是否已开启清晰度增强（`clarityLevel !== 'off'`）
 * - `setActiveComic`：同步当前打开的作品键（切本或退出时传 `null`）
 * - `setClarityLevel`：为当前活跃作品设定清晰度档位（独立写入 LRU 映射，绝不触碰 `useReaderSettings`）
 * - `cycleClarity`：按 `off → soft → sharp → off` 循环切换档位
 * - `clearClarity`：清除指定作品（或当前活跃作品）的持久化清晰度记录并复位为 `'off'`
 */
export const useZoomClarity = createGlobalState(() => {
  const clarityMap = useLocalStorage<Record<string, ActiveClarityLevel>>(
    CLARITY_STORAGE_KEY,
    {},
    {
      flush: 'sync',
      listenToStorageChanges: false,
      onError: (e) => {
        console.error('USE_STORAGE_CLARITY_ERROR:', e)
      },
    },
  )

  const activeComicKey = ref<string | null>(null)
  const transientLevel = ref<ClarityLevel>('off')

  const clarityLevel = computed<ClarityLevel>(() => {
    const key = activeComicKey.value
    if (!key) {
      return transientLevel.value
    }
    return normalizeClarityLevel(clarityMap.value[key])
  })

  const isClarityEnabled = computed<boolean>(() => clarityLevel.value !== 'off')

  /** 维护按本清晰度有界 LRU 字典写入，超限时淘汰最早写入条目 */
  function writeComicClarity(key: string, level: ClarityLevel) {
    const current = { ...clarityMap.value }
    delete current[key]

    if (level !== 'off') {
      current[key] = level
      const keys = Object.keys(current)
      if (keys.length > MAX_CLARITY_ENTRIES) {
        for (let i = 0; i < keys.length - MAX_CLARITY_ENTRIES; i++) {
          const evictKey = keys[i]
          if (evictKey) {
            delete current[evictKey]
          }
        }
      }
    }

    clarityMap.value = current
  }

  /**
   * 同步当前正在阅读的漫画标识（传入 `null` 或空串表示退出阅读上下文）。
   */
  function setActiveComic(key: string | null) {
    const normalized = typeof key === 'string' && key.trim() ? key.trim() : null
    activeComicKey.value = normalized
    transientLevel.value = 'off'
  }

  /**
   * 设定当前作品的清晰度增强档位。
   */
  function setClarityLevel(level: ClarityLevel) {
    const safeLevel = normalizeClarityLevel(level)
    const key = activeComicKey.value
    if (!key) {
      transientLevel.value = safeLevel
      return
    }
    writeComicClarity(key, safeLevel)
  }

  /**
   * 循环切换清晰度档位：`off → soft → sharp → off`。
   */
  function cycleClarity(): ClarityLevel {
    const idx = CLARITY_CYCLE_ORDER.indexOf(clarityLevel.value)
    const next = CLARITY_CYCLE_ORDER[(idx + 1) % CLARITY_CYCLE_ORDER.length] ?? 'off'
    setClarityLevel(next)
    return next
  }

  /**
   * 清除指定作品（缺省为当前活跃作品）的清晰度持久化偏好并复位为 `'off'`。
   */
  function clearClarity(key?: string) {
    const targetKey = typeof key === 'string' ? key.trim() : activeComicKey.value
    if (!targetKey) {
      transientLevel.value = 'off'
      return
    }
    if (clarityMap.value[targetKey] !== undefined) {
      const next = { ...clarityMap.value }
      delete next[targetKey]
      clarityMap.value = next
    }
    if (!key || targetKey === activeComicKey.value) {
      transientLevel.value = 'off'
    }
  }

  return {
    activeComicKey,
    clarityLevel,
    isClarityEnabled,
    setActiveComic,
    setClarityLevel,
    cycleClarity,
    clearClarity,
  }
})
