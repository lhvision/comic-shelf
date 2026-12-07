/**
 * @file useSearchHistory.ts
 * @description 书架搜索历史沉淀与快捷复用组合式函数。
 *
 * 核心特性：
 * 1. 按用户命名空间端侧持久化：缺省/单人模式沿用 localStorage('comic-shelf:search-history:v1')，
 *    多租户/鉴权身份按 `:userId` 隔离存储并在身份切换/登出/401 时立即重载或清空内存态，杜绝馆长检索词泄漏给访客；
 * 2. LRU 淘汰与防重复：最多保留 8 条记录，重复检索自动置顶，超出自动淘汰最旧项；
 * 3. 快捷指令多态支持：支持沉淀带参快捷指令（如 /台词、/作者、/车号），排除无参即时动作（/随机）；
 * 4. 纯净管理能力：提供 addHistory、removeHistory、clearHistory 规范方法。
 */

import { computed, ref, watch, type Ref } from 'vue'
import { createGlobalState, useEventListener } from '@vueuse/core'
import { onAuthSuccess, onSessionReset } from '@/api/client'
import { normalizeStorageUserKey, useAuth } from '@/composables/useAuth'
import type { SearchCommandType } from '@/composables/useSearchCommands'

export const SEARCH_HISTORY_KEY = 'comic-shelf:search-history:v1'
export const MAX_SEARCH_HISTORY = 8
export const MAX_QUERY_LENGTH = 100

export interface SearchHistoryItem {
  id: string
  query: string
  command?: SearchCommandType | null
  timestamp: number
}

export interface UseSearchHistoryReturn {
  /** 当前持久化的搜索历史条目列表（按最近时间倒序） */
  history: Ref<SearchHistoryItem[]>
  /** 添加/更新一条搜索历史（自动去重并置顶，超出 8 条淘汰最旧项） */
  addHistory: (query: string, command?: SearchCommandType | null) => void
  /** 移除指定 ID 的历史条目 */
  removeHistory: (id: string) => void
  /** 清空全部搜索历史 */
  clearHistory: () => void
}

/**
 * 按归一化后的用户身份生成隔离的 localStorage 键名。
 * 无鉴权单人模式（`isAuthRequired === false`）或空身份始终保留原键 `comic-shelf:search-history:v1` 向后兼容，
 * 避免无鉴权冷启动（`'' -> 'curator'`）切丢历史记录；鉴权开启后按 `:userId` 严格隔离。
 */
export function getSearchHistoryStorageKey(
  userId?: string | null,
  role?: 'admin' | 'guest' | 'unauthorized',
  isAuthRequired = true,
): string {
  if (!isAuthRequired) return SEARCH_HISTORY_KEY
  const key = normalizeStorageUserKey(userId)
  if (key === 'default') {
    if (role === 'guest') return `${SEARCH_HISTORY_KEY}:guest:anon`
    return SEARCH_HISTORY_KEY
  }
  return `${SEARCH_HISTORY_KEY}:${key}`
}

export function isValidHistoryItem(item: unknown): item is SearchHistoryItem {
  if (!item || typeof item !== 'object') return false
  const candidate = item as Partial<SearchHistoryItem>
  const isValidCommand =
    candidate.command === undefined ||
    candidate.command === null ||
    candidate.command === 'dialogue' ||
    candidate.command === 'id' ||
    candidate.command === 'author' ||
    candidate.command === 'tag'
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.query === 'string' &&
    candidate.query.trim().length > 0 &&
    typeof candidate.timestamp === 'number' &&
    Number.isFinite(candidate.timestamp) &&
    isValidCommand
  )
}

function readHistoryFromStorage(key: string): SearchHistoryItem[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidHistoryItem).slice(0, MAX_SEARCH_HISTORY)
  } catch {
    return []
  }
}

function writeHistoryToStorage(key: string, items: SearchHistoryItem[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, JSON.stringify(items))
  } catch {
    // 忽略私密模式或存储配额异常
  }
}

export const useSearchHistory = createGlobalState((): UseSearchHistoryReturn => {
  const { userId, role, authenticated, authRequired } = useAuth()
  const storageKey = computed<string | null>(() => {
    if (!authenticated.value || role.value === 'unauthorized') return null
    return getSearchHistoryStorageKey(userId.value, role.value, authRequired.value)
  })

  const history = ref<SearchHistoryItem[]>(
    storageKey.value ? readHistoryFromStorage(storageKey.value) : [],
  )
  let suppressPersist = false

  function loadFromActiveKey(): void {
    const key = storageKey.value
    suppressPersist = true
    try {
      history.value = key ? readHistoryFromStorage(key) : []
    } finally {
      suppressPersist = false
    }
  }

  // 用户身份或认证态切换时同步切换命名空间，绝不把前一用户的内存态写回新键
  watch(storageKey, loadFromActiveKey, { flush: 'sync' })

  // 登出、401 或同标签页身份切换时立刻清空内存态（不破坏原用户已持久化记录）
  onSessionReset(() => {
    suppressPersist = true
    try {
      history.value = []
    } finally {
      suppressPersist = false
    }
  })

  // 登录/重认证成功后按当前命名空间重新载入本人历史
  onAuthSuccess(loadFromActiveKey)

  // 运行时防脏监听：清洗外部非法写入并同步落盘至当前用户命名空间
  watch(
    history,
    (val) => {
      if (suppressPersist) return
      const key = storageKey.value
      if (!Array.isArray(val)) {
        history.value = []
        return
      }
      const valid = val.filter(isValidHistoryItem)
      if (valid.length !== val.length) {
        history.value = valid
        return
      }
      if (key) {
        writeHistoryToStorage(key, valid)
      }
    },
    { deep: true, flush: 'sync' },
  )

  // 多标签页联动：仅响应当前用户命名空间键的 storage 变更
  if (typeof window !== 'undefined') {
    useEventListener(window, 'storage', (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey.value) {
        loadFromActiveKey()
      }
    })
  }

  function addHistory(query: string, command?: SearchCommandType | null): void {
    if (!storageKey.value) return
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH)
    if (!trimmed) {
      return
    }
    // 排除无参数即时动作（如 /随机 抽一本）
    if (command === 'random') {
      return
    }
    // 排除未激活指令模式下的斜杠指令语法（如打字未决中途点击或误回车产生的 / 或 /未知指令）
    if (!command && trimmed.startsWith('/')) {
      return
    }

    if (!Array.isArray(history.value)) {
      history.value = []
    }

    const cleanHistory = history.value.filter(isValidHistoryItem)
    const targetCmd = command || null
    const existingIndex = cleanHistory.findIndex(
      (item) =>
        item.query.toLowerCase() === trimmed.toLowerCase() && (item.command || null) === targetCmd,
    )

    const newItem: SearchHistoryItem = {
      // crypto.randomUUID() 仅在安全上下文（HTTPS / localhost）可用，纯内网 HTTP 需保留回退
      id:
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      query: trimmed,
      command: targetCmd,
      timestamp: Date.now(),
    }

    const withoutExisting =
      existingIndex !== -1 ? cleanHistory.toSpliced(existingIndex, 1) : cleanHistory
    history.value = [newItem, ...withoutExisting].slice(0, MAX_SEARCH_HISTORY)
  }

  function removeHistory(id: string): void {
    if (!Array.isArray(history.value)) {
      history.value = []
      return
    }
    history.value = history.value.filter((item) => isValidHistoryItem(item) && item.id !== id)
  }

  function clearHistory(): void {
    history.value = []
  }

  return {
    history,
    addHistory,
    removeHistory,
    clearHistory,
  }
})
