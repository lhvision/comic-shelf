import { computed, watch } from 'vue'
import { tryOnScopeDispose, useDebounceFn, useEventListener, useLocalStorage } from '@vueuse/core'
import type { MaybeRefOrGetter } from 'vue'
import { toValue } from 'vue'
import { api } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { useOfflineSync } from '@/composables/useOfflineSync'

const LAST_READ_SAVE_DEBOUNCE_MS = 800

/**
 * 「上次读到哪里」的持久化与多端同步。
 *
 * 结合本地 LocalStorage 瞬时读写响应与后端 SQLite 用户隔离存储；
 * 采用 userId 命名空间隔离本地存储键，并在切换用户/漫画时向服务端拉取强对齐，
 * 翻页更新时以 800ms 防抖静默上报服务端，杜绝跨用户进度泄漏与污染。
 */

export function useLastRead(source: MaybeRefOrGetter<string>, sourceId: MaybeRefOrGetter<string>) {
  const { userId } = useAuth()
  const { recordOfflineAction } = useOfflineSync()
  const s = computed(() => toValue(source))
  const sid = computed(() => toValue(sourceId))
  const uid = computed(() => userId.value || 'default')
  const key = computed(() => `comic-shelf:last-read:${uid.value}:${s.value}/${sid.value}`)
  const storage = useLocalStorage<number>(key, 0)
  const timeKey = computed(() => `${key.value}:ts`)
  const lastUpdated = useLocalStorage<number>(timeKey, 0)

  // 1. 初始化或切换用户/作品时向后端拉取最新进度并基于时间戳执行 LWW 双向对齐
  watch(
    [s, sid, uid],
    async ([curS, curSid]) => {
      if (!curS || !curSid) return
      try {
        const prog = await api.getReadingProgress(curS, curSid)
        if (prog && prog.last_page > 0) {
          const serverTime = prog.updated_at || 0
          const localTime = lastUpdated.value || 0
          // 仅在服务端记录严格晚于端侧最后翻页时间，或端侧尚无有效时间戳记录时对齐服务端进度；
          // 若端侧最后更新晚于服务端（如故意从头重读、刚离线翻页或网络延迟），坚守端侧真理源并触发补报
          if (serverTime > localTime || localTime === 0) {
            storage.value = prog.last_page
            lastUpdated.value = serverTime || Math.floor(Date.now() / 1000)
          } else if (localTime > serverTime && storage.value > 0) {
            void reportProgress(storage.value)
          }
        }
      } catch {
        /* offline or network error */
      }
    },
    { immediate: true },
  )

  // 2. 翻页时 800ms 防抖上报到后端用户进度表，网络异常时落盘至离线事务队列
  const reportProgress = useDebounceFn((page: number) => {
    if (page > 0 && s.value && sid.value) {
      api.saveReadingProgress(s.value, sid.value, page).catch(() => {
        void recordOfflineAction('reading_progress', {
          source: s.value,
          sourceId: sid.value,
          page,
        })
      })
    }
  }, LAST_READ_SAVE_DEBOUNCE_MS)

  watch(storage, (newPage) => {
    if (newPage > 0) {
      lastUpdated.value = Math.floor(Date.now() / 1000)
      void reportProgress(newPage)
    }
  })

  const flushProgress = () => {
    if (storage.value > 0) {
      reportProgress.flush()
    }
  }

  // 采用 bfcache 友好且移动端可靠的 pagehide + visibilitychange(hidden)，避免无条件 beforeunload 阻塞往返缓存
  if (typeof window !== 'undefined') {
    useEventListener(window, 'pagehide', flushProgress)
  }
  if (typeof document !== 'undefined') {
    useEventListener(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushProgress()
      }
    })
  }

  tryOnScopeDispose(() => {
    flushProgress()
  })

  return storage
}
