/**
 * @file useNamespacedStorage.ts
 * @description 用户命名空间隔离的 `localStorage` 响应式持久化组合式函数。
 *
 * 统一封装 VueUse `useStorage` 的动态键绑定、安全 `StorageLike` 代理与静默内存复位能力：
 * 1. 所有 `getItem` / `setItem` / `removeItem` 均以 `try/catch` 兜底，抵御私密模式或受限 WebView 的 `SecurityError` 与配额异常；
 * 2. 命名空间键（`storageKey`）为 `null` 或切换期间自动阻断写入，严防跨用户数据串写；
 * 3. `storageKey` 变更仅依赖 `useStorage` 内部同步监听执行单次读取与解析，避免重复 `localStorage.getItem` + `JSON.parse`；
 * 4. 提供 `reload()`（供重认证与跨标签 `storage` 同步）与 `clearMemory()`（供 `onSessionReset` 清内存而不破坏原用户落盘数据）。
 */

import { computed, type Ref } from 'vue'
import { useStorage, type Serializer, type StorageLike } from '@vueuse/core'

export interface UseNamespacedStorageOptions<T> {
  /** 当前生效的命名空间键；返回 `null` 时禁用持久化读写 */
  key: Ref<string | null>
  /** 创建默认空值（每次内存复位或无数据时调用，避免共享可变引用） */
  defaultValue: () => T
  /** 安全反序列化函数（输入原始字符串或 `null`，返回合法业务值） */
  parse: (raw: string | null) => T
  /** 可选自定义序列化函数（默认 `JSON.stringify`） */
  serialize?: (value: T) => string
  /** 可选存储异常回调（默认静默吞掉私密模式与配额异常） */
  onError?: (error: unknown) => void
}

export interface UseNamespacedStorageReturn<T> {
  /** 响应式持久化数据引用 */
  data: Ref<T>
  /** 从当前活跃命名空间键重新载入（不触发回写） */
  reload: () => T
  /** 仅清空内存状态为默认值（不覆盖或删除原用户已持久化记录） */
  clearMemory: () => void
}

/**
 * 创建按用户命名空间动态隔离的 `useStorage` 响应式存储。
 *
 * @param options 命名空间键、默认值工厂与编解码选项
 * @returns 响应式数据与安全重载/清内存方法
 */
export function useNamespacedStorage<T>(
  options: UseNamespacedStorageOptions<T>,
): UseNamespacedStorageReturn<T> {
  const { key: storageKey, defaultValue, parse, serialize = JSON.stringify, onError } = options
  let suppressPersist = false

  function safeGetRaw(targetKey: string | null): string | null {
    if (!targetKey || typeof window === 'undefined') return null
    try {
      return window.localStorage.getItem(targetKey)
    } catch (error) {
      onError?.(error)
      return null
    }
  }

  const storageProxy: StorageLike = {
    getItem(key) {
      // 返回空字符串而非 null，强制 VueUse useStorage 走 serializer.read 并调用全新 defaultValue()，
      // 避免 useStorage 复用初始化时缓存的 rawInit 可变引用导致原地 mutation 跨用户泄漏
      if (!key || key !== storageKey.value) return ''
      return safeGetRaw(key) ?? ''
    },
    setItem(key, value) {
      if (!key || suppressPersist || typeof window === 'undefined' || key !== storageKey.value) {
        return
      }
      try {
        window.localStorage.setItem(key, value)
      } catch (error) {
        onError?.(error)
      }
    },
    removeItem(key) {
      if (!key || suppressPersist || typeof window === 'undefined' || key !== storageKey.value) {
        return
      }
      try {
        window.localStorage.removeItem(key)
      } catch (error) {
        onError?.(error)
      }
    },
  }

  const serializer: Serializer<T> = {
    read: (raw) => (raw ? parse(raw) : defaultValue()),
    write: (value) => serialize(value),
  }

  const data = useStorage<T>(
    computed(() => storageKey.value ?? ''),
    defaultValue,
    storageProxy,
    {
      serializer,
      writeDefaults: false,
      flush: 'sync',
      listenToStorageChanges: false,
      onError: onError ?? (() => {}),
    },
  )

  function reload(): T {
    const next = storageKey.value ? parse(safeGetRaw(storageKey.value)) : defaultValue()
    suppressPersist = true
    try {
      data.value = next
    } finally {
      suppressPersist = false
    }
    return next
  }

  function clearMemory(): void {
    suppressPersist = true
    try {
      data.value = defaultValue()
    } finally {
      suppressPersist = false
    }
  }

  return {
    data,
    reload,
    clearMemory,
  }
}
