import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { effectScope, ref } from 'vue'
import { useNamespacedStorage } from '@/composables/useNamespacedStorage'

describe('useNamespacedStorage', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('reads each key only once on namespace switch and isolates writes across users', () => {
    localStorage.setItem('ns:user-a', JSON.stringify(['a1']))
    localStorage.setItem('ns:user-b', JSON.stringify(['b1']))

    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem')
    const key = ref<string | null>('ns:user-a')
    const scope = effectScope()

    try {
      const storage = scope.run(() =>
        useNamespacedStorage<string[]>({
          key,
          defaultValue: () => [],
          parse: (raw) => (raw ? (JSON.parse(raw) as string[]) : []),
        }),
      )!

      expect(storage.data.value).toEqual(['a1'])
      getItemSpy.mockClear()

      key.value = 'ns:user-b'
      expect(storage.data.value).toEqual(['b1'])
      expect(getItemSpy).toHaveBeenCalledTimes(1)
      expect(getItemSpy).toHaveBeenCalledWith('ns:user-b')

      // 切到 null 键时清空内存且绝不覆盖原用户落盘数据
      key.value = null
      expect(storage.data.value).toEqual([])
      storage.data.value = ['ghost']
      expect(localStorage.getItem('ns:user-b')).toBe(JSON.stringify(['b1']))
      expect(localStorage.getItem('')).toBeNull()
    } finally {
      scope.stop()
    }
  })

  it('catches SecurityError from localStorage.getItem/setItem/removeItem without throwing', () => {
    const onError = vi.fn<(err: unknown) => void>()
    const securityErr = new DOMException('Blocked', 'SecurityError')
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw securityErr
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw securityErr
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw securityErr
    })

    const key = ref<string | null>('ns:restricted')
    const scope = effectScope()

    try {
      const storage = scope.run(() =>
        useNamespacedStorage<string[]>({
          key,
          defaultValue: () => [],
          parse: (raw) => (raw ? (JSON.parse(raw) as string[]) : []),
          onError,
        }),
      )!

      expect(storage.data.value).toEqual([])
      expect(() => {
        storage.data.value = ['item']
      }).not.toThrow()
      expect(() => storage.reload()).not.toThrow()
      expect(onError).toHaveBeenCalled()
    } finally {
      scope.stop()
    }
  })

  it('clears in-memory data via clearMemory without mutating disk storage and reloads on demand', () => {
    localStorage.setItem('ns:curator', JSON.stringify(['saved']))
    const key = ref<string | null>('ns:curator')
    const scope = effectScope()

    try {
      const storage = scope.run(() =>
        useNamespacedStorage<string[]>({
          key,
          defaultValue: () => [],
          parse: (raw) => (raw ? (JSON.parse(raw) as string[]) : []),
        }),
      )!

      expect(storage.data.value).toEqual(['saved'])
      storage.clearMemory()
      expect(storage.data.value).toEqual([])
      expect(localStorage.getItem('ns:curator')).toBe(JSON.stringify(['saved']))

      expect(storage.reload()).toEqual(['saved'])
      expect(storage.data.value).toEqual(['saved'])
    } finally {
      scope.stop()
    }
  })

  it('returns a fresh defaultValue on empty namespace switch even after in-place mutation', () => {
    const key = ref<string | null>('ns:empty-a')
    const scope = effectScope()

    try {
      const storage = scope.run(() =>
        useNamespacedStorage<string[]>({
          key,
          defaultValue: () => [],
          parse: (raw) => (raw ? (JSON.parse(raw) as string[]) : []),
        }),
      )!

      expect(storage.data.value).toEqual([])
      // 原地变更默认空数组后切到无落盘记录的新用户，绝不能复用被污染的 rawInit 引用
      storage.data.value.push('user-a-item')
      expect(localStorage.getItem('ns:empty-a')).toBe(JSON.stringify(['user-a-item']))

      key.value = 'ns:empty-b'
      expect(storage.data.value).toEqual([])
      expect(localStorage.getItem('ns:empty-b')).toBeNull()
    } finally {
      scope.stop()
    }
  })
})
