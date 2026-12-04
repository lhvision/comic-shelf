/**
 * @file useZoomClarity.ts
 * @description 阅读器按本隔离的四档统一「画页清晰度增强」偏好状态机（ADR 0042 Track B1 / Track C 融合）。
 *
 * 领域契约（GLOSSARY.md / ADR 0042）：
 * 1. 全局默认关闭（`'off'`），仅对低清或重压缩发软作品按本显式开启，绝不拖累原生高清本；
 * 2. 统一四档清晰度（`'off' | 'soft' | 'sharp' | 'ai'`）全部存储于单一按本有界 LRU 字典 `CLARITY_STORAGE_KEY`
 *    （上限 100 本），与 `useReaderSettings.ts` 的排版单本覆盖（`OVERRIDES_KEY`）彻底物理隔离——
 *    切换清晰度绝不触发排版 7 字段从全局基线分叉；
 * 3. `高清修复`（`'ai'`）选项仅在探测到 `WebGPU + shader-f16` 硬件就绪时暴露；若本作此前在支持设备上落盘为 `'ai'`，
 *    在不具备硬件能力的设备上通过 `effectiveClarityLevel` 无感降级渲染 `'soft'`，不覆盖既有持久化偏好；
 * 4. 提供 WebGPU `shader-f16` 能力探针、实时运行态（`aiUpscaleStatus`）与单本低清宽度阈值（`<= 900px`）判定工具。
 */

import { computed, ref } from 'vue'
import { createGlobalState, useLocalStorage } from '@vueuse/core'
import { supportsWebGpuF16 } from '@/composables/useTileUpscaler'

/** 画页清晰度增强统一四档：关 / 柔和（默认开启档）/ 清晰 / 高清修复（仅 WebGPU + shader-f16 设备可见） */
export type ClarityLevel = 'off' | 'soft' | 'sharp' | 'ai'

/** 非关闭态清晰度档位（仅非默认档落盘，节省存储槽位） */
type ActiveClarityLevel = Exclude<ClarityLevel, 'off'>

/** 端侧 AI 画页高清修复实时运行态（供控制条与设置面板呈现非侵入式状态反馈） */
export type AiUpscaleStatus = 'idle' | 'downloading' | 'processing' | 'ready' | 'fallback'

/** 画页清晰度分段选项条目 */
export interface ClarityOption {
  readonly value: ClarityLevel
  readonly label: string
}

/** 按本隔离清晰度偏好的唯一独立 localStorage key（严禁混入 `OVERRIDES_KEY`） */
export const CLARITY_STORAGE_KEY = 'comic-shelf:reader-clarity:v1'

/** 按本清晰度偏好最大有界 LRU 缓存条目 */
export const MAX_CLARITY_ENTRIES = 100

/** 触发低清画页非侵入式轻提示的自然宽度阈值（单位：px） */
export const LOW_RES_WIDTH_THRESHOLD = 900

/** 画页清晰度基础三档静态选项（与 `GLOSSARY.md` / ADR 0042 文案对齐） */
export const CLARITY_OPTIONS: ReadonlyArray<ClarityOption> = [
  { value: 'off', label: '关' },
  { value: 'soft', label: '柔和' },
  { value: 'sharp', label: '清晰' },
]

/** 本机离线 2× 画页高清修复档位选项（仅在 `aiUpscaleSupported` 为 `true` 时追加） */
export const AI_CLARITY_OPTION: ClarityOption = { value: 'ai', label: '高清修复' }

/**
 * 将持久化清晰度档位结合本机 `WebGPU + shader-f16` 能力映射为实际生效档位。
 * 当作品落盘为 `'ai'` 但本机不支持时，无感映射为 `'soft'` 且不覆写原持久化偏好。
 */
export function resolveEffectiveClarityLevel(
  level: ClarityLevel,
  aiSupported: boolean,
): ClarityLevel {
  return level === 'ai' && !aiSupported ? 'soft' : level
}

/**
 * 根据本机 `WebGPU + shader-f16` 硬件支持态返回当前可见的清晰度分段选项。
 */
export function getAvailableClarityOptions(aiSupported: boolean): ReadonlyArray<ClarityOption> {
  return aiSupported ? [...CLARITY_OPTIONS, AI_CLARITY_OPTION] : CLARITY_OPTIONS
}

/**
 * 归一化清晰度取值：仅信任合法四档枚举，非法/脏数据安全回落至 `'off'`。
 */
export function normalizeClarityLevel(value: unknown): ClarityLevel {
  if (value === 'soft' || value === 'sharp' || value === 'ai') {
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
 * 全局单例的四档统一画页清晰度增强状态机（VueUse `createGlobalState`）。
 *
 * - `activeComicKey`：当前活跃阅读的作品标识（如 `jm:12345`，无则为 `null`）
 * - `clarityLevel`：当前活跃作品的持久化/暂态清晰度档位（默认 `'off'`）
 * - `effectiveClarityLevel`：当前设备生效清晰度档位（若落盘为 `'ai'` 且本机不支持 `shader-f16`，无感映射为 `'soft'`）
 * - `availableClarityOptions`：当前设备可见分段选项（仅 `aiUpscaleSupported` 为 `true` 时追加 `高清修复`）
 * - `aiUpscaleSupported`：当前浏览器是否支持 `WebGPU + shader-f16`（不支持时 UI 隐藏 `'ai'` 入口）
 * - `aiUpscaleStatus`：端侧高清修复实时状态（`'idle' | 'downloading' | 'processing' | 'ready' | 'fallback'`）
 * - `setActiveComic`：同步当前打开的作品键（切本或退出时传 `null`）
 * - `setClarityLevel` / `clearClarity`：按本四档清晰度管理
 * - `refreshAiUpscaleCapability` / `setAiUpscaleSupported` / `setAiUpscaleStatus`：能力探针与运行态同步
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
  const aiUpscaleSupported = ref(false)
  const aiUpscaleStatus = ref<AiUpscaleStatus>('idle')

  /** 安全读取持久化清晰度字典，防御 localStorage 存有 `"null"`、数组或原始值时抛 `TypeError` */
  function readSafeClarityMap(): Record<string, ActiveClarityLevel> {
    const raw = clarityMap.value
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {}
    }
    return raw
  }

  const clarityLevel = computed<ClarityLevel>(() => {
    const key = activeComicKey.value
    if (!key) {
      return transientLevel.value
    }
    const map = readSafeClarityMap()
    return Object.prototype.hasOwnProperty.call(map, key) ? normalizeClarityLevel(map[key]) : 'off'
  })

  const effectiveClarityLevel = computed<ClarityLevel>(() =>
    resolveEffectiveClarityLevel(clarityLevel.value, aiUpscaleSupported.value),
  )

  const availableClarityOptions = computed<ReadonlyArray<ClarityOption>>(() =>
    getAvailableClarityOptions(aiUpscaleSupported.value),
  )

  /** 维护按本清晰度有界 LRU 字典写入，超限时淘汰最早写入条目 */
  function writeComicClarity(key: string, level: ClarityLevel) {
    const current = { ...readSafeClarityMap() }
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
    aiUpscaleStatus.value = 'idle'
  }

  /**
   * 设定当前作品的清晰度增强档位（切换离开 `'ai'` 时同步复位运行态为 `'idle'`）。
   */
  function setClarityLevel(level: ClarityLevel) {
    const safeLevel = normalizeClarityLevel(level)
    if (safeLevel !== 'ai') {
      aiUpscaleStatus.value = 'idle'
    }
    const key = activeComicKey.value
    if (!key) {
      transientLevel.value = safeLevel
      return
    }
    writeComicClarity(key, safeLevel)
  }

  /**
   * 清除指定作品（缺省为当前活跃作品）的清晰度持久化偏好并复位为 `'off'`。
   */
  function clearClarity(key?: string) {
    const targetKey = typeof key === 'string' ? key.trim() : activeComicKey.value
    if (!targetKey) {
      transientLevel.value = 'off'
      aiUpscaleStatus.value = 'idle'
      return
    }
    const map = readSafeClarityMap()
    if (Object.prototype.hasOwnProperty.call(map, targetKey)) {
      const next = { ...map }
      delete next[targetKey]
      clarityMap.value = next
    }
    if (!key || targetKey === activeComicKey.value) {
      transientLevel.value = 'off'
      aiUpscaleStatus.value = 'idle'
    }
  }

  /**
   * 更新端侧高清修复硬件支持标记。
   */
  function setAiUpscaleSupported(supported: boolean) {
    aiUpscaleSupported.value = Boolean(supported)
  }

  /**
   * 更新端侧高清修复运行态（由 `ZoomClarityCanvas` 驱动，供悬浮条与面板呈现状态反馈）。
   */
  function setAiUpscaleStatus(status: AiUpscaleStatus) {
    aiUpscaleStatus.value = status
  }

  /**
   * 执行轻量 `WebGPU + shader-f16` 能力探测并同步 `aiUpscaleSupported`（不拉起 Worker、零模型开销）。
   */
  async function refreshAiUpscaleCapability(): Promise<boolean> {
    const supported = await supportsWebGpuF16()
    aiUpscaleSupported.value = supported
    return supported
  }

  return {
    activeComicKey,
    clarityLevel,
    effectiveClarityLevel,
    availableClarityOptions,
    aiUpscaleSupported,
    aiUpscaleStatus,
    setActiveComic,
    setClarityLevel,
    clearClarity,
    setAiUpscaleSupported,
    setAiUpscaleStatus,
    refreshAiUpscaleCapability,
  }
})
